// Public JustWatch TR GraphQL Catalog & Episode Metadata Connector.
// Strictly uses JustWatch's public GraphQL metadata endpoint (NO login, NO cookies, NO DRM/paywall bypass).
// Stores movies, series, and individual episodes in a dedicated `justwatch_catalog` table so unplayable HTML
// directory links never pollute `autonomous_streams` or degrade the live health score.

import { isStrictMovieOrSeriesItem } from "./adaptive-recon.server";
import { computeCanonicalMediaKey } from "./local-skill-browser.server";
import { enqueueCrawlJobs, getRawDb } from "../db";

export const JUSTWATCH_GRAPHQL_URL = "https://apis.justwatch.com/graphql";
export const JUSTWATCH_WEB_ORIGIN = "https://www.justwatch.com";
export const JUSTWATCH_IMG_ORIGIN = "https://images.justwatch.com";

export type JustWatchMediaType = "movie" | "series" | "episode";

export interface JustWatchCatalogRow {
  id: string;
  jwId: string;
  mediaType: JustWatchMediaType;
  title: string;
  originalTitle: string | null;
  releaseYear: number | null;
  posterUrl: string | null;
  imdbId: string | null;
  tmdbId: string | null;
  seasonNumber: number | null;
  episodeNumber: number | null;
  seriesJwId: string | null;
  seriesTitle: string | null;
  providerName: string | null;
  providerCode: string | null;
  monetizationType: string | null;
  watchUrl: string | null;
  canonicalKey: string | null;
  syncedAt: string;
}

export interface JustWatchSyncSummary {
  ok: boolean;
  moviesSynced: number;
  seriesSynced: number;
  episodesSynced: number;
  enrichedStreams: number;
  enqueuedFreeUrls: number;
  errors: string[];
  durationMs: number;
  syncedAt: string;
}

const DEFAULT_HEADERS = {
  "Content-Type": "application/json",
  Accept: "application/json",
  "User-Agent": "CoreStreamEngine-CatalogSync/1.0",
};

const MOVIES_QUERY = `
  query PopularMoviesTR($first: Int!, $after: String, $packages: [String!], $monetizationTypes: [MonetizationType!]) {
    popularTitles(
      country: "TR"
      first: $first
      after: $after
      filter: {
        objectTypes: [MOVIE]
        packages: $packages
        monetizationTypes: $monetizationTypes
      }
    ) {
      totalCount
      pageInfo {
        endCursor
        hasNextPage
      }
      edges {
        node {
          id
          objectType
          content(country: "TR", language: "tr") {
            title
            originalTitle
            fullPath
            originalReleaseYear
            posterUrl
            externalIds {
              imdbId
              tmdbId
            }
          }
          offers(country: "TR", platform: WEB) {
            monetizationType
            standardWebURL
            package {
              clearName
              shortName
            }
          }
        }
      }
    }
  }
`;

const SHOWS_WITH_EPISODES_QUERY = `
  query PopularShowsTR($first: Int!, $after: String, $packages: [String!], $monetizationTypes: [MonetizationType!]) {
    popularTitles(
      country: "TR"
      first: $first
      after: $after
      filter: {
        objectTypes: [SHOW]
        packages: $packages
        monetizationTypes: $monetizationTypes
      }
    ) {
      totalCount
      pageInfo {
        endCursor
        hasNextPage
      }
      edges {
        node {
          id
          objectType
          content(country: "TR", language: "tr") {
            title
            originalTitle
            fullPath
            originalReleaseYear
            posterUrl
            externalIds {
              imdbId
              tmdbId
            }
          }
          offers(country: "TR", platform: WEB) {
            monetizationType
            standardWebURL
            package {
              clearName
              shortName
            }
          }
          ... on Show {
            totalSeasonCount
            seasons {
              id
              content(country: "TR", language: "tr") {
                title
                seasonNumber
              }
              episodes {
                id
                content(country: "TR", language: "tr") {
                  title
                  episodeNumber
                  seasonNumber
                }
              }
            }
          }
        }
      }
    }
  }
`;

export function ensureJustWatchTable(): void {
  const db = getRawDb();
  db.exec(`
    CREATE TABLE IF NOT EXISTS justwatch_catalog (
      id TEXT PRIMARY KEY,
      jw_id TEXT NOT NULL,
      media_type TEXT NOT NULL,
      title TEXT NOT NULL,
      original_title TEXT,
      release_year INTEGER,
      poster_url TEXT,
      imdb_id TEXT,
      tmdb_id TEXT,
      season_number INTEGER,
      episode_number INTEGER,
      series_jw_id TEXT,
      series_title TEXT,
      provider_name TEXT,
      provider_code TEXT,
      monetization_type TEXT,
      watch_url TEXT,
      canonical_key TEXT,
      synced_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_jw_catalog_type ON justwatch_catalog(media_type);
    CREATE INDEX IF NOT EXISTS idx_jw_catalog_canonical ON justwatch_catalog(canonical_key);
    CREATE INDEX IF NOT EXISTS idx_jw_catalog_series ON justwatch_catalog(series_jw_id, season_number, episode_number);
    CREATE INDEX IF NOT EXISTS idx_jw_catalog_provider ON justwatch_catalog(provider_code, monetization_type);
  `);
}

export function resolveJustWatchPosterUrl(raw?: string | null): string | null {
  if (!raw || typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (trimmed.startsWith("/")) {
    return `${JUSTWATCH_IMG_ORIGIN}${trimmed.replace("{profile}", "s718").replace("{format}", "jpg")}`;
  }
  return null;
}

export function resolveJustWatchWatchUrl(fullPath?: string | null, fallbackUrl?: string | null): string | null {
  if (fallbackUrl && /^https?:\/\//i.test(fallbackUrl)) return fallbackUrl.trim();
  if (fullPath && fullPath.startsWith("/")) return `${JUSTWATCH_WEB_ORIGIN}${fullPath}`;
  return null;
}

function pickBestOffer(
  offers: unknown,
  preferredPackages: string[]
): { providerName: string | null; providerCode: string | null; monetizationType: string | null; standardWebURL: string | null } {
  if (!Array.isArray(offers) || offers.length === 0) {
    return { providerName: null, providerCode: null, monetizationType: null, standardWebURL: null };
  }
  const list = offers as Array<{
    monetizationType?: string;
    standardWebURL?: string | null;
    package?: { clearName?: string; shortName?: string };
  }>;

  // Prefer FREE/ADS and requested package codes first
  const score = (o: (typeof list)[number]): number => {
    let s = 0;
    const code = String(o.package?.shortName || "").toLowerCase();
    const mon = String(o.monetizationType || "").toUpperCase();
    if (preferredPackages.includes(code)) s += 50;
    if (mon === "FREE") s += 30;
    else if (mon === "ADS") s += 25;
    else if (mon === "FLATRATE") s += 15;
    else if (mon === "RENT" || mon === "BUY") s += 5;
    if (o.standardWebURL && /^https?:\/\//i.test(o.standardWebURL)) s += 5;
    return s;
  };

  const sorted = [...list].sort((a, b) => score(b) - score(a));
  const top = sorted[0];
  return {
    providerName: top?.package?.clearName || null,
    providerCode: top?.package?.shortName || null,
    monetizationType: top?.monetizationType || null,
    standardWebURL: top?.standardWebURL && /^https?:\/\//i.test(top.standardWebURL) ? top.standardWebURL : null,
  };
}

/**
 * Pure parser: converts JustWatch GraphQL `popularTitles.edges` into normalized catalog rows.
 * - Filters out music, short films, and trailers using `isStrictMovieOrSeriesItem`.
 * - Expands every series into 1 series row + 1 row per episode (never splits an episode into parts).
 */
export function parseJustWatchEdges(
  edges: unknown,
  opts: { preferredPackages?: string[]; syncedAt?: string } = {}
): { rows: JustWatchCatalogRow[]; freePublicUrls: string[] } {
  const rows: JustWatchCatalogRow[] = [];
  const freePublicUrls: string[] = [];
  const preferredPackages = (opts.preferredPackages ?? []).map((p) => p.toLowerCase());
  const syncedAt = opts.syncedAt ?? new Date().toISOString();

  if (!Array.isArray(edges)) return { rows, freePublicUrls };

  for (const edge of edges) {
    const node = (edge as { node?: Record<string, unknown> })?.node;
    if (!node) continue;
    const jwId = String(node.id || "").trim();
    const objType = String(node.objectType || "").toUpperCase();
    const content = (node.content ?? {}) as Record<string, unknown>;
    const title = String(content.title || "").trim();
    const originalTitle = typeof content.originalTitle === "string" ? content.originalTitle.trim() : null;
    const fullPath = typeof content.fullPath === "string" ? content.fullPath.trim() : null;
    const releaseYear =
      typeof content.originalReleaseYear === "number" && Number.isFinite(content.originalReleaseYear)
        ? Math.round(content.originalReleaseYear)
        : null;
    const posterUrl = resolveJustWatchPosterUrl(typeof content.posterUrl === "string" ? content.posterUrl : null);
    const ext = (content.externalIds ?? {}) as { imdbId?: string | null; tmdbId?: string | null };
    const imdbId = ext.imdbId ? String(ext.imdbId).trim() : null;
    const tmdbId = ext.tmdbId ? String(ext.tmdbId).trim() : null;

    if (!jwId || !title) continue;

    const offer = pickBestOffer(node.offers, preferredPackages);
    const jwPageUrl = resolveJustWatchWatchUrl(fullPath, null);
    const watchUrl = offer.standardWebURL || jwPageUrl;

    if (!watchUrl || !isStrictMovieOrSeriesItem(title, watchUrl)) continue;

    // Collect ONLY free public Turkish broadcaster/AVOD pages (never paywalled platforms or JustWatch HTML pages)
    if (
      Array.isArray(node.offers) &&
      (node.offers as Array<{ monetizationType?: string; standardWebURL?: string }>).some((o) => {
        const mon = String(o.monetizationType || "").toUpperCase();
        const u = String(o.standardWebURL || "");
        return (mon === "FREE" || mon === "ADS") && /^https?:\/\/(?:www\.)?(?:tabii\.com|puhutv\.com)\//i.test(u);
      })
    ) {
      for (const o of node.offers as Array<{ monetizationType?: string; standardWebURL?: string }>) {
        const mon = String(o.monetizationType || "").toUpperCase();
        const u = String(o.standardWebURL || "");
        if ((mon === "FREE" || mon === "ADS") && /^https?:\/\/(?:www\.)?(?:tabii\.com|puhutv\.com)\//i.test(u)) {
          freePublicUrls.push(u);
        }
      }
    }

    if (objType === "MOVIE") {
      rows.push({
        id: `jw_movie_${jwId}`,
        jwId,
        mediaType: "movie",
        title,
        originalTitle,
        releaseYear,
        posterUrl,
        imdbId,
        tmdbId,
        seasonNumber: null,
        episodeNumber: null,
        seriesJwId: null,
        seriesTitle: null,
        providerName: offer.providerName,
        providerCode: offer.providerCode,
        monetizationType: offer.monetizationType,
        watchUrl,
        canonicalKey: computeCanonicalMediaKey({ title, type: "movie" }),
        syncedAt,
      });
    } else if (objType === "SHOW") {
      rows.push({
        id: `jw_series_${jwId}`,
        jwId,
        mediaType: "series",
        title,
        originalTitle,
        releaseYear,
        posterUrl,
        imdbId,
        tmdbId,
        seasonNumber: null,
        episodeNumber: null,
        seriesJwId: jwId,
        seriesTitle: title,
        providerName: offer.providerName,
        providerCode: offer.providerCode,
        monetizationType: offer.monetizationType,
        watchUrl,
        canonicalKey: computeCanonicalMediaKey({ title, type: "series" }),
        syncedAt,
      });

      // Expand every season and episode into a clean individual row (1 record per episode)
      const seasons = Array.isArray(node.seasons) ? (node.seasons as Array<Record<string, unknown>>) : [];
      for (const season of seasons) {
        const sContent = (season.content ?? {}) as { seasonNumber?: number | null };
        const fallbackSeasonNum =
          typeof sContent.seasonNumber === "number" && sContent.seasonNumber > 0 ? sContent.seasonNumber : null;
        const episodes = Array.isArray(season.episodes) ? (season.episodes as Array<Record<string, unknown>>) : [];
        for (const ep of episodes) {
          const epJwId = String(ep.id || "").trim();
          const epContent = (ep.content ?? {}) as {
            title?: string | null;
            episodeNumber?: number | null;
            seasonNumber?: number | null;
          };
          const seasonNumber =
            typeof epContent.seasonNumber === "number" && epContent.seasonNumber > 0
              ? epContent.seasonNumber
              : fallbackSeasonNum;
          const episodeNumber =
            typeof epContent.episodeNumber === "number" && epContent.episodeNumber > 0
              ? epContent.episodeNumber
              : null;
          if (!epJwId || seasonNumber === null || episodeNumber === null) continue;
          const rawEpTitle = String(epContent.title || "").trim();
          const epLabel = rawEpTitle && !/^\d+\.\s*b[oö]l[uü]m$/i.test(rawEpTitle)
            ? `${title} ${seasonNumber}. Sezon ${episodeNumber}. Bölüm - ${rawEpTitle}`
            : `${title} ${seasonNumber}. Sezon ${episodeNumber}. Bölüm`;

          rows.push({
            id: `jw_ep_${epJwId}`,
            jwId: epJwId,
            mediaType: "episode",
            title: epLabel,
            originalTitle,
            releaseYear,
            posterUrl,
            imdbId,
            tmdbId,
            seasonNumber,
            episodeNumber,
            seriesJwId: jwId,
            seriesTitle: title,
            providerName: offer.providerName,
            providerCode: offer.providerCode,
            monetizationType: offer.monetizationType,
            watchUrl,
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
  }

  return { rows, freePublicUrls: Array.from(new Set(freePublicUrls)) };
}

async function queryJustWatchGraphql(
  query: string,
  variables: Record<string, unknown>,
  fetchImpl: typeof fetch
): Promise<{ ok: boolean; data?: Record<string, unknown>; error?: string }> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 15_000);
  try {
    const res = await fetchImpl(JUSTWATCH_GRAPHQL_URL, {
      method: "POST",
      headers: DEFAULT_HEADERS,
      body: JSON.stringify({ query, variables }),
      signal: ctrl.signal,
    });
    if (!res.ok) {
      return { ok: false, error: `JustWatch HTTP ${res.status}` };
    }
    const json = (await res.json()) as { data?: Record<string, unknown>; errors?: Array<{ message?: string }> };
    if (json.errors?.length) {
      return { ok: false, error: json.errors[0]?.message || "JustWatch GraphQL hatası" };
    }
    return { ok: true, data: json.data ?? {} };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "JustWatch ağ hatası" };
  } finally {
    clearTimeout(timer);
  }
}

async function fetchPaginatedSlice(opts: {
  query: string;
  packages?: string[];
  monetizationTypes?: string[];
  pageSize: number;
  maxPages: number;
  fetchImpl: typeof fetch;
}): Promise<{ rows: JustWatchCatalogRow[]; freePublicUrls: string[]; error?: string }> {
  const rows: JustWatchCatalogRow[] = [];
  const freeUrls = new Set<string>();
  let after: string | null = null;

  for (let page = 0; page < opts.maxPages; page++) {
    const variables: Record<string, unknown> = {
      first: opts.pageSize,
      after,
      ...(opts.packages?.length ? { packages: opts.packages } : {}),
      ...(opts.monetizationTypes?.length ? { monetizationTypes: opts.monetizationTypes } : {}),
    };
    const res = await queryJustWatchGraphql(opts.query, variables, opts.fetchImpl);
    if (!res.ok) {
      return { rows, freePublicUrls: Array.from(freeUrls), error: res.error };
    }
    const pop = (res.data?.popularTitles ?? {}) as {
      edges?: unknown[];
      pageInfo?: { endCursor?: string | null; hasNextPage?: boolean };
    };
    const parsed = parseJustWatchEdges(pop.edges ?? [], { preferredPackages: opts.packages });
    rows.push(...parsed.rows);
    for (const u of parsed.freePublicUrls) freeUrls.add(u);

    if (!pop.pageInfo?.hasNextPage || !pop.pageInfo.endCursor) break;
    after = pop.pageInfo.endCursor;

    // Gentle pacing between pages
    await new Promise((r) => setTimeout(r, 250));
  }

  return { rows, freePublicUrls: Array.from(freeUrls) };
}

function upsertJustWatchRows(rows: JustWatchCatalogRow[]): {
  movies: number;
  series: number;
  episodes: number;
} {
  if (rows.length === 0) return { movies: 0, series: 0, episodes: 0 };
  ensureJustWatchTable();
  const db = getRawDb();
  const stmt = db.prepare(`
    INSERT INTO justwatch_catalog (
      id, jw_id, media_type, title, original_title, release_year, poster_url,
      imdb_id, tmdb_id, season_number, episode_number, series_jw_id, series_title,
      provider_name, provider_code, monetization_type, watch_url, canonical_key, synced_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      title = excluded.title,
      original_title = COALESCE(excluded.original_title, original_title),
      release_year = COALESCE(excluded.release_year, release_year),
      poster_url = COALESCE(excluded.poster_url, poster_url),
      imdb_id = COALESCE(excluded.imdb_id, imdb_id),
      tmdb_id = COALESCE(excluded.tmdb_id, tmdb_id),
      season_number = COALESCE(excluded.season_number, season_number),
      episode_number = COALESCE(excluded.episode_number, episode_number),
      series_jw_id = COALESCE(excluded.series_jw_id, series_jw_id),
      series_title = COALESCE(excluded.series_title, series_title),
      provider_name = COALESCE(excluded.provider_name, provider_name),
      provider_code = COALESCE(excluded.provider_code, provider_code),
      monetization_type = COALESCE(excluded.monetization_type, monetization_type),
      watch_url = COALESCE(excluded.watch_url, watch_url),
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
        r.jwId,
        r.mediaType,
        r.title,
        r.originalTitle,
        r.releaseYear,
        r.posterUrl,
        r.imdbId,
        r.tmdbId,
        r.seasonNumber,
        r.episodeNumber,
        r.seriesJwId,
        r.seriesTitle,
        r.providerName,
        r.providerCode,
        r.monetizationType,
        r.watchUrl,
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

/** Non-destructively enrich existing active movies/series missing poster, year, or platform brand. */
function enrichExistingStreamsFromJustWatch(): number {
  const db = getRawDb();
  const missingRows = db
    .prepare(
      `SELECT id, title, type, season_number, episode_number, poster_image_url, release_year, platform_brand
       FROM autonomous_streams
       WHERE type IN ('movie', 'series')
         AND status = 'active'
         AND (poster_image_url IS NULL OR poster_image_url = '' OR release_year IS NULL OR platform_brand IS NULL OR platform_brand = '')
       LIMIT 500`
    )
    .all() as Array<{
    id: string;
    title: string;
    type: "movie" | "series";
    season_number: number | null;
    episode_number: number | null;
    poster_image_url: string | null;
    release_year: number | null;
    platform_brand: string | null;
  }>;
  if (missingRows.length === 0) return 0;

  const lookup = db.prepare(
    `SELECT poster_url, release_year, provider_name
     FROM justwatch_catalog
     WHERE canonical_key = ?
     LIMIT 1`
  );
  const update = db.prepare(
    `UPDATE autonomous_streams
     SET poster_image_url = CASE WHEN poster_image_url IS NULL OR poster_image_url = '' THEN COALESCE(?, poster_image_url) ELSE poster_image_url END,
         release_year = COALESCE(release_year, ?),
         platform_brand = CASE WHEN platform_brand IS NULL OR platform_brand = '' THEN COALESCE(?, platform_brand) ELSE platform_brand END,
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
      let match = lookup.get(key) as
        | { poster_url?: string | null; release_year?: number | null; provider_name?: string | null }
        | undefined;
      if (!match && row.type === "series" && (row.season_number || row.episode_number)) {
        const showKey = computeCanonicalMediaKey({ title: row.title, type: "series" });
        if (showKey) {
          match = lookup.get(showKey) as typeof match;
        }
      }
      if (!match) continue;
      const changes = update.run(match.poster_url ?? null, match.release_year ?? null, match.provider_name ?? null, now, row.id);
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

let activeSyncPromise: Promise<JustWatchSyncSummary> | null = null;

/**
 * Sync JustWatch TR public catalog (movies + series + individual episodes) into `justwatch_catalog`,
 * enrich matching active streams non-destructively, and enqueue free public tabii/puhutv pages.
 */
export async function syncJustWatchTrCatalog(opts: {
  maxJfbMoviePages?: number;
  maxJfbShowPages?: number;
  maxPopularMoviePages?: number;
  maxPopularShowPages?: number;
  fetchImpl?: typeof fetch;
} = {}): Promise<JustWatchSyncSummary> {
  if (activeSyncPromise) return activeSyncPromise;

  activeSyncPromise = (async () => {
    const started = Date.now();
    const fetchImpl = opts.fetchImpl ?? fetch;
    const errors: string[] = [];
    const allRows = new Map<string, JustWatchCatalogRow>();
    const freeUrls = new Set<string>();

    const collect = (res: { rows: JustWatchCatalogRow[]; freePublicUrls: string[]; error?: string }, label: string) => {
      if (res.error) errors.push(`${label}: ${res.error}`);
      for (const r of res.rows) allRows.set(r.id, r);
      for (const u of res.freePublicUrls) freeUrls.add(u);
    };

    // 1) JustWatch TV Beta (jfb) — full free TR movies & shows with season/episode expansion
    collect(
      await fetchPaginatedSlice({
        query: MOVIES_QUERY,
        packages: ["jfb"],
        pageSize: 100,
        maxPages: opts.maxJfbMoviePages ?? 14,
        fetchImpl,
      }),
      "jfb_movies"
    );
    collect(
      await fetchPaginatedSlice({
        query: SHOWS_WITH_EPISODES_QUERY,
        packages: ["jfb"],
        pageSize: 10,
        maxPages: opts.maxJfbShowPages ?? 8,
        fetchImpl,
      }),
      "jfb_shows"
    );

    // 2) Free/ADS TR providers (tabii, puhutv, Filmzie)
    collect(
      await fetchPaginatedSlice({
        query: MOVIES_QUERY,
        packages: ["tab", "pht", "fmz"],
        monetizationTypes: ["FREE", "ADS"],
        pageSize: 100,
        maxPages: 5,
        fetchImpl,
      }),
      "free_tr_movies"
    );
    collect(
      await fetchPaginatedSlice({
        query: SHOWS_WITH_EPISODES_QUERY,
        packages: ["tab", "pht"],
        monetizationTypes: ["FREE", "ADS"],
        pageSize: 10,
        maxPages: 4,
        fetchImpl,
      }),
      "free_tr_shows"
    );

    // 3) Popular TR catalog metadata reference (Netflix, Prime, Disney+, TV+, Apple TV+, etc.)
    collect(
      await fetchPaginatedSlice({
        query: MOVIES_QUERY,
        pageSize: 100,
        maxPages: opts.maxPopularMoviePages ?? 3,
        fetchImpl,
      }),
      "popular_movies"
    );
    collect(
      await fetchPaginatedSlice({
        query: SHOWS_WITH_EPISODES_QUERY,
        pageSize: 10,
        maxPages: opts.maxPopularShowPages ?? 5,
        fetchImpl,
      }),
      "popular_shows"
    );

    const counts = upsertJustWatchRows(Array.from(allRows.values()));
    let enrichedStreams = 0;
    try {
      enrichedStreams = enrichExistingStreamsFromJustWatch();
    } catch (err) {
      errors.push(`enrich: ${err instanceof Error ? err.message : String(err)}`);
    }

    let enqueuedFreeUrls = 0;
    try {
      const freeList = Array.from(freeUrls).slice(0, 60);
      if (freeList.length > 0) {
        enqueueCrawlJobs(
          freeList.map((url) => ({
            url,
            referer: `${JUSTWATCH_WEB_ORIGIN}/tr`,
            depth: 1,
            idPrefix: "jw_free",
          }))
        );
        enqueuedFreeUrls = freeList.length;
      }
    } catch {}

    const syncedAt = new Date().toISOString();
    const summary: JustWatchSyncSummary = {
      ok: allRows.size > 0,
      moviesSynced: counts.movies,
      seriesSynced: counts.series,
      episodesSynced: counts.episodes,
      enrichedStreams,
      enqueuedFreeUrls,
      errors,
      durationMs: Date.now() - started,
      syncedAt,
    };

    try {
      getRawDb()
        .prepare("INSERT OR REPLACE INTO engine_settings (key, value, updated_at) VALUES (?, ?, ?)")
        .run("justwatch_sync_summary", JSON.stringify(summary), syncedAt);
    } catch {}

    try {
      getRawDb()
        .prepare(
          "INSERT INTO scraper_logs (level, phase, message, meta, created_at) VALUES (?, 'justwatch', ?, ?, ?)"
        )
        .run(
          summary.ok ? "ok" : "warn",
          `JustWatch TR Katalog Senkronizasyonu: ${counts.movies} film, ${counts.series} dizi, ${counts.episodes} bölüm kaydedildi (${enrichedStreams} aktif akış zenginleştirildi).`,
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

export function getJustWatchCatalogSummary(): {
  movies: number;
  series: number;
  episodes: number;
  total: number;
  byProvider: Array<{ providerName: string; providerCode: string; mediaType: string; cnt: number }>;
  lastSync: JustWatchSyncSummary | null;
} {
  ensureJustWatchTable();
  const db = getRawDb();
  const totals = db
    .prepare(
      `SELECT
         coalesce(sum(CASE WHEN media_type = 'movie' THEN 1 ELSE 0 END), 0) as movies,
         coalesce(sum(CASE WHEN media_type = 'series' THEN 1 ELSE 0 END), 0) as series,
         coalesce(sum(CASE WHEN media_type = 'episode' THEN 1 ELSE 0 END), 0) as episodes,
         count(*) as total
       FROM justwatch_catalog`
    )
    .get() as { movies: number; series: number; episodes: number; total: number } | undefined;

  const byProvider = db
    .prepare(
      `SELECT
         COALESCE(provider_name, 'Diğer') as providerName,
         COALESCE(provider_code, 'other') as providerCode,
         media_type as mediaType,
         count(*) as cnt
       FROM justwatch_catalog
       GROUP BY providerName, providerCode, mediaType
       ORDER BY cnt DESC
       LIMIT 30`
    )
    .all() as Array<{ providerName: string; providerCode: string; mediaType: string; cnt: number }>;

  let lastSync: JustWatchSyncSummary | null = null;
  try {
    const row = db
      .prepare("SELECT value FROM engine_settings WHERE key = 'justwatch_sync_summary'")
      .get() as { value?: string } | undefined;
    if (row?.value) lastSync = JSON.parse(row.value) as JustWatchSyncSummary;
  } catch {}

  return {
    movies: Number(totals?.movies || 0),
    series: Number(totals?.series || 0),
    episodes: Number(totals?.episodes || 0),
    total: Number(totals?.total || 0),
    byProvider,
    lastSync,
  };
}

export function listJustWatchCatalog(opts: {
  mediaType?: "movie" | "series" | "episode";
  providerCode?: string;
  search?: string;
  limit?: number;
  offset?: number;
} = {}): JustWatchCatalogRow[] {
  ensureJustWatchTable();
  const clauses: string[] = [];
  const params: Array<string | number> = [];

  if (opts.mediaType) {
    clauses.push("media_type = ?");
    params.push(opts.mediaType);
  }
  if (opts.providerCode) {
    clauses.push("LOWER(provider_code) = LOWER(?)");
    params.push(opts.providerCode.trim());
  }
  if (opts.search?.trim()) {
    clauses.push("(LOWER(title) LIKE ? OR LOWER(COALESCE(series_title, '')) LIKE ?)");
    const q = `%${opts.search.trim().toLowerCase()}%`;
    params.push(q, q);
  }

  const limit = Math.max(1, Math.min(200, Number(opts.limit) || 50));
  const offset = Math.max(0, Number(opts.offset) || 0);
  const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
  const sql = `
    SELECT id, jw_id as jwId, media_type as mediaType, title, original_title as originalTitle,
           release_year as releaseYear, poster_url as posterUrl, imdb_id as imdbId, tmdb_id as tmdbId,
           season_number as seasonNumber, episode_number as episodeNumber,
           series_jw_id as seriesJwId, series_title as seriesTitle,
           provider_name as providerName, provider_code as providerCode,
           monetization_type as monetizationType, watch_url as watchUrl,
           canonical_key as canonicalKey, synced_at as syncedAt
    FROM justwatch_catalog
    ${where}
    ORDER BY synced_at DESC, title ASC, COALESCE(season_number, 0) ASC, COALESCE(episode_number, 0) ASC
    LIMIT ? OFFSET ?
  `;
  return getRawDb().prepare(sql).all(...params, limit, offset) as unknown as JustWatchCatalogRow[];
}
