// Robust parser for Extended M3U / M3U8 playlists.
// Extracts structured channel metadata (#EXTINF, tvg-name, tvg-logo, group-title, headers)
// and handles nested master playlists with quality resolution.

export interface ParsedM3uItem {
  title: string;
  streamUrl: string;
  category: string;
  logo: string | null;
  epgId: string | null;
  qualityTier: "FHD" | "HD" | "SD" | "AUDIO" | "unknown";
  resolution: string | null;
  bitrateKbps: number | null;
  customHeaders: Record<string, string>;
  rawExtInf?: string;
}

export interface ParsedPlaylistResult {
  isMasterPlaylist: boolean;
  items: ParsedM3uItem[];
  totalChannels: number;
}

function tierFromHeight(h: number): ParsedM3uItem["qualityTier"] {
  if (h >= 1080) return "FHD";
  if (h >= 576) return "HD";
  if (h > 0) return "SD";
  return "unknown";
}

function tierFromBitrate(kbps: number | null): ParsedM3uItem["qualityTier"] {
  if (!kbps || kbps <= 0) return "unknown";
  if (kbps >= 3200) return "FHD";
  if (kbps >= 1200) return "HD";
  if (kbps >= 250) return "SD";
  return "unknown";
}

function inferTierFromText(text: string): { tier: ParsedM3uItem["qualityTier"]; resolution: string | null } {
  const lower = (text || "").toLowerCase();
  if (/(?<!\d)(?:3840x2160|2160p|4k|uhd)(?!\d)/i.test(lower)) return { tier: "FHD", resolution: "4K" };
  if (/(?<!\d)(?:2560x1440|1440p)(?!\d)/i.test(lower)) return { tier: "FHD", resolution: "1440p" };
  if (/(?<!\d)(?:1920x1080|1080p|full\s*hd|fhd)(?!\d)/i.test(lower)) return { tier: "FHD", resolution: "1080p" };
  if (/(?<!\d)(?:1280x720|720p)(?!\d)|\bhd\b/i.test(lower)) return { tier: "HD", resolution: "720p" };
  if (/(?<!\d)(?:576p|480p|854x480|640x480)(?!\d)/i.test(lower)) return { tier: "SD", resolution: /576p/.test(lower) ? "576p" : "480p" };
  if (/(?<!\d)(?:360p|270p|240p|144p)(?!\d)|\bsd\b/i.test(lower)) return { tier: "SD", resolution: "360p" };
  if (/\b(?:radio|radyo)\b/i.test(lower)) return { tier: "AUDIO", resolution: "audio" };
  return { tier: "unknown", resolution: null };
}

/**
 * Parses full extended M3U/M3U8 text into rich stream items.
 */
export function parseM3uExtended(content: string, baseUrl?: string): ParsedPlaylistResult {
  const lines = content.split(/\r?\n/).map((l) => l.trim());
  const items: ParsedM3uItem[] = [];
  let isMasterPlaylist = false;

  let currentTitle = "";
  let currentCategory = "Diğer";
  let currentLogo: string | null = null;
  let currentEpgId: string | null = null;
  let currentHeaders: Record<string, string> = {};
  let currentResolution: string | null = null;
  let currentBitrate: number | null = null;
  let currentTier: ParsedM3uItem["qualityTier"] = "unknown";
  let rawExtInf = "";

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line) continue;

    // Detect master playlist variant tag
    if (line.startsWith("#EXT-X-STREAM-INF:")) {
      isMasterPlaylist = true;
      const resMatch = line.match(/RESOLUTION=(\d+)x(\d+)/i);
      const bwMatch = line.match(/(?:AVERAGE-)?BANDWIDTH=(\d+)/i);

      if (resMatch) {
        const w = parseInt(resMatch[1], 10);
        let height = parseInt(resMatch[2], 10);
        if (w >= 3800 && height < 2160) height = 2160;
        else if (w >= 2500 && height < 1440) height = 1440;
        else if (w >= 1900 && height < 1080) height = 1080;
        else if (w >= 1260 && height < 720) height = 720;
        currentResolution = `${w}x${height}`;
        currentTier = tierFromHeight(height);
      }
      if (bwMatch) {
        currentBitrate = Math.round(parseInt(bwMatch[1], 10) / 1000);
        if (currentTier === "unknown") {
          currentTier = tierFromBitrate(currentBitrate);
        }
      }
      continue;
    }

    // Parse #EXTVLCOPT headers (commonly used in IPTV lists)
    if (line.startsWith("#EXTVLCOPT:")) {
      const opt = line.slice(11).trim();
      const eqIdx = opt.indexOf("=");
      if (eqIdx !== -1) {
        const key = opt.slice(0, eqIdx).trim().toLowerCase();
        const val = opt.slice(eqIdx + 1).trim();
        if (key === "http-referrer" || key === "http-referer") {
          currentHeaders["Referer"] = val;
        } else if (key === "http-user-agent") {
          currentHeaders["User-Agent"] = val;
        }
      }
      continue;
    }

    // Parse #EXTHTTP headers
    if (line.startsWith("#EXTHTTP:")) {
      try {
        const jsonStr = line.slice(9).trim();
        const parsed = JSON.parse(jsonStr);
        if (typeof parsed === "object" && parsed !== null) {
          Object.assign(currentHeaders, parsed);
        }
      } catch {
        /* ignore */
      }
      continue;
    }

    // Parse #EXTINF metadata
    if (line.startsWith("#EXTINF:")) {
      rawExtInf = line;
      const lastComma = line.lastIndexOf(",");
      if (lastComma !== -1) {
        currentTitle = line.slice(lastComma + 1).trim();
      }

      const tvgName = line.match(/tvg-name=["']([^"']+)["']/i);
      const tvgLogo = line.match(/tvg-logo=["']([^"']+)["']/i);
      const groupTitle = line.match(/group-title=["']([^"']+)["']/i);
      const tvgId = line.match(/tvg-id=["']([^"']+)["']/i);

      if (tvgName && (!currentTitle || currentTitle.toLowerCase() === "bilinmeyen")) {
        currentTitle = tvgName[1].trim();
      }
      if (groupTitle) {
        currentCategory = groupTitle[1].trim();
      }
      if (tvgLogo) {
        currentLogo = tvgLogo[1].trim();
      }
      if (tvgId) {
        currentEpgId = tvgId[1].trim();
      }

      const titleQuality = inferTierFromText(`${currentTitle} ${tvgName?.[1] || ""}`);
      if (titleQuality.tier !== "unknown") {
        currentTier = titleQuality.tier;
        if (!currentResolution && titleQuality.resolution) {
          currentResolution = titleQuality.resolution;
        }
      }

      continue;
    }

    // Check if line is a stream URL (not a comment)
    if (!line.startsWith("#")) {
      let fullUrl = line;
      if (baseUrl && !/^https?:\/\//i.test(fullUrl)) {
        try {
          fullUrl = new URL(fullUrl, baseUrl).toString();
        } catch {
          continue;
        }
      }

      if (/^https?:\/\//i.test(fullUrl)) {
        const lowerFull = fullUrl.toLowerCase();
        if (
          lowerFull.includes("archive.org") ||
          lowerFull.includes("tears_of_steel") ||
          lowerFull.includes("tears-of-steel") ||
          lowerFull.includes("youtube.com/watch") ||
          lowerFull.includes("youtu.be/") ||
          lowerFull.includes("setplay.sbs/player")
        ) {
          currentTitle = "";
          currentCategory = "Diğer";
          currentLogo = null;
          currentEpgId = null;
          currentHeaders = {};
          currentResolution = null;
          currentBitrate = null;
          currentTier = "unknown";
          rawExtInf = "";
          continue;
        }
        let title = currentTitle;
        if (!title || title.toLowerCase() === "bilinmeyen" || /^(stream|live|untitled)$/i.test(title)) {
          try {
            const u = new URL(fullUrl);
            const slug = u.pathname.split("/").filter(Boolean).pop() || "";
            const cleanSlug = slug.replace(/\.(m3u8|mp4|ts|m3u)$/i, "").replace(/[-_]/g, " ");
            title = cleanSlug.length > 2 ? cleanSlug.charAt(0).toUpperCase() + cleanSlug.slice(1) : u.hostname;
          } catch {
            title = "Canlı Yayın";
          }
        }

        if (currentTier === "unknown" || !currentResolution) {
          const urlHint = inferTierFromText(fullUrl);
          if (currentTier === "unknown" && urlHint.tier !== "unknown") {
            currentTier = urlHint.tier;
          }
          if (!currentResolution && urlHint.resolution) {
            currentResolution = urlHint.resolution;
          }
        }
        if (currentTier === "unknown" && currentBitrate) {
          currentTier = tierFromBitrate(currentBitrate);
        }

        items.push({
          title,
          streamUrl: fullUrl,
          category: currentCategory,
          logo: currentLogo,
          epgId: currentEpgId,
          qualityTier: currentTier,
          resolution: currentResolution,
          bitrateKbps: currentBitrate,
          customHeaders: { ...currentHeaders },
          rawExtInf,
        });
      }

      // Reset per-stream state
      currentTitle = "";
      currentCategory = "Diğer";
      currentLogo = null;
      currentEpgId = null;
      currentHeaders = {};
      currentResolution = null;
      currentBitrate = null;
      currentTier = "unknown";
      rawExtInf = "";
    }
  }

  return {
    isMasterPlaylist,
    items,
    totalChannels: items.length,
  };
}
