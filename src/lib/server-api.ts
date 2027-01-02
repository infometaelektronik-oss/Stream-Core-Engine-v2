import type { Request, Response, NextFunction } from "express";
import { Readable } from "node:stream";
import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import {
  getOverviewData,
  listStreamsFiltered,
  updateStreamItem,
  quarantineStream,
  quarantineFailoverGroup,
  restoreQuarantineStream,
  deleteStream,
  getResourcesData,
  getRawDb,
  dbAdmin as supabaseAdmin,
  seedTurkishChannels,
  withTransaction,
  getJournalMode,
  listDatabaseBackups,
  computeDynamicBatchSize,
  extractDomainHost,
  getDomainScore,
  enqueueCrawlJobs,
  listPoolSites,
  addPoolSite,
  togglePoolSite,
  deletePoolSite,
} from "./db";
import { isSelfReferencingProxy, invalidateProxyCache } from "./scraper/proxy.server";
import { TURKISH_CHANNELS } from "./turkish-channels";
import { authenticateRequest, errorResponse, generateApiKey, sha256 } from "./api/auth.server";
import { verifyCron, loggedRun } from "./api/cron.server";
import { normKey, syncEpg } from "./scraper/epg.server";
import { runDiscovery, runWorker, runHealthCheck, runPendingVerification } from "./scraper/orchestrator.server";
import { notify, isSafeOutboundWebhookUrl } from "./scraper/webhooks.server";
import {
  importCookiesToVault,
  getCookieVaultSummary,
  deleteCookiesForDomain,
  getCookieHeaderForUrl,
} from "./scraper/cookie-vault.server";
import { smartFetch, fetchViaDoH } from "./scraper/fetch.server";
import {
  resolveStreamWithGemini,
  batchResolveStreamsWithGemini,
  getAiEngineStatus,
  generateAutonomousDiscoveryQueries,
} from "./scraper/nlp.server";
import { runNvidiaNimSmokeCheck } from "./scraper/nvidia-nim.server";
import { getSmartStreamHeaders } from "./scraper/smart-referrer";
import { computeSpgXSpHeader, isShortOrClipStream } from "./scraper/regex.server";
import {
  runTurkishMediaCrawler,
  runVodWorker,
  runNewsBotCrawler,
  getVodOverviewData,
  purgeShortsAndTrailersFromDb,
  extractStaticPlayerStreams,
} from "./scraper/turkish-media-crawler.server";
import { upgradeLowResVodStreamsInDb, selectBestFullHdStream } from "./scraper/vod-quality.server";
import { resolveUnknownChannelsInDb } from "./scraper/channel-resolver";
import {
  runTriAgentConsortium,
  batchTriAgentConsortium,
  runFullSystemConsortiumAudit,
} from "./scraper/tri-ai-consortium.server";
import {
  COMEDY_TV_PROGRAM_SQL_CONDITION,
  FOREIGN_PLATFORM_SQL_CONDITION,
  FOREIGN_SERIES_SQL_CONDITION,
  PURE_NEWS_SQL_CONDITION,
  PURE_TV_PROGRAMS_SQL_CONDITION,
  PURE_VOD_SQL_CONDITION,
  TURKISH_PLATFORM_SQL_CONDITION,
  YESILCAM_SQL_CONDITION,
  TURK_SINEMA_SQL_CONDITION,
} from "./turkish-cinema-classifier";
import { backfillMissingVodPosters, resolveAllMissingVodPosters } from "./scraper/poster-resolver.server";
import { classifyMovieGenres, getMovieGenreCounts } from "./scraper/movie-genre-classifier.server";
import { groupLiveChannelBackups } from "./live-channel-grouping";
import {
  FOREIGN_LIVE_SQL_CONDITION,
  getCountryMeta,
  normalizeGeoCountryCode,
  normalizeForeignGenre,
} from "./foreign-channels";
import { discoverFromPortal } from "./scraper/discovery.server";
import {
  getActiveSchedulerStatus,
  updateAutonomousVodConfig,
  runFullAutonomousVodCycle,
} from "./scraper/scheduler.server";
import { getMultiAiRoleDashboardState, saveAiRoleConfig } from "./scraper/ai-router.server";
import { runForumCrawler } from "./scraper/forum-crawler.server";
import { runAutonomousTvBroAgent, getTvBroEngineStatus } from "./scraper/tvbro-agent.server";
import {
  getJustWatchCatalogSummary,
  listJustWatchCatalog,
  syncJustWatchTrCatalog,
  type JustWatchMediaType,
} from "./scraper/justwatch.server";
import {
  getCinemetaCatalogSummary,
  listCinemetaCatalog,
  syncCinemetaTopCatalog,
  type CinemetaMediaType,
} from "./scraper/cinemeta.server";
import {
  getAutonomousEngineStatus,
  listAutonomousEngineSources,
  runAutonomousEngineCycle,
  validateAutonomousSource,
} from "./scraper/autonomous-engine.server";
import type { MediaCategory, SourceProtocol, SourceStatus } from "../../CORE_STREAM_AUTONOMOUS_ENGINE";
import {
  analyzeManifestDrm,
  getMasterEngineStatus,
  listMasterEngineSources,
  runMasterEngineCycle,
  runMasterMonitorCycle,
} from "./scraper/master-engine.server";
import type {
  AccessTier,
  DRMSystem,
  SourceStatus as MasterSourceStatus,
  StreamProtocol as MasterStreamProtocol,
} from "../../CORE_STREAM_AUTONOMOUS_MASTER";

const execFileAsync = promisify(execFile);

const apiReadCache = new Map<string, { atMs: number; payload: unknown }>();
const posterProxyCache = new Map<string, { ct: string; buf: Buffer; atMs: number }>();

export function invalidateApiReadCache(): void {
  apiReadCache.clear();
}

function getCachedJson<T>(key: string, ttlMs = 10_000, forceRefresh = false): T | null {
  if (forceRefresh) return null;
  const hit = apiReadCache.get(key);
  if (!hit) return null;
  if (Date.now() - hit.atMs > ttlMs) {
    apiReadCache.delete(key);
    return null;
  }
  return hit.payload as T;
}

function setCachedJson(key: string, payload: unknown): void {
  if (apiReadCache.size > 200) {
    const oldestKey = apiReadCache.keys().next().value;
    if (oldestKey) apiReadCache.delete(oldestKey);
  }
  apiReadCache.set(key, { atMs: Date.now(), payload });
}

export function handleCors(req: Request, res: Response, next: NextFunction) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS, HEAD");
  res.setHeader(
    "Access-Control-Allow-Headers",
    "Content-Type, Authorization, x-api-key, x-cron-token, Range, If-Modified-Since, Cache-Control, X-Requested-With, Origin, Accept"
  );
  res.setHeader(
    "Access-Control-Expose-Headers",
    "Content-Length, Content-Range, Content-Type, Accept-Ranges, ETag, Date"
  );
  res.setHeader("Access-Control-Max-Age", "86400");
  if (req.method === "OPTIONS") {
    res.status(204).end();
    return;
  }
  next();
}

// ----------------------------------------------------
// Public IPTV Endpoints
// ----------------------------------------------------

export function isApiKeyRequired(): boolean {
  return process.env.REQUIRE_API_KEY === "true";
}

function matchesEnvApiKey(providedKey: string): boolean {
  const configured = (process.env.CORE_ENGINE_API_KEY || "").trim();
  const provided = (providedKey || "").trim();
  if (!configured || !provided) return false;
  const a = Buffer.from(configured, "utf8");
  const b = Buffer.from(provided, "utf8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function extractRequestApiKey(req: Request): string {
  const headerKey = (req.headers?.["x-api-key"] as string) || "";
  if (headerKey.trim()) return headerKey.trim();
  const authHeader = (req.headers?.["authorization"] as string) || "";
  if (/^Bearer\s+/i.test(authHeader)) return authHeader.replace(/^Bearer\s+/i, "").trim();
  const queryKey = typeof req.query?.key === "string" ? req.query.key : "";
  return queryKey.trim();
}

function pipeWebStreamSafely(body: ReadableStream<Uint8Array>, req: Request, res: Response) {
  const nodeStream = Readable.fromWeb(body as any);
  const cleanup = () => {
    try {
      nodeStream.destroy();
    } catch {}
  };
  req.once("close", cleanup);
  nodeStream.on("error", () => {
    cleanup();
    if (!res.headersSent) {
      res.status(502).end();
    } else if (!res.writableEnded) {
      res.end();
    }
  });
  nodeStream.pipe(res);
}

export async function requireApiAccess(req: Request): Promise<{ allowed: boolean; ok: boolean; status: number; message: string; client?: any }> {
  const providedKey = extractRequestApiKey(req);
  if (providedKey && matchesEnvApiKey(providedKey)) {
    return {
      allowed: true,
      ok: true,
      status: 200,
      message: "OK",
      client: { id: "env_core_engine_key", name: "CORE_ENGINE_API_KEY (Env)", rate_limit_per_min: 999999 },
    };
  }
  const host = (req.headers?.host as string) || "127.0.0.1:3000";
  const urlPath = req.originalUrl || req.url || "/";
  const fakeReq = new Request(`http://${host}${urlPath}`, {
    headers: new Headers((req.headers || {}) as any),
  });
  const auth = await authenticateRequest(fakeReq);
  if (!isApiKeyRequired()) {
    return { allowed: true, ok: auth.ok, status: 200, message: "OK", client: auth.ok ? (auth as any).client : undefined };
  }
  if (!auth.ok) {
    return { allowed: false, ok: false, status: auth.status, message: auth.message };
  }
  return { allowed: true, ok: true, status: 200, message: "OK", client: (auth as any).client };
}

export async function handlePlaylistM3u(req: Request, res: Response) {
  try {
    const auth = await requireApiAccess(req);
    if (!auth.allowed) {
      res.status(auth.status).json({ error: auth.message });
      return;
    }

    const filter = ((req.query.filter as string) || "").toLowerCase();
    const type = req.query.type as string | undefined;
    const category = req.query.category as string | undefined;
    const country = req.query.country as string | undefined;
    const quality = req.query.quality as string | undefined;
    const proxied = req.query.proxied === "1" || req.query.proxied === "true";
    const apiKey = (req.headers["x-api-key"] as string) || (req.query.key as string) || "";
    const isDownload = req.query.download === "1" || req.query.download === "true";
    const isUnlimited =
      req.query.unlimited === "true" ||
      req.query.unlimited === "1" ||
      req.query.limit === "all" ||
      req.query.limit === "0" ||
      (auth.ok && Boolean((auth as any).client && (auth as any).client.rate_limit_per_min >= 99999));

    const originScopeParam = ((req.query.originScope as string) || "").toLowerCase();

    const db = getRawDb();
    let sql = `SELECT id, title, type, category, geo_country, stream_url, poster_image_url, quality_tier, custom_headers, origin_scope, media_kind, iptv_group, platform_brand, audio_lang, season_number, episode_number FROM autonomous_streams WHERE status = 'active'`;
    const params: any[] = [];

    // Strict separation between Live, News, TV Programs, and VOD
    if (filter === "programs" || type === "program") {
      sql += ` AND (${PURE_TV_PROGRAMS_SQL_CONDITION})`;
    } else if (filter === "news" || type === "news") {
      sql += ` AND (${PURE_NEWS_SQL_CONDITION})`;
    } else if (filter === "vod" || type === "vod" || type === "movie" || type === "series") {
      sql += ` AND (${PURE_VOD_SQL_CONDITION})`;
      if (type && type !== "vod" && type !== "all") {
        sql += ` AND type = ?`;
        params.push(type);
      }
    } else if (filter === "live" || type === "live" || type === "live_tv") {
      sql += ` AND type IN ('live', 'live_tv') AND type NOT IN ('movie', 'series', 'program')`;
    } else if (type && type !== "all") {
      sql += ` AND type = ?`;
      params.push(type);
    }

    if (originScopeParam === "yerli" || originScopeParam === "yabanci") {
      sql += ` AND lower(coalesce(origin_scope, '')) = ?`;
      params.push(originScopeParam);
    }

    if (category && category !== "all") {
      sql += ` AND category = ?`;
      params.push(category);
    }
    if (country && country !== "all") {
      sql += ` AND geo_country = ?`;
      params.push(country.toUpperCase());
    }
    if (quality && quality !== "all") {
      sql += ` AND quality_tier = ?`;
      params.push(quality.toUpperCase());
    }

    // Strictly filter out short videos, vertical/social clips, trailers, recaps, and teasers
    sql += ` AND NOT (
      lower(title) LIKE '%fragman%' OR lower(title) LIKE '%özet%' OR lower(title) LIKE '%ozet%'
      OR lower(title) LIKE '%kısa%' OR lower(title) LIKE '%kisa%' OR lower(title) LIKE '%kesit%'
      OR lower(title) LIKE '%tanıtım%' OR lower(title) LIKE '%tanitim%' OR lower(title) LIKE '%teaser%'
      OR lower(title) LIKE '%trailer%' OR lower(title) LIKE '%short%' OR lower(title) LIKE '%klip%'
      OR lower(title) LIKE '%önizleme%' OR lower(title) LIKE '%promo%' OR lower(title) LIKE '%sahne%'
      OR lower(title) LIKE '%dikey%' OR lower(title) LIKE '%vertical%' OR lower(title) LIKE '%#reels%'
      OR lower(stream_url) LIKE '%fragman%' OR lower(stream_url) LIKE '%short%' OR lower(stream_url) LIKE '%kisa%'
      OR lower(stream_url) LIKE '%preview%' OR lower(stream_url) LIKE '%trailer%' OR lower(stream_url) LIKE '%teaser%'
      OR lower(stream_url) LIKE '%ozet%' OR lower(stream_url) LIKE '%promo%' OR lower(stream_url) LIKE '%tntkisa%'
      OR lower(stream_url) LIKE '%tiktok%' OR lower(stream_url) LIKE '%/reel%' OR lower(stream_url) LIKE '%fts_clip%'
      OR lower(stream_url) LIKE '%static-clips.fox.com%' OR lower(stream_url) LIKE '%amplify_video%'
      OR lower(stream_url) LIKE '%vertical%' OR lower(stream_url) LIKE '%portrait%'
      OR lower(stream_url) LIKE '%720x1280%' OR lower(stream_url) LIKE '%608x1080%' OR lower(stream_url) LIKE '%1080x1920%'
    )`;

    const maxLimit = isUnlimited ? 50000 : 5000;
    sql += ` ORDER BY priority DESC, CASE WHEN geo_country = 'TR' THEN 0 ELSE 1 END, updated_at DESC LIMIT ?`;
    params.push(maxLimit);

    const data = db.prepare(sql).all(...params) as any[];

    const protocol = req.headers["x-forwarded-proto"] ? (req.headers["x-forwarded-proto"] as string).split(",")[0].trim() : (req.protocol || "http");
    const host = req.get("x-forwarded-host") || req.get("host") || "localhost:3000";
    const origin = `${protocol}://${host}`;

    const lines = [
      `#EXTM3U x-tvg-url="${origin}/api/public/v1/epg.xml" url-tvg="${origin}/api/public/v1/epg.xml"`,
      `#EXT-X-STREAM-COUNT:${data.length}`,
      `#EXT-X-TIMESTAMP:${new Date().toISOString()}`,
      `#EXT-X-MODE:${isUnlimited ? "UNLIMITED_MASTER" : "STANDARD"}`,
    ];

    for (const s of data) {
      const headers = typeof s.custom_headers === "string" ? JSON.parse(s.custom_headers || "{}") : (s.custom_headers || {});
      const cleanTitle = (s.title || "Kanal").replace(/"/g, "");
      const groupTitle = String(s.iptv_group || s.category || "Diğer").replace(/"/g, "");
      lines.push(
        `#EXTINF:-1 tvg-id="${normKey(s.title || s.id)}" tvg-name="${cleanTitle}" tvg-country="${s.geo_country || "TR"}" tvg-logo="${s.poster_image_url || ""}" group-title="${groupTitle}",${s.title || cleanTitle}`
      );

      if (!proxied) {
        if (headers.Referer) lines.push(`#EXTVLCOPT:http-referrer=${headers.Referer}`);
        if (headers["User-Agent"]) lines.push(`#EXTVLCOPT:http-user-agent=${headers["User-Agent"]}`);
        if (headers.Referer || headers["User-Agent"]) {
          const httpJson: Record<string, string> = {};
          if (headers.Referer) httpJson["Referer"] = headers.Referer;
          if (headers["User-Agent"]) httpJson["User-Agent"] = headers["User-Agent"];
          lines.push(`#EXTHTTP:${JSON.stringify(httpJson)}`);
        }
      }

      const streamTarget = proxied
        ? `${origin}/api/public/v1/stream/${s.id}${apiKey ? `?key=${encodeURIComponent(apiKey)}` : ""}`
        : s.stream_url;

      lines.push(streamTarget);
    }

    const rawFilename = String(req.query.filename || (isUnlimited ? "core-stream-engine-master-all.m3u" : "playlist.m3u"))
      .replace(/[^a-zA-Z0-9._-]/g, "");
    const safeFilename = rawFilename.toLowerCase().endsWith(".m3u") ? rawFilename : `${rawFilename || "playlist"}.m3u`;
    res.setHeader("Content-Type", "audio/x-mpegurl; charset=utf-8");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Content-Disposition", `${isDownload ? "attachment" : "inline"}; filename="${safeFilename}"`);
    res.setHeader("Cache-Control", isUnlimited ? "private, max-age=60" : "private, max-age=30");
    res.status(200).send(lines.join("\n"));
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
}

export async function handleEpgXml(req: Request, res: Response) {
  try {
    const db = getRawDb();
    const nowIso = new Date().toISOString();
    const programs = db.prepare(`
      SELECT channel_key, channel_name, title, description, start_at, stop_at
      FROM epg_programs
      WHERE stop_at >= ?
      ORDER BY start_at ASC
      LIMIT 20000
    `).all(nowIso) as any[];

    const channels = new Map<string, string>();
    for (const p of programs) {
      channels.set(p.channel_key, p.channel_name || p.channel_key);
    }

    const esc = (s: string) => (s || "").replace(/[<>&"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;" })[c] || c);
    const stamp = (iso: string) => {
      try {
        return new Date(iso).toISOString().replace(/[-:T]/g, "").slice(0, 14) + " +0000";
      } catch {
        return "";
      }
    };

    const out = ['<?xml version="1.0" encoding="UTF-8"?>', '<tv generator-info-name="Core Stream Engine">'];
    for (const [k, name] of channels) {
      out.push(`<channel id="${esc(k)}"><display-name>${esc(name)}</display-name></channel>`);
    }

    for (const p of programs) {
      out.push(
        `<programme start="${stamp(p.start_at)}" stop="${stamp(p.stop_at)}" channel="${esc(p.channel_key)}"><title>${esc(p.title)}</title>${p.description ? `<desc>${esc(p.description)}</desc>` : ""}</programme>`
      );
    }
    out.push("</tv>");

    res.setHeader("Content-Type", "application/xml; charset=utf-8");
    res.setHeader("Cache-Control", "private, max-age=300");
    res.send(out.join("\n"));
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
}

export async function handleStreamsList(req: Request, res: Response) {
  try {
    const auth = await requireApiAccess(req);
    if (!auth.allowed) {
      res.status(auth.status).json({ error: auth.message });
      return;
    }
    const type = req.query.type as string | undefined;
    const category = req.query.category as string | undefined;
    const quality = req.query.quality as string | undefined;
    const country = req.query.country as string | undefined;
    const isUnlimited =
      req.query.unlimited === "true" ||
      req.query.unlimited === "1" ||
      req.query.limit === "all" ||
      req.query.limit === "0";

    const limit = isUnlimited ? 50000 : Math.min(Number(req.query.limit) || 1000, 10000);

    const db = getRawDb();
    let sql = `SELECT id, title, type, category, stream_url, poster_image_url, resolution, quality_tier, bitrate_kbps, custom_headers, source, failover_group, geo_country, last_checked_at FROM autonomous_streams WHERE status = 'active'`;
    const params: any[] = [];

    if (type && type !== "all") {
      sql += ` AND type = ?`;
      params.push(type);
    }
    if (category && category !== "all") {
      sql += ` AND category = ?`;
      params.push(category);
    }
    if (quality && quality !== "all") {
      sql += ` AND quality_tier = ?`;
      params.push(quality.toUpperCase());
    }
    if (country && country !== "all") {
      sql += ` AND geo_country = ?`;
      params.push(country.toUpperCase());
    }

    sql += ` ORDER BY priority DESC, updated_at DESC LIMIT ?`;
    params.push(limit);

    const rows = db.prepare(sql).all(...params) as any[];
    const parsed = rows.map((r) => ({
      ...r,
      custom_headers: typeof r.custom_headers === "string" ? JSON.parse(r.custom_headers || "{}") : r.custom_headers,
    }));

    res.json({
      count: parsed.length,
      unlimited: isUnlimited,
      generated_at: new Date().toISOString(),
      streams: parsed,
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
}

export function getMediaContentType(url: string, upstreamType?: string | null): string {
  const u = url.toLowerCase();
  if (u.includes(".vtt") || u.includes(".webvtt")) return "text/vtt; charset=utf-8";
  if (u.includes(".srt")) return "text/plain; charset=utf-8";
  if (u.includes(".m4s")) return "video/iso.segment";
  if (u.includes(".mp4")) return "video/mp4";
  if (u.includes(".mkv")) return "video/x-matroska";
  if (u.includes(".webm")) return "video/webm";
  if (u.includes(".ts")) return "video/mp2t";
  if (u.includes(".aac")) return "audio/aac";
  if (u.includes(".mp3")) return "audio/mpeg";
  if (u.includes(".key")) return "application/octet-stream";
  if (
    u.includes(".m3u8") ||
    /\/manifests\/[^?\s]+\/master\.txt(\?|$)/i.test(u) ||
    (/\/api\/stream\.php\?/i.test(u) && !/[?&]p=stream_/i.test(u)) ||
    /hotstream\.club\/(?:list|m3u)\//i.test(u)
  ) {
    return "application/vnd.apple.mpegurl; charset=utf-8";
  }
  const up = (upstreamType || "").toLowerCase();
  // VyseTV disguised HLS segment protection (.jpg/.png/.html serving MPEG-TS chunks)
  if (
    up.startsWith("image/") &&
    (/\.(?:png|jpe?g|gif|webp|html)(\?|$)/i.test(u) &&
      (/\/(?:hls|chunk|seg|part|ts|video)\//i.test(u) || /\.cfd\//i.test(u)))
  ) {
    return "video/mp2t";
  }
  if (upstreamType && upstreamType !== "application/octet-stream" && upstreamType !== "text/plain") {
    return upstreamType;
  }
  return "video/mp2t";
}

function rewriteM3uManifest(manifest: string, targetUrl: string, proxyBase: string, explicitReferer?: string): string {
  const refParam = explicitReferer ? `&referer=${encodeURIComponent(explicitReferer)}` : "";
  return manifest
    .split("\n")
    .map((line) => {
      const t = line.trim();
      if (!t) return "";

      // Rewrite URI="..." attributes (e.g. #EXT-X-KEY, #EXT-X-MAP, #EXT-X-MEDIA:TYPE=SUBTITLES, #EXT-X-MEDIA:TYPE=AUDIO)
      if (t.startsWith("#")) {
        return t.replace(/URI=["']?([^"',\s]+)["']?/gi, (_m, u: string) => {
          try {
            const absolute = new URL(u, targetUrl).toString();
            return `URI="${proxyBase}${encodeURIComponent(absolute)}${refParam}"`;
          } catch {
            return _m;
          }
        });
      }

      // Stream / chunk URL lines
      try {
        const absolute = new URL(t, targetUrl).toString();
        return `${proxyBase}${encodeURIComponent(absolute)}${refParam}`;
      } catch {
        return t;
      }
    })
    .join("\n");
}

export async function handleUniversalCorsProxy(req: Request, res: Response) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS");
  res.setHeader(
    "Access-Control-Allow-Headers",
    "Content-Type, Authorization, Range, If-Modified-Since, Cache-Control, X-Requested-With, Origin, Accept, x-api-key"
  );
  res.setHeader(
    "Access-Control-Expose-Headers",
    "Content-Length, Content-Range, Content-Type, Accept-Ranges, ETag, Date"
  );
  res.setHeader("Access-Control-Max-Age", "86400");

  if (req.method === "OPTIONS") {
    res.status(204).end();
    return;
  }

  const target = (req.query.url as string) || (req.query.u as string);
  if (!target) {
    res.status(400).json({ error: "Missing 'url' parameter" });
    return;
  }

  const protocol = req.headers["x-forwarded-proto"]
    ? (req.headers["x-forwarded-proto"] as string).split(",")[0].trim()
    : (req.protocol || "http");
  const host = req.get("x-forwarded-host") || req.get("host") || "localhost:3000";
  const origin = `${protocol}://${host}`;

  const explicitReferer = (req.query.referer as string) || (req.query.ref as string);
  const streamHeaders = getSmartStreamHeaders(target, explicitReferer);
  if (!streamHeaders.Cookie && !streamHeaders.cookie) {
    const vaultCookie = getCookieHeaderForUrl(target);
    if (vaultCookie) streamHeaders.Cookie = vaultCookie;
  }
  const proxyBase = `${origin}/api/public/v1/cors-proxy?url=`;

  try {
    const fetchHeaders: Record<string, string> = {
      ...streamHeaders,
    };
    if (req.headers.range) {
      fetchHeaders["Range"] = req.headers.range as string;
    }

    let finalTarget = target;
    let contentType = "";
    let upstreamStatus = 200;
    let upstreamHeaders: Headers | null = null;
    let upstreamText: string | null = null;
    let upstreamBody: ReadableStream<Uint8Array> | null = null;
    let upstreamArrayBuffer: ArrayBuffer | null = null;

    try {
      const upstream = await fetch(target, {
        method: req.method === "HEAD" ? "HEAD" : "GET",
        headers: fetchHeaders,
        redirect: "follow",
      });
      upstreamStatus = upstream.status;
      finalTarget = upstream.url || target;
      contentType = upstream.headers.get("content-type") || "";
      upstreamHeaders = upstream.headers;
      const mayBeText =
        contentType.includes("mpegurl") ||
        contentType.includes("m3u8") ||
        contentType.includes("text/plain") ||
        contentType.includes("text/html") ||
        finalTarget.includes(".m3u8") ||
        /\/manifests\/[^?\s]+\/master\.txt(\?|$)/i.test(finalTarget) ||
        (/\/api\/stream\.php\?/i.test(finalTarget) && !/[?&]p=stream_/i.test(finalTarget)) ||
        /hotstream\.club\/(?:list|m3u)\//i.test(finalTarget) ||
        target.includes(".vtt") ||
        finalTarget.includes(".vtt") ||
        contentType.includes("vtt");
      if (mayBeText) {
        upstreamText = await upstream.text();
      } else if (upstream.body) {
        upstreamBody = upstream.body as ReadableStream<Uint8Array>;
      } else {
        upstreamArrayBuffer = await upstream.arrayBuffer();
      }
    } catch (fetchErr: any) {
      const doh = await fetchViaDoH(target, {
        method: req.method === "HEAD" ? "HEAD" : "GET",
        timeoutMs: 10000,
        referer: fetchHeaders.Referer,
        kind: "media",
        extraHeaders: fetchHeaders,
      });
      if (!doh.status || doh.errorKind === "network") {
        throw fetchErr;
      }
      upstreamStatus = doh.status;
      finalTarget = doh.finalUrl || target;
      contentType = doh.headers?.get("content-type") || "";
      upstreamHeaders = doh.headers;
      upstreamText = doh.text ?? "";
    }

    const trimmedText = (upstreamText || "").trimStart();
    const isM3u =
      trimmedText.startsWith("#EXTM3U") ||
      trimmedText.includes("#EXTINF") ||
      contentType.includes("mpegurl") ||
      contentType.includes("m3u8") ||
      target.includes(".m3u8") ||
      finalTarget.includes(".m3u8") ||
      /\/manifests\/[^?\s]+\/master\.txt(\?|$)/i.test(finalTarget) ||
      (/\/api\/stream\.php\?/i.test(finalTarget) && !/[?&]p=stream_/i.test(finalTarget)) ||
      ((contentType.includes("text/plain") || contentType.includes("text/html")) &&
        /\/(?:list|m3u|hls|playlist|manifest)\//i.test(finalTarget)) ||
      /hotstream\.club\/(?:list|m3u)\//i.test(finalTarget);

    if (isM3u && upstreamText !== null) {
      if (upstreamText.includes("#EXTM3U") || upstreamText.includes("#EXTINF")) {
        const rewritten = rewriteM3uManifest(upstreamText, finalTarget, proxyBase, explicitReferer);
        res.setHeader("Content-Type", "application/vnd.apple.mpegurl; charset=utf-8");
        res.setHeader("Cache-Control", "no-store");
        res.send(rewritten);
        return;
      }
    }

    // WebVTT Subtitles Handling & PTS Synchronization
    const isVtt = target.includes(".vtt") || finalTarget.includes(".vtt") || contentType.includes("vtt");
    if (isVtt) {
      res.status(upstreamStatus);
      res.setHeader("Content-Type", "text/vtt; charset=utf-8");
      res.setHeader("Cache-Control", "public, max-age=3600");
      res.send(upstreamText ?? "");
      return;
    }

    if (upstreamText !== null) {
      res.status(upstreamStatus);
      const mediaMime = getMediaContentType(finalTarget, contentType);
      res.setHeader("Content-Type", mediaMime);
      res.setHeader("Cache-Control", "public, max-age=60");
      res.send(upstreamText);
      return;
    }

    // Binary media segment or direct video (.ts, .m4s, .mp4, .mkv, .webm, .aac, .key, etc.)
    res.status(upstreamStatus);
    const mediaMime = getMediaContentType(finalTarget, contentType);
    res.setHeader("Content-Type", mediaMime);
    res.setHeader("Cache-Control", "public, max-age=60");
    if (upstreamHeaders?.get("content-range")) {
      res.setHeader("Content-Range", upstreamHeaders.get("content-range")!);
    }
    if (upstreamHeaders?.get("accept-ranges")) {
      res.setHeader("Accept-Ranges", upstreamHeaders.get("accept-ranges")!);
    }
    const len = upstreamHeaders?.get("content-length");
    if (len) res.setHeader("Content-Length", len);

    if (req.method === "HEAD") {
      res.end();
      return;
    }

    if (upstreamBody) {
      pipeWebStreamSafely(upstreamBody as any, req, res);
    } else {
      res.send(Buffer.from(upstreamArrayBuffer ?? new ArrayBuffer(0)));
    }
  } catch (err: any) {
    if (!res.headersSent) {
      res.status(502).json({ error: `Universal CORS proxy fetch failed: ${err.message}` });
    }
  }
}

export async function handleStreamProxy(req: Request, res: Response) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS");
  res.setHeader(
    "Access-Control-Allow-Headers",
    "Content-Type, Authorization, Range, If-Modified-Since, Cache-Control, X-Requested-With, Origin, Accept, x-api-key"
  );
  res.setHeader(
    "Access-Control-Expose-Headers",
    "Content-Length, Content-Range, Content-Type, Accept-Ranges, ETag, Date"
  );

  if (req.method === "OPTIONS") {
    res.status(204).end();
    return;
  }

  let row: any = null;
  try {
    const { id } = req.params;
    const db = getRawDb();

    row = db
      .prepare(
        `SELECT id, title, type, category, stream_url, custom_headers, failover_group, source_website, geo_country, failure_count, quality_tier, resolution
         FROM autonomous_streams WHERE id = ?`
      )
      .get(id) as any;
    if (!row) {
      res.status(404).json({ error: "Stream not found" });
      return;
    }

    const protocol = req.headers["x-forwarded-proto"]
      ? (req.headers["x-forwarded-proto"] as string).split(",")[0].trim()
      : req.protocol || "http";
    const host = (req.get("x-forwarded-host") || req.get("host") || "localhost:3000").split(",")[0].trim();
    const origin = `${protocol}://${host}`;

    let headers: Record<string, string> = {};
    if (typeof row.custom_headers === "string") {
      try {
        const parsed = JSON.parse(row.custom_headers || "{}");
        if (parsed && typeof parsed === "object") headers = parsed;
      } catch {
        headers = {};
      }
    } else if (row.custom_headers && typeof row.custom_headers === "object") {
      headers = row.custom_headers;
    }

    const override = typeof req.query.u === "string" && req.query.u.trim() ? req.query.u.trim() : undefined;
    const apiKey = extractRequestApiKey(req);

    const candidates: string[] = [];
    if (override) {
      try {
        candidates.push(new URL(override, row.stream_url).toString());
      } catch {
        // ignore invalid override
      }
    } else {
      const mirrorPool: Array<{ url: string; score: number; isPrimary: number; responseMs: number; checkedAt: string }> = [
        {
          url: row.stream_url,
          score: getDomainScore(extractDomainHost(row.stream_url)),
          isPrimary: 1,
          responseMs: 0,
          checkedAt: "",
        },
      ];
      if (row.failover_group) {
        const mirrors = db
          .prepare(
            `SELECT stream_url, last_checked_at, response_ms
             FROM autonomous_streams
             WHERE failover_group = ? AND status = 'active' AND id != ?
             LIMIT 10`
          )
          .all(row.failover_group, row.id) as Array<{ stream_url: string; last_checked_at?: string; response_ms?: number }>;
        for (const m of mirrors) {
          mirrorPool.push({
            url: m.stream_url,
            score: getDomainScore(extractDomainHost(m.stream_url)),
            isPrimary: 0,
            responseMs: m.response_ms ?? 9999,
            checkedAt: m.last_checked_at || "",
          });
        }
      }
      mirrorPool.sort(
        (a, b) =>
          b.score - a.score ||
          b.isPrimary - a.isPrimary ||
          a.responseMs - b.responseMs ||
          b.checkedAt.localeCompare(a.checkedAt)
      );
      const seenUrls = new Set<string>();
      for (const entry of mirrorPool) {
        if (entry.url && !seenUrls.has(entry.url) && candidates.length < 3) {
          seenUrls.add(entry.url);
          candidates.push(entry.url);
        }
      }
    }

    // Prepend origin so external IPTV players (TiviMate, VLC, TG Nexora TV) receive valid absolute URLs
    const base = apiKey
      ? `${origin}/api/public/v1/stream/${encodeURIComponent(row.id)}?key=${encodeURIComponent(apiKey)}&u=`
      : `${origin}/api/public/v1/stream/${encodeURIComponent(row.id)}?u=`;

    const buildOutgoingStreamHeaders = (targetUrl: string, baseHeaders: Record<string, string>, isManifestReq: boolean) => {
      const out = getSmartStreamHeaders(targetUrl, baseHeaders.Referer || row.source_website, baseHeaders);
      if (!out.Cookie && !out.cookie) {
        const vaultCookie = getCookieHeaderForUrl(targetUrl);
        if (vaultCookie) out.Cookie = vaultCookie;
      }
      const seed = baseHeaders["X-Sp-Seed"] || baseHeaders["x-sp-seed"];
      if (isManifestReq && seed && seed.includes("|")) {
        const [sp] = seed.split("|");
        if (sp) {
          out["X-Sp"] = computeSpgXSpHeader(sp, Math.floor(Date.now() / 1000));
        }
      } else if (!isManifestReq) {
        delete out["X-Sp"];
        delete out["x-sp"];
      }
      delete out["X-Sp-Seed"];
      delete out["x-sp-seed"];
      delete out["X-FastPlay-Embed"];
      delete out["x-fastplay-embed"];
      delete out["X-FilmCehennemi-Page"];
      delete out["x-filmcehennemi-page"];
      return out;
    };

    const proxyDeadlineMs = Date.now() + 20_000;

    for (let cIdx = 0; cIdx < candidates.length; cIdx++) {
      if (res.writableEnded || req.destroyed || Date.now() > proxyDeadlineMs) break;
      const target = candidates[cIdx];
      const remainingMs = Math.max(2500, proxyDeadlineMs - Date.now());
      const isSubtitleChunk =
        !!override && (/\.(vtt|webvtt|srt)(\?|$)/i.test(override) || /\/sub~[a-z]+(\?|$)/i.test(override));
      const isBinaryChunk =
        !!override &&
        (/\.(ts|m4s|mp4|aac|mp3|mkv|key)(\?|$)/i.test(override) ||
          /\/seg_\d+\.png(\?|$)/i.test(override) ||
          /\/process\/[A-Za-z0-9+/=_-]{16,}/i.test(override));
      const isManifestReq = !isBinaryChunk;
      const streamHeaders = buildOutgoingStreamHeaders(target, headers, isManifestReq);

      // Fast path: direct streaming of WebVTT / SRT subtitle tracks with timeout
      if (isSubtitleChunk) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), Math.min(8000, remainingMs));
        try {
          const upstream = await fetch(target, {
            method: "GET",
            headers: { ...streamHeaders },
            redirect: "follow",
            signal: controller.signal,
          });
          clearTimeout(timer);
          if (upstream.status >= 400) continue;
          res.status(upstream.status);
          res.setHeader("Content-Type", target.includes(".srt") ? "text/plain; charset=utf-8" : "text/vtt; charset=utf-8");
          res.setHeader("Cache-Control", "public, max-age=3600");
          const vttText = await upstream.text();
          res.send(vttText);
          return;
        } catch {
          clearTimeout(timer);
          continue;
        }
      }

      // Fast path: direct streaming of binary video chunks (.ts, .m4s, disguised .png, /process/ segments)
      if (isBinaryChunk) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), Math.min(10000, remainingMs));
        try {
          const fetchHeaders: Record<string, string> = { ...streamHeaders };
          if (req.headers.range) fetchHeaders["Range"] = req.headers.range as string;

          const upstream = await fetch(target, {
            method: req.method === "HEAD" ? "HEAD" : "GET",
            headers: fetchHeaders,
            redirect: "follow",
            signal: controller.signal,
          });
          clearTimeout(timer);
          if (upstream.status >= 400) continue;

          res.status(upstream.status);
          const mediaMime = getMediaContentType(target, upstream.headers.get("content-type"));
          res.setHeader("Content-Type", mediaMime);
          res.setHeader("Cache-Control", "public, max-age=60");
          if (upstream.headers.get("content-range")) res.setHeader("Content-Range", upstream.headers.get("content-range")!);
          if (upstream.headers.get("accept-ranges")) res.setHeader("Accept-Ranges", upstream.headers.get("accept-ranges")!);
          const len = upstream.headers.get("content-length");
          if (len) res.setHeader("Content-Length", len);

          if (req.method === "HEAD") {
            res.end();
            return;
          }

          if (upstream.body) {
            pipeWebStreamSafely(upstream.body as any, req, res);
          } else {
            const buffer = await upstream.arrayBuffer();
            res.send(Buffer.from(buffer));
          }
          return;
        } catch {
          clearTimeout(timer);
          continue;
        }
      }

      // Main media path: could be M3U8 manifest OR direct video (MP4/MKV/WebM/TS)
      const directController = new AbortController();
      const directTimer = setTimeout(() => directController.abort(), Math.min(6000, remainingMs));
      try {
        const fetchHeaders: Record<string, string> = { ...streamHeaders };
        if (req.headers.range) fetchHeaders["Range"] = req.headers.range as string;

        const upstream = await fetch(target, {
          method: req.method === "HEAD" ? "HEAD" : "GET",
          headers: fetchHeaders,
          redirect: "follow",
          signal: directController.signal,
        });
        clearTimeout(directTimer);

        if (upstream.status >= 200 && upstream.status < 400) {
          const finalTarget = upstream.url || target;
          const contentType = (upstream.headers.get("content-type") || "").toLowerCase();
          const isM3u =
            contentType.includes("mpegurl") ||
            contentType.includes("m3u8") ||
            target.includes(".m3u8") ||
            finalTarget.includes(".m3u8") ||
            /\/manifests\/[^?\s]+\/[^?\s]+\.txt(\?|$)/i.test(finalTarget) ||
            ((contentType.includes("text/plain") || contentType.includes("text/html")) &&
              /\/(?:list|m3u|hls|playlist|manifest)\//i.test(finalTarget)) ||
            /hotstream\.club\/(?:list|m3u)\//i.test(finalTarget);

          if (isM3u) {
            const body = await upstream.text();
            if (body.includes("#EXTM3U") || body.includes("#EXTINF")) {
              const rewritten = rewriteM3uManifest(body, finalTarget, base);
              res.setHeader("Content-Type", "application/vnd.apple.mpegurl; charset=utf-8");
              res.setHeader("Cache-Control", "no-store");
              res.send(rewritten);
              return;
            }
            // HTML/text error page instead of manifest — try next candidate or self-heal
            if (contentType.includes("text/html") || body.length < 4096) {
              continue;
            }
          }

          // Never pipe an HTML error/challenge page as a direct video stream
          if (contentType.includes("text/html")) {
            continue;
          }

          // Direct video stream (e.g. VOD movie/series MP4 or direct video chunk)
          res.status(upstream.status);
          const mediaMime = getMediaContentType(finalTarget, contentType);
          res.setHeader("Content-Type", mediaMime);
          res.setHeader("Cache-Control", "public, max-age=60");
          if (upstream.headers.get("content-range")) res.setHeader("Content-Range", upstream.headers.get("content-range")!);
          if (upstream.headers.get("accept-ranges")) res.setHeader("Accept-Ranges", upstream.headers.get("accept-ranges")!);
          const len = upstream.headers.get("content-length");
          if (len) res.setHeader("Content-Length", len);

          if (req.method === "HEAD") {
            res.end();
            return;
          }

          if (upstream.body) {
            pipeWebStreamSafely(upstream.body as any, req, res);
          } else {
            const buffer = await upstream.arrayBuffer();
            res.send(Buffer.from(buffer));
          }
          return;
        }
      } catch {
        clearTimeout(directTimer);
        // fallback to smartFetch below
      }

      if (res.writableEnded || req.destroyed || Date.now() > proxyDeadlineMs) break;

      // Fallback via smartFetch identity rotation (strictly bounded)
      try {
        const retryHeaders = buildOutgoingStreamHeaders(target, headers, isManifestReq);
        const result = await smartFetch(target, {
          method: req.method === "HEAD" ? "HEAD" : "GET",
          timeoutMs: Math.min(8000, Math.max(2500, proxyDeadlineMs - Date.now())),
          kind: "media",
          referer: retryHeaders.Referer,
          extraHeaders: retryHeaders,
          country: row.geo_country,
          attempts: 1,
        });

        if (
          result.status >= 200 &&
          result.status < 400 &&
          result.text &&
          (result.text.includes("#EXTM3U") || result.text.includes("#EXTINF"))
        ) {
          const rewritten = rewriteM3uManifest(result.text, result.finalUrl || target, base);
          res.setHeader("Content-Type", "application/vnd.apple.mpegurl; charset=utf-8");
          res.setHeader("Cache-Control", "no-store");
          res.send(rewritten);
          return;
        }
      } catch {
        // continue to self-heal / next candidate
      }

      // Self-heal expired SetPlay / FastPlay signed manifest tokens directly from HDFilmCehennemi page
      const sourcePage = headers["X-FilmCehennemi-Page"] || row.source_website;
      if (
        !override &&
        cIdx === 0 &&
        Date.now() < proxyDeadlineMs - 3000 &&
        sourcePage &&
        /hdfilmcehennemi\.|fastplay\./i.test(`${sourcePage} ${target}`)
      ) {
        try {
          const pageRes = await smartFetch(sourcePage, {
            timeoutMs: Math.min(7000, Math.max(2500, proxyDeadlineMs - Date.now())),
            kind: "document",
            country: "TR",
            attempts: 1,
            extraHeaders: {
              "User-Agent":
                "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36",
            },
          });
          if (pageRes.text && pageRes.status >= 200 && pageRes.status < 400) {
            const extracted = await extractStaticPlayerStreams(pageRes.text, pageRes.finalUrl || sourcePage);
            const picked = await selectBestFullHdStream(
              extracted.streams,
              sourcePage,
              row.title || "",
              extracted.extraHeadersByUrl
            );
            if (picked && picked.url) {
              const refreshedHdrs = picked.val.customHeaders || extracted.extraHeadersByUrl[picked.url] || {};
              db.prepare(
                `UPDATE autonomous_streams SET stream_url = ?, custom_headers = ?, updated_at = ? WHERE id = ?`
              ).run(picked.url, JSON.stringify(refreshedHdrs), new Date().toISOString(), row.id);
              const liveHdrs = buildOutgoingStreamHeaders(picked.url, refreshedHdrs, true);
              const liveController = new AbortController();
              const liveTimer = setTimeout(() => liveController.abort(), 7000);
              try {
                const liveRes = await fetch(picked.url, { headers: liveHdrs, redirect: "follow", signal: liveController.signal });
                clearTimeout(liveTimer);
                if (liveRes.ok) {
                  const liveBody = await liveRes.text();
                  if (liveBody.includes("#EXTM3U") || liveBody.includes("#EXTINF")) {
                    res.setHeader("Content-Type", "application/vnd.apple.mpegurl; charset=utf-8");
                    res.setHeader("Cache-Control", "no-store");
                    res.send(rewriteM3uManifest(liveBody, picked.url, base));
                    return;
                  }
                }
              } catch {
                clearTimeout(liveTimer);
              }
            }
          }
        } catch {}
      }
    }

    // All candidates (primary + failover mirrors) failed: never quarantine working/1080p streams on a single transient 502
    if (!override) {
      const nextFail = Number(row.failure_count || 0) + 1;
      const isHighResOrTokenVod =
        (row.type === "movie" || row.type === "series") &&
        (/\b(1080p?|fhd|full\s*hd|4k|uhd|2160p?)\b/i.test(
          `${row.quality_tier || ""} ${row.resolution || ""} ${row.title || ""} ${row.stream_url || ""}`
        ) ||
          /fastplay\.mom|hdfilmcehennemi\./i.test(`${row.source_website || ""} ${row.stream_url || ""}`));
      const minProxyFails = isHighResOrTokenVod ? 4 : 2;
      const nowIso = new Date().toISOString();

      if (nextFail < minProxyFails) {
        db.prepare(
          `UPDATE autonomous_streams SET failure_count = ?, first_failed_at = COALESCE(first_failed_at, ?), updated_at = ? WHERE id = ?`
        ).run(nextFail, nowIso, nowIso, row.id);
      } else if (row.failover_group) {
        quarantineFailoverGroup(row.failover_group, "Tüm ayna kaynaklar (failover_group) yanıt vermedi / 502");
      } else {
        quarantineStream(row.id, "Akış kaynağı yanıt vermedi / 502");
      }
    }

    if (!res.headersSent) {
      res.status(502).json({
        ok: false,
        error: "All stream sources unavailable or blocked by upstream CDN",
        id: row.id,
        type: row.type,
        direct_url: row.stream_url,
      });
    }
  } catch (err: any) {
    if (!res.headersSent) {
      res.status(502).json({
        ok: false,
        error: err?.message || "Stream proxy error",
        id: row?.id || req.params?.id || null,
        direct_url: row?.stream_url || null,
      });
    }
  }
}

// ----------------------------------------------------
// Scheduled Hooks
// ----------------------------------------------------

export async function handleHookDiscover(req: Request, res: Response) {
  const fakeReq = new Request(`http://${req.headers.host}${req.url}`, {
    headers: new Headers(req.headers as any),
  });
  if (!(await verifyCron(fakeReq))) {
    res.status(401).json({ error: "Unauthorized cron token" });
    return;
  }
  const result = await loggedRun("discover", () => runDiscovery({ manual: false }));
  res.status(result.status).json(await result.json());
}

export async function handleHookWorker(req: Request, res: Response) {
  const fakeReq = new Request(`http://${req.headers.host}${req.url}`, {
    headers: new Headers(req.headers as any),
  });
  if (!(await verifyCron(fakeReq))) {
    res.status(401).json({ error: "Unauthorized cron token" });
    return;
  }
  const dynamicBatch = computeDynamicBatchSize("worker", 6);
  const result = await loggedRun("worker", () => runWorker({ batch: dynamicBatch }));
  res.status(result.status).json(await result.json());
}

export async function handleHookHealth(req: Request, res: Response) {
  const fakeReq = new Request(`http://${req.headers.host}${req.url}`, {
    headers: new Headers(req.headers as any),
  });
  if (!(await verifyCron(fakeReq))) {
    res.status(401).json({ error: "Unauthorized cron token" });
    return;
  }
  const result = await loggedRun("health", () => runHealthCheck());
  res.status(result.status).json(await result.json());
}

export async function handleHookEpg(req: Request, res: Response) {
  const fakeReq = new Request(`http://${req.headers.host}${req.url}`, {
    headers: new Headers(req.headers as any),
  });
  if (!(await verifyCron(fakeReq))) {
    res.status(401).json({ error: "Unauthorized cron token" });
    return;
  }
  const result = await loggedRun("epg", () => syncEpg());
  res.status(result.status).json(await result.json());
}

export async function handleHookVod(req: Request, res: Response) {
  const fakeReq = new Request(`http://${req.headers.host || "127.0.0.1:3000"}${req.url}`, {
    headers: new Headers(req.headers as any),
  });
  if (!(await verifyCron(fakeReq))) {
    res.status(401).json({ ok: false, error: "Unauthorized cron token" });
    return;
  }
  const result = await loggedRun("vod_autonomous", () =>
    runFullAutonomousVodCycle({ source: "cron", forceCrawler: true })
  );
  res.status(result.status).json(await result.json());
}

export async function handleHookAutonomous(req: Request, res: Response) {
  const fakeReq = new Request(`http://${req.headers.host || "127.0.0.1:3000"}${req.url}`, {
    headers: new Headers(req.headers as any),
  });
  if (!(await verifyCron(fakeReq))) {
    res.status(401).json({ ok: false, error: "Unauthorized cron token" });
    return;
  }
  const result = await loggedRun("autonomous_24x7", async () => {
    const vodCycle = await runFullAutonomousVodCycle({ source: "cron", forceCrawler: true });
    const workerRes = await runWorker({ batch: computeDynamicBatchSize("worker", 6) }).catch(() => ({
      pages: 0,
      inserted: 0,
      validated: 0,
    }));
    return {
      pagesScanned: vodCycle.pagesScanned,
      itemsDiscovered: vodCycle.itemsDiscovered,
      processedJobs: vodCycle.processedJobs,
      streamsAdded: vodCycle.streamsAdded + Number(workerRes.inserted || 0),
      pendingVerified: vodCycle.pendingVerified,
      durationMs: vodCycle.durationMs,
    };
  });
  res.status(result.status).json(await result.json());
}

// ----------------------------------------------------
// Console Admin API Handlers
// ----------------------------------------------------

export function handleConsoleClaimAdmin(req: Request, res: Response) {
  const db = getRawDb();
  db.prepare("INSERT OR REPLACE INTO user_roles (user_id, role, created_at) VALUES ('admin_local_user', 'admin', ?)").run(new Date().toISOString());
  res.json({ isAdmin: true, user: { id: "admin_local_user", role: "admin", name: "Yönetici" } });
}

export function handleConsoleOverview(req: Request, res: Response) {
  try {
    const forceRefresh = req.query.forceRefresh === "1" || req.query.nocache === "1";
    const cached = getCachedJson("overview", 8_000, forceRefresh);
    if (cached) {
      res.json(cached);
      return;
    }

    const data = getOverviewData() as any;
    const aiDash = getMultiAiRoleDashboardState();
    const roleStatValues = Object.values(aiDash.roleStats || {});
    const totalCalls = roleStatValues.reduce((sum, s) => sum + Number(s.calls || 0), 0);
    const totalApproved = roleStatValues.reduce((sum, s) => sum + Number(s.approved || 0), 0);
    const totalRejected = roleStatValues.reduce((sum, s) => sum + Number(s.rejected || 0), 0);
    const latestStat = roleStatValues
      .filter((s) => Boolean(s.lastRunAt))
      .sort((a, b) => String(b.lastRunAt).localeCompare(String(a.lastRunAt)))[0] || null;

    const tvBro = getTvBroEngineStatus();

    data.aiProof = {
      totalCalls,
      totalApproved,
      totalRejected,
      activeRolesCount: aiDash.roles.filter((r) => r.enabled).length,
      configuredProvidersCount: aiDash.providers.filter((p) => p.configured && p.provider !== "local_heuristic").length,
      lastRunAt: latestStat?.lastRunAt || null,
      lastRoleId: latestStat?.roleId || null,
      lastProvider: latestStat?.lastProvider || null,
      lastModel: latestStat?.lastModel || null,
      lastSummary: latestStat?.lastSummary || null,
      roles: aiDash.roles.map((r) => ({
        roleId: r.roleId,
        label: r.label,
        primaryProvider: r.primaryProvider,
        primaryModel: r.primaryModel,
        enabled: r.enabled,
        calls: aiDash.roleStats?.[r.roleId]?.calls || 0,
        approved: aiDash.roleStats?.[r.roleId]?.approved || 0,
        rejected: aiDash.roleStats?.[r.roleId]?.rejected || 0,
        lastRunAt: aiDash.roleStats?.[r.roleId]?.lastRunAt || null,
        lastProvider: aiDash.roleStats?.[r.roleId]?.lastProvider || null,
        lastModel: aiDash.roleStats?.[r.roleId]?.lastModel || null,
        lastSummary: aiDash.roleStats?.[r.roleId]?.lastSummary || null,
      })),
    };

    data.tvBroProof = {
      httpHumanEngineReady: tvBro.httpHumanEngineReady,
      cdpNetworkMonitorReady: tvBro.cdpNetworkMonitorReady,
      playwrightReady: tvBro.playwrightReady,
      chromiumBinary: tvBro.chromiumBinary,
      heartbeat: tvBro.heartbeat,
      activeTargetsCount: tvBro.activeTargetsCount,
      totalTargetsCount: tvBro.totalTargetsCount,
      capturedStreamsCount: tvBro.capturedStreamsCount,
      recentLogs: (tvBro.recentLogs || []).slice(0, 4),
    };

    setCachedJson("overview", data);
    res.json(data);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
}

export function handleConsoleStreams(req: Request, res: Response) {
  try {
    const q = req.query.q as string | undefined;
    const status = req.query.status as string | undefined;
    const tier = req.query.tier as string | undefined;
    const type = req.query.type as string | undefined;
    const onlyTurkish = req.query.onlyTurkish === "1" || req.query.onlyTurkish === "true";
    const onlyUnknown = req.query.onlyUnknown === "1" || req.query.onlyUnknown === "true";
    const onlyM3u = req.query.onlyM3u === "1" || req.query.onlyM3u === "true";
    const onlyLiveTv = req.query.onlyLiveTv === "1" || req.query.onlyLiveTv === "true";
    const onlyVod = req.query.onlyVod === "1" || req.query.onlyVod === "true";
    const onlyNews = req.query.onlyNews === "1" || req.query.onlyNews === "true";
    const onlyQuarantined = req.query.onlyQuarantined === "1" || req.query.onlyQuarantined === "true";
    const groupBackups = req.query.groupBackups === "1" || req.query.groupBackups === "true";
    const excludeShorts = req.query.excludeShorts !== "0" && req.query.excludeShorts !== "false";
    const excludeForeign = req.query.excludeForeign === "1" || req.query.excludeForeign === "true";
    const limit = Number(req.query.limit) || 300;
    const offset = Number(req.query.offset) || 0;

    if (groupBackups) {
      const rawPool = listStreamsFiltered({
        q,
        status,
        tier,
        type,
        onlyTurkish,
        onlyUnknown,
        onlyM3u,
        onlyLiveTv,
        onlyVod,
        onlyNews,
        onlyQuarantined,
        excludeForeign,
        limit: 10000,
        offset: 0,
      });
      const pool = excludeShorts ? rawPool.filter((row) => !isShortOrClipStream(row)) : rawPool;
      const grouped = groupLiveChannelBackups(pool, 15);
      res.json(grouped.slice(offset, offset + limit));
      return;
    }

    const rawList = listStreamsFiltered({
      q,
      status,
      tier,
      type,
      onlyTurkish,
      onlyUnknown,
      onlyM3u,
      onlyLiveTv,
      onlyVod,
      onlyNews,
      onlyQuarantined,
      excludeForeign,
      limit: excludeShorts ? Math.min(limit * 2, 1000) : limit,
      offset,
    });
    const data = excludeShorts ? rawList.filter((row) => !isShortOrClipStream(row)).slice(0, limit) : rawList;
    res.json(data);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
}

export async function handleConsoleQuarantineStream(req: Request, res: Response) {
  try {
    const { id, reason } = req.body;
    if (!id) {
      res.status(400).json({ error: "Akış ID'si eksik" });
      return;
    }
    const result = quarantineStream(id, reason || "Hata Kurtarma Protokolü: URL Doğrulanamadı (Kırık Link)");
    invalidateApiReadCache();
    res.json({ ok: true, result });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
}

export async function handleConsoleRestoreQuarantineStream(req: Request, res: Response) {
  try {
    const { id, newUrl } = req.body;
    if (!id) {
      res.status(400).json({ error: "Akış ID'si eksik" });
      return;
    }
    const result = restoreQuarantineStream(id, newUrl);
    invalidateApiReadCache();
    res.json({ ok: true, result });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
}

export async function handleConsoleDeleteStream(req: Request, res: Response) {
  try {
    const { id } = req.body;
    if (!id) {
      res.status(400).json({ error: "Akış ID'si eksik" });
      return;
    }
    const result = deleteStream(id);
    invalidateApiReadCache();
    res.json({ ok: true, result });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
}

export async function handleConsoleAiResolveStream(req: Request, res: Response) {
  try {
    const { id } = req.body;
    if (!id) {
      res.status(400).json({ error: "Missing stream id" });
      return;
    }
    const db = getRawDb();
    const stream = db.prepare("SELECT * FROM autonomous_streams WHERE id = ?").get(id) as any;
    if (!stream) {
      res.status(404).json({ error: "Stream not found" });
      return;
    }

    const resolved = await resolveStreamWithGemini({
      id: stream.id,
      title: stream.title,
      stream_url: stream.stream_url,
      category: stream.category,
      resolution: stream.resolution,
      source: stream.source,
      source_website: stream.source_website,
    });

    const isTurkish = resolved.geo_country === "TR";
    const newPriority = isTurkish ? Math.max(stream.priority || 0, 95) : stream.priority;
    const now = new Date().toISOString();

    db.prepare(`
      UPDATE autonomous_streams
      SET title = ?, type = ?, category = ?, quality_tier = ?, geo_country = ?, priority = ?, updated_at = ?
      WHERE id = ?
    `).run(
      resolved.title,
      resolved.type,
      resolved.category,
      resolved.quality,
      resolved.geo_country || stream.geo_country || null,
      newPriority,
      now,
      id
    );

    db.prepare("INSERT INTO scraper_logs (level, phase, message, created_at) VALUES (?, ?, ?, ?)").run(
      "ok",
      "ai",
      `NVIDIA NIM: "${stream.title}" → "${resolved.title}" [${resolved.category} / ${resolved.quality}]`,
      now
    );

    const updatedStreamObj = {
      ...stream,
      title: resolved.title,
      type: resolved.type,
      category: resolved.category,
      quality_tier: resolved.quality,
      geo_country: resolved.geo_country || stream.geo_country,
      priority: newPriority,
    };

    res.json({
      ok: true,
      resolved,
      stream: updatedStreamObj,
      channel: updatedStreamObj,
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
}

export async function handleConsoleAiResolveBatch(req: Request, res: Response) {
  try {
    const limit = Math.min(Number(req.body.limit) || 25, 60);
    const db = getRawDb();
    const unknowns = db.prepare(`
      SELECT id, title, stream_url, category, resolution, source, source_website
      FROM autonomous_streams
      WHERE title = 'Bilinmeyen' OR title = 'BILINMEYEN' OR title LIKE '%unknown%' OR title LIKE '%untitled%' OR title LIKE '%github.com%' OR title LIKE '%.m3u%'
      LIMIT ?
    `).all(limit) as any[];

    if (!unknowns.length) {
      res.json({ ok: true, count: 0, message: "İsimlendirilecek bilinmeyen akış kalmadı." });
      return;
    }

    const resolutions = await batchResolveStreamsWithGemini(unknowns);
    const now = new Date().toISOString();
    let updatedCount = 0;

    withTransaction(db, () => {
      const updateStmt = db.prepare(`
        UPDATE autonomous_streams
        SET title = ?, type = ?, category = ?, quality_tier = ?, geo_country = ?, priority = ?, updated_at = ?
        WHERE id = ?
      `);

      for (const u of unknowns) {
        const r = resolutions.get(u.id);
        if (r && r.title && r.title !== "Bilinmeyen") {
          const isTr = r.geo_country === "TR";
          const prio = isTr ? Math.max(u.priority || 0, 95) : (u.priority || 0);
          updateStmt.run(r.title, r.type, r.category, r.quality, r.geo_country || null, prio, now, u.id);
          updatedCount++;
        }
      }
    });

    db.prepare("INSERT INTO scraper_logs (level, phase, message, created_at) VALUES (?, ?, ?, ?)").run(
      "ok",
      "ai",
      `NVIDIA NIM: ${updatedCount} adet bilinmeyen akış yapay zeka ile başarıyla isimlendirildi ve sınıflandırıldı.`,
      now
    );

    res.json({
      ok: true,
      count: updatedCount,
      resolvedCount: updatedCount,
      message: `${updatedCount} adet akış yapay zeka ile başarıyla isimlendirildi ve kategorize edildi.`,
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
}

export function handleConsoleSeedTurkish(req: Request, res: Response) {
  try {
    const db = getRawDb();
    seedTurkishChannels(db);

    // Also promote any other Turkish channels in the db
    db.prepare(`
      UPDATE autonomous_streams
      SET priority = 90, geo_country = 'TR'
      WHERE (title LIKE '%TRT%' OR title LIKE '%ATV%' OR title LIKE '%KANAL D%' OR title LIKE '%STAR TV%' OR title LIKE '%SHOW TV%' OR title LIKE '%TV8%' OR title LIKE '%SÖZCÜ%' OR title LIKE '%HALK TV%' OR title LIKE '%TELE1%' OR stream_url LIKE '%trt%' OR stream_url LIKE '%duhnet%' OR stream_url LIKE '%turknet%')
      AND priority < 90
    `).run();

    res.json({
      ok: true,
      count: TURKISH_CHANNELS.length,
      seededCount: TURKISH_CHANNELS.length,
      message: `${TURKISH_CHANNELS.length} resmi Türk kanalı başarıyla yüklendi ve listenin en üstüne yerleştirildi.`,
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
}

export function handleConsoleUpdateStream(req: Request, res: Response) {
  try {
    const { id, priority, status, remove } = req.body;
    const result = updateStreamItem({ id, priority, status, remove });
    invalidateApiReadCache();
    res.json(result);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
}

export async function handleConsoleRunEngine(req: Request, res: Response) {
  invalidateApiReadCache();
  try {
    const { task } = req.body;
    if (task === "epg") {
      const result = await syncEpg();
      res.json({ task, result });
      return;
    }
    if (task === "discover") {
      const r = await runDiscovery({ manual: true });
      res.json({ task, result: { enqueued: r.enqueued, inserted: r.inserted, validated: r.validated } });
      return;
    }
    if (task === "worker") {
      const r = await runWorker({ batch: computeDynamicBatchSize("worker", 6) });
      res.json({ task, result: { pages: r.pages, inserted: r.inserted, validated: r.validated } });
      return;
    }
    if (task === "health") {
      const result = await runHealthCheck();
      res.json({ ok: true, task, result, message: result.message });
      return;
    }
    if (task === "media_crawler") {
      const maxPages = Number(req.body.maxPages) || 3;
      const result = await runTurkishMediaCrawler(maxPages);
      res.json({ task, result });
      return;
    }
    if (task === "vod_worker") {
      const batch = Number(req.body.batch) || computeDynamicBatchSize("vod", 4);
      const result = await runVodWorker(batch);
      res.json({ task, result });
      return;
    }
    if (task === "pending_verify") {
      const batch = Number(req.body.batch) || undefined;
      const result = await runPendingVerification(batch, { drainAll: Boolean(req.body?.drainAll) });
      res.json({ ok: true, task, result });
      return;
    }
    if (task === "forum_crawler") {
      const result = await runForumCrawler({
        siteId: typeof req.body?.siteId === "string" ? req.body.siteId : undefined,
        maxSites: Number(req.body?.maxSites) || 4,
      });
      res.json({ task, result });
      return;
    }
    if (task === "tvbro_agent") {
      const result = await runAutonomousTvBroAgent({
        customUrl: typeof req.body?.customUrl === "string" ? req.body.customUrl : undefined,
        siteId: typeof req.body?.siteId === "string" ? req.body.siteId : undefined,
        maxTargets: Number(req.body?.maxTargets) || 2,
      });
      res.json({ task, result });
      return;
    }
    if (task === "core_engine" || task === "master_stream_engine") {
      const maxPages = Number(req.body.maxPages) || 2;
      const crawlRes = await runTurkishMediaCrawler(maxPages, { skipAutoWorker: true });
      const vodRes = await runVodWorker(Math.max(12, maxPages * 6)).catch(() => ({ processed: 0, streamsFound: 0, errors: 0, logs: [] as string[] }));
      const mirrorUrls = [
        "https://filmakinesi.biz/platform/tod",
        "https://filmakinesi.biz/platform/netflix",
        "https://filmakinesi.biz/platform/tv-plus",
        "https://www.dsmartgo.com.tr/",
      ];
      let tvBroCaptured = 0;
      for (const mUrl of mirrorUrls.slice(0, 2)) {
        try {
          const tb = await runAutonomousTvBroAgent({ customUrl: mUrl, maxTargets: 1 });
          tvBroCaptured += tb.verifiedAdmitted || 0;
        } catch {}
      }
      res.json({
        ok: true,
        task: "core_engine",
        filename: "core_stream_engine.py",
        message: `CossTMEngine: ${crawlRes.itemsDiscovered} içerik keşfedildi, ${vodRes.streamsFound + tvBroCaptured} yeni platform/D-Smart/TOD/TV+ akışı doğrulandı.`,
        result: {
          pagesScanned: crawlRes.pagesScanned,
          itemsDiscovered: crawlRes.itemsDiscovered,
          streamsAdded: crawlRes.streamsAdded + vodRes.streamsFound + tvBroCaptured,
        },
      });
      return;
    }
    res.status(400).json({ error: `Geçersiz görev: ${task}` });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
}

export function handleConsoleCoreEngineSource(req: Request, res: Response) {
  try {
    const filePath = path.resolve(process.cwd(), "src/lib/core_stream_engine.py");
    if (!fs.existsSync(filePath)) {
      res.status(404).json({ error: "src/lib/core_stream_engine.py dosyası bulunamadı" });
      return;
    }
    const content = fs.readFileSync(filePath, "utf-8");
    const hash = crypto.createHash("sha256").update(content).digest("hex");
    const stats = fs.statSync(filePath);

    const db = getRawDb();
    const countMatch = (sqlFilter: string, params: string[]): number => {
      try {
        const row = db
          .prepare(`SELECT count(*) as c FROM autonomous_streams WHERE status = 'active' AND (${sqlFilter})`)
          .get(...params) as { c: number } | undefined;
        return Number(row?.c || 0);
      } catch {
        return 0;
      }
    };

    const locations = [
      { name: "src/lib/core_stream_engine.py (CossTMEngine Ana Modülü)", path: "/src/lib/core_stream_engine.py", exists: true },
      { name: "media_crawler.py (Bağımsız Yardımcı Tarayıcı)", path: "/media_crawler.py", exists: fs.existsSync(path.resolve(process.cwd(), "media_crawler.py")) },
    ];

    const platforms = [
      {
        name: "D-Smart Go (Dizi / Film / Canlı)",
        url: "https://www.dsmartgo.com.tr/",
        category: "D-Smart & Açık Ayna",
        activeCount: countMatch("lower(coalesce(platform_brand,'')) = 'd-smart go' OR lower(title || ' ' || coalesce(source,'') || ' ' || coalesce(source_website,'')) LIKE ?", ["%dsmart%"]),
      },
      {
        name: "Digiturk / beIN / TOD",
        url: "https://filmakinesi.biz/platform/tod",
        category: "TOD / Digiturk / Spor",
        activeCount: countMatch("lower(coalesce(platform_brand,'')) = 'tod / bein' OR lower(title || ' ' || coalesce(source,'') || ' ' || coalesce(source_website,'')) LIKE ? OR lower(title) LIKE ?", ["%bein%", "%tod%"]),
      },
      {
        name: "Turkcell TV+ (Sinema / Dizi / Canlı)",
        url: "https://filmakinesi.biz/platform/tv-plus",
        category: "TV+ / Sinema & Dizi",
        activeCount: countMatch("lower(coalesce(platform_brand,'')) = 'turkcell tv+' OR lower(title || ' ' || coalesce(source,'') || ' ' || coalesce(source_website,'')) LIKE ?", ["%tvplus%"]),
      },
      {
        name: "Netflix (Yabancı Dizi & Film)",
        url: "https://filmakinesi.biz/platform/netflix",
        category: "Netflix Açık Ayna",
        activeCount: countMatch("lower(coalesce(platform_brand,'')) = 'netflix' OR lower(title || ' ' || coalesce(category,'') || ' ' || coalesce(source_website,'')) LIKE ?", ["%netflix%"]),
      },
      {
        name: "Gain (Orijinal Dizi / Film)",
        url: "https://filmakinesi.biz/platform/gain",
        category: "Gain & Çerez Kasası",
        activeCount: countMatch("lower(coalesce(platform_brand,'')) = 'gain' OR lower(title || ' ' || coalesce(source,'') || ' ' || coalesce(source_website,'')) LIKE ?", ["%gain%"]),
      },
      {
        name: "BluTV / Max",
        url: "https://filmakinesi.biz/platform/blutv",
        category: "BluTV / Max Türkiye",
        activeCount: countMatch("lower(coalesce(platform_brand,'')) IN ('blutv', 'max / hbo') OR lower(title || ' ' || coalesce(source,'') || ' ' || coalesce(source_website,'')) LIKE ?", ["%blutv%"]),
      },
    ];

    res.json({
      ok: true,
      filename: "core_stream_engine.py",
      sha256: hash,
      sizeBytes: stats.size,
      lineCount: content.split("\n").length,
      locations,
      platforms,
      code: content,
      downloadUrl: "/download/core-stream-engine.py",
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
}

export function handleConsoleResources(req: Request, res: Response) {
  try {
    const data = getResourcesData();
    res.json(data);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
}

export async function handleConsoleAddProxy(req: Request, res: Response) {
  try {
    const { label, template, country } = req.body;
    if (!label || !template) {
      res.status(400).json({ error: "Etiket ve şablon zorunludur" });
      return;
    }
    if (isSelfReferencingProxy(String(template))) {
      res.status(400).json({ error: "Kendine referans veren (self-referencing) CORS tüneli proxy havuzuna eklenemez" });
      return;
    }
    const db = getRawDb();
    const id = crypto.randomUUID();
    db.prepare(`
      INSERT INTO proxies (id, label, template, country, success_count, fail_count, ban_count, active, created_at)
      VALUES (?, ?, ?, ?, 0, 0, 0, 1, ?)
    `).run(id, label, template, country ? country.toUpperCase() : null, new Date().toISOString());
    invalidateProxyCache();
    res.json({ ok: true, id });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
}

export async function handleConsoleTestProxy(req: Request, res: Response) {
  const startTime = Date.now();
  try {
    const { id, testUrl, country } = req.body;
    let template = req.body.template as string | undefined;

    const db = getRawDb();
    if (id && !template) {
      const row = db.prepare("SELECT template, country FROM proxies WHERE id = ?").get(id) as any;
      if (row) {
        template = row.template;
      }
    }

    if (!template) {
      res.status(400).json({ error: "Test edilecek proxy şablonu belirtilmedi" });
      return;
    }

    const target = (testUrl || "https://tv-trt1.medya.trt.com.tr/master_720.m3u8").trim();

    // Resolve URL through proxy template
    let resolvedUrl = template;
    if (template.includes("{url}")) {
      resolvedUrl = template.replace("{url}", encodeURIComponent(target));
    } else if (template.includes("{rawUrl}")) {
      resolvedUrl = template.replace("{rawUrl}", target);
    } else if (!template.startsWith("http://") && !template.startsWith("https://")) {
      resolvedUrl = `http://${template}/${target}`;
    }

    if (resolvedUrl.includes("{country}")) {
      resolvedUrl = resolvedUrl.replace("{country}", (country || "TR").toLowerCase());
    }

    if (resolvedUrl.startsWith("/")) {
      const port = process.env.PORT || 3000;
      resolvedUrl = `http://127.0.0.1:${port}${resolvedUrl}`;
    }

    const abortController = new AbortController();
    const timeout = setTimeout(() => abortController.abort(), 8000);

    const testRes = await fetch(resolvedUrl, {
      method: "GET",
      signal: abortController.signal,
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
        Accept: "*/*",
      },
    });
    clearTimeout(timeout);

    const latencyMs = Date.now() - startTime;
    const corsHeader = testRes.headers.get("access-control-allow-origin");
    const contentType = testRes.headers.get("content-type") || "";
    const isCorsSafe = corsHeader === "*" || Boolean(corsHeader);

    const bodyText = await testRes.text().catch(() => "");
    const preview = bodyText.slice(0, 300);
    const isSuccess = testRes.status >= 200 && testRes.status < 400;

    if (id) {
      if (isSuccess) {
        db.prepare("UPDATE proxies SET success_count = success_count + 1 WHERE id = ?").run(id);
      } else {
        db.prepare("UPDATE proxies SET fail_count = fail_count + 1 WHERE id = ?").run(id);
      }
      invalidateProxyCache();
    }

    res.json({
      ok: true,
      success: isSuccess,
      status: testRes.status,
      statusText: testRes.statusText,
      latencyMs,
      corsAllowed: isCorsSafe,
      corsHeader: corsHeader || "Yok (CORS Kısıtlı)",
      contentType,
      resolvedUrl,
      targetUrl: target,
      preview,
      message: isSuccess
        ? `Proxy bağlantısı başarılı (${latencyMs} ms). ${isCorsSafe ? "CORS başlıkları aktif." : "CORS başlığı tespit edilemedi."}`
        : `Proxy HTTP ${testRes.status} ${testRes.statusText} yanıtı döndü.`,
    });
  } catch (err: any) {
    const latencyMs = Date.now() - startTime;
    res.json({
      ok: true,
      success: false,
      status: 0,
      statusText: "Error",
      latencyMs,
      corsAllowed: false,
      corsHeader: "Yok",
      contentType: "",
      message: `Bağlantı başarısız: ${err.name === "AbortError" ? "Zaman aşımı (8s)" : err.message}`,
    });
  }
}

export async function handleConsoleCreateClient(req: Request, res: Response) {
  try {
    const { name, ips, rate } = req.body;
    if (!name) {
      res.status(400).json({ error: "İstemci adı zorunludur" });
      return;
    }
    const key = generateApiKey();
    const keyHash = await sha256(key);
    const keyPrefix = key.slice(0, 14);
    const ipList = (ips || "").split(/[\s,]+/).map((s: string) => s.trim()).filter(Boolean);

    const db = getRawDb();
    const id = crypto.randomUUID();
    db.prepare(`
      INSERT INTO api_clients (id, name, key_hash, key_prefix, ip_whitelist, rate_limit_per_min, active, request_count, created_at)
      VALUES (?, ?, ?, ?, ?, ?, 1, 0, ?)
    `).run(id, name, keyHash, keyPrefix, JSON.stringify(ipList), rate || 60, new Date().toISOString());

    res.json({ key });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
}

export async function handleConsoleAddWebhook(req: Request, res: Response) {
  try {
    const { name, kind, url, chatId } = req.body;
    const cleanKind = String(kind || "generic").toLowerCase();
    const cleanUrl = String(url || "").trim();
    if (!cleanUrl) {
      res.status(400).json({ error: "Bildirim bağlantısı veya bot token zorunludur." });
      return;
    }
    if (cleanKind !== "telegram" || /^https?:\/\//i.test(cleanUrl)) {
      const safety = isSafeOutboundWebhookUrl(cleanUrl);
      if (!safety.valid) {
        res.status(400).json({ error: safety.reason || "Geçersiz veya güvensiz bildirim URL'si." });
        return;
      }
    }
    const db = getRawDb();
    const id = crypto.randomUUID();
    db.prepare(`
      INSERT INTO webhooks (id, name, kind, url, telegram_chat_id, events, active, created_at)
      VALUES (?, ?, ?, ?, ?, '["stream_down","new_source","run_failed","consortium_report"]', 1, ?)
    `).run(id, name || (cleanKind === "whatsapp" ? "WhatsApp Bildirim" : "Bildirim Kanalı"), cleanKind, cleanUrl, chatId || null, new Date().toISOString());
    res.json({ ok: true, id });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
}

export async function handleConsoleTestWebhook(req: Request, res: Response) {
  try {
    await notify("run_done", "Test bildirimi", "Core Stream Engine bağlantısı başarıyla test edildi.", { forceTest: true });
    res.json({ ok: true });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
}

export function handleConsoleAddEpg(req: Request, res: Response) {
  try {
    const { url } = req.body;
    const db = getRawDb();
    const id = crypto.randomUUID();
    db.prepare(`
      INSERT INTO epg_sources (id, url, active, program_count, created_at)
      VALUES (?, ?, 1, 0, ?)
    `).run(id, url, new Date().toISOString());
    res.json({ ok: true });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
}

export function handleConsoleAddQuery(req: Request, res: Response) {
  try {
    const { engine, query } = req.body;
    const db = getRawDb();
    const id = crypto.randomUUID();
    const cleanEngine =
      !engine || engine === "duckduckgo" || engine === "github" ? "gemini_ai" : engine;
    db.prepare(`
      INSERT OR REPLACE INTO discovery_queries (id, engine, query, active, hit_count, created_at)
      VALUES (?, ?, ?, 1, 0, ?)
    `).run(id, cleanEngine, query, new Date().toISOString());
    res.json({ ok: true });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
}

export function handleConsoleToggleResource(req: Request, res: Response) {
  try {
    const { table, id, active, remove } = req.body;
    const allowed = ["proxies", "api_clients", "webhooks", "epg_sources", "discovery_queries"];
    if (!allowed.includes(table)) {
      res.status(400).json({ error: "Geçersiz kaynak tablosu" });
      return;
    }

    const db = getRawDb();
    if (remove) {
      db.prepare(`DELETE FROM ${table} WHERE id = ?`).run(id);
    } else {
      db.prepare(`UPDATE ${table} SET active = ? WHERE id = ?`).run(active ? 1 : 0, id);
    }
    if (table === "proxies") invalidateProxyCache();
    res.json({ ok: true });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
}

// ----------------------------------------------------
// Backup & DB Status Handlers
// ----------------------------------------------------

export function handleBackupStatus(req: Request, res: Response) {
  try {
    const db = getRawDb();
    const journalMode = getJournalMode();
    const backups = listDatabaseBackups();
    const streamCount = (db.prepare("SELECT count(*) as c FROM autonomous_streams").get() as { c: number }).c;
    const queryCount = (db.prepare("SELECT count(*) as c FROM discovery_queries").get() as { c: number }).c;
    const logCount = (db.prepare("SELECT count(*) as c FROM scraper_logs").get() as { c: number }).c;
    const clientCount = (db.prepare("SELECT count(*) as c FROM api_clients").get() as { c: number }).c;
    const proxyCount = (db.prepare("SELECT count(*) as c FROM proxies").get() as { c: number }).c;

    res.json({
      status: "healthy",
      database: `Local SQLite (${journalMode.toUpperCase()} Mode)`,
      journalMode,
      databasePath: "data/streams.db",
      backupDirectory: "data/backup/",
      backupCount: backups.length,
      backups,
      counts: {
        autonomous_streams: streamCount,
        discovery_queries: queryCount,
        scraper_logs: logCount,
        api_clients: clientCount,
        proxies: proxyCount,
      },
      supabaseDisconnected: true,
      lovableDisconnected: true,
      timestamp: new Date().toISOString(),
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
}

// ----------------------------------------------------
// Verified & Chunked Consumer API (For Receiver Apps)
// ----------------------------------------------------

export async function handleVerifiedFeed(req: Request, res: Response) {
  try {
    const auth = await requireApiAccess(req);
    if (!auth.allowed) {
      res.status(auth.status).json({ error: auth.message });
      return;
    }
    const page = Math.max(1, parseInt(req.query.page as string, 10) || 1);
    const limit = Math.min(250, Math.max(1, parseInt((req.query.limit || req.query.chunk_size) as string, 10) || 50));
    const offset = (page - 1) * limit;

    const category = req.query.category as string | undefined;
    const quality = req.query.quality as string | undefined;
    const type = req.query.type as string | undefined;
    const country = req.query.country as string | undefined;
    const originScope = (req.query.origin_scope as string | undefined)?.toLowerCase();
    const mediaKind = (req.query.media_kind as string | undefined)?.toLowerCase();
    const q = req.query.q as string | undefined;
    const format = ((req.query.format as string) || (req.path.endsWith(".m3u") ? "m3u" : "json")).toLowerCase();
    const proxied = req.query.proxied !== "0"; // default to CORS-proxied for receiver stability

    const db = getRawDb();

    // Base filter for verified, active, working streams:
    // 1. status = 'active'
    // 2. failure_count < 3
    // 3. valid http/https stream_url
    // 4. title not empty or broken
    let whereClause = `
      status = 'active'
      AND failure_count < 3
      AND stream_url IS NOT NULL
      AND length(stream_url) > 10
      AND (stream_url LIKE 'http://%' OR stream_url LIKE 'https://%')
      AND length(title) > 1
    `;
    const params: any[] = [];

    if (category) {
      whereClause += ` AND category = ?`;
      params.push(category);
    }
    if (quality) {
      whereClause += ` AND quality_tier = ?`;
      params.push(quality.toUpperCase());
    }
    if (type) {
      whereClause += ` AND type = ?`;
      params.push(type);
    }
    if (originScope === "yerli" || originScope === "yabanci") {
      whereClause += ` AND lower(coalesce(origin_scope, '')) = ?`;
      params.push(originScope);
    }
    if (mediaKind) {
      whereClause += ` AND lower(coalesce(media_kind, '')) = ?`;
      params.push(mediaKind);
    }
    if (country) {
      whereClause += ` AND geo_country = ?`;
      params.push(country.toUpperCase());
    }
    if (q) {
      whereClause += ` AND (title LIKE ? OR normalized_title LIKE ? OR category LIKE ? OR coalesce(iptv_group, '') LIKE ?)`;
      params.push(`%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`);
    }

    // Total count of verified items matching filter
    const countSql = `SELECT count(*) as total FROM autonomous_streams WHERE ${whereClause}`;
    const totalRow = db.prepare(countSql).get(...params) as { total: number };
    const totalItems = totalRow?.total || 0;
    const totalPages = Math.max(1, Math.ceil(totalItems / limit));

    // Fetch chunk items
    const selectSql = `
      SELECT id, title, type, category, stream_url, poster_image_url, resolution,
             quality_tier, bitrate_kbps, custom_headers, source, response_ms,
             priority, geo_country, origin_scope, media_kind, iptv_group, platform_brand,
             audio_lang, release_year, broadcaster, season_number, episode_number,
             last_checked_at, updated_at
      FROM autonomous_streams
      WHERE ${whereClause}
      ORDER BY priority DESC,
               CASE WHEN geo_country = 'TR' THEN 0 ELSE 1 END,
               CASE WHEN response_ms IS NOT NULL AND response_ms > 0 THEN response_ms ELSE 9999 END ASC,
               updated_at DESC
      LIMIT ? OFFSET ?
    `;

    const rows = db.prepare(selectSql).all(...params, limit, offset) as any[];

    const protocol = req.protocol || "http";
    const host = req.get("host") || "localhost:3000";
    const origin = `${protocol}://${host}`;

    // M3U Output format for receiver players
    if (format === "m3u") {
      const lines = [
        "#EXTM3U",
        `#EXT-X-FEED-META:PAGE=${page},TOTAL_PAGES=${totalPages},CHUNK_SIZE=${limit},TOTAL_ITEMS=${totalItems}`,
      ];

      for (const s of rows) {
        const cleanTitle = (s.title || "Kanal").replace(/"/g, "");
        const groupTitle = String(s.iptv_group || s.category || "Genel").replace(/"/g, "");
        const playbackUrl = proxied ? `${origin}/api/public/v1/stream/${s.id}` : s.stream_url;
        lines.push(
          `#EXTINF:-1 tvg-id="${s.id}" tvg-name="${cleanTitle}" tvg-logo="${s.poster_image_url || ""}" group-title="${groupTitle}",${cleanTitle}`
        );
        lines.push(playbackUrl);
      }

      res.setHeader("Content-Type", "audio/x-mpegurl; charset=utf-8");
      res.setHeader("Content-Disposition", `inline; filename="verified-streams-chunk-${page}.m3u"`);
      res.setHeader("Cache-Control", "public, max-age=30, s-maxage=60");
      res.send(lines.join("\n"));
      return;
    }

    // Standard high-reliability JSON response for receiver applications
    const nextUrl = page < totalPages
      ? `${origin}/api/public/v1/verified-feed?page=${page + 1}&limit=${limit}${category ? `&category=${encodeURIComponent(category)}` : ""}${quality ? `&quality=${encodeURIComponent(quality)}` : ""}${type ? `&type=${encodeURIComponent(type)}` : ""}${country ? `&country=${encodeURIComponent(country)}` : ""}${originScope ? `&origin_scope=${encodeURIComponent(originScope)}` : ""}${mediaKind ? `&media_kind=${encodeURIComponent(mediaKind)}` : ""}`
      : null;

    const prevUrl = page > 1
      ? `${origin}/api/public/v1/verified-feed?page=${page - 1}&limit=${limit}${category ? `&category=${encodeURIComponent(category)}` : ""}${quality ? `&quality=${encodeURIComponent(quality)}` : ""}${type ? `&type=${encodeURIComponent(type)}` : ""}${country ? `&country=${encodeURIComponent(country)}` : ""}${originScope ? `&origin_scope=${encodeURIComponent(originScope)}` : ""}${mediaKind ? `&media_kind=${encodeURIComponent(mediaKind)}` : ""}`
      : null;

    const items = rows.map((r) => {
      const playbackUrl = `${origin}/api/public/v1/stream/${r.id}`;
      const corsProxyUrl = `${origin}/api/public/v1/cors-proxy?url=${encodeURIComponent(r.stream_url)}`;

      return {
        id: r.id,
        title: r.title,
        type: r.type || "live_tv",
        media_kind: r.media_kind || r.type || "live_tv",
        origin_scope: r.origin_scope || "yerli",
        iptv_group: r.iptv_group || r.category || "Genel",
        category: r.category || "Genel",
        platform_brand: r.platform_brand || null,
        broadcaster: r.broadcaster || null,
        audio_lang: r.audio_lang || null,
        release_year: r.release_year || null,
        season_number: r.season_number || null,
        episode_number: r.episode_number || null,
        country: r.geo_country || "TR",
        quality: r.quality_tier || r.resolution || "HD",
        resolution: r.resolution || null,
        bitrate_kbps: r.bitrate_kbps || null,
        latency_ms: r.response_ms || null,
        playback_url: playbackUrl,
        direct_url: r.stream_url,
        cors_proxy_url: corsProxyUrl,
        logo: r.poster_image_url || null,
        is_verified: true,
        health: (r.response_ms && r.response_ms < 500) ? "optimal" : "active",
        status: "active",
        last_verified_at: r.last_checked_at || r.updated_at,
      };
    });

    res.setHeader("Cache-Control", "public, max-age=30, s-maxage=60");
    res.json({
      ok: true,
      service: "Core Stream Engine - Verified Feed API",
      status: "stable",
      generated_at: new Date().toISOString(),
      pagination: {
        total_items: totalItems,
        total_chunks: totalPages,
        current_chunk: page,
        chunk_size: limit,
        has_next_chunk: page < totalPages,
        has_prev_chunk: page > 1,
        next_chunk_url: nextUrl,
        prev_chunk_url: prevUrl,
      },
      filters: {
        category: category || null,
        quality: quality || null,
        type: type || null,
        country: country || null,
        q: q || null,
      },
      streams: items,
    });
  } catch (err: any) {
    res.status(500).json({
      ok: false,
      error: "Verified stream feed query error",
      message: err.message,
    });
  }
}

export async function handleVerifiedFeedChunks(req: Request, res: Response) {
  try {
    const auth = await requireApiAccess(req);
    if (!auth.allowed) {
      res.status(auth.status).json({ error: auth.message });
      return;
    }
    const db = getRawDb();
    const protocol = req.protocol || "http";
    const host = req.get("host") || "localhost:3000";
    const origin = `${protocol}://${host}`;

    const totalVerified = (db.prepare(`
      SELECT count(*) as c FROM autonomous_streams
      WHERE status = 'active'
        AND failure_count < 3
        AND stream_url IS NOT NULL
        AND length(stream_url) > 10
        AND (stream_url LIKE 'http://%' OR stream_url LIKE 'https://%')
        AND length(title) > 1
    `).get() as { c: number }).c;

    const categories = db.prepare(`
      SELECT category, count(*) as count
      FROM autonomous_streams
      WHERE status = 'active' AND failure_count < 3 AND category IS NOT NULL
      GROUP BY category
      ORDER BY count DESC
    `).all() as any[];

    const qualities = db.prepare(`
      SELECT quality_tier, count(*) as count
      FROM autonomous_streams
      WHERE status = 'active' AND failure_count < 3 AND quality_tier IS NOT NULL
      GROUP BY quality_tier
      ORDER BY count DESC
    `).all() as any[];

    const countries = db.prepare(`
      SELECT geo_country, count(*) as count
      FROM autonomous_streams
      WHERE status = 'active' AND failure_count < 3 AND geo_country IS NOT NULL
      GROUP BY geo_country
      ORDER BY count DESC
    `).all() as any[];

    const defaultChunkSize = 50;
    const totalChunks = Math.ceil(totalVerified / defaultChunkSize);

    res.setHeader("Cache-Control", "public, max-age=60, s-maxage=120");
    res.json({
      ok: true,
      service: "Core Stream Engine - Verified Feed Directory",
      total_verified_streams: totalVerified,
      chunk_size_default: defaultChunkSize,
      total_chunks: totalChunks,
      endpoints: {
        feed: `${origin}/api/public/v1/verified-feed?page=1&limit=50`,
        m3u: `${origin}/api/public/v1/verified-feed.m3u?page=1&limit=50`,
      },
      categories: categories.map((c) => ({
        name: c.category,
        count: c.count,
        feed_url: `${origin}/api/public/v1/verified-feed?category=${encodeURIComponent(c.category)}&page=1&limit=50`,
      })),
      qualities: qualities.map((q) => ({
        tier: q.quality_tier,
        count: q.count,
        feed_url: `${origin}/api/public/v1/verified-feed?quality=${encodeURIComponent(q.quality_tier)}&page=1&limit=50`,
      })),
      countries: countries.map((c) => ({
        country: c.geo_country,
        count: c.count,
        feed_url: `${origin}/api/public/v1/verified-feed?country=${encodeURIComponent(c.geo_country)}&page=1&limit=50`,
      })),
    });
  } catch (err: any) {
    res.status(500).json({ ok: false, error: err.message });
  }
}

export async function handleSyncManifest(req: Request, res: Response) {
  try {
    const auth = await requireApiAccess(req);
    if (!auth.allowed) {
      res.status(auth.status).json({ ok: false, error: auth.message });
      return;
    }

    const db = getRawDb();
    const rows = db
      .prepare(
        `SELECT COALESCE(type, 'unknown') as type, status, COUNT(*) as c
         FROM autonomous_streams
         GROUP BY COALESCE(type, 'unknown'), status`
      )
      .all() as Array<{ type: string; status: string; c: number }>;

    const counts = {
      activeTotal: 0,
      live_tv: 0,
      movie: 0,
      series: 0,
      news: 0,
      program: 0,
      radio: 0,
      quarantined: 0,
      inactive: 0,
    };

    for (const r of rows) {
      const n = Number(r.c || 0);
      if (r.status === "active") {
        counts.activeTotal += n;
        if (r.type in counts) {
          (counts as Record<string, number>)[r.type] += n;
        }
      } else if (r.status === "quarantined") {
        counts.quarantined += n;
      } else if (r.status === "inactive" || r.status === "dead") {
        counts.inactive += n;
      }
    }

    const latestRow = db
      .prepare(`SELECT MAX(COALESCE(updated_at, created_at)) as latest FROM autonomous_streams`)
      .get() as { latest?: string } | undefined;

    const protocol = (req.headers["x-forwarded-proto"] as string)?.split(",")[0]?.trim() || req.protocol || "https";
    const host = (req.headers["x-forwarded-host"] as string)?.split(",")[0]?.trim() || req.headers.host || "localhost:3000";
    const origin = `${protocol}://${host}`;

    res.setHeader("Cache-Control", "no-store");
    res.json({
      ok: true,
      schemaVersion: 1,
      serverTime: new Date().toISOString(),
      latestUpdatedAt: latestRow?.latest || null,
      auth: {
        supportedHeaders: ["Authorization: Bearer <API_KEY>", "X-API-Key: <API_KEY>"],
        supportedQuery: "?key=<API_KEY>",
      },
      counts,
      endpoints: {
        manifest: `${origin}/api/public/v1/sync/manifest`,
        fullSync: `${origin}/api/public/v1/sync?status=active&limit=250&offset=0`,
        deltaSyncTemplate: `${origin}/api/public/v1/sync?status=all&updated_after={ISO_TIMESTAMP}&limit=250&offset=0`,
        verifiedFeed: `${origin}/api/public/v1/verified-feed?page=1&limit=250`,
        playlistM3u: `${origin}/api/public/v1/playlist.m3u?unlimited=true`,
        epgXml: `${origin}/api/public/v1/epg.xml`,
        streamProxyTemplate: `${origin}/api/public/v1/stream/{id}`,
      },
    });
  } catch (err: any) {
    res.status(500).json({ ok: false, error: err?.message || "Sync manifest oluşturulamadı" });
  }
}

export async function handleSyncDelta(req: Request, res: Response) {
  try {
    const auth = await requireApiAccess(req);
    if (!auth.allowed) {
      res.status(auth.status).json({ ok: false, error: auth.message });
      return;
    }

    const db = getRawDb();
    const rawUpdatedAfter = String(req.query.updated_after || "").trim();
    const updatedAfter = rawUpdatedAfter && !Number.isNaN(Date.parse(rawUpdatedAfter)) ? new Date(rawUpdatedAfter).toISOString() : "";
    const statusParam = String(req.query.status || (updatedAfter ? "all" : "active")).trim().toLowerCase();
    const typeParam = String(req.query.type || "all").trim().toLowerCase();
    const limit = Math.min(500, Math.max(1, parseInt(String(req.query.limit || "250"), 10) || 250));
    const offset = Math.max(0, parseInt(String(req.query.offset || "0"), 10) || 0);
    const proxied = String(req.query.proxied || "1") !== "0";

    const whereParts: string[] = [];
    const params: Array<string | number> = [];

    if (statusParam === "active") {
      whereParts.push("status = 'active' AND is_active = 1");
    } else if (statusParam === "quarantined" || statusParam === "inactive") {
      whereParts.push("status = ?");
      params.push(statusParam);
    }

    if (typeParam && typeParam !== "all") {
      whereParts.push("type = ?");
      params.push(typeParam);
    }

    if (updatedAfter) {
      whereParts.push("COALESCE(updated_at, created_at) > ?");
      params.push(updatedAfter);
    }

    const whereSql = whereParts.length > 0 ? `WHERE ${whereParts.join(" AND ")}` : "";
    const totalRow = db
      .prepare(`SELECT COUNT(*) as c FROM autonomous_streams ${whereSql}`)
      .get(...params) as { c?: number } | undefined;
    const total = Number(totalRow?.c || 0);

    const rows = db
      .prepare(
        `SELECT id, title, normalized_title, type, category, iptv_group, genres,
                stream_url, poster_image_url, resolution, quality_tier, bitrate_kbps,
                release_year, broadcaster, season_number, episode_number, audio_lang,
                platform_brand, origin_scope, media_kind, geo_country, source,
                source_website, failover_group, custom_headers, status, is_active,
                failure_count, quarantine_reason, last_checked_at, created_at, updated_at
         FROM autonomous_streams
         ${whereSql}
         ORDER BY COALESCE(updated_at, created_at) ASC, id ASC
         LIMIT ? OFFSET ?`
      )
      .all(...params, limit, offset) as any[];

    const protocol = (req.headers["x-forwarded-proto"] as string)?.split(",")[0]?.trim() || req.protocol || "https";
    const host = (req.headers["x-forwarded-host"] as string)?.split(",")[0]?.trim() || req.headers.host || "localhost:3000";
    const origin = `${protocol}://${host}`;

    const hasMore = offset + rows.length < total;
    const nextOffset = hasMore ? offset + rows.length : null;
    const nextParams = new URLSearchParams();
    nextParams.set("status", statusParam);
    if (typeParam && typeParam !== "all") nextParams.set("type", typeParam);
    if (updatedAfter) nextParams.set("updated_after", updatedAfter);
    nextParams.set("limit", String(limit));
    if (nextOffset !== null) nextParams.set("offset", String(nextOffset));
    if (!proxied) nextParams.set("proxied", "0");

    res.setHeader("Cache-Control", "no-store");
    res.json({
      ok: true,
      schemaVersion: 1,
      serverTime: new Date().toISOString(),
      mode: updatedAfter ? "delta" : "full",
      status: statusParam,
      type: typeParam,
      updatedAfter: updatedAfter || null,
      total,
      limit,
      offset,
      returned: rows.length,
      hasMore,
      nextOffset,
      nextUrl: hasMore ? `${origin}/api/public/v1/sync?${nextParams.toString()}` : null,
      items: rows.map((row) => {
        let customHeaders: Record<string, string> = {};
        if (typeof row.custom_headers === "string" && row.custom_headers.trim()) {
          try {
            customHeaders = JSON.parse(row.custom_headers);
          } catch {}
        }
        let genres: string[] = [];
        if (typeof row.genres === "string" && row.genres.trim()) {
          try {
            const parsed = JSON.parse(row.genres);
            if (Array.isArray(parsed)) genres = parsed.map(String);
          } catch {
            genres = row.genres.split(",").map((g: string) => g.trim()).filter(Boolean);
          }
        }
        return {
          id: row.id,
          title: row.title,
          normalized_title: row.normalized_title,
          type: row.type,
          category: row.category,
          iptv_group: row.iptv_group,
          genres,
          stream_url: row.stream_url,
          playback_url: proxied ? `${origin}/api/public/v1/stream/${encodeURIComponent(row.id)}` : row.stream_url,
          poster_image_url: row.poster_image_url,
          resolution: row.resolution,
          quality_tier: row.quality_tier,
          bitrate_kbps: row.bitrate_kbps,
          release_year: row.release_year,
          broadcaster: row.broadcaster,
          season_number: row.season_number,
          episode_number: row.episode_number,
          audio_lang: row.audio_lang,
          platform_brand: row.platform_brand,
          origin_scope: row.origin_scope,
          media_kind: row.media_kind,
          geo_country: row.geo_country,
          source: row.source,
          source_website: row.source_website,
          failover_group: row.failover_group,
          custom_headers: customHeaders,
          status: row.status,
          is_active: Boolean(row.is_active),
          failure_count: Number(row.failure_count || 0),
          quarantine_reason: row.quarantine_reason || null,
          last_checked_at: row.last_checked_at || null,
          updated_at: row.updated_at || row.created_at || null,
        };
      }),
    });
  } catch (err: any) {
    res.status(500).json({ ok: false, error: err?.message || "Sync verisi alınamadı" });
  }
}

export function handleConsoleAutoResolveUnknowns(req: Request, res: Response) {
  try {
    const limit = Math.min(Number(req.body.limit) || 2500, 10000);
    const result = resolveUnknownChannelsInDb(limit);
    res.json({ ok: true, ...result });
  } catch (err: any) {
    res.status(500).json({ ok: false, error: err.message });
  }
}

export async function handleConsoleVodWorker(req: Request, res: Response) {
  try {
    const batch = Math.min(Number(req.body.batch) || 12, 50);
    const result = await runVodWorker(batch);
    invalidateApiReadCache();
    res.json({ ok: true, result });
  } catch (err: any) {
    res.status(500).json({ ok: false, error: err.message });
  }
}

export function handleConsoleVodOverview(req: Request, res: Response) {
  try {
    const forceRefresh = req.query.forceRefresh === "1" || req.query.nocache === "1";
    const cached = getCachedJson("vod_overview", 8_000, forceRefresh);
    if (cached) {
      res.json(cached);
      return;
    }
    const data = getVodOverviewData();
    const movieGenres = getMovieGenreCounts(
      `${PURE_VOD_SQL_CONDITION} AND NOT ((${YESILCAM_SQL_CONDITION}) OR (${TURK_SINEMA_SQL_CONDITION}))`
    );
    const payload = { ok: true, ...data, movieGenres };
    setCachedJson("vod_overview", payload);
    res.json(payload);
  } catch (err: any) {
    res.status(500).json({ ok: false, error: err.message });
  }
}

export function handleConsoleVodStreams(req: Request, res: Response) {
  try {
    const forceRefresh = req.query.forceRefresh === "1" || req.query.nocache === "1";
    const cacheKey = `vod_streams:${req.originalUrl || JSON.stringify(req.query)}`;
    const cached = getCachedJson(cacheKey, 10_000, forceRefresh);
    if (cached) {
      res.json(cached);
      return;
    }

    const db = getRawDb();
    const type = req.query.type as string | undefined;
    const platform = req.query.platform as string | undefined;
    const broadcaster = req.query.broadcaster as string | undefined;
    const sort = (req.query.sort as string | undefined) || "quality";
    const cinemaGroup = req.query.cinemaGroup as string | undefined;
    const seriesScope = req.query.seriesScope as string | undefined;
    const platformBrand = req.query.platformBrand as string | undefined;
    const platformGroup = req.query.platformGroup as string | undefined;
    const originScope = req.query.originScope as string | undefined;
    const audioLang = req.query.audioLang as string | undefined;
    const quality = req.query.quality as string | undefined;
    const genre = req.query.genre as string | undefined;
    const releaseYearRaw = req.query.releaseYear as string | undefined;
    const q = req.query.q as string | undefined;
    const limit = Math.min(Math.max(Number(req.query.limit) || 250, 1), 3000);
    const offset = Math.max(Number(req.query.offset) || 0, 0);

    let whereSql = `WHERE ${PURE_VOD_SQL_CONDITION}`;
    const params: any[] = [];

    if (cinemaGroup === "yesilcam") {
      whereSql += ` AND (${YESILCAM_SQL_CONDITION})`;
    } else if (cinemaGroup === "turk_sinema") {
      whereSql += ` AND (${TURK_SINEMA_SQL_CONDITION})`;
    } else if (cinemaGroup === "all_turkish") {
      whereSql += ` AND ((${YESILCAM_SQL_CONDITION}) OR (${TURK_SINEMA_SQL_CONDITION}))`;
    } else if (cinemaGroup === "non_turkish") {
      whereSql += ` AND NOT ((${YESILCAM_SQL_CONDITION}) OR (${TURK_SINEMA_SQL_CONDITION}))`;
    }

    if (platformGroup === "ulusal_tv") {
      whereSql += ` AND type = 'series' AND (lower(coalesce(platform_brand, '')) = 'ulusal tv' OR NOT (${FOREIGN_SERIES_SQL_CONDITION}))`;
    } else if (seriesScope === "foreign") {
      whereSql += ` AND (${FOREIGN_SERIES_SQL_CONDITION})`;
    } else if (seriesScope === "turkish") {
      whereSql += ` AND type = 'series' AND (lower(coalesce(platform_brand, '')) = 'ulusal tv' OR NOT (${FOREIGN_SERIES_SQL_CONDITION}))`;
    } else if (seriesScope === "platform") {
      whereSql += ` AND ((${TURKISH_PLATFORM_SQL_CONDITION}) OR (${FOREIGN_PLATFORM_SQL_CONDITION}) OR platform_brand IS NOT NULL)`;
    } else if (seriesScope === "platform_and_foreign") {
      whereSql += ` AND ((${FOREIGN_SERIES_SQL_CONDITION}) OR (type = 'movie' AND ((${TURKISH_PLATFORM_SQL_CONDITION}) OR (${FOREIGN_PLATFORM_SQL_CONDITION}) OR lower(coalesce(audio_lang, '')) IN ('dublaj', 'altyazili'))))`;
    }

    if (platformGroup === "yerli_platforms") {
      whereSql += ` AND (${TURKISH_PLATFORM_SQL_CONDITION})`;
    } else if (platformGroup === "yabanci_platforms") {
      whereSql += ` AND (${FOREIGN_PLATFORM_SQL_CONDITION})`;
    }

    if (originScope && originScope !== "all") {
      whereSql += ` AND lower(coalesce(origin_scope, '')) = ?`;
      params.push(originScope.trim().toLowerCase());
    }

    if (platformBrand && platformBrand !== "all") {
      const pb = platformBrand.trim().toLowerCase();
      if (pb === "ulusal tv") {
        whereSql += ` AND (lower(coalesce(platform_brand, '')) = 'ulusal tv' OR (type = 'series' AND lower(coalesce(broadcaster, '')) IN ('trt 1', 'atv', 'kanal d', 'show tv', 'star tv', 'now', 'tv8', 'ddizi', 'trdiziizle')))`;
      } else {
        whereSql += ` AND (lower(coalesce(platform_brand, '')) = ? OR lower(title || ' ' || coalesce(category, '') || ' ' || coalesce(source, '') || ' ' || coalesce(source_website, '')) LIKE ?)`;
        params.push(pb, `%${pb.replace(/\s*\/.*$/, "")}%`);
      }
    }

    if (audioLang && audioLang !== "all") {
      const al = audioLang.trim().toLowerCase();
      if (al === "dublaj") {
        whereSql += ` AND (lower(coalesce(audio_lang, '')) = 'dublaj' OR lower(title) LIKE '%dublaj%' OR lower(coalesce(category, '')) LIKE '%dublaj%')`;
      } else if (al === "altyazili") {
        whereSql += ` AND (lower(coalesce(audio_lang, '')) = 'altyazili' OR lower(title) LIKE '%altyaz%' OR lower(coalesce(category, '')) LIKE '%altyaz%')`;
      } else if (al === "yerli") {
        whereSql += ` AND (lower(coalesce(audio_lang, '')) = 'yerli' OR upper(coalesce(geo_country, '')) = 'TR')`;
      } else if (al === "orijinal") {
        whereSql += ` AND lower(coalesce(audio_lang, '')) = 'orijinal'`;
      }
    }

    if (type && type !== "all") {
      whereSql += ` AND type = ?`;
      params.push(type);
    }

    const buildBroadcasterMatcher = (rawVal: string) => {
      const lower = rawVal.trim().toLowerCase();
      const compact = lower.replace(/\s+/g, "");
      const aliases = new Set<string>([lower, compact]);
      if (lower === "trt 1" || lower === "trt1") {
        aliases.add("trt1");
        aliases.add("trtizle");
        aliases.add("medya.trt");
      } else if (lower === "now") {
        aliases.add("nowtv");
        aliases.add("foxtv");
      } else if (lower === "kanal d") {
        aliases.add("kanald");
        aliases.add("duhnet");
      } else if (lower === "show tv") {
        aliases.add("showtv");
        aliases.add("ciner.com.tr");
      } else if (lower === "star tv") {
        aliases.add("startv");
      } else if (lower === "trdiziizle" || lower === "trdiziİzle") {
        aliases.add("trdizi");
      }
      const likeClauses: string[] = [];
      const likeParams: any[] = [];
      for (const a of aliases) {
        if (!a) continue;
        likeClauses.push(`lower(coalesce(source, '') || ' ' || coalesce(source_website, '') || ' ' || coalesce(stream_url, '')) LIKE ?`);
        likeParams.push(`%${a}%`);
      }
      return {
        sql: `(lower(coalesce(broadcaster, '')) = ? OR lower(coalesce(platform_brand, '')) = ? OR ${likeClauses.join(" OR ")})`,
        sqlParams: [lower, lower, ...likeParams],
      };
    };

    if (platform && platform !== "all") {
      if (platform.trim().toLowerCase() === "ulusal tv") {
        whereSql += ` AND (lower(coalesce(platform_brand, '')) = 'ulusal tv' OR lower(coalesce(broadcaster, '')) IN ('trt 1', 'atv', 'kanal d', 'show tv', 'star tv', 'now', 'tv8', 'ddizi', 'trdiziizle'))`;
      } else {
        const m = buildBroadcasterMatcher(platform);
        whereSql += ` AND ${m.sql}`;
        params.push(...m.sqlParams);
      }
    }
    if (broadcaster && broadcaster !== "all") {
      const m = buildBroadcasterMatcher(broadcaster);
      whereSql += ` AND ${m.sql}`;
      params.push(...m.sqlParams);
    }
    if (quality && quality !== "all") {
      whereSql += ` AND upper(coalesce(quality_tier, '')) = ?`;
      params.push(quality.toUpperCase());
    }
    if (genre && genre !== "all") {
      whereSql += ` AND lower(coalesce(genres, '')) LIKE ?`;
      params.push(`%${genre.trim().toLowerCase()}%`);
    }
    if (releaseYearRaw && /^\d{4}$/.test(releaseYearRaw.trim())) {
      whereSql += ` AND release_year = ?`;
      params.push(parseInt(releaseYearRaw.trim(), 10));
    }
    if (q) {
      whereSql += ` AND (title LIKE ? OR category LIKE ? OR coalesce(genres, '') LIKE ? OR source LIKE ? OR stream_url LIKE ? OR coalesce(broadcaster, '') LIKE ? OR coalesce(platform_brand, '') LIKE ?)`;
      params.push(`%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`);
    }

    const totalRow = db
      .prepare(`SELECT count(*) as c FROM autonomous_streams ${whereSql}`)
      .get(...params) as { c: number } | undefined;
    const total = totalRow?.c || 0;

    let orderBySql = `
        CASE
          WHEN quality_tier IN ('4K', '1080P', 'FHD') OR resolution IN ('1080p', '1920x1080', '1920x804', '4K', '1440p') THEN 0
          WHEN quality_tier IN ('720P', 'HD') OR resolution IN ('720p', '1280x720') THEN 1
          ELSE 2
        END ASC,
        priority DESC,
        updated_at DESC`;

    if (sort === "year_desc") {
      orderBySql = `CASE WHEN release_year IS NULL THEN 1 ELSE 0 END ASC, release_year DESC, updated_at DESC`;
    } else if (sort === "year_asc") {
      orderBySql = `CASE WHEN release_year IS NULL THEN 1 ELSE 0 END ASC, release_year ASC, updated_at DESC`;
    } else if (sort === "episode_asc") {
      orderBySql = `CASE WHEN episode_number IS NULL THEN 1 ELSE 0 END ASC, coalesce(season_number, 1) ASC, episode_number ASC, title ASC`;
    } else if (sort === "latest") {
      orderBySql = `updated_at DESC, priority DESC`;
    }

    const sql = `
      SELECT id, title, type, category, genres, stream_url, poster_image_url, resolution,
             quality_tier, bitrate_kbps, response_ms, source, source_website,
             status, priority, geo_country, release_year, broadcaster, season_number, episode_number,
             audio_lang, platform_brand, origin_scope, media_kind, iptv_group,
             created_at, updated_at
      FROM autonomous_streams
      ${whereSql}
      ORDER BY ${orderBySql}
      LIMIT ? OFFSET ?
    `;

    const streams = db.prepare(sql).all(...params, limit, offset);
    const payload = { ok: true, streams, count: streams.length, total, offset, limit };
    setCachedJson(cacheKey, payload);
    res.json(payload);
  } catch (err: any) {
    res.status(500).json({ ok: false, error: err.message });
  }
}

export function handleConsolePurgeShortsAndTrailers(_req: Request, res: Response) {
  try {
    const result = purgeShortsAndTrailersFromDb();
    invalidateApiReadCache();
    res.json({ ok: true, ...result });
  } catch (err: any) {
    res.status(500).json({ ok: false, error: err.message });
  }
}

export async function handleConsoleVodUpgradeHd(req: Request, res: Response) {
  try {
    const limit = Math.min(Math.max(Number(req.body?.limit) || 20, 1), 60);
    const result = await upgradeLowResVodStreamsInDb(limit);
    res.json({ ok: true, result });
  } catch (err: any) {
    res.status(500).json({ ok: false, error: err.message });
  }
}

export function handleConsoleVodCookiesGet(_req: Request, res: Response) {
  try {
    const summary = getCookieVaultSummary();
    res.json({ ok: true, ...summary });
  } catch (err: any) {
    res.status(500).json({ ok: false, error: err.message });
  }
}

export function handleConsoleVodCookiesImport(req: Request, res: Response) {
  try {
    const rawCookies = typeof req.body?.rawCookies === "string" ? req.body.rawCookies : "";
    if (!rawCookies.trim()) {
      res.status(400).json({ ok: false, error: "Lütfen Netscape veya Cookie-Editor JSON çerez metni girin." });
      return;
    }
    const result = importCookiesToVault(rawCookies);
    if (result.importedCount === 0) {
      res.status(400).json({ ok: false, error: "Geçerli çerez satırı veya JSON kaydı ayrıştırılamadı." });
      return;
    }
    const summary = getCookieVaultSummary();
    res.json({ ok: true, ...result, ...summary });
  } catch (err: any) {
    res.status(500).json({ ok: false, error: err.message });
  }
}

export function handleConsoleVodCookiesDelete(req: Request, res: Response) {
  try {
    const domain = typeof req.query.domain === "string" ? req.query.domain : undefined;
    const removed = deleteCookiesForDomain(domain);
    const summary = getCookieVaultSummary();
    res.json({ ok: true, removed, ...summary });
  } catch (err: any) {
    res.status(500).json({ ok: false, error: err.message });
  }
}

// ----------------------------------------------------
// Tri-Agent AI Consortium Handlers (NVIDIA NIM: Nemotron 3 Ultra 550B + Kimi K3.1 Pro + Qwen 4 35B)
// ----------------------------------------------------

export async function handleConsoleTriResolveStream(req: Request, res: Response) {
  try {
    const { id, stream_url, title, source, apply } = req.body;
    const db = getRawDb();

    let targetStream = {
      id,
      title: title || "",
      stream_url: stream_url || "",
      source: source || "",
      category: "",
    };

    if (id) {
      const row = db.prepare("SELECT id, title, stream_url, category, source FROM autonomous_streams WHERE id = ?").get(id) as any;
      if (row) {
        targetStream = {
          id: row.id,
          title: row.title || "",
          stream_url: row.stream_url || "",
          source: row.source || "",
          category: row.category || "",
        };
      }
    }

    if (!targetStream.stream_url) {
      res.status(400).json({ error: "Akış URL'si veya geçerli akış ID'si gereklidir" });
      return;
    }

    const consensus = await runTriAgentConsortium(targetStream);

    // If apply is requested, save consensus result to database
    if (apply && targetStream.id) {
      db.prepare(`
        UPDATE autonomous_streams
        SET title = ?,
            normalized_title = ?,
            category = ?,
            type = ?,
            quality_tier = ?,
            status = 'active',
            failure_count = 0,
            updated_at = ?
        WHERE id = ?
      `).run(
        consensus.finalTitle,
        consensus.finalTitle.toLowerCase().replace(/[^a-z0-9]/g, ""),
        consensus.finalCategory,
        consensus.finalType,
        consensus.finalQuality,
        new Date().toISOString(),
        targetStream.id
      );
    }

    res.json({ ok: true, consensus });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
}

export async function handleConsoleTriResolveBatch(req: Request, res: Response) {
  try {
    const limit = Math.min(Number(req.body.limit) || 15, 50);
    const result = await batchTriAgentConsortium(limit);
    res.json({ ok: true, result });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
}

// ----------------------------------------------------
// Passive / Eliminated Streams Diagnostic Handlers
// ----------------------------------------------------

export function handleConsolePassiveStreams(req: Request, res: Response) {
  try {
    const db = getRawDb();
    const q = req.query.q as string | undefined;
    const limit = Math.min(Number(req.query.limit) || 100, 500);

    let sql = `
      SELECT id, title, type, category, stream_url, failure_count, status,
             response_ms, source, source_website, geo_country, last_checked_at, updated_at
      FROM autonomous_streams
      WHERE status != 'active' OR failure_count >= 1
    `;
    const params: any[] = [];

    if (q) {
      sql += ` AND (title LIKE ? OR stream_url LIKE ? OR source LIKE ?)`;
      params.push(`%${q}%`, `%${q}%`, `%${q}%`);
    }

    sql += ` ORDER BY failure_count DESC, updated_at DESC LIMIT ?`;
    params.push(limit);

    const passiveStreams = db.prepare(sql).all(...params);
    const counts = db.prepare(`
      SELECT
        COUNT(*) as total_passive,
        SUM(CASE WHEN failure_count >= 3 THEN 1 ELSE 0 END) as hard_failed,
        SUM(CASE WHEN status = 'inactive' THEN 1 ELSE 0 END) as user_disabled
      FROM autonomous_streams
      WHERE status != 'active' OR failure_count >= 1
    `).get() as any;

    res.json({
      ok: true,
      counts: {
        total: counts?.total_passive || 0,
        hardFailed: counts?.hard_failed || 0,
        disabled: counts?.user_disabled || 0,
      },
      streams: passiveStreams,
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
}

export function handleConsoleQuarantineList(req: Request, res: Response) {
  try {
    const db = getRawDb();
    const statusParam = String(req.query.status || "quarantined").trim().toLowerCase();
    const typeParam = String(req.query.type || "all").trim().toLowerCase();
    const reasonParam = String(req.query.reason || "").trim();
    const hideDuplicates = String(req.query.hideDuplicates || "0") === "1";
    const q = String(req.query.q || "").trim();
    const limit = Math.max(10, Math.min(Number(req.query.limit) || 120, 400));
    const offset = Math.max(0, Number(req.query.offset) || 0);

    const statusCountsRows = db
      .prepare(
        `SELECT status, COALESCE(type, 'unknown') as type, COUNT(*) as c
         FROM autonomous_streams
         WHERE status IN ('quarantined', 'inactive', 'dead')
         GROUP BY status, COALESCE(type, 'unknown')`
      )
      .all() as Array<{ status: string; type: string; c: number }>;

    const activeCopyLookupSql = `(
      EXISTS (
        SELECT 1 FROM autonomous_streams a
        WHERE a.type = autonomous_streams.type
          AND a.normalized_title = autonomous_streams.normalized_title
          AND a.status = 'active' AND a.is_active = 1 AND a.id != autonomous_streams.id
      )
      OR COALESCE(autonomous_streams.quarantine_reason, '') LIKE 'Mükerrer%'
    )`;

    const dupMovieCountRow = db
      .prepare(
        `SELECT
           SUM(CASE WHEN ${activeCopyLookupSql} THEN 1 ELSE 0 END) as dup_movies,
           SUM(CASE WHEN NOT ${activeCopyLookupSql} THEN 1 ELSE 0 END) as real_movies
         FROM autonomous_streams
         WHERE type = 'movie' AND status IN ('quarantined', 'inactive', 'dead')`
      )
      .get() as { dup_movies?: number; real_movies?: number } | undefined;

    const makeEmptyBucket = () => ({
      total: 0,
      live_tv: 0,
      movie: 0,
      series: 0,
      news: 0,
      program: 0,
      radio: 0,
      other: 0,
    });
    const byStatus: Record<string, ReturnType<typeof makeEmptyBucket>> = {
      quarantined: makeEmptyBucket(),
      inactive: makeEmptyBucket(),
      dead: makeEmptyBucket(),
      all: makeEmptyBucket(),
    };
    for (const r of statusCountsRows) {
      const st = r.status;
      const cnt = Number(r.c || 0);
      const t = r.type === "live_tv" || r.type === "movie" || r.type === "series" || r.type === "news" || r.type === "program" || r.type === "radio"
        ? r.type
        : "other";
      if (byStatus[st]) {
        byStatus[st].total += cnt;
        byStatus[st][t] += cnt;
      }
      byStatus.all.total += cnt;
      byStatus.all[t] += cnt;
    }

    const whereParts: string[] = [];
    const params: Array<string | number> = [];

    if (statusParam === "quarantined" || statusParam === "inactive" || statusParam === "dead") {
      whereParts.push("status = ?");
      params.push(statusParam);
    } else {
      whereParts.push("status IN ('quarantined', 'inactive', 'dead')");
    }

    if (typeParam === "program_radio") {
      whereParts.push("type IN ('program', 'radio')");
    } else if (typeParam && typeParam !== "all") {
      whereParts.push("type = ?");
      params.push(typeParam);
    }

    if (hideDuplicates) {
      whereParts.push(`NOT ${activeCopyLookupSql}`);
    }

    if (reasonParam === "__none__") {
      whereParts.push("(quarantine_reason IS NULL OR trim(quarantine_reason) = '')");
    } else if (reasonParam) {
      whereParts.push("quarantine_reason = ?");
      params.push(reasonParam);
    }

    if (q) {
      whereParts.push("(title LIKE ? OR stream_url LIKE ? OR source LIKE ? OR COALESCE(category, '') LIKE ? OR COALESCE(quarantine_reason, '') LIKE ?)");
      const like = `%${q}%`;
      params.push(like, like, like, like, like);
    }

    const whereSql = whereParts.length > 0 ? `WHERE ${whereParts.join(" AND ")}` : "";

    const totalRow = db
      .prepare(`SELECT COUNT(*) as c FROM autonomous_streams ${whereSql}`)
      .get(...params) as { c?: number };

    const items = db
      .prepare(
        `SELECT id, title, type, category, stream_url, poster_image_url, resolution, quality_tier,
                bitrate_kbps, response_ms, status, failure_count, source, source_website,
                geo_country, quarantine_reason, quarantined_at, first_failed_at, last_checked_at,
                updated_at, custom_headers,
                CASE WHEN ${activeCopyLookupSql} THEN 1 ELSE 0 END as has_active_copy
         FROM autonomous_streams
         ${whereSql}
         ORDER BY
           CASE WHEN status = 'quarantined' THEN 0 WHEN status = 'dead' THEN 1 ELSE 2 END,
           CASE WHEN ${activeCopyLookupSql} THEN 1 ELSE 0 END,
           COALESCE(quarantined_at, updated_at, last_checked_at) DESC
         LIMIT ? OFFSET ?`
      )
      .all(...params, limit, offset) as any[];

    const reasonStatusSql =
      statusParam === "quarantined" || statusParam === "inactive" || statusParam === "dead"
        ? `WHERE status = ?`
        : `WHERE status IN ('quarantined', 'inactive', 'dead')`;
    const reasonParams =
      statusParam === "quarantined" || statusParam === "inactive" || statusParam === "dead"
        ? [statusParam]
        : [];
    const topReasons = db
      .prepare(
        `SELECT CASE WHEN quarantine_reason IS NULL OR trim(quarantine_reason) = '' THEN '__none__' ELSE quarantine_reason END as reason,
                COUNT(*) as count
         FROM autonomous_streams
         ${reasonStatusSql}
         GROUP BY reason
         ORDER BY count DESC
         LIMIT 20`
      )
      .all(...reasonParams) as Array<{ reason: string; count: number }>;

    res.json({
      ok: true,
      total: Number(totalRow?.c || 0),
      limit,
      offset,
      byStatus,
      movieSummary: {
        duplicateBackups: Number(dupMovieCountRow?.dup_movies || 0),
        realMissing: Number(dupMovieCountRow?.real_movies || 0),
      },
      topReasons,
      items: items.map((row) => {
        let customHeaders: Record<string, string> = {};
        if (typeof row.custom_headers === "string" && row.custom_headers.trim()) {
          try {
            customHeaders = JSON.parse(row.custom_headers);
          } catch {}
        }
        return { ...row, has_active_copy: Boolean(row.has_active_copy), custom_headers: customHeaders };
      }),
    });
  } catch (err: any) {
    res.status(500).json({ ok: false, error: err?.message || "Karantina listesi alınamadı" });
  }
}

export function handleConsoleRevivePassiveStream(req: Request, res: Response) {
  try {
    const { id, all } = req.body;
    const db = getRawDb();
    const nowIso = new Date().toISOString();

    if (all) {
      const info = db.prepare(`
        UPDATE autonomous_streams
        SET status = 'active', failure_count = 0, updated_at = ?
        WHERE status != 'active' OR failure_count >= 1
      `).run(nowIso);
      res.json({ ok: true, revivedCount: info.changes });
      return;
    }

    if (!id) {
      res.status(400).json({ error: "Akış ID'si belirtilmelidir" });
      return;
    }

    db.prepare(`
      UPDATE autonomous_streams
      SET status = 'active', failure_count = 0, updated_at = ?
      WHERE id = ?
    `).run(nowIso, id);

    res.json({ ok: true });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
}

export function handleConsolePurgePassiveStreams(req: Request, res: Response) {
  try {
    const { id, allHardFailed } = req.body;
    const db = getRawDb();

    if (allHardFailed) {
      const info = db
        .prepare(
          `UPDATE autonomous_streams
           SET status = 'inactive',
               is_active = 0,
               quarantine_reason = '3+ başarısız kontrol [Nomos Kalkanı: Toplu silme engellendi, pasife alındı]',
               updated_at = ?
           WHERE failure_count >= 3 AND status != 'inactive'`
        )
        .run(new Date().toISOString());
      res.json({ ok: true, purgedCount: info.changes, softDisabled: true });
      return;
    }

    if (!id) {
      res.status(400).json({ error: "Akış ID'si belirtilmelidir" });
      return;
    }

    db.prepare("DELETE FROM autonomous_streams WHERE id = ?").run(id);
    res.json({ ok: true });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
}

// ----------------------------------------------------
// Master API Key Generator (Unlimited Streams Access)
// ----------------------------------------------------

export async function handleConsoleCreateMasterKey(req: Request, res: Response) {
  try {
    const { name } = req.body;
    const masterName = name || "Sınırsız Master API Anahtarı (9.200+ Yayın)";
    const key = `cse_master_${crypto.randomUUID().replace(/-/g, "")}`;
    const keyHash = await sha256(key);
    const keyPrefix = key.slice(0, 18);

    const db = getRawDb();
    const id = crypto.randomUUID();
    db.prepare(`
      INSERT INTO api_clients (id, name, key_hash, key_prefix, ip_whitelist, rate_limit_per_min, active, request_count, created_at)
      VALUES (?, ?, ?, ?, '[]', 999999, 1, 0, ?)
    `).run(id, masterName, keyHash, keyPrefix, new Date().toISOString());

    res.json({
      ok: true,
      key,
      name: masterName,
      rate_limit: "Sınırsız (Limitsiz)",
      endpoints: {
        allStreams: `/api/public/v1/streams?unlimited=true&key=${key}`,
        masterM3u: `/api/public/v1/playlist.m3u?unlimited=true&download=1&key=${key}`,
        verifiedFeed: `/api/public/v1/verified-feed?limit=all&key=${key}`,
      },
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
}

// ----------------------------------------------------
// GitHub Sync, Archive Export & Push Handlers
// ----------------------------------------------------

const EXCLUDED_ARCHIVE_DIRS = new Set([
  "node_modules",
  "dist",
  ".git",
  ".aistudio",
  "tmp",
  "__pycache__",
]);

function shouldIncludeInExport(srcPath: string, rootDir: string): boolean {
  const rel = path.relative(rootDir, srcPath).replace(/\\/g, "/");
  if (!rel || rel === ".") return true;
  const parts = rel.split("/");
  if (parts.some((p) => EXCLUDED_ARCHIVE_DIRS.has(p))) return false;
  const base = parts[parts.length - 1];
  if (base === ".env" || base.startsWith(".env.") && base !== ".env.example") return false;
  if (/\.db(-wal|-shm|-journal)?$/i.test(base)) return false;
  if (rel === "public/core-stream-engine-latest.zip" || base.endsWith(".bundle")) return false;
  return true;
}

function stageCleanGitRepo(tempDir: string, rootDir: string): void {
  fs.cpSync(rootDir, tempDir, {
    recursive: true,
    filter: (src) => shouldIncludeInExport(src, rootDir),
  });
  execFileSync("git", ["init", "-b", "main"], { cwd: tempDir, encoding: "utf-8" });
  execFileSync("git", ["config", "user.name", "Core Stream Engine"], { cwd: tempDir, encoding: "utf-8" });
  execFileSync("git", ["config", "user.email", "engine@corestream.local"], { cwd: tempDir, encoding: "utf-8" });
  execFileSync("git", ["add", "-A"], { cwd: tempDir, encoding: "utf-8" });
  execFileSync("git", ["commit", "-m", "Core Stream Engine full sync"], { cwd: tempDir, encoding: "utf-8" });
}

export async function handleConsoleGithubStatus(_req: Request, res: Response) {
  try {
    const rootDir = process.cwd();
    const remoteUrl = "https://github.com/infometaelektronik-oss/Stream-Core-Engine-v2";
    const hasGit = fs.existsSync(path.join(rootDir, ".git"));

    if (hasGit) {
      const lastCommit = execFileSync("git", ["log", "-1", "--pretty=format:%h - %s (%ci)"], { encoding: "utf-8" }).trim();
      const branch = execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], { encoding: "utf-8" }).trim();
      const status = execFileSync("git", ["status", "--short"], { encoding: "utf-8" }).trim();

      res.json({
        ok: true,
        gitInitialized: true,
        repo: "infometaelektronik-oss/Stream-Core-Engine-v2",
        remoteUrl,
        branch,
        lastCommit,
        hasUncommittedChanges: status.length > 0,
        uncommittedStatus: status || "Tüm değişiklikler commit edildi (Temiz ağaç).",
        exportBundleUrl: "/core-stream-engine.bundle",
        exportZipUrl: "/core-stream-engine-latest.zip",
      });
      return;
    }

    res.json({
      ok: true,
      gitInitialized: false,
      repo: "infometaelektronik-oss/Stream-Core-Engine-v2",
      remoteUrl,
      branch: "main",
      lastCommit: "Yerel Çalışma Kopyası (Senkronizasyona Hazır)",
      hasUncommittedChanges: true,
      uncommittedStatus: "Güncel kaynak kodlar hazır (PAT ile Push veya canlı Zip/Bundle indirme aktif).",
      exportBundleUrl: "/core-stream-engine.bundle",
      exportZipUrl: "/core-stream-engine-latest.zip",
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
}

export function redactSecret(text: string, secret: string): string {
  if (!text || !secret) return text;
  return text.split(secret).join("***");
}

export async function handleConsoleGithubPush(req: Request, res: Response) {
  let cleanToken = "";
  let askpassPath = "";
  let tempStageDir = "";
  try {
    const token = req.body?.token || process.env.GITHUB_TOKEN;
    if (!token || typeof token !== "string") {
      res.status(400).json({
        ok: false,
        error: "GitHub Personal Access Token (PAT) gereklidir. Lütfen repo yazma izinli (Contents: Read and write) GitHub token'ınızı girin.",
      });
      return;
    }

    cleanToken = token.trim();
    if (!cleanToken) {
      res.status(400).json({
        ok: false,
        error: "GitHub Personal Access Token (PAT) geçerli değil.",
      });
      return;
    }

    askpassPath = path.join(os.tmpdir(), `cse-askpass-${crypto.randomUUID()}.sh`);
    fs.writeFileSync(
      askpassPath,
      '#!/bin/sh\ncase "$1" in\n  *Username*) echo "x-access-token" ;;\n  *) printf "%s\\n" "$CSE_GH_TOKEN" ;;\nesac\n',
      { mode: 0o700 }
    );

    const rootDir = process.cwd();
    const hasGit = fs.existsSync(path.join(rootDir, ".git"));
    let pushCwd = rootDir;

    if (!hasGit) {
      tempStageDir = fs.mkdtempSync(path.join(os.tmpdir(), "cse-gh-push-"));
      stageCleanGitRepo(tempStageDir, rootDir);
      pushCwd = tempStageDir;
    }

    const pushOutput = execFileSync(
      "git",
      ["push", "https://github.com/infometaelektronik-oss/Stream-Core-Engine-v2.git", "HEAD:main"],
      {
        cwd: pushCwd,
        encoding: "utf-8",
        timeout: 45000,
        env: {
          ...process.env,
          GIT_ASKPASS: askpassPath,
          GIT_TERMINAL_PROMPT: "0",
          CSE_GH_TOKEN: cleanToken,
        },
      }
    );

    res.json({
      ok: true,
      message: "Tüm güncel kodlar ve motor dosyaları GitHub deposuna başarıyla yüklendi!",
      output: redactSecret(pushOutput || "", cleanToken),
    });
  } catch (err: any) {
    const rawMsg = err?.message ? String(err.message) : "Bilinmeyen GitHub hatası";
    const rawOut = err?.stdout?.toString?.() || err?.stderr?.toString?.() || "";
    res.status(500).json({
      ok: false,
      error: `GitHub Push Hatası: ${redactSecret(rawMsg, cleanToken)}`,
      output: redactSecret(rawOut, cleanToken),
    });
  } finally {
    if (askpassPath) {
      try {
        fs.unlinkSync(askpassPath);
      } catch {}
    }
    if (tempStageDir) {
      try {
        fs.rmSync(tempStageDir, { recursive: true, force: true });
      } catch {}
    }
  }
}

export async function handleDownloadSourceZip(_req: Request, res: Response) {
  const zipPath = path.join(os.tmpdir(), `core-stream-engine-${crypto.randomUUID()}.zip`);
  try {
    const rootDir = process.cwd();
    const pyScript = `
import os, sys, zipfile
root = sys.argv[1]
out_zip = sys.argv[2]
excl_dirs = {"node_modules", "dist", ".git", ".aistudio", "tmp", "__pycache__"}
with zipfile.ZipFile(out_zip, "w", compression=zipfile.ZIP_DEFLATED) as zf:
    for cur, dirs, files in os.walk(root):
        dirs[:] = [d for d in dirs if d not in excl_dirs]
        for fn in files:
            full = os.path.join(cur, fn)
            rel = os.path.relpath(full, root).replace("\\\\", "/")
            if fn == ".env" or (fn.startswith(".env.") and fn != ".env.example"):
                continue
            if fn.endswith((".db", ".db-wal", ".db-shm", ".db-journal", ".bundle")):
                continue
            if rel == "public/core-stream-engine-latest.zip":
                continue
            zf.write(full, rel)
`;
    execFileSync("python3", ["-c", pyScript, rootDir, zipPath], { timeout: 30000 });
    res.download(zipPath, "core-stream-engine-latest.zip", () => {
      try {
        fs.unlinkSync(zipPath);
      } catch {}
    });
  } catch (err: any) {
    try {
      if (fs.existsSync(zipPath)) fs.unlinkSync(zipPath);
    } catch {}
    res.status(500).json({ ok: false, error: err?.message || "Zip arşivi oluşturulamadı" });
  }
}

export async function handleDownloadGitBundle(_req: Request, res: Response) {
  let tempDir = "";
  const bundlePath = path.join(os.tmpdir(), `core-stream-engine-${crypto.randomUUID()}.bundle`);
  try {
    const rootDir = process.cwd();
    const hasGit = fs.existsSync(path.join(rootDir, ".git"));
    let repoDir = rootDir;

    if (!hasGit) {
      tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "cse-bundle-"));
      stageCleanGitRepo(tempDir, rootDir);
      repoDir = tempDir;
    }

    execFileSync("git", ["bundle", "create", bundlePath, "--all"], {
      cwd: repoDir,
      timeout: 30000,
    });

    res.download(bundlePath, "core-stream-engine.bundle", () => {
      try {
        fs.unlinkSync(bundlePath);
      } catch {}
      if (tempDir) {
        try {
          fs.rmSync(tempDir, { recursive: true, force: true });
        } catch {}
      }
    });
  } catch (err: any) {
    try {
      if (fs.existsSync(bundlePath)) fs.unlinkSync(bundlePath);
    } catch {}
    if (tempDir) {
      try {
        fs.rmSync(tempDir, { recursive: true, force: true });
      } catch {}
    }
    res.status(500).json({ ok: false, error: err?.message || "Git bundle oluşturulamadı" });
  }
}

// ----------------------------------------------------
// Crawl Queue Inspector & NVIDIA NIM AI Endpoints
// ----------------------------------------------------

export function handleConsoleJobs(req: Request, res: Response) {
  try {
    const db = getRawDb();
    const statusFilter = req.query.status as string | undefined;
    const limit = Math.min(Number(req.query.limit) || 120, 400);

    let sql = `
      SELECT id, url, referer, depth, status, attempts, error, locked_at, finished_at, created_at
      FROM crawl_jobs
    `;
    const params: any[] = [];
    if (statusFilter && statusFilter !== "all") {
      sql += ` WHERE status = ?`;
      params.push(statusFilter);
    }
    sql += ` ORDER BY CASE WHEN status = 'running' THEN 0 WHEN status = 'queued' THEN 1 ELSE 2 END, created_at DESC LIMIT ?`;
    params.push(limit);

    const jobs = db.prepare(sql).all(...params);
    const countsRows = db.prepare(`SELECT status, count(*) as c FROM crawl_jobs GROUP BY status`).all() as Array<{ status: string; c: number }>;
    const counts: Record<string, number> = { queued: 0, running: 0, done: 0, failed: 0, skipped: 0, dead: 0 };
    for (const r of countsRows) {
      counts[r.status] = r.c;
    }

    res.json({ ok: true, counts, jobs });
  } catch (err: any) {
    console.error("[ConsoleJobs] Error:", err?.message || err);
    res.status(500).json({ ok: false, error: err?.message || "Kuyruk işleri alınamadı" });
  }
}

export function handleConsoleAiStatus(_req: Request, res: Response) {
  try {
    const status = getAiEngineStatus();
    res.json({ ok: true, ...status });
  } catch (err: any) {
    res.status(500).json({ ok: false, error: err.message });
  }
}

export async function handleConsoleAiNimSmokeCheck(req: Request, res: Response) {
  try {
    const runChatProbe = req.query.chat !== "0";
    const result = await runNvidiaNimSmokeCheck({ runChatProbe });
    res.json({ ok: true, ...result });
  } catch (err: any) {
    res.status(500).json({ ok: false, error: err?.message || "NVIDIA NIM smoke-check çalıştırılamadı." });
  }
}

export async function handleConsoleAiGenerateQueries(req: Request, res: Response) {
  try {
    const db = getRawDb();
    const focus = (req.body?.focus || "all") as "all" | "live_tv" | "movies" | "series";
    const count = Math.min(Math.max(Number(req.body?.count) || 5, 1), 10);

    const existingRows = db
      .prepare("SELECT query FROM discovery_queries ORDER BY created_at DESC LIMIT 30")
      .all() as Array<{ query: string }>;

    const generated = await generateAutonomousDiscoveryQueries({
      existingQueries: existingRows.map((r) => r.query),
      focus,
      count,
    });

    const insert = db.prepare(`
      INSERT OR IGNORE INTO discovery_queries (id, engine, query, active, hit_count, created_at)
      VALUES (?, ?, ?, 1, 0, ?)
    `);
    const nowIso = new Date().toISOString();
    let inserted = 0;

    for (const item of generated) {
      const info = insert.run(crypto.randomUUID(), item.engine, item.query, nowIso);
      if (info.changes > 0) inserted++;
    }

    db.prepare(`
      INSERT INTO scraper_logs (level, phase, message, created_at)
      VALUES ('ok', 'nvidia_nim', ?, ?)
    `).run(`NVIDIA NIM: ${generated.length} otonom keşif sorgusu üretildi (${inserted} yeni eklendi).`, nowIso);

    res.json({
      ok: true,
      model: "nvidia/nemotron-3.5-lightning-30b-a3b",
      generated,
      inserted,
    });
  } catch (err: any) {
    const msg = String(err?.message || "");
    const isConfigErr = msg.includes("NVIDIA_API_KEY");
    const isQuotaErr = /429|RESOURCE_EXHAUSTED|kota|hız sınırı/i.test(msg);
    res.status(isConfigErr ? 400 : isQuotaErr ? 429 : 502).json({
      ok: false,
      model: "nvidia/nemotron-3.5-lightning-30b-a3b",
      error: msg || "NVIDIA NIM sorgu üretimi başarısız oldu.",
    });
  }
}

export async function handleConsoleConsortiumReport(_req: Request, res: Response) {
  try {
    const report = await runFullSystemConsortiumAudit({ repair: false });
    res.json({ ok: true, report });
  } catch (err: any) {
    res.status(500).json({ ok: false, error: err?.message || "Konsorsiyum raporu alınamadı." });
  }
}

export async function handleConsoleConsortiumAudit(req: Request, res: Response) {
  try {
    const repair = req.body?.repair !== false;
    const report = await runFullSystemConsortiumAudit({ repair });
    res.json({ ok: true, report });
  } catch (err: any) {
    res.status(500).json({ ok: false, error: err?.message || "Konsorsiyum tam sistem denetimi başarısız." });
  }
}

export async function handleConsoleConsortiumWhatsapp(_req: Request, res: Response) {
  try {
    const db = getRawDb();
    const waHooks = db
      .prepare("SELECT id FROM webhooks WHERE kind = 'whatsapp' AND active = 1")
      .all() as Array<{ id: string }>;
    if (!waHooks.length) {
      res.status(400).json({
        ok: false,
        error: "Aktif WhatsApp bildirim bağlantısı bulunamadı. Ayarlar > Bildirimler sekmesinden WhatsApp linkinizi ekleyin.",
      });
      return;
    }

    const report = await runFullSystemConsortiumAudit({ repair: false });
    const dispatch = await notify(
      "consortium_report",
      "Core Stream Engine — 3 AI Konsorsiyumu Raporu",
      report.summaryText,
      { forceTest: true, onlyKind: "whatsapp" }
    );

    res.json({
      ok: true,
      sent: dispatch.sent,
      failed: dispatch.failed,
      message:
        dispatch.sent > 0
          ? `Geniş özet raporu ${dispatch.sent} WhatsApp kanalına başarıyla iletildi.`
          : "WhatsApp bağlantısına istek gönderildi ancak yanıt başarısız oldu (bağlantıyı kontrol edin).",
    });
  } catch (err: any) {
    res.status(500).json({ ok: false, error: err?.message || "WhatsApp raporu gönderilemedi." });
  }
}

function resolveRequestOrigin(req: Request): string {
  const protoHeader = (req.headers["x-forwarded-proto"] as string) || req.protocol || "https";
  const proto = protoHeader.split(",")[0].trim() || "https";
  const host = (req.headers["x-forwarded-host"] as string) || req.get("host") || "localhost:3000";
  return `${proto}://${host.split(",")[0].trim()}`;
}

function getCronTokenFromDb(): string {
  const db = getRawDb();
  const row = db.prepare("SELECT value FROM engine_settings WHERE key = 'cron_token'").get() as
    | { value?: string }
    | undefined;
  return row?.value || "";
}

export function handleConsoleAutonomousStatus(req: Request, res: Response) {
  try {
    const status = getActiveSchedulerStatus();
    const cronToken = getCronTokenFromDb();
    const origin = resolveRequestOrigin(req);
    const encToken = encodeURIComponent(cronToken);

    res.json({
      ok: true,
      ...status,
      cronToken,
      hooks: {
        autonomous24x7Url: `${origin}/api/public/hooks/engine-autonomous?token=${encToken}`,
        vodOnlyUrl: `${origin}/api/public/hooks/engine-vod?token=${encToken}`,
        discoverUrl: `${origin}/api/public/hooks/engine-discover?token=${encToken}`,
        workerUrl: `${origin}/api/public/hooks/engine-worker?token=${encToken}`,
      },
    });
  } catch (err: any) {
    res.status(500).json({ ok: false, error: err?.message || "Otonom durum alınamadı." });
  }
}

export function handleConsoleAutonomousConfig(req: Request, res: Response) {
  try {
    const body = req.body || {};
    const updated = updateAutonomousVodConfig({
      enabled: typeof body.enabled === "boolean" ? body.enabled : undefined,
      profile: body.profile,
      vodWorkerIntervalSec: body.vodWorkerIntervalSec,
      vodCrawlerIntervalMin: body.vodCrawlerIntervalMin,
      crawlerMaxPages: body.crawlerMaxPages,
      workerBatchSize: body.workerBatchSize,
      verifyPendingAfterCrawl:
        typeof body.verifyPendingAfterCrawl === "boolean" ? body.verifyPendingAfterCrawl : undefined,
    });
    res.json({
      ok: true,
      config: updated,
      status: getActiveSchedulerStatus(),
    });
  } catch (err: any) {
    res.status(400).json({ ok: false, error: err?.message || "Otonom ayarlar kaydedilemedi." });
  }
}

export async function handleConsoleAutonomousRunNow(req: Request, res: Response) {
  try {
    const body = req.body || {};
    const result = await runFullAutonomousVodCycle({
      source: "manual",
      maxPages: Number(body.maxPages) || undefined,
      batchSize: Number(body.batchSize) || undefined,
      forceCrawler: true,
    });
    res.json({
      ok: true,
      result,
      status: getActiveSchedulerStatus(),
    });
  } catch (err: any) {
    res.status(500).json({ ok: false, error: err?.message || "Otonom Film & Dizi turu başlatılamadı." });
  }
}

// ----------------------------------------------------
// Multi-AI Role Assignment, Zero-Wait Pending Gate,
// IPTV Forum Pool & Embedded TV-Bro Playwright Agent
// ----------------------------------------------------

export function handleConsoleAiRolesGet(_req: Request, res: Response) {
  try {
    const state = getMultiAiRoleDashboardState();
    res.json({ ok: true, ...state });
  } catch (err: any) {
    res.status(500).json({ ok: false, error: err?.message || "Rol yapılandırması alınamadı." });
  }
}

export function handleConsoleAiRolesSave(req: Request, res: Response) {
  try {
    const body = req.body || {};
    const updates = body.roles || body;
    if (!updates || typeof updates !== "object") {
      res.status(400).json({ ok: false, error: "Geçersiz rol güncelleme verisi." });
      return;
    }
    saveAiRoleConfig(updates);
    const state = getMultiAiRoleDashboardState();
    res.json({ ok: true, ...state });
  } catch (err: any) {
    res.status(400).json({ ok: false, error: err?.message || "Rol ayarları kaydedilemedi." });
  }
}

export async function handleConsoleAiProcessPending(req: Request, res: Response) {
  try {
    const drainAll = Boolean(req.body?.drainAll);
    const requestedBatch = Number(req.body?.batch);
    const batch = drainAll
      ? Math.min(Math.max(requestedBatch || 150, 60), 250)
      : Math.min(Math.max(requestedBatch || 60, 10), 250);

    const startedMs = Date.now();
    const aggregate = {
      checked: 0,
      activated: 0,
      markedDead: 0,
      deferred: 0,
      remainingPending: 0,
      providersUsed: [] as string[],
    };
    const providers = new Set<string>();

    const maxRounds = drainAll ? 2 : 1;
    for (let round = 0; round < maxRounds; round++) {
      const step = await runPendingVerification(batch, { drainAll });
      aggregate.checked += step.checked;
      aggregate.activated += step.activated;
      aggregate.markedDead += step.markedDead;
      aggregate.deferred = 0;
      aggregate.remainingPending = step.remainingPending;
      for (const p of step.providersUsed || []) providers.add(p);
      if (!drainAll || step.remainingPending === 0 || step.checked === 0 || Date.now() - startedMs > 18_000) {
        break;
      }
    }

    aggregate.providersUsed = Array.from(providers);

    const db = getRawDb();
    const pendingRow = db.prepare("SELECT count(*) as c FROM autonomous_streams WHERE status = 'pending'").get() as { c: number };
    const queuedRow = db.prepare("SELECT count(*) as c FROM crawl_jobs WHERE status = 'queued'").get() as { c: number };
    aggregate.remainingPending = Number(pendingRow?.c || 0);

    res.json({
      ok: true,
      summary: aggregate,
      remainingPending: aggregate.remainingPending,
      remainingQueued: Number(queuedRow?.c || 0),
      providersUsed: aggregate.providersUsed,
    });
  } catch (err: any) {
    res.status(500).json({ ok: false, error: err?.message || "Bekleyen doğrulama başarısız oldu." });
  }
}

export function handleConsolePoolSitesList(req: Request, res: Response) {
  try {
    const kind = typeof req.query.kind === "string" && req.query.kind !== "all" ? [req.query.kind] : undefined;
    const sites = listPoolSites({ kinds: kind });
    res.json({ ok: true, sites });
  } catch (err: any) {
    res.status(500).json({ ok: false, error: err?.message || "Havuz siteleri yüklenemedi." });
  }
}

export function handleConsolePoolSitesAdd(req: Request, res: Response) {
  try {
    const { url, label, kind } = req.body || {};
    const result = addPoolSite({ url, label, kind });
    if (!result.ok) {
      res.status(400).json({ ok: false, error: result.error });
      return;
    }
    res.json({ ok: true, site: result.site, sites: listPoolSites() });
  } catch (err: any) {
    res.status(400).json({ ok: false, error: err?.message || "Site havuza eklenemedi." });
  }
}

export function handleConsolePoolSitesToggle(req: Request, res: Response) {
  try {
    const { id, active, remove } = req.body || {};
    if (!id || typeof id !== "string") {
      res.status(400).json({ ok: false, error: "Site ID gerekli." });
      return;
    }
    const changed = remove ? deletePoolSite(id) : togglePoolSite(id, Boolean(active));
    res.json({ ok: true, changed, sites: listPoolSites() });
  } catch (err: any) {
    res.status(500).json({ ok: false, error: err?.message || "Site durumu güncellenemedi." });
  }
}

export async function handleConsoleForumCrawl(req: Request, res: Response) {
  try {
    const { siteId, maxSites } = req.body || {};
    const summary = await runForumCrawler({
      siteId: typeof siteId === "string" && siteId ? siteId : undefined,
      maxSites: Number(maxSites) || 4,
    });
    res.json({ ok: true, summary, sites: listPoolSites() });
  } catch (err: any) {
    res.status(500).json({ ok: false, error: err?.message || "IPTV Forum taraması başarısız." });
  }
}

export async function handleConsoleTvBroRunAgent(req: Request, res: Response) {
  try {
    const { customUrl, siteId, maxTargets } = req.body || {};
    const summary = await runAutonomousTvBroAgent({
      customUrl: typeof customUrl === "string" && customUrl.trim() ? customUrl.trim() : undefined,
      siteId: typeof siteId === "string" && siteId.trim() ? siteId.trim() : undefined,
      maxTargets: Number(maxTargets) || 2,
    });
    res.json({ ok: true, summary, status: getTvBroEngineStatus() });
  } catch (err: any) {
    res.status(500).json({ ok: false, error: err?.message || "TV-Bro Playwright ajanı çalışırken hata oluştu." });
  }
}

export function handleConsoleTvBroStatus(_req: Request, res: Response) {
  try {
    res.json({ ok: true, ...getTvBroEngineStatus() });
  } catch (err: any) {
    res.status(500).json({ ok: false, error: err?.message || "TV-Bro motor durumu alınamadı." });
  }
}

export function handleConsoleNewsList(req: Request, res: Response) {
  try {
    const forceRefresh = req.query.forceRefresh === "1" || req.query.nocache === "1";
    const cacheKey = `news_list:${req.originalUrl || JSON.stringify(req.query)}`;
    const cached = getCachedJson(cacheKey, 10_000, forceRefresh);
    if (cached) {
      res.json(cached);
      return;
    }

    const db = getRawDb();
    const subFilter = ((req.query.subFilter as string | undefined) || "all").toLowerCase();
    const q = (req.query.q as string | undefined)?.trim();
    const limit = Math.min(Math.max(Number(req.query.limit) || 200, 1), 1500);
    const offset = Math.max(Number(req.query.offset) || 0, 0);

    const isProgramSql = `(
      lower(coalesce(category, '')) LIKE '%program%'
      OR lower(title) LIKE '%ana haber%'
      OR lower(title) LIKE '%hafta sonu%'
      OR lower(title) LIKE '%kahvaltı haber%'
      OR lower(title) LIKE '%kahvalti haber%'
      OR lower(title) LIKE '%haber bülteni%'
      OR lower(title) LIKE '%gün ortası%'
    )`;

    let whereSql = `WHERE ${PURE_NEWS_SQL_CONDITION}`;
    const params: any[] = [];

    if (subFilter === "live") {
      whereSql += ` AND NOT ${isProgramSql}`;
    } else if (subFilter === "programs") {
      whereSql += ` AND ${isProgramSql}`;
    }

    if (q) {
      whereSql += ` AND (title LIKE ? OR category LIKE ? OR source LIKE ? OR coalesce(broadcaster, '') LIKE ?)`;
      params.push(`%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`);
    }

    const counts = db
      .prepare(
        `SELECT
           count(*) as total,
           coalesce(sum(CASE WHEN NOT ${isProgramSql} THEN 1 ELSE 0 END), 0) as liveCount,
           coalesce(sum(CASE WHEN ${isProgramSql} THEN 1 ELSE 0 END), 0) as programCount
         FROM autonomous_streams
         WHERE ${PURE_NEWS_SQL_CONDITION}`
      )
      .get() as { total: number; liveCount: number; programCount: number } | undefined;

    const totalFiltered = Number(
      (db.prepare(`SELECT count(*) as c FROM autonomous_streams ${whereSql}`).get(...params) as { c: number } | undefined)?.c || 0
    );

    const streams = db
      .prepare(
        `SELECT id, title, type, category, stream_url, poster_image_url, resolution,
                quality_tier, bitrate_kbps, response_ms, source, source_website,
                status, priority, geo_country, broadcaster, audio_lang, platform_brand,
                created_at, updated_at
         FROM autonomous_streams
         ${whereSql}
         ORDER BY
           CASE WHEN upper(coalesce(geo_country, '')) = 'TR' THEN 0 ELSE 1 END ASC,
           CASE WHEN ${isProgramSql} THEN 0 ELSE 1 END ASC,
           priority DESC,
           updated_at DESC
         LIMIT ? OFFSET ?`
      )
      .all(...params, limit, offset);

    const payload = {
      ok: true,
      streams,
      total: Number(counts?.total || 0),
      totalFiltered,
      liveCount: Number(counts?.liveCount || 0),
      programCount: Number(counts?.programCount || 0),
    };
    setCachedJson(cacheKey, payload);
    res.json(payload);
  } catch (err: any) {
    res.status(500).json({ ok: false, error: err?.message || "Haber listesi alınamadı." });
  }
}

export async function handleConsoleNewsCrawl(_req: Request, res: Response) {
  try {
    const result = await runNewsBotCrawler();
    invalidateApiReadCache();
    res.json({ ok: true, ...result });
  } catch (err: any) {
    res.status(500).json({ ok: false, error: err?.message || "Haber botu çalışırken hata oluştu." });
  }
}

export function handleConsoleMediaCrawlerPyStatus(_req: Request, res: Response) {
  try {
    const scriptPath = path.resolve(process.cwd(), "media_crawler.py");
    const archivePath = path.resolve(process.cwd(), "yerli_arsiv.txt");
    const exists = fs.existsSync(scriptPath);
    const archiveExists = fs.existsSync(archivePath);

    let lineCount = 0;
    let sizeBytes = 0;
    if (exists) {
      const content = fs.readFileSync(scriptPath, "utf-8");
      lineCount = content.split("\n").length;
      sizeBytes = fs.statSync(scriptPath).size;
    }

    let archiveUpdatedAt: string | null = null;
    let archiveCount = 0;
    const archivePreview: Array<{ platform: string; title: string; link: string; type: string }> = [];
    if (archiveExists) {
      const st = fs.statSync(archivePath);
      archiveUpdatedAt = st.mtime.toISOString();
      const raw = fs.readFileSync(archivePath, "utf-8");
      const blocks = raw.split(/\n\s*\n/).filter((b) => b.trim().length > 0);
      archiveCount = blocks.length;
      for (const blk of blocks.slice(0, 30)) {
        const title = blk.match(/Başlık:\s*(.+)/)?.[1]?.trim() || "";
        const link = blk.match(/Bağlantı:\s*(.+)/)?.[1]?.trim() || "";
        const type = blk.match(/Tür:\s*(.+)/)?.[1]?.trim() || "movie";
        const platform = blk.match(/^\[([^\]]+)\]/)?.[1]?.trim() || "media_crawler.py";
        if (link) archivePreview.push({ platform, title, link, type });
      }
    }

    res.json({
      ok: true,
      exists,
      path: "/media_crawler.py",
      lineCount,
      sizeBytes,
      archiveExists,
      archiveFile: "yerli_arsiv.txt",
      archiveUpdatedAt,
      archiveCount,
      archivePreview,
    });
  } catch (err: any) {
    res.status(500).json({ ok: false, error: err?.message || "media_crawler.py durumu alınamadı." });
  }
}

export async function handleConsoleMediaCrawlerPyRun(req: Request, res: Response) {
  try {
    const scriptPath = path.resolve(process.cwd(), "media_crawler.py");
    if (!fs.existsSync(scriptPath)) {
      res.status(404).json({ ok: false, error: "media_crawler.py bulunamadı." });
      return;
    }
    const pages = Math.min(Math.max(Number(req.body?.pages) || 1, 1), 4);
    const shouldEnqueue = req.body?.enqueue !== false;

    const { stdout } = await execFileAsync("python3", [scriptPath, "json", String(pages)], {
      cwd: process.cwd(),
      timeout: 35_000,
      maxBuffer: 8 * 1024 * 1024,
    });

    const parsed = JSON.parse((stdout || "{}").trim()) as {
      ok?: boolean;
      count?: number;
      items?: Array<{ type: string; category: string; platform: string; audio_lang: string; title: string; link: string }>;
    };
    const items = Array.isArray(parsed.items) ? parsed.items : [];

    let enqueued = 0;
    if (shouldEnqueue && items.length > 0) {
      const jobs = items.slice(0, 120).map((it) => ({
        url: it.link,
        referer: it.link,
        depth: 1,
        idPrefix: "pymc",
      }));
      enqueueCrawlJobs(jobs);
      enqueued = jobs.length;
    }

    try {
      getRawDb()
        .prepare("INSERT INTO scraper_logs (level, phase, message, created_at) VALUES ('ok', 'media_crawler_py', ?, ?)")
        .run(
          `Bağımsız media_crawler.py: ${items.length} içerik ayrıştırıldı (${enqueued} iş kuyruğa aktarıldı).`,
          new Date().toISOString()
        );
    } catch {}

    res.json({
      ok: true,
      count: items.length,
      enqueued,
      items: items.slice(0, 60),
      archiveFile: "yerli_arsiv.txt",
      message: `media_crawler.py bağımsız modülü tamamlandı: ${items.length} içerik çıkarıldı (${enqueued} iş kuyruğa alındı).`,
    });
  } catch (err: any) {
    res.status(500).json({ ok: false, error: err?.message || "media_crawler.py çalıştırılamadı." });
  }
}

export function handleConsoleTvPrograms(req: Request, res: Response) {
  try {
    const forceRefresh = req.query.forceRefresh === "1" || req.query.nocache === "1";
    const cacheKey = `tv_programs:${req.originalUrl || JSON.stringify(req.query)}`;
    const cached = getCachedJson(cacheKey, 10_000, forceRefresh);
    if (cached) {
      res.json(cached);
      return;
    }

    const db = getRawDb();
    const subFilter = ((req.query.subFilter as string | undefined) || "all").toLowerCase();
    const q = (req.query.q as string | undefined)?.trim();
    const limit = Math.min(Math.max(Number(req.query.limit) || 250, 1), 2000);
    const offset = Math.max(Number(req.query.offset) || 0, 0);

    const daytimeSql = `(
      lower(coalesce(category, '')) LIKE '%gündüz%'
      OR lower(coalesce(category, '')) LIKE '%talk show%'
      OR lower(title) LIKE '%müge anlı%' OR lower(title) LIKE '%muge anli%'
      OR lower(title) LIKE '%esra erol%' OR lower(title) LIKE '%nihat hatipo%'
      OR lower(title) LIKE '%zuhal topal%' OR lower(title) LIKE '%didem arslan%'
      OR lower(title) LIKE '%neler oluyor hayatta%'
    )`;

    let whereSql = `WHERE ${PURE_TV_PROGRAMS_SQL_CONDITION}`;
    const params: any[] = [];

    if (subFilter === "comedy") {
      whereSql += ` AND (${COMEDY_TV_PROGRAM_SQL_CONDITION})`;
    } else if (subFilter === "daytime") {
      whereSql += ` AND NOT (${COMEDY_TV_PROGRAM_SQL_CONDITION}) AND ${daytimeSql}`;
    } else if (subFilter === "reality") {
      whereSql += ` AND NOT (${COMEDY_TV_PROGRAM_SQL_CONDITION}) AND NOT ${daytimeSql}`;
    }

    if (q) {
      whereSql += ` AND (title LIKE ? OR category LIKE ? OR source LIKE ? OR coalesce(broadcaster, '') LIKE ?)`;
      params.push(`%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`);
    }

    const counts = db
      .prepare(
        `SELECT
           count(*) as total,
           coalesce(sum(CASE WHEN (${COMEDY_TV_PROGRAM_SQL_CONDITION}) THEN 1 ELSE 0 END), 0) as comedyCount,
           coalesce(sum(CASE WHEN NOT (${COMEDY_TV_PROGRAM_SQL_CONDITION}) AND ${daytimeSql} THEN 1 ELSE 0 END), 0) as daytimeCount,
           coalesce(sum(CASE WHEN NOT (${COMEDY_TV_PROGRAM_SQL_CONDITION}) AND NOT ${daytimeSql} THEN 1 ELSE 0 END), 0) as realityCount
         FROM autonomous_streams
         WHERE ${PURE_TV_PROGRAMS_SQL_CONDITION}`
      )
      .get() as { total: number; comedyCount: number; daytimeCount: number; realityCount: number } | undefined;

    const totalFiltered = Number(
      (db.prepare(`SELECT count(*) as c FROM autonomous_streams ${whereSql}`).get(...params) as { c: number } | undefined)?.c || 0
    );

    const streams = db
      .prepare(
        `SELECT id, title, type, category, stream_url, poster_image_url, resolution,
                quality_tier, bitrate_kbps, response_ms, source, source_website,
                status, priority, geo_country, release_year, broadcaster, season_number, episode_number,
                audio_lang, platform_brand, origin_scope, media_kind, iptv_group,
                created_at, updated_at
         FROM autonomous_streams
         ${whereSql}
         ORDER BY
           CASE WHEN (${COMEDY_TV_PROGRAM_SQL_CONDITION}) THEN 0 ELSE 1 END ASC,
           priority DESC,
           coalesce(season_number, 1) ASC,
           coalesce(episode_number, 9999) ASC,
           updated_at DESC
         LIMIT ? OFFSET ?`
      )
      .all(...params, limit, offset);

    const payload = {
      ok: true,
      streams,
      total: Number(counts?.total || 0),
      totalFiltered,
      comedyCount: Number(counts?.comedyCount || 0),
      realityCount: Number(counts?.realityCount || 0),
      daytimeCount: Number(counts?.daytimeCount || 0),
    };
    setCachedJson(cacheKey, payload);
    res.json(payload);
  } catch (err: any) {
    res.status(500).json({ ok: false, error: err?.message || "TV programları listelenemedi." });
  }
}

function isDisallowedPosterHost(hostname: string): boolean {
  const h = (hostname || "").toLowerCase();
  if (!h || h === "localhost" || h === "::1" || h.endsWith(".local")) return true;
  if (/^127\./.test(h) || /^10\./.test(h) || /^192\.168\./.test(h) || /^169\.254\./.test(h) || /^0\./.test(h)) {
    return true;
  }
  const m172 = h.match(/^172\.(\d+)\./);
  if (m172 && Number(m172[1]) >= 16 && Number(m172[1]) <= 31) return true;
  return false;
}

export async function handleConsolePosterProxy(req: Request, res: Response) {
  const rawUrl = String(req.query.url || "").trim();
  if (!rawUrl || !/^https?:\/\//i.test(rawUrl)) {
    res.status(400).end();
    return;
  }
  try {
    const memHit = posterProxyCache.get(rawUrl);
    if (memHit && Date.now() - memHit.atMs < 6 * 3600_000) {
      res.setHeader("Content-Type", memHit.ct);
      res.setHeader("Cache-Control", "public, max-age=86400");
      res.send(memHit.buf);
      return;
    }

    const u = new URL(rawUrl);
    if (isDisallowedPosterHost(u.hostname)) {
      res.status(403).end();
      return;
    }
    const upstream = await fetch(u.toString(), {
      signal: AbortSignal.timeout(7000),
      redirect: "follow",
      headers: {
        Referer: `${u.origin}/`,
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36",
        Accept: "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
      },
    });
    if (!upstream.ok) {
      res.status(upstream.status).end();
      return;
    }
    const ct = (upstream.headers.get("content-type") || "image/jpeg").toLowerCase();
    if (!ct.startsWith("image/") && !ct.includes("octet-stream")) {
      res.status(415).end();
      return;
    }
    const buf = Buffer.from(await upstream.arrayBuffer());
    if (buf.length === 0 || buf.length > 6 * 1024 * 1024) {
      res.status(404).end();
      return;
    }
    const finalCt = ct.startsWith("image/") ? ct : "image/jpeg";
    if (posterProxyCache.size >= 180) {
      const oldest = posterProxyCache.keys().next().value;
      if (oldest) posterProxyCache.delete(oldest);
    }
    posterProxyCache.set(rawUrl, { ct: finalCt, buf, atMs: Date.now() });
    res.setHeader("Content-Type", finalCt);
    res.setHeader("Cache-Control", "public, max-age=86400");
    res.send(buf);
  } catch {
    res.status(502).end();
  }
}

export async function handleConsoleVodResolvePosters(req: Request, res: Response) {
  try {
    const all = Boolean(req.body?.all);
    if (all) {
      const rounds = Math.min(Math.max(Number(req.body?.maxRounds) || 6, 1), 12);
      const summary = await resolveAllMissingVodPosters(rounds);
      invalidateApiReadCache();
      res.json({ ok: true, ...summary });
      return;
    }
    const limit = Math.min(Math.max(Number(req.body?.limit) || 50, 1), 200);
    const result = await backfillMissingVodPosters(limit);
    invalidateApiReadCache();
    res.json({ ok: true, ...result });
  } catch (err: any) {
    res.status(500).json({ ok: false, error: err?.message || "Poster çözümleme hatası." });
  }
}

export function handleConsoleJustWatch(req: Request, res: Response) {
  try {
    const rawType = typeof req.query.mediaType === "string" ? req.query.mediaType.trim().toLowerCase() : "";
    const mediaType: JustWatchMediaType | undefined =
      rawType === "movie" || rawType === "series" || rawType === "episode" ? rawType : undefined;
    const rawProvider = typeof req.query.providerCode === "string" ? req.query.providerCode.trim().slice(0, 20) : "";
    const providerCode = rawProvider && /^[a-z0-9_-]+$/i.test(rawProvider) ? rawProvider : undefined;
    const search = typeof req.query.search === "string" ? req.query.search.trim().slice(0, 120) : undefined;
    const limit = Math.max(1, Math.min(200, Number(req.query.limit) || 50));
    const offset = Math.max(0, Number(req.query.offset) || 0);

    const summary = getJustWatchCatalogSummary();
    const items = listJustWatchCatalog({ mediaType, providerCode, search, limit, offset });
    res.json({ ok: true, summary, items, limit, offset });
  } catch (err: any) {
    res.status(500).json({ ok: false, error: err?.message || "JustWatch kataloğu okunamadı." });
  }
}

export async function handleConsoleJustWatchSync(req: Request, res: Response) {
  try {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const clamp = (v: unknown, min: number, max: number): number | undefined => {
      const n = Number(v);
      return Number.isFinite(n) && n >= min ? Math.min(max, Math.round(n)) : undefined;
    };
    const summary = await syncJustWatchTrCatalog({
      maxJfbMoviePages: clamp(body.maxJfbMoviePages, 1, 20),
      maxJfbShowPages: clamp(body.maxJfbShowPages, 1, 10),
      maxPopularMoviePages: clamp(body.maxPopularMoviePages, 1, 10),
      maxPopularShowPages: clamp(body.maxPopularShowPages, 1, 5),
    });
    invalidateApiReadCache();
    res.json({ ok: summary.ok, summary });
  } catch (err: any) {
    res.status(500).json({ ok: false, error: err?.message || "JustWatch senkronizasyonu başarısız." });
  }
}

export function handleConsoleCinemeta(req: Request, res: Response) {
  try {
    const rawType = typeof req.query.mediaType === "string" ? req.query.mediaType.trim().toLowerCase() : "";
    const mediaType: CinemetaMediaType | undefined =
      rawType === "movie" || rawType === "series" || rawType === "episode" ? rawType : undefined;
    const genre = typeof req.query.genre === "string" ? req.query.genre.trim().slice(0, 40) : undefined;
    const search = typeof req.query.search === "string" ? req.query.search.trim().slice(0, 120) : undefined;
    const limit = Math.max(1, Math.min(200, Number(req.query.limit) || 50));
    const offset = Math.max(0, Number(req.query.offset) || 0);

    const summary = getCinemetaCatalogSummary();
    const items = listCinemetaCatalog({ mediaType, genre, search, limit, offset });
    res.json({ ok: true, summary, items, limit, offset });
  } catch (err: any) {
    res.status(500).json({ ok: false, error: err?.message || "Cinemeta kataloğu okunamadı." });
  }
}

export async function handleConsoleCinemetaSync(req: Request, res: Response) {
  try {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const clamp = (v: unknown, min: number, max: number): number | undefined => {
      const n = Number(v);
      return Number.isFinite(n) && n >= min ? Math.min(max, Math.round(n)) : undefined;
    };
    const summary = await syncCinemetaTopCatalog({
      maxMoviePages: clamp(body.maxMoviePages, 1, 20),
      maxSeriesPages: clamp(body.maxSeriesPages, 1, 12),
    });
    invalidateApiReadCache();
    res.json({ ok: summary.ok, summary });
  } catch (err: any) {
    res.status(500).json({ ok: false, error: err?.message || "Cinemeta senkronizasyonu başarısız." });
  }
}

const VALID_ENGINE_STATUSES = new Set<SourceStatus>(["discovered", "valid", "unavailable", "restricted", "invalid", "error"]);
const VALID_ENGINE_PROTOCOLS = new Set<SourceProtocol>(["http", "https", "hls", "dash", "m3u", "rtmp", "magnet", "unknown"]);
const VALID_ENGINE_CATEGORIES = new Set<MediaCategory>([
  "movie",
  "series",
  "anime",
  "live-tv",
  "radio",
  "music",
  "podcast",
  "sports",
  "news",
  "documentary",
  "education",
  "unknown",
]);

export async function handleConsoleAutonomousEngineStatus(_req: Request, res: Response) {
  try {
    const status = await getAutonomousEngineStatus();
    res.json(status);
  } catch (err: any) {
    res.status(500).json({ ok: false, error: err?.message || "Otonom motor durumu alınamadı." });
  }
}

export async function handleConsoleAutonomousEngineSources(req: Request, res: Response) {
  try {
    const rawStatus = typeof req.query.status === "string" ? req.query.status.trim().toLowerCase() : "";
    const status = VALID_ENGINE_STATUSES.has(rawStatus as SourceStatus) ? (rawStatus as SourceStatus) : undefined;
    const rawProtocol = typeof req.query.protocol === "string" ? req.query.protocol.trim().toLowerCase() : "";
    const protocol = VALID_ENGINE_PROTOCOLS.has(rawProtocol as SourceProtocol) ? (rawProtocol as SourceProtocol) : undefined;
    const rawCategory = typeof req.query.category === "string" ? req.query.category.trim().toLowerCase() : "";
    const category = VALID_ENGINE_CATEGORIES.has(rawCategory as MediaCategory) ? (rawCategory as MediaCategory) : undefined;
    const rawProvider = typeof req.query.provider === "string" ? req.query.provider.trim().slice(0, 60) : "";
    const provider = rawProvider && /^[a-z0-9_-]+$/i.test(rawProvider) ? rawProvider : undefined;
    const search = typeof req.query.search === "string" ? req.query.search.trim().slice(0, 120) : undefined;
    const limit = Math.max(1, Math.min(200, Number(req.query.limit) || 50));
    const offset = Math.max(0, Number(req.query.offset) || 0);

    const data = await listAutonomousEngineSources({ status, protocol, category, provider, search, limit, offset });
    res.json({ ok: true, ...data, limit, offset });
  } catch (err: any) {
    res.status(500).json({ ok: false, error: err?.message || "Kaynaklar okunamadı." });
  }
}

export async function handleConsoleAutonomousEngineRun(req: Request, res: Response) {
  try {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const rawCategory = typeof body.category === "string" ? body.category.trim().toLowerCase() : "";
    const category = VALID_ENGINE_CATEGORIES.has(rawCategory as MediaCategory) ? (rawCategory as MediaCategory) : undefined;
    const result = await runAutonomousEngineCycle(
      {
        query: typeof body.query === "string" ? body.query.trim().slice(0, 120) : undefined,
        category,
        language: typeof body.language === "string" ? body.language.trim().slice(0, 16) : undefined,
        country: typeof body.country === "string" ? body.country.trim().slice(0, 16) : undefined,
        limit: Math.max(1, Math.min(80, Number(body.limit) || 30)),
      },
      "api"
    );
    invalidateApiReadCache();
    res.json(result);
  } catch (err: any) {
    res.status(500).json({ ok: false, error: err?.message || "Otonom motor çalıştırılamadı." });
  }
}

export async function handleConsoleAutonomousEngineValidate(req: Request, res: Response) {
  try {
    const sourceId = typeof req.body?.sourceId === "string" ? req.body.sourceId.trim().slice(0, 128) : "";
    if (!sourceId) {
      res.status(400).json({ ok: false, error: "sourceId zorunludur." });
      return;
    }
    const validation = await validateAutonomousSource(sourceId);
    invalidateApiReadCache();
    res.json({ ok: true, validation });
  } catch (err: any) {
    res.status(404).json({ ok: false, error: err?.message || "Kaynak doğrulanamadı." });
  }
}

const VALID_MASTER_STATUSES = new Set<MasterSourceStatus>(["ACTIVE", "INACTIVE", "PENDING", "RESTRICTED", "ERROR"]);
const VALID_MASTER_TIERS = new Set<AccessTier>(["FREE", "PREMIUM", "UNKNOWN"]);
const VALID_MASTER_DRM = new Set<DRMSystem>(["WIDEVINE", "PLAYREADY", "FAIRPLAY", "CLEARKEY", "UNKNOWN", "NONE"]);
const VALID_MASTER_PROTOCOLS = new Set<MasterStreamProtocol>(["HLS", "DASH", "M3U8", "UNKNOWN"]);

export async function handleConsoleMasterEngineStatus(_req: Request, res: Response) {
  try {
    const status = await getMasterEngineStatus();
    res.json(status);
  } catch (err: any) {
    res.status(500).json({ ok: false, error: err?.message || "Master Engine durumu alınamadı." });
  }
}

export async function handleConsoleMasterEngineSources(req: Request, res: Response) {
  try {
    const rawStatus = typeof req.query.status === "string" ? req.query.status.trim().toUpperCase() : "";
    const status = VALID_MASTER_STATUSES.has(rawStatus as MasterSourceStatus) ? (rawStatus as MasterSourceStatus) : undefined;
    const rawTier = typeof req.query.accessTier === "string" ? req.query.accessTier.trim().toUpperCase() : "";
    const accessTier = VALID_MASTER_TIERS.has(rawTier as AccessTier) ? (rawTier as AccessTier) : undefined;
    const rawDrm = typeof req.query.drm === "string" ? req.query.drm.trim().toUpperCase() : "";
    const drm = VALID_MASTER_DRM.has(rawDrm as DRMSystem) ? (rawDrm as DRMSystem) : undefined;
    const rawProto = typeof req.query.protocol === "string" ? req.query.protocol.trim().toUpperCase() : "";
    const protocol = VALID_MASTER_PROTOCOLS.has(rawProto as MasterStreamProtocol) ? (rawProto as MasterStreamProtocol) : undefined;
    const category = typeof req.query.category === "string" ? req.query.category.trim().slice(0, 40) : undefined;
    const search = typeof req.query.search === "string" ? req.query.search.trim().slice(0, 120) : undefined;
    const limit = Math.max(1, Math.min(200, Number(req.query.limit) || 50));
    const offset = Math.max(0, Number(req.query.offset) || 0);

    const data = await listMasterEngineSources({ status, accessTier, drm, protocol, category, search, limit, offset });
    res.json({ ok: true, ...data, limit, offset });
  } catch (err: any) {
    res.status(500).json({ ok: false, error: err?.message || "Master kaynaklar okunamadı." });
  }
}

export async function handleConsoleMasterEngineRun(req: Request, res: Response) {
  try {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const result = await runMasterEngineCycle(
      {
        query: typeof body.query === "string" ? body.query.trim().slice(0, 120) : undefined,
        category: typeof body.category === "string" ? body.category.trim().slice(0, 40) : undefined,
        country: typeof body.country === "string" ? body.country.trim().slice(0, 16) : undefined,
        language: typeof body.language === "string" ? body.language.trim().slice(0, 16) : undefined,
        limit: Math.max(1, Math.min(40, Number(body.limit) || 15)),
      },
      "api"
    );
    invalidateApiReadCache();
    res.json(result);
  } catch (err: any) {
    res.status(500).json({ ok: false, error: err?.message || "Master Engine çalıştırılamadı." });
  }
}

export async function handleConsoleMasterEngineMonitor(_req: Request, res: Response) {
  try {
    const result = await runMasterMonitorCycle("api");
    invalidateApiReadCache();
    res.json(result);
  } catch (err: any) {
    res.status(500).json({ ok: false, error: err?.message || "Master Engine izleme turu başarısız." });
  }
}

export async function handleConsoleMasterEngineDrmAnalyze(req: Request, res: Response) {
  try {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const manifest = typeof body.manifest === "string" ? body.manifest : undefined;
    const url = typeof body.url === "string" ? body.url.trim() : undefined;
    const analysis = await analyzeManifestDrm({ manifest, url });
    res.json(analysis);
  } catch (err: any) {
    res.status(400).json({ ok: false, error: err?.message || "Manifest DRM analizi başarısız." });
  }
}

export async function handleConsoleVodClassifyGenres(req: Request, res: Response) {
  try {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const limit = typeof body.limit === "number" ? body.limit : 500;
    const forceAll = body.forceAll === true;
    const result = await classifyMovieGenres({ limit, forceAll });
    invalidateApiReadCache();
    res.json({ ok: true, ...result });
  } catch (err: any) {
    res.status(500).json({ ok: false, error: err?.message || "Film türleri sınıflandırılamadı." });
  }
}

export function handleConsoleForeignChannels(req: Request, res: Response) {
  try {
    const db = getRawDb();
    const countryFilter = normalizeGeoCountryCode(String(req.query.country || ""));
    const genreFilter = String(req.query.genre || "").trim();
    const q = String(req.query.q || "").trim().toLocaleLowerCase("tr-TR");
    const tier = String(req.query.tier || "").trim().toUpperCase();
    const excludeShorts = req.query.excludeShorts !== "0" && req.query.excludeShorts !== "false";
    const groupBackups = req.query.groupBackups !== "0" && req.query.groupBackups !== "false";
    const limit = Math.min(Math.max(Number(req.query.limit) || 120, 1), 500);
    const offset = Math.max(Number(req.query.offset) || 0, 0);

    const allRows = db
      .prepare(
        `SELECT id, title, type, category, stream_url, poster_image_url, resolution, quality_tier,
                bitrate_kbps, response_ms, status, failure_count, source, source_website, priority,
                geo_country, audio_lang, platform_brand, origin_scope, media_kind, iptv_group,
                last_checked_at, failover_group, custom_headers
         FROM autonomous_streams
         WHERE ${FOREIGN_LIVE_SQL_CONDITION}
         ORDER BY priority DESC, response_ms ASC, updated_at DESC`
      )
      .all() as any[];

    const cleanRows = excludeShorts ? allRows.filter((r) => !isShortOrClipStream(r)) : allRows;

    // Build country sub-category counts (across ALL foreign live channels, never mixing with TR)
    const countryCounts = new Map<string, number>();
    const normalizedRows = cleanRows.map((row) => {
      const code = normalizeGeoCountryCode(row.geo_country) || "INT";
      const genre = normalizeForeignGenre(row.category, row.title);
      countryCounts.set(code, (countryCounts.get(code) || 0) + 1);
      return {
        ...row,
        geo_country: code,
        normalized_genre: genre,
        custom_headers:
          typeof row.custom_headers === "string"
            ? (() => {
                try {
                  return JSON.parse(row.custom_headers);
                } catch {
                  return {};
                }
              })()
            : row.custom_headers || {},
      };
    });

    const countries = Array.from(countryCounts.entries())
      .map(([code, count]) => ({ ...getCountryMeta(code), count }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, "tr"));

    // Filter by selected country first so genre chips accurately show genres within that country
    const byCountry =
      countryFilter && countryFilter !== "ALL"
        ? normalizedRows.filter((r) => r.geo_country === countryFilter)
        : normalizedRows;

    const genreCounts = new Map<string, number>();
    for (const r of byCountry) {
      genreCounts.set(r.normalized_genre, (genreCounts.get(r.normalized_genre) || 0) + 1);
    }
    const genres = Array.from(genreCounts.entries())
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, "tr"));

    let filtered = byCountry;
    if (genreFilter && genreFilter !== "ALL") {
      filtered = filtered.filter((r) => r.normalized_genre === genreFilter);
    }
    if (tier) {
      filtered = filtered.filter((r) => String(r.quality_tier || "").toUpperCase() === tier);
    }
    if (q) {
      filtered = filtered.filter(
        (r) =>
          String(r.title || "").toLocaleLowerCase("tr-TR").includes(q) ||
          String(r.category || "").toLocaleLowerCase("tr-TR").includes(q) ||
          String(r.stream_url || "").toLowerCase().includes(q)
      );
    }

    const grouped = groupBackups ? groupLiveChannelBackups(filtered, 10) : filtered;
    const paged = grouped.slice(offset, offset + limit);

    res.json({
      ok: true,
      total: normalizedRows.length,
      filteredTotal: grouped.length,
      countryCount: countries.length,
      countries,
      genres,
      items: paged,
    });
  } catch (err: any) {
    res.status(500).json({ ok: false, error: err?.message || "Yabancı kanallar yüklenemedi" });
  }
}

export async function handleConsoleDiscoverForeignChannels(req: Request, res: Response) {
  try {
    const country = normalizeGeoCountryCode(String(req.body?.country || ""));
    const genre = String(req.body?.genre || "").trim();
    const queryLabel = [country ? `country:${country}` : "world", genre || "sports news movies documentary kids music"].join(" ");

    const discovered = await discoverFromPortal("world_live", queryLabel);
    const jobs = discovered.slice(0, 24).map((url) => {
      let referer = "https://pluto.tv/";
      try {
        referer = `${new URL(url).origin}/`;
      } catch {}
      return {
        url,
        referer,
        depth: 1,
        idPrefix: "world_live",
      };
    });

    const enqueued = jobs.length > 0 ? enqueueCrawlJobs(jobs) : 0;
    try {
      const db = getRawDb();
      db.prepare("INSERT INTO scraper_logs (level, phase, message, meta) VALUES (?, ?, ?, ?)").run(
        "ok",
        "world_live",
        `Yabancı/Dünya canlı TV keşfi başlatıldı: ${discovered.length} portal/bağlantı bulundu, ${enqueued} kuyruğa alındı.`,
        JSON.stringify({ country: country || "ALL", genre: genre || "ALL", discovered: discovered.length, enqueued })
      );
    } catch {}

    invalidateApiReadCache();
    res.json({
      ok: true,
      discoveredUrls: discovered.length,
      enqueued,
      message: `Dünya canlı TV taraması kuyruğa alındı (${discovered.length} kaynak tarandı, ${enqueued} yeni iş eklendi).`,
    });
  } catch (err: any) {
    res.status(500).json({ ok: false, error: err?.message || "Yabancı kanal keşfi başlatılamadı" });
  }
}









