/**
 * Dual-Mode Autonomous TV-Bro Engine (HTTP Human-Like Browser + Chrome F12 CDP Playwright)
 * Integrated directly inside Core Stream Engine & Background Scheduler:
 * 1. Non-Playwright HTTP Human Engine: navigates portals like a real user, evaluates links
 *    via AI Navigation Planner, executes WordPress AJAX player tabs, unpacks obfuscated JS,
 *    cracks SPG/FastPlay & HotStream AES embeds, and verifies playable streams with zero browser overhead.
 * 2. Chrome F12 Developer Mode (CDP) Network Engine: attaches Chrome DevTools Protocol
 *    (`Network.enable`, `Network.responseReceived`, `Network.loadingFinished`, `Network.getResponseBody`)
 *    on headless Chromium pages & iframes for Cloudflare/JS-heavy targets.
 */
import * as cheerio from "cheerio";
import {
  getRawDb,
  isDomainCooledDown,
  listPoolSites,
  markPoolSiteCrawled,
  recordDomainOutcome,
} from "../db";
import {
  isNonMediaTrapUrl,
  listTvBroDbStreams,
  persistCapturedStreamToDb,
  type BrowseTargetType,
} from "../browse-persist";
import { isBlockedMediaDomainOrUrl } from "../url-blocklist";
import { aiPlanTvBroNavigation, aiVerifyStreamPreAdmit } from "./ai-router.server";
import { getPlaywrightCookiesForUrl } from "./cookie-vault.server";
import { resolveChromiumBinary, smartFetch, withPlaywrightSlot } from "./fetch.server";
import { deepExtract, isShortOrTrailer, unpackJs } from "./regex.server";
import { extractStaticPlayerStreams } from "./turkish-media-crawler.server";
import { isAudioOnlyOrSubVariantUrl, validateStream } from "./validate.server";
import { normalizeVodQualityFields, scoreVodCandidate } from "./vod-quality.server";

const TVBRO_HEARTBEAT_KEY = "tvbro_agent_heartbeat";

const PLAYWRIGHT_UAS: Record<string, string> = {
  tv: "Mozilla/5.0 (Linux; Android 11; TV-Bro/1.0; Android TV) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36",
  desktop: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36",
  mobile: "Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36",
};

const PLAY_BUTTON_SELECTORS = [
  "#fimcnt_pb",
  "#fimcnt",
  "button[aria-label*='Play']",
  "button[aria-label*='Oynat']",
  ".vjs-big-play-button",
  ".jw-icon-playback",
  ".plyr__control--overlaid",
  "[class*='play-btn']",
  "button:has-text('Oynat')",
  "button:has-text('İzle')",
];

export interface TvBroSniffItem {
  id: string;
  url: string;
  type: "hls" | "dash" | "mp4" | "other";
  title: string;
  category?: string;
  persistedType?: string;
  quality?: string;
  resolution?: string;
  referer: string;
  cookies: string;
  mimeType: string;
  timestamp: string;
  dbSynced: boolean;
  aiModel?: string;
  rejectedReason?: string;
}

export interface TvBroSniffResult {
  success: boolean;
  pageTitle: string;
  ua: string;
  engineMode?: "http_human" | "cdp_playwright" | "hybrid";
  streams: TvBroSniffItem[];
  dbSyncedCount: number;
  rejectedCount: number;
  cookiesCount: number;
  navigatedSubpages: string[];
  httpSubpagesVisited?: number;
  cdpEventsCaptured?: number;
  f12NetworkLog?: string[];
  error?: string;
}

export interface TvBroAgentRunSummary {
  targetsVisited: number;
  subpagesVisited: number;
  capturedCount: number;
  verifiedAdmitted: number;
  rejectedCount: number;
  usedModels: string[];
  engineMode?: "http_human" | "cdp_playwright" | "hybrid";
  cdpEventsCaptured?: number;
  ranAt: string;
  lastError: string | null;
}

function classifyMediaFormat(reqUrl: string, mimeType = ""): "hls" | "dash" | "mp4" | "other" {
  const lower = reqUrl.toLowerCase();
  const ct = mimeType.toLowerCase();
  if (
    lower.includes(".m3u8") ||
    ct.includes("mpegurl") ||
    /\/manifests\/[^?\s]+\/master\.txt(\?|$)/i.test(lower) ||
    /hotstream\.club\/(?:list|m3u)\//i.test(lower)
  ) {
    return "hls";
  }
  if (lower.includes(".mpd") || ct.includes("dash+xml")) return "dash";
  if (lower.includes(".mp4") || lower.includes(".webm") || ct.includes("video/mp4")) return "mp4";
  return "other";
}

function cleanPageTitleFromHtml(html: string, fallbackUrl: string): string {
  try {
    const $ = cheerio.load(html);
    const h1 = $("h1").first().text().trim();
    if (h1 && h1.length >= 2 && h1.length <= 140) return h1;
    const ogTitle = $('meta[property="og:title"]').attr("content")?.trim();
    if (ogTitle && ogTitle.length >= 2) return ogTitle.replace(/(\s*[-|]\s*.*$)/, "").trim();
    const titleTag = $("title").first().text().trim();
    if (titleTag && titleTag.length >= 2) return titleTag.replace(/(\s*[-|]\s*.*$)/, "").trim();
  } catch {}
  return fallbackUrl;
}

function extractHumanNavigationAnchors(html: string, baseUrl: string): Array<{ href: string; text: string }> {
  const anchors: Array<{ href: string; text: string }> = [];
  const seen = new Set<string>();
  try {
    const baseHost = new URL(baseUrl).hostname.replace(/^www\./, "");
    const $ = cheerio.load(html);
    $("a[href]").each((_idx, el) => {
      if (anchors.length >= 50) return;
      const rawHref = $(el).attr("href") || "";
      if (!rawHref || rawHref.startsWith("#") || /^(javascript|mailto|tel):/i.test(rawHref)) return;
      let abs = "";
      try {
        abs = new URL(rawHref, baseUrl).toString();
      } catch {
        return;
      }
      if (!/^https?:\/\//i.test(abs) || abs === baseUrl || seen.has(abs)) return;
      if (isBlockedMediaDomainOrUrl(abs)) return;
      if (/\.(css|js|png|jpe?g|webp|gif|svg|ico|xml|pdf)(\?|$)/i.test(abs)) return;
      if (/\/(wp-json|oembed|login|register|kayit|uye-ol|iletisim|dmca|kvkk|gizlilik|account)\b/i.test(abs)) return;
      try {
        const h = new URL(abs).hostname.replace(/^www\./, "");
        if (h !== baseHost) return;
      } catch {
        return;
      }
      seen.add(abs);
      const text = ($(el).text() || $(el).attr("title") || "").replace(/\s+/g, " ").trim().slice(0, 80);
      anchors.push({ href: abs, text: text || abs });
    });
  } catch {}
  return anchors;
}

async function verifyAndPersistCandidates(params: {
  candidates: Array<{
    url: string;
    type: "hls" | "dash" | "mp4" | "other";
    mimeType: string;
    referer: string;
    titleHint?: string;
    extraHeaders?: Record<string, string>;
  }>;
  defaultTitle: string;
  cleanUrl: string;
  uaString: string;
  cookies: string;
  opts: {
    targetType?: BrowseTargetType;
    requirePlaybackValidation?: boolean;
    sourceLabel?: string;
  };
}): Promise<{ syncedStreams: TvBroSniffItem[]; rejectedCount: number }> {
  const sorted = [...params.candidates]
    .filter((c) => c.url && !isNonMediaTrapUrl(c.url) && !isAudioOnlyOrSubVariantUrl(c.url))
    .sort((a, b) => scoreVodCandidate(b.url) - scoreVodCandidate(a.url))
    .slice(0, 12);

  const syncedStreams: TvBroSniffItem[] = [];
  let rejectedCount = 0;

  for (const item of sorted) {
    const val = await validateStream(
      item.url,
      item.referer || params.cleanUrl,
      "TR",
      item.extraHeaders
    ).catch(() => null);

    if (val?.isAudioOnly || val?.isShortClip) {
      rejectedCount++;
      continue;
    }
    if (params.opts.requirePlaybackValidation && (!val || !val.ok || !val.isVideo)) {
      rejectedCount++;
      continue;
    }
    if (!params.opts.requirePlaybackValidation && val && !val.ok && !val.transientFailure && val.status >= 400) {
      rejectedCount++;
      continue;
    }

    const q = val ? normalizeVodQualityFields(val) : null;
    const itemTitle = item.titleHint || params.defaultTitle;
    const aiVerdict = await aiVerifyStreamPreAdmit("tvbro_playwright", {
      url: item.url,
      title: itemTitle,
      source: params.opts.sourceLabel || "TV-Bro Otonom Motoru",
      referer: item.referer || params.cleanUrl,
      type: params.opts.targetType && params.opts.targetType !== "auto" ? params.opts.targetType : undefined,
      bitrateKbps: val?.bitrateKbps ?? null,
      resolution: q?.resolution ?? null,
    });

    if (!aiVerdict.approved || isShortOrTrailer(aiVerdict.title, item.url)) {
      rejectedCount++;
      continue;
    }

    const persisted = persistCapturedStreamToDb({
      url: item.url,
      title: aiVerdict.title || itemTitle,
      referer: item.referer || params.cleanUrl,
      cookies: params.cookies,
      userAgent: item.extraHeaders?.["User-Agent"] || params.uaString,
      mimeType: item.mimeType,
      type: item.type,
      targetType:
        params.opts.targetType && params.opts.targetType !== "auto"
          ? params.opts.targetType
          : aiVerdict.type === "movie" || aiVerdict.type === "series"
          ? aiVerdict.type
          : "live_tv",
      quality: q?.qualityTier || aiVerdict.quality,
      resolution: q?.resolution,
      bitrateKbps: val?.bitrateKbps ?? null,
      variants: val?.variants ?? [],
      responseMs: val?.responseMs ?? 180,
      source: params.opts.sourceLabel || "TV-Bro Otonom Motoru",
    });

    syncedStreams.push({
      id: persisted?.id || Buffer.from(item.url).toString("base64").slice(0, 24),
      url: item.url,
      type: item.type,
      title: persisted?.persistedTitle || aiVerdict.title || itemTitle,
      category: persisted?.persistedCategory || aiVerdict.category,
      persistedType: persisted?.persistedType || aiVerdict.type,
      quality: q?.qualityTier || aiVerdict.quality,
      resolution: q?.resolution,
      referer: item.referer || params.cleanUrl,
      cookies: params.cookies,
      mimeType: item.mimeType,
      timestamp: new Date().toISOString(),
      dbSynced: Boolean(persisted),
      aiModel: `${aiVerdict.usedProvider}:${aiVerdict.usedModel}`,
    });
  }

  return { syncedStreams, rejectedCount };
}

/**
 * Non-Playwright Human-Like Autonomous Browser Engine:
 * Navigates websites directly over HTTP (with DoH + Cookie Vault), scores watch links via AI,
 * executes WordPress AJAX player tabs, decrypts SPG/FastPlay/HotStream players, and returns validated streams.
 */
export async function browseHumanHttpEngine(
  url: string,
  opts: {
    ua?: string;
    targetType?: BrowseTargetType;
    followAiLinks?: boolean;
    requirePlaybackValidation?: boolean;
    sourceLabel?: string;
  } = {}
): Promise<TvBroSniffResult & { blockedByWaf?: boolean }> {
  const cleanUrl = (url || "").trim();
  const uaKey = String(opts.ua || "tv").toLowerCase();
  const uaString = PLAYWRIGHT_UAS[uaKey] || PLAYWRIGHT_UAS.tv;

  if (!cleanUrl || !/^https?:\/\//i.test(cleanUrl) || isBlockedMediaDomainOrUrl(cleanUrl)) {
    return {
      success: false,
      pageTitle: "",
      ua: uaKey,
      engineMode: "http_human",
      streams: [],
      dbSyncedCount: 0,
      rejectedCount: 0,
      cookiesCount: 0,
      navigatedSubpages: [],
      httpSubpagesVisited: 0,
      f12NetworkLog: [],
      error: "Geçersiz veya engellenmiş URL",
    };
  }

  const f12NetworkLog: string[] = [];
  const res = await smartFetch(cleanUrl, {
    timeoutMs: 11000,
    kind: "document",
    country: "TR",
    attempts: 2,
    extraHeaders: { "User-Agent": uaString },
  });

  const effectiveUrl = res.finalUrl || cleanUrl;
  const blocked =
    !res.text ||
    res.status >= 400 ||
    res.text.includes("Just a moment...") ||
    res.text.includes("Checking your browser") ||
    res.text.includes("Attention Required!");

  if (blocked) {
    f12NetworkLog.push(`[HTTP-Human] ${res.status || 0} ${effectiveUrl} (WAF/CF tespit edildi -> CDP'ye devredilecek)`);
    return {
      success: false,
      blockedByWaf: true,
      pageTitle: "",
      ua: uaKey,
      engineMode: "http_human",
      streams: [],
      dbSyncedCount: 0,
      rejectedCount: 0,
      cookiesCount: 0,
      navigatedSubpages: [],
      httpSubpagesVisited: 0,
      f12NetworkLog,
      error: `HTTP ${res.status || 0} WAF/Cloudflare koruması`,
    };
  }

  f12NetworkLog.push(`[HTTP-Human] ${res.status} GET ${effectiveUrl} (${res.ms}ms)`);
  let bestTitle = cleanPageTitleFromHtml(res.text!, effectiveUrl);
  const candidateMap = new Map<
    string,
    {
      url: string;
      type: "hls" | "dash" | "mp4" | "other";
      mimeType: string;
      referer: string;
      titleHint?: string;
      extraHeaders?: Record<string, string>;
    }
  >();

  const addExtracted = (
    streams: string[],
    refererUrl: string,
    titleHint: string,
    extraHeadersByUrl: Record<string, Record<string, string>>,
    notes: string[]
  ) => {
    for (const note of notes) f12NetworkLog.push(`[HTTP-Human] ${note}`);
    for (const sUrl of streams) {
      if (!sUrl || isNonMediaTrapUrl(sUrl) || isAudioOnlyOrSubVariantUrl(sUrl)) continue;
      if (!candidateMap.has(sUrl)) {
        candidateMap.set(sUrl, {
          url: sUrl,
          type: classifyMediaFormat(sUrl),
          mimeType: "application/vnd.apple.mpegurl",
          referer: refererUrl,
          titleHint,
          extraHeaders: extraHeadersByUrl[sUrl],
        });
      }
    }
  };

  // Step 1: Extract players directly from main page
  const mainExt = await extractStaticPlayerStreams(res.text!, effectiveUrl);
  addExtracted(mainExt.streams, effectiveUrl, bestTitle, mainExt.extraHeadersByUrl, mainExt.debugNotes);

  // Step 2: Human-like link traversal when main page is a catalog/home page
  const navigatedSubpages: string[] = [];
  if (opts.followAiLinks !== false && candidateMap.size === 0) {
    const anchors = extractHumanNavigationAnchors(res.text!, effectiveUrl);
    if (anchors.length > 0) {
      const navPlan = await aiPlanTvBroNavigation(effectiveUrl, anchors);
      for (const subUrl of navPlan.targetUrls.slice(0, 3)) {
        navigatedSubpages.push(subUrl);
        const subRes = await smartFetch(subUrl, {
          timeoutMs: 9000,
          referer: effectiveUrl,
          kind: "document",
          country: "TR",
          attempts: 1,
          extraHeaders: { "User-Agent": uaString },
        });
        const subEff = subRes.finalUrl || subUrl;
        f12NetworkLog.push(`[HTTP-Human] ${subRes.status} NAV ${subEff} (${subRes.ms}ms)`);
        if (subRes.text && subRes.status > 0 && subRes.status < 400 && !subRes.text.includes("Just a moment...")) {
          const subTitle = cleanPageTitleFromHtml(subRes.text, subEff);
          const subExt = await extractStaticPlayerStreams(subRes.text, subEff);
          addExtracted(subExt.streams, subEff, subTitle, subExt.extraHeadersByUrl, subExt.debugNotes);
          if (candidateMap.size > 0) {
            bestTitle = subTitle;
            break;
          }
        }
      }
    }
  }

  const { syncedStreams, rejectedCount } = await verifyAndPersistCandidates({
    candidates: Array.from(candidateMap.values()),
    defaultTitle: bestTitle,
    cleanUrl: effectiveUrl,
    uaString,
    cookies: "",
    opts: {
      targetType: opts.targetType,
      requirePlaybackValidation: opts.requirePlaybackValidation,
      sourceLabel: opts.sourceLabel || "TV-Bro HTTP İnsan Motoru",
    },
  });

  if (syncedStreams.length > 0) {
    recordDomainOutcome(cleanUrl, "success");
  }

  return {
    success: true,
    pageTitle: bestTitle,
    ua: uaKey,
    engineMode: "http_human",
    streams: syncedStreams,
    dbSyncedCount: syncedStreams.filter((s) => s.dbSynced).length,
    rejectedCount,
    cookiesCount: 0,
    navigatedSubpages,
    httpSubpagesVisited: navigatedSubpages.length,
    cdpEventsCaptured: 0,
    f12NetworkLog: f12NetworkLog.slice(0, 25),
  };
}

async function collectFromPageWithPlaywright(
  page: any,
  targetUrl: string,
  timeoutMs: number,
  captured: Map<
    string,
    { url: string; type: "hls" | "dash" | "mp4" | "other"; mimeType: string; referer: string }
  >
): Promise<{
  pageTitle: string;
  htmlContent: string;
  extraFrameHtmls: Array<{ url: string; html: string }>;
  anchors: Array<{ href: string; text: string }>;
}> {
  try {
    await page.goto(targetUrl, { waitUntil: "domcontentloaded", timeout: Math.min(timeoutMs, 14000) });
  } catch {
    /* partial page load still triggers background player network requests */
  }

  // Click WordPress AJAX source tabs if present (HDFilmCehennemi SetPlay / FastPlay tabs)
  await page
    .evaluate(() => {
      const btns = Array.from(document.querySelectorAll("a[data-post-id], button[data-post-id], .sourceslist a, .player-tabs a"));
      for (const b of btns.slice(0, 2)) {
        try {
          (b as HTMLElement).click();
        } catch {}
      }
    })
    .catch(() => {});

  for (const sel of PLAY_BUTTON_SELECTORS) {
    try {
      const loc = page.locator(sel).first();
      if (await loc.isVisible({ timeout: 220 })) {
        await loc.click({ timeout: 450 });
        break;
      }
    } catch {}
  }

  await page.waitForTimeout(2200);

  const extraFrameHtmls: Array<{ url: string; html: string }> = [];
  const frames = [page.mainFrame(), ...page.frames()];
  for (const frame of frames) {
    try {
      const fUrl = frame.url() || "";
      if (fUrl && /fastplay\.|setplay\.|hotstream\.club/i.test(fUrl)) {
        const fHtml = await frame.content().catch(() => "");
        if (fHtml) extraFrameHtmls.push({ url: fUrl, html: fHtml });
      }
      const domUrls = await frame.evaluate(() => {
        const found: string[] = [];
        document.querySelectorAll("video, video source, source").forEach((el: any) => {
          const src = el.currentSrc || el.src || el.getAttribute("src");
          if (src && !src.startsWith("blob:")) found.push(src);
        });
        return found;
      });
      for (const u of domUrls) {
        if (!u || isNonMediaTrapUrl(u) || isAudioOnlyOrSubVariantUrl(u)) continue;
        if (!captured.has(u)) {
          captured.set(u, {
            url: u,
            type: classifyMediaFormat(u, "video/mp4"),
            mimeType: "video/mp4",
            referer: fUrl || targetUrl,
          });
        }
      }
    } catch {}
  }

  const pageTitle = (await page.title().catch(() => "")) || targetUrl;
  const htmlContent = await page.content().catch(() => "");
  const anchors = await page
    .evaluate(() => {
      const out: Array<{ href: string; text: string }> = [];
      document.querySelectorAll("a[href]").forEach((el: any) => {
        if (out.length >= 60) return;
        const href = el.href;
        const text = (el.textContent || "").trim();
        if (href && href.startsWith("http")) out.push({ href, text });
      });
      return out;
    })
    .catch(() => [] as Array<{ href: string; text: string }>);

  return { pageTitle, htmlContent, extraFrameHtmls, anchors };
}

/**
 * Chrome F12 Developer Mode (CDP) Network Engine over Headless Chromium.
 */
export async function sniffUrlWithTvBroPlaywright(
  url: string,
  opts: {
    timeoutMs?: number;
    ua?: string;
    targetType?: BrowseTargetType;
    followAiLinks?: boolean;
    requirePlaybackValidation?: boolean;
    sourceLabel?: string;
  } = {}
): Promise<TvBroSniffResult> {
  const cleanUrl = (url || "").trim();
  const uaKey = String(opts.ua || "tv").toLowerCase();
  const uaString = PLAYWRIGHT_UAS[uaKey] || PLAYWRIGHT_UAS.tv;

  if (!cleanUrl || !/^https?:\/\//i.test(cleanUrl)) {
    return {
      success: false,
      pageTitle: "",
      ua: uaKey,
      engineMode: "cdp_playwright",
      streams: [],
      dbSyncedCount: 0,
      rejectedCount: 0,
      cookiesCount: 0,
      navigatedSubpages: [],
      error: "Geçerli URL gerekli",
    };
  }
  if (isBlockedMediaDomainOrUrl(cleanUrl)) {
    return {
      success: false,
      pageTitle: "",
      ua: uaKey,
      engineMode: "cdp_playwright",
      streams: [],
      dbSyncedCount: 0,
      rejectedCount: 0,
      cookiesCount: 0,
      navigatedSubpages: [],
      error: "Archive.org veya engellenmiş alan adı taranamaz",
    };
  }

  const exe = resolveChromiumBinary();
  if (!exe) {
    return {
      success: false,
      pageTitle: "",
      ua: uaKey,
      engineMode: "cdp_playwright",
      streams: [],
      dbSyncedCount: 0,
      rejectedCount: 0,
      cookiesCount: 0,
      navigatedSubpages: [],
      error: "Headless Chromium ikili dosyası bulunamadı",
    };
  }

  const timeoutMs = Math.max(6000, Math.min(opts.timeoutMs ?? 15000, 25000));

  const crawlOutput = await withPlaywrightSlot<{
    ok: boolean;
    pageTitle: string;
    cookies: string;
    candidates: Array<{
      url: string;
      type: "hls" | "dash" | "mp4" | "other";
      mimeType: string;
      referer: string;
      extraHeaders?: Record<string, string>;
    }>;
    navigatedSubpages: string[];
    cdpEventsCaptured: number;
    f12NetworkLog: string[];
    error?: string;
  }>(
    async (executablePath) => {
      let browser: any = null;
      try {
        const { chromium } = await import("playwright");
        browser = await chromium.launch({
          executablePath,
          headless: true,
          args: [
            "--no-sandbox",
            "--disable-setuid-sandbox",
            "--disable-dev-shm-usage",
            "--disable-blink-features=AutomationControlled",
          ],
        });

        const context = await browser.newContext({
          userAgent: uaString,
          viewport: uaKey === "mobile" ? { width: 412, height: 915 } : { width: 1280, height: 720 },
          locale: "tr-TR",
          ignoreHTTPSErrors: true,
        });

        const vaultCookies = getPlaywrightCookiesForUrl(cleanUrl);
        if (vaultCookies.length > 0) {
          await context.addCookies(vaultCookies).catch(async () => {
            for (const ck of vaultCookies) {
              try {
                await context.addCookies([ck]);
              } catch {}
            }
          });
        }

        const page = await context.newPage();
        await page.addInitScript(() => {
          try {
            Object.defineProperty(navigator, "webdriver", { get: () => undefined });
          } catch {}
        });

        const captured = new Map<
          string,
          { url: string; type: "hls" | "dash" | "mp4" | "other"; mimeType: string; referer: string; extraHeaders?: Record<string, string> }
        >();
        const f12NetworkLog: string[] = [];
        let cdpEventsCaptured = 0;
        const pendingCdpChecks: Promise<void>[] = [];

        const recordCandidate = (
          reqUrl: string,
          mimeType: string,
          referer: string,
          extraHeaders?: Record<string, string>
        ) => {
          if (!reqUrl || isNonMediaTrapUrl(reqUrl) || isAudioOnlyOrSubVariantUrl(reqUrl)) return;
          const lower = reqUrl.toLowerCase();
          if (/setplay\.skin\/player|fastplay\.[^/]+\/video\/|hotstream\.club\/embed\//i.test(lower)) return;
          if (
            lower.includes(".m3u8") ||
            lower.includes(".mpd") ||
            lower.includes(".mp4") ||
            lower.includes(".webm") ||
            /\/manifests\/[^?\s]+\/master\.txt(\?|$)/i.test(lower) ||
            /hotstream\.club\/(?:list|m3u)\//i.test(lower) ||
            mimeType.includes("mpegurl") ||
            mimeType.includes("dash+xml") ||
            mimeType.includes("video/")
          ) {
            const type = classifyMediaFormat(reqUrl, mimeType);
            const existing = captured.get(reqUrl);
            if (!existing) {
              captured.set(reqUrl, { url: reqUrl, type, mimeType, referer, extraHeaders });
              f12NetworkLog.push(`[F12-CAPTURE] ${type.toUpperCase()} ${reqUrl.slice(0, 120)}`);
            } else if (extraHeaders && !existing.extraHeaders) {
              existing.extraHeaders = extraHeaders;
            }
          }
        };

        // Attach Chrome F12 DevTools Protocol (CDP) Network Monitor
        try {
          const cdp = await context.newCDPSession(page);
          await cdp.send("Network.enable");
          const cdpPendingBodies = new Map<string, { url: string; ct: string; status: number }>();

          cdp.on("Network.requestWillBeSent", (ev: any) => {
            cdpEventsCaptured++;
            const rUrl = ev?.request?.url || "";
            const reqHdrs = ev?.request?.headers || {};
            const ref = reqHdrs.Referer || reqHdrs.referer || cleanUrl;
            const xsp = reqHdrs["X-Sp"] || reqHdrs["x-sp"];
            const orig = reqHdrs.Origin || reqHdrs.origin;
            const extraHdrs = xsp
              ? {
                  Referer: ref,
                  ...(orig ? { Origin: orig } : {}),
                  "X-Sp": xsp,
                }
              : undefined;
            recordCandidate(rUrl, "", ref, extraHdrs);
          });

          cdp.on("Network.responseReceived", (ev: any) => {
            cdpEventsCaptured++;
            const resUrl = ev?.response?.url || "";
            const status = Number(ev?.response?.status || 0);
            const hdrs = ev?.response?.headers || {};
            const ct = String(hdrs["content-type"] || hdrs["Content-Type"] || "").toLowerCase();
            if (!resUrl || status < 200 || status >= 400) return;

            recordCandidate(resUrl, ct, cleanUrl);
            const shouldInspectBody =
              ct.includes("mpegurl") ||
              ct.includes("text/plain") ||
              (ct.includes("text/html") && /\/(?:list|m3u|hls|playlist|embed|player|video)\//i.test(resUrl)) ||
              /admin-ajax\.php/i.test(resUrl) ||
              ct.includes("application/json");
            if (shouldInspectBody && !/\.(js|css|svg|png|jpe?g|webp|woff)/i.test(resUrl)) {
              cdpPendingBodies.set(ev.requestId, { url: resUrl, ct, status });
            }
          });

          cdp.on("Network.loadingFinished", (ev: any) => {
            const meta = cdpPendingBodies.get(ev.requestId);
            if (!meta) return;
            cdpPendingBodies.delete(ev.requestId);
            const task = cdp
              .send("Network.getResponseBody", { requestId: ev.requestId })
              .then((bodyRes: any) => {
                const bodyText = bodyRes?.base64Encoded
                  ? Buffer.from(bodyRes.body || "", "base64").toString("utf8")
                  : String(bodyRes?.body || "");
                if (!bodyText) return;
                if (bodyText.includes("#EXTM3U")) {
                  if (!isNonMediaTrapUrl(meta.url) && !isAudioOnlyOrSubVariantUrl(meta.url) && !captured.has(meta.url)) {
                    captured.set(meta.url, {
                      url: meta.url,
                      type: "hls",
                      mimeType: "application/vnd.apple.mpegurl",
                      referer: cleanUrl,
                    });
                    f12NetworkLog.push(`[F12-CDP-BODY] #EXTM3U @ ${meta.url.slice(0, 120)}`);
                  }
                  return;
                }
                const expanded = unpackJs(bodyText.replace(/\\\//g, "/"));
                for (const foundUrl of deepExtract(expanded, meta.url)) {
                  recordCandidate(foundUrl, "application/vnd.apple.mpegurl", meta.url);
                }
              })
              .catch(() => {});
            pendingCdpChecks.push(task);
          });
        } catch {}

        page.on("request", (req: any) => {
          recordCandidate(req.url(), "", req.headers()["referer"] || cleanUrl);
        });
        page.on("response", (res: any) => {
          const mimeType = (res.headers()["content-type"] || "").toLowerCase();
          recordCandidate(res.url(), mimeType, cleanUrl);
        });

        const mainRes = await collectFromPageWithPlaywright(page, cleanUrl, timeoutMs, captured);
        await Promise.allSettled(pendingCdpChecks.splice(0));

        // Hybrid frame/DOM pass: mint fresh FastPlay X-Sp / HotStream AES headers from rendered iframe HTML
        for (const fItem of mainRes.extraFrameHtmls) {
          const fExt = await extractStaticPlayerStreams(fItem.html, fItem.url);
          for (const u of fExt.streams) {
            recordCandidate(u, "application/vnd.apple.mpegurl", fItem.url, fExt.extraHeadersByUrl[u]);
          }
        }
        if (captured.size === 0 && mainRes.htmlContent) {
          const domExt = await extractStaticPlayerStreams(mainRes.htmlContent, page.url() || cleanUrl);
          for (const u of domExt.streams) {
            recordCandidate(u, "application/vnd.apple.mpegurl", page.url() || cleanUrl, domExt.extraHeadersByUrl[u]);
          }
        }

        let bestTitle = mainRes.pageTitle;
        const navigatedSubpages: string[] = [];

        // If landing page had no direct playable stream, use TV-Bro AI Navigation Agent to visit watch/player subpages
        if (opts.followAiLinks !== false && captured.size === 0 && mainRes.anchors.length > 0) {
          const navPlan = await aiPlanTvBroNavigation(cleanUrl, mainRes.anchors);
          for (const subUrl of navPlan.targetUrls.slice(0, 3)) {
            navigatedSubpages.push(subUrl);
            const subRes = await collectFromPageWithPlaywright(page, subUrl, Math.min(timeoutMs, 11000), captured);
            await Promise.allSettled(pendingCdpChecks.splice(0));
            for (const fItem of subRes.extraFrameHtmls) {
              const fExt = await extractStaticPlayerStreams(fItem.html, fItem.url);
              for (const u of fExt.streams) {
                recordCandidate(u, "application/vnd.apple.mpegurl", fItem.url, fExt.extraHeadersByUrl[u]);
              }
            }
            if (captured.size === 0 && subRes.htmlContent) {
              const subExt = await extractStaticPlayerStreams(subRes.htmlContent, page.url() || subUrl);
              for (const u of subExt.streams) {
                recordCandidate(u, "application/vnd.apple.mpegurl", page.url() || subUrl, subExt.extraHeadersByUrl[u]);
              }
            }
            if (captured.size > 0 && subRes.pageTitle) {
              bestTitle = subRes.pageTitle;
              break;
            }
          }
        }

        const cookies = (await context.cookies().catch(() => []))
          .map((c: any) => `${c.name}=${c.value}`)
          .join("; ");

        await browser.close();
        browser = null;

        return {
          ok: true,
          pageTitle: bestTitle || cleanUrl,
          cookies,
          candidates: Array.from(captured.values()),
          navigatedSubpages,
          cdpEventsCaptured,
          f12NetworkLog: f12NetworkLog.slice(0, 25),
        };
      } catch (err: any) {
        if (browser) {
          try {
            await browser.close();
          } catch {}
        }
        return {
          ok: false,
          pageTitle: "",
          cookies: "",
          candidates: [],
          navigatedSubpages: [],
          cdpEventsCaptured: 0,
          f12NetworkLog: [],
          error: err?.message || "Playwright tarama hatası",
        };
      }
    },
    {
      ok: false,
      pageTitle: "",
      cookies: "",
      candidates: [],
      navigatedSubpages: [],
      cdpEventsCaptured: 0,
      f12NetworkLog: [],
      error: "Playwright slotu müsait değil",
    }
  );

  if (!crawlOutput.ok) {
    recordDomainOutcome(cleanUrl, "timeout");
    return {
      success: false,
      pageTitle: "",
      ua: uaKey,
      engineMode: "cdp_playwright",
      streams: [],
      dbSyncedCount: 0,
      rejectedCount: 0,
      cookiesCount: 0,
      navigatedSubpages: crawlOutput.navigatedSubpages,
      cdpEventsCaptured: crawlOutput.cdpEventsCaptured,
      f12NetworkLog: crawlOutput.f12NetworkLog,
      error: crawlOutput.error,
    };
  }

  recordDomainOutcome(cleanUrl, "success");

  const { syncedStreams, rejectedCount } = await verifyAndPersistCandidates({
    candidates: crawlOutput.candidates,
    defaultTitle: crawlOutput.pageTitle,
    cleanUrl,
    uaString,
    cookies: crawlOutput.cookies,
    opts: {
      targetType: opts.targetType,
      requirePlaybackValidation: opts.requirePlaybackValidation,
      sourceLabel: opts.sourceLabel || "TV-Bro F12 CDP Playwright Ajanı",
    },
  });

  return {
    success: true,
    pageTitle: crawlOutput.pageTitle,
    ua: uaKey,
    engineMode: "cdp_playwright",
    streams: syncedStreams,
    dbSyncedCount: syncedStreams.filter((s) => s.dbSynced).length,
    rejectedCount,
    cookiesCount: crawlOutput.cookies ? crawlOutput.cookies.split(";").length : 0,
    navigatedSubpages: crawlOutput.navigatedSubpages,
    cdpEventsCaptured: crawlOutput.cdpEventsCaptured,
    f12NetworkLog: crawlOutput.f12NetworkLog,
  };
}

/**
 * Unified Dual-Mode TV-Bro Engine:
 * Mode "auto" tries Non-Playwright HTTP Human Engine first, then escalates to Chrome F12 CDP Playwright
 * if HTTP encountered WAF/Cloudflare or returned 0 valid streams.
 */
export async function sniffUrlWithTvBroUnified(
  url: string,
  opts: {
    mode?: "auto" | "http" | "playwright";
    timeoutMs?: number;
    ua?: string;
    targetType?: BrowseTargetType;
    followAiLinks?: boolean;
    requirePlaybackValidation?: boolean;
    sourceLabel?: string;
  } = {}
): Promise<TvBroSniffResult> {
  const mode = opts.mode || "auto";
  if (mode === "playwright") {
    return sniffUrlWithTvBroPlaywright(url, opts);
  }

  const httpRes = await browseHumanHttpEngine(url, opts);
  if (mode === "http" || (httpRes.success && httpRes.streams.length > 0)) {
    return httpRes;
  }

  // Escalate to Chrome F12 CDP Playwright
  const pwRes = await sniffUrlWithTvBroPlaywright(url, opts);
  const combinedLogs = [
    ...(httpRes.f12NetworkLog || []),
    ...(pwRes.f12NetworkLog || []),
  ].slice(0, 30);

  return {
    ...pwRes,
    engineMode:
      (httpRes.httpSubpagesVisited || 0) > 0 || !httpRes.blockedByWaf ? "hybrid" : "cdp_playwright",
    httpSubpagesVisited: httpRes.httpSubpagesVisited || 0,
    navigatedSubpages: Array.from(new Set([...(httpRes.navigatedSubpages || []), ...(pwRes.navigatedSubpages || [])])),
    f12NetworkLog: combinedLogs,
  };
}

export async function runAutonomousTvBroAgent(opts: {
  customUrl?: string;
  siteId?: string;
  maxTargets?: number;
} = {}): Promise<TvBroAgentRunSummary> {
  const summary: TvBroAgentRunSummary = {
    targetsVisited: 0,
    subpagesVisited: 0,
    capturedCount: 0,
    verifiedAdmitted: 0,
    rejectedCount: 0,
    usedModels: [],
    engineMode: "hybrid",
    cdpEventsCaptured: 0,
    ranAt: new Date().toISOString(),
    lastError: null,
  };

  const modelSet = new Set<string>();
  const targetsToScan: Array<{ id?: string; url: string; label: string }> = [];

  if (opts.customUrl && /^https?:\/\//i.test(opts.customUrl.trim())) {
    targetsToScan.push({ url: opts.customUrl.trim(), label: "TV-Bro Özel Hedef" });
  } else if (opts.siteId) {
    const all = listPoolSites({ activeOnly: false });
    const found = all.find((s) => s.id === opts.siteId);
    if (found) targetsToScan.push({ id: found.id, url: found.url, label: found.label });
  } else {
    const kindRank = (kind: string) => (kind === "tvbro_target" ? 0 : kind === "portal" ? 1 : kind === "auto" ? 2 : 3);
    const pool = listPoolSites({
      activeOnly: true,
      kinds: ["tvbro_target", "portal", "forum", "auto"],
    })
      .filter((s) => !isBlockedMediaDomainOrUrl(s.url) && !isDomainCooledDown(s.url).cooledDown)
      .sort((a, b) => {
        const aUnvisited = a.last_crawled_at ? 1 : 0;
        const bUnvisited = b.last_crawled_at ? 1 : 0;
        if (aUnvisited !== bUnvisited) return aUnvisited - bUnvisited;
        return kindRank(a.kind) - kindRank(b.kind);
      });
    for (const s of pool.slice(0, opts.maxTargets ?? 2)) {
      targetsToScan.push({ id: s.id, url: s.url, label: s.label });
    }
  }

  for (const target of targetsToScan) {
    if (isBlockedMediaDomainOrUrl(target.url)) continue;
    summary.targetsVisited++;
    if (target.id) markPoolSiteCrawled(target.id);

    const sniffRes = await sniffUrlWithTvBroUnified(target.url, {
      mode: "auto",
      timeoutMs: 14000,
      ua: "tv",
      targetType: "auto",
      followAiLinks: true,
      requirePlaybackValidation: true,
      sourceLabel: `TV-Bro Otonom (${target.label})`,
    });

    summary.subpagesVisited += sniffRes.navigatedSubpages.length;
    summary.capturedCount += sniffRes.streams.length + sniffRes.rejectedCount;
    summary.verifiedAdmitted += sniffRes.dbSyncedCount;
    summary.rejectedCount += sniffRes.rejectedCount;
    summary.cdpEventsCaptured = (summary.cdpEventsCaptured || 0) + (sniffRes.cdpEventsCaptured || 0);
    if (sniffRes.engineMode) summary.engineMode = sniffRes.engineMode;
    if (!sniffRes.success && sniffRes.error) {
      summary.lastError = sniffRes.error;
    }
    for (const s of sniffRes.streams) {
      if (s.aiModel) modelSet.add(s.aiModel);
    }
  }

  summary.usedModels = Array.from(modelSet);

  const db = getRawDb();
  try {
    db.prepare(
      `INSERT INTO engine_settings (key, value, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
    ).run(TVBRO_HEARTBEAT_KEY, JSON.stringify(summary), summary.ranAt);

    db.prepare(
      `INSERT INTO scraper_logs (level, phase, message, meta, created_at)
       VALUES (?, 'tvbro_agent', ?, ?, ?)`
    ).run(
      summary.verifiedAdmitted > 0 ? "ok" : "info",
      `Otonom TV-Bro Motoru (${summary.engineMode}): ${summary.targetsVisited} hedef (+${summary.subpagesVisited} alt sayfa) tarandı → ${summary.verifiedAdmitted} doğrulanmış akış eklendi (${summary.rejectedCount} elendi, ${summary.cdpEventsCaptured || 0} F12 CDP olayı).`,
      JSON.stringify(summary),
      summary.ranAt
    );
  } catch {}

  return summary;
}

export function getTvBroEngineStatus() {
  const db = getRawDb();
  let heartbeat: TvBroAgentRunSummary | null = null;
  try {
    const row = db
      .prepare(`SELECT value FROM engine_settings WHERE key = ?`)
      .get(TVBRO_HEARTBEAT_KEY) as { value?: string } | undefined;
    if (row?.value) heartbeat = JSON.parse(row.value);
  } catch {}

  const poolSites = listPoolSites();
  const recentStreams = listTvBroDbStreams(40);
  const capturedCountRow = db
    .prepare(
      `SELECT count(*) as c FROM autonomous_streams
       WHERE (source LIKE '%TV-Bro%' OR id LIKE 'tvbro_%') AND status = 'active'`
    )
    .get() as { c: number } | undefined;

  const recentLogs = db
    .prepare(
      `SELECT id, level, phase, message, created_at FROM scraper_logs
       WHERE phase IN ('tvbro_agent', 'forum_crawler')
       ORDER BY id DESC LIMIT 12`
    )
    .all() as Array<{ id: number; level: string; phase: string; message: string; created_at: string }>;

  const chromiumBin = resolveChromiumBinary();

  return {
    httpHumanEngineReady: true,
    cdpNetworkMonitorReady: Boolean(chromiumBin),
    playwrightReady: Boolean(chromiumBin),
    chromiumBinary: chromiumBin ? chromiumBin.split("/").pop() || "chromium" : null,
    heartbeat,
    activeTargetsCount: poolSites.filter((p) => p.active === 1).length,
    totalTargetsCount: poolSites.length,
    capturedStreamsCount: Number(capturedCountRow?.c || 0),
    recentStreams,
    recentLogs,
  };
}
