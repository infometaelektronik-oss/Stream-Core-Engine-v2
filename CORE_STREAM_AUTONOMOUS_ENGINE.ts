
/**
 * CORE STREAM ENGINE
 * AUTONOMOUS DISCOVERY + INTELLIGENCE + VALIDATION
 *
 * Tek dosyalık birleşik motor.
 */

// ============================================================
// 1. TYPES AND CONFIGURATION
// ============================================================

export type MediaCategory =
  | "movie"
  | "series"
  | "anime"
  | "live-tv"
  | "radio"
  | "music"
  | "podcast"
  | "sports"
  | "news"
  | "documentary"
  | "education"
  | "unknown";

export type SourceProtocol =
  | "http"
  | "https"
  | "hls"
  | "dash"
  | "m3u"
  | "rtmp"
  | "magnet"
  | "unknown";

export type SourceStatus =
  | "discovered"
  | "valid"
  | "unavailable"
  | "restricted"
  | "invalid"
  | "error";

export interface MediaMetadata {
  title?: string;
  description?: string;
  category: MediaCategory;
  language?: string;
  country?: string;
  year?: number;
  logo?: string;
  group?: string;
  tags?: string[];
}

export interface MediaSource {
  id: string;
  url: string;
  protocol: SourceProtocol;
  status: SourceStatus;
  metadata: MediaMetadata;
  provider?: string;
  discoveredAt: string;
  lastCheckedAt?: string;
  lastError?: string;
  healthScore: number;
}

export interface DiscoveryQuery {
  query?: string;
  category?: MediaCategory;
  language?: string;
  country?: string;
  limit?: number;
}

export interface DiscoveryProvider {
  name: string;
  enabled: boolean;
  search(query: DiscoveryQuery): Promise<MediaSource[]>;
}

export interface EngineConfig {
  maxResults: number;
  concurrency: number;
  retryAttempts: number;
  retryDelayMs: number;
  validationTimeoutMs: number;
  monitoringIntervalMs: number;
  allowMagnet: boolean;
}

const DEFAULT_CONFIG: EngineConfig = {
  maxResults: 100,
  concurrency: 5,
  retryAttempts: 2,
  retryDelayMs: 1500,
  validationTimeoutMs: 12000,
  monitoringIntervalMs: 15 * 60 * 1000,
  allowMagnet: false
};

// ============================================================
// 2. COMMON UTILITIES
// ============================================================

function makeId(): string {
  return globalThis.crypto?.randomUUID?.() ??
    `cs-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function normalizeUrl(value: string): string {
  try {
    const url = new URL(value.trim());
    url.hash = "";
    url.hostname = url.hostname.toLowerCase();

    if (url.protocol === "http:" || url.protocol === "https:") {
      url.pathname = url.pathname.replace(/\/+$/, "") || "/";
    }

    return url.toString();
  } catch {
    return value.trim();
  }
}

export function detectProtocol(value: string): SourceProtocol {
  const url = value.trim().toLowerCase();

  if (url.startsWith("magnet:")) return "magnet";
  if (url.startsWith("rtmp:")) return "rtmp";
  if (url.endsWith(".m3u8")) return "hls";
  if (url.endsWith(".mpd")) return "dash";
  if (url.endsWith(".m3u")) return "m3u";
  if (url.startsWith("https://")) return "https";
  if (url.startsWith("http://")) return "http";

  return "unknown";
}

export function detectCategory(value: string): MediaCategory {
  const text = value.toLowerCase();

  const rules: Array<[MediaCategory, RegExp]> = [
    ["anime", /anime|animasyon/],
    ["series", /series|dizi|season|episode/],
    ["movie", /movie|film|cinema/],
    ["live-tv", /iptv|live tv|television|canlı yayın/],
    ["radio", /radio|radyo/],
    ["music", /music|müzik|audio/],
    ["podcast", /podcast/],
    ["sports", /sports|spor|football|basketball/],
    ["news", /news|haber/],
    ["documentary", /documentary|belgesel/],
    ["education", /education|eğitim|lecture/]
  ];

  for (const [category, pattern] of rules) {
    if (pattern.test(text)) return category;
  }

  return "unknown";
}

export function createMediaSource(
  url: string,
  metadata: Partial<MediaMetadata> = {},
  provider?: string
): MediaSource {
  return {
    id: makeId(),
    url: normalizeUrl(url),
    protocol: detectProtocol(url),
    status: "discovered",
    metadata: {
      category: metadata.category ??
        detectCategory(`${metadata.title ?? ""} ${metadata.group ?? ""}`),
      ...metadata
    },
    provider,
    discoveredAt: new Date().toISOString(),
    healthScore: 0
  };
}

export function deduplicateSources(
  sources: MediaSource[]
): MediaSource[] {
  const unique = new Map<string, MediaSource>();

  for (const source of sources) {
    const key = normalizeUrl(source.url).toLowerCase();

    if (!unique.has(key)) {
      unique.set(key, {
        ...source,
        url: normalizeUrl(source.url)
      });
    }
  }

  return [...unique.values()];
}

function matchesQuery(
  source: MediaSource,
  query: DiscoveryQuery
): boolean {
  if (
    query.category &&
    source.metadata.category !== query.category
  ) return false;

  if (
    query.language &&
    source.metadata.language?.toLowerCase() !==
      query.language.toLowerCase()
  ) return false;

  if (
    query.country &&
    source.metadata.country?.toLowerCase() !==
      query.country.toLowerCase()
  ) return false;

  if (query.query) {
    const searchable = [
      source.metadata.title,
      source.metadata.description,
      source.metadata.group,
      ...(source.metadata.tags ?? [])
    ].filter(Boolean).join(" ").toLowerCase();

    if (!searchable.includes(query.query.toLowerCase())) {
      return false;
    }
  }

  return true;
}

// ============================================================
// 3. UNIVERSAL DISCOVERY ENGINE
// ============================================================

export const POLICY_DISABLED_PROVIDERS = new Set(["iptv", "iptv_org", "duckduckgo", "ddg"]);

export class UniversalDiscoveryEngine {
  private providers = new Map<string, DiscoveryProvider>();
  private sources = new Map<string, MediaSource>();

  constructor(private config: EngineConfig = DEFAULT_CONFIG) {}

  registerProvider(provider: DiscoveryProvider): void {
    const normalized = provider.name.trim().toLowerCase();
    this.providers.set(provider.name, {
      ...provider,
      enabled: POLICY_DISABLED_PROVIDERS.has(normalized) ? false : provider.enabled,
    });
  }

  disableProvider(name: string): void {
    const provider = this.providers.get(name);
    if (provider) provider.enabled = false;
  }

  enableProvider(name: string): void {
    const normalized = name.trim().toLowerCase();
    if (POLICY_DISABLED_PROVIDERS.has(normalized)) {
      return;
    }
    const provider = this.providers.get(name);
    if (provider) provider.enabled = true;
  }

  getProviders(): Array<{ name: string; enabled: boolean; policyDisabled: boolean }> {
    return [...this.providers.values()].map(provider => ({
      name: provider.name,
      enabled: provider.enabled,
      policyDisabled: POLICY_DISABLED_PROVIDERS.has(provider.name.trim().toLowerCase()),
    }));
  }

  async discover(
    query: DiscoveryQuery = {}
  ): Promise<MediaSource[]> {
    const activeProviders = [...this.providers.values()]
      .filter(provider => provider.enabled);

    const results = await Promise.allSettled(
      activeProviders.map(provider => provider.search(query))
    );

    const collected: MediaSource[] = [];

    for (const result of results) {
      if (result.status === "fulfilled") {
        collected.push(...result.value);
      }
    }

    const unique = deduplicateSources(collected)
      .filter(source => this.config.allowMagnet || source.protocol !== "magnet")
      .filter(source => matchesQuery(source, query))
      .slice(0, query.limit ?? this.config.maxResults);

    for (const source of unique) {
      this.sources.set(source.id, source);
    }

    return unique;
  }

  addSources(sources: MediaSource[]): MediaSource[] {
    const unique = deduplicateSources(sources)
      .filter(source => this.config.allowMagnet || source.protocol !== "magnet");

    for (const source of unique) {
      this.sources.set(source.id, source);
    }

    return unique;
  }

  getSources(): MediaSource[] {
    return [...this.sources.values()];
  }

  getSource(id: string): MediaSource | undefined {
    return this.sources.get(id);
  }

  updateSource(
    id: string,
    changes: Partial<MediaSource>
  ): MediaSource | undefined {
    const current = this.sources.get(id);
    if (!current) return undefined;

    const updated = { ...current, ...changes, id };
    this.sources.set(id, updated);
    return updated;
  }

  getStatistics() {
    const sources = this.getSources();

    return {
      total: sources.length,
      categories: sources.reduce<Record<string, number>>((acc, source) => {
        const key = source.metadata.category;
        acc[key] = (acc[key] ?? 0) + 1;
        return acc;
      }, {}),
      protocols: sources.reduce<Record<string, number>>((acc, source) => {
        acc[source.protocol] = (acc[source.protocol] ?? 0) + 1;
        return acc;
      }, {})
    };
  }
}

// ============================================================
// 4. SAFE SOURCE PROBE
// ============================================================

export interface SafeFetchRequest {
  url: string;
  method: "HEAD" | "GET";
  timeoutMs: number;
  headers?: Record<string, string>;
  signal?: AbortSignal;
}

export interface SafeFetchResponse {
  status: number;
  headers: Record<string, string>;
  blocked?: boolean;
  error?: string;
}

export interface SafeFetchAdapter {
  /**
   * Bu adaptör mevcut projenin smartFetch güvenlik katmanına
   * bağlanmalıdır. Doğrudan kontrolsüz fetch kullanma.
   */
  request(input: SafeFetchRequest): Promise<SafeFetchResponse>;
}

export interface ProbeResult {
  reachable: boolean;
  statusCode?: number;
  contentType?: string;
  checkedAt: string;
  restricted: boolean;
  error?: string;
}

export class CoreStreamSafeProbe {
  constructor(
    private adapter: SafeFetchAdapter,
    private timeoutMs = 12000
  ) {}

  async check(url: string): Promise<ProbeResult> {
    const checkedAt = new Date().toISOString();

    if (detectProtocol(url) === "magnet") {
      return {
        reachable: false,
        checkedAt,
        restricted: true,
        error: "Magnet adresi HTTP bağlantı testiyle doğrulanamaz."
      };
    }

    let response: SafeFetchResponse;

    try {
      response = await this.adapter.request({
        url,
        method: "HEAD",
        timeoutMs: this.timeoutMs
      });

      if (
        !response.blocked &&
        (response.status === 405 || response.status === 501)
      ) {
        response = await this.adapter.request({
          url,
          method: "GET",
          timeoutMs: this.timeoutMs,
          headers: { Range: "bytes=0-0" }
        });
      }
    } catch (error) {
      return {
        reachable: false,
        checkedAt,
        restricted: false,
        error: error instanceof Error ? error.message : "Probe error"
      };
    }

    if (response.blocked) {
      return {
        reachable: false,
        statusCode: response.status,
        checkedAt,
        restricted: true,
        error: response.error ?? "İstek güvenlik katmanı tarafından engellendi."
      };
    }

    const contentType =
      response.headers["content-type"] ??
      response.headers["Content-Type"];

    return {
      reachable: response.status >= 200 && response.status < 400,
      statusCode: response.status,
      contentType,
      checkedAt,
      restricted: false,
      error: response.status >= 400
        ? `HTTP ${response.status}`
        : undefined
    };
  }
}

// ============================================================
// 5. INTELLIGENCE AND VALIDATION ENGINE
// ============================================================

export interface ValidationResult {
  sourceId: string;
  status: SourceStatus;
  healthScore: number;
  checkedAt: string;
  probe: ProbeResult;
}

export interface SourceRepository {
  initialize(): Promise<void>;
  save(source: MediaSource): Promise<void>;
  saveMany(sources: MediaSource[]): Promise<void>;
  getAll(): Promise<MediaSource[]>;
  getById(id: string): Promise<MediaSource | undefined>;
}

export interface AgentAdapter {
  /**
   * Mevcut AI ajan sistemine bağlanır.
   * Her görev için gerçek ajan sağlayıcısı kullanılmalıdır.
   */
  research?(query: DiscoveryQuery): Promise<MediaSource[]>;
  enrich?(source: MediaSource): Promise<Partial<MediaMetadata>>;
  evaluate?(source: MediaSource): Promise<number>;
}

export class CoreStreamIntelligenceEngine {
  private running = false;

  constructor(
    private discovery: UniversalDiscoveryEngine,
    private probe: CoreStreamSafeProbe,
    private repository: SourceRepository,
    private agents: AgentAdapter = {},
    private config: EngineConfig = DEFAULT_CONFIG
  ) {}

  async initialize(): Promise<void> {
    await this.repository.initialize();

    const saved = await this.repository.getAll();
    this.discovery.addSources(saved);
  }

  async discoverAndAnalyze(
    query: DiscoveryQuery = {}
  ): Promise<MediaSource[]> {
    const providerResults = await this.discovery.discover(query);

    let agentResults: MediaSource[] = [];

    if (this.agents.research) {
      try {
        agentResults = await this.agents.research(query);
      } catch {
        // Ajan hatası diğer sağlayıcıların sonuçlarını durdurmaz.
      }
    }

    const combined = deduplicateSources([
      ...providerResults,
      ...agentResults
    ]).filter(source => matchesQuery(source, query));

    const enriched: MediaSource[] = [];

    for (const source of combined) {
      let updated = source;

      if (this.agents.enrich) {
        try {
          const metadata = await this.agents.enrich(source);
          updated = {
            ...source,
            metadata: {
              ...source.metadata,
              ...metadata
            }
          };
        } catch {
          // Metadata hatası kaynak kaydını engellemez.
        }
      }

      enriched.push(updated);
    }

    this.discovery.addSources(enriched);
    await this.repository.saveMany(enriched);

    return enriched;
  }

  async validate(sourceId: string): Promise<ValidationResult> {
    const source = this.discovery.getSource(sourceId) ??
      await this.repository.getById(sourceId);

    if (!source) {
      throw new Error(`Kaynak bulunamadı: ${sourceId}`);
    }

    const probeResult = await this.probe.check(source.url);

    let healthScore = probeResult.reachable ? 80 : 0;

    if (probeResult.statusCode === 200) healthScore = 100;
    if (probeResult.statusCode === 206) healthScore = 95;
    if (probeResult.statusCode === 403) healthScore = 20;
    if (probeResult.restricted) healthScore = 0;

    if (this.agents.evaluate) {
      try {
        const score = await this.agents.evaluate(source);

        if (Number.isFinite(score)) {
          healthScore = Math.max(
            0,
            Math.min(100, Math.round((healthScore + score) / 2))
          );
        }
      } catch {
        // Değerlendirme ajanının hatası probe sonucunu silmez.
      }
    }

    const status: SourceStatus =
      probeResult.restricted ? "restricted" :
      probeResult.reachable ? "valid" :
      probeResult.statusCode ? "unavailable" :
      "error";

    const updated: MediaSource = {
      ...source,
      status,
      healthScore,
      lastCheckedAt: probeResult.checkedAt,
      lastError: probeResult.error
    };

    this.discovery.updateSource(sourceId, updated);
    await this.repository.save(updated);

    return {
      sourceId,
      status,
      healthScore,
      checkedAt: probeResult.checkedAt,
      probe: probeResult
    };
  }

  async validateAll(): Promise<ValidationResult[]> {
    const sources = this.discovery.getSources();
    const results: ValidationResult[] = [];

    for (let i = 0; i < sources.length; i += this.config.concurrency) {
      const batch = sources.slice(i, i + this.config.concurrency);

      const batchResults = await Promise.allSettled(
        batch.map(source => this.validate(source.id))
      );

      for (const result of batchResults) {
        if (result.status === "fulfilled") {
          results.push(result.value);
        }
      }
    }

    return results;
  }

  async run(query: DiscoveryQuery = {}) {
    if (this.running) {
      throw new Error("Araştırma görevi zaten çalışıyor.");
    }

    this.running = true;

    try {
      const discovered = await this.discoverAndAnalyze(query);
      const validation = await this.validateAll();

      return {
        discovered: discovered.length,
        validated: validation.length,
        valid: validation.filter(item => item.status === "valid").length,
        unavailable: validation.filter(
          item => item.status === "unavailable"
        ).length,
        restricted: validation.filter(
          item => item.status === "restricted"
        ).length,
        errors: validation.filter(item => item.status === "error").length,
        statistics: this.discovery.getStatistics()
      };
    } finally {
      this.running = false;
    }
  }

  getStatistics() {
    return {
      ...this.discovery.getStatistics(),
      running: this.running
    };
  }
}

// ============================================================
// 6. SQLITE REPOSITORY
// ============================================================

export interface SQLiteStatement {
  run(...params: unknown[]): unknown;
  get(...params: unknown[]): unknown;
  all(...params: unknown[]): unknown[];
}

export interface SQLiteDatabase {
  exec(sql: string): unknown;
  prepare(sql: string): SQLiteStatement;
}

export interface EngineRunRecord {
  id: string;
  queryJson: string;
  discovered: number;
  validated: number;
  valid: number;
  unavailable: number;
  restricted: number;
  errors: number;
  durationMs: number;
  source: string;
  createdAt: string;
}

/**
 * Ayrı bir core_stream_sources ve core_stream_engine_runs tablosu kullanır.
 * Mevcut tabloları değiştirmez.
 */
export class CoreStreamSQLiteRepository implements SourceRepository {
  private initialized = false;

  constructor(private db: SQLiteDatabase) {}

  async initialize(): Promise<void> {
    if (this.initialized) return;

    this.db.exec(`
      CREATE TABLE IF NOT EXISTS core_stream_sources (
        id TEXT PRIMARY KEY,
        url TEXT NOT NULL UNIQUE,
        protocol TEXT NOT NULL,
        status TEXT NOT NULL,
        metadata_json TEXT NOT NULL,
        provider TEXT,
        discovered_at TEXT NOT NULL,
        last_checked_at TEXT,
        last_error TEXT,
        health_score INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS idx_css_status ON core_stream_sources(status);
      CREATE INDEX IF NOT EXISTS idx_css_protocol ON core_stream_sources(protocol);
      CREATE INDEX IF NOT EXISTS idx_css_health ON core_stream_sources(health_score DESC);
      CREATE INDEX IF NOT EXISTS idx_css_discovered ON core_stream_sources(discovered_at DESC);

      CREATE TABLE IF NOT EXISTS core_stream_engine_runs (
        id TEXT PRIMARY KEY,
        query_json TEXT NOT NULL,
        discovered INTEGER NOT NULL DEFAULT 0,
        validated INTEGER NOT NULL DEFAULT 0,
        valid INTEGER NOT NULL DEFAULT 0,
        unavailable INTEGER NOT NULL DEFAULT 0,
        restricted INTEGER NOT NULL DEFAULT 0,
        errors INTEGER NOT NULL DEFAULT 0,
        duration_ms INTEGER NOT NULL DEFAULT 0,
        source TEXT NOT NULL DEFAULT 'manual',
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_cser_created ON core_stream_engine_runs(created_at DESC);
    `);

    this.initialized = true;
  }

  async save(source: MediaSource): Promise<void> {
    await this.initialize();

    this.db.prepare(`
      INSERT INTO core_stream_sources (
        id, url, protocol, status, metadata_json,
        provider, discovered_at, last_checked_at,
        last_error, health_score
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(url) DO UPDATE SET
        protocol = excluded.protocol,
        status = excluded.status,
        metadata_json = excluded.metadata_json,
        provider = excluded.provider,
        last_checked_at = excluded.last_checked_at,
        last_error = excluded.last_error,
        health_score = excluded.health_score
    `).run(
      source.id,
      source.url,
      source.protocol,
      source.status,
      JSON.stringify(source.metadata),
      source.provider ?? null,
      source.discoveredAt,
      source.lastCheckedAt ?? null,
      source.lastError ?? null,
      source.healthScore
    );
  }

  async saveMany(sources: MediaSource[]): Promise<void> {
    await this.initialize();
    if (sources.length === 0) return;

    const stmt = this.db.prepare(`
      INSERT INTO core_stream_sources (
        id, url, protocol, status, metadata_json,
        provider, discovered_at, last_checked_at,
        last_error, health_score
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(url) DO UPDATE SET
        protocol = excluded.protocol,
        status = excluded.status,
        metadata_json = excluded.metadata_json,
        provider = excluded.provider,
        last_checked_at = excluded.last_checked_at,
        last_error = excluded.last_error,
        health_score = excluded.health_score
    `);

    this.db.exec("BEGIN");
    try {
      for (const source of sources) {
        stmt.run(
          source.id,
          source.url,
          source.protocol,
          source.status,
          JSON.stringify(source.metadata),
          source.provider ?? null,
          source.discoveredAt,
          source.lastCheckedAt ?? null,
          source.lastError ?? null,
          source.healthScore
        );
      }
      this.db.exec("COMMIT");
    } catch (err) {
      try {
        this.db.exec("ROLLBACK");
      } catch {}
      throw err;
    }
  }

  async getAll(): Promise<MediaSource[]> {
    await this.initialize();

    const rows = this.db.prepare(`
      SELECT * FROM core_stream_sources
      ORDER BY discovered_at DESC
    `).all();

    return rows.map(row => this.mapRow(row as Record<string, unknown>));
  }

  async findFiltered(opts: {
    status?: SourceStatus;
    protocol?: SourceProtocol;
    category?: MediaCategory;
    provider?: string;
    search?: string;
    limit?: number;
    offset?: number;
  } = {}): Promise<{ items: MediaSource[]; total: number }> {
    await this.initialize();
    const clauses: string[] = [];
    const params: unknown[] = [];

    if (opts.status) {
      clauses.push("status = ?");
      params.push(opts.status);
    }
    if (opts.protocol) {
      clauses.push("protocol = ?");
      params.push(opts.protocol);
    }
    if (opts.provider?.trim()) {
      clauses.push("LOWER(COALESCE(provider, '')) = LOWER(?)");
      params.push(opts.provider.trim());
    }
    if (opts.category) {
      clauses.push("LOWER(metadata_json) LIKE ?");
      params.push(`%"category":"${opts.category.toLowerCase()}"%`);
    }
    if (opts.search?.trim()) {
      const q = `%${opts.search.trim().toLowerCase()}%`;
      clauses.push("(LOWER(url) LIKE ? OR LOWER(metadata_json) LIKE ? OR LOWER(COALESCE(provider, '')) LIKE ?)");
      params.push(q, q, q);
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const countRow = this.db
      .prepare(`SELECT count(*) as total FROM core_stream_sources ${where}`)
      .get(...params) as { total?: number } | undefined;

    const limit = Math.max(1, Math.min(200, Number(opts.limit) || 50));
    const offset = Math.max(0, Number(opts.offset) || 0);
    const rows = this.db
      .prepare(
        `SELECT * FROM core_stream_sources
         ${where}
         ORDER BY health_score DESC, discovered_at DESC
         LIMIT ? OFFSET ?`
      )
      .all(...params, limit, offset);

    return {
      items: rows.map(row => this.mapRow(row as Record<string, unknown>)),
      total: Number(countRow?.total || 0),
    };
  }

  async getById(id: string): Promise<MediaSource | undefined> {
    await this.initialize();

    const row = this.db.prepare(`
      SELECT * FROM core_stream_sources WHERE id = ?
    `).get(id);

    if (!row) return undefined;

    return this.mapRow(row as Record<string, unknown>);
  }

  async deleteById(id: string): Promise<boolean> {
    await this.initialize();
    const res = this.db.prepare("DELETE FROM core_stream_sources WHERE id = ?").run(id) as
      | { changes?: number }
      | undefined;
    return Number(res?.changes || 0) > 0;
  }

  async getSummary(): Promise<{
    total: number;
    valid: number;
    unavailable: number;
    restricted: number;
    discovered: number;
    errors: number;
    avgHealthScore: number;
    byProvider: Array<{ provider: string; count: number }>;
    byProtocol: Array<{ protocol: string; count: number }>;
  }> {
    await this.initialize();
    const totals = this.db
      .prepare(
        `SELECT
           count(*) as total,
           coalesce(sum(CASE WHEN status = 'valid' THEN 1 ELSE 0 END), 0) as valid,
           coalesce(sum(CASE WHEN status = 'unavailable' THEN 1 ELSE 0 END), 0) as unavailable,
           coalesce(sum(CASE WHEN status = 'restricted' THEN 1 ELSE 0 END), 0) as restricted,
           coalesce(sum(CASE WHEN status = 'discovered' THEN 1 ELSE 0 END), 0) as discovered,
           coalesce(sum(CASE WHEN status = 'error' THEN 1 ELSE 0 END), 0) as errors,
           coalesce(round(avg(health_score), 1), 0) as avgHealthScore
         FROM core_stream_sources`
      )
      .get() as Record<string, number> | undefined;

    const byProvider = this.db
      .prepare(
        `SELECT COALESCE(provider, 'unknown') as provider, count(*) as count
         FROM core_stream_sources
         GROUP BY provider
         ORDER BY count DESC
         LIMIT 20`
      )
      .all() as Array<{ provider: string; count: number }>;

    const byProtocol = this.db
      .prepare(
        `SELECT protocol, count(*) as count
         FROM core_stream_sources
         GROUP BY protocol
         ORDER BY count DESC`
      )
      .all() as Array<{ protocol: string; count: number }>;

    return {
      total: Number(totals?.total || 0),
      valid: Number(totals?.valid || 0),
      unavailable: Number(totals?.unavailable || 0),
      restricted: Number(totals?.restricted || 0),
      discovered: Number(totals?.discovered || 0),
      errors: Number(totals?.errors || 0),
      avgHealthScore: Number(totals?.avgHealthScore || 0),
      byProvider: byProvider.map(r => ({ provider: String(r.provider), count: Number(r.count) })),
      byProtocol: byProtocol.map(r => ({ protocol: String(r.protocol), count: Number(r.count) })),
    };
  }

  async recordRun(record: Omit<EngineRunRecord, "id" | "createdAt"> & { id?: string; createdAt?: string }): Promise<EngineRunRecord> {
    await this.initialize();
    const saved: EngineRunRecord = {
      id: record.id ?? makeId(),
      queryJson: record.queryJson,
      discovered: record.discovered,
      validated: record.validated,
      valid: record.valid,
      unavailable: record.unavailable,
      restricted: record.restricted,
      errors: record.errors,
      durationMs: record.durationMs,
      source: record.source,
      createdAt: record.createdAt ?? new Date().toISOString(),
    };

    this.db.prepare(`
      INSERT INTO core_stream_engine_runs (
        id, query_json, discovered, validated, valid, unavailable,
        restricted, errors, duration_ms, source, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      saved.id,
      saved.queryJson,
      saved.discovered,
      saved.validated,
      saved.valid,
      saved.unavailable,
      saved.restricted,
      saved.errors,
      saved.durationMs,
      saved.source,
      saved.createdAt
    );

    return saved;
  }

  async getRecentRuns(limit = 10): Promise<EngineRunRecord[]> {
    await this.initialize();
    const safeLimit = Math.max(1, Math.min(50, Number(limit) || 10));
    const rows = this.db
      .prepare(`SELECT * FROM core_stream_engine_runs ORDER BY created_at DESC LIMIT ?`)
      .all(safeLimit) as Array<Record<string, unknown>>;

    return rows.map(row => ({
      id: String(row.id),
      queryJson: String(row.query_json || "{}"),
      discovered: Number(row.discovered || 0),
      validated: Number(row.validated || 0),
      valid: Number(row.valid || 0),
      unavailable: Number(row.unavailable || 0),
      restricted: Number(row.restricted || 0),
      errors: Number(row.errors || 0),
      durationMs: Number(row.duration_ms || 0),
      source: String(row.source || "manual"),
      createdAt: String(row.created_at),
    }));
  }

  private mapRow(row: Record<string, unknown>): MediaSource {
    let metadata: MediaMetadata = { category: "unknown" };
    try {
      const parsed = JSON.parse(String(row.metadata_json));
      if (parsed && typeof parsed === "object") {
        metadata = parsed as MediaMetadata;
      }
    } catch {
      metadata = { category: "unknown" };
    }

    return {
      id: String(row.id),
      url: String(row.url),
      protocol: String(row.protocol) as SourceProtocol,
      status: String(row.status) as SourceStatus,
      metadata,
      provider: row.provider ? String(row.provider) : undefined,
      discoveredAt: String(row.discovered_at),
      lastCheckedAt: row.last_checked_at ? String(row.last_checked_at) : undefined,
      lastError: row.last_error ? String(row.last_error) : undefined,
      healthScore: Number(row.health_score || 0),
    };
  }
}