// Public Cinemeta (Stremio) Top Movie & Series Metadata Catalog Connector.
// Referenced by https://webtor.io/tr/discover?type=movie&catalog-base=cinemeta&catalog-id=top.
// Strictly uses Cinemeta's public metadata JSON endpoints (NO torrent/magnet scraping, NO Webtor streaming, NO DRM bypass).
// Stores movies, series, and individual episodes in a dedicated `cinemeta_catalog` table so metadata records
// never pollute `autonomous_streams` or degrade the live health score.

import { isStrictMovieOrSeriesItem } from "./adaptive-recon.server";
import { computeCanonicalMediaKey } from "./local-skill-browser.server";
import { getRawDb } from "../db";

export const CINEMETA_CATALOG_BASE_URL = "https://cinemeta-catalogs.strem.io/top/catalog";
export const IMDB_TITLE_BASE_URL = "https://www.imdb.com/title";

export type CinemetaMediaType = "movie" | "series" | "episode";

export interface CinemetaCatalogRow {
  id: string;
  imdbId: string;
  tmdbId: string | null;
  mediaType: CinemetaMediaType;
  title: string;
  releaseYear: number | null;
  imdbRating: number | null;
  genres: string | null;
  country: string | null;
  runtime: string | null;
  description: string | null;
  posterUrl: string | null;
  backgroundUrl: string | null;
  seasonNumber: number | null;
  episodeNumber: number | null;
  seriesImdbId: string | null;
  seriesTitle: string | null;
  releasedAt: string | null;
  refUrl: string;
  canonicalKey: string | null;
  syncedAt: string;
}

export interface CinemetaSyncSummary {
  ok: boolean;
  moviesSynced: number;
  seriesSynced: number;
  episodesSynced: number;
  enrichedStreams: number;
  errors: string[];
  durationMs: number;
  syncedAt: string;
}

const DEFAULT_HEADERS = {
  Accept: "application/json",
  "User-Agent": "CoreStreamEngine-CatalogSync/1.0",
};

const IMDB_ID_RE = /^tt\d{5,12}$/i;

export function ensureCinemetaTable(): void {
  const db = getRawDb();
  db.exec(`
    CREATE TABLE IF NOT EXISTS cinemeta_catalog (
      id TEXT PRIMARY KEY,
      imdb_id TEXT NOT NULL,
      tmdb_id TEXT,
      media_type TEXT NOT NULL,
      title TEXT NOT NULL,
      release_year INTEGER,
      imdb_rating REAL,
      genres TEXT,
      country TEXT,
      runtime TEXT,
      description TEXT,
      poster_url TEXT,
      background_url TEXT,
      season_number INTEGER,
      episode_number INTEGER,
      series_imdb_id TEXT,
      series_title TEXT,
      released_at TEXT,
      ref_url TEXT NOT NULL,
      canonical_key TEXT,
      synced_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_cm_catalog_type ON cinemeta_catalog(media_type);
    CREATE INDEX IF NOT EXISTS idx_cm_catalog_canonical ON cinemeta_catalog(canonical_key);
    CREATE INDEX IF NOT EXISTS idx_cm_catalog_series ON cinemeta_catalog(series_imdb_id, season_number, episode_number);
    CREATE INDEX IF NOT EXISTS idx_cm_catalog_imdb ON cinemeta_catalog(imdb_id);
  `);
}

export function resolveSafeHttpUrl(raw?: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || !/^https?:\/\//i.test(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

export function parseCinemetaYear(year?: unknown, releaseInfo?: unknown): number | null {
  const tryParse = (val: unknown): number | null => {
    if (typeof val === "number" && Number.isFinite(val) && val >= 1888 && val <= 2100) {
      return Math.round(val);
    }
    if (typeof val === "string") {
      const m = val.match(/\b(18\d{2}|19\d{2}|20\d{2}|2100)\b/);
      if (m) return Number(m[1]);
    }
    return null;
  };
  return tryParse(year) ?? tryParse(releaseInfo);
}

function parseRating(raw: unknown): number | null {
  const n = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(n) || n <= 0 || n > 10) return null;
  return Math.round(n * 10) / 10;
}

function normalizeText(raw: unknown, maxLen: number): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.replace(/\s+/g, " ").trim();
  if (!trimmed) return null;
  return trimmed.slice(0, maxLen);
}

function buildImdbRefUrl(imdbId: string): string {
  return `${IMDB_TITLE_BASE_URL}/${imdbId.toLowerCase()}/`;
}

/**
 * Pure parser: converts Cinemeta `metas` array into normalized movie, series, and episode rows.
 * - Strictly excludes non-IMDb/invalid IDs, trailers/shorts/music, and Season 0 extras/specials.
 * - Keeps 1 clean record per episode linked back to its parent series IMDb ID.
 */
export function parseCinemetaMetas(
  metas: unknown,
  mediaKind: "movie" | "series",
  opts: { syncedAt?: string } = {}
): CinemetaCatalogRow[] {
  const rows: CinemetaCatalogRow[] = [];
  const syncedAt = opts.syncedAt ?? new Date().toISOString();
  if (!Array.isArray(metas)) return rows;

  for (const item of metas) {
    if (!item || typeof item !== "object") continue;
    const m = item as Record<string, unknown>;
    const rawImdbId = String(m.imdb_id || m.id || "").trim();
    if (!IMDB_ID_RE.test(rawImdbId)) continue;
    const imdbId = rawImdbId.toLowerCase();

    const title = normalizeText(m.name, 220);
    if (!title) continue;

    const refUrl = buildImdbRefUrl(imdbId);
    if (!isStrictMovieOrSeriesItem(title, refUrl)) continue;

    const tmdbId =
      m.moviedb_id !== undefined && m.moviedb_id !== null && String(m.moviedb_id).trim() !== ""
        ? String(m.moviedb_id).trim().slice(0, 32)
        : null;
    const releaseYear = parseCinemetaYear(m.year, m.releaseInfo);
    const imdbRating = parseRating(m.imdbRating);
    const rawGenres = Array.isArray(m.genres) ? m.genres : Array.isArray(m.genre) ? m.genre : [];
    const genresList = rawGenres
      .map((g) => normalizeText(g, 40))
      .filter((g): g is string => Boolean(g))
      .slice(0, 8);
    const genres = genresList.length > 0 ? genresList.join(", ") : null;
    const country = normalizeText(m.country, 80);
    const runtime = normalizeText(m.runtime, 40);
    const description = normalizeText(m.description, 1000);
    const posterUrl = resolveSafeHttpUrl(m.poster);
    const backgroundUrl = resolveSafeHttpUrl(m.background);
    const releasedAt = normalizeText(m.released, 64);

    if (mediaKind === "movie") {
      rows.push({
        id: `cm_movie_${imdbId}`,
        imdbId,
        tmdbId,
        mediaType: "movie",
        title,
        releaseYear,
        imdbRating,
        genres,
        country,
        runtime,
        description,
        posterUrl,
        backgroundUrl,
        seasonNumber: null,
        episodeNumber: null,
        seriesImdbId: null,
        seriesTitle: null,
        releasedAt,
        refUrl,
        canonicalKey: computeCanonicalMediaKey({ title, type: "movie" }),
        syncedAt,
      });
    } else {
      rows.push({
        id: `cm_series_${imdbId}`,
        imdbId,
        tmdbId,
        mediaType: "series",
        title,
        releaseYear,
        imdbRating,
        genres,
        country,
        runtime,
        description,
        posterUrl,
        backgroundUrl,
        seasonNumber: null,
        episodeNumber: null,
        seriesImdbId: imdbId,
        seriesTitle: title,
        releasedAt,
        refUrl,
        canonicalKey: computeCanonicalMediaKey({ title, type: "series" }),
        syncedAt,
      });

      const videos = Array.isArray(m.videos) ? (m.videos as Array<Record<string, unknown>>) : [];
      for (const v of videos) {
        if (!v || typeof v !== "object") continue;
        const seasonNumber = Number(v.season);
        const episodeNumber = Number(v.episode ?? v.number);
        // Skip Season 0 specials / behind-the-scenes clips
        if (
          !Number.isInteger(seasonNumber) ||
          seasonNumber <= 0 ||
          !Number.isInteger(episodeNumber) ||
          episodeNumber <= 0
        ) {
          continue;
        }
        const rawEpTitle = normalizeText(v.name ?? v.title, 180);
        const epTitle = rawEpTitle
          ? `${title} ${seasonNumber}. Sezon ${episodeNumber}. Bölüm - ${rawEpTitle}`
          : `${title} ${seasonNumber}. Sezon ${episodeNumber}. Bölüm`;
        const epId = `cm_ep_${imdbId}_s${String(seasonNumber).padStart(2, "0")}e${String(episodeNumber).padStart(3, "0")}`;

        rows.push({
          id: epId,
          imdbId,
          tmdbId,
          mediaType: "episode",
          title: epTitle.slice(0, 260),
          releaseYear,
          imdbRating: parseRating(v.rating) ?? imdbRating,
          genres,
          country,
          runtime,
          description: normalizeText(v.overview ?? v.description, 1000) ?? description,
          posterUrl: resolveSafeHttpUrl(v.thumbnail) ?? posterUrl,
          backgroundUrl,
          seasonNumber,
          episodeNumber,
          seriesImdbId: imdbId,
          seriesTitle: title,
          releasedAt: normalizeText(v.released ?? v.firstAired, 64),
          refUrl,
          canonicalKey: computeCanonicalMediaKey({
            title,
            type: "series",
            seasonNumber,
            episodeNumber,
          }),
          syncedAt,
        });
      }
    }
  }

  return rows;
}

async function fetchCinemetaPage(
  mediaKind: "movie" | "series",
  skip: number,
  fetchImpl: typeof fetch
): Promise<{ ok: boolean; metas?: unknown[]; error?: string }> {
  const safeSkip = Math.max(0, Math.round(skip));
  const url =
    safeSkip === 0
      ? `${CINEMETA_CATALOG_BASE_URL}/${mediaKind}/top.json`
      : `${CINEMETA_CATALOG_BASE_URL}/${mediaKind}/top/skip=${safeSkip}.json`;

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 15_000);
  try {
    const res = await fetchImpl(url, {
      method: "GET",
      headers: DEFAULT_HEADERS,
      redirect: "follow",
      signal: ctrl.signal,
    });
    if (!res.ok) {
      return { ok: false, error: `Cinemeta HTTP ${res.status} (${mediaKind} skip=${safeSkip})` };
    }
    const json = (await res.json()) as { metas?: unknown };
    return { ok: true, metas: Array.isArray(json.metas) ? json.metas : [] };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Cinemeta ağ hatası" };
  } finally {
    clearTimeout(timer);
  }
}

async function fetchPaginatedCinemeta(
  mediaKind: "movie" | "series",
  maxPages: number,
  fetchImpl: typeof fetch
): Promise<{ rows: CinemetaCatalogRow[]; error?: string }> {
  const rows: CinemetaCatalogRow[] = [];
  const pageStep = 50;
  for (let page = 0; page < maxPages; page++) {
    const skip = page * pageStep;
    const res = await fetchCinemetaPage(mediaKind, skip, fetchImpl);
    if (!res.ok) {
      return { rows, error: res.error };
    }
    const metas = res.metas ?? [];
    if (metas.length === 0) break;
    rows.push(...parseCinemetaMetas(metas, mediaKind));
    if (metas.length < pageStep) break;
    await new Promise((r) => setTimeout(r, 200));
  }
  return { rows };
}

function upsertCinemetaRows(rows: CinemetaCatalogRow[]): {
  movies: number;
  series: number;
  episodes: number;
} {
  if (rows.length === 0) return { movies: 0, series: 0, episodes: 0 };
  ensureCinemetaTable();
  const db = getRawDb();
  const stmt = db.prepare(`
    INSERT INTO cinemeta_catalog (
      id, imdb_id, tmdb_id, media_type, title, release_year, imdb_rating,
      genres, country, runtime, description, poster_url, background_url,
      season_number, episode_number, series_imdb_id, series_title, released_at,
      ref_url, canonical_key, synced_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      tmdb_id = COALESCE(excluded.tmdb_id, tmdb_id),
      title = excluded.title,
      release_year = COALESCE(excluded.release_year, release_year),
      imdb_rating = COALESCE(excluded.imdb_rating, imdb_rating),
      genres = COALESCE(excluded.genres, genres),
      country = COALESCE(excluded.country, country),
      runtime = COALESCE(excluded.runtime, runtime),
      description = COALESCE(excluded.description, description),
      poster_url = COALESCE(excluded.poster_url, poster_url),
      background_url = COALESCE(excluded.background_url, background_url),
      season_number = COALESCE(excluded.season_number, season_number),
      episode_number = COALESCE(excluded.episode_number, episode_number),
      series_imdb_id = COALESCE(excluded.series_imdb_id, series_imdb_id),
      series_title = COALESCE(excluded.series_title, series_title),
      released_at = COALESCE(excluded.released_at, released_at),
      ref_url = excluded.ref_url,
      canonical_key = COALESCE(excluded.canonical_key, canonical_key),
      synced_at = excluded.synced_at
  `);

  let movies = 0;
  let series = 0;
  let episodes = 0;
  db.exec("BEGIN");
  try {
    for (const r of rows) {
      stmt.run(
        r.id,
        r.imdbId,
        r.tmdbId,
        r.mediaType,
        r.title,
        r.releaseYear,
        r.imdbRating,
        r.genres,
        r.country,
        r.runtime,
        r.description,
        r.posterUrl,
        r.backgroundUrl,
        r.seasonNumber,
        r.episodeNumber,
        r.seriesImdbId,
        r.seriesTitle,
        r.releasedAt,
        r.refUrl,
        r.canonicalKey,
        r.syncedAt
      );
      if (r.mediaType === "movie") movies++;
      else if (r.mediaType === "series") series++;
      else episodes++;
    }
    db.exec("COMMIT");
  } catch (err) {
    try {
      db.exec("ROLLBACK");
    } catch {}
    throw err;
  }
  return { movies, series, episodes };
}

/** Non-destructively enrich existing active movies/series missing poster or release year. */
function enrichExistingStreamsFromCinemeta(): number {
  const db = getRawDb();
  const missingRows = db
    .prepare(
      `SELECT id, title, type, season_number, episode_number, poster_image_url, release_year
       FROM autonomous_streams
       WHERE type IN ('movie', 'series')
         AND status = 'active'
         AND (poster_image_url IS NULL OR poster_image_url = '' OR release_year IS NULL)
       LIMIT 500`
    )
    .all() as unknown as Array<{
    id: string;
    title: string;
    type: "movie" | "series";
    season_number: number | null;
    episode_number: number | null;
    poster_image_url: string | null;
    release_year: number | null;
  }>;
  if (missingRows.length === 0) return 0;

  const lookup = db.prepare(
    `SELECT poster_url, release_year
     FROM cinemeta_catalog
     WHERE canonical_key = ?
     LIMIT 1`
  );
  const update = db.prepare(
    `UPDATE autonomous_streams
     SET poster_image_url = CASE WHEN poster_image_url IS NULL OR poster_image_url = '' THEN COALESCE(?, poster_image_url) ELSE poster_image_url END,
         release_year = COALESCE(release_year, ?),
         updated_at = ?
     WHERE id = ?`
  );

  const now = new Date().toISOString();
  let enriched = 0;
  db.exec("BEGIN");
  try {
    for (const row of missingRows) {
      const key = computeCanonicalMediaKey({
        title: row.title,
        type: row.type,
        seasonNumber: row.season_number,
        episodeNumber: row.episode_number,
      });
      if (!key) continue;
      let match = lookup.get(key) as { poster_url?: string | null; release_year?: number | null } | undefined;
      if (!match && row.type === "series" && (row.season_number || row.episode_number)) {
        const showKey = computeCanonicalMediaKey({ title: row.title, type: "series" });
        if (showKey) match = lookup.get(showKey) as typeof match;
      }
      if (!match) continue;
      const changes = update.run(match.poster_url ?? null, match.release_year ?? null, now, row.id);
      if (Number(changes?.changes || 0) > 0) enriched++;
    }
    db.exec("COMMIT");
  } catch (err) {
    try {
      db.exec("ROLLBACK");
    } catch {}
    throw err;
  }
  return enriched;
}

let activeSyncPromise: Promise<CinemetaSyncSummary> | null = null;

/**
 * Sync Cinemeta top movies, series, and individual regular episodes into `cinemeta_catalog`,
 * and non-destructively enrich missing poster/year fields on active `autonomous_streams`.
 * Does NOT fetch or enqueue any Webtor/torrent/magnet links.
 */
export async function syncCinemetaTopCatalog(opts: {
  maxMoviePages?: number;
  maxSeriesPages?: number;
  fetchImpl?: typeof fetch;
} = {}): Promise<CinemetaSyncSummary> {
  if (activeSyncPromise) return activeSyncPromise;

  activeSyncPromise = (async () => {
    const started = Date.now();
    const fetchImpl = opts.fetchImpl ?? fetch;
    const errors: string[] = [];
    const allRows = new Map<string, CinemetaCatalogRow>();

    const moviePages = Math.max(1, Math.min(20, Math.round(opts.maxMoviePages ?? 10)));
    const seriesPages = Math.max(1, Math.min(12, Math.round(opts.maxSeriesPages ?? 6)));

    const moviesRes = await fetchPaginatedCinemeta("movie", moviePages, fetchImpl);
    if (moviesRes.error) errors.push(`movies: ${moviesRes.error}`);
    for (const r of moviesRes.rows) allRows.set(r.id, r);

    const seriesRes = await fetchPaginatedCinemeta("series", seriesPages, fetchImpl);
    if (seriesRes.error) errors.push(`series: ${seriesRes.error}`);
    for (const r of seriesRes.rows) allRows.set(r.id, r);

    const counts = upsertCinemetaRows(Array.from(allRows.values()));
    let enrichedStreams = 0;
    try {
      enrichedStreams = enrichExistingStreamsFromCinemeta();
    } catch (err) {
      errors.push(`enrich: ${err instanceof Error ? err.message : String(err)}`);
    }

    const syncedAt = new Date().toISOString();
    const summary: CinemetaSyncSummary = {
      ok: allRows.size > 0,
      moviesSynced: counts.movies,
      seriesSynced: counts.series,
      episodesSynced: counts.episodes,
      enrichedStreams,
      errors,
      durationMs: Date.now() - started,
      syncedAt,
    };

    try {
      getRawDb()
        .prepare("INSERT OR REPLACE INTO engine_settings (key, value, updated_at) VALUES (?, ?, ?)")
        .run("cinemeta_sync_summary", JSON.stringify(summary), syncedAt);
    } catch {}

    try {
      getRawDb()
        .prepare(
          "INSERT INTO scraper_logs (level, phase, message, meta, created_at) VALUES (?, 'cinemeta', ?, ?, ?)"
        )
        .run(
          summary.ok ? "ok" : "warn",
          `Cinemeta Katalog Senkronizasyonu: ${counts.movies} film, ${counts.series} dizi, ${counts.episodes} bölüm kaydedildi (${enrichedStreams} aktif akış zenginleştirildi).`,
          JSON.stringify(summary),
          syncedAt
        );
    } catch {}

    return summary;
  })();

  try {
    return await activeSyncPromise;
  } finally {
    activeSyncPromise = null;
  }
}

export function getCinemetaCatalogSummary(): {
  movies: number;
  series: number;
  episodes: number;
  total: number;
  lastSync: CinemetaSyncSummary | null;
} {
  ensureCinemetaTable();
  const db = getRawDb();
  const totals = db
    .prepare(
      `SELECT
         coalesce(sum(CASE WHEN media_type = 'movie' THEN 1 ELSE 0 END), 0) as movies,
         coalesce(sum(CASE WHEN media_type = 'series' THEN 1 ELSE 0 END), 0) as series,
         coalesce(sum(CASE WHEN media_type = 'episode' THEN 1 ELSE 0 END), 0) as episodes,
         count(*) as total
       FROM cinemeta_catalog`
    )
    .get() as unknown as { movies: number; series: number; episodes: number; total: number } | undefined;

  let lastSync: CinemetaSyncSummary | null = null;
  try {
    const row = db
      .prepare("SELECT value FROM engine_settings WHERE key = 'cinemeta_sync_summary'")
      .get() as { value?: string } | undefined;
    if (row?.value) lastSync = JSON.parse(row.value) as CinemetaSyncSummary;
  } catch {}

  return {
    movies: Number(totals?.movies || 0),
    series: Number(totals?.series || 0),
    episodes: Number(totals?.episodes || 0),
    total: Number(totals?.total || 0),
    lastSync,
  };
}

export function listCinemetaCatalog(opts: {
  mediaType?: CinemetaMediaType;
  genre?: string;
  search?: string;
  limit?: number;
  offset?: number;
} = {}): CinemetaCatalogRow[] {
  ensureCinemetaTable();
  const clauses: string[] = [];
  const params: Array<string | number> = [];

  if (opts.mediaType) {
    clauses.push("media_type = ?");
    params.push(opts.mediaType);
  }
  if (opts.genre?.trim()) {
    clauses.push("LOWER(COALESCE(genres, '')) LIKE ?");
    params.push(`%${opts.genre.trim().toLowerCase()}%`);
  }
  if (opts.search?.trim()) {
    clauses.push("(LOWER(title) LIKE ? OR LOWER(COALESCE(series_title, '')) LIKE ? OR LOWER(imdb_id) = ?)");
    const raw = opts.search.trim().toLowerCase();
    const q = `%${raw}%`;
    params.push(q, q, raw);
  }

  const limit = Math.max(1, Math.min(200, Number(opts.limit) || 50));
  const offset = Math.max(0, Number(opts.offset) || 0);
  const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
  const sql = `
    SELECT id, imdb_id as imdbId, tmdb_id as tmdbId, media_type as mediaType, title,
           release_year as releaseYear, imdb_rating as imdbRating, genres, country, runtime,
           description, poster_url as posterUrl, background_url as backgroundUrl,
           season_number as seasonNumber, episode_number as episodeNumber,
           series_imdb_id as seriesImdbId, series_title as seriesTitle,
           released_at as releasedAt, ref_url as refUrl,
           canonical_key as canonicalKey, synced_at as syncedAt
    FROM cinemeta_catalog
    ${where}
    ORDER BY synced_at DESC, COALESCE(imdb_rating, 0) DESC, title ASC, COALESCE(season_number, 0) ASC, COALESCE(episode_number, 0) ASC
    LIMIT ? OFFSET ?
  `;
  return getRawDb().prepare(sql).all(...params, limit, offset) as unknown as CinemetaCatalogRow[];
}
