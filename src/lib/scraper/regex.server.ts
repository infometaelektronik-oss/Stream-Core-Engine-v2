// Akıllı URL ayıklayıcı (Madde 5) + isim temizleme (Madde 7) + kategori (Madde 13) + VyseTV Unpacker/Decoders
import crypto from "node:crypto";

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

export function isVerticalDimensions(width: number, height: number): boolean {
  return Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > width;
}

export function isVerticalVideoUrl(url = ""): boolean {
  const lower = (url || "").toLowerCase();
  if (!lower) return false;
  if (/(?:\/|[._-])(?:vertical|portrait|reels?|shorts)(?:\b|[/_.-?])/i.test(lower)) return true;
  if (/(?:^|[/_.-])(?:608x1080|720x1280|406x720|576x1024|480x854|360x640|540x960|1080x1920)(?:[/_.-?]|$)/i.test(lower)) {
    return true;
  }
  if (/(?:tiktok\.com|instagram\.com\/reels?|fb\.watch|youtube\.com\/shorts)/i.test(lower)) {
    return true;
  }
  const dimMatch = lower.match(/(?:^|[/_.-])(\d{3,4})x(\d{3,4})(?:[/_.-?]|$)/);
  if (dimMatch) {
    const w = parseInt(dimMatch[1], 10);
    const h = parseInt(dimMatch[2], 10);
    if (isVerticalDimensions(w, h)) return true;
  }
  return false;
}

export function isShortOrClipStream(stream: {
  title?: string | null;
  stream_url?: string | null;
  resolution?: string | null;
  type?: string | null;
}): boolean {
  const url = String(stream.stream_url || "").trim().toLowerCase();
  const title = String(stream.title || "").trim().toLocaleLowerCase("tr-TR");
  const res = String(stream.resolution || "").trim().toLowerCase();

  if (url && isVerticalVideoUrl(url)) return true;

  if (
    url &&
    (url.includes("static-clips.fox.com") ||
      url.includes("/fts_clip/") ||
      url.includes("video.twimg.com/amplify_video/") ||
      url.includes("tiktok.com") ||
      url.includes("instagram.com/reel") ||
      url.includes("fb.watch") ||
      /(?:\/|[._-])(?:fragman|teaser|short_clip|kisa_klip|ozel-klipler)(?:\b|[/_.-?])/i.test(url) ||
      /(?:^|\/)(?:shorts|reels?|clips?)(?:\/|$)/i.test(url))
  ) {
    return true;
  }

  // Explicit vertical dimensions like "720x1280" or "608x1080"
  const resMatch = res.match(/^(\d{2,4})\s*x\s*(\d{2,4})$/);
  if (resMatch) {
    const w = parseInt(resMatch[1], 10);
    const h = parseInt(resMatch[2], 10);
    if (isVerticalDimensions(w, h)) return true;
  }

  if (
    title &&
    /(?:^|\s)(?:#shorts|#reels|#tiktok|fragman|teaser|tan[ıi]t[ıi]m|k[ıi]sa\s*klip|k[ıi]sa\s*video|kesit|dikey\s*video|vertical)(?:\b|$)/i.test(
      title
    )
  ) {
    return true;
  }

  return false;
}

export function isKanalDHomepageOrShortUrl(url = "", title = ""): boolean {
  const rawUrl = (url || "").trim();
  const cleanT = (title || "").replace(/\s+/g, " ").trim().toLowerCase();
  if (cleanT === "kanal d" || cleanT === "kanal d - anasayfa" || cleanT === "kanal d anasayfa") {
    return true;
  }
  if (!rawUrl) return false;
  try {
    const u = new URL(rawUrl);
    const host = u.hostname.toLowerCase().replace(/^www\./, "");
    if (host === "kanald.com.tr" || host.endsWith(".kanald.com.tr")) {
      const path = u.pathname.replace(/\/+$/, "");
      if (!path || path === "/anasayfa" || /^\/(shorts|kesit|manset|ozel-klipler)/i.test(path)) {
        return true;
      }
      if (/^\/embed\/[a-f0-9]{12,}$/i.test(path) && (!cleanT || /^[a-f0-9]{12,}$/i.test(cleanT) || cleanT.startsWith("kanal d"))) {
        return true;
      }
    }
  } catch {
    if (/^https?:\/\/(?:www\.)?kanald\.com\.tr\/?$/i.test(rawUrl)) return true;
  }
  return false;
}

export function parseHlsAudioLanguages(manifestText = ""): {
  hasTurkishAudio: boolean;
  hasTurkishSubtitles: boolean;
  audioLanguages: string[];
} {
  const audioLanguages: string[] = [];
  let hasTurkishAudio = false;
  let hasTurkishSubtitles = false;
  if (!manifestText || !manifestText.includes("#EXT-X-MEDIA:")) {
    return { hasTurkishAudio, hasTurkishSubtitles, audioLanguages };
  }
  const lines = manifestText.split(/\r?\n/);
  for (const line of lines) {
    if (!line.startsWith("#EXT-X-MEDIA:")) continue;
    const typeM = line.match(/TYPE=([A-Z]+)/i)?.[1]?.toUpperCase();
    const lang = (line.match(/LANGUAGE="([^"]+)"/i)?.[1] || "").trim().toLowerCase();
    const name = (line.match(/NAME="([^"]+)"/i)?.[1] || "").trim().toLowerCase();
    const uri = (line.match(/URI="([^"]+)"/i)?.[1] || "").trim().toLowerCase();
    const isTurkish =
      /^(tr|tur|trk)$/i.test(lang) ||
      /\b(tr|tur|turk|turkish|türkçe|turkce)\b/i.test(`${lang} ${name} ${uri}`);
    if (typeM === "AUDIO") {
      if (lang || name) audioLanguages.push(lang || name);
      if (isTurkish) hasTurkishAudio = true;
    } else if (typeM === "SUBTITLES") {
      if (isTurkish) hasTurkishSubtitles = true;
    }
  }
  return { hasTurkishAudio, hasTurkishSubtitles, audioLanguages };
}

/**
 * Unified 4-Tier Screening Guard
 */
export function isShortOrTrailer(
  title = "",
  url = "",
  options?: { manifestText?: string; contentLength?: number | null }
): boolean {
  if (isVerticalVideoUrl(url)) return true;
  if (isKanalDHomepageOrShortUrl(url, title)) return true;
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

/**
 * Ported from VyseTV (common.dart / scrapers.dart):
 * Unpacks Dean Edwards eval(function(p,a,c,k,e,d)...) obfuscated player scripts.
 */
export function unpackJs(source: string): string {
  if (!source || !source.includes("eval(function(p,a,c,k,e,")) return source;
  let current = source;
  const packerRe =
    /eval\(function\(p,a,c,k,e,[dr]\)\{[\s\S]*?\}\('([\s\S]*?)'\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*'([\s\S]*?)'\.split\('\|'\)/;

  for (let round = 0; round < 5; round++) {
    const m = packerRe.exec(current);
    if (!m) break;
    const payload = m[1].replace(/\\'/g, "'").replace(/\\\\/g, "\\");
    const radix = Math.max(2, Math.min(36, parseInt(m[2], 10) || 36));
    const count = parseInt(m[3], 10) || 0;
    const dict = m[4].split("|");

    const baseEncode = (num: number): string => {
      const first = num < radix ? "" : baseEncode(Math.floor(num / radix));
      const rem = num % radix;
      return first + (rem > 35 ? String.fromCharCode(rem + 29) : rem.toString(radix));
    };

    const symtab = new Map<string, string>();
    for (let c = count - 1; c >= 0; c--) {
      const key = baseEncode(c);
      symtab.set(key, dict[c] || key);
    }

    const unpacked = payload.replace(/\b\w+\b/g, (word) => symtab.get(word) ?? word);
    current = current.replace(m[0], unpacked);
  }
  return current;
}

/**
 * Ported from VyseTV (scrapers.dart):
 * Decodes VOE hidden JSON stream blobs (ROT13 -> junk strip -> base64 -> charCode - 3 -> reverse -> base64 JSON).
 */
export function decodeVoeStream(html: string): string[] {
  const out: string[] = [];
  if (!html) return out;

  const rot13 = (s: string) =>
    s.replace(/[A-Za-z]/g, (c) => {
      const base = c <= "Z" ? 65 : 97;
      return String.fromCharCode(((c.charCodeAt(0) - base + 13) % 26) + base);
    });

  const scriptMatches = Array.from(
    html.matchAll(/<script[^>]*type=["']application\/json["'][^>]*>([\s\S]*?)<\/script>/gi)
  );
  for (const m of scriptMatches) {
    const raw = (m[1] || "").trim().replace(/^\[?"|"?\]$/g, "");
    if (raw.length < 24) continue;
    try {
      const r = rot13(raw).replace(/(@\$|\^\^|~@|%\?|\*~|!!|#&)/g, "_").replace(/_/g, "");
      const b1 = Buffer.from(r, "base64").toString("latin1");
      let shifted = "";
      for (let i = 0; i < b1.length; i++) shifted += String.fromCharCode(b1.charCodeAt(i) - 3);
      const rev = shifted.split("").reverse().join("");
      const b2 = Buffer.from(rev, "base64").toString("utf8");
      const json = JSON.parse(b2);
      for (const k of ["source", "direct_access_url", "file", "hls"]) {
        if (typeof json?.[k] === "string" && /^https?:\/\//i.test(json[k])) {
          out.push(json[k]);
        }
      }
    } catch {
      /* ignore non-VOE json blobs */
    }
  }
  return Array.from(new Set(out));
}

/**
 * OpenSSL EVP_BytesToKey (MD5, 1 iter) + AES-256-CBC decryptor.
 * Decodes CryptoJS JSON cipher payloads (`{ct, iv, s}`, e.g. HotStream bePlayer)
 * AND standard OpenSSL "Salted__" base64 blobs.
 */
export function decodeCryptoJsOpenSsl(payload: string, passphrase: string): string | null {
  if (!payload || !passphrase) return null;
  try {
    const passBuf = Buffer.from(passphrase, "utf8");
    const evpKey = (salt: Buffer, keyLen = 32, ivLen = 16) => {
      let d = Buffer.alloc(0);
      let prev = Buffer.alloc(0);
      while (d.length < keyLen + ivLen) {
        prev = crypto.createHash("md5").update(Buffer.concat([prev, passBuf, salt])).digest();
        d = Buffer.concat([d, prev]);
      }
      return { key: d.subarray(0, keyLen), iv: d.subarray(keyLen, keyLen + ivLen) };
    };

    const trimmed = payload.trim();
    if (trimmed.startsWith("{")) {
      const obj = JSON.parse(trimmed) as { ct?: string; iv?: string; s?: string };
      if (!obj.ct) return null;
      const salt = obj.s ? Buffer.from(obj.s, "hex") : Buffer.alloc(0);
      const { key, iv: derivedIv } = evpKey(salt);
      const iv = obj.iv ? Buffer.from(obj.iv, "hex") : derivedIv;
      const dec = crypto.createDecipheriv("aes-256-cbc", key, iv);
      return Buffer.concat([dec.update(Buffer.from(obj.ct, "base64")), dec.final()]).toString("utf8");
    }

    const raw = Buffer.from(trimmed, "base64");
    if (raw.length > 16 && raw.subarray(0, 8).toString("ascii") === "Salted__") {
      const salt = raw.subarray(8, 16);
      const { key, iv } = evpKey(salt);
      const dec = crypto.createDecipheriv("aes-256-cbc", key, iv);
      return Buffer.concat([dec.update(raw.subarray(16)), dec.final()]).toString("utf8");
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Decodes SetPlay / FastPlay XOR obfuscation (`SPG.cerceve("b2", cipherB64, keyB64)`).
 */
export function decodeSpgCerceveUrls(html: string): string[] {
  const out: string[] = [];
  if (!html) return out;
  const rx = /SPG\.cerceve\(\s*["'][^"']+["']\s*,\s*["']([^"']+)["']\s*,\s*["']([^"']+)["']\s*\)/g;
  let m: RegExpExecArray | null;
  while ((m = rx.exec(html))) {
    try {
      const c = Buffer.from(m[1].replace(/\\\//g, "/"), "base64");
      const k = Buffer.from(m[2].replace(/\\\//g, "/"), "base64");
      if (!c.length || !k.length) continue;
      let dec = "";
      for (let i = 0; i < c.length; i++) dec += String.fromCharCode(c[i] ^ k[i % k.length]);
      for (const part of dec.split("|")) {
        if (/^https?:\/\//i.test(part.trim())) out.push(part.trim());
      }
    } catch {}
  }
  return Array.from(new Set(out));
}

/**
 * Computes FastPlay / SetPlay `X-Sp` anti-hotlink proof header from `window.SPG_A`.
 */
export function computeSpgXSpHeader(sp: string, spT: number): string {
  const r = Math.floor(2176782336 * Math.random()).toString(36);
  const inp = `${sp}|${spT}|${r}`;
  let h = 2166136261;
  for (let i = 0; i < inp.length; i++) {
    h ^= inp.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return `${spT}.${r}.${h.toString(16)}`;
}

/**
 * Ported from VyseTV (assets/plugins/helpers.js):
 * Normalizes and scores candidate titles against target movie/series names.
 */
export function normMediaTitle(s: string): string {
  return String(s || "")
    .toLowerCase()
    .replace(/['’"`]/g, "")
    .replace(/[^a-z0-9ğüşıöç]+/gi, " ")
    .trim();
}

export function titleScore(queryTitle: string, candidateTitle: string, year?: number | null): number {
  const q = normMediaTitle(queryTitle);
  const c = normMediaTitle(candidateTitle);
  if (!q || !c) return 0;
  if (q === c) return year && candidateTitle.includes(String(year)) ? 105 : 100;
  const qWords = new Set(q.split(/\s+/).filter(Boolean));
  const cWords = new Set(c.split(/\s+/).filter(Boolean));
  if (!qWords.size || !cWords.size) return 0;
  let inter = 0;
  for (const w of qWords) if (cWords.has(w)) inter++;
  const overlap = inter / Math.max(qWords.size, cWords.size);
  let score = Math.round(overlap * 85);
  if (c.includes(q)) score += 10;
  if (year && candidateTitle.includes(String(year))) score += 10;
  return Math.min(100, score);
}

/** Deep scan: raw regex + Dean Edwards unpacker + VOE decoder + SPG XOR + unescaped text + player config keys + base64 payloads. */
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

  const expanded = text.includes("eval(function(p,a,c,k,e,") ? unpackJs(text) : text;
  const un = unescapeUrls(expanded);
  for (const t of [expanded, un]) extractStreamUrls(t).forEach(add);

  // Extract relative or absolute FastPlay manifests: stream: "/manifests/.../master.txt?verify=..."
  if (base) {
    const fpMatch = un.match(/stream\s*:\s*["']([^"']*\/manifests\/[^"']+)["']/i);
    if (fpMatch?.[1]) add(fpMatch[1]);
  }

  for (const voe of decodeVoeStream(expanded)) add(voe);
  for (const spg of decodeSpgCerceveUrls(un)) add(spg);

  let m: RegExpExecArray | null;
  const cfg = new RegExp(CONFIG_URL_RE.source, "gi");
  while ((m = cfg.exec(un))) {
    const v = m[1];
    if (/\.(m3u8|mp4|ts|mpd|mkv|mp3)(\?|$)/i.test(v) || /\/(?:manifests\/[^?\s]+\/master\.txt|list\/[a-zA-Z0-9_-]{8,})/i.test(v)) {
      add(v);
    }
  }

  const b64 = new RegExp(B64_RE.source, "g");
  let b: RegExpExecArray | null;
  let decodes = 0;
  while ((b = b64.exec(expanded)) && decodes < 40) {
    decodes++;
    try {
      const dec = atob(b[1]);
      if (/\.(m3u8|mp4|mpd)|^https?:\/\//i.test(dec)) extractStreamUrls(unescapeUrls(dec)).forEach(add);
    } catch {
      /* not base64 */
    }
  }

  // VyseTV Base64 aHR0c... prefix scanner for plain/embedded links
  const ahr0c = expanded.match(/aHR0c[A-Za-z0-9+/=_-]{12,}/g) || [];
  for (const tok of ahr0c.slice(0, 20)) {
    try {
      const dec = Buffer.from(tok.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
      if (/^https?:\/\//i.test(dec) && /\.(m3u8|mp4|mpd|m3u|ts)|\/list\//i.test(dec)) add(dec);
    } catch {}
  }

  return Array.from(found);
}
