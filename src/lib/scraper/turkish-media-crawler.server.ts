import crypto from "node:crypto";
import {
  getRawDb,
  withTransaction,
  enqueueCrawlJobs,
  computeDynamicBatchSize,
  scheduleJobRetryOrDead,
  normalizeFailoverGroup,
  extractVodMetadata,
  listPoolSites,
} from "../db";
import { HDFILMCEHENNEMI_PORTAL_SEEDS } from "../hdfilmcehennemi-catalog";
import { smartFetch, pooled, withPlaywrightSlot } from "./fetch.server";
import { notify } from "./webhooks.server";
import {
  extractIframes,
  deepExtract,
  cleanTitle,
  isShortOrTrailer,
  isKanalDHomepageOrShortUrl,
  isVerticalVideoUrl,
  decodeCryptoJsOpenSsl,
  decodeSpgCerceveUrls,
  computeSpgXSpHeader,
  unpackJs,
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
  COMEDY_TV_PROGRAM_SQL_CONDITION,
  FOREIGN_PLATFORM_SQL_CONDITION,
  FOREIGN_SERIES_SQL_CONDITION,
  PURE_NEWS_SQL_CONDITION,
  PURE_TV_PROGRAMS_SQL_CONDITION,
  PURE_VOD_SQL_CONDITION,
  TURKISH_PLATFORM_SQL_CONDITION,
  TURK_SINEMA_SQL_CONDITION,
  YESILCAM_SQL_CONDITION,
  deriveTitleFromSlugUrl,
  detectPlatformBrand,
  detectTvProgramCategory,
  detectVodAudioLanguage,
  isForeignOrPlatformSeries,
  isNewsStreamOrProgram,
  isTvOrComedyProgram,
} from "../turkish-cinema-classifier";
import { resolvePosterForTitle, isBrokenOrPlaceholderPoster } from "./poster-resolver.server";
import { isBlockedMediaDomainOrUrl, isNonPlayableEmbedUrl } from "../url-blocklist";
import { aiVerifyStreamPreAdmit, aiTriageCrawlJobs } from "./ai-router.server";
import {
  classifyLocalPageState,
  computeCanonicalMediaKey,
  decideNextAutonomousAction,
  getSiteSkillPlan,
  recordSiteSkillOutcome,
} from "./local-skill-browser.server";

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
  totalForeignSeries: number;
  totalTurkishSeries: number;
  totalDublaj: number;
  totalAltyazili: number;
  totalNews: number;
  totalYesilcam: number;
  totalTurkSinema: number;
  totalTurkishCinema: number;
  totalYesilcamFhd: number;
  totalTurkSinemaFhd: number;
  totalTurkishCinemaFhd: number;
  totalTvPrograms: number;
  totalComedyPrograms: number;
  totalYerliPlatforms: number;
  totalYabanciPlatforms: number;
  queuedVodJobs: number;
  runningVodJobs: number;
  completedVodJobs: number;
  platforms: Array<{ name: string; count: number }>;
}

interface CrawlTarget {
  url: string;
  altUrls?: string[];
  type: "series" | "movie" | "live_tv" | "news" | "program";
  category: string;
  platform: string;
  drmProtected?: boolean;
  requiresJs?: boolean;
}

function isNavOrNonMediaHref(fullUrl: string, listingUrl: string): boolean {
  try {
    if (isKanalDHomepageOrShortUrl(fullUrl) || isVerticalVideoUrl(fullUrl)) {
      return true;
    }
    const u = new URL(fullUrl);
    const base = new URL(listingUrl);
    const path = u.pathname.replace(/\/+$/, "");
    const sameListingUrl = fullUrl.replace(/\/+$/, "") === listingUrl.replace(/\/+$/, "");
    const hasMediaPagination =
      u.search !== base.search &&
      /[?&](?:sezon|season|activeseasonnumber|page|sayfa|s)=/i.test(u.search);
    if (!path || (!sameListingUrl && path === base.pathname.replace(/\/+$/, "") && !hasMediaPagination)) return true;
    if (
      /^\/?(tr|diziler|dizi|film|filmler|eski\.diziler|eski-diziler|dizi-tv|arsiv|son-bolumler|yabanci-dizi-izle1|iletisim|dmca|hesabim|account|arama|feed|wp-json|kategori|category|etiket|tag|uye-ol|giris-yap|kayit-ol|kvkk|gizlilik|gizlilik-politikasi|yardim|hakkimizda|canli-tv|yerli-diziler|puhutv-orijinal|cocuk|yasam|izleyici-temsilcisi|anasayfa)$/i.test(
        path
      )
    ) {
      return true;
    }
    if (
      /\/(?:tur|kategori|category|yonetmen|oyuncu|oyuncular|ulke|yil|etiket|tag|sayfa|page|filmizle|liste|araclar|yardim|uyelik|kullanim|account|izleyici-temsilcisi|arsiv|galeri|foto-galeri|biyografi|shorts)\//i.test(
        `${path}/`
      )
    ) {
      return true;
    }
    if (/^\/(?:trend-filmler|populer-filmler|populer-izle|oylananlar|haberler|imdb-en-iyiler-izle|boxset-izle|fdrobot|en-cok-izlenen-filmler|en-cok-oy-alan-filmler|film-listeleri|seri-filmler|tavsiye-filmler|imdb-top-250|film-izle-\d+|yerli-film-izle-\d+|yerli-dizi-izle-\d+|son-bolum-hd-izle-\d+|turkce-dublaj-[a-z0-9-]+|turkce-altyazili-[a-z0-9-]+)$/i.test(path)) {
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

export interface StaticPlayerExtractionResult {
  streams: string[];
  extraHeadersByUrl: Record<string, Record<string, string>>;
  debugNotes: string[];
}

function unescapeHtmlEntities(raw: string): string {
  return String(raw || "")
    .replace(/&quot;/g, '"')
    .replace(/&#039;|&apos;|&#8217;|&rsquo;|&lsquo;/g, "'")
    .replace(/&ndash;|&#8211;/g, "–")
    .replace(/&mdash;|&#8212;/g, "—")
    .replace(/&nbsp;|&#160;/g, " ")
    .replace(/&#(\d+);/g, (_, dec) => {
      const code = Number(dec);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : _;
    })
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : _;
    })
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\\"/g, '"')
    .replace(/\\\//g, "/")
    .replace(/\\u002[fF]/g, "/")
    .replace(/\\u0026/gi, "&");
}

/**
 * Pure HTTP (Non-Playwright) Deep Player Extractor:
 * Resolves WordPress admin-ajax.php player endpoints (HDFilmCehennemi SetPlay/FastPlay),
 * XOR-obfuscated SPG.cerceve frames, FastPlay SPG_A X-Sp proofs,
 * HotStream OpenSSL AES bePlayer configs, and unpacked generic iframe players.
 */
export async function extractStaticPlayerStreams(
  html: string,
  pageUrl: string
): Promise<StaticPlayerExtractionResult> {
  const streamsSet = new Set<string>();
  const extraHeadersByUrl: Record<string, Record<string, string>> = {};
  const debugNotes: string[] = [];

  if (!html) {
    return { streams: [], extraHeadersByUrl, debugNotes };
  }

  const unescaped = unescapeHtmlEntities(html);
  const unpacked = unpackJs(unescaped);
  for (const s of deepExtract(unpacked, pageUrl)) {
    streamsSet.add(s);
  }

  const DESKTOP_CHROME_UA =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36";

  interface EmbedQueueItem {
    url: string;
    referer: string;
    depth: number;
    wpRefresh?: {
      ajaxEndpoint: string;
      nonce: string;
      postId: string;
      playerName: string;
      partKey: string;
      retriedTaze?: boolean;
    };
  }

  const embedQueue: EmbedQueueItem[] = [];
  const seenEmbeds = new Set<string>();
  const pushEmbed = (
    rawUrl: string,
    referer: string,
    depth: number,
    wpRefresh?: EmbedQueueItem["wpRefresh"]
  ) => {
    try {
      const abs = new URL(rawUrl, referer).toString();
      if (/youtube\.com|youtu\.be|google|doubleclick|yandex|facebook|recaptcha/i.test(abs)) return;
      if (seenEmbeds.has(abs) || seenEmbeds.size >= 16) return;
      seenEmbeds.add(abs);
      embedQueue.push({ url: abs, referer, depth, wpRefresh });
    } catch {}
  };

  const pageOrigin = (() => {
    try {
      return new URL(pageUrl).origin;
    } catch {
      return pageUrl;
    }
  })();

  const callWpVideoAjax = async (
    ajaxEndpoint: string,
    nonce: string,
    postId: string,
    playerName: string,
    partKey: string,
    taze = false
  ): Promise<{ url?: string; html?: string } | null> => {
    try {
      const params: Record<string, string> = {
        action: "get_video_url",
        nonce,
        post_id: postId,
        player_name: playerName,
        part_key: partKey,
      };
      if (taze) params.taze = "1";
      const ajaxRes = await fetch(ajaxEndpoint, {
        method: "POST",
        signal: AbortSignal.timeout(7000),
        headers: {
          "User-Agent": DESKTOP_CHROME_UA,
          Accept: "application/json, text/javascript, */*; q=0.01",
          "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
          "X-Requested-With": "XMLHttpRequest",
          Referer: pageUrl,
          Origin: pageOrigin,
        },
        body: new URLSearchParams(params).toString(),
      });
      if (!ajaxRes.ok) return null;
      const jsonText = await ajaxRes.text();
      try {
        const parsed = JSON.parse(jsonText) as { success?: boolean; data?: { url?: string; html?: string } };
        if (parsed?.success && parsed.data) return parsed.data;
        if (parsed?.data) return parsed.data;
      } catch {
        for (const s of deepExtract(unescapeHtmlEntities(jsonText), pageUrl)) {
          streamsSet.add(s);
        }
      }
    } catch {}
    return null;
  };

  // 1. WordPress HDFilmCehennemi / videoAjax POST handler (action=get_video_url)
  const ajaxObjMatch =
    unpacked.match(/window\.videoAjax\s*=\s*\{([^}]*)\}/i) ||
    unpacked.match(/var\s+videoAjax\s*=\s*\{([^}]*)\}/i);
  if (ajaxObjMatch) {
    const bodySnippet = ajaxObjMatch[1];
    const ajaxUrlRaw = bodySnippet.match(/ajaxurl\s*:\s*["']([^"']+)["']/i)?.[1];
    const nonce = bodySnippet.match(/nonce\s*:\s*["']([^"']+)["']/i)?.[1];
    if (ajaxUrlRaw && nonce) {
      let ajaxEndpoint = ajaxUrlRaw;
      try {
        ajaxEndpoint = new URL(ajaxUrlRaw, pageUrl).toString();
      } catch {}

      const playerPairs: Array<{ postId: string; playerName: string; partKey: string }> = [];
      const tagMatches = Array.from(unpacked.matchAll(/<(?:a|button|li|div)\b[^>]*data-post-id=["'](\d+)["'][^>]*>/gi));
      for (const tm of tagMatches) {
        const tag = tm[0];
        const postId = tm[1];
        const playerName = tag.match(/data-player-name=["']([^"']+)["']/i)?.[1] || "SetPlay";
        const partKey = tag.match(/data-part-key=["']([^"']*)["']/i)?.[1] || "";
        if (!playerPairs.some((p) => p.postId === postId && p.playerName === playerName && p.partKey === partKey)) {
          playerPairs.push({ postId, playerName, partKey });
        }
      }
      // Prioritize SetPlay / FastPlay / VidMoly / HotStream first
      playerPairs.sort((a, b) => {
        const rank = (n: string) => (/setplay|fastplay/i.test(n) ? 0 : /hotstream|vidmoly/i.test(n) ? 1 : 2);
        return rank(a.playerName) - rank(b.playerName);
      });

      for (const pair of playerPairs.slice(0, 5)) {
        const data = await callWpVideoAjax(ajaxEndpoint, nonce, pair.postId, pair.playerName, pair.partKey, false);
        if (data?.url) {
          debugNotes.push(`WP-AJAX(${pair.playerName}) -> ${data.url}`);
          pushEmbed(data.url, pageUrl, 0, {
            ajaxEndpoint,
            nonce,
            postId: pair.postId,
            playerName: pair.playerName,
            partKey: pair.partKey,
          });
        } else if (data?.html) {
          const decodedHtml = unescapeHtmlEntities(data.html);
          for (const ifr of extractIframes(decodedHtml, pageUrl)) {
            pushEmbed(ifr, pageUrl, 0);
          }
          for (const s of deepExtract(decodedHtml, pageUrl)) {
            streamsSet.add(s);
          }
        }
      }
    }
  }

  // 2. Collect explicit iframes, /player/oynat/, data-src/data-video & known embed URLs
  for (const ifr of extractIframes(unescaped, pageUrl)) {
    pushEmbed(ifr, pageUrl, 0);
  }
  const attrEmbeds = unpacked.matchAll(/(?:data-src|data-litespeed-src|data-video|data-player|data-iframe)=["']([^"']+)["']/gi);
  for (const m of attrEmbeds) {
    const val = m[1];
    if (val && (/https?:\/\//i.test(val) || val.startsWith("/")) && !/\.(jpg|jpeg|png|webp|gif|svg|css|js)(\?|$)/i.test(val)) {
      pushEmbed(val, pageUrl, 0);
    }
  }
  const oynatMatches = unpacked.match(/\/player\/oynat\/[a-zA-Z0-9_-]+/gi) || [];
  for (const m of oynatMatches) {
    pushEmbed(m, pageUrl, 0);
  }
  const directEmbedMatches =
    unpacked.match(/https?:\/\/[^\s"'<>\\]+(?:setplay\.|fastplay\.|hotstream\.club\/embed|vidmoly\.|pilavyerplay\.[^/\s"'<>\\]+\/(?:embed|player|video|e)\/)[^\s"'<>\\]*/gi) || [];
  for (const m of directEmbedMatches) {
    pushEmbed(m, pageUrl, 0);
  }
  const directPilavApiMatches =
    unpacked.match(/https?:\/\/pilavyerplay\.[^/\s"'<>\\]+\/api\/stream\.php\?v=[^\s"'<>\\]+/gi) || [];
  for (const m of directPilavApiMatches) {
    try {
      const pOrigin = new URL(m).origin;
      streamsSet.add(m);
      extraHeadersByUrl[m] = {
        Referer: `${pOrigin}/`,
        Origin: pOrigin,
        "User-Agent": DESKTOP_CHROME_UA,
      };
    } catch {}
  }

  // 3. Traverse embed hops via HTTP & crack SPG.cerceve / FastPlay / HotStream AES / packed JS
  while (embedQueue.length > 0) {
    const item = embedQueue.shift()!;
    try {
      const pRes = await smartFetch(item.url, {
        referer: item.referer,
        kind: "document",
        country: "TR",
        attempts: 1,
        timeoutMs: 8000,
        extraHeaders: {
          "User-Agent": DESKTOP_CHROME_UA,
        },
      });

      // Handle dead cached SetPlay token (`404` or `stfp:1` / `tip:"yok"`) by automatically refreshing once with `taze=1`
      const isDeadSetPlayToken =
        item.wpRefresh &&
        !item.wpRefresh.retriedTaze &&
        (pRes.status === 404 ||
          !pRes.text ||
          (pRes.text.includes("tip:\"yok\"") || pRes.text.includes("tip:'yok'") || pRes.text.includes("Bu kaynak artık yayında değil")));
      if (isDeadSetPlayToken && item.wpRefresh) {
        const refreshed = await callWpVideoAjax(
          item.wpRefresh.ajaxEndpoint,
          item.wpRefresh.nonce,
          item.wpRefresh.postId,
          item.wpRefresh.playerName,
          item.wpRefresh.partKey,
          true
        );
        if (refreshed?.url) {
          debugNotes.push(`WP-AJAX(taze=1:${item.wpRefresh.playerName}) -> ${refreshed.url}`);
          pushEmbed(refreshed.url, pageUrl, item.depth, { ...item.wpRefresh, retriedTaze: true });
          continue;
        }
      }

      if (!pRes.text || pRes.status >= 400) continue;

      const rawBody = unescapeHtmlEntities(pRes.text);
      const bodyUnpacked = unpackJs(rawBody);
      const effectiveUrl = pRes.finalUrl || item.url;

      // 3a. SetPlay SPG.cerceve XOR decode -> enqueue FastPlay URLs
      const spgUrls = decodeSpgCerceveUrls(bodyUnpacked);
      for (const u of spgUrls) {
        if (/fastplay\.|setplay\.|hotstream\./i.test(u) || !/\.(m3u8|mp4|mpd|txt)(\?|$)/i.test(u)) {
          debugNotes.push(`SPG.cerceve -> ${u}`);
          if (item.depth < 3) pushEmbed(u, effectiveUrl, item.depth + 1);
        } else {
          streamsSet.add(u);
        }
      }

      // 3b. FastPlay window.FSP + window.SPG_A (`X-Sp` anti-hotlink proof, supports quoted JSON keys `"sp":"..."` / `"spT":123`)
      if (/fastplay\.|window\.FSP\s*=|\/manifests\/[^"'\s]+\/master\.txt/i.test(bodyUnpacked)) {
        const fpStreamMatch = bodyUnpacked.match(/["']?stream["']?\s*:\s*["']([^"']*\/manifests\/[^"']+)["']/i);
        const spMatch = bodyUnpacked.match(/["']?sp["']?\s*:\s*["']([^"']+)["']/i);
        const spTMatch = bodyUnpacked.match(/["']?spT["']?\s*:\s*(\d{6,})/i);
        if (fpStreamMatch?.[1]) {
          try {
            const absMaster = new URL(fpStreamMatch[1], effectiveUrl).toString();
            const fpOrigin = new URL(effectiveUrl).origin;
            const hdrs: Record<string, string> = {
              Referer: `${fpOrigin}/`,
              Origin: fpOrigin,
              "User-Agent": DESKTOP_CHROME_UA,
              "X-FastPlay-Embed": effectiveUrl,
              "X-FilmCehennemi-Page": pageUrl,
            };
            if (spMatch?.[1] && spTMatch?.[1]) {
              hdrs["X-Sp"] = computeSpgXSpHeader(spMatch[1], Number(spTMatch[1]));
              hdrs["X-Sp-Seed"] = `${spMatch[1]}|${spTMatch[1]}`;
            }
            streamsSet.add(absMaster);
            extraHeadersByUrl[absMaster] = hdrs;
            debugNotes.push(`FastPlay master -> ${absMaster}`);
          } catch {}
        }
      }

      // 3c. HotStream (#be-player-config data-config OpenSSL CryptoJS AES)
      // Must match against raw pRes.text BEFORE unescapeHtmlEntities converts &quot; -> " inside data-config="..."
      if (pRes.text.includes("be-player-config") || effectiveUrl.includes("hotstream.club")) {
        const cfgMatch =
          pRes.text.match(/id=["']be-player-config["'][^>]*data-config=["']([^"']+)["']/i) ||
          pRes.text.match(/data-config=["']([^"']*videoId[^"']+)["']/i);
        if (cfgMatch?.[1]) {
          try {
            const cfgJson = JSON.parse(unescapeHtmlEntities(cfgMatch[1])) as {
              videoId?: string;
              settings?: string | Record<string, unknown>;
            };
            if (cfgJson.videoId && cfgJson.settings) {
              const settingsStr =
                typeof cfgJson.settings === "string" ? cfgJson.settings : JSON.stringify(cfgJson.settings);
              const decStr = decodeCryptoJsOpenSsl(settingsStr, cfgJson.videoId);
              if (decStr) {
                const decObj = JSON.parse(decStr) as {
                  video_location?: string;
                  videoSource?: string;
                  hls?: string;
                  file?: string;
                };
                const rawLoc = decObj.video_location || decObj.videoSource || decObj.hls || decObj.file;
                const loc = rawLoc ? rawLoc.replace(/\\\//g, "/") : "";
                if (loc && /^https?:\/\//i.test(loc)) {
                  streamsSet.add(loc);
                  extraHeadersByUrl[loc] = {
                    Referer: "https://hotstream.club/",
                    Origin: "https://hotstream.club",
                  };
                  debugNotes.push(`HotStream AES -> ${loc}`);
                }
              }
            }
          } catch {}
        }
      }

      // 3d. PilavyerPlay (FilmMakinesi) s.php?s=... & api/stream.php?v=... resolver
      if (/pilavyerplay/i.test(effectiveUrl) || /pilavyerplay/i.test(bodyUnpacked)) {
        try {
          const pilavOriginMatch = (effectiveUrl.includes("pilavyerplay") ? effectiveUrl : bodyUnpacked).match(/https?:\/\/pilavyerplay\.[^/\s"'<>\\]+/i);
          const pOrigin = pilavOriginMatch ? pilavOriginMatch[0] : new URL(effectiveUrl).origin;
          const directStreamMatches =
            bodyUnpacked.match(/https?:\/\/pilavyerplay\.[^/\s"'<>\\]+\/api\/stream\.php\?v=[^\s"'<>\\]+/gi) || [];
          for (const ds of directStreamMatches) {
            streamsSet.add(ds);
            extraHeadersByUrl[ds] = {
              Referer: `${pOrigin}/`,
              Origin: pOrigin,
              "User-Agent": DESKTOP_CHROME_UA,
            };
            debugNotes.push(`PilavyerPlay stream -> ${ds}`);
          }
          const sJsMatches =
            bodyUnpacked.match(/(?:https?:\/\/pilavyerplay\.[^/\s"'<>\\]+)?\/assets\/js\/s\.php\?s=[^\s"'<>\\]+/gi) || [];
          for (const sj of sJsMatches.slice(0, 2)) {
            const absSj = new URL(sj, pOrigin).toString();
            const sjRes = await smartFetch(absSj, {
              referer: `${pOrigin}/`,
              kind: "document",
              country: "TR",
              attempts: 1,
              timeoutMs: 6000,
              extraHeaders: { "User-Agent": DESKTOP_CHROME_UA, Origin: pOrigin },
            });
            if (sjRes.status >= 200 && sjRes.status < 400 && sjRes.text) {
              const sjUnpacked = unpackJs(unescapeHtmlEntities(sjRes.text));
              const innerMatches =
                sjUnpacked.match(/(?:https?:\/\/pilavyerplay\.[^/\s"'<>\\]+)?\/api\/stream\.php\?v=[^\s"'<>\\]+/gi) || [];
              for (const inner of innerMatches) {
                const absMaster = new URL(inner, pOrigin).toString();
                streamsSet.add(absMaster);
                extraHeadersByUrl[absMaster] = {
                  Referer: `${pOrigin}/`,
                  Origin: pOrigin,
                  "User-Agent": DESKTOP_CHROME_UA,
                };
                debugNotes.push(`PilavyerPlay s.php -> ${absMaster}`);
              }
            }
          }
        } catch {}
      }

      // 3e. Generic deep extraction inside embed HTML
      for (const s of deepExtract(bodyUnpacked, effectiveUrl)) {
        streamsSet.add(s);
      }

      // Follow 1 nested iframe hop if nothing extracted yet
      if (item.depth < 2 && streamsSet.size === 0) {
        for (const subIfr of extractIframes(bodyUnpacked, effectiveUrl)) {
          pushEmbed(subIfr, effectiveUrl, item.depth + 1);
        }
      }
    } catch {}
  }

  return {
    streams: Array.from(streamsSet),
    extraHeadersByUrl,
    debugNotes,
  };
}

/**
 * Cleans up polluted /wp-json/oembed crawl jobs and re-queues previously empty
 * 'done' movie detail pages so upgraded HTTP+CDP extractors can populate real movies.
 */
export function reconcileMovieCrawlQueue(): { cleanedOembed: number; requeuedMovies: number } {
  const db = getRawDb();
  const nowIso = new Date().toISOString();
  let cleanedOembed = 0;
  let requeuedMovies = 0;

  try {
    const oembedRes = db
      .prepare(
        `UPDATE crawl_jobs
         SET status = 'skipped',
             error = 'WP JSON / navigasyon bağlantısı temizlendi',
             locked_at = NULL,
             finished_at = ?
         WHERE status IN ('queued', 'running')
           AND (
             url LIKE '%/wp-json/%'
             OR url LIKE '%oembed%'
             OR url LIKE '%/wp-content/%'
             OR url LIKE '%/feed/%'
             OR url LIKE '%/hesabim/%'
             OR url LIKE '%.woff%'
             OR url LIKE '%.webp%'
             OR url LIKE '%/gizlilik-politikasi%'
             OR url LIKE '%/populer-izle%'
             OR url LIKE '%/oylananlar%'
             OR url LIKE '%/haberler%'
             OR url LIKE '%/imdb-en-iyiler-izle%'
             OR url LIKE '%/boxset-izle%'
             OR url LIKE '%/fdrobot%'
             OR url LIKE '%/film-izle-%'
             OR url LIKE '%/yerli-film-izle-%'
             OR url LIKE '%/yerli-dizi-izle-%'
             OR url LIKE '%/son-bolum-hd-izle-%'
             OR url LIKE '%/turkce-dublaj-%'
             OR url LIKE '%/turkce-altyazili-%'
             OR url LIKE '%/tur/%'
             OR url LIKE '%/yil/%'
             OR url LIKE '%/kategori/%'
             OR url LIKE '%/category/%'
             OR url LIKE '%/oyuncular%'
             OR url LIKE '%/galeri%'
             OR url LIKE '%/biyografi%'
             OR url LIKE '%/kesfet%'
             OR url LIKE '%/takvim%'
             OR url LIKE '%/forum%'
             OR url LIKE '%/shorts%'
             OR url LIKE '%tntkisa%'
             OR url LIKE '%/arsiv%'
             OR url LIKE '%/account/%'
             OR (url LIKE '%/platform/%' AND url NOT LIKE '%/film/%' AND url NOT LIKE '%/dizi/%' AND url NOT LIKE '%/bolum/%' AND url NOT LIKE '%/izle/%')
           )`
      )
      .run(nowIso);
    cleanedOembed = Number(oembedRes.changes || 0);

    const dupActiveRes = db
      .prepare(
        `UPDATE crawl_jobs
         SET status = 'done',
             error = 'Zaten aktif katalogda mevcut',
             locked_at = NULL,
             finished_at = ?
         WHERE status = 'queued'
           AND EXISTS (
             SELECT 1 FROM autonomous_streams a
             WHERE a.status = 'active'
               AND rtrim(lower(coalesce(a.source_website, '')), '/') = rtrim(lower(crawl_jobs.url), '/')
           )`
      )
      .run(nowIso);
    cleanedOembed += Number(dupActiveRes.changes || 0);

    // If HDFilmCehennemi currently has < 5 active movies, requeue its skipped/failed /film/ detail jobs once so upgraded SetPlay/FastPlay extractor processes them
    const activeHdfCount = Number(
      (
        db
          .prepare(
            `SELECT count(*) as c FROM autonomous_streams WHERE status = 'active' AND type = 'movie' AND source = 'HD Film Cehennemi'`
          )
          .get() as { c: number } | undefined
      )?.c || 0
    );
    if (activeHdfCount < 20) {
      const hdfRequeue = db
        .prepare(
          `UPDATE crawl_jobs
           SET status = 'queued',
               attempts = 0,
               locked_at = NULL,
               next_retry_at = NULL,
               finished_at = NULL,
               error = NULL
           WHERE url LIKE '%hdfilmcehennemi.land/film/%'
             AND url != 'https://www.hdfilmcehennemi.land/film/'
             AND (
               status IN ('done', 'dead')
               OR (status = 'skipped' AND error = 'Navigasyon/engellenen bağlantı atlandı')
             )
             AND NOT EXISTS (
               SELECT 1 FROM autonomous_streams a WHERE a.source_website = crawl_jobs.url AND a.status = 'active'
             )`
        )
        .run();
      requeuedMovies += Number(hdfRequeue.changes || 0);
    }

    const candidateRows = db
      .prepare(
        `SELECT cj.id, cj.url
         FROM crawl_jobs cj
         WHERE cj.status = 'done'
           AND cj.attempts < 3
           AND (
             (cj.url LIKE '%hdfilmcehennemi.land/film/%' AND cj.url != 'https://www.hdfilmcehennemi.land/film/')
             OR cj.url LIKE '%hdonlineizle.com/filmlerss/%'
             OR (cj.url LIKE '%infilmizle.com/%' AND length(cj.url) > 28)
             OR cj.url LIKE '%fullhdfilmizlesene.%/%'
             OR cj.url LIKE '%filmmakinesi.%/%'
           )
           AND cj.url NOT LIKE '%/wp-json/%'
           AND cj.url NOT LIKE '%oembed%'
           AND cj.url NOT LIKE '%/wp-content/%'
           AND cj.url NOT LIKE '%/feed/%'
           AND cj.url NOT LIKE '%/hesabim/%'
           AND cj.url NOT LIKE '%/yil/%'
           AND cj.url NOT LIKE '%/tur/%'
           AND cj.url NOT LIKE '%/kategori/%'
           AND NOT EXISTS (
             SELECT 1 FROM crawl_jobs act
             WHERE act.url = cj.url AND act.status IN ('queued', 'running')
           )
           AND NOT EXISTS (
             SELECT 1 FROM autonomous_streams a
             WHERE a.source_website = cj.url AND a.status = 'active'
           )
         ORDER BY cj.created_at DESC
         LIMIT 250`
      )
      .all() as Array<{ id: string; url: string }>;

    const requeueStmt = db.prepare(
      `UPDATE crawl_jobs
       SET status = 'queued',
           locked_at = NULL,
           next_retry_at = NULL,
           finished_at = NULL,
           error = NULL
       WHERE id = ?`
    );
    const markDupStmt = db.prepare(
      `UPDATE crawl_jobs
       SET status = 'skipped',
           error = 'Yinelenen film işi birleştirildi',
           finished_at = COALESCE(finished_at, ?)
       WHERE id = ?`
    );

    const seenUrls = new Set<string>();
    withTransaction(db, () => {
      for (const row of candidateRows) {
        if (requeuedMovies >= 120) break;
        const normUrl = row.url.trim();
        if (seenUrls.has(normUrl)) {
          try {
            markDupStmt.run(nowIso, row.id);
          } catch {}
          continue;
        }
        seenUrls.add(normUrl);
        try {
          const info = requeueStmt.run(row.id);
          requeuedMovies += Number(info.changes || 0);
        } catch {
          // Ignore rare unique index races on active URL
        }
      }
    });
  } catch {}

  return { cleanedOembed, requeuedMovies };
}

export const MAX_VOD_QUEUE_BACKLOG = 250;

export async function runTurkishMediaCrawler(
  maxPages = 3,
  opts: { skipAutoWorker?: boolean; forceEnqueue?: boolean } = {}
): Promise<CrawlTurkishResult> {
  const logs: string[] = [];
  let pagesScanned = 0;
  let itemsDiscovered = 0;
  let streamsAdded = 0;

  const reconciled = reconcileMovieCrawlQueue();
  if (reconciled.cleanedOembed > 0 || reconciled.requeuedMovies > 0) {
    logs.push(
      `Film Kuyruk Onarımı: ${reconciled.cleanedOembed} oEmbed/wp-json/mükerrer bağlantı temizlendi, ${reconciled.requeuedMovies} film sayfası yeniden kuyruğa alındı.`
    );
  }

  try {
    const currentQueued = Number(
      (getRawDb().prepare("SELECT count(*) as c FROM crawl_jobs WHERE status = 'queued'").get() as { c: number } | undefined)?.c || 0
    );
    if (!opts.forceEnqueue && currentQueued >= MAX_VOD_QUEUE_BACKLOG) {
      const msg = `Yerli Dizi & Film Kazıyıcı (Geri Basınç Koruması): Kuyrukta zaten ${currentQueued} bekleyen iş var (limit ${MAX_VOD_QUEUE_BACKLOG}). Yeni link eklenmedi; kuyruk eritiliyor.`;
      getRawDb()
        .prepare("INSERT INTO scraper_logs (level, phase, message, created_at) VALUES ('info', 'vod_crawler', ?, ?)")
        .run(msg, new Date().toISOString());
      logs.push(msg);
      return { pagesScanned: 0, itemsDiscovered: 0, streamsAdded: 0, discoveredItems: [], logs };
    }
  } catch {}

  const targets: CrawlTarget[] = [
    // --- YEŞİLÇAM FİLMLERİ (1950–1989) - archive.org HARİÇ ---
    {
      url: "https://yesilcamtv.com.tr/",
      altUrls: ["https://yesilcamtv.com.tr/film-arsivi/", "https://yesilcamtv.com.tr/page/2/"],
      type: "movie",
      category: "Yeşilçam",
      platform: "Yeşilçam TV",
      requiresJs: true,
    },
    {
      url: "https://fullhdfilmizlesene.us/yesilcam-filmleri",
      altUrls: [
        "https://fullhdfilmizlesene.us/yesilcam-filmleri/page/2",
        "https://fullhdfilmizlesene.us/yesilcam-filmleri/page/3",
      ],
      type: "movie",
      category: "Yeşilçam",
      platform: "FullHDFilmizlesene Yeşilçam",
      requiresJs: true,
    },
    // --- GÜNCEL TÜRK SİNEMASI (1990–2026) ---
    {
      url: "https://www.hdfilmcehennemi.land/yerli-film-izle-3/",
      altUrls: ["https://www.hdfilmcehennemi.land/yerli-film-izle-3/page/2/"],
      type: "movie",
      category: "Türk Sineması",
      platform: "HD Film Cehennemi Yerli",
      requiresJs: false,
    },
    {
      url: "https://filmakinesi.biz/yerli-turk-filmleri",
      altUrls: ["https://filmakinesi.biz/yerli-turk-filmleri?page=2"],
      type: "movie",
      category: "Türk Sineması",
      platform: "FilmMakinesi Yerli",
      requiresJs: false,
    },
    {
      url: "https://fullhdfilmizlesene.us/filmizle/yerli-filmler-hd-izle",
      type: "movie",
      category: "Türk Sineması",
      platform: "FullHDFilmizlesene Yerli",
      requiresJs: false,
    },
    // --- YABANCI FİLMLER (TÜRKÇE DUBLAJ & ALTYAZILI) ---
    {
      url: "https://www.hdfilmcehennemi.land/turkce-dublaj-filmler-izle-1/",
      altUrls: [
        "https://www.hdfilmcehennemi.land/turkce-altyazili-filmler/",
        "https://www.hdfilmcehennemi.land/film/",
        "https://www.hdfilmcehennemi.land/",
      ],
      type: "movie",
      category: "Sinema",
      platform: "HD Film Cehennemi",
      requiresJs: false,
    },
    {
      url: "https://filmakinesi.biz/filmler",
      altUrls: [
        "https://filmakinesi.biz/filmler?page=2",
        "https://filmakinesi.biz/turkce-dublaj-filmler",
        "https://filmakinesi.biz/turkce-altyazili-filmler",
        "https://filmakinesi.to/filmler-fmuyqb/",
      ],
      type: "movie",
      category: "Sinema",
      platform: "FilmMakinesi",
      requiresJs: false,
    },
    {
      url: "https://hdonlineizle.com/",
      altUrls: [
        "https://infilmizle.com/category/turkce-dublaj/",
        "https://infilmizle.com/category/turkce-altyazili/",
        "https://infilmizle.com/category/netflix/",
        "https://infilmizle.com/",
        "https://hdonlineizle.com/page/2/",
      ],
      type: "movie",
      category: "Sinema",
      platform: "HDOnlineİzle / InFilmizle",
    },
    {
      url: "https://fullhdfilmizlesene.us/",
      altUrls: [
        "https://fullhdfilmizlesene.us/filmizle/turkce-dublaj-filmler-hd-izle",
        "https://fullhdfilmizlesene.us/filmizle/turkce-altyazili-filmler-izle",
      ],
      type: "movie",
      category: "Sinema",
      platform: "FullHDFilmizlesene",
      requiresJs: false,
    },
    // --- YABANCI DİZİLER & DİJİTAL PLATFORMLAR (Bağımsız hedefler — altUrls arkasında gizlenmez!) ---
    {
      url: "https://www.hdfilmcehennemi.land/dizi/",
      altUrls: ["https://www.hdfilmcehennemi.land/tur/mini-dizi-izle/"],
      type: "series",
      category: "Yabancı Dizi",
      platform: "HD Film Cehennemi Dizi",
      requiresJs: false,
    },
    {
      url: "https://www.hdfilmcehennemi.land/turkce-dublaj-diziler-izle-1/",
      altUrls: ["https://www.hdfilmcehennemi.land/turkce-dublaj-bolumler-izle/"],
      type: "series",
      category: "Yabancı Dizi",
      platform: "HD Film Cehennemi (Türkçe Dublaj Dizi)",
      requiresJs: false,
    },
    {
      url: "https://www.hdfilmcehennemi.land/turkce-altyazili-diziler-izle/",
      altUrls: ["https://www.hdfilmcehennemi.land/turkce-altyazili-bolumler/"],
      type: "series",
      category: "Yabancı Dizi",
      platform: "HD Film Cehennemi (Türkçe Altyazılı Dizi)",
      requiresJs: false,
    },
    {
      url: "https://www.hdfilmcehennemi.land/turkce-altyazili-bolumler/",
      altUrls: ["https://infilmizle.com/category/turkce-altyazili/"],
      type: "movie",
      category: "Sinema (Yabancı)",
      platform: "HD Film Cehennemi (Türkçe Altyazılı)",
      requiresJs: false,
    },
    {
      url: "https://filmakinesi.biz/platform/netflix",
      altUrls: ["https://infilmizle.com/category/netflix/"],
      type: "series",
      category: "Yabancı Platformlar",
      platform: "Netflix",
      requiresJs: false,
    },
    {
      url: "https://filmakinesi.biz/platform/disney",
      altUrls: ["https://infilmizle.com/category/disney/"],
      type: "series",
      category: "Yabancı Platformlar",
      platform: "Disney+",
      requiresJs: false,
    },
    {
      url: "https://filmakinesi.biz/platform/amazon-prime",
      altUrls: ["https://infilmizle.com/category/amazon-prime/"],
      type: "series",
      category: "Yabancı Platformlar",
      platform: "Prime Video",
      requiresJs: false,
    },
    {
      url: "https://filmakinesi.biz/platform/hbo-max",
      altUrls: ["https://infilmizle.com/category/hbo-max/"],
      type: "series",
      category: "Yabancı Platformlar",
      platform: "Max / HBO",
      requiresJs: false,
    },
    {
      url: "https://filmakinesi.biz/platform/apple-tv",
      altUrls: [
        "https://www.hdfilmcehennemi.land/dizi/severance/",
        "https://www.hdfilmcehennemi.land/dizi/silo/",
        "https://www.hdfilmcehennemi.land/dizi/bad-monkey/",
        "https://www.hdfilmcehennemi.land/dizi/ted-lasso/",
      ],
      type: "series",
      category: "Yabancı Platformlar",
      platform: "Apple TV+",
      requiresJs: false,
    },
    {
      url: "https://filmakinesi.biz/platform/tod",
      type: "series",
      category: "Yerli Platformlar",
      platform: "TOD / beIN",
      requiresJs: false,
    },
    {
      url: "https://filmakinesi.biz/platform/tv-plus",
      altUrls: ["https://tvplus.com.tr/dizi-izle"],
      type: "series",
      category: "Yerli Platformlar",
      platform: "Turkcell TV+",
      requiresJs: false,
    },
    {
      url: "https://filmakinesi.biz/platform/blutv",
      type: "series",
      category: "Yerli Platformlar",
      platform: "BluTV",
      requiresJs: false,
    },
    {
      url: "https://filmakinesi.biz/platform/exxen",
      type: "series",
      category: "Yerli Platformlar",
      platform: "Exxen",
      requiresJs: false,
    },
    {
      url: "https://filmakinesi.biz/platform/gain",
      altUrls: ["https://filmakinesi.biz/dizi/mahsun-j"],
      type: "series",
      category: "Yerli Platformlar",
      platform: "Gain",
      requiresJs: false,
    },
    {
      url: "https://filmakinesi.biz/platform/tabii",
      altUrls: ["https://www.tabii.com/tr"],
      type: "series",
      category: "Yerli Platformlar",
      platform: "Tabii",
      requiresJs: false,
    },
    {
      url: "https://filmakinesi.biz/platform/puhutv",
      type: "series",
      category: "Yerli Platformlar",
      platform: "PuhuTV",
      requiresJs: false,
    },
    {
      url: "https://dizipal1601.com/",
      altUrls: ["https://dizipal1595.com/"],
      type: "series",
      category: "Yabancı Dizi",
      platform: "DiziPal",
      requiresJs: true,
    },
    // --- YERLİ DİZİLER & PLATFORMLAR (PuhuTV, Turkcell TV+, D-Smart Go, Tabii, TrDiziİzle, DDizi, FilmMakinesi) ---
    {
      url: "https://filmakinesi.biz/yerli-turk-dizileri",
      altUrls: ["https://www.hdfilmcehennemi.land/yerli-dizi-izle-3/"],
      type: "series",
      category: "Yerli Dizi",
      platform: "FilmMakinesi Dizi",
      requiresJs: true,
    },
    {
      url: "https://www.trdiziizle.tv/",
      altUrls: ["https://www.trdiziizle.tv/tum-bolumler/", "https://www.trdiziizle.tv/diziler/"],
      type: "series",
      category: "Yerli Dizi",
      platform: "TrDiziIzle",
      requiresJs: true,
    },
    {
      url: "https://www.ddizi.tel/",
      altUrls: ["https://www.ddizi.tel/yeni-eklenenler10"],
      type: "series",
      category: "Yerli Dizi",
      platform: "DDizi",
    },
    {
      url: "https://puhutv.com/dizi",
      altUrls: ["https://puhutv.com/yerli-diziler", "https://puhutv.com/turk-filmleri"],
      type: "series",
      category: "Yerli Platformlar",
      platform: "PuhuTV",
      requiresJs: true,
    },
    {
      url: "https://tvplus.com.tr/dizi-izle",
      altUrls: ["https://tvplus.com.tr/film-izle", "https://www.dsmartgo.com.tr/", "https://www.tabii.com/tr"],
      type: "series",
      category: "Yerli Platformlar",
      platform: "Turkcell TV+ / D-Smart Go / Tabii",
      requiresJs: true,
    },
    // --- 7 ULUSAL KANAL DİZİLERİ (TRT 1, ATV, Kanal D, Star TV, Show TV, NOW, TV8) ---
    {
      url: "https://www.trt1.com.tr/diziler",
      type: "series",
      category: "Yerli Dizi",
      platform: "TRT 1",
      requiresJs: true,
    },
    {
      url: "https://www.atv.com.tr/diziler",
      type: "series",
      category: "Yerli Dizi",
      platform: "ATV",
    },
    {
      url: "https://www.kanald.com.tr/diziler?page=",
      type: "series",
      category: "Yerli Dizi",
      platform: "Kanal D",
    },
    {
      url: "https://www.startv.com.tr/dizi",
      altUrls: ["https://www.startv.com.tr/diziler"],
      type: "series",
      category: "Yerli Dizi",
      platform: "Star TV",
      requiresJs: true,
    },
    {
      url: "https://www.showtv.com.tr/diziler?page=",
      type: "series",
      category: "Yerli Dizi",
      platform: "Show TV",
    },
    {
      url: "https://www.nowtv.com.tr/dizi-izle",
      altUrls: ["https://www.nowtv.com.tr/dizi-arsivi"],
      type: "series",
      category: "Yerli Dizi",
      platform: "NOW",
      requiresJs: true,
    },
    {
      url: "https://www.tv8.com.tr/diziler",
      type: "series",
      category: "Yerli Dizi",
      platform: "TV8",
    },
    // --- TV & KOMEDİ PROGRAMLARI (Güldür Güldür, Çok Güzel Hareketler, Yarışma & Talk Show - Diziye KARIŞMAZ) ---
    {
      url: "https://www.showtv.com.tr/programlar",
      altUrls: [
        "https://www.showtv.com.tr/programlar/tanitim/guldur-guldur/1534",
        "https://www.kanald.com.tr/programlar",
        "https://www.tv8.com.tr/programlar",
      ],
      type: "program",
      category: "Komedi TV Programları",
      platform: "TV & Komedi Programları",
    },
    // --- HABER BOTU (Haber Programları & Bültenler - Film/Diziye KARIŞMAZ) ---
    {
      url: "https://www.atv.com.tr/programlar",
      altUrls: ["https://www.kanald.com.tr/haber", "https://www.nowtv.com.tr/now-haber"],
      type: "news",
      category: "Haber Programları",
      platform: "Haber Botu",
    },
  ];

  // Merge user-configured active pool_sites portals into the discovery targets dynamically
  try {
    const customPortals = listPoolSites({ activeOnly: true, kinds: ["portal", "tvbro_target", "auto"] });
    const existingOrigins = new Set<string>();
    for (const t of targets) {
      try {
        existingOrigins.add(new URL(t.url).hostname.replace(/^www\./, ""));
      } catch {}
    }
    for (const p of customPortals) {
      if (isBlockedMediaDomainOrUrl(p.url)) continue;
      try {
        const host = new URL(p.url).hostname.replace(/^www\./, "");
        if (existingOrigins.has(host)) continue;
        existingOrigins.add(host);
        const lower = `${p.url} ${p.label}`.toLowerCase();
        const type: CrawlTarget["type"] = /dizi|series|bolum/i.test(lower)
          ? "series"
          : /canli|live-tv|canli-tv/i.test(lower)
          ? "live_tv"
          : "movie";
        targets.push({
          url: p.url,
          type,
          category: type === "movie" ? "Sinema" : type === "series" ? "Dizi" : "Canlı TV",
          platform: p.label || host,
          requiresJs: true,
        });
      } catch {}
    }
  } catch {}

  logs.push(
    `Adaptif keşif motoru başlatıldı (Öncelik: API/JSON → Sitemap → HTTP+Cheerio/JSON-LD → Playwright yedek; ${targets.length} platform, maks. ${maxPages} sayfa/site)`
  );

  const discoveredItemsMap = new Map<string, DiscoveredMediaItem>();

  await pooled(targets, 8, async (target) => {
    try {
      const recon = await discoverCatalogAdaptive(target, maxPages, fetchHtmlWithPlaywrightFallback);
      pagesScanned += recon.pagesScanned;
      logs.push(...recon.logs);

      const targetPlatformBrand = detectPlatformBrand(target.platform, target.url, target.platform, target.url);
      const targetAudioHint: "dublaj" | "altyazili" | null = /turkce-dublaj/i.test(target.url)
        ? "dublaj"
        : /turkce-altyaz/i.test(target.url)
        ? "altyazili"
        : null;

      if ((targetPlatformBrand && targetPlatformBrand !== "Ulusal TV") || targetAudioHint) {
        const activeDb = getRawDb();
        const nowEnrich = new Date().toISOString();
        const enrichPlatStmt = targetPlatformBrand
          ? activeDb.prepare(`
              UPDATE autonomous_streams
              SET platform_brand = COALESCE(platform_brand, ?),
                  origin_scope = CASE WHEN ? IN ('TOD / beIN','D-Smart Go','Turkcell TV+','BluTV','Gain','Exxen','PuhuTV','Tabii') THEN 'yerli' ELSE 'yabanci' END,
                  iptv_group = CASE WHEN platform_brand IS NULL THEN ? ELSE iptv_group END,
                  updated_at = ?
              WHERE status = 'active'
                AND type IN ('movie', 'series')
                AND rtrim(lower(coalesce(source_website, '')), '/') = rtrim(lower(?), '/')
            `)
          : null;
        const enrichAudioStmt = targetAudioHint
          ? activeDb.prepare(`
              UPDATE autonomous_streams
              SET audio_lang = ?,
                  updated_at = ?
              WHERE status = 'active'
                AND type IN ('movie', 'series')
                AND coalesce(audio_lang, 'orijinal') = 'orijinal'
                AND rtrim(lower(coalesce(source_website, '')), '/') = rtrim(lower(?), '/')
            `)
          : null;
        const grpPrefix = targetPlatformBrand && ["TOD / beIN", "D-Smart Go", "Turkcell TV+", "BluTV", "Gain", "Exxen", "PuhuTV", "Tabii"].includes(targetPlatformBrand)
          ? `Yerli Platform · ${targetPlatformBrand}`
          : targetPlatformBrand
          ? `Yabancı Platform · ${targetPlatformBrand}`
          : null;
        withTransaction(activeDb, () => {
          for (const item of recon.items) {
            if (enrichPlatStmt && targetPlatformBrand && grpPrefix) {
              enrichPlatStmt.run(targetPlatformBrand, targetPlatformBrand, grpPrefix, nowEnrich, item.url);
            }
            if (enrichAudioStmt && targetAudioHint) {
              enrichAudioStmt.run(targetAudioHint, nowEnrich, item.url);
            }
          }
        });
      }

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
        const currentQ = Number(
          (getRawDb().prepare("SELECT count(*) as c FROM crawl_jobs WHERE status = 'queued'").get() as { c: number } | undefined)?.c || 0
        );
        const room = opts.forceEnqueue ? toEnqueue.length : Math.max(0, MAX_VOD_QUEUE_BACKLOG - currentQ);
        if (room > 0) {
          enqueueCrawlJobs(toEnqueue.slice(0, room));
        }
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

  try {
    const qMovies = getRawDb()
      .prepare(
        `SELECT count(*) as c FROM crawl_jobs
         WHERE status = 'queued'
           AND (url LIKE '%/film/%' OR url LIKE '%/filmlerss/%' OR url LIKE '%hdonlineizle%')`
      )
      .get() as { c: number } | undefined;
    if (Number(qMovies?.c || 0) < 12) {
      const rec = reconcileMovieCrawlQueue();
      if (rec.requeuedMovies > 0) {
        logs.push(`Kuyruk Onarımı: ${rec.requeuedMovies} film sayfası yeniden kuyruğa alındı.`);
      }
    }
  } catch {}

  // Select queued VOD jobs balanced evenly across ALL platforms, language tracks & portals
  const portalPatterns = [
    "%hdfilmcehennemi%/bolum/severance%",
    "%hdfilmcehennemi%/bolum/silo%",
    "%hdfilmcehennemi%/bolum/bad-monkey%",
    "%hdfilmcehennemi%/bolum/ted-lasso%",
    "%filmakinesi%/platform/apple-tv%",
    "%filmakinesi%/platform/exxen%",
    "%filmakinesi%/platform/blutv%",
    "%filmakinesi%/platform/disney%",
    "%filmakinesi%/platform/tv-plus%",
    "%filmakinesi%/platform/tod%",
    "%filmakinesi%/platform/gain%",
    "%filmakinesi%/platform/tabii%",
    "%filmakinesi%/platform/puhutv%",
    "%filmcehennemi%altyazi%",
    "%filmakinesi%/sezon-%/bolum-%",
    "%filmakinesi%/platform/%",
    "%filmakinesi%",
    "%filmcehennemi%/yerli-film%",
    "%trdiziizle%",
    "%showtv%/programlar%",
    "%showtv%",
    "%trt%",
    "%nowtv%",
    "%tv8%",
    "%startv%",
    "%puhutv%",
    "%tvplus%",
    "%dsmart%",
    "%tabii%",
    "%filmcehennemi%/film/%",
    "%filmcehennemi%/bolum/%",
    "%filmcehennemi%/dizi/%",
    "%hdonlineizle%",
    "%infilmizle%",
    "%fullhdfilmizlesene%",
    "%dizipal%",
    "%ddizi%",
    "%kanald%",
    "%atv%",
    "%yesilcamtv%",
  ];
  const perPortalQuota = Math.max(1, Math.min(3, Math.ceil(effectiveBatch / 14)));
  const pickedMap = new Map<string, { id: string; url: string; referer?: string; depth: number; attempts: number }>();
  const nowIso = new Date().toISOString();

  withTransaction(getRawDb(), () => {
    const db = getRawDb();
    const perPortalStmt = db.prepare(`
      SELECT id, url, referer, depth, attempts
      FROM crawl_jobs
      WHERE status = 'queued'
        AND (next_retry_at IS NULL OR next_retry_at <= ?)
        AND (url LIKE ? OR coalesce(referer, '') LIKE ?)
        AND url NOT LIKE '%/wp-json/%'
        AND url NOT LIKE '%oembed%'
        AND url NOT LIKE '%/account/%'
        AND url NOT LIKE '%izleyici-temsilcisi%'
        AND url NOT LIKE '%/arsiv%'
        AND url NOT LIKE '%eski-diziler%'
        AND url NOT LIKE '%/dizi-tv%'
        AND url NOT LIKE '%/yil/%'
        AND url NOT LIKE '%/tur/%'
        AND url NOT LIKE '%/kategori/%'
        AND url NOT LIKE '%/oyuncular%'
        AND url NOT LIKE '%/galeri%'
        AND url NOT LIKE '%/biyografi%'
        AND url NOT LIKE '%tntkisa%'
        AND url NOT LIKE '%/shorts%'
        AND url NOT LIKE '%/kesfet%'
        AND url NOT LIKE '%/takvim%'
        AND url NOT LIKE '%/forum%'
      ORDER BY
        attempts ASC,
        CASE
          WHEN id LIKE 'vod_ep%' OR url LIKE '%/sezon-%/bolum-%' OR coalesce(referer, '') LIKE '%turkce-altyaz%' THEN 0
          WHEN coalesce(referer, '') LIKE '%/platform/%' AND (url LIKE '%/film/%' OR url LIKE '%/dizi/%') THEN 1
          WHEN (url LIKE '%/film/%' OR url LIKE '%/filmlerss/%') AND url NOT LIKE '%/diziler/%' THEN 2
          WHEN (url LIKE '%/izle/%' OR url LIKE '%-bolum%' OR url LIKE '%/player/%') AND url NOT LIKE '%/diziler/%' THEN 3
          WHEN (url LIKE '%-izle%' OR url LIKE '%-detay%' OR url LIKE '%infilmizle.com/%' OR url LIKE '%hdonlineizle.com/%' OR url LIKE '%filmmakinesi.%' OR url LIKE '%filmakinesi.%') AND url NOT LIKE '%/diziler/%' THEN 4
          ELSE 5
        END ASC,
        created_at DESC
      LIMIT ?
    `);

    for (const pat of portalPatterns) {
      if (pickedMap.size >= effectiveBatch) break;
      const rows = perPortalStmt.all(nowIso, pat, pat, perPortalQuota) as Array<{ id: string; url: string; referer?: string; depth: number; attempts: number }>;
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
        SELECT id, url, referer, depth, attempts
        FROM crawl_jobs
        WHERE status = 'queued'
          AND (next_retry_at IS NULL OR next_retry_at <= ?)
          AND url NOT LIKE '%/wp-json/%'
          AND url NOT LIKE '%oembed%'
          AND url NOT LIKE '%/account/%'
          AND url NOT LIKE '%izleyici-temsilcisi%'
          AND url NOT LIKE '%/arsiv%'
          AND url NOT LIKE '%eski-diziler%'
          AND url NOT LIKE '%/dizi-tv%'
          AND url NOT LIKE '%/oyuncular%'
          AND url NOT LIKE '%/galeri%'
          AND url NOT LIKE '%/biyografi%'
          AND url NOT LIKE '%tntkisa%'
          AND url NOT LIKE '%/shorts%'
          AND (
            url LIKE '%/izle/%'
            OR url LIKE '%-izle%'
            OR url LIKE '%-bolum%'
            OR url LIKE '%-detay%'
            OR url LIKE '%/filmlerss/%'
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
            OR url LIKE '%hdonlineizle%'
            OR url LIKE '%filmmakinesi%'
            OR url LIKE '%filmakinesi%'
            OR url LIKE '%yesilcamtv%'
            OR url LIKE '%dizipal%'
            OR url LIKE '%kanald%'
            OR url LIKE '%startv%'
            OR url LIKE '%showtv%'
            OR url LIKE '%nowtv%'
            OR url LIKE '%tv8%'
            OR url LIKE '%trt1%'
            OR url LIKE '%filmcehennemi%'
          )
        ORDER BY
          CASE
            WHEN (url LIKE '%/izle/%' OR url LIKE '%-bolum%' OR url LIKE '%/player/%' OR url LIKE '%/film/%' OR url LIKE '%/filmlerss/%') AND url NOT LIKE '%/diziler/%' THEN 0
            WHEN (url LIKE '%-izle%' OR url LIKE '%-detay%' OR url LIKE '%infilmizle.com/%' OR url LIKE '%hdonlineizle.com/%' OR url LIKE '%filmmakinesi.%') AND url NOT LIKE '%/diziler/%' THEN 1
            ELSE 2
          END ASC,
          created_at DESC
        LIMIT ?
      `
        )
        .all(nowIso, effectiveBatch * 2) as Array<{ id: string; url: string; referer?: string; depth: number; attempts: number }>;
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

  const claimedJobs = Array.from(pickedMap.values());
  if (claimedJobs.length === 0) {
    logs.push("Film & Dizi kuyruğunda iş bulunamadı.");
    return { processed: 0, streamsFound: 0, errors: 0, logs };
  }

  // Wire assigned `queue_worker` AI role (NVIDIA NIM -> local heuristic) directly into VOD queue draining
  let jobs = claimedJobs;
  try {
    const triage = await aiTriageCrawlJobs(
      claimedJobs.map((j) => ({ id: String(j.id), url: String(j.url || ""), depth: Number(j.depth || 0) }))
    );
    const dropSet = new Set(triage.dropIds);
    const prioritySet = new Set(triage.priorityIds);
    if (dropSet.size > 0) {
      const nowSkip = new Date().toISOString();
      const skipStmt = getRawDb().prepare(
        "UPDATE crawl_jobs SET status = 'skipped', error = 'AI Triyaj (queue_worker): Engellenen veya medya dışı URL', locked_at = NULL, finished_at = ? WHERE id = ?"
      );
      for (const dropId of dropSet) {
        skipStmt.run(nowSkip, dropId);
      }
      processed += dropSet.size;
    }
    jobs = claimedJobs
      .filter((j) => !dropSet.has(String(j.id)))
      .sort((a, b) => Number(prioritySet.has(String(b.id))) - Number(prioritySet.has(String(a.id))));
    if (jobs.length === 0) {
      return { processed, streamsFound: 0, errors: 0, logs: [`AI Triyaj: ${dropSet.size} liste/çöp URL elendi.`] };
    }
  } catch {}

  await pooled(jobs, 8, async (job) => {
    processed++;
    try {
      const safeListingRef = (() => {
        if (job.referer) return job.referer;
        try {
          return `${new URL(job.url).origin}/`;
        } catch {
          return job.url;
        }
      })();
      if (isBlockedMediaDomainOrUrl(job.url) || isNonPlayableEmbedUrl(job.url) || isNavOrNonMediaHref(job.url, safeListingRef)) {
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

      const effectiveJobUrl = res.finalUrl || job.url;
      let isBlockedOrEmpty =
        !res.text ||
        res.status >= 400 ||
        res.text.includes("Just a moment...") ||
        res.text.includes("Checking your browser");

      let htmlText = isBlockedOrEmpty ? "" : (res.text ?? "");
      let unescapedHtml = unescapeHtmlEntities(htmlText);

      // Pure HTTP human-like multi-hop player extraction (WP-AJAX + SPG + FastPlay + HotStream + packed iframes)
      const staticExtraction = htmlText
        ? await extractStaticPlayerStreams(htmlText, effectiveJobUrl)
        : { streams: [], extraHeadersByUrl: {}, debugNotes: [] };
      const streamUrls = [...staticExtraction.streams];
      const extraHeadersByUrl = { ...staticExtraction.extraHeadersByUrl };

      // Determine platform & media type
      const refUrlLower = (job.referer || "").toLowerCase();
      const jobUrlLower = effectiveJobUrl.toLowerCase();
      const isMovie =
        (jobUrlLower.includes("/film/") ||
          jobUrlLower.includes("movie") ||
          jobUrlLower.includes("yesilcamtv") ||
          jobUrlLower.includes("filmcehennemi") ||
          jobUrlLower.includes("fullhdfilmizlesene") ||
          jobUrlLower.includes("infilmizle") ||
          jobUrlLower.includes("hdonlineizle") ||
          jobUrlLower.includes("filmmakinesi") ||
          jobUrlLower.includes("filmakinesi")) &&
        !jobUrlLower.includes("/dizi/") &&
        !jobUrlLower.includes("/bolum/") &&
        (!jobUrlLower.includes("-bolum") || jobUrlLower.includes("/film/")) &&
        !jobUrlLower.includes("sezon");
      const isProgramUrl = jobUrlLower.includes("/programlar/") || jobUrlLower.includes("/program-izle/");
      const mediaType: "movie" | "series" | "program" = isMovie ? "movie" : isProgramUrl ? "program" : "series";
      let sourceName = "Yerli VOD";
      if (jobUrlLower.includes("yesilcamtv")) sourceName = "Yeşilçam TV";
      else if (jobUrlLower.includes("trdiziizle")) sourceName = "TrDiziIzle";
      else if (jobUrlLower.includes("ddizi")) sourceName = "DDizi (Saf HLS)";
      else if (jobUrlLower.includes("puhutv")) sourceName = "PuhuTV";
      else if (jobUrlLower.includes("tvplus")) sourceName = "Turkcell TV+";
      else if (jobUrlLower.includes("dsmart")) sourceName = "D-Smart Go";
      else if (jobUrlLower.includes("tabii")) sourceName = "Tabii";
      else if (jobUrlLower.includes("fullhdfilmizlesene")) sourceName = "FullHDFilmizlesene";
      else if (jobUrlLower.includes("hdonlineizle")) sourceName = "HDOnlineİzle";
      else if (jobUrlLower.includes("infilmizle")) sourceName = "InFilmizle";
      else if (jobUrlLower.includes("filmmakinesi") || jobUrlLower.includes("filmakinesi")) sourceName = "FilmMakinesi";
      else if (jobUrlLower.includes("dizipal")) sourceName = "DiziPal";
      else if (jobUrlLower.includes("kanald")) sourceName = "Kanal D";
      else if (jobUrlLower.includes("startv")) sourceName = "Star TV";
      else if (jobUrlLower.includes("showtv")) sourceName = "Show TV";
      else if (jobUrlLower.includes("nowtv")) sourceName = "NOW";
      else if (jobUrlLower.includes("tv8")) sourceName = "TV8";
      else if (jobUrlLower.includes("trt1") || jobUrlLower.includes("trt")) sourceName = "TRT 1";
      else if (jobUrlLower.includes("atv")) sourceName = "ATV";
      else if (jobUrlLower.includes("filmcehennemi")) sourceName = "HD Film Cehennemi";

      // Extract structured JSON-LD metadata & poster/title when available
      const ldMedia = htmlText ? parseJsonLdMedia(htmlText, effectiveJobUrl, sourceName, mediaType) : [];
      const ldFirst = ldMedia[0];

      // Extract authentic poster image
      const posterMatch =
        unescapedHtml.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i) ||
        unescapedHtml.match(/data-src=["'](https?:\/\/[^"']+\.(?:jpg|jpeg|png|webp))["']/i) ||
        unescapedHtml.match(/<img[^>]+class=["'][^"']*poster[^"']*["'][^>]+src=["']([^"']+)["']/i);
      let posterUrl = posterMatch ? posterMatch[1] : ldFirst?.posterUrl || null;
      if (posterUrl && isBrokenOrPlaceholderPoster(posterUrl)) {
        posterUrl = null;
      }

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
      pageTitle = unescapeHtmlEntities(pageTitle).replace(/\s+/g, " ").trim();
      pageTitle = deriveTitleFromSlugUrl(effectiveJobUrl, pageTitle);
      if (!pageTitle || pageTitle.length < 2 || pageTitle === "Bilinmeyen") {
        pageTitle = titleFromUrlSlug(effectiveJobUrl);
      }

      const inferred = inferMediaType(pageTitle, effectiveJobUrl, mediaType, ldFirst?.type);
      const resolvedIsNews =
        inferred === "news" ||
        isNewsStreamOrProgram({
          title: pageTitle,
          type: inferred,
          category: "",
          stream_url: effectiveJobUrl,
          source: sourceName,
          source_website: job.referer || effectiveJobUrl,
        });
      const resolvedIsProgram =
        !resolvedIsNews &&
        (inferred === "program" ||
          isTvOrComedyProgram({
            title: pageTitle,
            type: inferred,
            category: "",
            stream_url: effectiveJobUrl,
            source: sourceName,
            source_website: job.referer || effectiveJobUrl,
          }));
      const resolvedMediaType: "movie" | "series" | "news" | "program" = resolvedIsNews
        ? "news"
        : resolvedIsProgram
        ? "program"
        : inferred === "movie" || inferred === "series"
        ? inferred
        : mediaType;

      let resolvedCategory =
        resolvedMediaType === "news"
          ? "Haber Programları"
          : resolvedMediaType === "program"
          ? detectTvProgramCategory({
              title: pageTitle,
              stream_url: effectiveJobUrl,
              source: sourceName,
              source_website: job.referer || effectiveJobUrl,
            })
          : resolvedMediaType === "movie"
          ? "Sinema"
          : "Dizi";
      if (!resolvedIsNews && !resolvedIsProgram) {
        if (refUrlLower.includes("yesilcam") || jobUrlLower.includes("yesilcam")) {
          resolvedCategory = "Yeşilçam";
        } else if (refUrlLower.includes("yerli-film") || refUrlLower.includes("yerli-turk-film")) {
          resolvedCategory = "Türk Sineması";
        } else if (
          refUrlLower.includes("/platform/") ||
          refUrlLower.includes("yabanci-dizi") ||
          refUrlLower.includes("turkce-dublaj-diziler") ||
          refUrlLower.includes("turkce-altyazili-diziler")
        ) {
          resolvedCategory = "Yabancı Dizi";
        } else if (refUrlLower.includes("yerli-dizi") || refUrlLower.includes("yerli-turk-dizileri")) {
          resolvedCategory = "Yerli Dizi";
        }
      }

      const audioHeadTitle = (htmlText || "").match(/<title[^>]*>([^<]{1,250})<\/title>/i)?.[1] || "";
      const audioH1 = (htmlText || "").match(/<h1[^>]*>([\s\S]{1,250}?)<\/h1>/i)?.[1]?.replace(/<[^>]+>/g, " ") || "";
      const audioOgTitle = (htmlText || "").match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']{1,250})["']/i)?.[1] || "";
      const playerBarMatch = (htmlText || "").match(/<(?:div|section)[^>]+class=["'][^"']*(?:video|player|alternatif|source|dil)[^"']*["'][^>]*>([\s\S]{1,2800})/i);
      const playerActiveTab = (playerBarMatch?.[1] || "").match(/<(?:a|button|li)[^>]+class=["'][^"']*(?:selected|active)[^"']*["'][^>]*>([\s\S]{1,120}?)<\/(?:a|button|li)>/i)?.[1]?.replace(/<[^>]+>/g, " ") || "";
      const playerSectionText = (playerBarMatch?.[1] || "").replace(/<nav[\s\S]*?<\/nav>/gi, " ").replace(/<[^>]+>/g, " ");
      const pageAudioSample = `${pageTitle} ${audioHeadTitle} ${audioH1} ${audioOgTitle} ${playerActiveTab} ${effectiveJobUrl} ${job.referer || ""}`.toLowerCase();
      let pageAudioHint: "dublaj" | "altyazili" | null =
        /türkçe\s*altyaz[ıi]|turkce\s*altyaz[ıi]|turkce-altyazi|tr-altyazi/i.test(pageAudioSample)
          ? "altyazili"
          : /türkçe\s*dublaj|turkce\s*dublaj|turkce-dublaj|tr-dublaj/i.test(pageAudioSample)
          ? "dublaj"
          : null;
      if (!pageAudioHint && playerSectionText) {
        const hasPlayerAlt = /türkçe\s*altyaz[ıi]/i.test(playerSectionText);
        const hasPlayerDub = /türkçe\s*dublaj/i.test(playerSectionText);
        if (hasPlayerAlt && !hasPlayerDub) pageAudioHint = "altyazili";
        else if (hasPlayerDub && !hasPlayerAlt) pageAudioHint = "dublaj";
      }

      // Detect platform brand badges / tags embedded inside portal HTML metadata & breadcrumbs (excluding header/nav/footer)
      const htmlPlatformSample = (htmlText || "")
        .slice(0, 36000)
        .replace(/<(?:script|style|nav|header|footer)[\s\S]*?<\/(?:script|style|nav|header|footer)>/gi, " ")
        .toLowerCase();
      const pagePlatformHint =
        detectPlatformBrand(pageTitle, effectiveJobUrl, sourceName, `${job.referer || ""} ${resolvedCategory}`, resolvedCategory, resolvedMediaType) ||
        detectPlatformBrand(
          `${audioHeadTitle} ${audioOgTitle} ${
            htmlPlatformSample.match(/(netflix|disney\s*\+|prime\s*video|amazon\s*prime|hbo\s*max|apple\s*tv\+?|blutv|exxen|gain\.tv|puhutv|tabii|tod\s*tv|d-smart\s*go|turkcell\s*tv\+?)/i)?.[1] || ""
          }`,
          effectiveJobUrl,
          sourceName,
          job.referer || "",
          resolvedCategory,
          resolvedMediaType
        );

      if (
        resolvedCategory === "Türk Sineması" &&
        (pageAudioHint === "dublaj" ||
          pageAudioHint === "altyazili" ||
          /the\s+simpsons|star\s+wars|mandalorian|backrooms|28\s*y[ıi]l\s*sonra|kemik\s*tap[ıi]na[ğg][ıi]|harry\s*potter|spider-?man|john\s*wick|fast\s*&?\s*furious|h[ıi]zl[ıi]\s*ve\s*[öo]fkeli/i.test(
            pageTitle
          ))
      ) {
        resolvedCategory = "Sinema (Yabancı)";
      }

      if (
        isKanalDHomepageOrShortUrl(effectiveJobUrl, pageTitle) ||
        isVerticalVideoUrl(effectiveJobUrl) ||
        !isStrictMovieOrSeriesItem(pageTitle, effectiveJobUrl)
      ) {
        getRawDb().prepare(
          "UPDATE crawl_jobs SET status = 'skipped', error = 'Dikey video / Kanal D anasayfa / kısa video elendi', finished_at = ? WHERE id = ?"
        ).run(new Date().toISOString(), job.id);
        logs.push(`Atlandı (Dikey / Anasayfa / Kısa video): "${pageTitle}"`);
        return;
      }

      // Discover & enqueue FULL episode range (Sezon 1 Bölüm 1 -> Son Bölüm) BEFORE Playwright escalation
      let enqueuedEpisodesCount = 0;
      if (htmlText && (job.depth ?? 0) < 3 && (resolvedMediaType === "series" || resolvedMediaType === "program" || /dizi|bolum|sezon|tum_bolumler|tanitim|programlar/i.test(job.url))) {
        const portalHost = new URL(job.url).hostname.replace(/^www\./, "");
        const epMatches = Array.from(htmlText.matchAll(/<a[^>]+href=["']([^"']+)["'][^>]*>/gi));
        const epCandidates: Array<{ url: string; sortKey: number }> = [];
        const seenEp = new Set<string>();
        for (const em of epMatches) {
          const href = em[1];
          if (!href || !/bolum|izle|sezon|season|part|tum_bolumler|tum-bolumler|activeSeasonNumber/i.test(href) || isShortOrTrailer("", href)) continue;
          try {
            const epUrlObj = new URL(href, job.url);
            epUrlObj.hash = "";
            epUrlObj.searchParams.delete("yorum");
            const absEp = epUrlObj.toString();
            const epHost = epUrlObj.hostname.replace(/^www\./, "");
            if (epHost !== portalHost || absEp === job.url || seenEp.has(absEp)) continue;
            if (/\/fragman\/|fragmani/i.test(absEp)) continue;
            seenEp.add(absEp);
            const sMatch = absEp.match(/(\d{1,2})[-_]?sezon|sezon[-_=](\d{1,2})|season=(\d{1,2})|activeSeasonNumber=(\d{1,2})/i);
            const eMatch = absEp.match(/(\d{1,4})[-_]?bolum|bolum[-_]?(\d{1,4})|\/bolum\/(\d{1,4})/i);
            const seasonNum = sMatch ? parseInt(sMatch[1] || sMatch[2] || sMatch[3] || sMatch[4], 10) : 1;
            const epNum = eMatch ? parseInt(eMatch[1] || eMatch[2] || eMatch[3], 10) : 9999;
            epCandidates.push({ url: absEp, sortKey: seasonNum * 10000 + epNum });
          } catch {}
        }
        // Sort ascending from Episode 1 -> Latest Episode; enforce backlog cap + depth limit to prevent runaway queue growth
        if ((job.depth ?? 0) < 2 && epCandidates.length > 0) {
          const currentQ = Number(
            (getRawDb().prepare("SELECT count(*) as c FROM crawl_jobs WHERE status = 'queued'").get() as { c: number } | undefined)?.c || 0
          );
          const room = Math.min(20, Math.max(0, MAX_VOD_QUEUE_BACKLOG - currentQ));
          if (room > 0) {
            epCandidates.sort((a, b) => a.sortKey - b.sortKey);
            const epQueue = epCandidates.slice(0, room).map((c) => ({
              url: c.url,
              referer: job.referer || job.url,
              depth: (job.depth ?? 0) + 1,
              idPrefix: "vod_ep",
            }));
            enqueueCrawlJobs(epQueue);
            enqueuedEpisodesCount = epQueue.length;
          }
        }
      }

      // First try picking the highest-resolution Full HD stream from statically extracted URLs + sibling 1080p expansions
      let bestPick = await selectBestFullHdStream(streamUrls, effectiveJobUrl, pageTitle, extraHeadersByUrl);

      // Fast-path series index pages (/dizi/gibi, /dizi/severance/) that have no direct player yet just queued playable episodes
      const isSeriesLandingOnly =
        !bestPick &&
        !isBlockedOrEmpty &&
        enqueuedEpisodesCount >= 2 &&
        !/bolum[-_]?\d+|\/bolum\/|episode/i.test(effectiveJobUrl);

      if (isSeriesLandingOnly) {
        getRawDb().prepare(
          "UPDATE crawl_jobs SET status = 'done', finished_at = ?, error = NULL WHERE id = ?"
        ).run(new Date().toISOString(), job.id);
        logs.push(`Dizi Bölümleri Kuyruğa Alındı [${pageTitle}]: ${enqueuedEpisodesCount} bölüm`);
        return;
      }

      // If JS player/WAF/JS shell prevented static extraction, learned skill prefers Playwright, OR best static resolution is < 1080p, escalate to local Playwright CDP Chromium
      const initialLocalPlan = getSiteSkillPlan(effectiveJobUrl);
      const initialPageState = classifyLocalPageState(res.status, res.text);
      const shouldEscalatePlaywright =
        (isBlockedOrEmpty ||
          initialPageState === "js_shell" ||
          initialLocalPlan.skipStaticFirst ||
          !bestPick ||
          bestPick.val.maxHeight < 1080) &&
        (initialLocalPlan.skipStaticFirst ||
          initialPageState === "js_shell" ||
          /hdfilmcehennemi|dizipal|ddizi|trdiziizle|puhutv|tvplus|fullhdfilmizlesene|infilmizle|hdonlineizle|filmmakinesi|filmakinesi|yesilcamtv|showtv|kanald|trt|atv|startv|nowtv|tv8|tabii/i.test(
            effectiveJobUrl
          ));

      if (shouldEscalatePlaywright) {
        const pw = await extractPlaywrightVodStreams(effectiveJobUrl, 15000);
        if (pw.pageTitle && (!pageTitle || pageTitle === "Bilinmeyen" || pageTitle === titleFromUrlSlug(effectiveJobUrl))) {
          pageTitle = pw.pageTitle.replace(/(\s*[-|]\s*.*$)/, "").trim() || pageTitle;
        }
        if (!isStrictMovieOrSeriesItem(pageTitle, effectiveJobUrl)) {
          getRawDb().prepare(
            "UPDATE crawl_jobs SET status = 'skipped', error = 'Kısa video / fragman / müzik elendi', finished_at = ? WHERE id = ?"
          ).run(new Date().toISOString(), job.id);
          logs.push(`Atlandı (Kısa video / fragman / müzik): "${pageTitle}"`);
          return;
        }
        if (!posterUrl && pw.posterUrl) posterUrl = pw.posterUrl;
        if (pw.streams.length > 0) {
          const pwBest = await selectBestFullHdStream(pw.streams, effectiveJobUrl, pageTitle, extraHeadersByUrl);
          if (pwBest && (!bestPick || scoreVodCandidate(pwBest.url, pwBest.val) > scoreVodCandidate(bestPick.url, bestPick.val))) {
            bestPick = pwBest;
          }
        }
      }

      // Record local Playwright skill outcome (100% local, zero external API, zero human intervention)
      if (shouldEscalatePlaywright) {
        recordSiteSkillOutcome({
          urlOrDomain: effectiveJobUrl,
          strategy: "playwright_network",
          state: bestPick ? "ready" : "empty",
        });
      } else if (bestPick) {
        recordSiteSkillOutcome({
          urlOrDomain: effectiveJobUrl,
          strategy: "http_static",
          state: "ready",
        });
      }

      if (!bestPick && isBlockedOrEmpty) {
        const localPlan = getSiteSkillPlan(effectiveJobUrl);
        const pageState = classifyLocalPageState(res.status, res.text);
        const tried: Array<"http_static" | "playwright_dom" | "playwright_network"> = shouldEscalatePlaywright
          ? ["http_static", "playwright_network"]
          : ["http_static"];
        const decision = decideNextAutonomousAction({
          state: pageState,
          currentStrategy: shouldEscalatePlaywright ? "playwright_network" : "http_static",
          triedStrategies: tried,
          orderedStrategies: localPlan.orderedStrategies,
          attempts: job.attempts || 0,
        });
        recordSiteSkillOutcome({
          urlOrDomain: effectiveJobUrl,
          strategy: shouldEscalatePlaywright ? "playwright_network" : "http_static",
          state: pageState,
        });

        if (decision.action === "skip_permanent") {
          getRawDb().prepare(
            "UPDATE crawl_jobs SET status = 'skipped', error = ?, locked_at = NULL, finished_at = ? WHERE id = ?"
          ).run(`Yerel Tarayıcı: ${decision.reason}`, new Date().toISOString(), job.id);
          logs.push(`Kalıcı Atlandı [${job.url}]: ${decision.reason}`);
          return;
        }

        const retryState = scheduleJobRetryOrDead({
          id: job.id,
          httpStatus: res.status,
          error: `HTTP ${res.status} (${decision.reason})`.slice(0, 180),
          errorKind: res.errorKind === "ok" ? "ban" : res.errorKind,
          retryAfterSec: res.retryAfterSec ?? decision.cooldownSec,
        });
        errors++;
        logs.push(`Otomatik Yeniden Sıra [${job.url}]: ${decision.reason} -> ${retryState.finalStatus}`);
        return;
      }

      if (bestPick) {
        const sUrl = bestPick.url;
        const val = bestPick.val;
        if (
          val.isVertical ||
          isVerticalVideoUrl(sUrl) ||
          isKanalDHomepageOrShortUrl(sUrl, pageTitle) ||
          isBlockedMediaDomainOrUrl(sUrl, sourceName, resolvedCategory) ||
          isNonPlayableEmbedUrl(sUrl)
        ) {
          getRawDb().prepare(
            "UPDATE crawl_jobs SET status = 'skipped', error = 'Dikey video veya doğrudan oynatılamayan URL atlandı', finished_at = ? WHERE id = ?"
          ).run(new Date().toISOString(), job.id);
          return;
        }
        const q = normalizeVodQualityFields(val);
        const aiVerdict = await aiVerifyStreamPreAdmit("vod_classifier", {
          url: sUrl,
          title: pageTitle,
          category: resolvedCategory,
          source: sourceName,
          type: resolvedMediaType === "program" ? "series" : resolvedMediaType,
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
        const admittedTitle = deriveTitleFromSlugUrl(effectiveJobUrl, aiVerdict.title || pageTitle);
        const isAdmittedNews =
          resolvedIsNews ||
          aiVerdict.type === "news" ||
          isNewsStreamOrProgram({
            title: admittedTitle,
            type: aiVerdict.type,
            category: aiVerdict.category || resolvedCategory,
            stream_url: sUrl,
            source: sourceName,
            source_website: job.referer || effectiveJobUrl,
          });
        const isAdmittedProgram =
          !isAdmittedNews &&
          (resolvedIsProgram ||
            isTvOrComedyProgram({
              title: admittedTitle,
              type: aiVerdict.type,
              category: aiVerdict.category || resolvedCategory,
              stream_url: sUrl,
              source: sourceName,
              source_website: job.referer || effectiveJobUrl,
            }));
        const admittedType: "movie" | "series" | "news" | "program" = isAdmittedNews
          ? "news"
          : isAdmittedProgram
          ? "program"
          : aiVerdict.type === "movie" || aiVerdict.type === "series"
          ? aiVerdict.type
          : resolvedMediaType === "news"
          ? "news"
          : resolvedMediaType;
        const admittedCategory = isAdmittedNews
          ? "Haber Programları"
          : isAdmittedProgram
          ? detectTvProgramCategory({
              title: admittedTitle,
              category: aiVerdict.category || resolvedCategory,
              stream_url: sUrl,
              source: sourceName,
              source_website: job.referer || effectiveJobUrl,
            })
          : resolvedCategory === "Yeşilçam" || resolvedCategory === "Türk Sineması" || resolvedCategory === "Yabancı Dizi"
          ? resolvedCategory
          : aiVerdict.category || resolvedCategory;
        if (!posterUrl || isBrokenOrPlaceholderPoster(posterUrl)) {
          posterUrl = await resolvePosterForTitle({
            title: admittedTitle,
            sourceWebsite: effectiveJobUrl,
            type: admittedType,
            streamUrl: sUrl,
          });
        }
        const failoverGroup = normalizeFailoverGroup(admittedTitle, admittedType);
        const vodMeta = extractVodMetadata(
          admittedTitle,
          sUrl,
          admittedCategory,
          sourceName,
          job.referer || effectiveJobUrl,
          val.variants,
          admittedType
        );
        const detectedAudioLang =
          aiVerdict.audioLang && aiVerdict.audioLang !== "orijinal"
            ? aiVerdict.audioLang
            : val.audioTrackLang ||
              pageAudioHint ||
              (vodMeta.audioLang !== "orijinal" ? vodMeta.audioLang : null) ||
              detectVodAudioLanguage(
                admittedTitle,
                sUrl,
                admittedCategory,
                sourceName,
                job.referer || effectiveJobUrl,
                val.variants
              );
        const detectedPlatformBrand =
          aiVerdict.platformBrand ||
          vodMeta.platformBrand ||
          pagePlatformHint ||
          detectPlatformBrand(
            admittedTitle,
            sUrl,
            sourceName,
            job.referer || effectiveJobUrl,
            admittedCategory,
            admittedType
          );
        const isTurkishOrigin =
          admittedType === "news" ||
          admittedType === "program" ||
          admittedCategory === "Yeşilçam" ||
          admittedCategory === "Türk Sineması" ||
          detectedAudioLang === "yerli" ||
          /trdiziizle|ddizi|puhutv|kanald|show tv|star tv|trt 1|atv|now|tv8|yeşilçam|tabii|d-smart|turkcell/i.test(sourceName);
        const geoCountry = isTurkishOrigin ? "TR" : "GLOBAL";

        const streamId = `${
          admittedType === "news" ? "news" : admittedType === "program" ? "prog" : "vod"
        }_${crypto.createHash("sha256").update(sUrl).digest("base64url").slice(0, 16)}`;
        const activeDb = getRawDb();
        let exists = activeDb
          .prepare("SELECT id, quality_tier, bitrate_kbps, stream_url FROM autonomous_streams WHERE stream_url = ?")
          .get(sUrl) as
          | { id: string; quality_tier?: string; bitrate_kbps?: number | null; stream_url?: string }
          | undefined;

        // Cross-source deduplication: merge identical movies or single series episodes arriving from multiple sources
        if (!exists && (admittedType === "movie" || admittedType === "series")) {
          const targetCanonicalKey = computeCanonicalMediaKey({
            title: admittedTitle,
            type: admittedType,
            seasonNumber: vodMeta.seasonNumber,
            episodeNumber: vodMeta.episodeNumber,
          });
          if (targetCanonicalKey) {
            const normalizedSearch = cleanTitle(admittedTitle).toLowerCase();
            const candidates = activeDb
              .prepare(
                `SELECT id, title, season_number, episode_number, quality_tier, bitrate_kbps, stream_url
                 FROM autonomous_streams
                 WHERE type = ?
                   AND (
                     (season_number IS ? AND episode_number IS ?)
                     OR normalized_title = ?
                   )
                 LIMIT 40`
              )
              .all(admittedType, vodMeta.seasonNumber ?? null, vodMeta.episodeNumber ?? null, normalizedSearch) as Array<{
              id: string;
              title: string;
              season_number: number | null;
              episode_number: number | null;
              quality_tier?: string;
              bitrate_kbps?: number | null;
              stream_url?: string;
            }>;
            const matched = candidates.find(
              (row) =>
                computeCanonicalMediaKey({
                  title: row.title,
                  type: admittedType,
                  seasonNumber: row.season_number,
                  episodeNumber: row.episode_number,
                }) === targetCanonicalKey
            );
            if (matched) {
              exists = matched;
            }
          }
        }

        if (!exists) {
          const tsNow = new Date().toISOString();
          const serializedCustomHeaders = JSON.stringify(val.customHeaders || {});
          activeDb.prepare(
            `
            INSERT OR REPLACE INTO autonomous_streams (
              id, title, normalized_title, type, category, stream_url,
              poster_image_url, resolution, quality_tier, quality_reason, bitrate_kbps, variants, response_ms, source, source_website,
              custom_headers, failover_group, release_year, broadcaster, season_number, episode_number,
              audio_lang, platform_brand, origin_scope, media_kind, iptv_group,
              status, is_active, priority, geo_country, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', 1, ?, ?, ?, ?)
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
            serializedCustomHeaders,
            failoverGroup,
            vodMeta.releaseYear,
            vodMeta.broadcaster || sourceName,
            vodMeta.seasonNumber,
            vodMeta.episodeNumber,
            detectedAudioLang,
            detectedPlatformBrand,
            vodMeta.originScope,
            vodMeta.mediaKind,
            vodMeta.iptvGroup,
            q.priorityBoost,
            geoCountry,
            tsNow,
            tsNow
          );
          streamsFound++;
        } else {
          const qualityRank = (tier?: string | null): number => {
            const t = String(tier || "").toUpperCase();
            if (t === "UHD" || t === "4K") return 4;
            if (t === "FHD" || t === "1080P") return 3;
            if (t === "HD" || t === "720P") return 2;
            if (t === "SD" || t === "480P") return 1;
            return 0;
          };
          const newBetter =
            exists.stream_url === sUrl ||
            qualityRank(q.qualityTier) > qualityRank(exists.quality_tier) ||
            (qualityRank(q.qualityTier) === qualityRank(exists.quality_tier) &&
              Number(val.bitrateKbps || 0) > Number(exists.bitrate_kbps || 0));
          const serializedCustomHeaders = JSON.stringify(val.customHeaders || {});
          activeDb.prepare(
            `UPDATE autonomous_streams
             SET type = ?, category = ?,
                 stream_url = CASE WHEN ? = 1 THEN ? ELSE stream_url END,
                 resolution = CASE WHEN ? = 1 THEN ? ELSE resolution END,
                 quality_tier = CASE WHEN ? = 1 THEN ? ELSE quality_tier END,
                 quality_reason = CASE WHEN ? = 1 THEN ? ELSE quality_reason END,
                 bitrate_kbps = CASE WHEN ? = 1 THEN COALESCE(?, bitrate_kbps) ELSE bitrate_kbps END,
                 poster_image_url = COALESCE(poster_image_url, ?),
                 variants = CASE WHEN ? = 1 THEN ? ELSE variants END,
                 response_ms = CASE WHEN ? = 1 THEN ? ELSE response_ms END,
                 custom_headers = CASE WHEN ? = 1 AND ? != '{}' THEN ? ELSE custom_headers END,
                 failover_group = ?,
                 release_year = COALESCE(release_year, ?),
                 broadcaster = COALESCE(broadcaster, ?),
                 season_number = COALESCE(season_number, ?),
                 episode_number = COALESCE(episode_number, ?),
                 audio_lang = CASE WHEN ? IN ('dublaj', 'altyazili') THEN ? ELSE COALESCE(audio_lang, ?) END,
                 platform_brand = COALESCE(platform_brand, ?),
                 origin_scope = COALESCE(origin_scope, ?),
                 media_kind = COALESCE(media_kind, ?),
                 iptv_group = COALESCE(iptv_group, ?),
                 geo_country = ?,
                 priority = MAX(priority, ?), updated_at = ?
             WHERE id = ?`
          ).run(
            admittedType,
            admittedCategory,
            newBetter ? 1 : 0,
            sUrl,
            newBetter ? 1 : 0,
            q.resolution,
            newBetter ? 1 : 0,
            q.qualityTier,
            newBetter ? 1 : 0,
            q.qualityReason,
            newBetter ? 1 : 0,
            val.bitrateKbps,
            posterUrl,
            newBetter ? 1 : 0,
            JSON.stringify(val.variants || []),
            newBetter ? 1 : 0,
            val.responseMs,
            newBetter ? 1 : 0,
            serializedCustomHeaders,
            serializedCustomHeaders,
            failoverGroup,
            vodMeta.releaseYear,
            vodMeta.broadcaster || sourceName,
            vodMeta.seasonNumber,
            vodMeta.episodeNumber,
            detectedAudioLang,
            detectedAudioLang,
            detectedAudioLang,
            detectedPlatformBrand,
            vodMeta.originScope,
            vodMeta.mediaKind,
            vodMeta.iptvGroup,
            geoCountry,
            q.priorityBoost,
            new Date().toISOString(),
            exists.id
          );
        }

        getRawDb().prepare("UPDATE crawl_jobs SET status = 'done', locked_at = NULL, finished_at = ? WHERE id = ?").run(
          new Date().toISOString(),
          job.id
        );
        logs.push(
          `İşlendi: "${pageTitle}" (${normalizeVodQualityFields(bestPick.val).resolution})`
        );
      } else if ((job.attempts || 0) < 2) {
        const retryState = scheduleJobRetryOrDead({
          id: job.id,
          httpStatus: res.status || 200,
          error: `Oynatılabilir akış ayıklanamadı (${streamUrls.length} aday elendi)`,
          errorKind: "transient",
        });
        logs.push(`Tekrar Kuyrukta [${pageTitle}]: Akış bulunamadı -> ${retryState.finalStatus}`);
      } else {
        getRawDb().prepare(
          "UPDATE crawl_jobs SET status = 'skipped', locked_at = NULL, error = 'Oynatılabilir video akışı bulunamadı', finished_at = ? WHERE id = ?"
        ).run(new Date().toISOString(), job.id);
        logs.push(`Atlandı (Akış yok): "${pageTitle}" (${streamUrls.length} aday denendi)`);
      }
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
      coalesce(sum(CASE WHEN (${FOREIGN_SERIES_SQL_CONDITION}) THEN 1 ELSE 0 END), 0) as totalForeignSeries,
      coalesce(sum(CASE WHEN lower(coalesce(audio_lang, '')) = 'dublaj' OR lower(title) LIKE '%dublaj%' THEN 1 ELSE 0 END), 0) as totalDublaj,
      coalesce(sum(CASE WHEN lower(coalesce(audio_lang, '')) = 'altyazili' OR lower(title) LIKE '%altyaz%' THEN 1 ELSE 0 END), 0) as totalAltyazili,
      coalesce(sum(CASE WHEN (${YESILCAM_SQL_CONDITION}) THEN 1 ELSE 0 END), 0) as totalYesilcam,
      coalesce(sum(CASE WHEN (${TURK_SINEMA_SQL_CONDITION}) THEN 1 ELSE 0 END), 0) as totalTurkSinema,
      coalesce(sum(CASE WHEN (${YESILCAM_SQL_CONDITION}) AND (upper(coalesce(quality_tier, '')) IN ('1080P', 'FHD', '4K')) THEN 1 ELSE 0 END), 0) as totalYesilcamFhd,
      coalesce(sum(CASE WHEN (${TURK_SINEMA_SQL_CONDITION}) AND (upper(coalesce(quality_tier, '')) IN ('1080P', 'FHD', '4K')) THEN 1 ELSE 0 END), 0) as totalTurkSinemaFhd,
      coalesce(sum(CASE WHEN (${TURKISH_PLATFORM_SQL_CONDITION}) THEN 1 ELSE 0 END), 0) as totalYerliPlatforms,
      coalesce(sum(CASE WHEN (${FOREIGN_PLATFORM_SQL_CONDITION}) THEN 1 ELSE 0 END), 0) as totalYabanciPlatforms
    FROM autonomous_streams
    WHERE ${PURE_VOD_SQL_CONDITION}
  `
    )
    .get() as {
      totalMovies: number;
      totalSeries: number;
      totalForeignSeries: number;
      totalDublaj: number;
      totalAltyazili: number;
      totalYesilcam: number;
      totalTurkSinema: number;
      totalYesilcamFhd: number;
      totalTurkSinemaFhd: number;
      totalYerliPlatforms: number;
      totalYabanciPlatforms: number;
    };

  const newsRow = db
    .prepare(`SELECT count(*) as c FROM autonomous_streams WHERE ${PURE_NEWS_SQL_CONDITION}`)
    .get() as { c: number } | undefined;

  const progRow = db
    .prepare(
      `SELECT
         count(*) as totalTvPrograms,
         coalesce(sum(CASE WHEN (${COMEDY_TV_PROGRAM_SQL_CONDITION}) THEN 1 ELSE 0 END), 0) as totalComedyPrograms
       FROM autonomous_streams
       WHERE ${PURE_TV_PROGRAMS_SQL_CONDITION}`
    )
    .get() as { totalTvPrograms: number; totalComedyPrograms: number } | undefined;

  const vodUrlFilter = `(url LIKE '%dizi%' OR url LIKE '%film%' OR url LIKE '%izle%' OR url LIKE '%ddizi%' OR url LIKE '%trdiziizle%' OR url LIKE '%puhutv%' OR url LIKE '%tvplus%' OR url LIKE '%dsmart%' OR url LIKE '%tabii%' OR url LIKE '%fullhdfilmizlesene%' OR url LIKE '%infilmizle%' OR url LIKE '%hdonlineizle%' OR url LIKE '%filmmakinesi%' OR url LIKE '%filmakinesi%' OR url LIKE '%yesilcamtv%' OR url LIKE '%dizipal%' OR url LIKE '%kanald%' OR url LIKE '%startv%' OR url LIKE '%showtv%' OR url LIKE '%nowtv%' OR url LIKE '%tv8%' OR url LIKE '%filmcehennemi%') AND url NOT LIKE '%/wp-json/%' AND url NOT LIKE '%oembed%'`;

  const queuedJobsRow = db
    .prepare(`SELECT count(*) as c FROM crawl_jobs WHERE status = 'queued' AND ${vodUrlFilter}`)
    .get() as { c: number };

  const runningJobsRow = db
    .prepare(`SELECT count(*) as c FROM crawl_jobs WHERE status = 'running' AND ${vodUrlFilter}`)
    .get() as { c: number };

  const completedJobsRow = db
    .prepare(`SELECT count(*) as c FROM crawl_jobs WHERE status = 'done' AND ${vodUrlFilter}`)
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
  const totalForeignSeries = countsRow?.totalForeignSeries || 0;
  const totalTurkishSeries = Math.max(0, totalSeries - totalForeignSeries);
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
    totalForeignSeries,
    totalTurkishSeries,
    totalDublaj: countsRow?.totalDublaj || 0,
    totalAltyazili: countsRow?.totalAltyazili || 0,
    totalNews: Number(newsRow?.c || 0),
    totalYesilcam,
    totalTurkSinema,
    totalTurkishCinema,
    totalYesilcamFhd,
    totalTurkSinemaFhd,
    totalTurkishCinemaFhd: totalYesilcamFhd + totalTurkSinemaFhd,
    totalTvPrograms: Number(progRow?.totalTvPrograms || 0),
    totalComedyPrograms: Number(progRow?.totalComedyPrograms || 0),
    totalYerliPlatforms: countsRow?.totalYerliPlatforms || 0,
    totalYabanciPlatforms: countsRow?.totalYabanciPlatforms || 0,
    queuedVodJobs: queuedJobsRow?.c || 0,
    runningVodJobs: runningJobsRow?.c || 0,
    completedVodJobs: completedJobsRow?.c || 0,
    platforms: platformsRows || [],
  };
}

/**
 * Dedicated News Bot (Haberler Botu):
 * Scans official Turkish news networks & news bulletin programs (ATV Hafta Sonu, ATV Ana Haber,
 * Kanal D Ana Haber, TRT Haber, A Haber, NOW Haber) and stores them exclusively under type = 'news'
 * so news never mixes with Movies or Series.
 */
export async function runNewsBotCrawler(): Promise<{
  pagesScanned: number;
  discovered: number;
  inserted: number;
  logs: string[];
}> {
  const db = getRawDb();
  const logs: string[] = [];
  let pagesScanned = 0;
  let discovered = 0;
  let inserted = 0;

  // Step 1: Normalize any pre-existing news programs mistakenly stored as series/movie into type = 'news'
  try {
    const preRows = db
      .prepare("SELECT id, title, type, category, stream_url, source, source_website FROM autonomous_streams WHERE type IN ('series', 'movie', 'live_tv')")
      .all() as Array<any>;
    const updNews = db.prepare("UPDATE autonomous_streams SET type = 'news', category = CASE WHEN lower(coalesce(category,'')) = 'haber' THEN 'Canlı Haber' ELSE 'Haber Programları' END, updated_at = ? WHERE id = ?");
    const nowIso = new Date().toISOString();
    withTransaction(db, () => {
      for (const r of preRows) {
        if (isNewsStreamOrProgram(r)) {
          updNews.run(nowIso, r.id);
        }
      }
    });
  } catch {}

  const newsSeeds = [
    { url: "https://www.trthaber.com/canli-yayin-izle.html", source: "TRT Haber", category: "Canlı Haber", kind: "live" },
    { url: "https://www.atv.com.tr/programlar", source: "ATV", category: "Haber Programları", kind: "program_list" },
    { url: "https://www.kanald.com.tr/programlar", source: "Kanal D", category: "Haber Programları", kind: "program_list" },
    { url: "https://www.nowtv.com.tr/now-haber", source: "NOW", category: "Haber Programları", kind: "program_page" },
  ];

  const watchUrls = new Map<string, { title: string; source: string; category: string }>();

  for (const seed of newsSeeds) {
    try {
      const res = await smartFetch(seed.url, { timeoutMs: 8000, kind: "document", country: "TR", attempts: 1 });
      pagesScanned++;
      if (!res.text || res.status >= 400) continue;

      if (seed.kind === "live") {
        const extraction = await extractStaticPlayerStreams(res.text, res.finalUrl || seed.url);
        for (const sUrl of extraction.streams) {
          if (isBlockedMediaDomainOrUrl(sUrl) || isNonPlayableEmbedUrl(sUrl)) continue;
          const best = await selectBestFullHdStream([sUrl], seed.url, `${seed.source} Canlı Yayın`, extraction.extraHeadersByUrl);
          if (best) {
            const tsNow = new Date().toISOString();
            const q = normalizeVodQualityFields(best.val);
            const id = `news_${crypto.createHash("sha256").update(best.url).digest("base64url").slice(0, 16)}`;
            db.prepare(
              `INSERT OR REPLACE INTO autonomous_streams (
                id, title, normalized_title, type, category, stream_url, resolution, quality_tier, bitrate_kbps, response_ms,
                source, source_website, custom_headers, failover_group, broadcaster, audio_lang, status, is_active, priority, geo_country, created_at, updated_at
              ) VALUES (?, ?, ?, 'news', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'yerli', 'active', 1, 95, 'TR', ?, ?)`
            ).run(
              id,
              `${seed.source} Canlı Yayın`,
              cleanTitle(`${seed.source} canli yayin`).toLowerCase(),
              seed.category,
              best.url,
              q.resolution,
              q.qualityTier,
              best.val.bitrateKbps,
              best.val.responseMs,
              seed.source,
              seed.url,
              JSON.stringify(best.val.customHeaders || {}),
              normalizeFailoverGroup(`${seed.source} Canlı`, "news"),
              seed.source,
              tsNow,
              tsNow
            );
            inserted++;
            discovered++;
          }
        }
        continue;
      }

      const anchors = Array.from(res.text.matchAll(/<a[^>]+href=["']([^"']+)["'][^>]*>(.*?)<\/a>/gi));
      for (const m of anchors) {
        const href = m[1];
        const text = (m[2] || "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
        if (!/haber|hafta-sonu|kahvalti|gun-ortasi/i.test(`${href} ${text}`)) continue;
        if (/\/(haber|haberler)\/?$/i.test(href)) continue;
        try {
          const abs = new URL(href, seed.url).toString();
          if (!watchUrls.has(abs) && watchUrls.size < 25) {
            watchUrls.set(abs, {
              title: text && text.length >= 3 ? cleanTitle(text) : titleFromUrlSlug(abs),
              source: seed.source,
              category: "Haber Programları",
            });
          }
        } catch {}
      }
    } catch (err: any) {
      logs.push(`Haber Botu Hatası [${seed.source}]: ${err?.message || "Ağ hatası"}`);
    }
  }

  const startedAt = Date.now();
  let pwFallbacksUsed = 0;
  for (const [pageUrl, meta] of Array.from(watchUrls.entries()).slice(0, 8)) {
    if (Date.now() - startedAt > 24_000) break;
    try {
      const staticRes = await smartFetch(pageUrl, { timeoutMs: 6500, kind: "document", country: "TR", attempts: 1 });
      let html = staticRes.text || "";
      let status = staticRes.status;
      if ((!html || status >= 400) && pwFallbacksUsed < 2 && Date.now() - startedAt < 18_000) {
        pwFallbacksUsed++;
        const pRes = await fetchHtmlWithPlaywrightFallback(pageUrl);
        html = pRes.html;
        status = pRes.status;
      }
      pagesScanned++;
      if (!html || status >= 400) continue;
      const extraction = await extractStaticPlayerStreams(html, pageUrl);
      let candidates = [...extraction.streams];
      if (candidates.length === 0 && pwFallbacksUsed < 2 && Date.now() - startedAt < 18_000) {
        pwFallbacksUsed++;
        const pw = await extractPlaywrightVodStreams(pageUrl, 8000).catch(() => ({ streams: [] as string[] }));
        candidates = pw.streams;
      }
      if (candidates.length === 0) {
        const subMatches = Array.from(html.matchAll(/href=["']([^"']*(?:ana-haber|hafta-sonu|kahvalti)[^"']*\/izle[^"']*)["']/gi));
        for (const sm of subMatches.slice(0, 2)) {
          if (Date.now() - startedAt > 24_000) break;
          try {
            const subUrl = new URL(sm[1], pageUrl).toString();
            const subHtml = await smartFetch(subUrl, { timeoutMs: 5500, kind: "document", country: "TR", attempts: 1 });
            if (subHtml.text) {
              const subEx = await extractStaticPlayerStreams(subHtml.text, subUrl);
              if (subEx.streams.length > 0) {
                const best = await selectBestFullHdStream(subEx.streams, subUrl, meta.title, subEx.extraHeadersByUrl);
                if (best) {
                  const tsNow = new Date().toISOString();
                  const q = normalizeVodQualityFields(best.val);
                  const id = `news_${crypto.createHash("sha256").update(best.url).digest("base64url").slice(0, 16)}`;
                  db.prepare(
                    `INSERT OR REPLACE INTO autonomous_streams (
                      id, title, normalized_title, type, category, stream_url, resolution, quality_tier, bitrate_kbps, response_ms,
                      source, source_website, custom_headers, failover_group, broadcaster, audio_lang, status, is_active, priority, geo_country, created_at, updated_at
                    ) VALUES (?, ?, ?, 'news', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'yerli', 'active', 1, 90, 'TR', ?, ?)`
                  ).run(
                    id,
                    `${meta.source} - ${meta.title}`,
                    cleanTitle(`${meta.source} ${meta.title}`).toLowerCase(),
                    meta.category,
                    best.url,
                    q.resolution,
                    q.qualityTier,
                    best.val.bitrateKbps,
                    best.val.responseMs,
                    meta.source,
                    subUrl,
                    JSON.stringify(best.val.customHeaders || {}),
                    normalizeFailoverGroup(meta.title, "news"),
                    meta.source,
                    tsNow,
                    tsNow
                  );
                  inserted++;
                  discovered++;
                }
              }
            }
          } catch {}
        }
      } else {
        const best = await selectBestFullHdStream(candidates, pageUrl, meta.title, extraction.extraHeadersByUrl);
        if (best) {
          const tsNow = new Date().toISOString();
          const q = normalizeVodQualityFields(best.val);
          const id = `news_${crypto.createHash("sha256").update(best.url).digest("base64url").slice(0, 16)}`;
          db.prepare(
            `INSERT OR REPLACE INTO autonomous_streams (
              id, title, normalized_title, type, category, stream_url, resolution, quality_tier, bitrate_kbps, response_ms,
              source, source_website, custom_headers, failover_group, broadcaster, audio_lang, status, is_active, priority, geo_country, created_at, updated_at
            ) VALUES (?, ?, ?, 'news', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'yerli', 'active', 1, 90, 'TR', ?, ?)`
          ).run(
            id,
            `${meta.source} - ${meta.title}`,
            cleanTitle(`${meta.source} ${meta.title}`).toLowerCase(),
            meta.category,
            best.url,
            q.resolution,
            q.qualityTier,
            best.val.bitrateKbps,
            best.val.responseMs,
            meta.source,
            pageUrl,
            JSON.stringify(best.val.customHeaders || {}),
            normalizeFailoverGroup(meta.title, "news"),
            meta.source,
            tsNow,
            tsNow
          );
          inserted++;
          discovered++;
        }
      }
    } catch {}
  }

  const msg = `Haberler Botu: ${pagesScanned} sayfa tarandı, ${discovered} haber programı/kanalı işlendi, ${inserted} aktif haber akışı eklendi.`;
  logs.push(msg);
  try {
    db.prepare("INSERT INTO scraper_logs (level, phase, message, created_at) VALUES ('ok', 'news_bot', ?, ?)").run(
      msg,
      new Date().toISOString()
    );
  } catch {}
  return { pagesScanned, discovered, inserted, logs };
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
    const nowIso = new Date().toISOString();
    const softStmt = db.prepare(
      `UPDATE autonomous_streams
       SET status = 'quarantined',
           is_active = 0,
           quarantine_reason = 'Kısa klip/fragman şüphesi [Nomos Kalkanı: Silinmeden karantinaya alındı]',
           updated_at = ?
       WHERE id = ? AND status != 'quarantined'`
    );
    for (const id of toDeleteStreamIds) {
      const info = softStmt.run(nowIso, id);
      if (info.changes > 0) purgedStreams++;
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
