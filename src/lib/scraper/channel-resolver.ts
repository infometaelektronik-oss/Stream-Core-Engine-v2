// Channel Name & Category Auto-Resolver for Core Stream Engine
// Extracts clean channel names, country, and categories from stream URLs, slugs, and domains.

import { getRawDb, withTransaction } from "../db";
import { resolveDirectChannelFromUrl } from "./bulk-playlist-unpacker";

export interface ResolvedChannelInfo {
  title: string;
  normalized_title: string;
  category: string;
  geo_country: string;
  quality_tier?: string;
  resolution?: string;
}

// Known Turkish Channel Slug/Pattern Mappings
const TR_CHANNEL_RULES: Array<{
  regex: RegExp;
  title: string;
  category: string;
  quality?: string;
}> = [
  // TRT Network
  { regex: /trt[_-]?1(\b|[_.-])/i, title: "TRT 1 HD", category: "Ulusal", quality: "1080P" },
  { regex: /trt[_-]?2(\b|[_.-])/i, title: "TRT 2 HD", category: "Kültür", quality: "1080P" },
  { regex: /trt[_-]?haber(\b|[_.-])/i, title: "TRT Haber HD", category: "Haber", quality: "1080P" },
  { regex: /trt[_-]?spor[_-]?2(\b|[_.-])/i, title: "TRT Spor Yıldız HD", category: "Spor", quality: "1080P" },
  { regex: /trt[_-]?spor(\b|[_.-])/i, title: "TRT Spor HD", category: "Spor", quality: "1080P" },
  { regex: /trt[_-]?belgesel(\b|[_.-])/i, title: "TRT Belgesel HD", category: "Belgesel", quality: "1080P" },
  { regex: /trt[_-]?muzik(\b|[_.-])/i, title: "TRT Müzik HD", category: "Müzik", quality: "1080P" },
  { regex: /trt[_-]?cocuk(\b|[_.-])/i, title: "TRT Çocuk HD", category: "Çocuk", quality: "1080P" },
  { regex: /trt[_-]?avaz(\b|[_.-])/i, title: "TRT Avaz HD", category: "Kültür", quality: "1080P" },
  { regex: /trt[_-]?turk(\b|[_.-])/i, title: "TRT Türk HD", category: "Ulusal", quality: "1080P" },
  { regex: /trt[_-]?world(\b|[_.-])/i, title: "TRT World HD", category: "Haber", quality: "1080P" },
  { regex: /trt[_-]?kurdi(\b|[_.-])/i, title: "TRT Kurdî HD", category: "Kültür", quality: "1080P" },

  // Commercial Ulusal
  { regex: /kanal[_-]?d(\b|[_.-])/i, title: "Kanal D HD", category: "Ulusal", quality: "1080P" },
  { regex: /star[_-]?tv(\b|[_.-])/i, title: "Star TV HD", category: "Ulusal", quality: "1080P" },
  { regex: /show[_-]?tv(\b|[_.-])/i, title: "Show TV HD", category: "Ulusal", quality: "1080P" },
  { regex: /\batv(\b|[_.-])/i, title: "ATV HD", category: "Ulusal", quality: "1080P" },
  { regex: /tv8[._-]?bucuk|tv85(\b|[_.-])/i, title: "TV8.5 HD", category: "Eğlence", quality: "1080P" },
  { regex: /tv[_-]?8(\b|[_.-])/i, title: "TV8 HD", category: "Ulusal", quality: "1080P" },
  { regex: /now[_-]?tv|nowturkiye|fox[_-]?tv/i, title: "NOW TV HD", category: "Ulusal", quality: "1080P" },
  { regex: /beyaz[_-]?tv(\b|[_.-])/i, title: "Beyaz TV HD", category: "Ulusal", quality: "1080P" },
  { regex: /teve[_-]?2(\b|[_.-])/i, title: "teve2 HD", category: "Eğlence", quality: "1080P" },
  { regex: /kanal[_-]?7(\b|[_.-])/i, title: "Kanal 7 HD", category: "Ulusal", quality: "1080P" },
  { regex: /tv[_-]?100(\b|[_.-])/i, title: "TV100 HD", category: "Haber", quality: "1080P" },
  { regex: /flash[_-]?haber(\b|[_.-])/i, title: "Flash Haber TV", category: "Haber", quality: "1080P" },
  { regex: /sozcu[_-]?tv|szctv(\b|[_.-])/i, title: "Sözcü TV HD", category: "Haber", quality: "1080P" },

  // Haber
  { regex: /haberturk(\b|[_.-])/i, title: "Habertürk TV HD", category: "Haber", quality: "1080P" },
  { regex: /bloomberg[_-]?ht(\b|[_.-])/i, title: "Bloomberg HT HD", category: "Ekonomi", quality: "1080P" },
  { regex: /\bntv(\b|[_.-])/i, title: "NTV HD", category: "Haber", quality: "1080P" },
  { regex: /cnn[_-]?turk(\b|[_.-])/i, title: "CNN Türk HD", category: "Haber", quality: "1080P" },
  { regex: /a[_-]?haber(\b|[_.-])/i, title: "A Haber HD", category: "Haber", quality: "1080P" },
  { regex: /a[_-]?para(\b|[_.-])/i, title: "A Para HD", category: "Ekonomi", quality: "1080P" },
  { regex: /tgrt[_-]?haber(\b|[_.-])/i, title: "TGRT Haber HD", category: "Haber", quality: "1080P" },
  { regex: /bengu[_-]?turk(\b|[_.-])/i, title: "Bengü Türk TV", category: "Haber", quality: "1080P" },
  { regex: /ulke[_-]?tv(\b|[_.-])/i, title: "Ülke TV HD", category: "Haber", quality: "1080P" },
  { regex: /24[_-]?tv(\b|[_.-])/i, title: "24 TV HD", category: "Haber", quality: "1080P" },
  { regex: /haber[_-]?global(\b|[_.-])/i, title: "Haber Global HD", category: "Haber", quality: "1080P" },
  { regex: /ekol[_-]?tv(\b|[_.-])/i, title: "Ekol TV HD", category: "Haber", quality: "1080P" },

  // Spor
  { regex: /a[_-]?spor(\b|[_.-])/i, title: "A Spor HD", category: "Spor", quality: "1080P" },
  { regex: /fb[_-]?tv|fenerbahce(\b|[_.-])/i, title: "FB TV", category: "Spor", quality: "1080P" },
  { regex: /gs[_-]?tv|galatasaray(\b|[_.-])/i, title: "GS TV", category: "Spor", quality: "1080P" },
  { regex: /bjk[_-]?tv|besiktas(\b|[_.-])/i, title: "BJK TV", category: "Spor", quality: "1080P" },
  // Haber & Muhalif
  { regex: /halk[_-]?tv(\b|[_.-])/i, title: "Halk TV HD", category: "Haber", quality: "1080P" },
  { regex: /tele[_-]?1(\b|[_.-])/i, title: "TELE1 HD", category: "Haber", quality: "1080P" },
  { regex: /krt[_-]?tv|krt(\b|[_.-])/i, title: "KRT TV HD", category: "Haber", quality: "1080P" },
  { regex: /ulusal[_-]?kanal(\b|[_.-])/i, title: "Ulusal Kanal HD", category: "Haber", quality: "1080P" },
  { regex: /lider[_-]?haber(\b|[_.-])/i, title: "Lider Haber TV", category: "Haber", quality: "1080P" },

  // Spor
  { regex: /sports[_-]?tv(\b|[_.-])/i, title: "Sports TV HD", category: "Spor", quality: "1080P" },
  { regex: /beinsports[_-]?haber|bein[_-]?haber/i, title: "beIN Sports Haber HD", category: "Spor", quality: "1080P" },
  { regex: /s[_-]?sport[_-]?2/i, title: "S Sport 2 HD", category: "Spor", quality: "1080P" },
  { regex: /s[_-]?sport(\b|[_.-])/i, title: "S Sport HD", category: "Spor", quality: "1080P" },
  { regex: /tivibu[_-]?spor/i, title: "Tivibu Spor HD", category: "Spor", quality: "1080P" },
  { regex: /eurosport[_-]?2/i, title: "Eurosport 2 HD", category: "Spor", quality: "1080P" },
  { regex: /eurosport[_-]?1|eurosport(\b|[_.-])/i, title: "Eurosport 1 HD", category: "Spor", quality: "1080P" },
  { regex: /tjk[_-]?tv(\b|[_.-])/i, title: "TJK TV HD", category: "Spor", quality: "720P" },

  // Belgesel & Yaşam
  { regex: /dmax(\b|[_.-])/i, title: "DMAX HD", category: "Belgesel", quality: "1080P" },
  { regex: /\btlc(\b|[_.-])/i, title: "TLC HD", category: "Yaşam", quality: "1080P" },
  { regex: /yaban[_-]?tv(\b|[_.-])/i, title: "Yaban TV", category: "Belgesel", quality: "720P" },
  { regex: /nat[_-]?geo|national[_-]?geographic/i, title: "National Geographic HD", category: "Belgesel", quality: "1080P" },
  { regex: /discovery[_-]?channel|discovery/i, title: "Discovery Channel HD", category: "Belgesel", quality: "1080P" },

  // Müzik
  { regex: /kral[_-]?pop(\b|[_.-])/i, title: "Kral Pop TV HD", category: "Müzik", quality: "1080P" },
  { regex: /kral[_-]?tv(\b|[_.-])/i, title: "Kral TV", category: "Müzik", quality: "1080P" },
  { regex: /power[_-]?turk(\b|[_.-])/i, title: "PowerTürk TV HD", category: "Müzik", quality: "1080P" },
  { regex: /power[_-]?tv(\b|[_.-])/i, title: "Power TV HD", category: "Müzik", quality: "1080P" },
  { regex: /number[_-]?one[_-]?turk/i, title: "Number 1 Türk HD", category: "Müzik", quality: "1080P" },
  { regex: /number[_-]?one[_-]?tv/i, title: "Number 1 TV HD", category: "Müzik", quality: "1080P" },
  { regex: /dream[_-]?turk(\b|[_.-])/i, title: "Dream Türk TV", category: "Müzik", quality: "1080P" },

  // Çocuk
  { regex: /minika[_-]?cocuk(\b|[_.-])/i, title: "Minika Çocuk HD", category: "Çocuk", quality: "1080P" },
  { regex: /minika[_-]?go(\b|[_.-])/i, title: "Minika GO HD", category: "Çocuk", quality: "1080P" },
  { regex: /cartoon[_-]?network(\b|[_.-])/i, title: "Cartoon Network HD", category: "Çocuk", quality: "1080P" },

  // Yerel Kanallar & Diğer
  { regex: /vatan[_-]?tv/i, title: "Vatan TV", category: "Yerel", quality: "720P" },
  { regex: /akilli[_-]?tv/i, title: "Akıllı TV", category: "Eğlence", quality: "720P" },
  { regex: /konya[_-]?olay[_-]?tv/i, title: "Konya Olay TV", category: "Yerel", quality: "720P" },
  { regex: /bursa[_-]?olay[_-]?tv/i, title: "Bursa Olay TV", category: "Yerel", quality: "720P" },
  { regex: /ege[_-]?tv/i, title: "Ege TV", category: "Yerel", quality: "720P" },
  { regex: /kanal[_-]?33/i, title: "Kanal 33 (Mersin)", category: "Yerel", quality: "720P" },
  { regex: /kanal[_-]?3(\b|[_.-])/i, title: "Kanal 3 (Afyon)", category: "Yerel", quality: "720P" },
  { regex: /kanal[_-]?26/i, title: "Kanal 26 (Eskişehir)", category: "Yerel", quality: "720P" },
  { regex: /alta[_-]?tv/i, title: "Altaş TV (Ordu)", category: "Yerel", quality: "720P" },
  { regex: /aksu[_-]?tv/i, title: "Aksu TV (K.Maraş)", category: "Yerel", quality: "720P" },
  { regex: /kordon[_-]?tv/i, title: "Kordon TV (İzmir)", category: "Yerel", quality: "720P" },
  { regex: /cay[_-]?tv/i, title: "Çay TV (Rize)", category: "Yerel", quality: "720P" },
  { regex: /tonya[_-]?tv/i, title: "Tonya TV (Trabzon)", category: "Yerel", quality: "720P" },
  { regex: /rehber[_-]?tv/i, title: "Rehber TV", category: "Dini", quality: "720P" },
  { regex: /diyanet[_-]?tv/i, title: "Diyanet TV HD", category: "Dini", quality: "1080P" },
  { regex: /semamork[_-]?tv/i, title: "Semerkand TV HD", category: "Dini", quality: "1080P" },
];

/**
 * Clean up camelCase, kebab-case, snake_case strings into capitalized title
 */
function cleanSlugToTitle(rawSlug: string): string {
  // If Pluto TV / Samsung TV hash slug (e.g. plu-5d134a74ca91eedee1630faa)
  if (/^plu-[0-9a-f]{16,}/i.test(rawSlug)) {
    return "Pluto TV Kanalı";
  }

  // If pure UUID or MD5/SHA hash
  if (/^[0-9a-f]{16,}$/i.test(rawSlug) || /^[0-9a-f-]{32,}$/i.test(rawSlug)) {
    return "";
  }

  let s = rawSlug
    // Remove query params or file extensions
    .replace(/\.(m3u8?|ts|mpd|mp4|m4s|mkv)($|[?#].*)/i, "")
    // Remove common technical junk
    .replace(/(chunklist|playlist|master|index|chunks|live|stream|hls|supersatforum|live_tv|tracks-v1a1)/gi, "")
    // Split trailing tv, hd, fm (e.g. huachotv -> huacho tv)
    .replace(/([a-z])(tv|hd|fm)$/i, "$1 $2")
    // Split camelCase
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    // Replace separators
    .replace(/[-_+.]+/g, " ")
    .trim();

  // Remove trailing numbers or generic tokens
  s = s.replace(/\b(sd|hd|fhd|720p|1080p|480p|360p|h264|aac)\b/gi, "").trim();

  // Capitalize words
  const parts = s
    .split(/\s+/)
    .filter((w) => w.length > 0 && !/^\d+$/.test(w) && !/^[0-9a-f]{12,}$/i.test(w))
    .map((w) => {
      const lower = w.toLowerCase();
      if (lower === "tv") return "TV";
      if (lower === "hd") return "HD";
      if (lower === "trt") return "TRT";
      if (lower === "cnn") return "CNN";
      if (lower === "atv") return "ATV";
      if (lower === "ntv") return "NTV";
      if (lower === "fb") return "FB";
      if (lower === "gs") return "GS";
      if (lower === "bjk") return "BJK";
      return w.charAt(0).toUpperCase() + w.slice(1).toLowerCase();
    });

  return parts.join(" ");
}

/**
 * Analyzes a stream URL, title, and source_website to extract a real channel title, category, and country
 */
export function resolveChannelFromUrl(
  streamUrl: string,
  currentTitle = "",
  sourceWebsite = ""
): ResolvedChannelInfo | null {
  if (!streamUrl || typeof streamUrl !== "string") return null;

  const urlLower = streamUrl.toLowerCase();
  const currentTitleLower = (currentTitle || "").toLowerCase();
  const sourceLower = (sourceWebsite || "").toLowerCase();

  // 1. Check against known Turkish broadcast patterns
  for (const rule of TR_CHANNEL_RULES) {
    if (rule.regex.test(urlLower) || rule.regex.test(currentTitleLower)) {
      return {
        title: rule.title,
        normalized_title: rule.title.toLowerCase().replace(/[^a-z0-9]/g, ""),
        category: rule.category,
        geo_country: "TR",
        quality_tier: rule.quality || "1080P",
        resolution: rule.quality === "720P" ? "1280x720" : "1920x1080",
      };
    }
  }

  // Detect Country & Category hints from source_website
  let derivedCountry = "INT";
  let derivedCategory = "Genel";

  // Check country from source_website URL (e.g. /countries/ua.m3u -> UA)
  const countryMatch = sourceLower.match(/\/countries\/([a-z]{2})\.m3u/);
  if (countryMatch) {
    derivedCountry = countryMatch[1].toUpperCase();
  } else if (sourceLower.includes("turkey") || sourceLower.includes("/tr.m3u") || urlLower.endsWith(".tr") || urlLower.includes(".tr/")) {
    derivedCountry = "TR";
  }

  // Check category from source_website URL (e.g. /categories/documentary.m3u -> Belgesel)
  if (sourceLower.includes("documentary")) derivedCategory = "Belgesel";
  else if (sourceLower.includes("sport") || sourceLower.includes("futbol")) derivedCategory = "Spor";
  else if (sourceLower.includes("news")) derivedCategory = "Haber";
  else if (sourceLower.includes("music")) derivedCategory = "Müzik";
  else if (sourceLower.includes("kid") || sourceLower.includes("animation")) derivedCategory = "Çocuk";
  else if (sourceLower.includes("movie") || sourceLower.includes("cinema")) derivedCategory = "Sinema";
  else if (sourceLower.includes("series")) derivedCategory = "Dizi";
  else if (sourceLower.includes("entertainment")) derivedCategory = "Eğlence";

  // 2. Intelligent Slug & Path Extraction
  try {
    const parsed = new URL(streamUrl);
    const pathSegments = parsed.pathname.split("/").filter(Boolean);

    // Filter out file extensions and generic words
    const meaningfulSegments = pathSegments
      .filter((seg) => !/^(hls|live|stream|playlist|index|master|chunks|video|playlist\.m3u8?|chunklist\.m3u8?|manifest\.m3u8?)$/i.test(seg))
      .reverse();

    for (const segment of meaningfulSegments) {
      const cleaned = cleanSlugToTitle(segment);
      if (cleaned.length >= 3 && !/^[0-9a-f-]{16,}$/i.test(cleaned)) {
        let category = derivedCategory;
        let country = derivedCountry;

        const lower = cleaned.toLowerCase();
        if (lower.includes("spor") || lower.includes("sport")) category = "Spor";
        else if (lower.includes("haber") || lower.includes("news")) category = "Haber";
        else if (lower.includes("film") || lower.includes("cinema") || lower.includes("movie") || lower.includes("sinema")) category = "Sinema";
        else if (lower.includes("dizi") || lower.includes("series")) category = "Dizi";
        else if (lower.includes("muzik") || lower.includes("music") || lower.includes("hit")) category = "Müzik";
        else if (lower.includes("cocuk") || lower.includes("kid") || lower.includes("cartoon")) category = "Çocuk";
        else if (lower.includes("belgesel") || lower.includes("doc")) category = "Belgesel";

        if (parsed.hostname.endsWith(".tr") || lower.includes("turk") || lower.includes("turkey") || /konya|bursa|ege|antalya|izmir|ankara|istanbul/.test(lower)) {
          country = "TR";
        }

        let finalTitle = cleaned;
        if (!finalTitle.toUpperCase().includes("TV") && !finalTitle.toUpperCase().includes("CHANNEL") && !finalTitle.toUpperCase().includes("FM")) {
          finalTitle = `${finalTitle} TV`;
        }

        return {
          title: finalTitle,
          normalized_title: finalTitle.toLowerCase().replace(/[^a-z0-9]/g, ""),
          category,
          geo_country: country,
          quality_tier: "HD",
        };
      }
    }

    // 3. Subdomain / Domain Name Extraction
    // E.g. the-pet-collective-international-in.samsung.wurl.tv -> The Pet Collective
    const hostParts = parsed.hostname.split(".").filter(Boolean);
    const domainCandidates = hostParts
      .filter((p) => !/^(www|stream|streaming|live|edge|cdn|hls|cloud|servers\d+|tv|node\d+|playouts|now)$/i.test(p))
      .filter((p) => !/^[0-9a-f]{16,}$/i.test(p));

    for (const part of domainCandidates) {
      // Strip common service suffixes (e.g. -in, -us, -eu, -international)
      const stripped = part.replace(/-(international|global|us|in|eu|uk|de|tr)\b/gi, "");
      const cleaned = cleanSlugToTitle(stripped);
      if (cleaned.length >= 3 && !/^[0-9a-f-]{16,}$/i.test(cleaned) && !/streamlock|akamai|cloudfront|fastly|amagi|wurl/i.test(cleaned)) {
        let category = derivedCategory;
        let country = derivedCountry;

        const lower = cleaned.toLowerCase();
        if (lower.includes("spor") || lower.includes("sport")) category = "Spor";
        else if (lower.includes("haber") || lower.includes("news")) category = "Haber";
        else if (lower.includes("muzik") || lower.includes("music") || lower.includes("fm")) category = "Müzik";

        let finalTitle = cleaned;
        if (!finalTitle.toUpperCase().includes("TV") && !finalTitle.toUpperCase().includes("CHANNEL") && !finalTitle.toUpperCase().includes("FM")) {
          finalTitle = `${finalTitle} TV`;
        }

        return {
          title: finalTitle,
          normalized_title: finalTitle.toLowerCase().replace(/[^a-z0-9]/g, ""),
          category,
          geo_country: country,
          quality_tier: "HD",
        };
      }
    }

    // 4. Fallback Provider Channel Name
    const mainHost = parsed.hostname.replace(/^www\./, "");
    const lastSeg = pathSegments.length > 0 ? pathSegments[pathSegments.length - 1].replace(/\..*$/, "") : "";
    const cleanId = /^\d+$/.test(lastSeg) ? `#${lastSeg}` : "";
    const fallbackTitle = `${cleanSlugToTitle(mainHost)} ${cleanId} TV`.replace(/\s+/g, " ").trim();

    return {
      title: fallbackTitle,
      normalized_title: fallbackTitle.toLowerCase().replace(/[^a-z0-9]/g, ""),
      category: derivedCategory,
      geo_country: derivedCountry,
      quality_tier: "HD",
    };
  } catch {
    /* ignore invalid URL */
  }

  return null;
}

/**
 * Scans all streams labeled "Bilinmeyen", "Untitled", or bare URLs in the database
 * and updates them with clean titles, categories, and country codes in bulk.
 */
export function resolveUnknownChannelsInDb(limit = 10000): {
  scanned: number;
  resolved: number;
  samples: Array<{ oldTitle: string; newTitle: string; category: string }>;
} {
  const db = getRawDb();

  const unknowns = db.prepare(`
    SELECT id, title, stream_url, category, geo_country, source_website
    FROM autonomous_streams
    WHERE (
      lower(title) LIKE '%bilinmeyen%'
      OR lower(title) LIKE '%unknown%'
      OR lower(title) LIKE '%untitled%'
      OR lower(title) LIKE '%github.com%'
      OR lower(title) LIKE '%.m3u%'
      OR lower(title) LIKE '%hayati%'
      OR lower(title) LIKE '%mooncrown%'
      OR lower(title) LIKE '%tara%'
      OR lower(title) LIKE '%çeşitli%'
      OR lower(title) LIKE '%cesitli%'
      OR lower(title) LIKE '%master%'
      OR category = 'Bilinmeyen'
      OR category = 'Diğer'
      OR title LIKE 'http%'
      OR title = 'stream'
      OR title = 'live'
      OR length(trim(title)) <= 2
    )
    LIMIT ?
  `).all(limit) as Array<{
    id: string;
    title: string;
    stream_url: string;
    category: string;
    geo_country: string;
    source_website: string;
  }>;

  let resolvedCount = 0;
  const samples: Array<{ oldTitle: string; newTitle: string; category: string }> = [];

  const updateStmt = db.prepare(`
    UPDATE autonomous_streams
    SET title = ?,
        normalized_title = ?,
        category = ?,
        geo_country = CASE WHEN geo_country IS NULL OR geo_country = 'INT' THEN ? ELSE geo_country END,
        type = 'live_tv',
        priority = CASE WHEN ? = 'TR' THEN MAX(priority, 80) ELSE priority END,
        updated_at = ?
    WHERE id = ?
  `);

  withTransaction(db, () => {
    const nowIso = new Date().toISOString();
    for (const item of unknowns) {
      const direct = resolveDirectChannelFromUrl(item.stream_url, item.title);
      const general = resolveChannelFromUrl(item.stream_url, item.title, item.source_website);
      const resolved = direct || general;

      if (resolved && resolved.title && resolved.title !== item.title) {
        const normTitle = (resolved as any).normalized_title || resolved.title.toLowerCase().replace(/[^a-z0-9]/g, "");
        const geoCountry = (resolved as any).geo_country || "TR";
        updateStmt.run(
          resolved.title,
          normTitle,
          resolved.category,
          geoCountry,
          geoCountry,
          nowIso,
          item.id
        );
        resolvedCount++;

        if (samples.length < 20) {
          samples.push({
            oldTitle: item.title,
            newTitle: resolved.title,
            category: resolved.category,
          });
        }
      }
    }
  });

  return {
    scanned: unknowns.length,
    resolved: resolvedCount,
    samples,
  };
}

/**
 * Collapses duplicate Live TV streams (e.g. redundant Pluto TV or Star TV mirrors)
 * keeping the highest-quality / fastest primary plus up to 2 distinct CDN failover mirrors per channel.
 * Never removes VOD movies or series episodes.
 */
export function deduplicateLiveChannelsInDb(maxMirrorsPerChannel = 3): {
  groupsInspected: number;
  kept: number;
  removed: number;
  topCollapsedGroups: Array<{ group: string; before: number; after: number }>;
} {
  const db = getRawDb();
  const rows = db
    .prepare(
      `SELECT id, title, normalized_title, stream_url, category, quality_tier, response_ms, priority, geo_country, status, failover_group, updated_at
       FROM autonomous_streams
       WHERE type IN ('live', 'live_tv')
         AND status = 'active'`
    )
    .all() as Array<{
    id: string;
    title: string;
    normalized_title: string | null;
    stream_url: string;
    category: string | null;
    quality_tier: string | null;
    response_ms: number | null;
    priority: number;
    geo_country: string | null;
    status: string;
    failover_group: string | null;
    updated_at: string | null;
  }>;

  const qualityRank = (q?: string | null): number => {
    const u = (q || "").toUpperCase();
    if (u.includes("4K") || u.includes("2160") || u.includes("UHD")) return 4;
    if (u.includes("1080") || u.includes("FHD")) return 3;
    if (u.includes("720") || u.includes("HD")) return 2;
    return 1;
  };

  const genericKeys = new Set([
    "bilinmeyen",
    "unknown",
    "untitled",
    "stream",
    "channel",
    "kanal",
    "github",
    "iptv",
    "m3u",
    "m3u8",
    "test",
    "live",
    "canli",
    "yayin",
    "video",
  ]);

  const getGroupKey = (r: (typeof rows)[0]): string => {
    const raw = (r.title || "")
      .toLowerCase()
      .replace(/\[[^\]]*\]|\([^)]*\)/g, " ")
      .replace(/\b(hd|fhd|uhd|4k|sd|1080p|720p|480p|canlı|canli|izle|resmi|official|tr|tv|yedek\s*\d*)\b/g, " ")
      .replace(/[^a-z0-9ğüşıöç]+/g, "")
      .trim();
    if (raw.length >= 4 && !genericKeys.has(raw)) {
      return `${raw}:${(r.geo_country || "").toLowerCase()}`;
    }
    return `unique_${r.id}`;
  };

  const groups = new Map<string, typeof rows>();
  for (const r of rows) {
    const key = getGroupKey(r);
    const list = groups.get(key) || [];
    list.push(r);
    groups.set(key, list);
  }

  const toDeactivateIds: string[] = [];
  const toAssignGroup: Array<{ id: string; group: string }> = [];
  const topCollapsedGroups: Array<{ group: string; before: number; after: number }> = [];
  let kept = 0;

  for (const [key, list] of groups.entries()) {
    if (list.length <= maxMirrorsPerChannel) {
      kept += list.length;
      continue;
    }

    const sorted = [...list].sort((a, b) => {
      const pDiff = (b.priority || 0) - (a.priority || 0);
      if (pDiff !== 0) return pDiff;
      const qDiff = qualityRank(b.quality_tier) - qualityRank(a.quality_tier);
      if (qDiff !== 0) return qDiff;
      const rA = a.response_ms && a.response_ms > 0 ? a.response_ms : 99999;
      const rB = b.response_ms && b.response_ms > 0 ? b.response_ms : 99999;
      if (rA !== rB) return rA - rB;
      return (b.updated_at || "").localeCompare(a.updated_at || "");
    });

    const selected: typeof rows = [];
    const seenHosts = new Set<string>();

    // Pass 1: Prefer distinct CDN hosts for true failover diversity
    for (const item of sorted) {
      if (selected.length >= maxMirrorsPerChannel) break;
      let host = "";
      try {
        host = new URL(item.stream_url).hostname.replace(/^www\./, "");
      } catch {}
      if (host && !seenHosts.has(host)) {
        seenHosts.add(host);
        selected.push(item);
      }
    }

    // Pass 2: Fill remaining mirror slots up to maxMirrorsPerChannel if needed
    for (const item of sorted) {
      if (selected.length >= maxMirrorsPerChannel) break;
      if (!selected.some((s) => s.id === item.id)) {
        selected.push(item);
      }
    }

    const selectedIds = new Set(selected.map((s) => s.id));
    kept += selected.length;

    const canonicalGroup = key.split(":")[0] || key;
    for (const item of selected) {
      if (!item.failover_group) {
        toAssignGroup.push({ id: item.id, group: canonicalGroup });
      }
    }

    let removedFromGroup = 0;
    for (const item of sorted) {
      if (!selectedIds.has(item.id)) {
        toDeactivateIds.push(item.id);
        removedFromGroup++;
      }
    }

    if (removedFromGroup > 0) {
      topCollapsedGroups.push({
        group: sorted[0].title || key,
        before: list.length,
        after: selected.length,
      });
    }
  }

  if (toDeactivateIds.length > 0 || toAssignGroup.length > 0) {
    const deactivateStmt = db.prepare(
      "UPDATE autonomous_streams SET status = 'inactive', is_active = 0, quarantine_reason = 'Yedek ayna (pasif failover)' WHERE id = ?"
    );
    const updateGroupStmt = db.prepare("UPDATE autonomous_streams SET failover_group = ? WHERE id = ?");
    withTransaction(db, () => {
      for (const id of toDeactivateIds) {
        deactivateStmt.run(id);
      }
      for (const g of toAssignGroup) {
        updateGroupStmt.run(g.group, g.id);
      }
    });
  }

  topCollapsedGroups.sort((a, b) => b.before - b.after - (a.before - a.after));

  return {
    groupsInspected: groups.size,
    kept,
    removed: toDeactivateIds.length,
    topCollapsedGroups: topCollapsedGroups.slice(0, 15),
  };
}

