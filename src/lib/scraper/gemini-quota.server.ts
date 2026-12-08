// Shared Gemini API Quota & Rate-Limit Guard (Cooldown, Deduplicated Caching & Request Serialization)
import { getRawDb } from "../db";

export type GeminiQuotaScope = "general" | "grounding";

export interface GroundedCandidate {
  url: string;
  title: string;
  source: string;
}

export interface GeminiQuotaStatus {
  generalCoolingDown: boolean;
  groundingCoolingDown: boolean;
  generalRemainingSec: number;
  groundingRemainingSec: number;
  lastErrorReason: string | null;
  lastQuotaHitAt: string | null;
}

const groundingCache = new Map<string, { expiresAt: number; items: GroundedCandidate[] }>();
const GROUNDING_CACHE_TTL_MS = 30 * 60 * 1000;
const GROUNDING_MIN_SPACING_MS = 2500;

let generalCooldownUntil = 0;
let groundingCooldownUntil = 0;
let lastErrorReason: string | null = null;
let lastQuotaHitAt: string | null = null;
let lastLoggedCooldownNoticeAt = 0;

let groundingChain: Promise<void> = Promise.resolve();
let lastGroundingCallAt = 0;

export function isQuotaOrRateLimitError(err: unknown): boolean {
  if (!err) return false;
  const anyErr = err as any;
  const status = Number(anyErr?.status || anyErr?.code || anyErr?.error?.code || 0);
  if (status === 429) return true;
  const msg = String(anyErr?.message || anyErr?.error?.message || err || "");
  return /429|RESOURCE_EXHAUSTED|exceeded your current quota|rate[- ]?limit|quota/i.test(msg);
}

export function extractRetryDelayMs(err: unknown): number {
  const anyErr = err as any;
  const msg = String(anyErr?.message || anyErr?.error?.message || err || "");
  const isDailyOrPlanQuota = /exceeded your current quota|plan and billing|daily|per day/i.test(msg);

  const secMatch = msg.match(/"retryDelay"\s*:\s*"(\d+)s"/i) || msg.match(/retry in\s+(\d+(?:\.\d+)?)s/i);
  if (secMatch) {
    const parsedMs = Math.ceil(parseFloat(secMatch[1]) * 1000);
    if (Number.isFinite(parsedMs) && parsedMs > 0) {
      return Math.max(parsedMs, isDailyOrPlanQuota ? 15 * 60 * 1000 : 60 * 1000);
    }
  }

  return isDailyOrPlanQuota ? 20 * 60 * 1000 : 2 * 60 * 1000;
}

export function formatFriendlyGeminiError(err: unknown): string {
  const anyErr = err as any;
  const msg = String(anyErr?.message || anyErr?.error?.message || err || "");
  if (isQuotaOrRateLimitError(err)) {
    return "Gemini API kullanım/kota limitine (429 RESOURCE_EXHAUSTED) ulaşıldı. Otonom tarama ve sınıflandırma yerel kural motoruyla kesintisiz devam ediyor; daha yüksek kota için Settings > Secrets üzerinden ücretli faturalandırma bağlı bir API anahtarı kullanabilirsiniz.";
  }
  if (/API_KEY_INVALID|PERMISSION_DENIED|403|401/i.test(msg)) {
    return "Gemini API anahtarı doğrulanamadı. Lütfen Settings > Secrets panelinden geçerli bir API anahtarı seçili olduğundan emin olun.";
  }
  if (/NOT_FOUND|404/i.test(msg)) {
    return "İstenen Gemini modeli şu an yanıt vermiyor; sistem yerel yedek motorla çalışmaya devam ediyor.";
  }
  if (/timeout|DEADLINE_EXCEEDED|504/i.test(msg)) {
    return "Gemini API yanıt süresi aşıldı; sistem yerel çözümleme motoruyla devam ediyor.";
  }
  return msg.length > 240 ? `${msg.slice(0, 240)}...` : msg || "Gemini API geçici olarak kullanılamıyor.";
}

export function isGeminiQuotaCoolingDown(scope: GeminiQuotaScope = "general"): boolean {
  const now = Date.now();
  if (scope === "grounding") {
    return now < groundingCooldownUntil || now < generalCooldownUntil;
  }
  return now < generalCooldownUntil;
}

export function tripGeminiCooldown(scope: GeminiQuotaScope, err: unknown): number {
  const now = Date.now();
  const delayMs = extractRetryDelayMs(err);
  const until = now + delayMs;

  if (scope === "grounding") {
    groundingCooldownUntil = Math.max(groundingCooldownUntil, until);
    if (/exceeded your current quota|RESOURCE_EXHAUSTED/i.test(String((err as any)?.message || err || ""))) {
      // Short pause for general calls too when plan quota is exhausted
      generalCooldownUntil = Math.max(generalCooldownUntil, now + Math.min(delayMs, 10 * 60 * 1000));
    }
  } else {
    generalCooldownUntil = Math.max(generalCooldownUntil, until);
    groundingCooldownUntil = Math.max(groundingCooldownUntil, until);
  }

  lastErrorReason = formatFriendlyGeminiError(err);
  lastQuotaHitAt = new Date(now).toISOString();

  // Log once per 10 minutes into scraper_logs instead of spamming console.warn JSON errors
  if (now - lastLoggedCooldownNoticeAt > 10 * 60 * 1000) {
    lastLoggedCooldownNoticeAt = now;
    try {
      const db = getRawDb();
      const mins = Math.max(1, Math.round(delayMs / 60000));
      db.prepare(
        `INSERT INTO scraper_logs (level, phase, message, meta, created_at)
         VALUES ('info', 'gemini_quota', ?, ?, ?)`
      ).run(
        `Gemini API kota koruması etkinleştirildi (${scope === "grounding" ? "Search Grounding" : "Genel"}, ${mins} dk soğutma) — doğrudan portal tarayıcıları ve yerel AI kural motoru kesintisiz devam ediyor.`,
        JSON.stringify({ scope, cooldownMinutes: mins }),
        lastQuotaHitAt
      );
    } catch {
      /* ignore DB logging error */
    }
  }

  return delayMs;
}

export function getGeminiQuotaStatus(): GeminiQuotaStatus {
  const now = Date.now();
  const genRem = Math.max(0, Math.ceil((generalCooldownUntil - now) / 1000));
  const grdRem = Math.max(0, Math.ceil((Math.max(groundingCooldownUntil, generalCooldownUntil) - now) / 1000));
  return {
    generalCoolingDown: genRem > 0,
    groundingCoolingDown: grdRem > 0,
    generalRemainingSec: genRem,
    groundingRemainingSec: grdRem,
    lastErrorReason: genRem > 0 || grdRem > 0 ? lastErrorReason : null,
    lastQuotaHitAt: genRem > 0 || grdRem > 0 ? lastQuotaHitAt : null,
  };
}

export function getCachedGroundingResults(cacheKey: string): GroundedCandidate[] | null {
  const normalized = cacheKey.trim().toLowerCase();
  const hit = groundingCache.get(normalized);
  if (!hit) return null;
  if (Date.now() > hit.expiresAt) {
    groundingCache.delete(normalized);
    return null;
  }
  return hit.items;
}

export function setCachedGroundingResults(cacheKey: string, items: GroundedCandidate[]): void {
  const normalized = cacheKey.trim().toLowerCase();
  if (groundingCache.size > 100) {
    const firstKey = groundingCache.keys().next().value;
    if (firstKey) groundingCache.delete(firstKey);
  }
  groundingCache.set(normalized, {
    expiresAt: Date.now() + GROUNDING_CACHE_TTL_MS,
    items,
  });
}

/**
 * Serializes Search Grounding requests with minimum spacing so parallel discovery workers
 * never burst and trigger 429 RESOURCE_EXHAUSTED errors.
 */
export async function runSerializedGrounding<T>(fn: () => Promise<T>): Promise<T> {
  const prev = groundingChain;
  let release!: () => void;
  groundingChain = new Promise<void>((resolve) => {
    release = resolve;
  });

  await prev;
  try {
    const elapsed = Date.now() - lastGroundingCallAt;
    if (elapsed < GROUNDING_MIN_SPACING_MS) {
      await new Promise((r) => setTimeout(r, GROUNDING_MIN_SPACING_MS - elapsed));
    }
    lastGroundingCallAt = Date.now();
    return await fn();
  } finally {
    release();
  }
}

export function resetGeminiQuotaGuardForTests(): void {
  generalCooldownUntil = 0;
  groundingCooldownUntil = 0;
  lastErrorReason = null;
  lastQuotaHitAt = null;
  lastLoggedCooldownNoticeAt = 0;
  groundingCache.clear();
}
