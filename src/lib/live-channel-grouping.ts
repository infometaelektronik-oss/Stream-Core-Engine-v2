/**
 * Non-destructive Live TV channel grouping helper.
 * Collapses duplicate entries of the same channel into 1 best primary row
 * plus ranked failover backup sources (never deletes rows from SQLite).
 */

export interface GroupableStream {
  id: string;
  title: string;
  stream_url: string;
  status?: string | null;
  quality_tier?: string | null;
  resolution?: string | null;
  bitrate_kbps?: number | null;
  response_ms?: number | null;
  priority?: number | null;
  category?: string | null;
  source?: string | null;
  geo_country?: string | null;
  [key: string]: unknown;
}

export type GroupedStream<T extends GroupableStream> = T & {
  backup_count: number;
  backups: T[];
};

const UNGROUPABLE_RE =
  /^(?:bilinmeyen|unknown(?:\s+channel)?|unnamed|kanal|stream|live|test|untitled|none|n\/a|\s*)$/i;

const PLAYLIST_TITLE_RE = /\.(?:m3u8?|pls)(?:\b|$)|at\s+(?:main|master)\s*·.*github|github\s*$/i;

/**
 * Returns a canonical grouping key for named Live TV channels, or null when a row
 * is unidentified / a playlist dump and should never be merged with others.
 */
export function normalizeLiveChannelKey(title: string | null | undefined): string | null {
  const raw = String(title || "").trim();
  if (!raw || raw.length < 2) return null;
  if (UNGROUPABLE_RE.test(raw)) return null;
  if (PLAYLIST_TITLE_RE.test(raw)) return null;

  let normalized = raw
    .toLocaleLowerCase("tr-TR")
    // Remove bracketed/parenthesized hints like (FOX), (TR), [1080p], (Yedek)
    .replace(/\([^)]{0,24}\)/g, " ")
    .replace(/\[[^\]]{0,24}\]/g, " ")
    // Strip trailing/standalone broadcast quality & live suffix tags
    .replace(
      /\b(?:canlı\s*yayın|canli\s*yayin|canlı|canli|live\s*stream|live|full\s*hd|ultra\s*hd|fhd|uhd|hd|sd|4k|8k|2160p|1440p|1080p|720p|576i|480p|360p|yedek\s*\d*|backup\s*\d*|hevc|h\.?264|h\.?265|tr|tur|turkey|türkiye\s*hd)\b/gi,
      " "
    )
    // Remove leftover punctuation
    .replace(/[|•·–—_:,\-+/\\]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  // Keep "tv" when brand requires it (e.g., "show tv", "star tv", "now tv", "tv8")
  if (normalized.length < 2) {
    // Fallback to raw stripped punctuation if stripping tags emptied the name (e.g., "HD TV")
    normalized = raw.toLocaleLowerCase("tr-TR").replace(/[^a-z0-9çğıöşü]+/g, " ").trim();
  }
  if (!normalized || normalized.length < 2 || UNGROUPABLE_RE.test(normalized)) {
    return null;
  }
  return normalized;
}

function statusScore(status?: string | null): number {
  switch ((status || "").toLowerCase()) {
    case "active":
      return 4;
    case "pending":
      return 3;
    case "quarantined":
      return 2;
    case "inactive":
      return 1;
    default:
      return 0;
  }
}

function resolutionScore(tier?: string | null, resolution?: string | null): number {
  const hay = `${tier || ""} ${resolution || ""}`.toUpperCase();
  if (hay.includes("4K") || hay.includes("2160")) return 500;
  if (hay.includes("1440")) return 400;
  if (hay.includes("1080") || hay.includes("FHD")) return 300;
  if (hay.includes("720") || /\bHD\b/.test(hay)) return 200;
  if (hay.includes("576") || hay.includes("480")) return 120;
  if (hay.includes("SD") || hay.includes("360")) return 80;
  if (hay.includes("AUTO")) return 60;
  return 0;
}

export function compareLiveStreamQuality(a: GroupableStream, b: GroupableStream): number {
  const sDiff = statusScore(b.status) - statusScore(a.status);
  if (sDiff !== 0) return sDiff;

  const pDiff = Number(b.priority || 0) - Number(a.priority || 0);
  if (pDiff !== 0) return pDiff;

  const rDiff = resolutionScore(b.quality_tier, b.resolution) - resolutionScore(a.quality_tier, a.resolution);
  if (rDiff !== 0) return rDiff;

  const bDiff = Number(b.bitrate_kbps || 0) - Number(a.bitrate_kbps || 0);
  if (bDiff !== 0) return bDiff;

  const aMs = Number(a.response_ms) > 0 ? Number(a.response_ms) : Number.MAX_SAFE_INTEGER;
  const bMs = Number(b.response_ms) > 0 ? Number(b.response_ms) : Number.MAX_SAFE_INTEGER;
  if (aMs !== bMs) return aMs - bMs;

  return a.id.localeCompare(b.id);
}

/**
 * Groups duplicate Live TV entries into 1 primary channel + ranked backup list.
 * Unidentified titles (e.g. "Bilinmeyen") remain separate individual rows.
 */
export function groupLiveChannelBackups<T extends GroupableStream>(
  rows: T[],
  maxBackupsPerChannel = 15
): GroupedStream<T>[] {
  const groups = new Map<string, T[]>();
  const orderedKeys: string[] = [];

  for (const row of rows) {
    const channelKey = normalizeLiveChannelKey(row.title);
    const mapKey = channelKey ? `ch:${channelKey}` : `id:${row.id}`;
    let bucket = groups.get(mapKey);
    if (!bucket) {
      bucket = [];
      groups.set(mapKey, bucket);
      orderedKeys.push(mapKey);
    }
    bucket.push(row);
  }

  const result: GroupedStream<T>[] = [];
  for (const key of orderedKeys) {
    const bucket = groups.get(key)!;
    if (bucket.length === 1) {
      result.push({ ...bucket[0], backup_count: 0, backups: [] });
      continue;
    }

    const sorted = [...bucket].sort(compareLiveStreamQuality);
    const primary = sorted[0];
    const seenUrls = new Set<string>([String(primary.stream_url || "").trim().toLowerCase()]);
    const backups: T[] = [];

    for (let i = 1; i < sorted.length; i++) {
      const candidate = sorted[i];
      const normUrl = String(candidate.stream_url || "").trim().toLowerCase();
      if (normUrl && seenUrls.has(normUrl)) continue;
      if (normUrl) seenUrls.add(normUrl);
      backups.push(candidate);
    }

    result.push({
      ...primary,
      backup_count: backups.length,
      backups: backups.slice(0, maxBackupsPerChannel),
    });
  }

  return result;
}
