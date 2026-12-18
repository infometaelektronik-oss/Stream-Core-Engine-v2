import { getRawDb, withTransaction } from "../db";
import { stripBroadcasterAndShowNoise } from "../turkish-cinema-classifier";
import { smartFetch } from "./fetch.server";
import { cleanTitle } from "./regex.server";

const BROKEN_POSTER_PATTERNS = [
  /upload\.wikimedia\.org.*kanal_d/i,
  /upload\.wikimedia\.org\/wikipedia\/commons\//i,
  /image\.kanald\.com\.tr/i,
  /images\.unsplash\.com/i,
  /\.svg(?:\?|$)/i,
  /placeholder/i,
  /no-?poster/i,
  /default[-_]?thumb/i,
  /logo[-_]?kanal/i,
  /Grande_Illustrazione_del_Lombardo_Veneto/i,
];

export function isBrokenOrPlaceholderPoster(url?: string | null): boolean {
  const raw = (url || "").trim();
  if (!raw || !/^https?:\/\//i.test(raw)) return true;
  return BROKEN_POSTER_PATTERNS.some((re) => re.test(raw));
}

function isEpisodeFrameStillUrl(url?: string | null): boolean {
  const raw = (url || "").trim();
  if (!raw) return false;
  return (
    /img\.tv8\.com\.tr\/uploads\/icerikler\/.*620_340_/i.test(raw) ||
    /iaatv\.tmgrup\.com\.tr/i.test(raw) ||
    /mo\.ciner\.com\.tr\/video\//i.test(raw) ||
    /filmakinesi\.biz\/storage\/tmdb\/stills\//i.test(raw)
  );
}

function trToAscii(text: string): string {
  return (text || "")
    .replace(/ğ/g, "g")
    .replace(/Ğ/g, "G")
    .replace(/ü/g, "u")
    .replace(/Ü/g, "U")
    .replace(/ş/g, "s")
    .replace(/Ş/g, "S")
    .replace(/ı/g, "i")
    .replace(/İ/g, "I")
    .replace(/ö/g, "o")
    .replace(/Ö/g, "O")
    .replace(/ç/g, "c")
    .replace(/Ç/g, "C");
}

function normalizeArtworkSearchQuery(rawTitle: string): string {
  const preStripped = stripBroadcasterAndShowNoise(rawTitle || "")
    .replace(/\b\d+\.?\s*sezon.*$/gi, "")
    .replace(/\b\d+\.?\s*b[oö]l[uü]m.*$/gi, "")
    .replace(/\b\d+\.?\s*bolum.*$/gi, "")
    .replace(/\bS\d{1,2}\s*E\d{1,3}.*$/gi, "");
  return cleanTitle(preStripped)
    .replace(/\((?:tv8|atv|kanal\s*d|show\s*tv|star\s*tv|trt\s*1|now|puhutv|tabii|exxen|blutv|netflix|19\d\d|20\d\d)\)/gi, "")
    .replace(/\b(?:türkçe\s*dublaj|turkce\s*dublaj|türkçe\s*altyaz[iıİI]l[iıİI]|tek\s*parça|tek\s*parca|full\s*tek\s*par[çc]a|[iıİI]zle|full\s*hd|full|final|son\s*bölüm|son\s*[iıİI]zle|atv|1080p|720p)\b/gi, "")
    .replace(/[-–—|]+/g, " ")
    .replace(/\s+\d{1,4}$/, "")
    .replace(/\s+/g, " ")
    .trim();
}

function titleTokenSimilarity(a: string, b: string): number {
  const norm = (s: string) =>
    trToAscii(s)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .trim()
      .split(" ")
      .filter((w) => w.length >= 2);
  const ta = norm(a);
  const tb = norm(b);
  if (ta.length === 0 || tb.length === 0) return 0;
  const setB = new Set(tb);
  let matches = 0;
  for (const w of ta) {
    if (setB.has(w)) matches++;
  }
  return matches / Math.max(ta.length, tb.length);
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

async function fetchImdbPoster(titleQuery: string, mediaType?: string | null): Promise<string | null> {
  const ascii = trToAscii(titleQuery)
    .toLowerCase()
    .replace(/[^a-z0-9 ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (ascii.length < 2) return null;
  const slug = ascii.replace(/\s+/g, "_");
  const ch = slug[0] || "a";
  if (!/[a-z0-9]/.test(ch)) return null;

  const isMovie = (mediaType || "").toLowerCase() === "movie";
  const allowedQids = isMovie
    ? new Set(["movie", "feature", "tvMovie", "video"])
    : new Set(["tvSeries", "tvMiniSeries", "tvSpecial"]);

  try {
    const res = await fetch(`https://v3.sg.media-imdb.com/suggestion/${ch}/${encodeURIComponent(slug)}.json`, {
      signal: AbortSignal.timeout(3500),
      headers: { Accept: "application/json" },
    });
    if (!res.ok) return null;
    const data = (await res.json()) as {
      d?: Array<{ id?: string; l?: string; qid?: string; y?: number; i?: { imageUrl?: string; width?: number; height?: number } }>;
    };
    const candidates = (data.d || []).filter(
      (item) =>
        item.id?.startsWith("tt") &&
        item.i?.imageUrl &&
        (!item.qid || allowedQids.has(item.qid)) &&
        !isBrokenOrPlaceholderPoster(item.i.imageUrl)
    );
    for (const c of candidates) {
      if (!c.l) continue;
      const sim = titleTokenSimilarity(titleQuery, c.l);
      if (sim < 0.72) continue;
      const rawUrl = c.i!.imageUrl!;
      return rawUrl.replace(/\._V1_.*\.(jpg|jpeg|png|webp)$/i, "._V1_UX500_.$1");
    }
    // IMDb indexes Turkish titles by Turkish name and returns the English-titled hit as d[0]
    // (e.g. Tuzak -> Trap 2022 tvSeries, Kırmızı Oda -> The Red Room 2020 tvSeries, Yeraltı -> Underground 2026 tvSeries).
    if (!isMovie && candidates.length > 0 && candidates[0].qid === "tvSeries" && (!candidates[0].y || candidates[0].y >= 2005)) {
      const top = candidates[0];
      const wordCount = ascii.split(" ").filter(Boolean).length;
      if (wordCount <= 3 && top.i?.imageUrl) {
        return top.i.imageUrl.replace(/\._V1_.*\.(jpg|jpeg|png|webp)$/i, "._V1_UX500_.$1");
      }
    }
  } catch {}
  return null;
}

async function fetchWikipediaSummaryThumb(lang: "tr" | "en", titleQuery: string): Promise<string | null> {
  if (!titleQuery || titleQuery.length < 2) return null;
  const slug = encodeURIComponent(titleQuery.replace(/\s+/g, "_"));
  try {
    const res = await fetch(`https://${lang}.wikipedia.org/api/rest_v1/page/summary/${slug}`, {
      signal: AbortSignal.timeout(3500),
      headers: {
        Accept: "application/json",
        "User-Agent": "CoreStreamEngine/1.0 (+https://example.org)",
      },
    });
    if (res.ok) {
      const data = (await res.json()) as {
        title?: string;
        description?: string;
        extract?: string;
        thumbnail?: { source?: string };
        originalimage?: { source?: string };
      };
      const metaText = `${data?.title || ""} ${data?.description || ""} ${data?.extract || ""}`.toLowerCase();
      // Reject unrelated geography/person/object summaries unless clearly TV/Film/Show
      if (!/\b(dizi|film|sinema|televizyon|yarışma|program|series|show|movie|broadcast|kanal)\b/i.test(metaText)) {
        return null;
      }
      const candidate = data?.originalimage?.source || data?.thumbnail?.source || null;
      if (candidate && !isBrokenOrPlaceholderPoster(candidate)) return candidate;
    }
  } catch {}
  return null;
}

async function fetchWikipediaSearchThumb(lang: "tr" | "en", titleQuery: string): Promise<string | null> {
  if (!titleQuery || titleQuery.length < 2) return null;
  try {
    const res = await fetch(
      `https://${lang}.wikipedia.org/w/api.php?action=query&generator=search&gsrsearch=${encodeURIComponent(`${titleQuery} dizi OR film OR televizyon`)}&gsrlimit=4&prop=pageimages&piprop=original|thumbnail&pithumbsize=600&format=json`,
      {
        signal: AbortSignal.timeout(3500),
        headers: {
          Accept: "application/json",
          "User-Agent": "CoreStreamEngine/1.0 (+https://example.org)",
        },
      }
    );
    if (!res.ok) return null;
    const data = (await res.json()) as {
      query?: {
        pages?: Record<
          string,
          { index?: number; title?: string; original?: { source?: string }; thumbnail?: { source?: string } }
        >;
      };
    };
    const pages = Object.values(data?.query?.pages || {}).sort((a, b) => (a.index ?? 99) - (b.index ?? 99));
    for (const p of pages) {
      const candidate = p?.original?.source || p?.thumbnail?.source || null;
      if (!candidate || isBrokenOrPlaceholderPoster(candidate)) continue;
      if (!p.title) continue;
      // Require explicit media disambiguator OR very high title similarity
      const hasMediaMarker = /\((?:dizi|film|yarışma|televizyon|tv\s*series|program)\)/i.test(p.title);
      const cleanWpTitle = p.title.replace(/\s*\([^)]+\)\s*$/g, "").trim();
      const sim = titleTokenSimilarity(titleQuery, cleanWpTitle);
      if (sim < 0.75 || (!hasMediaMarker && sim < 0.95)) continue;
      return candidate;
    }
  } catch {}
  return null;
}

export async function resolvePosterForTitle(opts: {
  title: string;
  sourceWebsite?: string | null;
  type?: string | null;
  streamUrl?: string | null;
  preferOfficialArt?: boolean;
}): Promise<string | null> {
  const siteUrl = (opts.sourceWebsite || "").trim();
  const isPosterRichPortal = /ddizi\.|hdfilmcehennemi\.|filmakinesi\.|infilmizle\.|yesilcamtv\.|puhutv\./i.test(siteUrl);

  // 1a. For dedicated VOD portals (DDizi, FilmMakinesi, HDFilmCehennemi, InFilmizle, PuhuTV, YeşilçamTV), read poster from source page first
  if (isPosterRichPortal && !opts.preferOfficialArt && /^https?:\/\//i.test(siteUrl) && !/\.(m3u8?|mp4|mpd)(\?|$)/i.test(siteUrl)) {
    try {
      const res = await smartFetch(siteUrl, {
        kind: "document",
        timeoutMs: 4000,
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
  const asciiQuery = trToAscii(query);
  const queries = asciiQuery.toLowerCase() !== query.toLowerCase() ? [query, asciiQuery] : [query];

  // 2. IMDb Suggestion API (authentic official series & movie posters)
  const imdbImg = await fetchImdbPoster(query, opts.type);
  if (imdbImg) return imdbImg;

  // 3. TVmaze public show artwork API (series / programs)
  if ((opts.type || "").toLowerCase() !== "movie") {
    for (const qTry of queries) {
      try {
        const tvmRes = await fetch(
          `https://api.tvmaze.com/singlesearch/shows?q=${encodeURIComponent(qTry)}`,
          {
            signal: AbortSignal.timeout(3500),
            headers: { Accept: "application/json" },
          }
        );
        if (tvmRes.ok) {
          const data = (await tvmRes.json()) as { name?: string; image?: { original?: string; medium?: string } };
          const img = data?.image?.original || data?.image?.medium;
          if (img && !isBrokenOrPlaceholderPoster(img) && (!data.name || titleTokenSimilarity(qTry, data.name) >= 0.6)) {
            return img;
          }
        }
      } catch {}
    }
  }

  // 4. Apple iTunes Store public Search API (movies & shows, high-res 600x600bb)
  for (const qTry of queries) {
    try {
      const mediaParam = (opts.type || "").toLowerCase() === "movie" ? "movie" : "tvShow";
      const itRes = await fetch(
        `https://itunes.apple.com/search?term=${encodeURIComponent(qTry)}&country=tr&media=${mediaParam}&limit=2`,
        {
          signal: AbortSignal.timeout(3500),
          headers: { Accept: "application/json" },
        }
      );
      if (itRes.ok) {
        const payload = (await itRes.json()) as {
          results?: Array<{ collectionName?: string; trackName?: string; artworkUrl100?: string; artworkUrl60?: string }>;
        };
        const first = payload?.results?.[0];
        const rawArt = first?.artworkUrl100 || first?.artworkUrl60;
        const matchedName = first?.collectionName || first?.trackName || "";
        if (rawArt && (!matchedName || titleTokenSimilarity(qTry, matchedName) >= 0.5)) {
          const hiRes = rawArt.replace(/\/\d+x\d+bb\./i, "/600x600bb.");
          if (!isBrokenOrPlaceholderPoster(hiRes)) return hiRes;
        }
      }
    } catch {}
  }

  // 5. Verified Wikipedia TR & EN (requires explicit TV/film article context)
  const wpTrDizi = await fetchWikipediaSummaryThumb("tr", `${query} (dizi)`);
  if (wpTrDizi) return wpTrDizi;
  const wpTr = await fetchWikipediaSummaryThumb("tr", query);
  if (wpTr) return wpTr;
  const wpTrSearch = await fetchWikipediaSearchThumb("tr", query);
  if (wpTrSearch) return wpTrSearch;
  const wpEn = await fetchWikipediaSummaryThumb("en", asciiQuery);
  if (wpEn) return wpEn;

  // 6. Fallback to broadcaster/source og:image if no official vertical artwork found
  if (!isPosterRichPortal && /^https?:\/\//i.test(siteUrl) && !/\.(m3u8?|mp4|mpd)(\?|$)/i.test(siteUrl)) {
    try {
      const res = await smartFetch(siteUrl, {
        kind: "document",
        timeoutMs: 4000,
        attempts: 1,
        country: "TR",
      });
      if (res.status >= 200 && res.status < 400 && res.text) {
        const og = extractMetaImageFromHtml(res.text, res.finalUrl || siteUrl);
        if (og) return og;
      }
    } catch {}
  }

  return null;
}

/**
 * Stage 0: Copy authentic poster_image_url from sibling episodes/variants of the exact same series/title in DB.
 */
export function inheritSeriesPostersFromDb(): number {
  const db = getRawDb();
  const rowsWithPoster = db
    .prepare(
      `SELECT title, type, poster_image_url
       FROM autonomous_streams
       WHERE status != 'quarantined'
         AND type IN ('movie', 'series', 'program')
         AND poster_image_url IS NOT NULL
         AND trim(poster_image_url) != ''
       ORDER BY
         CASE WHEN poster_image_url LIKE '%m.media-amazon.com%' OR poster_image_url LIKE '%static.tvmaze.com%' OR poster_image_url LIKE '%mzstatic.com%' THEN 0 ELSE 1 END ASC,
         priority DESC, updated_at DESC`
    )
    .all() as Array<{ title: string; type: string; poster_image_url: string }>;

  const bestByKey = new Map<string, string>();
  const bestByTitleOnly = new Map<string, string>();
  for (const r of rowsWithPoster) {
    if (isBrokenOrPlaceholderPoster(r.poster_image_url)) continue;
    const base = normalizeArtworkSearchQuery(r.title).toLowerCase();
    if (base.length < 2) continue;
    const baseNoYear = base.replace(/\s+\b(?:19|20)\d\d$/g, "").trim();
    const typedKey = `${r.type}:${base}`;
    if (!bestByKey.has(typedKey)) bestByKey.set(typedKey, r.poster_image_url);
    if (!bestByTitleOnly.has(base)) bestByTitleOnly.set(base, r.poster_image_url);
    if (baseNoYear.length >= 2) {
      if (!bestByKey.has(`${r.type}:${baseNoYear}`)) bestByKey.set(`${r.type}:${baseNoYear}`, r.poster_image_url);
      if (!bestByTitleOnly.has(baseNoYear)) bestByTitleOnly.set(baseNoYear, r.poster_image_url);
    }
  }

  const missingRows = db
    .prepare(
      `SELECT id, title, type
       FROM autonomous_streams
       WHERE status != 'quarantined'
         AND type IN ('movie', 'series', 'program')
         AND (
           poster_image_url IS NULL
           OR trim(poster_image_url) = ''
           OR lower(poster_image_url) LIKE '%upload.wikimedia.org%'
           OR lower(poster_image_url) LIKE '%grande_illustrazione%'
           OR lower(poster_image_url) LIKE '%.svg%'
           OR lower(poster_image_url) LIKE '%image.kanald.com.tr%'
           OR lower(poster_image_url) LIKE '%images.unsplash.com%'
         )`
    )
    .all() as Array<{ id: string; title: string; type: string }>;

  let inherited = 0;
  if (missingRows.length === 0) return 0;

  const upStmt = db.prepare(`UPDATE autonomous_streams SET poster_image_url = ?, updated_at = ? WHERE id = ?`);
  const nowIso = new Date().toISOString();
  withTransaction(db, () => {
    for (const r of missingRows) {
      const base = normalizeArtworkSearchQuery(r.title).toLowerCase();
      if (base.length < 2) continue;
      const baseNoYear = base.replace(/\s+\b(?:19|20)\d\d$/g, "").trim();
      const poster =
        bestByKey.get(`${r.type}:${base}`) ||
        bestByTitleOnly.get(base) ||
        bestByKey.get(`${r.type}:${baseNoYear}`) ||
        bestByTitleOnly.get(baseNoYear);
      if (poster) {
        upStmt.run(poster, nowIso, r.id);
        inherited++;
      }
    }
  });
  return inherited;
}

export async function backfillMissingVodPosters(limit = 50): Promise<{
  checked: number;
  resolved: number;
  failed: number;
  inherited: number;
}> {
  const inherited = inheritSeriesPostersFromDb();
  const db = getRawDb();
  const rows = db
    .prepare(
      `SELECT id, title, type, stream_url, source_website, poster_image_url
       FROM autonomous_streams
       WHERE status != 'quarantined'
         AND type IN ('movie', 'series', 'program')
         AND (
           poster_image_url IS NULL
           OR trim(poster_image_url) = ''
           OR lower(poster_image_url) LIKE '%upload.wikimedia.org%'
           OR lower(poster_image_url) LIKE '%grande_illustrazione%'
           OR lower(poster_image_url) LIKE '%.svg%'
           OR lower(poster_image_url) LIKE '%image.kanald.com.tr%'
           OR lower(poster_image_url) LIKE '%images.unsplash.com%'
           OR (
             type IN ('series', 'program')
             AND (
               lower(poster_image_url) LIKE '%img.tv8.com.tr%620_340_%'
               OR lower(poster_image_url) LIKE '%iaatv.tmgrup.com.tr%'
               OR lower(poster_image_url) LIKE '%mo.ciner.com.tr/video/%'
             )
           )
         )
       ORDER BY
         CASE WHEN poster_image_url IS NULL OR trim(poster_image_url) = '' OR lower(poster_image_url) LIKE '%upload.wikimedia.org%' THEN 0 ELSE 1 END ASC,
         priority DESC, updated_at DESC
       LIMIT ?`
    )
    .all(Math.max(1, Math.min(250, limit))) as Array<{
    id: string;
    title: string;
    type: string;
    stream_url: string;
    source_website?: string | null;
    poster_image_url?: string | null;
  }>;

  if (rows.length === 0) {
    return { checked: 0, resolved: inherited, failed: 0, inherited };
  }

  // Deduplicate external lookups by normalized series/movie key so all episodes resolve from one lookup
  const uniqueTargets = new Map<
    string,
    { title: string; sourceWebsite?: string | null; type: string; streamUrl: string; hadStill: boolean }
  >();
  for (const r of rows) {
    const key = `${r.type}:${normalizeArtworkSearchQuery(r.title).toLowerCase()}`;
    if (!uniqueTargets.has(key)) {
      uniqueTargets.set(key, {
        title: r.title,
        sourceWebsite: r.source_website,
        type: r.type,
        streamUrl: r.stream_url,
        hadStill: isEpisodeFrameStillUrl(r.poster_image_url),
      });
    }
  }

  const resolvedMap = new Map<string, string | null>();
  const targetEntries = Array.from(uniqueTargets.entries());
  const CONCURRENCY = 6;
  for (let i = 0; i < targetEntries.length; i += CONCURRENCY) {
    const slice = targetEntries.slice(i, i + CONCURRENCY);
    await Promise.all(
      slice.map(async ([key, opts]) => {
        const poster = await resolvePosterForTitle({
          ...opts,
          preferOfficialArt: opts.hadStill,
        }).catch(() => null);
        // Only overwrite an episode still if we got a genuine non-still official poster
        if (opts.hadStill && (!poster || isEpisodeFrameStillUrl(poster))) {
          resolvedMap.set(key, null);
        } else {
          resolvedMap.set(key, poster);
        }
      })
    );
  }

  let checked = 0;
  let resolved = inherited;
  let failed = 0;
  const nowIso = new Date().toISOString();
  const upStmt = db.prepare(`UPDATE autonomous_streams SET poster_image_url = ?, updated_at = ? WHERE id = ?`);

  withTransaction(db, () => {
    for (const row of rows) {
      checked++;
      const key = `${row.type}:${normalizeArtworkSearchQuery(row.title).toLowerCase()}`;
      const poster = resolvedMap.get(key) ?? null;
      if (poster) {
        upStmt.run(poster, nowIso, row.id);
        resolved++;
      } else {
        failed++;
      }
    }
  });

  return { checked, resolved, failed, inherited };
}

export async function resolveAllMissingVodPosters(maxRounds = 6): Promise<{
  rounds: number;
  totalResolved: number;
  totalFailed: number;
}> {
  let rounds = 0;
  let totalResolved = 0;
  let totalFailed = 0;
  for (let i = 0; i < maxRounds; i++) {
    rounds++;
    const r = await backfillMissingVodPosters(200);
    totalResolved += r.resolved;
    totalFailed = r.failed;
    if (r.checked === 0 || (r.resolved === 0 && r.checked > 0)) {
      break;
    }
  }
  return { rounds, totalResolved, totalFailed };
}
