// Real runtime integration layer for CORE_STREAM_AUTONOMOUS_ENGINE.ts.
// Connects:
// - Existing safe network layer (`smartFetch`) with strict SSRF & blocked-host guardrails
// - Existing SQLite database (`data/streams.db`) via CoreStreamSQLiteRepository
// - Existing NVIDIA NIM AI agents (`discoverTurkishUrlsWithGeminiGrounding`, `smartHeuristicResolve`, `resolveStreamWithGemini`)
// - Existing active discovery portals (`official_tr`, `vod_portals`, `ddizi`) + synced JustWatch/Cinemeta catalogs
// Keeps IPTV (`iptv_org`) and DuckDuckGo (`duckduckgo`) strictly disabled.

import {
  CoreStreamIntelligenceEngine,
  CoreStreamSafeProbe,
  CoreStreamSQLiteRepository,
  UniversalDiscoveryEngine,
  createMediaSource,
  detectCategory,
  type AgentAdapter,
  type DiscoveryProvider,
  type DiscoveryQuery,
  type EngineRunRecord,
  type MediaCategory,
  type MediaMetadata,
  type MediaSource,
  type SafeFetchAdapter,
  type SafeFetchRequest,
  type SafeFetchResponse,
  type SourceProtocol,
  type SourceStatus,
  type SQLiteDatabase,
} from "../../../CORE_STREAM_AUTONOMOUS_ENGINE";
import { getRawDb } from "../db";
import { smartFetch } from "./fetch.server";
import { discoverFromPortal } from "./discovery.server";
import {
  discoverTurkishUrlsWithGeminiGrounding,
  resolveStreamWithGemini,
  smartHeuristicResolve,
} from "./nlp.server";
import { isNvidiaConfigured, isNvidiaCoolingDown } from "./nvidia-nim.server";
import { listJustWatchCatalog } from "./justwatch.server";
import { listCinemetaCatalog } from "./cinemeta.server";

const BLOCKED_HOSTS_RE =
  /(?:^|\.)(?:duckduckgo\.com|iptv-org\.github\.io|github\.com|raw\.githubusercontent\.com|archive\.org|youtube\.com|youtu\.be)$/i;
const BLOCKED_URL_KEYWORD_RE = /(?:iptv-org|duckduckgo\.com|^magnet:|\{\{|\}\}|%7b%7b|%7d%7d|\/(?:change-password|reset-password|login|logout|register|signin|signup|uye-giris|hesabim)(?:\/|$|\?))/i;

function isPrivateOrLocalHostname(hostname: string): boolean {
  const h = hostname.trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (!h || h === "localhost" || h === "::1" || h === "0.0.0.0" || h.endsWith(".local")) return true;
  if (/^127\./.test(h) || /^10\./.test(h) || /^192\.168\./.test(h) || /^169\.254\./.test(h) || /^0\./.test(h)) {
    return true;
  }
  const m172 = h.match(/^172\.(\d{1,3})\./);
  if (m172) {
    const second = Number(m172[1]);
    if (second >= 16 && second <= 31) return true;
  }
  return false;
}

/** Validates outbound HTTP/HTTPS research targets and blocks SSRF, magnets, DuckDuckGo, and IPTV-org. */
export function isSafePublicResearchUrl(rawUrl: string): boolean {
  if (!rawUrl || typeof rawUrl !== "string") return false;
  const trimmed = rawUrl.trim();
  if (!trimmed || BLOCKED_URL_KEYWORD_RE.test(trimmed)) return false;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return false;
  if (isPrivateOrLocalHostname(parsed.hostname)) return false;
  if (BLOCKED_HOSTS_RE.test(parsed.hostname)) return false;
  return true;
}

/** Adapter binding CoreStreamSafeProbe to the project's existing smartFetch safety layer. */
export function createSmartFetchAdapter(
  fetchImpl: typeof smartFetch = smartFetch
): SafeFetchAdapter {
  return {
    async request(input: SafeFetchRequest): Promise<SafeFetchResponse> {
      if (!isSafePublicResearchUrl(input.url)) {
        return {
          status: 403,
          headers: {},
          blocked: true,
          error: "Güvenlik politikası: yalnızca herkese açık izinli HTTP/HTTPS adresleri taranabilir.",
        };
      }

      const res = await fetchImpl(input.url, {
        method: input.method,
        timeoutMs: input.timeoutMs,
        extraHeaders: input.headers,
        kind: /\.(m3u8|mpd|mp4|ts)(\?|$)/i.test(input.url) ? "media" : "document",
        respectCooldown: true,
        allowPlaywrightFallback: false,
      });

      const headers: Record<string, string> = {};
      if (res.headers) {
        res.headers.forEach((value, key) => {
          headers[key.toLowerCase()] = value;
        });
      }

      return {
        status: res.status,
        headers,
        blocked: res.blocked,
        error: res.blocked
          ? `Erişim kısıtlandı (${res.errorKind || res.status})`
          : res.status === 0
          ? `Ağ hatası (${res.errorKind || "network"})`
          : undefined,
      };
    },
  };
}

function mapCatalogTypeToCategory(mediaType: string): MediaCategory {
  if (mediaType === "movie") return "movie";
  if (mediaType === "series" || mediaType === "episode") return "series";
  return "unknown";
}

function mapStreamTypeToCategory(type: string, fallbackText = ""): MediaCategory {
  if (type === "movie") return "movie";
  if (type === "series") return "series";
  if (type === "radio") return "radio";
  return detectCategory(fallbackText);
}

/** Builds active safe providers while keeping DuckDuckGo and IPTV-org explicitly disabled. */
export function createProjectProviders(): DiscoveryProvider[] {
  const officialTrPortals: DiscoveryProvider = {
    name: "official_tr_portals",
    enabled: true,
    async search(query: DiscoveryQuery): Promise<MediaSource[]> {
      const q = query.query?.trim() || "";
      const [officialUrls, vodUrls] = await Promise.all([
        discoverFromPortal("official_tr", q).catch(() => [] as string[]),
        discoverFromPortal("vod_portals", q).catch(() => [] as string[]),
      ]);
      const merged = Array.from(new Set([...officialUrls, ...vodUrls]))
        .filter((url) => isSafePublicResearchUrl(url))
        .slice(0, Math.min(query.limit ?? 30, 40));

      return merged.map((url) => {
        const host = (() => {
          try {
            return new URL(url).hostname;
          } catch {
            return "portal";
          }
        })();
        return createMediaSource(
          url,
          {
            title: q ? `${host} - ${q}` : host,
            category: detectCategory(url) !== "unknown" ? detectCategory(url) : query.category ?? "unknown",
            country: "TR",
            language: "tr",
            group: "official_tr_portals",
          },
          "official_tr_portals"
        );
      });
    },
  };

  const turkishDdiziVod: DiscoveryProvider = {
    name: "turkish_ddizi_vod",
    enabled: true,
    async search(query: DiscoveryQuery): Promise<MediaSource[]> {
      if (query.category && query.category !== "series" && query.category !== "movie") return [];
      const urls = await discoverFromPortal("ddizi", query.query?.trim() || "").catch(() => [] as string[]);
      return urls
        .filter((url) => isSafePublicResearchUrl(url))
        .slice(0, Math.min(query.limit ?? 20, 25))
        .map((url) =>
          createMediaSource(
            url,
            {
              title: query.query?.trim() || "Türkçe Dizi Portalı",
              category: "series",
              country: "TR",
              language: "tr",
              group: "ddizi",
            },
            "turkish_ddizi_vod"
          )
        );
    },
  };

  const justwatchCatalogProvider: DiscoveryProvider = {
    name: "justwatch_tr_catalog",
    enabled: true,
    async search(query: DiscoveryQuery): Promise<MediaSource[]> {
      const mediaType =
        query.category === "movie" ? "movie" : query.category === "series" ? "series" : undefined;
      try {
        const rows = listJustWatchCatalog({
          mediaType,
          search: query.query,
          limit: Math.min(query.limit ?? 25, 50),
        });
        return rows
          .filter((r) => Boolean(r.watchUrl && isSafePublicResearchUrl(r.watchUrl)))
          .map((r) =>
            createMediaSource(
              r.watchUrl!,
              {
                title: r.title,
                category: mapCatalogTypeToCategory(r.mediaType),
                country: "TR",
                language: "tr",
                year: r.releaseYear ?? undefined,
                logo: r.posterUrl ?? undefined,
                group: r.providerName ?? "JustWatch TR",
                tags: [r.mediaType, ...(r.providerCode ? [r.providerCode] : [])],
              },
              "justwatch_tr_catalog"
            )
          );
      } catch {
        return [];
      }
    },
  };

  const cinemetaCatalogProvider: DiscoveryProvider = {
    name: "cinemeta_top_catalog",
    enabled: true,
    async search(query: DiscoveryQuery): Promise<MediaSource[]> {
      const mediaType =
        query.category === "movie" ? "movie" : query.category === "series" ? "series" : undefined;
      try {
        const rows = listCinemetaCatalog({
          mediaType,
          search: query.query,
          limit: Math.min(query.limit ?? 25, 50),
        });
        return rows
          .filter((r) => isSafePublicResearchUrl(r.refUrl))
          .map((r) =>
            createMediaSource(
              r.refUrl,
              {
                title: r.title,
                description: r.description ?? undefined,
                category: mapCatalogTypeToCategory(r.mediaType),
                country: r.country ?? undefined,
                year: r.releaseYear ?? undefined,
                logo: r.posterUrl ?? undefined,
                group: "Cinemeta Top",
                tags: r.genres ? r.genres.split(",").map((g) => g.trim()).filter(Boolean) : undefined,
              },
              "cinemeta_top_catalog"
            )
          );
      } catch {
        return [];
      }
    },
  };

  // Explicitly disabled per project policy (IPTV-org & DuckDuckGo must remain disabled)
  const duckDuckGoDisabled: DiscoveryProvider = {
    name: "duckduckgo",
    enabled: false,
    async search(): Promise<MediaSource[]> {
      return [];
    },
  };

  const iptvOrgDisabled: DiscoveryProvider = {
    name: "iptv_org",
    enabled: false,
    async search(): Promise<MediaSource[]> {
      return [];
    },
  };

  return [
    officialTrPortals,
    turkishDdiziVod,
    justwatchCatalogProvider,
    cinemetaCatalogProvider,
    duckDuckGoDisabled,
    iptvOrgDisabled,
  ];
}

/** Connects the project's NVIDIA NIM AI agents + local heuristic classifier safely (bounded RPM). */
export function createProjectAgentAdapter(opts: { maxLlmEnrichPerRun?: number } = {}): AgentAdapter {
  const maxLlm = opts.maxLlmEnrichPerRun ?? 4;
  let llmCallsUsed = 0;

  return {
    async research(query: DiscoveryQuery): Promise<MediaSource[]> {
      if (!isNvidiaConfigured() || isNvidiaCoolingDown().cooling) return [];
      const focus: "all" | "live_tv" | "movies" | "series" =
        query.category === "movie"
          ? "movies"
          : query.category === "series"
          ? "series"
          : "all";
      const q = query.query?.trim() || "Güncel yerli ve yabancı film dizi";
      const found = await discoverTurkishUrlsWithGeminiGrounding(q, focus).catch(() => []);
      return found
        .filter((item) => isSafePublicResearchUrl(item.url))
        .map((item) =>
          createMediaSource(
            item.url,
            {
              title: item.title,
              category: detectCategory(`${item.title} ${item.url}`),
              country: "TR",
              language: "tr",
              group: "nvidia_nim_agent",
              tags: ["ai_discovered"],
            },
            "nvidia_nim_agent"
          )
        );
    },

    async enrich(source: MediaSource): Promise<Partial<MediaMetadata>> {
      const heuristic = smartHeuristicResolve({
        title: source.metadata.title,
        stream_url: source.url,
        source: source.provider,
        source_website: source.metadata.group,
      });

      const needsAi =
        (!source.metadata.title || source.metadata.category === "unknown") &&
        llmCallsUsed < maxLlm &&
        isNvidiaConfigured() &&
        !isNvidiaCoolingDown().cooling;

      if (needsAi) {
        llmCallsUsed++;
        const resolved = await resolveStreamWithGemini({
          id: source.id,
          title: source.metadata.title,
          stream_url: source.url,
          category: source.metadata.category,
          source: source.provider,
          source_website: source.metadata.group,
        }).catch(() => heuristic);

        return {
          title: source.metadata.title || resolved.title,
          category:
            source.metadata.category !== "unknown"
              ? source.metadata.category
              : mapStreamTypeToCategory(resolved.type, `${resolved.title} ${resolved.category}`),
          country: source.metadata.country || resolved.geo_country || undefined,
          group: source.metadata.group || resolved.category,
        };
      }

      return {
        title: source.metadata.title || heuristic.title,
        category:
          source.metadata.category !== "unknown"
            ? source.metadata.category
            : mapStreamTypeToCategory(heuristic.type, `${heuristic.title} ${heuristic.category}`),
        country: source.metadata.country || heuristic.geo_country || undefined,
        group: source.metadata.group || heuristic.category,
      };
    },

    async evaluate(source: MediaSource): Promise<number> {
      let score = 50;
      if (source.protocol === "hls" || source.protocol === "dash") score += 25;
      else if (source.protocol === "https") score += 15;
      else if (source.protocol === "magnet") return 0;

      if (source.metadata.category !== "unknown") score += 10;
      if (source.metadata.logo) score += 5;
      if (source.metadata.year) score += 5;
      if (source.provider === "justwatch_tr_catalog" || source.provider === "cinemeta_top_catalog") score += 5;
      return Math.max(0, Math.min(100, score));
    },
  };
}

interface AutonomousEngineRuntime {
  discovery: UniversalDiscoveryEngine;
  repository: CoreStreamSQLiteRepository;
  engine: CoreStreamIntelligenceEngine;
  initialized: boolean;
}

let runtime: AutonomousEngineRuntime | null = null;
let activeRunPromise: Promise<{
  ok: boolean;
  discovered: number;
  validated: number;
  valid: number;
  unavailable: number;
  restricted: number;
  errors: number;
  durationMs: number;
  statistics: ReturnType<UniversalDiscoveryEngine["getStatistics"]>;
  runRecord: EngineRunRecord;
}> | null = null;

function buildSQLiteAdapter(): SQLiteDatabase {
  const db = getRawDb();
  return {
    exec: (sql: string) => db.exec(sql),
    prepare: (sql: string) => {
      const stmt = db.prepare(sql);
      return {
        run: (...params: unknown[]) => stmt.run(...(params as any[])),
        get: (...params: unknown[]) => stmt.get(...(params as any[])),
        all: (...params: unknown[]) => stmt.all(...(params as any[])),
      };
    },
  };
}

export async function getAutonomousEngineRuntime(): Promise<AutonomousEngineRuntime> {
  if (!runtime) {
    const config = {
      maxResults: 60,
      concurrency: 5,
      retryAttempts: 2,
      retryDelayMs: 1200,
      validationTimeoutMs: 10000,
      monitoringIntervalMs: 30 * 60 * 1000,
      allowMagnet: false,
    };
    const discovery = new UniversalDiscoveryEngine(config);
    for (const provider of createProjectProviders()) {
      discovery.registerProvider(provider);
    }
    const probe = new CoreStreamSafeProbe(createSmartFetchAdapter(), config.validationTimeoutMs);
    const repository = new CoreStreamSQLiteRepository(buildSQLiteAdapter());
    const engine = new CoreStreamIntelligenceEngine(
      discovery,
      probe,
      repository,
      createProjectAgentAdapter({ maxLlmEnrichPerRun: 4 }),
      config
    );
    runtime = { discovery, repository, engine, initialized: false };
  }

  if (!runtime.initialized) {
    await runtime.engine.initialize();
    runtime.initialized = true;
  }

  return runtime;
}

export async function runAutonomousEngineCycle(
  query: DiscoveryQuery = {},
  source: "manual" | "scheduler" | "api" = "manual"
) {
  if (activeRunPromise) return activeRunPromise;

  activeRunPromise = (async () => {
    const started = Date.now();
    const rt = await getAutonomousEngineRuntime();

    const safeQuery: DiscoveryQuery = {
      query: typeof query.query === "string" ? query.query.trim().slice(0, 120) : undefined,
      category: query.category,
      language: typeof query.language === "string" ? query.language.trim().slice(0, 16) : undefined,
      country: typeof query.country === "string" ? query.country.trim().slice(0, 16) : undefined,
      limit: Math.max(1, Math.min(80, Number(query.limit) || 40)),
    };

    const result = await rt.engine.run(safeQuery);
    const durationMs = Date.now() - started;

    const runRecord = await rt.repository.recordRun({
      queryJson: JSON.stringify(safeQuery),
      discovered: result.discovered,
      validated: result.validated,
      valid: result.valid,
      unavailable: result.unavailable,
      restricted: result.restricted,
      errors: result.errors,
      durationMs,
      source,
    });

    try {
      getRawDb()
        .prepare("INSERT INTO scraper_logs (level, phase, message, meta, created_at) VALUES (?, 'autonomous_engine', ?, ?, ?)")
        .run(
          "ok",
          `Otonom Araştırma Motoru (${source}): ${result.discovered} kaynak keşfedildi, ${result.valid}/${result.validated} doğrulandı (${Math.round(durationMs / 1000)} sn).`,
          JSON.stringify(runRecord),
          runRecord.createdAt
        );
    } catch {}

    return {
      ok: true,
      ...result,
      durationMs,
      runRecord,
    };
  })();

  try {
    return await activeRunPromise;
  } finally {
    activeRunPromise = null;
  }
}

export async function validateAutonomousSource(sourceId: string) {
  const rt = await getAutonomousEngineRuntime();
  return rt.engine.validate(sourceId);
}

export async function getAutonomousEngineStatus() {
  const rt = await getAutonomousEngineRuntime();
  const [dbSummary, recentRuns] = await Promise.all([
    rt.repository.getSummary(),
    rt.repository.getRecentRuns(10),
  ]);
  const providers = rt.discovery.getProviders();
  return {
    ok: true,
    engine: rt.engine.getStatistics(),
    running: Boolean(activeRunPromise),
    providers,
    policy: {
      iptvDisabled: providers.filter((p) => p.name.toLowerCase().includes("iptv")).every((p) => !p.enabled),
      duckDuckGoDisabled: providers.filter((p) => p.name.toLowerCase().includes("duckduckgo")).every((p) => !p.enabled),
      allowMagnet: false,
    },
    ai: {
      provider: "NVIDIA NIM",
      configured: isNvidiaConfigured(),
      coolingDown: isNvidiaCoolingDown().cooling,
    },
    database: dbSummary,
    recentRuns,
  };
}

export async function listAutonomousEngineSources(opts: {
  status?: SourceStatus;
  protocol?: SourceProtocol;
  category?: MediaCategory;
  provider?: string;
  search?: string;
  limit?: number;
  offset?: number;
}) {
  const rt = await getAutonomousEngineRuntime();
  return rt.repository.findFiltered(opts);
}
