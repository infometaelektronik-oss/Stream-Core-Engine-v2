/**
 * Autonomous IPTV Forum & Bot Link Crawler + AI Pre-Admit Validator
 * Scans active forum & bot_source entries in pool_sites (built-in pool + user-added URLs),
 * extracts M3U/M3U8/MP4/MPD/Xtream links from threads and playlists, validates playback
 * one-by-one via validateStream() + aiVerifyStreamPreAdmit("forum_validator"), and ONLY
 * admits verified working streams into autonomous_streams.
 */
import crypto from "node:crypto";
import {
  extractDomainHost,
  extractVodMetadata,
  getRawDb,
  isDomainCooledDown,
  listPoolSites,
  markPoolSiteCrawled,
  normalizeFailoverGroup,
  type PoolSiteRow,
} from "../db";
import { isBlockedMediaDomainOrUrl, isNonPlayableEmbedUrl } from "../url-blocklist";
import { aiVerifyStreamPreAdmit } from "./ai-router.server";
import { pooled, smartFetch } from "./fetch.server";
import { parseM3uExtended } from "./m3u-parser";
import { cleanTitle, deepExtract, isShortOrTrailer } from "./regex.server";
import { validateStream } from "./validate.server";
import { normKey } from "./epg.server";

export interface ForumCrawlSummary {
  sitesScanned: number;
  threadPagesScanned: number;
  playlistsParsed: number;
  linksExtracted: number;
  aiApproved: number;
  streamVerified: number;
  inserted: number;
  updated: number;
  rejected: number;
  usedModels: string[];
}

const STREAM_URL_PATTERNS = [
  /https?:\/\/[^\s"'<>\\()]+?\.(?:m3u8|m3u|mp4|mpd|mkv|ts)(?:\?[^\s"'<>\\()]*)?/gi,
  /https?:\/\/[^\s"'<>\\()]+?\/(?:get|player_api)\.php\?[^\s"'<>\\()]*username=[^\s"'<>\\()]+/gi,
  /https?:\/\/[^\s"'<>\\()]+?\/(?:live|movie|series)\/[^\s"'<>\\()]{8,}/gi,
];

const PASTE_URL_RE =
  /https?:\/\/(?:paste\.sh|pastebin\.com|justpaste\.it|controlc\.com|pastes\.dev|text\.is|rentry\.co)\/[A-Za-z0-9_/#+-]+/gi;

/**
 * Ported from VyseTV (pastesh_decryptor.dart):
 * Decrypts `paste.sh` `"Salted__" + salt + ct` payload using PBKDF2-HMAC-SHA512 (1 iter)
 * or OpenSSL EVP_BytesToKey MD5 fallback.
 */
export function decryptPasteSh(blobText: string, pasteId: string, serverKey: string, clientKey: string): string | null {
  if (!blobText || !pasteId || !clientKey) return null;
  try {
    const clean = blobText.replace(/\s+/g, "");
    const raw = Buffer.from(clean, "base64");
    if (raw.length <= 16 || raw.subarray(0, 8).toString("ascii") !== "Salted__") return null;
    const salt = raw.subarray(8, 16);
    const ct = raw.subarray(16);

    const passphrase = `${pasteId}${serverKey}${clientKey}https://paste.sh`;
    const derived = crypto.pbkdf2Sync(Buffer.from(passphrase, "utf8"), salt, 1, 48, "sha512");
    const tryDecrypt = (key: Buffer, iv: Buffer): string | null => {
      try {
        const dec = crypto.createDecipheriv("aes-256-cbc", key, iv);
        return Buffer.concat([dec.update(ct), dec.final()]).toString("utf8");
      } catch {
        return null;
      }
    };

    const p1 = tryDecrypt(derived.subarray(0, 32), derived.subarray(32, 48));
    if (p1 && (p1.includes("http") || p1.includes("#EXT"))) return p1;

    // OpenSSL EVP_BytesToKey MD5 fallback
    let d = Buffer.alloc(0);
    let prev = Buffer.alloc(0);
    const passBuf = Buffer.from(passphrase, "utf8");
    while (d.length < 48) {
      prev = crypto.createHash("md5").update(Buffer.concat([prev, passBuf, salt])).digest();
      d = Buffer.concat([d, prev]);
    }
    return tryDecrypt(d.subarray(0, 32), d.subarray(32, 48));
  } catch {
    return null;
  }
}

async function resolvePasteSiteContent(rawPasteUrl: string): Promise<string | null> {
  try {
    const u = new URL(rawPasteUrl);
    const host = u.hostname.toLowerCase();
    if (host.includes("paste.sh") && u.hash.length > 2) {
      const pasteId = u.pathname.replace(/^\/+|\/+$/g, "");
      const clientKey = u.hash.slice(1);
      if (!pasteId || !clientKey) return null;
      const res = await smartFetch(`https://paste.sh/${pasteId}.txt`, { timeoutMs: 7000, kind: "document", attempts: 1 });
      if (!res.text) return null;
      const lines = res.text.trim().split(/\r?\n/);
      const serverKey = lines[0]?.length <= 64 ? lines[0].trim() : "";
      const b64Body = serverKey ? lines.slice(1).join("") : res.text.trim();
      return decryptPasteSh(b64Body, pasteId, serverKey, clientKey) || res.text;
    }
    if (host === "pastebin.com" && !u.pathname.startsWith("/raw/")) {
      const rawUrl = `https://pastebin.com/raw${u.pathname}`;
      const r = await smartFetch(rawUrl, { timeoutMs: 7000, kind: "document", attempts: 1 });
      return r.text;
    }
    if (host === "rentry.co" && !u.pathname.endsWith("/raw")) {
      const rawUrl = `${u.origin}${u.pathname.replace(/\/+$/, "")}/raw`;
      const r = await smartFetch(rawUrl, { timeoutMs: 7000, kind: "document", attempts: 1 });
      return r.text;
    }
    const res = await smartFetch(rawPasteUrl, { timeoutMs: 7000, kind: "document", attempts: 1 });
    return res.text;
  } catch {
    return null;
  }
}

/**
 * Ported from VyseTV (iptv_network.dart):
 * Validates an Xtream Codes portal credential and extracts active Live & Movie (VOD) streams.
 */
async function harvestXtreamPortal(
  rawUrl: string,
  maxItems = 12
): Promise<Array<{ url: string; title: string; category: string }>> {
  const out: Array<{ url: string; title: string; category: string }> = [];
  try {
    const u = new URL(rawUrl);
    const username = u.searchParams.get("username");
    const password = u.searchParams.get("password");
    if (!username || !password) return out;

    const apiBase = `${u.origin}/player_api.php?username=${encodeURIComponent(username)}&password=${encodeURIComponent(password)}`;
    const authRes = await smartFetch(apiBase, { timeoutMs: 6500, kind: "api", attempts: 1 });
    if (!authRes.text || !authRes.text.trim().startsWith("{")) return out;
    const authJson = JSON.parse(authRes.text) as { user_info?: any };
    const ui = authJson?.user_info;
    if (!ui || Number(ui.auth) !== 1 || (ui.status && String(ui.status).toLowerCase() !== "active")) {
      return out;
    }
    const maxConn = parseInt(String(ui.max_connections || "1"), 10) || 1;
    const actConn = parseInt(String(ui.active_cons || "0"), 10) || 0;
    if (actConn >= maxConn && maxConn > 0) return out;

    // Fetch Live Streams + VOD Movies
    const [liveRes, vodRes] = await Promise.all([
      smartFetch(`${apiBase}&action=get_live_streams`, { timeoutMs: 6500, kind: "api", attempts: 1 }),
      smartFetch(`${apiBase}&action=get_vod_streams`, { timeoutMs: 6500, kind: "api", attempts: 1 }),
    ]);

    if (liveRes.text?.trim().startsWith("[")) {
      const liveArr = JSON.parse(liveRes.text) as Array<any>;
      for (const s of liveArr.slice(0, Math.ceil(maxItems / 2))) {
        if (!s?.stream_id) continue;
        out.push({
          url: `${u.origin}/live/${encodeURIComponent(username)}/${encodeURIComponent(password)}/${s.stream_id}.m3u8`,
          title: cleanTitle(String(s.name || `Kanal ${s.stream_id}`)),
          category: "Ulusal",
        });
      }
    }
    if (vodRes.text?.trim().startsWith("[")) {
      const vodArr = JSON.parse(vodRes.text) as Array<any>;
      for (const v of vodArr.slice(0, Math.floor(maxItems / 2))) {
        if (!v?.stream_id) continue;
        const ext = String(v.container_extension || "mp4").replace(/[^a-z0-9]/gi, "") || "mp4";
        out.push({
          url: `${u.origin}/movie/${encodeURIComponent(username)}/${encodeURIComponent(password)}/${v.stream_id}.${ext}`,
          title: cleanTitle(String(v.name || `Film ${v.stream_id}`)),
          category: "Sinema",
        });
      }
    }
  } catch {}
  return out;
}

function extractCandidateUrlsFromForumText(htmlOrText: string, baseUrl: string): {
  streamCandidates: Array<{ url: string; titleHint?: string }>;
  playlistUrls: string[];
  topicUrls: string[];
} {
  const streamCandidates = new Map<string, { url: string; titleHint?: string }>();
  const playlistUrls = new Set<string>();
  const topicUrls = new Set<string>();

  const normalizedText = htmlOrText
    .replace(/&amp;/g, "&")
    .replace(/\\\//g, "/");

  // 1. Direct media / M3U / Xtream patterns in text/code blocks
  for (const re of STREAM_URL_PATTERNS) {
    const rx = new RegExp(re.source, re.flags);
    let m: RegExpExecArray | null;
    while ((m = rx.exec(normalizedText))) {
      const rawUrl = m[0].replace(/[),.;'"]+$/g, "").trim();
      if (!/^https?:\/\//i.test(rawUrl)) continue;
      if (isBlockedMediaDomainOrUrl(rawUrl) || isNonPlayableEmbedUrl(rawUrl)) continue;

      if (/\.m3u(\?|$)/i.test(rawUrl) || /\/get\.php\?[^#]*type=m3u/i.test(rawUrl)) {
        playlistUrls.add(rawUrl);
      } else {
        streamCandidates.set(rawUrl, { url: rawUrl });
      }
    }
  }

  // 2. Deep extract hidden HLS/MP4 URLs from inline scripts or players
  for (const u of deepExtract(normalizedText, baseUrl)) {
    if (isBlockedMediaDomainOrUrl(u) || isNonPlayableEmbedUrl(u)) continue;
    if (/\.m3u(\?|$)/i.test(u)) {
      playlistUrls.add(u);
    } else if (!streamCandidates.has(u)) {
      streamCandidates.set(u, { url: u });
    }
  }

  // 3. Extract encoded Base64 aHR0c... URLs embedded in forum posts (VyseTV pattern)
  const b64Tokens = normalizedText.match(/aHR0c[A-Za-z0-9+/=_-]{14,}/g) || [];
  for (const tok of b64Tokens.slice(0, 15)) {
    try {
      const dec = Buffer.from(tok.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8").trim();
      if (/^https?:\/\//i.test(dec) && !isBlockedMediaDomainOrUrl(dec)) {
        if (/\.m3u(\?|$)|\/get\.php\?/i.test(dec)) playlistUrls.add(dec);
        else if (/\.(m3u8|mp4|mpd|ts)/i.test(dec)) streamCandidates.set(dec, { url: dec });
      }
    } catch {}
  }

  // 4. Extract same-host forum thread / M3U share topic links + paste links (depth 1)
  let baseHost = "";
  try {
    baseHost = new URL(baseUrl).hostname.replace(/^www\./, "").toLowerCase();
  } catch {}

  const pasteMatches = normalizedText.match(PASTE_URL_RE) || [];
  for (const pu of pasteMatches.slice(0, 4)) {
    if (!isBlockedMediaDomainOrUrl(pu)) topicUrls.add(pu);
  }

  const anchorRe = /<a[^>]+href=["']([^"'#]+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let am: RegExpExecArray | null;
  while ((am = anchorRe.exec(normalizedText)) && topicUrls.size < 20) {
    const href = am[1].trim();
    const anchorText = cleanTitle(am[2].replace(/<[^>]+>/g, " "));
    try {
      const abs = new URL(href, baseUrl).toString();
      if (isBlockedMediaDomainOrUrl(abs) || isNonPlayableEmbedUrl(abs)) continue;
      if (/\.m3u(\?|$)/i.test(abs) || /download=.*m3u/i.test(abs)) {
        playlistUrls.add(abs);
        continue;
      }
      if (/\.(m3u8|mp4|mpd)(\?|$)/i.test(abs)) {
        streamCandidates.set(abs, { url: abs, titleHint: anchorText || undefined });
        continue;
      }
      const absHost = new URL(abs).hostname.replace(/^www\./, "").toLowerCase();
      if (
        absHost === baseHost &&
        abs !== baseUrl &&
        /(iptv|m3u|turk|turkey|yerli|film|dizi|playlist|xtream|bot|liste|kanal|mac|stalker)/i.test(`${abs} ${anchorText}`) &&
        !/\/(login|register|signup|wp-login|tag\/|author\/|feed)/i.test(abs)
      ) {
        topicUrls.add(abs);
      }
    } catch {
      /* ignore malformed URLs */
    }
  }

  return {
    streamCandidates: Array.from(streamCandidates.values()),
    playlistUrls: Array.from(playlistUrls),
    topicUrls: Array.from(topicUrls),
  };
}

export async function runForumCrawler(opts: {
  siteId?: string;
  maxSites?: number;
  maxCandidatesPerRun?: number;
} = {}): Promise<ForumCrawlSummary> {
  const summary: ForumCrawlSummary = {
    sitesScanned: 0,
    threadPagesScanned: 0,
    playlistsParsed: 0,
    linksExtracted: 0,
    aiApproved: 0,
    streamVerified: 0,
    inserted: 0,
    updated: 0,
    rejected: 0,
    usedModels: [],
  };

  const allForumSites = listPoolSites({ activeOnly: !opts.siteId, kinds: ["forum", "bot_source"] });
  const targets: PoolSiteRow[] = opts.siteId
    ? allForumSites.filter((s) => s.id === opts.siteId)
    : allForumSites
        .filter((s) => !isBlockedMediaDomainOrUrl(s.url) && !isDomainCooledDown(s.url).cooledDown)
        .slice(0, opts.maxSites ?? 4);

  if (targets.length === 0) {
    return summary;
  }

  const maxCandidates = Math.max(8, Math.min(opts.maxCandidatesPerRun ?? 35, 80));
  const candidateQueue: Array<{
    url: string;
    title?: string;
    category?: string;
    referer: string;
    sourceLabel: string;
    headers?: Record<string, string>;
  }> = [];
  const seenUrls = new Set<string>();
  const usedModelSet = new Set<string>();

  for (const site of targets) {
    if (candidateQueue.length >= maxCandidates) break;
    if (isBlockedMediaDomainOrUrl(site.url)) continue;
    const cd = isDomainCooledDown(site.url);
    if (cd.cooledDown) continue;

    summary.sitesScanned++;
    markPoolSiteCrawled(site.id);

    const pageRes = await smartFetch(site.url, { timeoutMs: 10000, kind: "document", country: "TR", attempts: 2 });
    if (!pageRes.text || pageRes.status >= 400) continue;

    const firstPass = extractCandidateUrlsFromForumText(pageRes.text, site.url);

    // Check if the pool_site URL itself IS a raw M3U playlist
    if (/#EXTM3U/i.test(pageRes.text) && /#EXTINF/i.test(pageRes.text)) {
      summary.playlistsParsed++;
      const parsed = parseM3uExtended(pageRes.text, site.url);
      for (const item of parsed.items.slice(0, 25)) {
        if (seenUrls.has(item.streamUrl) || candidateQueue.length >= maxCandidates) continue;
        seenUrls.add(item.streamUrl);
        candidateQueue.push({
          url: item.streamUrl,
          title: item.title,
          category: item.category,
          referer: site.url,
          sourceLabel: `Forum & Bot Kaynağı (${site.label})`,
          headers: item.customHeaders,
        });
      }
    }

    for (const c of firstPass.streamCandidates) {
      if (seenUrls.has(c.url) || candidateQueue.length >= maxCandidates) continue;
      seenUrls.add(c.url);
      candidateQueue.push({
        url: c.url,
        title: c.titleHint,
        referer: site.url,
        sourceLabel: `Forum & Bot Kaynağı (${site.label})`,
      });
    }

    // Crawl up to 5 promising thread/topic/paste subpages per forum
    for (const topicUrl of firstPass.topicUrls.slice(0, 5)) {
      if (candidateQueue.length >= maxCandidates) break;
      const isPaste = PASTE_URL_RE.test(topicUrl);
      PASTE_URL_RE.lastIndex = 0;
      const subText = isPaste
        ? await resolvePasteSiteContent(topicUrl)
        : (await smartFetch(topicUrl, { timeoutMs: 8500, referer: site.url, kind: "document", attempts: 1 })).text;
      if (!subText) continue;
      summary.threadPagesScanned++;
      const subPass = extractCandidateUrlsFromForumText(subText, topicUrl);
      for (const c of subPass.streamCandidates) {
        if (seenUrls.has(c.url) || candidateQueue.length >= maxCandidates) continue;
        seenUrls.add(c.url);
        candidateQueue.push({
          url: c.url,
          title: c.titleHint,
          referer: topicUrl,
          sourceLabel: `Forum & Bot Kaynağı (${site.label})`,
        });
      }
      for (const pl of subPass.playlistUrls) {
        firstPass.playlistUrls.push(pl);
      }
    }

    // Download & unpack up to 4 M3U playlists or Xtream Codes portals extracted from forum posts
    const uniquePlaylists = Array.from(new Set(firstPass.playlistUrls)).slice(0, 4);
    for (const plUrl of uniquePlaylists) {
      if (candidateQueue.length >= maxCandidates) break;
      if (/\/(?:get|player_api)\.php\?.*username=/i.test(plUrl)) {
        const xtreamItems = await harvestXtreamPortal(plUrl, 10);
        if (xtreamItems.length > 0) summary.playlistsParsed++;
        for (const x of xtreamItems) {
          if (seenUrls.has(x.url) || candidateQueue.length >= maxCandidates) continue;
          seenUrls.add(x.url);
          candidateQueue.push({
            url: x.url,
            title: x.title,
            category: x.category,
            referer: plUrl,
            sourceLabel: `Xtream Portal (${site.label})`,
          });
        }
        continue;
      }
      const plRes = await smartFetch(plUrl, { timeoutMs: 9000, referer: site.url, kind: "document", attempts: 1 });
      if (!plRes.text || !/#EXTM3U/i.test(plRes.text)) continue;
      summary.playlistsParsed++;
      const parsed = parseM3uExtended(plRes.text, plUrl);
      for (const item of parsed.items.slice(0, 15)) {
        if (seenUrls.has(item.streamUrl) || candidateQueue.length >= maxCandidates) continue;
        seenUrls.add(item.streamUrl);
        candidateQueue.push({
          url: item.streamUrl,
          title: item.title,
          category: item.category,
          referer: plUrl,
          sourceLabel: `Forum & Bot Kaynağı (${site.label})`,
          headers: item.customHeaders,
        });
      }
    }
  }

  summary.linksExtracted = candidateQueue.length;
  const db = getRawDb();

  // Strict Pre-Admit Gate: Validate playback + AI check one-by-one BEFORE admitting to DB
  await pooled(candidateQueue, 4, async (cand) => {
    try {
      if (isBlockedMediaDomainOrUrl(cand.url) || isNonPlayableEmbedUrl(cand.url)) {
        summary.rejected++;
        return;
      }

      const v = await validateStream(cand.url, cand.referer, "TR");
      if (!v.ok || (!v.isVideo && v.qualityTier !== "AUDIO") || v.isShortClip) {
        summary.rejected++;
        return;
      }
      summary.streamVerified++;

      const verdict = await aiVerifyStreamPreAdmit("forum_validator", {
        url: cand.url,
        title: cand.title,
        category: cand.category,
        source: cand.sourceLabel,
        referer: cand.referer,
        bitrateKbps: v.bitrateKbps,
        resolution: v.resolution,
      });
      usedModelSet.add(`${verdict.usedProvider}:${verdict.usedModel}`);

      if (!verdict.approved || isShortOrTrailer(verdict.title, cand.url)) {
        summary.rejected++;
        return;
      }
      summary.aiApproved++;

      const nowIso = new Date().toISOString();
      const host = extractDomainHost(cand.referer);
      const qTier = v.qualityTier !== "unknown" ? v.qualityTier : verdict.quality || "720P";
      const resolution = v.resolution !== "unknown" && v.resolution !== "auto" ? v.resolution : "1280x720";
      const failoverGroup = normalizeFailoverGroup(verdict.title, verdict.type);
      const vodMeta =
        verdict.type === "movie" || verdict.type === "series"
          ? extractVodMetadata(verdict.title, cand.url, verdict.category, cand.sourceLabel, cand.referer)
          : { releaseYear: null, broadcaster: null, seasonNumber: null, episodeNumber: null };

      const mergedHeaders = JSON.stringify({ ...v.customHeaders, ...(cand.headers || {}) });

      const existing = db
        .prepare(`SELECT id FROM autonomous_streams WHERE stream_url = ? LIMIT 1`)
        .get(cand.url) as { id: string } | undefined;

      if (existing) {
        db.prepare(
          `UPDATE autonomous_streams
           SET title = ?,
               normalized_title = ?,
               type = ?,
               category = ?,
               status = 'active',
               is_active = 1,
               failure_count = 0,
               quarantine_reason = NULL,
               quality_tier = ?,
               resolution = ?,
               bitrate_kbps = COALESCE(?, bitrate_kbps),
               response_ms = ?,
               custom_headers = ?,
               source = ?,
               source_website = ?,
               last_checked_at = ?,
               updated_at = ?
           WHERE id = ?`
        ).run(
          verdict.title,
          normKey(verdict.title),
          verdict.type,
          verdict.category,
          qTier,
          resolution,
          v.bitrateKbps ?? null,
          v.responseMs,
          mergedHeaders,
          cand.sourceLabel,
          cand.referer,
          nowIso,
          nowIso,
          existing.id
        );
        summary.updated++;
      } else {
        const newId = `forum_${crypto.randomBytes(6).toString("hex")}`;
        db.prepare(
          `INSERT INTO autonomous_streams (
             id, title, normalized_title, type, category, stream_url, resolution,
             source, source_website, custom_headers, failover_group, status, failure_count,
             last_checked_at, is_active, bitrate_kbps, quality_tier, variants, response_ms,
             priority, geo_country, release_year, broadcaster, season_number, episode_number,
             created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', 0, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          newId,
          verdict.title,
          normKey(verdict.title),
          verdict.type,
          verdict.category,
          cand.url,
          resolution,
          cand.sourceLabel,
          cand.referer,
          mergedHeaders,
          failoverGroup,
          nowIso,
          v.bitrateKbps ?? null,
          qTier,
          JSON.stringify(v.variants || []),
          v.responseMs,
          verdict.country === "TR" ? 90 : 40,
          verdict.country || "TR",
          vodMeta.releaseYear,
          vodMeta.broadcaster,
          vodMeta.seasonNumber,
          vodMeta.episodeNumber,
          nowIso,
          nowIso
        );
        summary.inserted++;
      }
    } catch {
      summary.rejected++;
    }
  });

  summary.usedModels = Array.from(usedModelSet);

  try {
    db.prepare(
      `INSERT INTO scraper_logs (level, phase, message, meta, created_at)
       VALUES (?, 'forum_crawler', ?, ?, ?)`
    ).run(
      summary.inserted > 0 ? "ok" : "info",
      `IPTV Forum & Bot Tarayıcısı: ${summary.sitesScanned} forum + ${summary.threadPagesScanned} konu tarandı, ${summary.linksExtracted} aday çıkarıldı → ${summary.streamVerified} çalışan akış, ${summary.inserted} yeni eklendi (${summary.rejected} elendi).`,
      JSON.stringify(summary),
      new Date().toISOString()
    );
  } catch {}

  return summary;
}
