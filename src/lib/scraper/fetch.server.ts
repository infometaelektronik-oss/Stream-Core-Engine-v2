// Smart fetch: identity rotation + direct->DoH->proxy->Playwright escalation + domain cooldown + per-URL telemetry.
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import zlib from "node:zlib";
import { rawFetch, randomProfile, profileHeaders, type FetchResult } from "./user-agents";
import { applyProxy, loadProxies, pickProxy, reportProxy } from "./proxy.server";
import { captchaConfigured, detectChallenge, solveChallenge } from "./captcha.server";
import { extractDomainHost, isDomainCooledDown, recordDomainOutcome } from "@/lib/db";
import { getPlaywrightCookiesForUrl, getCookieHeaderForUrl } from "./cookie-vault.server";
import { classifyLocalPageState, recordSiteSkillOutcome } from "./local-skill-browser.server";

// Ported from VyseTV net.dart: DNS-over-HTTPS (Cloudflare + Google) resolver for ISP/DNS-blocked domains
const dohCache = new Map<string, { ip: string | null; expiresAt: number }>();

function isValidPublicIp(ip: string): boolean {
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) return false;
  if (ip === "0.0.0.0" || ip.startsWith("127.") || ip.startsWith("10.") || ip.startsWith("169.254.")) return false;
  if (ip.startsWith("192.168.")) return false;
  return true;
}

export async function resolveDomainViaDoH(hostname: string): Promise<string | null> {
  const cleanHost = (hostname || "").trim().toLowerCase();
  if (!cleanHost || cleanHost === "localhost" || /^\d{1,3}(\.\d{1,3}){3}$/.test(cleanHost)) {
    return /^\d{1,3}(\.\d{1,3}){3}$/.test(cleanHost) ? cleanHost : null;
  }
  const cached = dohCache.get(cleanHost);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.ip;
  }

  const queryOne = async (endpoint: string): Promise<string | null> => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 2800);
    try {
      const res = await fetch(endpoint, {
        headers: { Accept: "application/dns-json" },
        signal: ctrl.signal,
      });
      if (!res.ok) return null;
      const json = (await res.json()) as { Answer?: Array<{ type?: number; data?: string }> };
      const answers = Array.isArray(json?.Answer) ? json.Answer : [];
      for (const a of answers) {
        if (a?.type === 1 && typeof a.data === "string" && isValidPublicIp(a.data.trim())) {
          return a.data.trim();
        }
      }
      return null;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  };

  const ip =
    (await queryOne(`https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(cleanHost)}&type=A`)) ||
    (await queryOne(`https://dns.google/resolve?name=${encodeURIComponent(cleanHost)}&type=A`));

  dohCache.set(cleanHost, { ip, expiresAt: Date.now() + (ip ? 30 * 60 * 1000 : 2 * 60 * 1000) });
  return ip;
}

export async function fetchViaDoH(
  targetUrl: string,
  opts: {
    method?: "GET" | "HEAD";
    timeoutMs?: number;
    referer?: string;
    kind?: "document" | "media" | "api";
    extraHeaders?: Record<string, string>;
    redirectDepth?: number;
  } = {}
): Promise<FetchResult> {
  const started = Date.now();
  const profile = randomProfile();
  let parsed: URL;
  try {
    parsed = new URL(targetUrl);
  } catch {
    return { status: 0, text: null, headers: null, ms: 0, profile: "doh", viaProxy: null, blocked: false, errorKind: "network" };
  }
  const ip = await resolveDomainViaDoH(parsed.hostname);
  if (!ip) {
    return { status: 0, text: null, headers: null, ms: Date.now() - started, profile: "doh", viaProxy: null, blocked: false, errorKind: "network" };
  }

  const reqHeaders: Record<string, string> = {
    ...profileHeaders(profile, { referer: opts.referer, kind: opts.kind, targetUrl, method: opts.method }),
    ...(opts.extraHeaders ?? {}),
    Host: parsed.host,
  };
  if (!reqHeaders.Cookie && !reqHeaders.cookie) {
    const ck = getCookieHeaderForUrl(targetUrl);
    if (ck) reqHeaders.Cookie = ck;
  }

  return new Promise<FetchResult>((resolve) => {
    const isHttps = parsed.protocol === "https:";
    const mod = isHttps ? https : http;
    const req = mod.request(
      {
        host: ip,
        port: parsed.port ? Number(parsed.port) : isHttps ? 443 : 80,
        path: `${parsed.pathname}${parsed.search}`,
        method: opts.method ?? "GET",
        headers: reqHeaders,
        servername: isHttps ? parsed.hostname : undefined,
        timeout: opts.timeoutMs ?? 8000,
      },
      (res) => {
        const status = res.statusCode || 0;
        const loc = res.headers.location;
        if (loc && [301, 302, 303, 307, 308].includes(status) && (opts.redirectDepth ?? 0) < 4) {
          res.resume();
          try {
            const nextUrl = new URL(loc, targetUrl).toString();
            void fetchViaDoH(nextUrl, { ...opts, redirectDepth: (opts.redirectDepth ?? 0) + 1 }).then(resolve);
            return;
          } catch {}
        }

        const chunks: Buffer[] = [];
        let total = 0;
        res.on("data", (c: Buffer) => {
          if (total < 4 * 1024 * 1024) {
            chunks.push(c);
            total += c.length;
          }
        });
        res.on("end", () => {
          let buf = Buffer.concat(chunks);
          const enc = String(res.headers["content-encoding"] || "").toLowerCase();
          try {
            if (enc.includes("gzip")) buf = zlib.gunzipSync(buf);
            else if (enc.includes("deflate")) buf = zlib.inflateSync(buf);
            else if (enc.includes("br")) buf = zlib.brotliDecompressSync(buf);
          } catch {}
          const text = opts.method === "HEAD" ? null : buf.toString("utf8");
          const hdrs = new Headers();
          for (const [k, v] of Object.entries(res.headers)) {
            if (typeof v === "string") hdrs.set(k, v);
            else if (Array.isArray(v)) hdrs.set(k, v.join(", "));
          }
          const blocked =
            status === 403 ||
            status === 429 ||
            status === 503 ||
            (!!text && text.length < 30000 && /(cf-chl|just a moment|attention required|ddos-guard)/i.test(text));
          resolve({
            status,
            text,
            headers: hdrs,
            finalUrl: targetUrl,
            ms: Date.now() - started,
            profile: `doh:${profile.id}`,
            viaProxy: `DoH:${ip}`,
            blocked,
            errorKind: status >= 200 && status < 400 && !blocked ? "ok" : blocked ? "ban" : "http",
          });
        });
      }
    );
    req.on("timeout", () => {
      req.destroy(new Error("timeout"));
    });
    req.on("error", () => {
      resolve({
        status: 0,
        text: null,
        headers: null,
        ms: Date.now() - started,
        profile: "doh",
        viaProxy: `DoH:${ip}`,
        blocked: false,
        errorKind: "network",
      });
    });
    req.end();
  });
}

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
          finalUrl: page.url() || url,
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

    const hasExplicitUa = Boolean(opts.extraHeaders?.["User-Agent"] || opts.extraHeaders?.["user-agent"]);
    const requiresBrowserUa = hasExplicitUa || /fastplay\.|setplay\.|hdfilmcehennemi|\.cfd\//i.test(url);
    const profile = randomProfile(
      requiresBrowserUa
        ? "desktop"
        : i === attempts - 1 && opts.kind === "media"
        ? "player"
        : undefined
    );
    let res = await rawFetch(url, {
      ...opts,
      profile,
      fetchUrl: proxy ? applyProxy(proxy, url, opts.country) : undefined,
      viaProxy: proxy?.label ?? null,
    });

    // If direct fetch failed on DNS/network (status 0, errorKind network), retry via DoH (VyseTV pattern)
    if (!proxy && res.status === 0 && res.errorKind === "network") {
      const dohRes = await fetchViaDoH(url, {
        method: opts.method,
        timeoutMs: opts.timeoutMs,
        referer: opts.referer,
        kind: opts.kind,
        extraHeaders: opts.extraHeaders,
      });
      if (dohRes.status > 0) {
        res = dohRes;
      }
    }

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

  // Local skill telemetry (zero external servers, zero human pause)
  if (opts.kind === "document") {
    const localState = classifyLocalPageState(last?.status ?? 0, last?.text);
    recordSiteSkillOutcome({
      urlOrDomain: url,
      strategy: last?.profile === "playwright-chromium" ? "playwright_dom" : "http_static",
      state: localState,
      ms: totalUrlMs,
    });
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
