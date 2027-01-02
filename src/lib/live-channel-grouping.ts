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

const FOREIGN_BRAND_URL_RE =
  /(?:\.(?:in|pe|cl|ro|mk|es|ru|lk|pk|bd|id|gh|nl|hu|pl|gr|de|fr|it|br|mx|co|ec|cr|do|gt|ve|py|bo|nz|ar|au|ca|us|uk|cz|sk|at|ch|pt|bg|ua|vn|jp|kr|cn|tw|hk|th|my|ph|sg|za|ng|ke|eg|ma|tn|dz|az)(?:[/:?#]|$)|dps\.live|atv[-_]?sur|unlimited\d+-[a-z]{2}\.|test_atv_(?:hungary|spirit|sk|cz|pl|hu)|hungary|postatv|mariatvcdn|amelbatv|streamhispanatv|sonarbanglatv|tangotv|ottlive|voxtvhd|al-zahratv|shockmedia|emisoras\.tv|tanitweb|lequipe|bucovinatv|alcarria|estrellatv|amritatv|darshanatv|harekrsnatv|kappatv|diyatv|dumatv|holatv|intermediatv|jalwatv|jayatv|karibenatv|margamarga|markatv|mastvgt|megatv|chadatv|atvijf|ghanatv|manatv|bild-und-ton|30a-tv|mjunoon|itworkscdn|tustreaming|egostreaming|innovatestream|nasatv\.com\.mk|bozztv|paratv\/main\/streams\/lequipe|190\.93\.224\.42)/i;

const TR_NATIONAL_KEYS = new Set([
  "atv",
  "ntv",
  "tv8",
  "tv8.5",
  "now tv",
  "now",
  "show tv",
  "star tv",
  "kanal d",
  "kanal 7",
  "beyaz tv",
  "teve2",
  "tlc türkiye",
  "tlc",
  "dmax türkiye",
  "dmax",
  "a haber",
  "a spor",
  "a para",
  "a2",
  "a2 tv",
  "trt 1",
  "trt 2",
  "trt haber",
  "trt spor",
  "trt belgesel",
  "trt çocuk",
  "trt müzik",
  "trt türk",
  "cnn türk",
  "habertürk tv",
  "halk tv",
  "tele1",
  "sözcü tv",
  "24 tv",
  "tv100",
]);

const KNOWN_TR_CDN_RE =
  /(?:turknet\.ercdn\.net|tmgrup|atv\.com\.tr|tmdcdn|duhnet\.tv|yayin\.com\.tr|santraltr\.com|canlitv|trt\.net\.tr|medya\.trt|daioncdn\.net|blutv|dsmartgo|tabii\.com|tvplus\.com\.tr|puhutv|showtv\.com\.tr|startv\.com\.tr|kanald\.com\.tr|nowtv\.com\.tr|tv8\.com\.tr|kanal7\.com|beyaztv\.com\.tr|ntv\.com\.tr|haberturk\.com|cnnturk\.com|halktv\.com\.tr|tele1\.com\.tr|sozcu\.com\.tr|tv100\.com|tgrthaber|mncdn\.com|cinergroup|ercdn\.com|aksu\.tv|power\.com\.tr|kralmuzik)/i;

export function isForeignBackupCandidate(row: GroupableStream, channelKey: string): boolean {
  const geo = String(row.geo_country || "").trim().toUpperCase();
  const url = String(row.stream_url || "").trim().toLowerCase();
  const isTrBrand = TR_NATIONAL_KEYS.has(channelKey);

  // Explicit foreign geo_country always keeps a stream out of another country's bucket
  if (isTrBrand && geo && geo !== "TR" && geo !== "INT" && geo !== "UNKNOWN") {
    return true;
  }

  // Known foreign URL/domain/channel signatures should never merge into TR national channels
  if (isTrBrand && url && FOREIGN_BRAND_URL_RE.test(url)) {
    return true;
  }

  // For ambiguous short acronyms like "atv" / "ntv", ALWAYS require a clean standalone token
  // (prevents alanyatv, silatv, vivatv, postatv, megatv even on Turkish CDN hosts)
  if (isTrBrand && (channelKey === "atv" || channelKey === "ntv") && url) {
    const tokenRe =
      channelKey === "atv"
        ? /(?:^|[/._-])atv(?:_?(?:hd|fhd|tr|live|1080p?|720p?|480p?|360p?))?(?:$|[/._-])/i
        : /(?:^|[/._-])ntv(?:_?(?:hd|fhd|tr|live|1080p?|720p?|480p?|360p?))?(?:$|[/._-])/i;
    if (!tokenRe.test(url)) {
      return true;
    }
  }

  return false;
}

/**
 * Returns a canonical grouping key for named Live TV channels, or null when a row
 * is unidentified / a playlist dump and should never be merged with others.
 */
export function normalizeLiveChannelKey(title: string | null | undefined): string | null {
  const raw = String(title || "").trim();
  if (!raw || raw.length < 2) return null;
  if (UNGROUPABLE_RE.test(raw)) return null;
  if (PLAYLIST_TITLE_RE.test(raw)) return null;

  // Preserve explicit non-TR country codes like (AT), (HU), (PE), (DE), (US) so foreign variants never merge
  let countrySuffix = "";
  const countryHint = raw.match(/\(([A-Z]{2})\)|\[([A-Z]{2})\]/);
  if (countryHint) {
    const code = (countryHint[1] || countryHint[2] || "").toUpperCase();
    if (code && code !== "TR" && code !== "HD" && code !== "SD" && code !== "4K" && code !== "TV") {
      countrySuffix = `:${code.toLowerCase()}`;
    }
  }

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
    normalized = raw.toLocaleLowerCase("tr-TR").replace(/[^a-z0-9çğıöşü]+/g, " ").trim();
  }
  if (!normalized || normalized.length < 2 || UNGROUPABLE_RE.test(normalized)) {
    return null;
  }
  return `${normalized}${countrySuffix}`;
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

  // Prefer verified Turkish CDN sources when comparing Turkish national channels
  const aTr = KNOWN_TR_CDN_RE.test(String(a.stream_url || "")) ? 1 : 0;
  const bTr = KNOWN_TR_CDN_RE.test(String(b.stream_url || "")) ? 1 : 0;
  if (bTr !== aTr) return bTr - aTr;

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
 * Unidentified titles (e.g. "Bilinmeyen") and foreign/mislabeled candidates
 * stay separate so Turkish national channels never accumulate foreign backups.
 */
export function groupLiveChannelBackups<T extends GroupableStream>(
  rows: T[],
  maxBackupsPerChannel = 15
): GroupedStream<T>[] {
  const groups = new Map<string, T[]>();
  const orderedKeys: string[] = [];

  for (const row of rows) {
    const channelKey = normalizeLiveChannelKey(row.title);
    let mapKey: string;
    if (!channelKey) {
      mapKey = `id:${row.id}`;
    } else if (isForeignBackupCandidate(row, channelKey)) {
      const geo = String(row.geo_country || "INT").trim().toUpperCase();
      mapKey = `foreign:${geo}:${row.id}`;
    } else {
      const geo = String(row.geo_country || "").trim().toUpperCase();
      const geoScope = geo && geo !== "INT" && geo !== "UNKNOWN" ? `:${geo.toLowerCase()}` : "";
      mapKey = `ch:${channelKey}${channelKey.includes(":") ? "" : geoScope}`;
    }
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
