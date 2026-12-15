import { getRawDb } from "./db";
import { smartHeuristicResolve } from "./scraper/nlp.server";
import {
  isNewsStreamOrProgram,
  detectVodAudioLanguage,
  detectPlatformBrand,
} from "./turkish-cinema-classifier";
import crypto from "crypto";

function computeTvBroPriority(opts: { tier: string; responseMs: number; baseScore: number }): number {
  const tierBonus = opts.tier === "4K" ? 12 : opts.tier === "1080P" ? 8 : opts.tier === "720P" ? 4 : 0;
  const speedBonus = opts.responseMs < 350 ? 4 : opts.responseMs < 900 ? 2 : 0;
  return Math.min(100, Math.max(10, opts.baseScore + tierBonus + speedBonus));
}

export type BrowseTargetType = "auto" | "live_tv" | "movie" | "series" | "news";

export interface CapturePersistInput {
  url: string;
  title?: string;
  referer?: string;
  cookies?: string;
  userAgent?: string;
  contentType?: string;
  mimeType?: string;
  type?: string;
  targetType?: BrowseTargetType;
  quality?: string;
  resolution?: string;
  bitrateKbps?: number | null;
  variants?: any[];
  responseMs?: number;
  source?: string;
}

export interface PersistedBrowseStream {
  id: string;
  persistedTitle: string;
  persistedCategory: string;
  persistedType: "live_tv" | "movie" | "series" | "news";
  streamUrl: string;
  isNew: boolean;
}

import { isBlockedMediaDomainOrUrl, isNonPlayableEmbedUrl } from "./url-blocklist";

export function isNonMediaTrapUrl(rawUrl: string): boolean {
  const lower = (rawUrl || "").toLowerCase();
  if (!lower.startsWith("http://") && !lower.startsWith("https://")) return true;
  if (isBlockedMediaDomainOrUrl(rawUrl) || isNonPlayableEmbedUrl(rawUrl)) return true;
  if (
    lower.includes("doubleclick.net") ||
    lower.includes("googlesyndication.com") ||
    lower.includes("google-analytics.com") ||
    lower.includes("googletagmanager.com") ||
    lower.includes("scorecardresearch.com") ||
    lower.includes("mc.yandex.ru") ||
    lower.includes("facebook.net") ||
    lower.includes("test-streams.mux.dev") ||
    lower.includes("devstreaming-cdn.apple.com") ||
    lower.includes("vjs.zencdn.net")
  ) {
    return true;
  }
  return false;
}

export function deriveCleanStreamTitle(rawTitle: string | undefined, url: string, referer?: string): string {
  const candidate = (rawTitle || "").trim();
  if (
    candidate &&
    !candidate.toLowerCase().startsWith("yakalanan akış") &&
    !candidate.toLowerCase().startsWith("http") &&
    candidate.length >= 2
  ) {
    return candidate.slice(0, 140);
  }

  try {
    const parsed = new URL(url);
    const segments = parsed.pathname
      .split("/")
      .map((s) => decodeURIComponent(s).trim())
      .filter((s) => s && !/^(master|playlist|index|chunklist|manifest|video|stream)\.(m3u8|mp4|mpd)$/i.test(s));

    const lastReadable = segments.reverse().find((s) => s.length >= 3 && !/^[0-9a-f-]{16,}$/i.test(s));
    if (lastReadable) {
      const cleaned = lastReadable
        .replace(/\.(m3u8|mp4|mpd|webm|ts)$/i, "")
        .replace(/[_-]+/g, " ")
        .trim();
      if (cleaned.length >= 3) {
        return cleaned.slice(0, 120);
      }
    }

    if (referer) {
      const refHost = new URL(referer).hostname.replace(/^www\./, "");
      return `${refHost} Akışı`;
    }
    return `${parsed.hostname.replace(/^www\./, "")} Akışı`;
  } catch {
    return "TV-Bro Yakalanan Akış";
  }
}

export function classifyBrowseCapture(input: CapturePersistInput): {
  resolvedTitle: string;
  resolvedCategory: string;
  persistedType: "live_tv" | "movie" | "series" | "news";
  qualityTier: string;
  resolution: string;
  streamType: "hls" | "dash" | "mp4";
  audioLang: string | null;
  platformBrand: string | null;
} {
  const url = input.url.trim();
  const title = deriveCleanStreamTitle(input.title, url, input.referer);
  const heuristic = smartHeuristicResolve({
    title,
    stream_url: url,
    source: input.referer || "TV-Bro Web Motoru",
  });

  let persistedType: "live_tv" | "movie" | "series" | "news" = "live_tv";
  const target = input.targetType || "auto";

  const isNewsProgram = isNewsStreamOrProgram({
    title,
    stream_url: url,
    category: heuristic.category,
    source_website: input.referer,
  });

  if (target === "news") {
    persistedType = "news";
  } else if (target === "movie") {
    persistedType = "movie";
  } else if (target === "series") {
    persistedType = isNewsProgram ? "news" : "series";
  } else if (target === "live_tv") {
    persistedType = "live_tv";
  } else {
    const combined = `${title} ${url} ${input.referer || ""}`.toLowerCase();
    if (isNewsProgram) {
      persistedType = /haber|b[uü]lten|hafta\s*sonu|ana\s*haber|kahvalt[ıi]|g[uü]n\s*ortas[ıi]|-video\.htm|\/haber\//i.test(combined)
        ? "news"
        : "live_tv";
    } else if (/b[oö]l[uü]m|sezon|dizipal|ddizi|episode|s\d{1,2}e\d{1,2}/i.test(combined)) {
      persistedType = "series";
    } else if (
      url.toLowerCase().includes(".mp4") ||
      url.toLowerCase().includes(".mkv") ||
      /\/manifests\/[^?\s]+\/master\.txt|hotstream\.club\/list\/|hdonlineizle|filmlerss|hdfilmcehennemi|filmakinesi|filmmakinesi|fullhdfilmizlesene|yesilcamtv/i.test(combined) ||
      /film|movie|sinema|izle|hdfilm/i.test(combined)
    ) {
      persistedType = "movie";
    } else {
      persistedType = "live_tv";
    }
  }

  let resolvedCategory = heuristic.category;
  if (persistedType === "news") {
    resolvedCategory = "Haber Programları";
  } else if (persistedType === "movie") {
    resolvedCategory = "Filmler (TV-Bro)";
  } else if (persistedType === "series") {
    resolvedCategory = "Diziler (TV-Bro)";
  } else if (!resolvedCategory || resolvedCategory === "Genel") {
    resolvedCategory = "Canlı TV (TV-Bro)";
  }

  const platformBrand = detectPlatformBrand(
    title,
    url,
    input.source,
    input.referer,
    resolvedCategory
  );

  const audioLang =
    persistedType === "movie" || persistedType === "series"
      ? detectVodAudioLanguage(
          title,
          url,
          resolvedCategory,
          input.source,
          input.referer,
          input.variants
        )
      : null;

  const lowerUrl = url.toLowerCase();
  const streamType: "hls" | "dash" | "mp4" =
    input.type === "mp4" || lowerUrl.includes(".mp4") || lowerUrl.includes(".webm")
      ? "mp4"
      : input.type === "dash" || lowerUrl.includes(".mpd")
      ? "dash"
      : "hls";

  const qualityTier = input.quality || heuristic.quality || "720P";
  const resolution =
    input.resolution ||
    (qualityTier === "4K" ? "3840x2160" : qualityTier === "1080P" ? "1920x1080" : "1280x720");

  return {
    resolvedTitle: title,
    resolvedCategory,
    persistedType,
    qualityTier,
    resolution,
    streamType,
    audioLang,
    platformBrand,
  };
}

export function persistCapturedStreamToDb(input: CapturePersistInput): PersistedBrowseStream | null {
  const cleanUrl = (input.url || "").trim();
  if (!cleanUrl || isNonMediaTrapUrl(cleanUrl)) {
    return null;
  }

  const db = getRawDb();
  const nowIso = new Date().toISOString();
  const classified = classifyBrowseCapture(input);

  const customHeaders: Record<string, string> = {};
  if (input.referer) {
    try {
      const refOrigin = new URL(input.referer).origin;
      customHeaders.Referer = input.referer;
      customHeaders.Origin = refOrigin;
    } catch {
      customHeaders.Referer = input.referer;
    }
  }
  if (input.cookies) customHeaders.Cookie = input.cookies;
  if (input.userAgent) customHeaders["User-Agent"] = input.userAgent;

  const basePriority = classified.persistedType === "live_tv" || classified.persistedType === "news" ? 92 : 82;
  const priority = computeTvBroPriority({
    tier: classified.qualityTier,
    responseMs: input.responseMs || 180,
    baseScore: basePriority,
  });

  const existing = db
    .prepare("SELECT id, title, category FROM autonomous_streams WHERE stream_url = ? LIMIT 1")
    .get(cleanUrl) as { id: string; title: string; category: string } | undefined;

  const sourceLabel = input.source || "TV-Bro Web Motoru";
  const normalizedTitle = classified.resolvedTitle.toLowerCase().replace(/[^a-z0-9]/g, "") || null;
  const serializedHeaders = Object.keys(customHeaders).length > 0 ? JSON.stringify(customHeaders) : "{}";
  const serializedVariants = Array.isArray(input.variants) ? JSON.stringify(input.variants) : "[]";
  const geoCountry =
    classified.audioLang === "yerli" || classified.persistedType === "news" || classified.persistedType === "live_tv"
      ? "TR"
      : classified.audioLang === "dublaj" || classified.audioLang === "altyazili"
      ? "GLOBAL"
      : "TR";

  if (existing) {
    db.prepare(
      `UPDATE autonomous_streams
       SET title = ?,
           normalized_title = ?,
           type = ?,
           category = ?,
           status = 'active',
           quarantine_reason = NULL,
           is_active = 1,
           quality_tier = ?,
           resolution = ?,
           bitrate_kbps = COALESCE(?, bitrate_kbps),
           variants = CASE WHEN ? != '[]' THEN ? ELSE variants END,
           custom_headers = ?,
           source = ?,
           source_website = ?,
           priority = ?,
           failure_count = 0,
           geo_country = ?,
           audio_lang = COALESCE(?, audio_lang),
           platform_brand = COALESCE(?, platform_brand),
           last_checked_at = ?,
           updated_at = ?
       WHERE id = ?`
    ).run(
      classified.resolvedTitle,
      normalizedTitle,
      classified.persistedType,
      classified.resolvedCategory,
      classified.qualityTier,
      classified.resolution,
      input.bitrateKbps ?? null,
      serializedVariants,
      serializedVariants,
      serializedHeaders,
      sourceLabel,
      input.referer || null,
      priority,
      geoCountry,
      classified.audioLang,
      classified.platformBrand,
      nowIso,
      nowIso,
      existing.id
    );

    db.prepare(
      "INSERT INTO scraper_logs (level, phase, message, created_at) VALUES (?, ?, ?, ?)"
    ).run(
      "info",
      "tv_bro_capture",
      `[TV-Bro] Akış güncellendi (${classified.persistedType}): ${classified.resolvedTitle} -> ${cleanUrl.slice(0, 90)}`,
      nowIso
    );

    return {
      id: existing.id,
      persistedTitle: classified.resolvedTitle,
      persistedCategory: classified.resolvedCategory,
      persistedType: classified.persistedType,
      streamUrl: cleanUrl,
      isNew: false,
    };
  }

  const newId = `tvbro_${crypto.randomUUID().slice(0, 12)}`;
  db.prepare(
    `INSERT INTO autonomous_streams (
      id, title, normalized_title, type, category, stream_url,
      resolution, source, source_website, custom_headers, failover_group,
      status, quarantine_reason, failure_count, last_checked_at, is_active,
      quality_tier, bitrate_kbps, variants, response_ms, priority, geo_country,
      audio_lang, platform_brand, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', NULL, 0, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    newId,
    classified.resolvedTitle,
    normalizedTitle,
    classified.persistedType,
    classified.resolvedCategory,
    cleanUrl,
    classified.resolution,
    sourceLabel,
    input.referer || null,
    serializedHeaders,
    normalizedTitle,
    nowIso,
    classified.qualityTier,
    input.bitrateKbps ?? null,
    serializedVariants,
    input.responseMs || 180,
    priority,
    geoCountry,
    classified.audioLang,
    classified.platformBrand,
    nowIso,
    nowIso
  );

  db.prepare(
    "INSERT INTO scraper_logs (level, phase, message, created_at) VALUES (?, ?, ?, ?)"
  ).run(
    "info",
    "tv_bro_capture",
    `[TV-Bro] Yeni akış konsola eklendi (${classified.persistedType}): ${classified.resolvedTitle}`,
    nowIso
  );

  return {
    id: newId,
    persistedTitle: classified.resolvedTitle,
    persistedCategory: classified.resolvedCategory,
    persistedType: classified.persistedType,
    streamUrl: cleanUrl,
    isNew: true,
  };
}

export function listTvBroDbStreams(limit = 60) {
  const db = getRawDb();
  const rows = db
    .prepare(
      `SELECT id, title, stream_url, type, category, quality_tier, resolution, status, custom_headers, created_at, updated_at
       FROM autonomous_streams
       WHERE (source LIKE '%TV-Bro%' OR id LIKE 'tvbro_%')
         AND stream_url NOT LIKE '%test-streams.mux.dev%'
         AND stream_url NOT LIKE '%devstreaming-cdn.apple.com%'
         AND stream_url NOT LIKE '%vjs.zencdn.net%'
       ORDER BY updated_at DESC
       LIMIT ?`
    )
    .all(limit) as any[];

  return rows.map((row) => {
    let headers: Record<string, string> = {};
    if (typeof row.custom_headers === "string") {
      try {
        headers = JSON.parse(row.custom_headers);
      } catch {
        headers = {};
      }
    }
    const lowerUrl = (row.stream_url || "").toLowerCase();
    const mediaFormat = lowerUrl.includes(".mp4") || lowerUrl.includes(".webm")
      ? "mp4"
      : lowerUrl.includes(".mpd")
      ? "dash"
      : lowerUrl.includes(".m3u8") || /\/manifests\/[^?\s]+\/master\.txt|hotstream\.club\/(?:list|m3u)\//i.test(lowerUrl)
      ? "hls"
      : "hls";
    return {
      id: row.id,
      url: row.stream_url,
      type: mediaFormat,
      contentType: row.type || "live_tv",
      title: row.title,
      category: row.category,
      quality: row.quality_tier,
      resolution: row.resolution,
      status: row.status,
      referer: headers.Referer || "",
      cookies: headers.Cookie || "",
      userAgent: headers["User-Agent"] || "",
      timestamp: row.updated_at || row.created_at,
      source: "db" as const,
    };
  });
}

export function deleteTvBroStreams(id?: string) {
  const db = getRawDb();
  if (id) {
    db.prepare("DELETE FROM autonomous_streams WHERE id = ? AND (source LIKE '%TV-Bro%' OR id LIKE 'tvbro_%')").run(id);
  } else {
    db.prepare("DELETE FROM autonomous_streams WHERE source LIKE '%TV-Bro%' OR id LIKE 'tvbro_%'").run();
  }
}
