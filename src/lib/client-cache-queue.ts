/**
 * Browser-Side Caching Mechanism (L1 LRU Memory + L2 sessionStorage)
 * and Priority-Aware Request Queue Manager with In-Flight Deduplication & SWR.
 */

export type RequestPriority = "high" | "normal" | "low";

export interface CacheEntry<T = unknown> {
  value: T;
  storedAt: number;
  ttlMs: number;
  staleTtlMs: number;
}

export interface CacheStats {
  entries: number;
  hits: number;
  staleHits: number;
  misses: number;
  evictions: number;
}

export interface QueueStats {
  pending: number;
  active: number;
  completed: number;
  deduped: number;
  failed: number;
}

const STORAGE_PREFIX = "cse_cache_v1:";

function getSafeSessionStorage(): Storage | null {
  try {
    if (typeof window !== "undefined" && window.sessionStorage) {
      return window.sessionStorage;
    }
  } catch {
    // Ignore storage access errors in restricted iframes/private modes
  }
  return null;
}

export class ClientCache {
  private readonly maxEntries: number;
  private readonly l1 = new Map<string, CacheEntry>();
  private hits = 0;
  private staleHits = 0;
  private misses = 0;
  private evictions = 0;

  constructor(maxEntries = 200) {
    this.maxEntries = Math.max(10, maxEntries);
  }

  get<T>(key: string, now = Date.now()): { hit: boolean; stale: boolean; value?: T } {
    let entry = this.l1.get(key);

    if (!entry) {
      const ss = getSafeSessionStorage();
      if (ss) {
        try {
          const raw = ss.getItem(STORAGE_PREFIX + key);
          if (raw) {
            const parsed = JSON.parse(raw) as CacheEntry<T>;
            if (parsed && typeof parsed.storedAt === "number") {
              entry = parsed;
              this.l1.set(key, entry);
            }
          }
        } catch {
          // Corrupt entry; ignore
        }
      }
    }

    if (!entry) {
      this.misses += 1;
      return { hit: false, stale: false };
    }

    const age = now - entry.storedAt;
    const maxAllowed = entry.ttlMs + entry.staleTtlMs;
    if (age > maxAllowed) {
      this.delete(key);
      this.misses += 1;
      return { hit: false, stale: false };
    }

    // Refresh LRU recency
    this.l1.delete(key);
    this.l1.set(key, entry);

    const stale = age > entry.ttlMs;
    if (stale) {
      this.staleHits += 1;
    } else {
      this.hits += 1;
    }

    return { hit: true, stale, value: entry.value as T };
  }

  set<T>(key: string, value: T, ttlMs = 15000, staleTtlMs = 45000, now = Date.now()): void {
    if (this.l1.has(key)) {
      this.l1.delete(key);
    } else if (this.l1.size >= this.maxEntries) {
      const oldestKey = this.l1.keys().next().value;
      if (oldestKey !== undefined) {
        this.l1.delete(oldestKey);
        this.evictions += 1;
      }
    }

    const entry: CacheEntry<T> = {
      value,
      storedAt: now,
      ttlMs: Math.max(0, ttlMs),
      staleTtlMs: Math.max(0, staleTtlMs),
    };
    this.l1.set(key, entry);

    const ss = getSafeSessionStorage();
    if (ss) {
      try {
        const serialized = JSON.stringify(entry);
        if (serialized.length < 180_000) {
          ss.setItem(STORAGE_PREFIX + key, serialized);
        }
      } catch {
        // Ignore quota exceeded
      }
    }
  }

  delete(key: string): void {
    this.l1.delete(key);
    const ss = getSafeSessionStorage();
    if (ss) {
      try {
        ss.removeItem(STORAGE_PREFIX + key);
      } catch {}
    }
  }

  invalidatePrefix(prefix: string): number {
    let removed = 0;
    for (const key of Array.from(this.l1.keys())) {
      if (key.startsWith(prefix)) {
        this.l1.delete(key);
        removed += 1;
      }
    }
    const ss = getSafeSessionStorage();
    if (ss) {
      try {
        for (let i = ss.length - 1; i >= 0; i--) {
          const k = ss.key(i);
          if (k && k.startsWith(STORAGE_PREFIX + prefix)) {
            ss.removeItem(k);
          }
        }
      } catch {}
    }
    return removed;
  }

  clear(): void {
    this.l1.clear();
    const ss = getSafeSessionStorage();
    if (ss) {
      try {
        for (let i = ss.length - 1; i >= 0; i--) {
          const k = ss.key(i);
          if (k && k.startsWith(STORAGE_PREFIX)) {
            ss.removeItem(k);
          }
        }
      } catch {}
    }
  }

  getStats(): CacheStats {
    return {
      entries: this.l1.size,
      hits: this.hits,
      staleHits: this.staleHits,
      misses: this.misses,
      evictions: this.evictions,
    };
  }
}

interface QueuedTask<T> {
  key?: string;
  priority: number;
  seq: number;
  run: () => Promise<T>;
  resolve: (value: T) => void;
  reject: (err: unknown) => void;
}

const PRIORITY_WEIGHT: Record<RequestPriority, number> = {
  high: 3,
  normal: 2,
  low: 1,
};

export class ClientRequestQueue {
  private readonly maxConcurrent: number;
  private readonly minSpacingMs: number;
  private readonly queue: Array<QueuedTask<any>> = [];
  private readonly inFlight = new Map<string, Promise<any>>();
  private activeCount = 0;
  private seqCounter = 0;
  private completedCount = 0;
  private dedupedCount = 0;
  private failedCount = 0;
  private lastDispatchAt = 0;
  private spacingTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(maxConcurrent = 2, minSpacingMs = 0) {
    this.maxConcurrent = Math.max(1, maxConcurrent);
    this.minSpacingMs = Math.max(0, minSpacingMs);
  }

  enqueue<T>(
    run: () => Promise<T>,
    options: { key?: string; priority?: RequestPriority } = {}
  ): Promise<T> {
    const key = options.key;
    if (key && this.inFlight.has(key)) {
      this.dedupedCount += 1;
      return this.inFlight.get(key)! as Promise<T>;
    }

    const priority = PRIORITY_WEIGHT[options.priority || "normal"];
    const promise = new Promise<T>((resolve, reject) => {
      this.queue.push({
        key,
        priority,
        seq: ++this.seqCounter,
        run,
        resolve,
        reject,
      });
      // Sort descending by priority, ascending by FIFO sequence
      this.queue.sort((a, b) => b.priority - a.priority || a.seq - b.seq);
      this.pump();
    });

    if (key) {
      this.inFlight.set(key, promise);
      promise
        .finally(() => {
          if (this.inFlight.get(key) === promise) {
            this.inFlight.delete(key);
          }
        })
        .catch(() => {});
    }

    return promise;
  }

  private pump(): void {
    while (this.activeCount < this.maxConcurrent && this.queue.length > 0) {
      if (this.minSpacingMs > 0) {
        const elapsed = Date.now() - this.lastDispatchAt;
        if (elapsed < this.minSpacingMs) {
          if (!this.spacingTimer) {
            this.spacingTimer = setTimeout(() => {
              this.spacingTimer = null;
              this.pump();
            }, this.minSpacingMs - elapsed);
          }
          return;
        }
      }
      const task = this.queue.shift()!;
      this.activeCount += 1;
      this.lastDispatchAt = Date.now();

      Promise.resolve()
        .then(() => task.run())
        .then(
          (val) => {
            this.completedCount += 1;
            task.resolve(val);
          },
          (err) => {
            this.failedCount += 1;
            task.reject(err);
          }
        )
        .finally(() => {
          this.activeCount -= 1;
          this.pump();
        });
    }
  }

  getStats(): QueueStats {
    return {
      pending: this.queue.length,
      active: this.activeCount,
      completed: this.completedCount,
      deduped: this.dedupedCount,
      failed: this.failedCount,
    };
  }
}

export const browserCache = new ClientCache(250);
export const browserRequestQueue = new ClientRequestQueue(2, 100);

let rateLimitCooldownUntil = 0;

export function isClientRateLimited(now = Date.now()): boolean {
  return now < rateLimitCooldownUntil;
}

export function getRateLimitCooldownRemainingMs(now = Date.now()): number {
  return Math.max(0, rateLimitCooldownUntil - now);
}

export function tripClientRateLimitCooldown(durationMs = 30000, now = Date.now()): void {
  const clamped = Math.max(5000, Math.min(120000, durationMs));
  rateLimitCooldownUntil = Math.max(rateLimitCooldownUntil, now + clamped);
}

export function resetClientRateLimitCooldown(): void {
  rateLimitCooldownUntil = 0;
}

export interface CachedFetchOptions {
  ttlMs?: number;
  staleTtlMs?: number;
  priority?: RequestPriority;
  timeoutMs?: number;
  forceRefresh?: boolean;
  cacheKey?: string;
  errorMessage?: string;
  retries?: number;
  retryDelayMs?: number;
  fallbackToStaleOnError?: boolean;
}

export async function cachedJsonFetch<T>(
  url: string,
  opts: CachedFetchOptions = {}
): Promise<T> {
  const key = opts.cacheKey || url;
  const ttlMs = opts.ttlMs ?? 20000;
  const staleTtlMs = opts.staleTtlMs ?? 90000;
  const retries = opts.retries ?? 2;
  const retryDelayMs = opts.retryDelayMs ?? 800;
  const fallbackToStaleOnError = opts.fallbackToStaleOnError ?? true;

  const cached = browserCache.get<T>(key);
  if (isClientRateLimited()) {
    if (cached.hit && cached.value !== undefined) {
      return cached.value as T;
    }
    if ((opts.priority || "normal") === "low") {
      throw new Error("İstek yoğunluğu nedeniyle arka plan yenilemesi duraklatıldı");
    }
  }

  if (!opts.forceRefresh && cached.hit) {
    if (cached.stale && !isClientRateLimited()) {
      // Trigger low-priority background revalidation without blocking UI
      void browserRequestQueue
        .enqueue(
          () => executeJsonFetch<T>(url, opts.timeoutMs ?? 15000, opts.errorMessage, retries, retryDelayMs),
          { key: `swr:${key}`, priority: "low" }
        )
        .then((fresh) => {
          browserCache.set(key, fresh, ttlMs, staleTtlMs);
        })
        .catch(() => {});
    }
    return cached.value as T;
  }

  try {
    const fresh = await browserRequestQueue.enqueue(
      () => executeJsonFetch<T>(url, opts.timeoutMs ?? 15000, opts.errorMessage, retries, retryDelayMs),
      { key: `get:${key}`, priority: opts.priority || "normal" }
    );
    browserCache.set(key, fresh, ttlMs, staleTtlMs);
    return fresh;
  } catch (err) {
    if (fallbackToStaleOnError && cached.hit && cached.value !== undefined) {
      return cached.value as T;
    }
    throw err;
  }
}

function isTransientHttpStatus(status: number): boolean {
  // Never retry HTTP 429 in a tight loop — retrying 429 worsens gateway "Rate exceeded" lockouts
  return status === 408 || status === 502 || status === 503 || status === 504;
}

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function executeJsonFetch<T>(
  url: string,
  timeoutMs: number,
  errorMessage?: string,
  retries = 2,
  retryDelayMs = 800
): Promise<T> {
  const maxAttempts = Math.max(1, 1 + Math.max(0, retries));
  let lastError: Error | null = null;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
    let shouldRetry = false;

    try {
      const res = await fetch(url, controller ? { signal: controller.signal } : undefined);
      const contentType = res.headers?.get?.("content-type")?.toLowerCase() || "";

      if (res.status === 429) {
        const retryAfterRaw = res.headers?.get?.("retry-after");
        const retryAfterSec = retryAfterRaw ? Number.parseInt(retryAfterRaw, 10) : NaN;
        const cooldownMs = Number.isFinite(retryAfterSec) && retryAfterSec > 0 ? retryAfterSec * 1000 : 20000;
        tripClientRateLimitCooldown(cooldownMs);
        throw new Error("Sunucu istek limiti aşıldı (Rate exceeded). Birkaç saniye içinde otomatik toparlanacaktır.");
      }

      if (!res.ok) {
        const rawErrText = await res.text().catch(() => "");
        if (/rate exceeded|too many requests/i.test(rawErrText)) {
          tripClientRateLimitCooldown(20000);
          throw new Error("Sunucu istek limiti aşıldı (Rate exceeded). Birkaç saniye içinde otomatik toparlanacaktır.");
        }
        let serverErr = "";
        try {
          const parsed = rawErrText ? JSON.parse(rawErrText) : null;
          if (parsed && typeof parsed.error === "string") serverErr = parsed.error;
        } catch {}
        const err = new Error(serverErr || errorMessage || `HTTP ${res.status}`);
        const isTransientHtml = contentType.includes("text/html") && (res.status >= 500 || res.status === 404);
        // Retry gateway/proxy errors, transient HTML fallback, or non-JSON 500s during dev-server restart
        if (
          attempt < maxAttempts - 1 &&
          (isTransientHttpStatus(res.status) || isTransientHtml || (!serverErr && res.status >= 500))
        ) {
          lastError = err;
          shouldRetry = true;
        } else {
          throw err;
        }
      } else {
        const rawText = await res.text();
        const trimmed = rawText.trim();
        if (/^rate exceeded/i.test(trimmed)) {
          tripClientRateLimitCooldown(20000);
          throw new Error("Sunucu istek limiti aşıldı (Rate exceeded). Birkaç saniye içinde otomatik toparlanacaktır.");
        }
        if (!trimmed || trimmed.startsWith("<")) {
          const transientErr = new Error(errorMessage || "Sunucudan geçersiz veya boş yanıt döndü");
          if (attempt < maxAttempts - 1) {
            lastError = transientErr;
            shouldRetry = true;
          } else {
            throw transientErr;
          }
        } else {
          return JSON.parse(trimmed) as T;
        }
      }
    } catch (err: any) {
      if (shouldRetry) {
        // handled below
      } else {
        const msg = String(err?.message || "");
        if (/rate exceeded/i.test(msg)) {
          throw err instanceof Error ? err : new Error(msg);
        }
        const isNetworkOrTimeout =
          err?.name === "AbortError" ||
          err?.name === "TypeError" ||
          err?.name === "SyntaxError" ||
          msg.includes("Failed to fetch") ||
          msg.includes("NetworkError") ||
          msg.includes("fetch failed") ||
          msg.includes("JSON");
        if (attempt < maxAttempts - 1 && isNetworkOrTimeout && !isClientRateLimited()) {
          lastError = err instanceof Error ? err : new Error(errorMessage || msg);
          shouldRetry = true;
        } else {
          throw err instanceof Error ? err : new Error(errorMessage || msg || "İstek başarısız");
        }
      }
    } finally {
      if (timer) clearTimeout(timer);
    }

    if (shouldRetry && attempt < maxAttempts - 1) {
      const waitMs = Math.max(10, retryDelayMs * (attempt + 1));
      await sleepMs(waitMs);
    }
  }

  throw lastError || new Error(errorMessage || "İstek başarısız");
}

export function invalidateApiCache(prefixes: string[]): void {
  for (const prefix of prefixes) {
    browserCache.invalidatePrefix(prefix);
  }
}
