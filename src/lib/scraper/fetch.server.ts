// Smart fetch: identity rotation + direct->proxy->Playwright escalation + domain cooldown + per-URL telemetry.
import fs from "node:fs";
import { rawFetch, randomProfile, type FetchResult } from "./user-agents";
import { applyProxy, loadProxies, pickProxy, reportProxy } from "./proxy.server";
import { captchaConfigured, detectChallenge, solveChallenge } from "./captcha.server";
import { extractDomainHost, isDomainCooledDown, recordDomainOutcome } from "@/lib/db";
import { getPlaywrightCookiesForUrl } from "./cookie-vault.server";

export type SmartOptions = {
  timeoutMs?: number;
  referer?: string;
  method?: "GET" | "HEAD";
  kind?: "document" | "media" | "api";
  country?: string | null;
  extraHeaders?: Record<string, string>;
  attempts?: number;
  useProxy?: boolean;
  respectCooldown?: boolean;
  allowPlaywrightFallback?: boolean;
  minDomainDelayMs?: number;
};

export const telemetry = {
  requests: 0,
  success: 0,
  failed: 0,
  banned: 0,
  timeouts: 0,
  totalMs: 0,
  reset() {
    this.requests = 0;
    this.success = 0;
    this.failed = 0;
    this.banned = 0;
    this.timeouts = 0;
    this.totalMs = 0;
  },
  snapshot() {
    return {
      requests: this.requests,
      success: this.success,
      failed: this.failed,
      banned: this.banned,
      timeouts: this.timeouts,
      avg_ms: this.requests ? Math.round(this.totalMs / this.requests) : 0,
    };
  },
};

// 1.6: Per-domain inter-request pacing so we never burst a single host
const lastDomainRequestAt = new Map<string, number>();

async function waitForDomainPacing(domain: string, minDelayMs: number): Promise<void> {
  if (!domain || domain === "unknown" || minDelayMs <= 0) return;
  const now = Date.now();
  const prev = lastDomainRequestAt.get(domain) ?? 0;
  const nextAllowed = Math.max(now, prev + minDelayMs);
  lastDomainRequestAt.set(domain, nextAllowed);
  const wait = nextAllowed - now;
  if (wait > 0 && wait <= 5000) {
    await new Promise((r) => setTimeout(r, wait));
  }
}

// 2.3: Strict global concurrency cap on Playwright browser instances
const MAX_PLAYWRIGHT_CONCURRENCY = 2;
let activePlaywrightCount = 0;
const playwrightWaiters: Array<() => void> = [];
let loggedMissingChromium = false;

export function resolveChromiumBinary(): string | undefined {
  return [
    process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
    "/ms-playwright/chrome-headless-shell-linux64/chrome-headless-shell",
    "/ms-playwright/chromium-1254/chrome-linux/chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/usr/bin/google-chrome",
  ].find((p) => {
    try {
      return Boolean(p && fs.existsSync(p));
    } catch {
      return false;
    }
  });
}

export async function withPlaywrightSlot<T>(fn: (executablePath: string) => Promise<T>, fallback: T): Promise<T> {
  const exe = resolveChromiumBinary();
  if (!exe) {
    if (!loggedMissingChromium) {
      loggedMissingChromium = true;
      console.warn("[Playwright] Chromium ikili dosyası bulunamadı — headless tarayıcı fallback atlanıyor.");
    }
    return fallback;
  }

  if (activePlaywrightCount >= MAX_PLAYWRIGHT_CONCURRENCY) {
    await new Promise<void>((resolve) => playwrightWaiters.push(resolve));
  }
  activePlaywrightCount++;
  try {
    return await fn(exe);
  } finally {
    activePlaywrightCount = Math.max(0, activePlaywrightCount - 1);
    const next = playwrightWaiters.shift();
    if (next) next();
  }
}

async function playwrightFetchHtml(url: string, timeoutMs = 13000): Promise<FetchResult> {
  const started = Date.now();
  return withPlaywrightSlot(
    async (exe) => {
      let browser: any = null;
      try {
        const { chromium } = await import("playwright");
        browser = await chromium.launch({
          executablePath: exe,
          headless: true,
          args: [
            "--no-sandbox",
            "--disable-setuid-sandbox",
            "--disable-dev-shm-usage",
            "--disable-blink-features=AutomationControlled",
          ],
        });
        const ctx = await browser.newContext({
          userAgent:
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36",
          viewport: { width: 1280, height: 800 },
          locale: "tr-TR",
          ignoreHTTPSErrors: true,
        });
        const vaultCookies = getPlaywrightCookiesForUrl(url);
        if (vaultCookies.length > 0) {
          try {
            await ctx.addCookies(vaultCookies);
          } catch {
            for (const ck of vaultCookies) {
              try {
                await ctx.addCookies([ck]);
              } catch {}
            }
          }
        }
        const page = await ctx.newPage();
        await page.addInitScript(() => {
          try {
            Object.defineProperty(navigator, "webdriver", { get: () => undefined });
          } catch {}
        });
        const navRes = await page.goto(url, { waitUntil: "domcontentloaded", timeout: timeoutMs });
        await page.waitForTimeout(1800);
        const html = await page.content();
        const status = navRes ? navRes.status() : 200;
        const blocked =
          status === 403 ||
          status === 429 ||
          status === 503 ||
          html.includes("Just a moment...") ||
          html.includes("Attention Required");
        return {
          status: blocked ? status || 403 : status || 200,
          text: blocked ? null : html,
          headers: null,
          ms: Date.now() - started,
          profile: "playwright-chromium",
          viaProxy: null,
          blocked,
          errorKind: blocked ? "ban" : "ok",
        };
      } catch {
        return {
          status: 0,
          text: null,
          headers: null,
          ms: Date.now() - started,
          profile: "playwright-chromium",
          viaProxy: null,
          blocked: false,
          errorKind: "network",
        };
      } finally {
        if (browser) {
          await browser.close().catch(() => {});
        }
      }
    },
    {
      status: 0,
      text: null,
      headers: null,
      ms: Date.now() - started,
      profile: "playwright-unavailable",
      viaProxy: null,
      blocked: false,
      errorKind: "network",
    }
  );
}

export async function smartFetch(url: string, opts: SmartOptions = {}): Promise<FetchResult> {
  const domain = extractDomainHost(url);
  if (opts.respectCooldown !== false) {
    const cd = isDomainCooledDown(domain);
    if (cd.cooledDown) {
      return {
        status: 429,
        text: null,
        headers: null,
        ms: 0,
        profile: "cooldown",
        viaProxy: null,
        blocked: true,
        errorKind: "cooldown",
        retryAfterSec: cd.waitMs ? Math.ceil(cd.waitMs / 1000) : 60,
      };
    }
  }

  const attempts = Math.max(1, opts.attempts ?? 3);
  const proxies = opts.useProxy === false ? [] : await loadProxies().catch(() => []);
  const usedProxies: string[] = [];
  const minDelayMs = opts.minDomainDelayMs ?? (opts.kind === "media" ? 150 : 450);

  let last: FetchResult | null = null;
  let totalUrlMs = 0;

  // Ordered chain (2.3): attempt 0 tries direct first (unless proxies requested exclusively); subsequent retries rotate proxy + identity profile
  for (let i = 0; i < attempts; i++) {
    await waitForDomainPacing(domain, i === 0 ? minDelayMs : Math.min(2000, minDelayMs * (i + 1)));

    const shouldUseProxy = i > 0 && proxies.length > 0;
    const proxy = shouldUseProxy ? pickProxy(proxies, opts.country, usedProxies) : null;
    if (proxy) usedProxies.push(proxy.id);

    const profile = randomProfile(i === attempts - 1 && opts.kind === "media" ? "player" : undefined);
    const res = await rawFetch(url, {
      ...opts,
      profile,
      fetchUrl: proxy ? applyProxy(proxy, url, opts.country) : undefined,
      viaProxy: proxy?.label ?? null,
    });
    totalUrlMs += res.ms;
    last = res;

    if (res.status >= 200 && res.status < 400 && !res.blocked) {
      telemetry.requests += 1;
      telemetry.success += 1;
      telemetry.totalMs += totalUrlMs;
      if (proxy) void reportProxy(proxy.id, "success");
      recordDomainOutcome(domain, "success");
      return res;
    }

    if (res.blocked) {
      if (proxy) void reportProxy(proxy.id, "ban", `HTTP ${res.status}`);
      if (res.text && captchaConfigured()) {
        const ch = detectChallenge(res.text);
        if (ch) {
          const token = await solveChallenge("2captcha", ch.kind, ch.sitekey, url);
          if (token) {
            const solved = await rawFetch(url, {
              ...opts,
              profile,
              extraHeaders: {
                ...(opts.extraHeaders ?? {}),
                "cf-turnstile-response": token,
                "g-recaptcha-response": token,
              },
              fetchUrl: proxy ? applyProxy(proxy, url, opts.country) : undefined,
              viaProxy: proxy?.label ?? null,
            });
            totalUrlMs += solved.ms;
            if (solved.status >= 200 && solved.status < 400 && !solved.blocked) {
              telemetry.requests += 1;
              telemetry.success += 1;
              telemetry.totalMs += totalUrlMs;
              if (proxy) void reportProxy(proxy.id, "success");
              recordDomainOutcome(domain, "success");
              return solved;
            }
          }
        }
      }
      // If upstream returned Retry-After or 429/503 without proxy alternatives, trigger domain cooldown immediately
      if ((res.status === 429 || res.status === 503) && proxies.length === 0) {
        recordDomainOutcome(domain, "ban", { retryAfterSec: res.retryAfterSec ?? 120 });
        break;
      }
    } else if (proxy) {
      void reportProxy(proxy.id, "fail", `err:${res.errorKind || res.status}`);
    }

    if (res.status === 404 || res.status === 410) {
      // Permanent HTTP status — do not waste retries
      break;
    }

    if (i < attempts - 1) {
      const backoffMs = Math.min(4000, 400 * Math.pow(2, i) + Math.random() * 500);
      await new Promise((r) => setTimeout(r, backoffMs));
    }
  }

  // Ordered fallback chain step 3: Playwright fallback for blocked document requests when explicitly allowed
  if (opts.allowPlaywrightFallback && opts.kind === "document" && (last?.blocked || last?.status === 0)) {
    const pwRes = await playwrightFetchHtml(url, Math.max(opts.timeoutMs ?? 12000, 12000));
    totalUrlMs += pwRes.ms;
    last = pwRes;
    if (pwRes.status >= 200 && pwRes.status < 400 && !pwRes.blocked && pwRes.text) {
      telemetry.requests += 1;
      telemetry.success += 1;
      telemetry.totalMs += totalUrlMs;
      recordDomainOutcome(domain, "success");
      return pwRes;
    }
  }

  // Record URL-level final telemetry ONCE per smartFetch call (2.2)
  telemetry.requests += 1;
  telemetry.totalMs += totalUrlMs;

  if (last?.blocked) {
    telemetry.banned += 1;
    recordDomainOutcome(domain, "ban", { retryAfterSec: last.retryAfterSec ?? undefined });
  } else if (last?.errorKind === "timeout" || last?.errorKind === "network") {
    telemetry.timeouts += 1;
    telemetry.failed += 1;
    recordDomainOutcome(domain, "timeout");
  } else {
    telemetry.failed += 1;
    if (last?.status === 404 || last?.status === 410) {
      recordDomainOutcome(domain, "dead");
    } else {
      recordDomainOutcome(domain, "fail");
    }
  }

  return (
    last ?? {
      status: 0,
      text: null,
      headers: null,
      ms: totalUrlMs,
      profile: "none",
      viaProxy: null,
      blocked: false,
      errorKind: "network",
    }
  );
}

/** Run tasks with a hard concurrency cap (worker runtime allows 6 in-flight connections). */
export async function pooled<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  let idx = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (idx < items.length) {
      const i = idx++;
      out[i] = await fn(items[i]);
    }
  });
  await Promise.all(workers);
  return out;
}
