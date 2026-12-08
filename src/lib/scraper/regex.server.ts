// Akıllı URL ayıklayıcı (Madde 5) + isim temizleme (Madde 7) + kategori (Madde 13)
export const STREAM_RE =
  /https?:\/\/[^\s'"<>()\\]+?\.(?:m3u8|mp4|ts|mkv|mp3|mpd)(?:\?[^\s'"<>()\\]*)?/gi;
export const IFRAME_SRC_RE = /<iframe[^>]+src=["']([^"']+)["']/gi;
export const OG_IMAGE_RE = /<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i;
export const TITLE_RE = /<title[^>]*>([^<]+)<\/title>/i;
export const META_DESC_RE = /<meta[^>]+name=["']description["'][^>]+content=["']([^"']+)["']/i;

export function extractStreamUrls(text: string): string[] {
  const raw = text.match(STREAM_RE) ?? [];
  return Array.from(new Set(raw.map((u) => u.replace(/[.,;)\]}]+$/, ""))));
}

export function extractIframes(html: string, base: string): string[] {
  const out: string[] = [];
  let m: RegExpExecArray | null;
  const rx = new RegExp(IFRAME_SRC_RE.source, "gi");
  while ((m = rx.exec(html))) {
    try {
      out.push(new URL(m[1], base).toString());
    } catch {
      /* ignore */
    }
  }
  return Array.from(new Set(out));
}

const NOISE_RE =
  /(donmadan|kesintisiz|hd|full ?hd|4k|canli|canlı|izle|watch|live|stream|online|bedava|free|\|+|—|-{2,}|\d{1,2}[./]\d{1,2}[./]\d{2,4}|\[.*?\]|\(.*?\)|\bepisode\b|\bbolum\b|\bbölüm\b)/gi;

export function cleanTitle(raw: string): string {
  return (
    raw
      .replace(/&[a-z]+;/gi, " ")
      .replace(NOISE_RE, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 140) || "Bilinmeyen"
  );
}

// Keyword fallback kategorizasyon (AI'ya gitmeden önce hızlı guess)
export function guessCategory(hay: string): string {
  const s = hay.toLowerCase();
  if (/(spor|sport|bein|match|maç|fenerbah|galata|beşikta|trabzon|futbol|basket|nba)/.test(s))
    return "Spor";
  if (/(belge|documentary|nat ?geo|discovery|history|animal)/.test(s)) return "Belgesel";
  if (/(haber|news|cnn|ntv|bloom|habertürk|habertürk)/.test(s)) return "Haber";
  if (/(çocuk|cocuk|kids|cartoon|disney|nickel)/.test(s)) return "Çocuk";
  if (/(müzik|muzik|music|kral|number ?one|mtv)/.test(s)) return "Müzik";
  if (/(sinema|movie|film|cinema)/.test(s)) return "Sinema";
  if (/(dizi|series|episode|bölüm|bolum|season|sezon)/.test(s)) return "Dizi";
  if (/(kanal ?d|star|show|atv|tv8|trt|now|fox)/.test(s)) return "Ulusal";
  if (/(radio|radyo|fm)/.test(s)) return "Radyo";
  return "Diğer";
}

export function guessType(hay: string): "live_tv" | "movie" | "series" | "radio" {
  const s = hay.toLowerCase();
  if (/radio|radyo|\.mp3\b/.test(s)) return "radio";
  if (/dizi|series|episode|bölüm|bolum|season|sezon/.test(s)) return "series";
  if (/film|movie|sinema/.test(s)) return "movie";
  return "live_tv";
}

/**
 * 4-Tier Short Video, Trailer, Teaser, and Recap Screening Protocol
 * Tier 1: Lexical & Semantic Title Analysis
 * Tier 2: CDN Path & URL Architecture Analysis
 * Tier 3: Manifest / Content-Length Duration Analysis
 * Tier 4: VOD vs Live Categorization Guard
 */

export const FORBIDDEN_LEXICAL_PATTERNS = [
  // Turkish trailer, teaser, recap, and short patterns
  /\bfragman\b/i,
  /fragman\d*/i,
  /\bözet\b/i,
  /\bozet\b/i,
  /\bbölüm özeti\b/i,
  /\bbolum ozeti\b/i,
  /\bkısa\b/i,
  /\bkisa\b/i,
  /tntkisa/i,
  /\bkesit\b/i,
  /\btanıtım\b/i,
  /\btanitim\b/i,
  /\bönizleme\b/i,
  /\bonizleme\b/i,
  /\bsahne\b/i,
  /\bözel sahne\b/i,
  /\bmanşet\b/i,
  /\bmanset\b/i,
  /\bklip\b/i,
  /\bklibi\b/i,
  /\bkamera arkası\b/i,
  /\bkamera arkasi\b/i,
  /\bmini dizi kesit\b/i,

  // English / Global trailer & short video patterns
  /\btrailer\b/i,
  /\bteaser\b/i,
  /\bpreview\b/i,
  /video-preview/i,
  /\bshort\b/i,
  /\bshorts\b/i,
  /\bclip\b/i,
  /\bclips\b/i,
  /\bpromo\b/i,
  /\bpromos\b/i,
  /\bsample\b/i,
  /\bhighlight\b/i,
  /\bhighlights\b/i,
  /\bsneak peek\b/i,
  /\bfeaturette\b/i,
  /\brecap\b/i,
  /\brecaps\b/i,
];

export const FORBIDDEN_CDN_PATTERNS = [
  // Path segments
  /\/(shorts|short|trailer|trailers|ozet|ozetler|fragman|fragmanlar|teaser|clips|promos|kesit|kesitler|manset|tanitim|mini|reklam|reklam_test)\//i,
  // Filename tags
  /[_\-.](short|kisa|fragman|ozet|teaser|trailer|clip|promo|preview|sample)[_\-.\d]/i,
  // Ad slates & CDN host patterns
  /video-slate/i,
  /reklam_test/i,
  /video-preview/i,
  /preview\.[a-z0-9.-]+\.[a-z]+/i,
  /-preview\.[a-z0-9.-]+\.[a-z]+/i,
  /yt-short/i,
  /tntkisa/i,
];

/** Tier 1: Lexical title & query string check */
export function isLexicalShortOrTrailer(title = "", url = ""): boolean {
  const hay = `${title} ${url}`.toLowerCase();
  for (const pat of FORBIDDEN_LEXICAL_PATTERNS) {
    if (pat.test(hay)) return true;
  }
  return false;
}

/** Tier 2: CDN signature and path inspection */
export function isCdnShortOrTrailer(url = ""): boolean {
  for (const pat of FORBIDDEN_CDN_PATTERNS) {
    if (pat.test(url)) return true;
  }
  return false;
}

/** Tier 3: Manifest duration & payload size inspection (returns true if clip is < 600s or < 30MB) */
export function isManifestOrPayloadShort(manifestText?: string, contentLength?: number | null): boolean {
  // If manifest provided, calculate total duration of all segments
  if (manifestText && manifestText.includes("#EXTM3U")) {
    const isFiniteVod = manifestText.includes("#EXT-X-ENDLIST") || manifestText.includes("#EXT-X-PLAYLIST-TYPE:VOD");
    if (isFiniteVod) {
      const extinfMatches = manifestText.matchAll(/#EXTINF:([0-9.]+)/g);
      let totalDuration = 0;
      let segmentCount = 0;
      for (const m of extinfMatches) {
        totalDuration += parseFloat(m[1]) || 0;
        segmentCount++;
      }
      // If finite VOD playlist is shorter than 600 seconds (10 minutes), it is a teaser, trailer or short clip!
      if (segmentCount > 0 && totalDuration < 600) {
        return true;
      }
      // If segment count is tiny (< 30) with average segment < 10s
      if (segmentCount > 0 && segmentCount < 30 && totalDuration < 300) {
        return true;
      }
    }
    // Manifest is an m3u8 playlist text file (typically 1-5 KB) - do NOT test contentLength against 30MB!
    return false;
  }

  // If direct raw video payload (MP4/TS/MKV) with content length < 30 MB (31,457,280 bytes)
  if (contentLength && contentLength > 0 && contentLength < 30 * 1024 * 1024) {
    return true;
  }

  return false;
}

/**
 * Unified 4-Tier Screening Guard
 */
export function isShortOrTrailer(
  title = "",
  url = "",
  options?: { manifestText?: string; contentLength?: number | null }
): boolean {
  if (isLexicalShortOrTrailer(title, url)) return true;
  if (isCdnShortOrTrailer(url)) return true;
  if (options && isManifestOrPayloadShort(options.manifestText, options.contentLength)) return true;
  return false;
}

/**
 * Distinguishes linear Live Broadcast from VOD (movie/series).
 * Returns true if the stream is a linear TV channel, not a VOD asset.
 */
export function isLiveBroadcast(
  title = "",
  url = "",
  category = "",
  manifestText?: string
): boolean {
  const lowerTitle = title.toLowerCase();
  const lowerUrl = url.toLowerCase();
  const lowerCat = category.toLowerCase();

  // Manifest inspection takes precedence: explicit finite VOD playlists are never linear live TV
  if (manifestText && manifestText.includes("#EXTM3U")) {
    const hasEndlist = manifestText.includes("#EXT-X-ENDLIST");
    const isVod = manifestText.includes("#EXT-X-PLAYLIST-TYPE:VOD");
    if (hasEndlist || isVod) {
      return false;
    }
    if (manifestText.includes("#EXT-X-MEDIA-SEQUENCE")) {
      return true;
    }
  }

  // Known linear categories
  if (/ulusal|haber|spor|canli|canlı|yerel|dini|kultur|kültür|belgesel live/.test(lowerCat)) {
    return true;
  }

  // Title markers
  if (/\b(canlı|canli|live|hd tv|yayın|yayin)\b/i.test(lowerTitle)) {
    return true;
  }

  // Direct video files (.mp4/.mkv/.webm) are VOD unless explicitly live-tagged
  if (/\.(mp4|mkv|webm)(\?|$)/i.test(lowerUrl)) {
    return false;
  }

  // Linear indicators in URL
  if (/\/(live|canli|linear|channel)\//i.test(lowerUrl) || /live\.m3u8/i.test(lowerUrl)) {
    return true;
  }

  return false;
}

// --- Heuristic deep extraction -------------------------------------------------
export const SCRIPT_SRC_RE = /<script[^>]+src=["']([^"']+)["']/gi;
// player config keys: file:"...", source:'...', "src":"...", hls:"..."
export const CONFIG_URL_RE =
  /["'](?:file|source|src|hls|url|stream|playlist|manifest)["']\s*:\s*["']([^"']{8,})["']/gi;
export const B64_RE = /["']([A-Za-z0-9+/]{40,}={0,2})["']/g;

export function extractScripts(html: string, base: string): string[] {
  const out: string[] = [];
  let m: RegExpExecArray | null;
  const rx = new RegExp(SCRIPT_SRC_RE.source, "gi");
  while ((m = rx.exec(html))) {
    try {
      out.push(new URL(m[1], base).toString());
    } catch {
      /* ignore */
    }
  }
  return Array.from(new Set(out));
}

function unescapeUrls(text: string) {
  return text.replace(/\\\//g, "/").replace(/\\u002[fF]/g, "/").replace(/&amp;/g, "&");
}

/** Deep scan: raw regex + unescaped text + player config keys + base64 payloads. */
export function deepExtract(text: string, base?: string): string[] {
  const found = new Set<string>();
  const add = (u: string) => {
    const clean = u.replace(/[.,;)\]}'"]+$/, "");
    if (/^https?:\/\//i.test(clean)) found.add(clean);
    else if (base && clean.startsWith("/")) {
      try {
        found.add(new URL(clean, base).toString());
      } catch {
        /* ignore */
      }
    }
  };

  const un = unescapeUrls(text);
  for (const t of [text, un]) extractStreamUrls(t).forEach(add);

  let m: RegExpExecArray | null;
  const cfg = new RegExp(CONFIG_URL_RE.source, "gi");
  while ((m = cfg.exec(un))) {
    const v = m[1];
    if (/\.(m3u8|mp4|ts|mpd|mkv|mp3)(\?|$)/i.test(v)) add(v);
  }

  const b64 = new RegExp(B64_RE.source, "g");
  let b: RegExpExecArray | null;
  let decodes = 0;
  while ((b = b64.exec(text)) && decodes < 40) {
    decodes++;
    try {
      const dec = atob(b[1]);
      if (/\.(m3u8|mp4|mpd)/i.test(dec)) extractStreamUrls(unescapeUrls(dec)).forEach(add);
    } catch {
      /* not base64 */
    }
  }

  return Array.from(found);
}
