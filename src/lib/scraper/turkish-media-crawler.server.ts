import crypto from "node:crypto";
import {
  getRawDb,
  withTransaction,
  enqueueCrawlJobs,
  computeDynamicBatchSize,
  scheduleJobRetryOrDead,
  normalizeFailoverGroup,
  extractVodMetadata,
} from "../db";
import { smartFetch, pooled, withPlaywrightSlot } from "./fetch.server";
import { notify } from "./webhooks.server";
import {
  extractIframes,
  deepExtract,
  cleanTitle,
  isShortOrTrailer,
} from "./regex.server";
import {
  selectBestFullHdStream,
  extractPlaywrightVodStreams,
  normalizeVodQualityFields,
  scoreVodCandidate,
} from "./vod-quality.server";
import { getPlaywrightCookiesForUrl } from "./cookie-vault.server";
import {
  discoverCatalogAdaptive,
  parseJsonLdMedia,
  isStrictMovieOrSeriesItem,
  inferMediaType,
  titleFromUrlSlug,
  type DiscoveredMediaItem,
} from "./adaptive-recon.server";
import {
  PURE_VOD_SQL_CONDITION,
  YESILCAM_SQL_CONDITION,
  TURK_SINEMA_SQL_CONDITION,
} from "../turkish-cinema-classifier";
import { isBlockedMediaDomainOrUrl, isNonPlayableEmbedUrl } from "../url-blocklist";
import { aiVerifyStreamPreAdmit } from "./ai-router.server";

async function fetchHtmlWithPlaywrightFallback(
  targetUrl: string,
  prefetched?: { html: string; status: number },
  forcePlaywright = false
): Promise<{ html: string; status: number }> {
  const initial = prefetched
    ? prefetched
    : forcePlaywright
    ? { html: "", status: 0 }
    : await smartFetch(targetUrl, {
        timeoutMs: 9000,
        kind: "document",
        country: "TR",
        attempts: 1,
      }).then((r) => ({ html: r.text || "", status: r.status }));

  if (
    !forcePlaywright &&
    initial.html &&
    initial.status > 0 &&
    initial.status < 400 &&
    !initial.html.includes("Just a moment...") &&
    !initial.html.includes("Checking your browser")
  ) {
    return initial;
  }

  // Fallback to shared semaphore-limited headless Chromium when Cloudflare/WAF or JS rendering requires it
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

        const vaultCookies = getPlaywrightCookiesForUrl();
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

        const navRes = await page.goto(targetUrl, { waitUntil: "domcontentloaded", timeout: 13000 });
        if (/puhutv|tvplus/i.test(targetUrl)) {
          await page.waitForTimeout(2500);
          await page
            .locator("button:has-text('Kabul'), button:has-text('Tümünü Kabul Et'), button:has-text('Accept')")
            .first()
            .click({ timeout: 800 })
            .catch(() => {});
          await page.evaluate(() => window.scrollBy(0, 900)).catch(() => {});
          await page.waitForTimeout(1800);
        } else {
          await page.waitForTimeout(2000);
        }
        const html = await page.content();
        const navStatus = navRes ? navRes.status() : 200;
        const isBlockedChallenge =
          html.includes("Just a moment...") ||
          html.includes("Attention Required") ||
          html.length < 500;
        return {
          html: isBlockedChallenge ? initial.html || "" : html,
          status: isBlockedChallenge ? navStatus || initial.status || 403 : 200,
        };
      } catch {
        return { html: initial.html || "", status: initial.status || 403 };
      } finally {
        if (browser) {
          await browser.close().catch(() => {});
        }
      }
    },
    { html: initial.html || "", status: initial.status || 403 }
  );
}

export interface CrawlTurkishResult {
  pagesScanned: number;
  itemsDiscovered: number;
  streamsAdded: number;
  discoveredItems?: DiscoveredMediaItem[];
  logs: string[];
}

export interface VodOverviewResult {
  totalMovies: number;
  totalSeries: number;
  totalVodStreams: number;
  totalNonTurkishMovies: number;
  totalNonTurkishVodStreams: number;
  totalYesilcam: number;
  totalTurkSinema: number;
  totalTurkishCinema: number;
  totalYesilcamFhd: number;
  totalTurkSinemaFhd: number;
  totalTurkishCinemaFhd: number;
  queuedVodJobs: number;
  runningVodJobs: number;
  completedVodJobs: number;
  platforms: Array<{ name: string; count: number }>;
}

interface CrawlTarget {
  url: string;
  altUrls?: string[];
  type: "series" | "movie" | "live_tv";
  category: string;
  platform: string;
  drmProtected?: boolean;
  requiresJs?: boolean;
}

function isNavOrNonMediaHref(fullUrl: string, listingUrl: string): boolean {
  try {
    const u = new URL(fullUrl);
    const base = new URL(listingUrl);
    const path = u.pathname.replace(/\/+$/, "");
    if (!path || path === base.pathname.replace(/\/+$/, "")) return true;
    if (
      /^\/?(tr|diziler|dizi|film|filmler|eski\.diziler|eski-diziler|dizi-tv|arsiv|son-bolumler|yabanci-dizi-izle1|iletisim|dmca|hesabim|account|arama|feed|wp-json|kategori|category|etiket|tag|uye-ol|giris-yap|kayit-ol|kvkk|gizlilik|yardim|hakkimizda|canli-tv|yerli-diziler|puhutv-orijinal|cocuk|yasam|izleyici-temsilcisi)$/i.test(
        path
      )
    ) {
      return true;
    }
    if (
      /\/(?:tur|kategori|category|yonetmen|oyuncu|ulke|yil|etiket|tag|sayfa|page|filmizle|liste|araclar|yardim|uyelik|kullanim|account|izleyici-temsilcisi|arsiv)\//i.test(
        `${path}/`
      )
    ) {
      return true;
    }
    if (/^\/(?:trend-filmler|populer-filmler|en-cok-izlenen-filmler|en-cok-oy-alan-filmler|film-listeleri|seri-filmler|tavsiye-filmler|imdb-top-250)$/i.test(path)) {
      return true;
    }
    if (/canli-yayin|\/program-izle\/.*(?:atletico|getafe|real-madrid|barcelona|fenerbahce|galatasaray|besiktas|trabzonspor|vs-)/i.test(path)) {
      return true;
    }
    if (/\.(css|js|png|jpe?g|webp|gif|svg|ico|woff2?|xml)(\?|$)/i.test(path)) {
      return true;
    }
    return false;
  } catch {
    return true;
  }
}

export async function runTurkishMediaCrawler(
  maxPages = 3,
  opts: { skipAutoWorker?: boolean } = {}
): Promise<CrawlTurkishResult> {
  const logs: string[] = [];
  let pagesScanned = 0;
  let itemsDiscovered = 0;
  let streamsAdded = 0;

  const targets: CrawlTarget[] = [
    {
      url: "https://www.trdiziizle.tv/",
      altUrls: ["https://www.trdiziizle.tv/tum-bolumler/", "https://www.trdiziizle.tv/diziler/"],
      type: "series",
      category: "Dizi",
      platform: "TrDiziIzle",
      requiresJs: true,
    },
    {
      url: "https://www.ddizi.tel/",
      altUrls: ["https://www.ddizi.tel/yeni-eklenenler10"],
      type: "series",
      category: "Dizi",
      platform: "DDizi",
    },
    {
      url: "https://tvplus.com.tr/dizi-izle",
      altUrls: ["https://tvplus.com.tr/film-izle"],
      type: "series",
      category: "Dizi",
      platform: "Turkcell TV+",
      requiresJs: true,
    },
    {
      url: "https://puhutv.com/dizi",
      altUrls: ["https://puhutv.com/yerli-diziler", "https://puhutv.com/puhutv-orijinal"],
      type: "series",
      category: "Dizi",
      platform: "PuhuTV",
      requiresJs: true,
    },
    {
      url: "https://www.fullhdfilmizlesene.now/",
      altUrls: [
        "https://www.fullhdfilmizlesene.now/en-cok-izlenen-filmler",
        "https://www.fullhdfilmizlesene.now/trend-filmler",
      ],
      type: "movie",
      category: "Sinema",
      platform: "FullHDFilmizlesene",
      requiresJs: true,
    },
    {
      url: "https://infilmizle.com/",
      altUrls: ["https://infilmizle.com/page/2/", "https://infilmizle.com/page/3/"],
      type: "movie",
      category: "Sinema",
      platform: "InFilmizle",
    },
    {
      url: "https://filmmakinesi.to/filmler-fmuyqb/",
      altUrls: ["https://filmmakinesi.pw/filmler/", "https://filmmakinesi.to/filmler-fmuyqb/page/2/"],
      type: "movie",
      category: "Sinema",
      platform: "FilmMakinesi",
      requiresJs: true,
    },
    {
      url: "https://www.showtv.com.tr/diziler?page=",
      type: "series",
      category: "Dizi",
      platform: "Show TV",
    },
    {
      url: "https://www.kanald.com.tr/diziler?page=",
      type: "series",
      category: "Dizi",
      platform: "Kanal D",
    },
    {
      url: "https://www.trt1.com.tr/diziler",
      type: "series",
      category: "Dizi",
      platform: "TRT 1",
    },
    {
      url: "https://www.atv.com.tr/diziler",
      type: "series",
      category: "Dizi",
      platform: "ATV",
    },
    {
      url: "https://www.startv.com.tr/dizi",
      altUrls: ["https://www.startv.com.tr/diziler"],
      type: "series",
      category: "Dizi",
      platform: "Star TV",
    },
    {
      url: "https://www.nowtv.com.tr/diziler",
      type: "series",
      category: "Dizi",
      platform: "NOW",
    },
    {
      url: "https://www.hdfilmcehennemi.land/film/",
      altUrls: [
        "https://www.hdfilmcehennemi.land/yerli-film-izle-3/",
        "https://www.hdfilmcehennemi.land/turkce-dublaj-filmler-izle-1/",
      ],
      type: "movie",
      category: "Sinema",
      platform: "FilmCehennemi",
      requiresJs: true,
    },
    {
      url: "https://dizipal1595.com/",
      type: "series",
      category: "Dizi",
      platform: "DiziPal",
    },
    {
      url: "https://beinsports.com.tr/",
      type: "live_tv",
      category: "Spor",
      platform: "Digiturk / beIN",
      drmProtected: true,
    },
    {
      url: "https://www.dsmartgo.com.tr/",
      type: "live_tv",
      category: "Sinema",
      platform: "D-Smart Go",
      drmProtected: true,
    },
    {
      url: "https://www.gain.tv/",
      type: "series",
      category: "Dizi",
      platform: "Gain",
      drmProtected: true,
    },
  ];

  logs.push(
    `Adaptif keşif motoru başlatıldı (Öncelik: API/JSON → Sitemap → HTTP+Cheerio/JSON-LD → Playwright yedek; ${targets.length} platform, maks. ${maxPages} sayfa/site)`
  );

  const discoveredItemsMap = new Map<string, DiscoveredMediaItem>();

  await pooled(targets, 4, async (target) => {
    try {
      const recon = await discoverCatalogAdaptive(target, maxPages, fetchHtmlWithPlaywrightFallback);
      pagesScanned += recon.pagesScanned;
      logs.push(...recon.logs);

      const toEnqueue: Array<{ url: string; referer: string; depth: number; idPrefix: string }> = [];
      for (const item of recon.items) {
        if (!discoveredItemsMap.has(item.url)) {
          discoveredItemsMap.set(item.url, item);
          itemsDiscovered++;
          toEnqueue.push({
            url: item.url,
            referer: target.url,
            depth: 1,
            idPrefix: "vod_job",
          });
        }
      }
      if (toEnqueue.length > 0) {
        enqueueCrawlJobs(toEnqueue);
      }
    } catch (err: any) {
      logs.push(`Hata [${target.platform}]: ${err.message}`);
    }
  });

  // Automatically drain top playable watch jobs immediately unless caller runs runVodWorker explicitly
  if (!opts.skipAutoWorker && itemsDiscovered > 0) {
    try {
      const workerRes = await runVodWorker(12);
      streamsAdded += workerRes.streamsFound;
      if (workerRes.streamsFound > 0) {
        logs.push(
          `Oto-Çözümleyici: ${workerRes.processed} içerik sayfası işlendi → ${workerRes.streamsFound} saf akış doğrulandı ve eklendi.`
        );
      }
    } catch {}
  }

  const discoveredItems = Array.from(discoveredItemsMap.values());
  const logMsg = `Yerli Dizi & Film Kazıyıcı: ${pagesScanned} sayfa tarandı, ${itemsDiscovered} benzersiz film/dizi linki kuyruğa alındı, ${streamsAdded} yeni akış eklendi.`;
  getRawDb().prepare(
    `
    INSERT INTO scraper_logs (level, phase, message, created_at)
    VALUES ('ok', 'vod_crawler', ?, ?)
  `
  ).run(logMsg, new Date().toISOString());

  logs.push(logMsg);

  return {
    pagesScanned,
    itemsDiscovered,
    streamsAdded,
    discoveredItems,
    logs,
  };
}

let activeVodWorkerPromise: Promise<{
  processed: number;
  streamsFound: number;
  errors: number;
  logs: string[];
}> | null = null;

/**
 * Dedicated VOD & Series queue worker:
 * Claims queued jobs specifically for movies and series (prioritizing direct watch/episode pages),
 * extracts video streams (including player iframes), validates, and inserts into autonomous_streams.
 * Single-flight guarded + transactional job claim so concurrent schedulers never race on the same jobs.
 */
export async function runVodWorker(batchSize?: number): Promise<{
  processed: number;
  streamsFound: number;
  errors: number;
  logs: string[];
}> {
  if (activeVodWorkerPromise) {
    return activeVodWorkerPromise;
  }

  const p = (async () => {
  const effectiveBatch = batchSize ?? computeDynamicBatchSize("vod", 4);
  const logs: string[] = [];
  let processed = 0;
  let streamsFound = 0;
  let errors = 0;

  // Select queued VOD jobs balanced across all portals (round-robin per portal so one site never starves the rest)
  const portalPatterns = [
    "%ddizi%",
    "%trdiziizle%",
    "%infilmizle%",
    "%fullhdfilmizlesene%",
    "%tvplus%",
    "%puhutv%",
    "%filmmakinesi%",
    "%filmcehennemi%",
    "%dizipal%",
    "%showtv%",
    "%kanald%",
    "%atv%",
    "%trt%",
  ];
  const perPortalQuota = Math.max(1, Math.ceil(effectiveBatch / 6));
  const pickedMap = new Map<string, { id: string; url: string; referer?: string; depth: number }>();
  const nowIso = new Date().toISOString();

  withTransaction(getRawDb(), () => {
    const db = getRawDb();
    const perPortalStmt = db.prepare(`
      SELECT id, url, referer, depth
      FROM crawl_jobs
      WHERE status = 'queued'
        AND (next_retry_at IS NULL OR next_retry_at <= ?)
        AND url LIKE ?
        AND url NOT LIKE '%/account/%'
        AND url NOT LIKE '%izleyici-temsilcisi%'
        AND url NOT LIKE '%/arsiv%'
        AND url NOT LIKE '%eski-diziler%'
        AND url NOT LIKE '%/dizi-tv%'
        AND url NOT LIKE '%/yil/%'
        AND url NOT LIKE '%/tur/%'
        AND url NOT LIKE '%/kategori/%'
      ORDER BY
        CASE
          WHEN (url LIKE '%/izle/%' OR url LIKE '%-bolum%' OR url LIKE '%/player/%' OR url LIKE '%/film/%') AND url NOT LIKE '%/diziler/%' THEN 0
          WHEN (url LIKE '%-izle%' OR url LIKE '%-detay%' OR url LIKE '%infilmizle.com/%' OR url LIKE '%filmmakinesi.%') AND url NOT LIKE '%/diziler/%' THEN 1
          ELSE 2
        END ASC,
        created_at DESC
      LIMIT ?
    `);

    for (const pat of portalPatterns) {
      if (pickedMap.size >= effectiveBatch) break;
      const rows = perPortalStmt.all(nowIso, pat, perPortalQuota) as Array<{ id: string; url: string; referer?: string; depth: number }>;
      for (const r of rows) {
        if (!pickedMap.has(r.id) && pickedMap.size < effectiveBatch) {
          pickedMap.set(r.id, r);
        }
      }
    }

    if (pickedMap.size < effectiveBatch) {
      const fallbackRows = db
        .prepare(
          `
        SELECT id, url, referer, depth
        FROM crawl_jobs
        WHERE status = 'queued'
          AND (next_retry_at IS NULL OR next_retry_at <= ?)
          AND url NOT LIKE '%/account/%'
          AND url NOT LIKE '%izleyici-temsilcisi%'
          AND url NOT LIKE '%/arsiv%'
          AND url NOT LIKE '%eski-diziler%'
          AND url NOT LIKE '%/dizi-tv%'
          AND (
            url LIKE '%/izle/%'
            OR url LIKE '%-izle%'
            OR url LIKE '%-bolum%'
            OR url LIKE '%-detay%'
            OR url LIKE '%dizi%'
            OR url LIKE '%film%'
            OR url LIKE '%izle%'
            OR url LIKE '%bolum%'
            OR url LIKE '%ddizi%'
            OR url LIKE '%trdiziizle%'
            OR url LIKE '%puhutv%'
            OR url LIKE '%tvplus%'
            OR url LIKE '%fullhdfilmizlesene%'
            OR url LIKE '%infilmizle%'
            OR url LIKE '%filmmakinesi%'
            OR url LIKE '%dizipal%'
            OR url LIKE '%kanald%'
            OR url LIKE '%startv%'
            OR url LIKE '%showtv%'
            OR url LIKE '%filmcehennemi%'
          )
        ORDER BY
          CASE
            WHEN (url LIKE '%/izle/%' OR url LIKE '%-bolum%' OR url LIKE '%/player/%' OR url LIKE '%/film/%') AND url NOT LIKE '%/diziler/%' THEN 0
            WHEN (url LIKE '%-izle%' OR url LIKE '%-detay%' OR url LIKE '%infilmizle.com/%' OR url LIKE '%filmmakinesi.%') AND url NOT LIKE '%/diziler/%' THEN 1
            ELSE 2
          END ASC,
          created_at DESC
        LIMIT ?
      `
        )
        .all(nowIso, effectiveBatch * 2) as Array<{ id: string; url: string; referer?: string; depth: number }>;
      for (const r of fallbackRows) {
        if (!pickedMap.has(r.id) && pickedMap.size < effectiveBatch) {
          pickedMap.set(r.id, r);
        }
      }
    }

    const jobIds = Array.from(pickedMap.keys());
    if (jobIds.length > 0) {
      const placeholders = jobIds.map(() => "?").join(", ");
      db.prepare(
        `UPDATE crawl_jobs SET status = 'running', locked_at = ?, attempts = attempts + 1 WHERE id IN (${placeholders})`
      ).run(nowIso, ...jobIds);
    }
  });

  const jobs = Array.from(pickedMap.values());
  if (jobs.length === 0) {
    logs.push("Film & Dizi kuyruğunda iş bulunamadı.");
    return { processed: 0, streamsFound: 0, errors: 0, logs };
  }

  await pooled(jobs, 2, async (job) => {
    processed++;
    try {
      if (isBlockedMediaDomainOrUrl(job.url) || isNonPlayableEmbedUrl(job.url) || isNavOrNonMediaHref(job.url, job.referer || job.url)) {
        getRawDb().prepare(
          "UPDATE crawl_jobs SET status = 'skipped', error = 'Navigasyon/engellenen bağlantı atlandı', finished_at = ? WHERE id = ?"
        ).run(new Date().toISOString(), job.id);
        return;
      }
      const res = await smartFetch(job.url, {
        timeoutMs: 9000,
        referer: job.referer,
        kind: "document",
        country: "TR",
        attempts: 1,
      });

      const isBlockedOrEmpty =
        !res.text ||
        res.status >= 400 ||
        res.text.includes("Just a moment...") ||
        res.text.includes("Checking your browser");

      const htmlText = isBlockedOrEmpty ? "" : (res.text ?? "");
      const unescapedHtml = htmlText
        .replace(/&quot;/g, '"')
        .replace(/&amp;/g, "&")
        .replace(/\\"/g, '"')
        .replace(/\\\//g, "/");
      const streamUrls = htmlText ? deepExtract(unescapedHtml, job.url) : [];

      // Determine platform & media type
      const isMovie =
        (job.url.includes("film") ||
          job.url.includes("movie") ||
          job.url.includes("filmcehennemi") ||
          job.url.includes("fullhdfilmizlesene") ||
          job.url.includes("infilmizle") ||
          job.url.includes("filmmakinesi")) &&
        !job.url.includes("dizi") &&
        !job.url.includes("sezon");
      const mediaType = isMovie ? "movie" : "series";
      const category = isMovie ? "Sinema" : "Dizi";
      let sourceName = "Yerli VOD";
      if (job.url.includes("trdiziizle")) sourceName = "TrDiziIzle";
      else if (job.url.includes("ddizi")) sourceName = "DDizi (Saf HLS)";
      else if (job.url.includes("puhutv")) sourceName = "PuhuTV";
      else if (job.url.includes("tvplus")) sourceName = "Turkcell TV+";
      else if (job.url.includes("fullhdfilmizlesene")) sourceName = "FullHDFilmizlesene";
      else if (job.url.includes("infilmizle")) sourceName = "InFilmizle";
      else if (job.url.includes("filmmakinesi")) sourceName = "FilmMakinesi";
      else if (job.url.includes("dizipal")) sourceName = "DiziPal";
      else if (job.url.includes("kanald")) sourceName = "Kanal D";
      else if (job.url.includes("startv")) sourceName = "Star TV";
      else if (job.url.includes("showtv")) sourceName = "Show TV";
      else if (job.url.includes("nowtv")) sourceName = "NOW";
      else if (job.url.includes("trt1") || job.url.includes("trt")) sourceName = "TRT 1";
      else if (job.url.includes("atv")) sourceName = "ATV";
      else if (job.url.includes("filmcehennemi")) sourceName = "HD Film Cehennemi";

      // Extract player iframes (DDizi /player/oynat/, DiziPal/HDF embeds, etc.)
      if (htmlText) {
        const iframeCandidates = new Set<string>(extractIframes(unescapedHtml, job.url));
        const oynatMatches = unescapedHtml.match(/\/player\/oynat\/[a-zA-Z0-9_-]+/gi) || [];
        for (const m of oynatMatches) {
          try {
            iframeCandidates.add(new URL(m, job.url).toString());
          } catch {}
        }

        for (const iframeUrl of Array.from(iframeCandidates).slice(0, 5)) {
          if (/youtube\.com|youtu\.be|google|doubleclick|yandex|facebook/i.test(iframeUrl)) {
            continue;
          }
          try {
            const pRes = await smartFetch(iframeUrl, {
              referer: job.url,
              kind: "document",
              country: "TR",
              attempts: 1,
              timeoutMs: 7000,
            });
            if (pRes.text) {
              const extractedFromIframe = deepExtract(pRes.text, iframeUrl);
              for (const s of extractedFromIframe) {
                if (!streamUrls.includes(s)) {
                  streamUrls.unshift(s);
                }
              }
            }
          } catch {}
        }
      }

      // Extract structured JSON-LD metadata & poster/title when available
      const ldMedia = htmlText ? parseJsonLdMedia(htmlText, job.url, sourceName, mediaType) : [];
      const ldFirst = ldMedia[0];

      // Extract authentic poster image
      const posterMatch =
        unescapedHtml.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i) ||
        unescapedHtml.match(/data-src=["'](https?:\/\/[^"']+\.(?:jpg|jpeg|png|webp))["']/i) ||
        unescapedHtml.match(/<img[^>]+class=["'][^"']*poster[^"']*["'][^>]+src=["']([^"']+)["']/i);
      let posterUrl = posterMatch ? posterMatch[1] : ldFirst?.posterUrl || null;

      // Extract title from JSON-LD, h1 or title tag
      const h1Match = htmlText.match(/<h1[^>]*>(.*?)<\/h1>/i);
      const titleMatch = htmlText.match(/<title[^>]*>(.*?)<\/title>/i);
      let pageTitle = ldFirst?.title
        ? ldFirst.title
        : h1Match
        ? h1Match[1].replace(/<[^>]+>/g, "").trim()
        : titleMatch
        ? titleMatch[1].replace(/(\s*[-|]\s*.*$)/, "").trim()
        : "";
      if (!pageTitle || pageTitle.length < 2) {
        pageTitle = titleFromUrlSlug(job.url);
      }

      const resolvedMediaType = inferMediaType(pageTitle, job.url, mediaType, ldFirst?.type);
      const resolvedCategory = resolvedMediaType === "movie" ? "Sinema" : "Dizi";

      if (!isStrictMovieOrSeriesItem(pageTitle, job.url)) {
        getRawDb().prepare(
          "UPDATE crawl_jobs SET status = 'skipped', error = 'Kısa video / fragman / müzik elendi', finished_at = ? WHERE id = ?"
        ).run(new Date().toISOString(), job.id);
        logs.push(`Atlandı (Kısa video / fragman / müzik): "${pageTitle}"`);
        return;
      }

      // First try picking the highest-resolution Full HD stream from statically extracted URLs + sibling 1080p expansions
      let bestPick = await selectBestFullHdStream(streamUrls, job.url, pageTitle);

      // If JS player/WAF prevented static extraction OR best static resolution is < 1080p, escalate to Playwright headless Chromium (with Cookie Vault cookies injected)
      const shouldEscalatePlaywright =
        (isBlockedOrEmpty || !bestPick || bestPick.val.maxHeight < 1080) &&
        /hdfilmcehennemi|dizipal|ddizi|trdiziizle|puhutv|tvplus|fullhdfilmizlesene|infilmizle|filmmakinesi|showtv|kanald|trt|atv|startv/i.test(
          job.url
        );

      if (shouldEscalatePlaywright) {
        const pw = await extractPlaywrightVodStreams(job.url, 15000);
        if (pw.pageTitle && (!pageTitle || pageTitle === "Bilinmeyen" || pageTitle === titleFromUrlSlug(job.url))) {
          pageTitle = pw.pageTitle.replace(/(\s*[-|]\s*.*$)/, "").trim() || pageTitle;
        }
        if (!isStrictMovieOrSeriesItem(pageTitle, job.url)) {
          getRawDb().prepare(
            "UPDATE crawl_jobs SET status = 'skipped', error = 'Kısa video / fragman / müzik elendi', finished_at = ? WHERE id = ?"
          ).run(new Date().toISOString(), job.id);
          logs.push(`Atlandı (Kısa video / fragman / müzik): "${pageTitle}"`);
          return;
        }
        if (!posterUrl && pw.posterUrl) posterUrl = pw.posterUrl;
        if (pw.streams.length > 0) {
          const pwBest = await selectBestFullHdStream(pw.streams, job.url, pageTitle);
          if (pwBest && (!bestPick || scoreVodCandidate(pwBest.url, pwBest.val) > scoreVodCandidate(bestPick.url, bestPick.val))) {
            bestPick = pwBest;
          }
        }
      }

      // Always discover & enqueue FULL episode range (Episode 1 -> Latest) for any series page
      if (htmlText && (job.depth ?? 0) < 2 && (mediaType === "series" || /dizi|bolum|sezon/i.test(job.url))) {
        const portalHost = new URL(job.url).hostname.replace(/^www\./, "");
        const epMatches = Array.from(htmlText.matchAll(/<a[^>]+href=["']([^"']+)["'][^>]*>/gi));
        const epCandidates: Array<{ url: string; epNum: number }> = [];
        const seenEp = new Set<string>();
        for (const em of epMatches) {
          const href = em[1];
          if (!href || !/bolum|izle|sezon|part/i.test(href) || isShortOrTrailer("", href)) continue;
          try {
            const absEp = new URL(href, job.url).toString();
            const epHost = new URL(absEp).hostname.replace(/^www\./, "");
            if (epHost !== portalHost || absEp === job.url || seenEp.has(absEp)) continue;
            seenEp.add(absEp);
            const numMatch = absEp.match(/(\d{1,3})[-_]?bolum|bolum[-_]?(\d{1,3})/i);
            const epNum = numMatch ? parseInt(numMatch[1] || numMatch[2], 10) : 9999;
            epCandidates.push({ url: absEp, epNum });
          } catch {}
        }
        // Sort ascending from Episode 1 -> Latest Episode and enqueue up to 60 episodes
        epCandidates.sort((a, b) => a.epNum - b.epNum);
        const epQueue = epCandidates.slice(0, 60).map((c) => ({
          url: c.url,
          referer: job.url,
          depth: (job.depth ?? 0) + 1,
          idPrefix: "vod_ep",
        }));
        if (epQueue.length > 0) {
          enqueueCrawlJobs(epQueue);
        }
      }

      if (!bestPick && isBlockedOrEmpty) {
        const retryState = scheduleJobRetryOrDead({
          id: job.id,
          httpStatus: res.status,
          error: `HTTP ${res.status}`,
          errorKind: res.errorKind,
          retryAfterSec: res.retryAfterSec,
        });
        errors++;
        logs.push(`Yeniden Deneme/Hata [${job.url}]: HTTP ${res.status} -> ${retryState.finalStatus}`);
        return;
      }

      if (bestPick) {
        const sUrl = bestPick.url;
        const val = bestPick.val;
        if (isBlockedMediaDomainOrUrl(sUrl, sourceName, resolvedCategory) || isNonPlayableEmbedUrl(sUrl)) {
          getRawDb().prepare(
            "UPDATE crawl_jobs SET status = 'skipped', error = 'Engellenen veya doğrudan oynatılamayan URL atlandı', finished_at = ? WHERE id = ?"
          ).run(new Date().toISOString(), job.id);
          return;
        }
        const q = normalizeVodQualityFields(val);
        const aiVerdict = await aiVerifyStreamPreAdmit("queue_worker", {
          url: sUrl,
          title: pageTitle,
          category: resolvedCategory,
          source: sourceName,
          type: resolvedMediaType,
          referer: job.url,
          bitrateKbps: val.bitrateKbps,
          resolution: q.resolution,
        });
        if (!aiVerdict.approved) {
          getRawDb().prepare(
            "UPDATE crawl_jobs SET status = 'skipped', error = ?, finished_at = ? WHERE id = ?"
          ).run(`AI Pre-Admit Reddi: ${aiVerdict.reason}`.slice(0, 180), new Date().toISOString(), job.id);
          logs.push(`AI Reddetti [${pageTitle}]: ${aiVerdict.reason}`);
          return;
        }
        const admittedTitle = aiVerdict.title || pageTitle;
        const admittedCategory = aiVerdict.category || resolvedCategory;
        const admittedType =
          aiVerdict.type === "movie" || aiVerdict.type === "series" ? aiVerdict.type : resolvedMediaType;
        const failoverGroup = normalizeFailoverGroup(admittedTitle, admittedType);
        const vodMeta = extractVodMetadata(admittedTitle, sUrl, admittedCategory, sourceName, job.url);
        const streamId = `vod_${crypto.createHash("sha256").update(sUrl).digest("base64url").slice(0, 16)}`;
        const activeDb = getRawDb();
        const exists = activeDb.prepare("SELECT id, quality_tier FROM autonomous_streams WHERE stream_url = ?").get(sUrl) as
          | { id: string; quality_tier?: string }
          | undefined;

        if (!exists) {
          const tsNow = new Date().toISOString();
          activeDb.prepare(
            `
            INSERT OR REPLACE INTO autonomous_streams (
              id, title, normalized_title, type, category, stream_url,
              poster_image_url, resolution, quality_tier, quality_reason, bitrate_kbps, variants, response_ms, source, source_website,
              failover_group, release_year, broadcaster, season_number, episode_number,
              status, is_active, priority, geo_country, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', 1, ?, 'TR', ?, ?)
          `
          ).run(
            streamId,
            admittedTitle,
            cleanTitle(admittedTitle).toLowerCase(),
            admittedType,
            admittedCategory,
            sUrl,
            posterUrl,
            q.resolution,
            q.qualityTier,
            q.qualityReason,
            val.bitrateKbps,
            JSON.stringify(val.variants || []),
            val.responseMs,
            sourceName,
            job.url,
            failoverGroup,
            vodMeta.releaseYear,
            vodMeta.broadcaster || sourceName,
            vodMeta.seasonNumber,
            vodMeta.episodeNumber,
            q.priorityBoost,
            tsNow,
            tsNow
          );
          streamsFound++;
        } else {
          activeDb.prepare(
            `UPDATE autonomous_streams
             SET resolution = ?, quality_tier = ?, quality_reason = ?, bitrate_kbps = COALESCE(?, bitrate_kbps),
                 variants = ?, response_ms = ?, failover_group = ?,
                 release_year = COALESCE(release_year, ?),
                 broadcaster = COALESCE(broadcaster, ?),
                 season_number = COALESCE(season_number, ?),
                 episode_number = COALESCE(episode_number, ?),
                 priority = MAX(priority, ?), updated_at = ?
             WHERE id = ?`
          ).run(
            q.resolution,
            q.qualityTier,
            q.qualityReason,
            val.bitrateKbps,
            JSON.stringify(val.variants || []),
            val.responseMs,
            failoverGroup,
            vodMeta.releaseYear,
            vodMeta.broadcaster || sourceName,
            vodMeta.seasonNumber,
            vodMeta.episodeNumber,
            q.priorityBoost,
            new Date().toISOString(),
            exists.id
          );
        }
      }

      getRawDb().prepare("UPDATE crawl_jobs SET status = 'done', locked_at = NULL, finished_at = ? WHERE id = ?").run(
        new Date().toISOString(),
        job.id
      );
      logs.push(
        `İşlendi: "${pageTitle}" (${bestPick ? `${normalizeVodQualityFields(bestPick.val).resolution}` : `${streamUrls.length} aday`})`
      );
    } catch (err: any) {
      errors++;
      try {
        scheduleJobRetryOrDead({
          id: job.id,
          error: err.message,
          errorKind: "exception",
        });
      } catch {}
      logs.push(`Hata [${job.url}]: ${err.message}`);
    }
  });

  const summaryMsg = `Film & Dizi Kuyruk İşleyici: ${processed} iş tamamlandı, ${streamsFound} yeni film/dizi akışı veritabanına eklendi (${errors} hata).`;
  getRawDb().prepare(
    `
    INSERT INTO scraper_logs (level, phase, message, created_at)
    VALUES ('ok', 'vod_worker', ?, ?)
  `
  ).run(summaryMsg, new Date().toISOString());

  if (streamsFound > 0) {
    await notify("new_source", "Yeni VOD / Dizi eklendi", `${streamsFound} yeni film/dizi akışı veritabanına eklendi.`);
  }

  logs.push(summaryMsg);

  return { processed, streamsFound, errors, logs };
  })();

  activeVodWorkerPromise = p;
  try {
    return await p;
  } finally {
    if (activeVodWorkerPromise === p) {
      activeVodWorkerPromise = null;
    }
  }
}

/**
 * Returns overview statistics specifically for movies and series
 */
export function getVodOverviewData(): VodOverviewResult {
  const db = getRawDb();

  const countsRow = db
    .prepare(
      `
    SELECT
      coalesce(sum(CASE WHEN type = 'movie' THEN 1 ELSE 0 END), 0) as totalMovies,
      coalesce(sum(CASE WHEN type = 'series' THEN 1 ELSE 0 END), 0) as totalSeries,
      coalesce(sum(CASE WHEN (${YESILCAM_SQL_CONDITION}) THEN 1 ELSE 0 END), 0) as totalYesilcam,
      coalesce(sum(CASE WHEN (${TURK_SINEMA_SQL_CONDITION}) THEN 1 ELSE 0 END), 0) as totalTurkSinema,
      coalesce(sum(CASE WHEN (${YESILCAM_SQL_CONDITION}) AND (upper(coalesce(quality_tier, '')) IN ('1080P', 'FHD', '4K')) THEN 1 ELSE 0 END), 0) as totalYesilcamFhd,
      coalesce(sum(CASE WHEN (${TURK_SINEMA_SQL_CONDITION}) AND (upper(coalesce(quality_tier, '')) IN ('1080P', 'FHD', '4K')) THEN 1 ELSE 0 END), 0) as totalTurkSinemaFhd
    FROM autonomous_streams
    WHERE ${PURE_VOD_SQL_CONDITION}
  `
    )
    .get() as {
      totalMovies: number;
      totalSeries: number;
      totalYesilcam: number;
      totalTurkSinema: number;
      totalYesilcamFhd: number;
      totalTurkSinemaFhd: number;
    };

  const queuedJobsRow = db
    .prepare(
      `
    SELECT count(*) as c FROM crawl_jobs
    WHERE status = 'queued'
      AND (url LIKE '%dizi%' OR url LIKE '%film%' OR url LIKE '%izle%' OR url LIKE '%ddizi%' OR url LIKE '%trdiziizle%' OR url LIKE '%puhutv%' OR url LIKE '%tvplus%' OR url LIKE '%fullhdfilmizlesene%' OR url LIKE '%infilmizle%' OR url LIKE '%filmmakinesi%' OR url LIKE '%dizipal%' OR url LIKE '%kanald%' OR url LIKE '%startv%' OR url LIKE '%showtv%' OR url LIKE '%filmcehennemi%')
  `
    )
    .get() as { c: number };

  const runningJobsRow = db
    .prepare(
      `
    SELECT count(*) as c FROM crawl_jobs
    WHERE status = 'running'
      AND (url LIKE '%dizi%' OR url LIKE '%film%' OR url LIKE '%izle%' OR url LIKE '%ddizi%' OR url LIKE '%dizipal%' OR url LIKE '%kanald%' OR url LIKE '%startv%' OR url LIKE '%showtv%' OR url LIKE '%filmcehennemi%')
  `
    )
    .get() as { c: number };

  const completedJobsRow = db
    .prepare(
      `
    SELECT count(*) as c FROM crawl_jobs
    WHERE status = 'done'
      AND (url LIKE '%dizi%' OR url LIKE '%film%' OR url LIKE '%izle%' OR url LIKE '%ddizi%' OR url LIKE '%dizipal%' OR url LIKE '%kanald%' OR url LIKE '%startv%' OR url LIKE '%showtv%' OR url LIKE '%filmcehennemi%')
  `
    )
    .get() as { c: number };

  const platformsRows = db
    .prepare(
      `
    SELECT COALESCE(source, 'Diğer') as name, count(*) as count
    FROM autonomous_streams
    WHERE ${PURE_VOD_SQL_CONDITION}
    GROUP BY source
    ORDER BY count DESC
    LIMIT 6
  `
    )
    .all() as Array<{ name: string; count: number }>;

  const totalMovies = countsRow?.totalMovies || 0;
  const totalSeries = countsRow?.totalSeries || 0;
  const totalYesilcam = countsRow?.totalYesilcam || 0;
  const totalTurkSinema = countsRow?.totalTurkSinema || 0;
  const totalTurkishCinema = totalYesilcam + totalTurkSinema;
  const totalNonTurkishMovies = Math.max(0, totalMovies - totalTurkishCinema);
  const totalYesilcamFhd = countsRow?.totalYesilcamFhd || 0;
  const totalTurkSinemaFhd = countsRow?.totalTurkSinemaFhd || 0;

  return {
    totalMovies,
    totalSeries,
    totalVodStreams: totalMovies + totalSeries,
    totalNonTurkishMovies,
    totalNonTurkishVodStreams: totalNonTurkishMovies + totalSeries,
    totalYesilcam,
    totalTurkSinema,
    totalTurkishCinema,
    totalYesilcamFhd,
    totalTurkSinemaFhd,
    totalTurkishCinemaFhd: totalYesilcamFhd + totalTurkSinemaFhd,
    queuedVodJobs: queuedJobsRow?.c || 0,
    runningVodJobs: runningJobsRow?.c || 0,
    completedVodJobs: completedJobsRow?.c || 0,
    platforms: platformsRows || [],
  };
}

/**
 * Permanently cleanses short videos, teasers, trailers, summaries/recaps, and preview clips
 * from the database to ensure only full-length movies (uzun metraj) and full episodes (tam bölüm) remain.
 */
export function purgeShortsAndTrailersFromDb(): {
  purgedStreams: number;
  purgedJobs: number;
} {
  const db = getRawDb();

  // Select candidate rows by broad hints, then apply strict word-boundary & CDN screening via isShortOrTrailer()
  // so legitimate full-length titles (e.g. "The Big Short", "Kısa Günlerin Kârı") are never falsely deleted.
  const candidateRows = db
    .prepare(
      `SELECT id, title, stream_url
       FROM autonomous_streams
       WHERE type IN ('movie', 'series')
         AND (
           lower(title) LIKE '%fragman%' OR lower(title) LIKE '%özet%' OR lower(title) LIKE '%ozet%'
           OR lower(title) LIKE '%kısa%' OR lower(title) LIKE '%kisa%' OR lower(title) LIKE '%kesit%'
           OR lower(title) LIKE '%tanıtım%' OR lower(title) LIKE '%tanitim%' OR lower(title) LIKE '%teaser%'
           OR lower(title) LIKE '%trailer%' OR lower(title) LIKE '%short%' OR lower(title) LIKE '%klip%'
           OR lower(title) LIKE '%önizleme%' OR lower(title) LIKE '%promo%' OR lower(title) LIKE '%sahne%'
           OR lower(title) LIKE '%manset%' OR lower(title) LIKE '%manşet%'
           OR lower(stream_url) LIKE '%fragman%' OR lower(stream_url) LIKE '%short%' OR lower(stream_url) LIKE '%kisa%'
           OR lower(stream_url) LIKE '%preview%' OR lower(stream_url) LIKE '%trailer%' OR lower(stream_url) LIKE '%teaser%'
           OR lower(stream_url) LIKE '%ozet%' OR lower(stream_url) LIKE '%promo%' OR lower(stream_url) LIKE '%tntkisa%'
           OR lower(stream_url) LIKE '%reklam_test%' OR lower(stream_url) LIKE '%video-slate%'
         )`
    )
    .all() as Array<{ id: string; title: string; stream_url: string }>;

  const toDeleteStreamIds = candidateRows
    .filter((row) => isShortOrTrailer(row.title || "", row.stream_url || ""))
    .map((row) => row.id);

  let purgedStreams = 0;
  if (toDeleteStreamIds.length > 0) {
    const delStmt = db.prepare("DELETE FROM autonomous_streams WHERE id = ?");
    for (const id of toDeleteStreamIds) {
      delStmt.run(id);
      purgedStreams++;
    }
  }

  const jobsPatternSql = `
    lower(url) LIKE '%/fragman%' OR lower(url) LIKE '%/teaser%' OR lower(url) LIKE '%/ozet%'
    OR lower(url) LIKE '%/kesit%' OR lower(url) LIKE '%/shorts%' OR lower(url) LIKE '%/preview%'
    OR lower(url) LIKE '%tntkisa%' OR lower(url) LIKE '%/tanitim%'
  `;
  const jobsCountRow = db
    .prepare(`SELECT count(*) as c FROM crawl_jobs WHERE (${jobsPatternSql})`)
    .get() as { c: number };
  const purgedJobs = jobsCountRow?.c || 0;

  if (purgedJobs > 0) {
    db.prepare(`DELETE FROM crawl_jobs WHERE (${jobsPatternSql})`).run();
  }

  db.prepare(
    `
    INSERT INTO scraper_logs (level, phase, message, created_at)
    VALUES ('ok', 'purge_shorts', ?, ?)
  `
  ).run(
    `Kısa video ve fragman temizliği: ${purgedStreams} adet kısa video/fragman akışı ve ${purgedJobs} adet kuyruk işi veritabanından kalıcı olarak temizlendi.`,
    new Date().toISOString()
  );

  return { purgedStreams, purgedJobs };
}
