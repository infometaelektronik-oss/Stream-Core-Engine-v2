/**
 * Embedded Autonomous TV-Bro + Playwright AI Agent
 * Integrated directly inside Core Stream Engine & Background Scheduler.
 * Visits portal/forum/custom URLs via shared Chromium semaphore (withPlaywrightSlot),
 * navigates watch pages using AI navigation planning, intercepts HLS/DASH/MP4 network
 * streams, verifies real playback + AI Pre-Admit Gate, and persists working streams.
 */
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
import { resolveChromiumBinary, withPlaywrightSlot } from "./fetch.server";
import { isShortOrTrailer } from "./regex.server";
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
  streams: TvBroSniffItem[];
  dbSyncedCount: number;
  rejectedCount: number;
  cookiesCount: number;
  navigatedSubpages: string[];
  error?: string;
}

export interface TvBroAgentRunSummary {
  targetsVisited: number;
  subpagesVisited: number;
  capturedCount: number;
  verifiedAdmitted: number;
  rejectedCount: number;
  usedModels: string[];
  ranAt: string;
  lastError: string | null;
}

async function collectFromPageWithPlaywright(
  page: any,
  targetUrl: string,
  timeoutMs: number,
  captured: Map<string, { url: string; type: "hls" | "dash" | "mp4" | "other"; mimeType: string; referer: string }>
): Promise<{ pageTitle: string; anchors: Array<{ href: string; text: string }> }> {
  try {
    await page.goto(targetUrl, { waitUntil: "domcontentloaded", timeout: Math.min(timeoutMs, 14000) });
  } catch {
    /* partial page load still triggers background player network requests */
  }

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

  const frames = [page.mainFrame(), ...page.frames()];
  for (const frame of frames) {
    try {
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
        const lower = u.toLowerCase();
        const type: "hls" | "dash" | "mp4" | "other" = lower.includes(".m3u8")
          ? "hls"
          : lower.includes(".mpd")
          ? "dash"
          : lower.includes(".mp4")
          ? "mp4"
          : "other";
        if (!captured.has(u)) {
          captured.set(u, { url: u, type, mimeType: "video/mp4", referer: frame.url() || targetUrl });
        }
      }
    } catch {}
  }

  const pageTitle = (await page.title().catch(() => "")) || targetUrl;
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

  return { pageTitle, anchors };
}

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
    candidates: Array<{ url: string; type: "hls" | "dash" | "mp4" | "other"; mimeType: string; referer: string }>;
    navigatedSubpages: string[];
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
          { url: string; type: "hls" | "dash" | "mp4" | "other"; mimeType: string; referer: string }
        >();

        const recordCandidate = (reqUrl: string, mimeType: string, referer: string) => {
          if (!reqUrl || isNonMediaTrapUrl(reqUrl) || isAudioOnlyOrSubVariantUrl(reqUrl)) return;
          const lower = reqUrl.toLowerCase();
          if (
            lower.includes(".m3u8") ||
            lower.includes(".mpd") ||
            lower.includes(".mp4") ||
            lower.includes(".webm") ||
            /\/manifests\/[^?\s]+\/master\.txt(\?|$)/i.test(lower) ||
            mimeType.includes("mpegurl") ||
            mimeType.includes("dash+xml") ||
            mimeType.includes("video/")
          ) {
            const type: "hls" | "dash" | "mp4" | "other" =
              lower.includes(".m3u8") || mimeType.includes("mpegurl") || /\/manifests\/[^?\s]+\/master\.txt(\?|$)/i.test(lower)
                ? "hls"
                : lower.includes(".mpd") || mimeType.includes("dash+xml")
                ? "dash"
                : lower.includes(".mp4") || mimeType.includes("video/mp4")
                ? "mp4"
                : "other";
            if (!captured.has(reqUrl)) {
              captured.set(reqUrl, { url: reqUrl, type, mimeType, referer });
            }
          }
        };

        page.on("request", (req: any) => {
          recordCandidate(req.url(), "", req.headers()["referer"] || cleanUrl);
        });
        page.on("response", (res: any) => {
          const mimeType = (res.headers()["content-type"] || "").toLowerCase();
          recordCandidate(res.url(), mimeType, cleanUrl);
        });

        const mainRes = await collectFromPageWithPlaywright(page, cleanUrl, timeoutMs, captured);
        let bestTitle = mainRes.pageTitle;
        const navigatedSubpages: string[] = [];

        // If landing page had no direct playable stream, use TV-Bro AI Navigation Agent to visit watch/player subpages
        if (opts.followAiLinks !== false && captured.size === 0 && mainRes.anchors.length > 0) {
          const navPlan = await aiPlanTvBroNavigation(cleanUrl, mainRes.anchors);
          for (const subUrl of navPlan.targetUrls.slice(0, 2)) {
            navigatedSubpages.push(subUrl);
            const subRes = await collectFromPageWithPlaywright(page, subUrl, Math.min(timeoutMs, 11000), captured);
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
      error: "Playwright slotu müsait değil",
    }
  );

  if (!crawlOutput.ok) {
    recordDomainOutcome(cleanUrl, "timeout");
    return {
      success: false,
      pageTitle: "",
      ua: uaKey,
      streams: [],
      dbSyncedCount: 0,
      rejectedCount: 0,
      cookiesCount: 0,
      navigatedSubpages: crawlOutput.navigatedSubpages,
      error: crawlOutput.error,
    };
  }

  recordDomainOutcome(cleanUrl, "success");

  const sortedCandidates = crawlOutput.candidates
    .sort((a, b) => scoreVodCandidate(b.url) - scoreVodCandidate(a.url))
    .slice(0, 12);

  const syncedStreams: TvBroSniffItem[] = [];
  let rejectedCount = 0;

  for (const item of sortedCandidates) {
    const val = await validateStream(item.url, item.referer || cleanUrl, "TR").catch(() => null);
    if (val?.isAudioOnly || val?.isShortClip) {
      rejectedCount++;
      continue;
    }
    if (opts.requirePlaybackValidation && (!val || !val.ok || !val.isVideo)) {
      rejectedCount++;
      continue;
    }

    const q = val ? normalizeVodQualityFields(val) : null;
    const aiVerdict = await aiVerifyStreamPreAdmit("tvbro_playwright", {
      url: item.url,
      title: crawlOutput.pageTitle,
      source: opts.sourceLabel || "TV-Bro Otonom Playwright Ajanı",
      referer: item.referer || cleanUrl,
      type: opts.targetType && opts.targetType !== "auto" ? opts.targetType : undefined,
      bitrateKbps: val?.bitrateKbps ?? null,
      resolution: q?.resolution ?? null,
    });

    if (!aiVerdict.approved || isShortOrTrailer(aiVerdict.title, item.url)) {
      rejectedCount++;
      continue;
    }

    const persisted = persistCapturedStreamToDb({
      url: item.url,
      title: aiVerdict.title || crawlOutput.pageTitle,
      referer: item.referer || cleanUrl,
      cookies: crawlOutput.cookies,
      userAgent: uaString,
      mimeType: item.mimeType,
      type: item.type,
      targetType:
        opts.targetType && opts.targetType !== "auto"
          ? opts.targetType
          : (aiVerdict.type === "movie" || aiVerdict.type === "series" ? aiVerdict.type : "live_tv"),
      quality: q?.qualityTier || aiVerdict.quality,
      resolution: q?.resolution,
      bitrateKbps: val?.bitrateKbps ?? null,
      variants: val?.variants ?? [],
      responseMs: val?.responseMs ?? 180,
      source: opts.sourceLabel || "TV-Bro Otonom Playwright Ajanı",
    });

    syncedStreams.push({
      id: persisted?.id || Buffer.from(item.url).toString("base64").slice(0, 24),
      url: item.url,
      type: item.type,
      title: persisted?.persistedTitle || aiVerdict.title || crawlOutput.pageTitle,
      category: persisted?.persistedCategory || aiVerdict.category,
      persistedType: persisted?.persistedType || aiVerdict.type,
      quality: q?.qualityTier || aiVerdict.quality,
      resolution: q?.resolution,
      referer: item.referer || cleanUrl,
      cookies: crawlOutput.cookies,
      mimeType: item.mimeType,
      timestamp: new Date().toISOString(),
      dbSynced: Boolean(persisted),
      aiModel: `${aiVerdict.usedProvider}:${aiVerdict.usedModel}`,
    });
  }

  return {
    success: true,
    pageTitle: crawlOutput.pageTitle,
    ua: uaKey,
    streams: syncedStreams,
    dbSyncedCount: syncedStreams.filter((s) => s.dbSynced).length,
    rejectedCount,
    cookiesCount: crawlOutput.cookies ? crawlOutput.cookies.split(";").length : 0,
    navigatedSubpages: crawlOutput.navigatedSubpages,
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

    const sniffRes = await sniffUrlWithTvBroPlaywright(target.url, {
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
      `Otonom TV-Bro Playwright Ajanı: ${summary.targetsVisited} hedef (+${summary.subpagesVisited} alt sayfa) tarandı → ${summary.verifiedAdmitted} doğrulanmış akış eklendi (${summary.rejectedCount} elendi).`,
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
