import { smartFetch } from "./fetch.server";
import { getSmartStreamHeaders } from "./smart-referrer";
import {
  isManifestOrPayloadShort,
  isLiveBroadcast,
  computeSpgXSpHeader,
  isVerticalDimensions,
  isVerticalVideoUrl,
  parseHlsAudioLanguages,
} from "./regex.server";

export type Variant = {
  resolution: string;
  height: number;
  width?: number;
  isVertical?: boolean;
  bandwidth: number;
  url: string | null;
};

export type SubtitleTrack = {
  groupId: string;
  name: string;
  language: string;
  uri: string;
  isDefault: boolean;
  forced: boolean;
};

export type ValidationResult = {
  ok: boolean;
  status: number;
  resolution: string;
  maxHeight: number;
  qualityTier: "FHD" | "HD" | "SD" | "AUDIO" | "unknown";
  qualityReason?: string | null;
  bitrateKbps: number | null;
  variants: Variant[];
  subtitles: SubtitleTrack[];
  isVideo: boolean;
  isLive: boolean;
  isMasterPlaylist: boolean;
  hasSeparateAudio?: boolean;
  isAudioOnly: boolean;
  isShortClip: boolean;
  isVertical?: boolean;
  audioTrackLang?: "dublaj" | "altyazili" | null;
  durationSec: number | null;
  geoBlocked: boolean;
  geoCountry: string | null;
  responseMs: number;
  segmentVerified?: boolean;
  segmentBytes?: number;
  transientFailure?: boolean;
  errorReason?: string | null;
  customHeaders: Record<string, string>;
};

/**
 * Ported from VyseTV (common.dart):
 * Returns true when an HLS master playlist defines a separate AUDIO rendition track.
 * Callers must preserve the master playlist URL instead of extracting a bare video-only variant.
 */
export function hlsAudioIsSeparate(manifestText: string): boolean {
  return /#EXT-X-MEDIA:[^\n]*TYPE=AUDIO[^\n]*URI=/i.test(manifestText || "");
}

export function tierFor(h: number): ValidationResult["qualityTier"] {
  if (h >= 1080) return "FHD";
  if (h >= 576) return "HD";
  if (h > 0) return "SD";
  return "unknown";
}

export function tierFromBitrateKbps(kbps: number | null | undefined): {
  qualityTier: ValidationResult["qualityTier"];
  resolution: string;
} {
  if (!kbps || kbps <= 0) return { qualityTier: "unknown", resolution: "auto" };
  if (kbps >= 3200) return { qualityTier: "FHD", resolution: "1080p" };
  if (kbps >= 1200) return { qualityTier: "HD", resolution: "720p" };
  if (kbps >= 250) return { qualityTier: "SD", resolution: "480p" };
  return { qualityTier: "unknown", resolution: "auto" };
}

function label(h: number) {
  if (h >= 2000) return "4K";
  if (h >= 1400) return "1440p";
  if (h >= 1000) return "1080p";
  if (h >= 700) return "720p";
  if (h >= 400) return "480p";
  return "SD";
}

export function isAudioOnlyOrSubVariantUrl(url: string): boolean {
  const lower = (url || "").toLowerCase();
  return (
    /\.(?:m4s|cmfa|cmfv|vtt|srt)(\?|$)/i.test(lower) ||
    /\/(?:video~video|eng~audio|tur~audio|[a-z]{2,3}~audio)\.(?:txt|m3u8)(\?|$)/i.test(lower) ||
    /\/(?:audio|aud)\/[^?\s]+/i.test(lower) ||
    /\/mp4a\/[^?\s]+/i.test(lower) ||
    /\/avc1\/\d+x\d+\/[^?\s]+\.(?:m3u8|mp4|m4s)(\?|$)/i.test(lower) ||
    /\/media-\d+\/stream\.m3u8(\?|$)/i.test(lower) ||
    /\/tracks-v\d+a\d+\/mono\.m3u8(\?|$)/i.test(lower) ||
    /[?&]p=stream_(?:a\d+|v\d+)/i.test(lower) ||
    /stream_a\d+%2f/i.test(lower)
  );
}

export function inferResolutionFromUrl(url: string): {
  resolution: string;
  height: number;
  qualityTier: ValidationResult["qualityTier"];
} {
  const lower = (url || "").toLowerCase();
  if (/(?<!\d)(?:3840x2160|2160p|4k|uhd)(?!\d)/i.test(lower)) {
    return { resolution: "4K", height: 2160, qualityTier: "FHD" };
  }
  if (/(?<!\d)(?:2560x1440|1440p)(?!\d)/i.test(lower)) {
    return { resolution: "1440p", height: 1440, qualityTier: "FHD" };
  }
  if (/(?<!\d)(?:1920x1080|1080p|fullhd)(?!\d)|(?:^|[/_.-])fhd(?:[/_.-?]|$)/i.test(lower)) {
    return { resolution: "1080p", height: 1080, qualityTier: "FHD" };
  }
  if (/(?<!\d)(?:1280x720|720p)(?!\d)/i.test(lower)) {
    return { resolution: "720p", height: 720, qualityTier: "HD" };
  }
  if (/(?<!\d)(?:854x480|640x480|576p|480p)(?!\d)/i.test(lower)) {
    const h = /576/.test(lower) ? 576 : 480;
    return { resolution: `${h}p`, height: h, qualityTier: h >= 576 ? "HD" : "SD" };
  }
  if (/(?<!\d)(?:640x360|360p|480x270|270p|426x240|240p|144p)(?!\d)/i.test(lower)) {
    const h = /360/.test(lower) ? 360 : /270/.test(lower) ? 270 : /240/.test(lower) ? 240 : 144;
    return { resolution: `${h}p`, height: h, qualityTier: "SD" };
  }
  return { resolution: "unknown", height: 0, qualityTier: "unknown" };
}

const STREAM_INF = /#EXT-X-STREAM-INF:([^\n]*)\n([^\n#]+)/gi;

export function parseSubtitles(manifest: string, base: string): SubtitleTrack[] {
  const subs: SubtitleTrack[] = [];
  const SUB_REGEX = /#EXT-X-MEDIA:TYPE=SUBTITLES,([^\n]+)/gi;
  let m: RegExpExecArray | null;
  while ((m = SUB_REGEX.exec(manifest))) {
    const attrs = m[1];
    const groupId = attrs.match(/GROUP-ID="([^"]+)"/i)?.[1] || "subs";
    const name = attrs.match(/NAME="([^"]+)"/i)?.[1] || "Subtitle";
    const language = attrs.match(/LANGUAGE="([^"]+)"/i)?.[1] || "und";
    const uriRaw = attrs.match(/URI="([^"]+)"/i)?.[1];
    const isDefault = /DEFAULT=YES/i.test(attrs);
    const forced = /FORCED=YES/i.test(attrs);

    if (uriRaw) {
      let resolvedUri: string = uriRaw;
      try {
        resolvedUri = new URL(uriRaw.trim(), base).toString();
      } catch {
        /* keep raw if parsing fails */
      }
      subs.push({
        groupId,
        name,
        language,
        uri: resolvedUri,
        isDefault,
        forced,
      });
    }
  }
  return subs;
}

export function parseVariants(manifest: string, base: string): Variant[] {
  const out: Variant[] = [];
  let m: RegExpExecArray | null;
  const rx = new RegExp(STREAM_INF.source, "gi");
  while ((m = rx.exec(manifest))) {
    const attrs = m[1];
    const res = attrs.match(/RESOLUTION=(\d+)x(\d+)/i);
    const bw = attrs.match(/(?:AVERAGE-)?BANDWIDTH=(\d+)/i);
    const width = res ? parseInt(res[1], 10) : 0;
    const rawHeight = res ? parseInt(res[2], 10) : 0;
    const isVertical = isVerticalDimensions(width, rawHeight);
    let height = rawHeight;
    if (!isVertical) {
      if (width >= 3800 && height < 2160) height = 2160;
      else if (width >= 2500 && height < 1440) height = 1440;
      else if (width >= 1900 && height < 1080) height = 1080;
      else if (width >= 1260 && height < 720) height = 720;
    }
    let url: string | null = null;
    try {
      url = new URL(m[2].trim(), base).toString();
    } catch {
      /* ignore */
    }
    if (!height && url) {
      const urlInf = inferResolutionFromUrl(url);
      if (urlInf.height > 0) height = urlInf.height;
    }
    out.push({
      resolution: height ? label(height) : "auto",
      height,
      width: width || undefined,
      isVertical: isVertical || (url ? isVerticalVideoUrl(url) : false),
      bandwidth: bw ? Math.round(parseInt(bw[1], 10) / 1000) : 0,
      url,
    });
  }
  return out.sort((a, b) => (b.height - a.height) || (b.bandwidth - a.bandwidth));
}

export function extractFirstMediaSegment(
  playlistText: string,
  baseUrl: string
): { segmentUrl: string | null; durationSec: number | null; initMapUrl: string | null } {
  const lines = playlistText.split(/\r?\n/).map((l) => l.trim());
  let lastDuration: number | null = null;
  let initMapUrl: string | null = null;

  for (const line of lines) {
    if (!line) continue;
    if (line.startsWith("#EXT-X-MAP:")) {
      const m = line.match(/URI=["']([^"']+)["']/i);
      if (m) {
        try {
          initMapUrl = new URL(m[1].trim(), baseUrl).toString();
        } catch {}
      }
      continue;
    }
    if (line.startsWith("#EXTINF:")) {
      const dm = line.match(/#EXTINF:([0-9.]+)/);
      if (dm) lastDuration = parseFloat(dm[1]) || null;
      continue;
    }
    if (!line.startsWith("#")) {
      try {
        const abs = new URL(line, baseUrl).toString();
        if (/^https?:\/\//i.test(abs)) {
          return { segmentUrl: abs, durationSec: lastDuration, initMapUrl };
        }
      } catch {}
    }
  }
  return { segmentUrl: initMapUrl, durationSec: lastDuration, initMapUrl };
}

/**
 * Ported from VyseTV (IptvAliveChecker):
 * Inspects actual first bytes of a segment/video payload to confirm real media container
 * signatures (MPEG-TS 0x47x188, MP4 ftyp/moof, MKV/WebM, Ogg, FLV, AAC ADTS) and reject fake 200 HTML/JSON/XML.
 */
export function inspectBinaryMediaBytes(buf: Uint8Array): { valid: boolean; reason?: string } {
  if (!buf || buf.length === 0) return { valid: false, reason: "Boş medya segmenti (0 bayt)" };

  // Reject HTML / JSON / XML / plain-text fake 200 error pages disguised as video segments
  const headStr = Buffer.from(buf.subarray(0, Math.min(256, buf.length))).toString("utf8").trimStart().toLowerCase();
  if (
    headStr.startsWith("<!doctype") ||
    headStr.startsWith("<html") ||
    headStr.startsWith("<head") ||
    headStr.startsWith("<?xml") ||
    headStr.startsWith("<error") ||
    headStr.startsWith("{\"error") ||
    headStr.startsWith("{\"status") ||
    headStr.startsWith("404 not found") ||
    headStr.startsWith("access denied")
  ) {
    return { valid: false, reason: "Medya yerine HTML/JSON hata yanıtı döndü" };
  }

  // 1. MPEG-TS sync byte 0x47 repeating every 188 bytes (VyseTV check)
  if (buf[0] === 0x47) {
    if (buf.length >= 377 && buf[188] === 0x47 && buf[376] === 0x47) return { valid: true };
    if (buf.length >= 189 && buf[188] === 0x47) return { valid: true };
  }
  // Sometimes PNG/GIF/padding precedes an MPEG-TS sync sequence in disguised HLS segments
  for (let offset = 0; offset < Math.min(buf.length - 376, 512); offset++) {
    if (buf[offset] === 0x47 && buf[offset + 188] === 0x47 && buf[offset + 376] === 0x47) {
      return { valid: true };
    }
  }

  // 2. MP4 / fMP4 ISO BMFF container boxes (ftyp, moof, styp, free, mdat)
  if (buf.length >= 12) {
    const box = Buffer.from(buf.subarray(4, 8)).toString("ascii");
    if (box === "ftyp" || box === "moof" || box === "styp" || box === "free" || box === "mdat" || box === "moov") {
      return { valid: true };
    }
  }

  // 3. Matroska / WebM EBML header (1A 45 DF A3)
  if (buf.length >= 4 && buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) {
    return { valid: true };
  }

  // 4. OggS / FLV / ID3 / AAC ADTS / MPEG-PS / H.264 Annex-B
  const magic4 = buf.length >= 4 ? Buffer.from(buf.subarray(0, 4)).toString("ascii") : "";
  if (magic4 === "OggS" || magic4.startsWith("FLV") || magic4.startsWith("ID3") || magic4 === "RIFF") {
    return { valid: true };
  }
  if (buf.length >= 2 && buf[0] === 0xff && (buf[1] & 0xf6) === 0xf0) return { valid: true }; // AAC ADTS
  if (buf.length >= 4 && buf[0] === 0x00 && buf[1] === 0x00 && (buf[2] === 0x01 || (buf[2] === 0x00 && buf[3] === 0x01))) {
    return { valid: true };
  }

  // Non-text binary blob (e.g., AES-128 encrypted HLS segment or disguised CDN chunk)
  let printableCount = 0;
  const sampleLen = Math.min(buf.length, 128);
  for (let i = 0; i < sampleLen; i++) {
    const b = buf[i];
    if ((b >= 32 && b <= 126) || b === 9 || b === 10 || b === 13) printableCount++;
  }
  if (buf.length >= 512 && printableCount / sampleLen < 0.85) {
    return { valid: true };
  }

  return { valid: false, reason: "Geçerli video ikili (magic-byte) imzası bulunamadı" };
}

export async function probeBinarySegment(
  targetUrl: string,
  headers: Record<string, string>,
  timeoutMs = 3000,
  opts: { allowEncryptedBinary?: boolean } = {}
): Promise<{
  ok: boolean;
  status: number;
  bytes: number;
  totalBytes: number | null;
  transient: boolean;
  error?: string;
}> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), Math.max(800, timeoutMs));
  try {
    const res = await fetch(targetUrl, {
      method: "GET",
      headers: {
        ...headers,
        Range: "bytes=0-65535",
      },
      redirect: "follow",
      signal: ctrl.signal,
    });
    const transient = res.status === 429 || res.status >= 500 || res.status === 408;
    if (res.status < 200 || res.status >= 400) {
      return {
        ok: false,
        status: res.status,
        bytes: 0,
        totalBytes: null,
        transient,
        error: `HTTP ${res.status}`,
      };
    }

    let totalBytes: number | null = null;
    const cr = res.headers.get("content-range");
    if (cr) {
      const m = cr.match(/\/(\d+)\s*$/);
      if (m) totalBytes = parseInt(m[1], 10) || null;
    }
    if (!totalBytes) {
      const cl = res.headers.get("content-length");
      if (cl && res.status === 200) totalBytes = parseInt(cl, 10) || null;
    }

    const reader = res.body?.getReader();
    const collectedChunks: Uint8Array[] = [];
    let received = 0;
    if (reader) {
      try {
        while (received < 65536) {
          const { done, value } = await reader.read();
          if (done || !value) break;
          collectedChunks.push(value);
          received += value.byteLength;
          if (received >= 4096) break;
        }
      } finally {
        reader.cancel().catch(() => {});
      }
    } else {
      const buf = await res.arrayBuffer();
      collectedChunks.push(new Uint8Array(buf));
      received = buf.byteLength;
    }

    if (received === 0) {
      return { ok: false, status: res.status, bytes: 0, totalBytes, transient: false, error: "Boş medya segmenti (0 bayt)" };
    }

    const merged = new Uint8Array(received);
    let offset = 0;
    for (const chunk of collectedChunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }

    const magicCheck = inspectBinaryMediaBytes(merged);
    if (!magicCheck.valid && !opts.allowEncryptedBinary) {
      return {
        ok: false,
        status: res.status,
        bytes: received,
        totalBytes,
        transient: false,
        error: magicCheck.reason,
      };
    }

    return {
      ok: true,
      status: res.status,
      bytes: received,
      totalBytes,
      transient: false,
    };
  } catch (err: any) {
    const msg = String(err?.message || "");
    const transient = err?.name === "AbortError" || /abort|timeout|econn|network|fetch/i.test(msg);
    return {
      ok: false,
      status: 0,
      bytes: 0,
      totalBytes: null,
      transient,
      error: transient ? "Segment zaman aşımı / bağlantı hatası" : msg || "Segment okuma hatası",
    };
  } finally {
    clearTimeout(timer);
  }
}

function finalizeQualityClassification(r: ValidationResult, url: string) {
  if (r.qualityTier === "AUDIO" || r.isAudioOnly) {
    r.qualityReason = null;
    return;
  }

  if (r.maxHeight > 0 && r.qualityTier !== "unknown") {
    r.qualityReason = null;
    return;
  }

  // Fallback 1: check URL hints
  const urlHint = inferResolutionFromUrl(url);
  if (urlHint.height > 0) {
    r.maxHeight = urlHint.height;
    r.resolution = urlHint.resolution;
    r.qualityTier = urlHint.qualityTier;
    r.qualityReason = null;
    return;
  }

  // Fallback 2: estimate tier from declared/measured bitrate
  if (r.bitrateKbps && r.bitrateKbps > 0) {
    const fromBw = tierFromBitrateKbps(r.bitrateKbps);
    if (fromBw.qualityTier !== "unknown") {
      r.qualityTier = fromBw.qualityTier;
      if (!r.resolution || r.resolution === "unknown" || r.resolution === "auto") {
        r.resolution = fromBw.resolution;
      }
      r.qualityReason = `Çözünürlük etiketi yok; bitrate tahmini (${r.bitrateKbps} kbps → ${r.qualityTier})`;
      return;
    }
  }

  r.qualityTier = "unknown";
  if (!r.resolution || r.resolution === "unknown") r.resolution = "auto";
  r.qualityReason = r.isMasterPlaylist
    ? "Master manifest RESOLUTION/BANDWIDTH etiketi içermiyor"
    : "Tek varyantlı yayın; manifest ve segmentte çözünürlük/bitrate bilgisi yok";
}

function applyManifestMetadata(r: ValidationResult, manifestText: string, url: string) {
  r.isVideo = true;
  const parsedVariants = parseVariants(manifestText, url);
  const horizontalVariants = parsedVariants.filter((v) => !v.isVertical);
  const hasExplicitVerticalOnly =
    parsedVariants.length > 0 && horizontalVariants.length === 0;
  r.variants = horizontalVariants.length > 0 ? horizontalVariants : parsedVariants;
  r.subtitles = parseSubtitles(manifestText, url);
  r.isMasterPlaylist = parsedVariants.length > 0;
  r.hasSeparateAudio = hlsAudioIsSeparate(manifestText);

  const audioMeta = parseHlsAudioLanguages(manifestText);
  if (audioMeta.hasTurkishAudio) {
    r.audioTrackLang = "dublaj";
  } else if (audioMeta.hasTurkishSubtitles || r.subtitles.some((s) => /^(tr|tur)$/i.test(s.language) || /türkçe|turkce|turkish/i.test(s.name))) {
    r.audioTrackLang = "altyazili";
  }

  if (hasExplicitVerticalOnly || isVerticalVideoUrl(url)) {
    r.isVertical = true;
    r.isShortClip = true;
    r.errorReason = "Dikey video (width < height) reddedildi";
  }

  const hasEndlist = manifestText.includes("#EXT-X-ENDLIST");
  const isVodManifest = manifestText.includes("#EXT-X-PLAYLIST-TYPE:VOD");
  r.isLive = isLiveBroadcast("", url, "", manifestText);

  if (hasEndlist || isVodManifest) {
    let totalSec = 0;
    let count = 0;
    for (const m of manifestText.matchAll(/#EXTINF:([0-9.]+)/g)) {
      totalSec += parseFloat(m[1]) || 0;
      count++;
    }
    if (count > 0) {
      r.durationSec = Math.round(totalSec);
      if (totalSec < 600) {
        r.isShortClip = true;
      }
    }
  }

  if (isManifestOrPayloadShort(manifestText, null)) {
    r.isShortClip = true;
  }

  if (r.variants.length) {
    const top = r.variants[0];
    r.resolution = top.resolution;
    r.maxHeight = top.height || 0;
    r.bitrateKbps = top.bandwidth || null;
    r.qualityTier = tierFor(top.height);
  } else {
    const inferred = inferResolutionFromUrl(url);
    if (inferred.height > 0) {
      r.resolution = inferred.resolution;
      r.maxHeight = inferred.height;
      r.qualityTier = inferred.qualityTier;
    } else {
      r.resolution = "auto";
    }
  }

  if (/\/audio\/|\/mp4a\/|audio\.txt/i.test(url) && !r.isMasterPlaylist) {
    r.isAudioOnly = true;
    r.isVideo = false;
    r.qualityTier = "AUDIO";
  }

  if (/country|region|geo-?block|not available in your/i.test(manifestText)) {
    r.geoBlocked = true;
  }

  finalizeQualityClassification(r, url);
}

function isTransientHttpStatus(status: number, blocked?: boolean, errorKind?: string): boolean {
  return Boolean(
    blocked ||
      status === 0 ||
      status === 408 ||
      status === 429 ||
      status >= 500 ||
      errorKind === "timeout" ||
      errorKind === "network" ||
      errorKind === "cooldown"
  );
}

function prepareOutgoingStreamHeaders(base: Record<string, string>, needFreshXSp = true): Record<string, string> {
  const out: Record<string, string> = { ...base };
  const seed = out["X-Sp-Seed"] || out["x-sp-seed"];
  if (needFreshXSp && seed && seed.includes("|")) {
    const [sp] = seed.split("|");
    if (sp) {
      out["X-Sp"] = computeSpgXSpHeader(sp, Math.floor(Date.now() / 1000));
    }
  }
  delete out["X-Sp-Seed"];
  delete out["x-sp-seed"];
  delete out["X-FastPlay-Embed"];
  delete out["x-fastplay-embed"];
  delete out["X-FilmCehennemi-Page"];
  delete out["x-filmcehennemi-page"];
  return out;
}

export async function validateStream(
  url: string,
  referer?: string,
  country?: string,
  extraHeaders?: Record<string, string>
): Promise<ValidationResult> {
  const probeDeadline = Date.now() + 9500;
  const remBudget = (cap: number) => Math.max(1200, Math.min(cap, probeDeadline - Date.now()));

  const smartHeaders = {
    ...getSmartStreamHeaders(url, referer, extraHeaders),
    ...(extraHeaders || {}),
  };
  const r: ValidationResult = {
    ok: false,
    status: 0,
    resolution: "unknown",
    maxHeight: 0,
    qualityTier: "unknown",
    qualityReason: null,
    bitrateKbps: null,
    variants: [],
    subtitles: [],
    isVideo: false,
    isLive: false,
    isMasterPlaylist: false,
    isAudioOnly: false,
    isShortClip: false,
    isVertical: false,
    audioTrackLang: null,
    durationSec: null,
    geoBlocked: false,
    geoCountry: null,
    responseMs: 0,
    segmentVerified: false,
    segmentBytes: 0,
    transientFailure: false,
    errorReason: null,
    customHeaders: {
      ...(smartHeaders.Referer ? { Referer: smartHeaders.Referer } : {}),
      ...(smartHeaders["User-Agent"] ? { "User-Agent": smartHeaders["User-Agent"] } : {}),
      ...(extraHeaders || {}),
    },
  };

  if (isVerticalVideoUrl(url)) {
    r.isVertical = true;
    r.isShortClip = true;
    r.errorReason = "Dikey video (width < height) reddedildi";
    return r;
  }

  const isLikelyManifest =
    /\.m3u8(\?|$)/i.test(url) ||
    /\/manifests\/[^?\s]+\/master\.txt(\?|$)/i.test(url) ||
    /hotstream\.club\/(?:list|m3u)\//i.test(url) ||
    (/pilavyerplay[^/\s]*\/api\/stream\.php\?/i.test(url) && !/[?&]p=stream_/i.test(url)) ||
    Boolean(extraHeaders?.["X-Sp"] || extraHeaders?.["x-sp"] || extraHeaders?.["X-Sp-Seed"]);

  // Stage 1: URL reachable (single GET for HLS/signed manifests so one-time tokens like X-Sp aren't burned; HEAD then Range GET for direct files)
  let head = await smartFetch(url, {
    method: isLikelyManifest ? "GET" : "HEAD",
    timeoutMs: remBudget(4500),
    referer: smartHeaders.Referer,
    extraHeaders: prepareOutgoingStreamHeaders(smartHeaders, true),
    kind: "media",
    country,
    attempts: isLikelyManifest ? 1 : 2,
  });

  r.status = head.status;
  r.responseMs = head.ms;

  if (!isLikelyManifest && (head.status === 405 || head.status === 403 || head.status === 401 || head.status === 0 || head.status >= 500)) {
    const getProbe = await smartFetch(url, {
      method: "GET",
      timeoutMs: remBudget(4500),
      referer: smartHeaders.Referer,
      extraHeaders: {
        ...prepareOutgoingStreamHeaders(smartHeaders, true),
        Range: "bytes=0-4096",
      },
      kind: "media",
      country,
      attempts: 2,
    });

    if (getProbe.status >= 200 && getProbe.status < 400) {
      head = getProbe;
      r.status = getProbe.status;
      r.responseMs = getProbe.ms;
    } else if (getProbe.status > 0 || isTransientHttpStatus(getProbe.status, getProbe.blocked, getProbe.errorKind)) {
      head = getProbe;
      r.status = getProbe.status;
    }
  }

  const geo = head.headers?.get("cf-ipcountry") || head.headers?.get("x-country") || null;
  if (geo) r.geoCountry = geo.toUpperCase();
  if (r.status === 451) r.geoBlocked = true;
  if (r.status < 200 || r.status >= 400) {
    r.transientFailure = isTransientHttpStatus(r.status, head.blocked, head.errorKind);
    r.errorReason = r.status === 0 ? "Timeout veya bağlantı reddi" : `HTTP ${r.status}`;
    return r;
  }

  const rawContentLength = head.headers?.get("content-length");
  const contentLength = rawContentLength ? parseInt(rawContentLength, 10) : null;
  const ct = (head.headers?.get("content-type") ?? "").toLowerCase();

  const isManifestUrl =
    /\.m3u8(\?|$)/i.test(url) ||
    /\/manifests\/[^?\s]+\/master\.txt(\?|$)/i.test(url) ||
    (/pilavyerplay[^/\s]*\/api\/stream\.php\?/i.test(url) && !/[?&]p=stream_/i.test(url)) ||
    /mpegurl|x-mpegurl/i.test(ct) ||
    ((ct.includes("text/plain") || ct.includes("text/html")) && /\/(?:list|m3u|hls|playlist|manifest)\//i.test(url)) ||
    /hotstream\.club\/(?:list|m3u)\//i.test(url) ||
    Boolean(head.text && head.text.includes("#EXTM3U"));

  if (isManifestUrl) {
    // Stage 2: Fetch HLS manifest
    let manifestText = head.text && head.text.includes("#EXTM3U") ? head.text : null;
    if (!manifestText) {
      const body = await smartFetch(url, {
        timeoutMs: remBudget(4000),
        referer: r.customHeaders.Referer ?? referer,
        extraHeaders: prepareOutgoingStreamHeaders(smartHeaders, true),
        kind: "media",
        country,
        attempts: 1,
      });
      manifestText = body.text;
      if (!manifestText?.includes("#EXTM3U")) {
        r.transientFailure = isTransientHttpStatus(body.status, body.blocked, body.errorKind);
        r.errorReason = body.status && body.status >= 400 ? `HTTP ${body.status}` : "Geçersiz M3U8 manifest içeriği (#EXTM3U yok)";
        return r;
      }
    }

    applyManifestMetadata(r, manifestText, url);

    // Stage 3 & Stage 4: Sub-variant playlist + first media segment byte probe (within 9.5s deadline)
    if (!r.isAudioOnly && Date.now() < probeDeadline) {
      let mediaPlaylistText = manifestText;
      let mediaPlaylistBase = url;

      if (r.isMasterPlaylist && r.variants.length > 0) {
        const playableVariant =
          r.variants.find((v) => v.url && !isAudioOnlyOrSubVariantUrl(v.url)) ||
          r.variants.find((v) => Boolean(v.url));

        if (playableVariant?.url) {
          let subReferer = r.customHeaders.Referer ?? url;
          if (subReferer.length > 256) {
            try {
              subReferer = `${new URL(subReferer).origin}/`;
            } catch {
              subReferer = undefined as any;
            }
          }
          const subRes = await smartFetch(playableVariant.url, {
            timeoutMs: remBudget(3000),
            referer: subReferer,
            extraHeaders: prepareOutgoingStreamHeaders(smartHeaders, true),
            kind: "media",
            country,
            attempts: 1,
          });
          if (subRes.text?.includes("#EXTM3U")) {
            mediaPlaylistText = subRes.text;
            mediaPlaylistBase = playableVariant.url;
          } else {
            r.transientFailure = isTransientHttpStatus(subRes.status, subRes.blocked, subRes.errorKind);
            r.errorReason =
              subRes.status >= 400
                ? `Alt varyant manifest hatası (HTTP ${subRes.status})`
                : "Alt varyant manifesti okunamadı";
            return r;
          }
        }
      }

      const isEncryptedPlaylist = /#EXT-X-KEY:METHOD=AES-128/i.test(mediaPlaylistText);
      const { segmentUrl, durationSec } = extractFirstMediaSegment(mediaPlaylistText, mediaPlaylistBase);
      if (segmentUrl && Date.now() < probeDeadline) {
        const segHeaders = prepareOutgoingStreamHeaders(smartHeaders, false);
        delete segHeaders["X-Sp"];
        delete segHeaders["x-sp"];
        const segProbe = await probeBinarySegment(segmentUrl, segHeaders, remBudget(3000), {
          allowEncryptedBinary: isEncryptedPlaylist,
        });
        r.segmentBytes = segProbe.bytes;
        r.segmentVerified = segProbe.ok;

        if (!segProbe.ok) {
          r.transientFailure = segProbe.transient;
          r.errorReason = segProbe.error || `İlk medya segmenti okunamadı (HTTP ${segProbe.status})`;
          return r;
        }

        // Estimate bitrate if manifest lacked BANDWIDTH and total segment bytes + duration are known
        if (!r.bitrateKbps && segProbe.totalBytes && durationSec && durationSec > 0.4) {
          const estKbps = Math.round((segProbe.totalBytes * 8) / (durationSec * 1000));
          if (estKbps >= 50 && estKbps <= 50000) {
            r.bitrateKbps = estKbps;
            finalizeQualityClassification(r, mediaPlaylistBase);
          }
        }
      } else if (!segmentUrl && r.isMasterPlaylist) {
        // Master playlist had variants but sub-playlist listed zero segments
        r.errorReason = "Alt varyantta oynatılabilir medya segmenti yok";
        return r;
      } else {
        // Single manifest without segment lines yet; reachable #EXTM3U verified
        r.segmentVerified = true;
      }
    }
  } else if (
    /\.(mp4|ts|mkv|mpd)(\?|$)/i.test(url) ||
    /(?:filename=[^&]+\.(?:mp4|mkv|webm)|content_type=video|media_type=video)/i.test(url) ||
    /^video\/|mp2t|dash\+xml/i.test(ct)
  ) {
    r.isVideo = true;
    if (ct && !/video|octet|mpegurl|dash|mp2t|binary/i.test(ct)) {
      r.isVideo = false;
      r.errorReason = `Geçersiz medya Content-Type: ${ct}`;
      return r;
    }

    const inferred = inferResolutionFromUrl(url);
    if (inferred.height > 0) {
      r.resolution = inferred.resolution;
      r.maxHeight = inferred.height;
      r.qualityTier = inferred.qualityTier;
    }

    if (contentLength && contentLength > 0 && contentLength < 30 * 1024 * 1024) {
      r.isShortClip = true;
    }

    // Verify first media bytes for direct video URLs
    const segProbe = await probeBinarySegment(url, prepareOutgoingStreamHeaders(smartHeaders, false), remBudget(3500));
    r.segmentBytes = segProbe.bytes;
    r.segmentVerified = segProbe.ok;
    if (!segProbe.ok) {
      r.transientFailure = segProbe.transient;
      r.errorReason = segProbe.error || `Medya verisi okunamadı (HTTP ${segProbe.status})`;
      return r;
    }
    finalizeQualityClassification(r, url);
  } else if (/\.mp3(\?|$)/i.test(url)) {
    r.isVideo = false;
    r.isAudioOnly = true;
    r.qualityTier = "AUDIO";
    r.segmentVerified = true;
    finalizeQualityClassification(r, url);
  } else {
    r.isVideo = false;
    r.errorReason = `Geçersiz akış formatı (${ct || "medya değil"})`;
    return r;
  }

  if (r.isVertical) {
    r.ok = false;
    r.errorReason = r.errorReason || "Dikey video (width < height) reddedildi";
    return r;
  }

  r.ok = r.status >= 200 && r.status < 400 && (r.segmentVerified || r.isAudioOnly) && !r.isVertical;
  return r;
}
