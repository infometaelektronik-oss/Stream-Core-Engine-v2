import { getRawDb } from "../db";
import { smartFetch } from "./fetch.server";
import { cleanTitle } from "./regex.server";

const BROKEN_POSTER_PATTERNS = [
  /upload\.wikimedia\.org.*kanal_d/i,
  /image\.kanald\.com\.tr/i,
  /images\.unsplash\.com/i,
  /\.svg(?:\?|$)/i,
  /placeholder/i,
  /no-?poster/i,
  /default[-_]?thumb/i,
  /logo[-_]? Kanal/i,
];

export function isBrokenOrPlaceholderPoster(url?: string | null): boolean {
  const raw = (url || "").trim();
  if (!raw || !/^https?:\/\//i.test(raw)) return true;
  return BROKEN_POSTER_PATTERNS.some((re) => re.test(raw));
}

function normalizeArtworkSearchQuery(rawTitle: string): string {
  return cleanTitle(rawTitle || "")
    .replace(/\b\d+\.?\s*sezon\b/gi, "")
    .replace(/\b\d+\.?\s*b[oö]l[uü]m\b/gi, "")
    .replace(/\bS\d{1,2}\s*E\d{1,3}\b/gi, "")
    .replace(/\((?:tv8|atv|kanal\s*d|show\s*tv|star\s*tv|trt\s*1|now|puhutv|19\d\d|20\d\d)\)/gi, "")
    .replace(/\b(türkçe\s*dublaj|turkce\s*dublaj|türkçe\s*altyaz[ıi]l[ıi]|tek\s*parça|izle|full\s*hd|1080p|720p)\b/gi, "")
    .replace(/[-–—|]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function extractMetaImageFromHtml(html: string, baseUrl: string): string | null {
  if (!html) return null;
  const patterns = [
    /<meta[^>]+(?:property|name)=["']og:image["'][^>]+content=["']([^"']+)["']/i,
    /<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']og:image["']/i,
    /<meta[^>]+(?:property|name)=["']twitter:image["'][^>]+content=["']([^"']+)["']/i,
    /<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']twitter:image["']/i,
    /"thumbnailUrl"\s*:\s*"([^"]+)"/i,
    /"image"\s*:\s*"(https?:\/\/[^"]+\.(?:jpg|jpeg|png|webp)[^"]*)"/i,
    /<img[^>]+class=["'][^"']*(?:poster|cover|afis|film-img|series-poster)[^"']*["'][^>]+(?:data-src|src)=["']([^"']+)["']/i,
  ];
  for (const re of patterns) {
    const m = html.match(re);
    if (m?.[1]) {
      try {
        const abs = new URL(m[1].replace(/\\\//g, "/"), baseUrl).toString();
        if (!isBrokenOrPlaceholderPoster(abs)) return abs;
      } catch {}
    }
  }
  return null;
}

export async function resolvePosterForTitle(opts: {
  title: string;
  sourceWebsite?: string | null;
  type?: string | null;
  streamUrl?: string | null;
}): Promise<string | null> {
  // 1. Source webpage OpenGraph / Twitter image / JSON-LD image
  const siteUrl = (opts.sourceWebsite || "").trim();
  if (/^https?:\/\//i.test(siteUrl) && !/\.(m3u8?|mp4|mpd)(\?|$)/i.test(siteUrl)) {
    try {
      const res = await smartFetch(siteUrl, {
        kind: "document",
        timeoutMs: 4500,
        attempts: 1,
        country: "TR",
      });
      if (res.status >= 200 && res.status < 400 && res.text) {
        const og = extractMetaImageFromHtml(res.text, res.finalUrl || siteUrl);
        if (og) return og;
      }
    } catch {}
  }

  const query = normalizeArtworkSearchQuery(opts.title);
  if (query.length < 2) return null;

  // 2. TVmaze public show artwork API (series / programs)
  if ((opts.type || "").toLowerCase() !== "movie") {
    try {
      const tvmRes = await fetch(
        `https://api.tvmaze.com/singlesearch/shows?q=${encodeURIComponent(query)}`,
        {
          signal: AbortSignal.timeout(4000),
          headers: { Accept: "application/json" },
        }
      );
      if (tvmRes.ok) {
        const data = (await tvmRes.json()) as { image?: { original?: string; medium?: string } };
        const img = data?.image?.original || data?.image?.medium;
        if (img && !isBrokenOrPlaceholderPoster(img)) return img;
      }
    } catch {}
  }

  // 3. Apple iTunes Store public Search API (movies & shows, high-res 600x600bb)
  try {
    const mediaParam = (opts.type || "").toLowerCase() === "movie" ? "movie" : "tvShow";
    const itRes = await fetch(
      `https://itunes.apple.com/search?term=${encodeURIComponent(query)}&country=tr&media=${mediaParam}&limit=2`,
      {
        signal: AbortSignal.timeout(4000),
        headers: { Accept: "application/json" },
      }
    );
    if (itRes.ok) {
      const payload = (await itRes.json()) as {
        results?: Array<{ artworkUrl100?: string; artworkUrl60?: string }>;
      };
      const first = payload?.results?.[0];
      const rawArt = first?.artworkUrl100 || first?.artworkUrl60;
      if (rawArt) {
        const hiRes = rawArt.replace(/\/\d+x\d+bb\./i, "/600x600bb.");
        if (!isBrokenOrPlaceholderPoster(hiRes)) return hiRes;
      }
    }
  } catch {}

  return null;
}

export async function backfillMissingVodPosters(limit = 30): Promise<{
  checked: number;
  resolved: number;
  failed: number;
}> {
  const db = getRawDb();
  const rows = db
    .prepare(
      `SELECT id, title, type, stream_url, source_website, poster_image_url
       FROM autonomous_streams
       WHERE status = 'active'
         AND type IN ('movie', 'series', 'program')
         AND (
           poster_image_url IS NULL
           OR trim(poster_image_url) = ''
           OR lower(poster_image_url) LIKE '%upload.wikimedia.org%kanal_d%'
           OR lower(poster_image_url) LIKE '%.svg%'
           OR lower(poster_image_url) LIKE '%image.kanald.com.tr%'
           OR lower(poster_image_url) LIKE '%images.unsplash.com%'
         )
       ORDER BY priority DESC, updated_at DESC
       LIMIT ?`
    )
    .all(Math.max(1, Math.min(120, limit))) as Array<{
    id: string;
    title: string;
    type: string;
    stream_url: string;
    source_website?: string | null;
    poster_image_url?: string | null;
  }>;

  let checked = 0;
  let resolved = 0;
  let failed = 0;
  const cacheByKey = new Map<string, string | null>();
  const upStmt = db.prepare(`UPDATE autonomous_streams SET poster_image_url = ?, updated_at = ? WHERE id = ?`);

  for (const row of rows) {
    checked++;
    const key = `${row.type}:${normalizeArtworkSearchQuery(row.title).toLowerCase()}`;
    let poster: string | null = null;
    if (cacheByKey.has(key)) {
      poster = cacheByKey.get(key) ?? null;
    } else {
      poster = await resolvePosterForTitle({
        title: row.title,
        sourceWebsite: row.source_website,
        type: row.type,
        streamUrl: row.stream_url,
      });
      cacheByKey.set(key, poster);
    }

    if (poster) {
      upStmt.run(poster, new Date().toISOString(), row.id);
      resolved++;
    } else {
      failed++;
    }
  }

  return { checked, resolved, failed };
}
