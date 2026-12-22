import crypto from "node:crypto";
import { getRawDb } from "../db";
import {
  validateStream,
  isAudioOnlyOrSubVariantUrl,
  inferResolutionFromUrl,
  tierFromBitrateKbps,
  type ValidationResult,
} from "./validate.server";
import { withPlaywrightSlot } from "./fetch.server";
import { isShortOrTrailer, cleanTitle } from "./regex.server";
import { getPlaywrightCookiesForUrl } from "./cookie-vault.server";

export function isNonPlayableWrapperUrl(url: string): boolean {
  const lower = (url || "").toLowerCase();
  return (
    !lower.startsWith("http") ||
    lower.includes("setplay.sbs/player") ||
    lower.includes("youtube.com/watch") ||
    lower.includes("youtu.be/") ||
    lower.includes("doubleclick.net") ||
    lower.includes("googlesyndication.com") ||
    lower.includes("google-analytics.com") ||
    lower.includes("hdfilmcehennemi.life/film/") ||
    lower.includes("downloader.disk.yandex.ru/preview/") ||
    lower.includes("content_type=image")
  );
}

/**
 * Expands low-res VOD URLs into likely higher-resolution sibling URLs
 * (e.g. Show TV / Ciner `_1280x720.mp4` -> `.m3u8` + `_1920x1080.mp4`,
 *  Tabii `media-1/stream.m3u8` -> `media-4` / `media-5` / `master.m3u8`).
 */
export function expandHigherQualitySiblings(urls: string[]): string[] {
  const out = new Set<string>();

  for (const raw of urls) {
    if (!raw || typeof raw !== "string") continue;
    const u = raw.trim();
    if (!/^https?:\/\//i.test(u)) continue;

    // 1. Ciner / Show TV pattern: .../HASH_640x360.mp4 -> .../HASH.m3u8 and .../HASH_1920x1080.mp4
    const cinerMatch = u.match(/^(https?:\/\/[^?#]+?)_(?:\d{3,4}x\d{3,4})\.mp4(\?[^#]*)?$/i);
    if (cinerMatch) {
      const base = cinerMatch[1];
      const qs = cinerMatch[2] || "";
      out.add(`${base}.m3u8${qs}`);
      out.add(`${base}_1920x1080.mp4${qs}`);
    }

    // 2. Generic _720p / _480p / _360p MP4 upgrade hints
    if (/[_\-/](?:240p|360p|480p|720p)(?:[._/\-?]|$)/i.test(u)) {
      out.add(u.replace(/([_\-/])(?:240p|360p|480p|720p)([._/\-?]|$)/gi, "$11080p$2"));
    }

    // 3. Tabii / multi-media-folder HLS pattern: .../media-1/stream.m3u8 -> master.m3u8 / media-5 / media-4
    if (/\/media-[1-3]\/stream\.m3u8(\?|$)/i.test(u)) {
      out.add(u.replace(/\/media-[1-3]\/stream\.m3u8/i, "/master.m3u8"));
      out.add(u.replace(/\/media-[1-3]\/stream\.m3u8/i, "/playlist.m3u8"));
      out.add(u.replace(/\/media-[1-3]\/stream\.m3u8/i, "/media-5/stream.m3u8"));
      out.add(u.replace(/\/media-[1-3]\/stream\.m3u8/i, "/media-4/stream.m3u8"));
    }

    out.add(u);
  }

  return Array.from(out);
}

/**
 * Computes a deterministic preference score for VOD candidate streams.
 * Strongly prefers Full HD (1080p / 4K) master HLS playlists over lower-res single files or sub-variants.
 */
export function scoreVodCandidate(url: string, val?: ValidationResult): number {
  const lower = (url || "").toLowerCase();
  if (isNonPlayableWrapperUrl(lower)) return -1000;
  if (isAudioOnlyOrSubVariantUrl(lower) || val?.isAudioOnly) return -600;

  let score = 0;

  // Master playlist or direct stream format preference
  const isM3u =
    lower.includes(".m3u8") ||
    /\/manifests\/[^?\s]+\/master\.txt(\?|$)/i.test(lower) ||
    /\/api\/stream\.php\?/i.test(lower) ||
    /\/(?:list|m3u|hls|playlist)\/[a-zA-Z0-9_-]{10,}/i.test(lower);
  if (val?.isMasterPlaylist) score += 160;
  else if (isM3u) score += 80;
  else if (/\.(mp4|mkv|webm)(\?|$)/i.test(lower)) score += 30;

  if (/master\.(?:m3u8|txt)|playlist\.m3u8|hotstream\.club\/list\//i.test(lower)) score += 50;

  const inferred = inferResolutionFromUrl(url);
  const height = val?.maxHeight && val.maxHeight > 0 ? val.maxHeight : inferred.height;

  if (height >= 2160) score += 520;
  else if (height >= 1440) score += 460;
  else if (height >= 1080) score += 420;
  else if (height >= 720) score += 220;
  else if (height >= 480) score += 70;
  else if (height > 0) score -= 120;

  if (val?.bitrateKbps && val.bitrateKbps > 0) {
    score += Math.min(80, Math.round(val.bitrateKbps / 120));
  }

  return score;
}

export function normalizeVodQualityFields(val: ValidationResult): {
  resolution: string;
  qualityTier: string;
  qualityReason: string | null;
  priorityBoost: number;
} {
  const h = val.maxHeight || 0;
  if (h >= 2160) return { resolution: "4K", qualityTier: "4K", qualityReason: null, priorityBoost: 90 };
  if (h >= 1440) return { resolution: "1440p", qualityTier: "1080P", qualityReason: null, priorityBoost: 88 };
  if (h >= 1000) return { resolution: "1080p", qualityTier: "1080P", qualityReason: null, priorityBoost: 85 };
  if (h >= 700) return { resolution: "720p", qualityTier: "720P", qualityReason: null, priorityBoost: 70 };
  if (h >= 576) return { resolution: `${h}p`, qualityTier: "720P", qualityReason: null, priorityBoost: 66 };
  if (h >= 400) return { resolution: `${h}p`, qualityTier: "SD", qualityReason: null, priorityBoost: 52 };
  if (h > 0) return { resolution: `${h}p`, qualityTier: "SD", qualityReason: null, priorityBoost: 45 };

  if (val.qualityTier === "FHD") return { resolution: "1080p", qualityTier: "1080P", qualityReason: val.qualityReason ?? null, priorityBoost: 85 };
  if (val.qualityTier === "HD") return { resolution: "720p", qualityTier: "720P", qualityReason: val.qualityReason ?? null, priorityBoost: 70 };
  if (val.qualityTier === "SD") return { resolution: "SD", qualityTier: "SD", qualityReason: val.qualityReason ?? null, priorityBoost: 50 };

  if (val.bitrateKbps && val.bitrateKbps > 0) {
    const bw = tierFromBitrateKbps(val.bitrateKbps);
    if (bw.qualityTier === "FHD") return { resolution: "1080p", qualityTier: "1080P", qualityReason: `Bitrate tahmini (${val.bitrateKbps} kbps)`, priorityBoost: 80 };
    if (bw.qualityTier === "HD") return { resolution: "720p", qualityTier: "720P", qualityReason: `Bitrate tahmini (${val.bitrateKbps} kbps)`, priorityBoost: 68 };
    if (bw.qualityTier === "SD") return { resolution: "480p", qualityTier: "SD", qualityReason: `Bitrate tahmini (${val.bitrateKbps} kbps)`, priorityBoost: 48 };
  }

  return {
    resolution: val.resolution && val.resolution !== "unknown" ? val.resolution : "auto",
    qualityTier: "unknown",
    qualityReason: val.qualityReason || "Çözünürlük veya bitrate bilgisi alınamadı",
    priorityBoost: 55,
  };
}

/**
 * Probes candidate stream URLs and returns the highest-resolution playable Full HD stream,
 * instead of stopping at the first low-res stream that responds HTTP 200.
 */
export async function selectBestFullHdStream(
  rawCandidates: string[],
  referer: string,
  titleHint = "",
  extraHeadersByUrl?: Record<string, Record<string, string>>
): Promise<{ url: string; val: ValidationResult } | null> {
  const expanded = expandHigherQualitySiblings(rawCandidates)
    .filter((u) => !isNonPlayableWrapperUrl(u) && !isAudioOnlyOrSubVariantUrl(u) && !isShortOrTrailer(titleHint, u));

  const preSorted = [...expanded].sort((a, b) => scoreVodCandidate(b) - scoreVodCandidate(a));

  let best: { url: string; val: ValidationResult; score: number } | null = null;
  let probed = 0;

  for (const candidate of preSorted) {
    if (probed >= 7) break;
    probed++;

    const val = await validateStream(candidate, referer, undefined, extraHeadersByUrl?.[candidate]);
    if (!val.ok || !val.isVideo || val.isAudioOnly) continue;
    if (val.isShortClip || val.isLive || val.isVertical) continue;

    const totalScore = scoreVodCandidate(candidate, val);
    if (!best || totalScore > best.score) {
      best = { url: candidate, val, score: totalScore };
    }

    // Stop early only when a genuine Full HD (>=1080p) stream is verified
    if (val.maxHeight >= 1080 && (val.isMasterPlaylist || (val.bitrateKbps ?? 0) >= 1500 || /\.mp4/i.test(candidate))) {
      break;
    }
  }

  return best ? { url: best.url, val: best.val } : null;
}

/**
 * Uses Playwright headless Chromium to execute JS-based Turkish movie/series players
 * (HDFilmCehennemi SetPlay/FastPlay, DiziPal, DDizi embeds, Show TV/Kanal D)
 * and intercept the real Full HD master.txt / .m3u8 / .mp4 streams.
 */
export async function extractPlaywrightVodStreams(
  pageUrl: string,
  timeoutMs = 13000
): Promise<{ streams: string[]; pageTitle: string; posterUrl: string | null }> {
  return withPlaywrightSlot(
    async (exe) => {
      let browser: any = null;
      const captured = new Set<string>();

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
            "Mozilla/5.0 (Linux; Android 11; TV-Bro/1.0; Android TV) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36",
          viewport: { width: 1280, height: 720 },
          locale: "tr-TR",
          ignoreHTTPSErrors: true,
        });

        const vaultCookies = getPlaywrightCookiesForUrl(pageUrl);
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

        const pendingChecks: Promise<void>[] = [];

        const maybeRecord = (u: string, ct = "") => {
          if (!u || isNonPlayableWrapperUrl(u) || isAudioOnlyOrSubVariantUrl(u)) return;
          const lower = u.toLowerCase();
          if (
            lower.includes(".m3u8") ||
            lower.includes(".mp4") ||
            lower.includes(".mpd") ||
            /\/manifests\/[^?\s]+\/master\.txt(\?|$)/i.test(lower) ||
            /\/api\/stream\.php\?v=/i.test(lower) ||
            ct.includes("mpegurl") ||
            ct.includes("dash+xml") ||
            ct.includes("video/")
          ) {
            captured.add(u);
          }
        };

        // F12 Chrome DevTools Protocol (CDP) Network Interception
        const attachCdpNetworkMonitor = async (targetPage: any) => {
          try {
            const cdp = await ctx.newCDPSession(targetPage);
            await cdp.send("Network.enable");
            const metaMap = new Map<string, { url: string; ct: string }>();

            cdp.on("Network.responseReceived", (ev: any) => {
              const resUrl = ev?.response?.url || "";
              const status = Number(ev?.response?.status || 0);
              const headers = ev?.response?.headers || {};
              const ct = String(headers["content-type"] || headers["Content-Type"] || "").toLowerCase();
              if (!resUrl || status < 200 || status >= 400) return;
              maybeRecord(resUrl, ct);

              const mightContainStreamPayload =
                ct.includes("mpegurl") ||
                ct.includes("text/plain") ||
                (ct.includes("text/html") && /\/(?:list|m3u|hls|playlist|embed|player|video)\//i.test(resUrl)) ||
                /api\/stream\.php|assets\/js\/s\.php/i.test(resUrl) ||
                /admin-ajax\.php/i.test(resUrl) ||
                ct.includes("application/json");
              if (mightContainStreamPayload && !/\.(js|css|svg|png|jpe?g|webp|woff)/i.test(resUrl)) {
                metaMap.set(ev.requestId, { url: resUrl, ct });
              }
            });

            cdp.on("Network.loadingFinished", (ev: any) => {
              const meta = metaMap.get(ev.requestId);
              if (!meta) return;
              metaMap.delete(ev.requestId);
              const p = cdp
                .send("Network.getResponseBody", { requestId: ev.requestId })
                .then((bodyRes: any) => {
                  const bodyText = bodyRes?.base64Encoded
                    ? Buffer.from(bodyRes.body || "", "base64").toString("utf8")
                    : String(bodyRes?.body || "");
                  if (!bodyText) return;
                  if (bodyText.includes("#EXTM3U") && !isNonPlayableWrapperUrl(meta.url) && !isAudioOnlyOrSubVariantUrl(meta.url)) {
                    captured.add(meta.url);
                  } else if (
                    bodyText.includes(".m3u8") ||
                    bodyText.includes(".mp4") ||
                    bodyText.includes("/manifests/") ||
                    bodyText.includes("/api/stream.php")
                  ) {
                    const normalizedBody = bodyText.replace(/\\\//g, "/").replace(/\\u0026/gi, "&");
                    const matches =
                      normalizedBody.match(
                        /https?:\/\/[^\s"'<>\\]+?(?:\.(?:m3u8|mp4|mpd)(?:\?[^\s"'<>\\]*)?|\/api\/stream\.php\?[^\s"'<>\\]+)/gi
                      ) || [];
                    for (const m of matches) maybeRecord(m);
                  }
                })
                .catch(() => {});
              pendingChecks.push(p);
            });
          } catch {}
        };

        const attachNetworkListeners = (targetPage: any) => {
          targetPage.on("request", (req: any) => maybeRecord(req.url()));
          targetPage.on("response", (res: any) => {
            const resUrl = res.url();
            const ct = (res.headers()["content-type"] || "").toLowerCase();
            maybeRecord(resUrl, ct);
          });
        };

        await attachCdpNetworkMonitor(page);
        attachNetworkListeners(page);

        try {
          await page.goto(pageUrl, { waitUntil: "domcontentloaded", timeout: timeoutMs });
        } catch {}

        await page.evaluate(() => window.scrollBy(0, 320)).catch(() => {});
        await page.waitForTimeout(800);

        // Trigger hidden/visible WordPress AJAX source tabs (e.g., HDFilmCehennemi data-post-id / SetPlay)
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

        const clickSelectors = [
          "#fimcnt_pb",
          "#fimcnt",
          ".vjs-big-play-button",
          ".jw-icon-playback",
          ".plyr__control--overlaid",
          "button[aria-label*='Oynat']",
          "button[aria-label*='Play']",
          "a:has-text('Hemen İzle')",
          "button:has-text('Hemen İzle')",
          "button:has-text('İzle')",
          "button:has-text('1080')",
          "a:has-text('1080')",
        ];

        for (const sel of clickSelectors) {
          try {
            const loc = page.locator(sel).first();
            if (await loc.isVisible({ timeout: 250 })) {
              await loc.click({ timeout: 500 });
              await page.waitForTimeout(700);
            }
          } catch {}
        }

        // Trigger playback inside embedded player iframes
        for (const frame of page.frames()) {
          if (frame === page.mainFrame()) continue;
          for (const fSel of ["#fimcnt_pb", ".vjs-big-play-button", ".jw-icon-playback", ".plyr__control--overlaid", "button[aria-label*='Play']", "video"]) {
            try {
              const fl = frame.locator(fSel).first();
              if (await fl.isVisible({ timeout: 200 })) {
                await fl.click({ timeout: 400 });
                await page.waitForTimeout(600);
                break;
              }
            } catch {}
          }
        }

        await page.waitForTimeout(2600);
        await Promise.allSettled(pendingChecks.splice(0));

        if (captured.size === 0) {
          const embedUrls = await page
            .evaluate(() => {
              const out: string[] = [];
              document.querySelectorAll("iframe").forEach((f) => {
                const s = f.getAttribute("src") || f.getAttribute("data-src") || f.getAttribute("data-litespeed-src");
                if (s && s.startsWith("http")) out.push(s);
              });
              const rawMatches =
                document.body.innerHTML.match(
                  /https?:\/\/[^\s"'<>]+(?:hotstream\.club|vidmoly|setplay|fastplay|ok\.ru\/videoembed|sibnet\.ru\/shell)[^\s"'<>]*/gi
                ) || [];
              for (const u of rawMatches) out.push(u);
              return Array.from(new Set(out));
            })
            .catch(() => [] as string[]);

          for (const emb of embedUrls.filter((u: string) => !/youtube|twitter|facebook|doubleclick/i.test(u)).slice(0, 2)) {
            let ep: any = null;
            try {
              ep = await ctx.newPage();
              await attachCdpNetworkMonitor(ep);
              attachNetworkListeners(ep);
              await ep.setExtraHTTPHeaders({ Referer: pageUrl });
              await ep.goto(emb, { waitUntil: "domcontentloaded", timeout: 9000, referer: pageUrl }).catch(() => {});
              await ep.waitForTimeout(2200);
              await ep.locator(".jw-icon-playback, .vjs-big-play-button, .plyr__control--overlaid, video").first().click({ timeout: 600 }).catch(() => {});
              await ep.waitForTimeout(1500);
              await Promise.allSettled(pendingChecks.splice(0));
              await ep.close();
              if (captured.size > 0) break;
            } catch {
              if (ep) await ep.close().catch(() => {});
            }
          }
        }

    // Inspect child iframes & <video>/<source> elements
    for (const frame of [page.mainFrame(), ...page.frames()]) {
      try {
        const media = await frame.evaluate(() => {
          const found: string[] = [];
          document.querySelectorAll("video, video source, source").forEach((el: any) => {
            const s = el.currentSrc || el.src || el.getAttribute("src");
            if (s && !s.startsWith("blob:")) found.push(s);
          });
          return found;
        });
        for (const u of media) maybeRecord(u, "video/mp4");
      } catch {}
    }

        const pageTitle = (await page.title().catch(() => "")) || "";
        const posterUrl = await page
          .evaluate(() => {
            const og = document.querySelector('meta[property="og:image"]');
            return og ? og.getAttribute("content") : null;
          })
          .catch(() => null);

        return {
          streams: expandHigherQualitySiblings(Array.from(captured)),
          pageTitle,
          posterUrl,
        };
      } catch {
        return { streams: [], pageTitle: "", posterUrl: null };
      } finally {
        if (browser) {
          await browser.close().catch(() => {});
        }
      }
    },
    { streams: [], pageTitle: "", posterUrl: null }
  );
}

export interface VodUpgradeResult {
  audited: number;
  upgradedToFullHd: number;
  verifiedRealQuality: number;
  removedAudioOrDead: number;
  details: string[];
}

/**
 * Audits existing movie & series rows in data/streams.db, upgrades low-resolution
 * or wrapper URLs (Show TV 720p MP4 -> 1080p/m3u8, SetPlay HTML -> FastPlay master.txt,
 * Tabii media-1 -> master/media-4), and persists real variants/bitrate/resolution metadata.
 */
export async function upgradeLowResVodStreamsInDb(limit = 20): Promise<VodUpgradeResult> {
  const db = getRawDb();
  const details: string[] = [];
  let audited = 0;
  let upgradedToFullHd = 0;
  let verifiedRealQuality = 0;
  let removedAudioOrDead = 0;

  // 1. Quarantine audio-only tracks that were mistakenly captured as series/movies
  const nowAudioIso = new Date().toISOString();
  const audioCleanup = db
    .prepare(
      `UPDATE autonomous_streams
       SET status = 'quarantined',
           quality_tier = 'AUDIO',
           quarantine_reason = 'Ses parçası (görüntüsüz audio akışı) — VOD video akışı değil',
           is_active = 0,
           updated_at = ?
       WHERE type IN ('movie', 'series')
         AND status != 'quarantined'
         AND (
           lower(stream_url) LIKE '%/audio/%'
           OR lower(stream_url) LIKE '%/aud/%'
           OR lower(stream_url) LIKE '%/mp4a/%'
           OR lower(stream_url) LIKE '%~audio.txt%'
         )`
    )
    .run(nowAudioIso);
  removedAudioOrDead += Number(audioCleanup.changes || 0);
  if (audioCleanup.changes > 0) {
    details.push(`${audioCleanup.changes} adet ses-only alt parça kaydı karantinaya alındı.`);
  }

  // 2. Find VOD streams that need Full HD audit or upgrade
  const candidates = db
    .prepare(
      `SELECT id, title, type, stream_url, source_website, resolution, quality_tier, bitrate_kbps, variants
       FROM autonomous_streams
       WHERE type IN ('movie', 'series')
         AND status = 'active'
         AND source != 'iptv-org'
         AND lower(stream_url) NOT LIKE '%youtube.com/watch%'
         AND lower(stream_url) NOT LIKE '%youtu.be/%'
         AND (
           lower(stream_url) LIKE '%setplay.sbs%'
           OR lower(stream_url) LIKE '%_1280x720%'
           OR lower(stream_url) LIKE '%_640x360%'
           OR lower(stream_url) LIKE '%_854x480%'
           OR lower(stream_url) LIKE '%_426x240%'
           OR lower(stream_url) LIKE '%/media-1/%'
           OR lower(stream_url) LIKE '%/media-2/%'
           OR ((lower(stream_url) LIKE '%.m3u8%' OR lower(stream_url) LIKE '%/master.txt%') AND (bitrate_kbps IS NULL OR variants IS NULL OR variants = '[]'))
           OR COALESCE(quality_tier, 'unknown') NOT IN ('1080P', '4K')
         )
       ORDER BY
         CASE
           WHEN lower(stream_url) LIKE '%_1280x720%' OR lower(stream_url) LIKE '%/media-1/%' THEN 0
           WHEN lower(stream_url) LIKE '%setplay.sbs%' AND source_website LIKE '%hdfilmcehennemi%' THEN 1
           WHEN (lower(stream_url) LIKE '%.m3u8%' OR lower(stream_url) LIKE '%/master.txt%') AND bitrate_kbps IS NULL THEN 2
           ELSE 3
         END ASC,
         updated_at DESC
       LIMIT ?`
    )
    .all(limit) as Array<{
    id: string;
    title: string;
    type: string;
    stream_url: string;
    source_website: string | null;
    resolution: string | null;
    quality_tier: string | null;
    bitrate_kbps: number | null;
    variants: string | null;
  }>;

  let playwrightBudget = 5;

  for (const row of candidates) {
    audited++;
    const nowIso = new Date().toISOString();
    const isWrapper = isNonPlayableWrapperUrl(row.stream_url);
    const expanded = expandHigherQualitySiblings([row.stream_url]);

    let best = !isWrapper ? await selectBestFullHdStream(expanded, row.source_website || row.stream_url, row.title) : null;

    // Escalate to Playwright headless Chromium when source_website is a VOD watch page and we still don't have >= 1080p
    const needsPlaywright =
      playwrightBudget > 0 &&
      row.source_website &&
      /^https?:\/\//i.test(row.source_website) &&
      !row.source_website.includes("youtube.com") &&
      (isWrapper || !best || best.val.maxHeight < 1080) &&
      /hdfilmcehennemi|ddizi|dizipal|showtv|kanald|trt|trdiziizle|puhutv|tvplus|fullhdfilmizlesene|infilmizle|filmmakinesi/i.test(row.source_website);

    if (needsPlaywright && row.source_website) {
      playwrightBudget--;
      const pw = await extractPlaywrightVodStreams(row.source_website, 12000);
      if (pw.streams.length > 0) {
        const pwBest = await selectBestFullHdStream(pw.streams, row.source_website, row.title);
        if (pwBest && (!best || scoreVodCandidate(pwBest.url, pwBest.val) > scoreVodCandidate(best.url, best.val))) {
          best = pwBest;
        }
      }
    }

    if (!best) continue;

    const normalized = normalizeVodQualityFields(best.val);
    const urlChanged = best.url !== row.stream_url;

    // Never downgrade an already-known higher resolution (e.g., 1920x1080 MP4) to 'auto' when remote headers don't include dimensions
    const hasExistingKnown =
      Boolean(row.resolution && row.resolution !== "unknown" && row.resolution !== "auto") &&
      best.val.maxHeight === 0 &&
      !urlChanged;
    const finalResolution = hasExistingKnown ? (row.resolution as string) : normalized.resolution;
    const finalQualityTier =
      hasExistingKnown && row.quality_tier && row.quality_tier !== "unknown"
        ? row.quality_tier
        : normalized.qualityTier;

    const upgradedRes = best.val.maxHeight >= 1080 && (urlChanged || row.quality_tier !== "1080P" || !row.bitrate_kbps);

    // Avoid UNIQUE constraint collision on stream_url
    const duplicate = urlChanged
      ? (db.prepare("SELECT id FROM autonomous_streams WHERE stream_url = ? AND id != ?").get(best.url, row.id) as { id: string } | undefined)
      : undefined;

    if (duplicate) {
      db.prepare(
        `UPDATE autonomous_streams
         SET status = 'inactive',
             is_active = 0,
             quarantine_reason = 'Daha yüksek kaliteli kopyası bulundu [Nomos Kalkanı: Silinmeden pasife alındı]',
             updated_at = ?
         WHERE id = ?`
      ).run(new Date().toISOString(), row.id);
      removedAudioOrDead++;
      details.push(`Yinelenen düşük kalite pasife alındı (silinmedi): ${row.title}`);
      continue;
    }

    db.prepare(
      `UPDATE autonomous_streams
       SET stream_url = ?,
           resolution = ?,
           quality_tier = ?,
           quality_reason = ?,
           bitrate_kbps = COALESCE(?, bitrate_kbps),
           variants = ?,
           response_ms = ?,
           priority = MAX(priority, ?),
           last_checked_at = ?,
           updated_at = ?
       WHERE id = ?`
    ).run(
      best.url,
      finalResolution,
      finalQualityTier,
      normalized.qualityReason,
      best.val.bitrateKbps,
      JSON.stringify(best.val.variants || []),
      best.val.responseMs,
      normalized.priorityBoost,
      nowIso,
      nowIso,
      row.id
    );

    verifiedRealQuality++;
    if (upgradedRes) {
      upgradedToFullHd++;
      details.push(
        `Full HD Doğrulandı/Yükseltildi: "${row.title}" -> ${finalResolution}${best.val.bitrateKbps ? ` (${best.val.bitrateKbps} kbps)` : ""}`
      );
    }
  }

  db.prepare(
    `INSERT INTO scraper_logs (level, phase, message, created_at)
     VALUES ('ok', 'vod_hd_upgrade', ?, ?)`
  ).run(
    `Full HD Yükseltici: ${audited} VOD incelendi, ${upgradedToFullHd} içerik Full HD (1080p) kalitesine yükseltildi, ${removedAudioOrDead} geçersiz parça temizlendi.`,
    new Date().toISOString()
  );

  return {
    audited,
    upgradedToFullHd,
    verifiedRealQuality,
    removedAudioOrDead,
    details,
  };
}

export function stableVodId(url: string): string {
  return `vod_${crypto.createHash("sha256").update(url).digest("base64url").slice(0, 16)}`;
}
