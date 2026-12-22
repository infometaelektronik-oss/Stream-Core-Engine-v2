// Real runtime integration for CORE_STREAM_AUTONOMOUS_MASTER.ts.
// Implements every contract adapter against existing Core Stream Engine services:
// - SafeHttpClient        -> smartFetch + isSafePublicResearchUrl (SSRF, private IP, DuckDuckGo, IPTV-org, magnet guard)
// - SourceRepository      -> Existing SQLite database (master_media_sources + master_agent_runs)
// - DiscoveryProvider     -> Real active_streams_catalog, official_tr_portals, justwatch_tr_catalog,
//                            cinemeta_top_catalog, premium_catalog (metadata-only), plus policy-locked disabled IPTV/DDG
// - AgentAdapter          -> MediaAnalysisAgent, ChannelClassificationAgent, StreamValidationAgent,
//                            DeduplicationAgent, RecoveryAgent, AiEnrichmentAgent (NVIDIA NIM)
// - DRMLicenseAdapter     -> AuthorizedEnvDrmLicenseAdapter (strictly env-backed, zero DRM bypass)

import crypto from "node:crypto";
import {
  ChannelClassificationAgent,
  CoreStreamAgentCoordinator,
  CoreStreamDRMIntelligence,
  CoreStreamOrchestrator,
  MediaAnalysisAgent,
  PREMIUM_CATALOG,
  StreamValidationAgent,
  UniversalDiscoveryEngine,
  detectDRM,
  inferProtocol,
  normalizeCandidate,
  stableId,
  type AccessTier,
  type AgentAdapter,
  type AgentContext,
  type AgentResult,
  type DRMLicenseAdapter,
  type DRMSystem,
  type DiscoveryCandidate,
  type DiscoveryProvider,
  type DiscoveryQuery,
  type SafeHttpClient,
  type SafeHttpResponse,
  type SourceRepository,
  type SourceStatus,
  type StreamProtocol,
} from "../../../CORE_STREAM_AUTONOMOUS_MASTER";
import { getRawDb } from "../db";
import { smartFetch } from "./fetch.server";
import { discoverFromPortal } from "./discovery.server";
import { isSafePublicResearchUrl } from "./autonomous-engine.server";
import { listJustWatchCatalog } from "./justwatch.server";
import { listCinemetaCatalog } from "./cinemeta.server";
import {
  discoverTurkishUrlsWithGeminiGrounding,
  resolveStreamWithGemini,
  smartHeuristicResolve,
} from "./nlp.server";
import { isNvidiaConfigured, isNvidiaCoolingDown } from "./nvidia-nim.server";

export interface MasterSourceRecord extends DiscoveryCandidate {
  id: string;
  status: SourceStatus;
  lastError: string | null;
  lastCheckedAt: number | null;
  discoveredAt: number;
  updatedAt: number;
}

export interface MasterAgentRunRecord {
  id: string;
  agent: string;
  discovered: number;
  processed: number;
  errors: string[];
  durationMs: number;
  triggerSource: string;
  createdAt: string;
}

export interface MasterSQLiteLike {
  exec(sql: string): unknown;
  prepare(sql: string): {
    run(...params: unknown[]): unknown;
    get(...params: unknown[]): unknown;
    all(...params: unknown[]): unknown[];
  };
}

/** SafeHttpClient backed by the project's existing smartFetch with strict SSRF and blocked-host checks. */
export function createMasterSafeHttpClient(
  fetchImpl: typeof smartFetch = smartFetch
): SafeHttpClient {
  return {
    async get(url: string, options = {}): Promise<SafeHttpResponse> {
      if (!isSafePublicResearchUrl(url)) {
        throw new Error("Güvenlik politikası: yalnızca herkese açık izinli HTTP/HTTPS adresleri sorgulanabilir.");
      }

      const res = await fetchImpl(url, {
        method: "GET",
        timeoutMs: Math.max(1000, Math.min(20_000, options.timeoutMs ?? 12_000)),
        extraHeaders: options.headers,
        kind: /\.(m3u8|mpd|mp4|ts)(\?|$)/i.test(url) ? "media" : "document",
        respectCooldown: true,
        allowPlaywrightFallback: false,
      });

      const headers: Record<string, string> = {};
      if (res.headers) {
        res.headers.forEach((value, key) => {
          headers[key.toLowerCase()] = value;
        });
      }

      const maxBytes = Math.max(1024, Math.min(2 * 1024 * 1024, options.maxBytes ?? 512 * 1024));
      const rawBody = typeof res.text === "string" ? res.text : "";
      const body = rawBody.length > maxBytes ? rawBody.slice(0, maxBytes) : rawBody;

      return {
        status: res.status,
        headers,
        body,
        finalUrl: res.finalUrl || url,
      };
    },
  };
}

/** Env-backed authorized DRM license server adapter. Never hardcodes keys or bypasses DRM. */
export class AuthorizedEnvDrmLicenseAdapter implements DRMLicenseAdapter {
  private readonly endpoint: string;
  private readonly defaultToken: string;

  constructor(
    endpoint = process.env.DRM_LICENSE_ENDPOINT || "",
    defaultToken = process.env.DRM_LICENSE_TOKEN || ""
  ) {
    this.endpoint = endpoint.trim();
    this.defaultToken = defaultToken.trim();
  }

  getStatus() {
    const endpointValid = this.endpoint.startsWith("https://") && isSafePublicResearchUrl(this.endpoint);
    return {
      configured: endpointValid && this.defaultToken.length > 0,
      endpointConfigured: endpointValid,
      tokenConfigured: this.defaultToken.length > 0,
      supportedSystems: ["WIDEVINE", "PLAYREADY", "FAIRPLAY", "CLEARKEY"] as DRMSystem[],
      mode: endpointValid && this.defaultToken.length > 0 ? "authorized_server_proxy" : "detection_only",
    };
  }

  async requestLicense(
    system: DRMSystem,
    challenge: ArrayBuffer,
    authorizedToken: string
  ): Promise<ArrayBuffer> {
    if (!this.endpoint) {
      throw new Error("DRM_LICENSE_ENDPOINT tanımlı değil. Yetkili lisans sunucusu yapılandırılmalıdır.");
    }
    if (!this.endpoint.startsWith("https://") || !isSafePublicResearchUrl(this.endpoint)) {
      throw new Error("DRM_LICENSE_ENDPOINT geçerli bir herkese açık HTTPS adresi olmalıdır.");
    }
    const token = (authorizedToken || this.defaultToken).trim();
    if (!token) {
      throw new Error("Yetkili lisans erişim belirteci (DRM_LICENSE_TOKEN) gerekli.");
    }

    const res = await fetch(this.endpoint, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/octet-stream",
        "X-DRM-System": system,
      },
      body: Buffer.from(challenge),
      signal: AbortSignal.timeout(12_000),
    });

    if (!res.ok) {
      throw new Error(`Yetkili DRM lisans sunucusu HTTP ${res.status} döndürdü.`);
    }
    return await res.arrayBuffer();
  }
}

/** Real SQLite SourceRepository operating on `master_media_sources` and `master_agent_runs`. */
export class CoreStreamMasterSQLiteRepository implements SourceRepository {
  private initialized = false;

  constructor(private db: MasterSQLiteLike) {}

  async initialize(): Promise<void> {
    if (this.initialized) return;

    this.db.exec(`
      CREATE TABLE IF NOT EXISTS master_media_sources (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        channel_name TEXT,
        category TEXT,
        country TEXT,
        language TEXT,
        access_tier TEXT NOT NULL DEFAULT 'UNKNOWN',
        protocol TEXT NOT NULL DEFAULT 'UNKNOWN',
        stream_url TEXT,
        metadata_url TEXT,
        epg_id TEXT,
        drm TEXT NOT NULL DEFAULT 'UNKNOWN',
        source_name TEXT,
        authorized INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'PENDING',
        last_error TEXT,
        last_checked_at INTEGER,
        discovered_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS idx_mms_stream_url ON master_media_sources(stream_url) WHERE stream_url IS NOT NULL AND stream_url != '';
      CREATE INDEX IF NOT EXISTS idx_mms_status ON master_media_sources(status);
      CREATE INDEX IF NOT EXISTS idx_mms_access_tier ON master_media_sources(access_tier);
      CREATE INDEX IF NOT EXISTS idx_mms_drm ON master_media_sources(drm);
      CREATE INDEX IF NOT EXISTS idx_mms_protocol ON master_media_sources(protocol);

      CREATE TABLE IF NOT EXISTS master_agent_runs (
        id TEXT PRIMARY KEY,
        agent TEXT NOT NULL,
        discovered INTEGER NOT NULL DEFAULT 0,
        processed INTEGER NOT NULL DEFAULT 0,
        errors_json TEXT NOT NULL DEFAULT '[]',
        duration_ms INTEGER NOT NULL DEFAULT 0,
        trigger_source TEXT NOT NULL DEFAULT 'manual',
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_mar_created ON master_agent_runs(created_at DESC);
    `);

    this.initialized = true;

    // Seed premium metadata catalog entries idempotently (no unauthorized stream URLs)
    for (const premium of PREMIUM_CATALOG) {
      await this.upsert({ ...premium, streamUrl: undefined, authorized: false });
    }
  }

  async upsert(candidate: DiscoveryCandidate): Promise<void> {
    await this.initialize();
    const norm = normalizeCandidate(candidate);
    const id = norm.id || stableId(norm);
    const ts = Date.now();
    const cleanStreamUrl = norm.streamUrl && norm.streamUrl.trim() ? norm.streamUrl.trim() : null;

    // Never duplicate an existing stream_url under a second ID
    if (cleanStreamUrl) {
      const existing = this.db
        .prepare("SELECT id, status FROM master_media_sources WHERE LOWER(stream_url) = LOWER(?) LIMIT 1")
        .get(cleanStreamUrl) as { id?: string; status?: string } | undefined;
      if (existing?.id) {
        this.db
          .prepare(
            `UPDATE master_media_sources
             SET name = ?, channel_name = COALESCE(?, channel_name), category = COALESCE(?, category),
                 country = COALESCE(?, country), language = COALESCE(?, language),
                 access_tier = CASE WHEN ? != 'UNKNOWN' THEN ? ELSE access_tier END,
                 protocol = CASE WHEN ? != 'UNKNOWN' THEN ? ELSE protocol END,
                 metadata_url = COALESCE(?, metadata_url), epg_id = COALESCE(?, epg_id),
                 drm = CASE WHEN ? != 'UNKNOWN' THEN ? ELSE drm END,
                 source_name = COALESCE(?, source_name),
                 authorized = CASE WHEN ? = 1 THEN 1 ELSE authorized END,
                 updated_at = ?
             WHERE id = ?`
          )
          .run(
            norm.name,
            norm.channelName ?? null,
            norm.category ?? null,
            norm.country ?? null,
            norm.language ?? null,
            norm.accessTier,
            norm.accessTier,
            norm.protocol ?? "UNKNOWN",
            norm.protocol ?? "UNKNOWN",
            norm.metadataUrl ?? null,
            norm.epgId ?? null,
            norm.drm ?? "UNKNOWN",
            norm.drm ?? "UNKNOWN",
            norm.sourceName ?? null,
            norm.authorized ? 1 : 0,
            ts,
            existing.id
          );
        return;
      }
    }

    this.db
      .prepare(
        `INSERT INTO master_media_sources (
          id, name, channel_name, category, country, language, access_tier,
          protocol, stream_url, metadata_url, epg_id, drm, source_name,
          authorized, status, discovered_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          name = excluded.name,
          channel_name = COALESCE(excluded.channel_name, channel_name),
          category = COALESCE(excluded.category, category),
          country = COALESCE(excluded.country, country),
          language = COALESCE(excluded.language, language),
          access_tier = CASE WHEN excluded.access_tier != 'UNKNOWN' THEN excluded.access_tier ELSE access_tier END,
          protocol = CASE WHEN excluded.protocol != 'UNKNOWN' THEN excluded.protocol ELSE protocol END,
          stream_url = COALESCE(excluded.stream_url, stream_url),
          metadata_url = COALESCE(excluded.metadata_url, metadata_url),
          epg_id = COALESCE(excluded.epg_id, epg_id),
          drm = CASE WHEN excluded.drm != 'UNKNOWN' THEN excluded.drm ELSE drm END,
          source_name = COALESCE(excluded.source_name, source_name),
          authorized = CASE WHEN excluded.authorized = 1 THEN 1 ELSE authorized END,
          updated_at = excluded.updated_at`
      )
      .run(
        id,
        norm.name,
        norm.channelName ?? null,
        norm.category ?? null,
        norm.country ?? null,
        norm.language ?? null,
        norm.accessTier,
        norm.protocol ?? "UNKNOWN",
        cleanStreamUrl,
        norm.metadataUrl ?? null,
        norm.epgId ?? null,
        norm.drm ?? "UNKNOWN",
        norm.sourceName ?? null,
        norm.authorized ? 1 : 0,
        norm.discoveredAt || ts,
        ts
      );
  }

  async findByUrl(url: string): Promise<DiscoveryCandidate | null> {
    await this.initialize();
    const row = this.db
      .prepare("SELECT * FROM master_media_sources WHERE LOWER(stream_url) = LOWER(?) LIMIT 1")
      .get(url.trim()) as Record<string, unknown> | undefined;
    return row ? this.mapRow(row) : null;
  }

  async listPending(limit = 50): Promise<DiscoveryCandidate[]> {
    await this.initialize();
    const safeLimit = Math.max(1, Math.min(500, Number(limit) || 50));
    const rows = this.db
      .prepare("SELECT * FROM master_media_sources WHERE status = 'PENDING' ORDER BY updated_at ASC LIMIT ?")
      .all(safeLimit) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapRow(r));
  }

  async listRecoverable(limit = 15): Promise<MasterSourceRecord[]> {
    await this.initialize();
    const safeLimit = Math.max(1, Math.min(100, Number(limit) || 15));
    const rows = this.db
      .prepare(
        `SELECT * FROM master_media_sources
         WHERE status IN ('INACTIVE', 'ERROR', 'PENDING')
           AND stream_url IS NOT NULL AND stream_url != ''
         ORDER BY COALESCE(last_checked_at, 0) ASC
         LIMIT ?`
      )
      .all(safeLimit) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapRow(r));
  }

  async updateStatus(id: string, status: SourceStatus, error?: string | null): Promise<void> {
    await this.initialize();
    const ts = Date.now();
    this.db
      .prepare(
        `UPDATE master_media_sources
         SET status = ?, last_error = ?, last_checked_at = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(status, error ?? null, ts, ts, id);
  }

  async listAll(limit = 200): Promise<DiscoveryCandidate[]> {
    await this.initialize();
    const safeLimit = Math.max(1, Math.min(1000, Number(limit) || 200));
    const rows = this.db
      .prepare("SELECT * FROM master_media_sources ORDER BY updated_at DESC LIMIT ?")
      .all(safeLimit) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapRow(r));
  }

  async deduplicateStored(): Promise<number> {
    await this.initialize();
    const rows = this.db
      .prepare(
        `SELECT id, LOWER(TRIM(stream_url)) as norm_url, updated_at
         FROM master_media_sources
         WHERE stream_url IS NOT NULL AND TRIM(stream_url) != ''
         ORDER BY updated_at DESC`
      )
      .all() as Array<{ id: string; norm_url: string; updated_at: number }>;

    const seen = new Set<string>();
    const toRemove: string[] = [];
    for (const r of rows) {
      if (seen.has(r.norm_url)) toRemove.push(r.id);
      else seen.add(r.norm_url);
    }

    if (toRemove.length === 0) return 0;
    const del = this.db.prepare("DELETE FROM master_media_sources WHERE id = ?");
    this.db.exec("BEGIN");
    try {
      for (const id of toRemove) del.run(id);
      this.db.exec("COMMIT");
    } catch (err) {
      try {
        this.db.exec("ROLLBACK");
      } catch {}
      throw err;
    }
    return toRemove.length;
  }

  async findFiltered(opts: {
    status?: SourceStatus;
    accessTier?: AccessTier;
    drm?: DRMSystem;
    protocol?: StreamProtocol;
    category?: string;
    search?: string;
    limit?: number;
    offset?: number;
  } = {}): Promise<{ items: MasterSourceRecord[]; total: number }> {
    await this.initialize();
    const clauses: string[] = [];
    const params: unknown[] = [];

    if (opts.status) {
      clauses.push("status = ?");
      params.push(opts.status);
    }
    if (opts.accessTier) {
      clauses.push("access_tier = ?");
      params.push(opts.accessTier);
    }
    if (opts.drm) {
      clauses.push("drm = ?");
      params.push(opts.drm);
    }
    if (opts.protocol) {
      clauses.push("protocol = ?");
      params.push(opts.protocol);
    }
    if (opts.category?.trim()) {
      clauses.push("UPPER(COALESCE(category, '')) = UPPER(?)");
      params.push(opts.category.trim());
    }
    if (opts.search?.trim()) {
      const q = `%${opts.search.trim().toLowerCase()}%`;
      clauses.push("(LOWER(name) LIKE ? OR LOWER(COALESCE(channel_name, '')) LIKE ? OR LOWER(COALESCE(stream_url, '')) LIKE ?)");
      params.push(q, q, q);
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const countRow = this.db
      .prepare(`SELECT count(*) as total FROM master_media_sources ${where}`)
      .get(...params) as { total?: number } | undefined;

    const limit = Math.max(1, Math.min(200, Number(opts.limit) || 50));
    const offset = Math.max(0, Number(opts.offset) || 0);
    const rows = this.db
      .prepare(`SELECT * FROM master_media_sources ${where} ORDER BY updated_at DESC LIMIT ? OFFSET ?`)
      .all(...params, limit, offset) as Array<Record<string, unknown>>;

    return {
      items: rows.map((r) => this.mapRow(r)),
      total: Number(countRow?.total || 0),
    };
  }

  async getSummary() {
    await this.initialize();
    const totals = this.db
      .prepare(
        `SELECT
           count(*) as total,
           coalesce(sum(CASE WHEN status = 'ACTIVE' THEN 1 ELSE 0 END), 0) as active,
           coalesce(sum(CASE WHEN status = 'INACTIVE' THEN 1 ELSE 0 END), 0) as inactive,
           coalesce(sum(CASE WHEN status = 'PENDING' THEN 1 ELSE 0 END), 0) as pending,
           coalesce(sum(CASE WHEN status = 'RESTRICTED' THEN 1 ELSE 0 END), 0) as restricted,
           coalesce(sum(CASE WHEN status = 'ERROR' THEN 1 ELSE 0 END), 0) as errors,
           coalesce(sum(CASE WHEN access_tier = 'FREE' THEN 1 ELSE 0 END), 0) as freeCount,
           coalesce(sum(CASE WHEN access_tier = 'PREMIUM' THEN 1 ELSE 0 END), 0) as premiumCount
         FROM master_media_sources`
      )
      .get() as Record<string, number> | undefined;

    const byDrm = this.db
      .prepare("SELECT drm, count(*) as count FROM master_media_sources GROUP BY drm ORDER BY count DESC")
      .all() as Array<{ drm: string; count: number }>;

    const byProtocol = this.db
      .prepare("SELECT protocol, count(*) as count FROM master_media_sources GROUP BY protocol ORDER BY count DESC")
      .all() as Array<{ protocol: string; count: number }>;

    return {
      total: Number(totals?.total || 0),
      active: Number(totals?.active || 0),
      inactive: Number(totals?.inactive || 0),
      pending: Number(totals?.pending || 0),
      restricted: Number(totals?.restricted || 0),
      errors: Number(totals?.errors || 0),
      freeCount: Number(totals?.freeCount || 0),
      premiumCount: Number(totals?.premiumCount || 0),
      byDrm: byDrm.map((r) => ({ drm: String(r.drm), count: Number(r.count) })),
      byProtocol: byProtocol.map((r) => ({ protocol: String(r.protocol), count: Number(r.count) })),
    };
  }

  async recordAgentRuns(results: AgentResult[], durationMs: number, triggerSource: string): Promise<void> {
    await this.initialize();
    if (results.length === 0) return;
    const stmt = this.db.prepare(
      `INSERT INTO master_agent_runs (id, agent, discovered, processed, errors_json, duration_ms, trigger_source, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    );
    const createdAt = new Date().toISOString();
    this.db.exec("BEGIN");
    try {
      for (const r of results) {
        stmt.run(
          crypto.randomUUID(),
          r.agent,
          r.discovered,
          r.processed,
          JSON.stringify(r.errors.slice(0, 20)),
          Math.round(durationMs),
          triggerSource,
          createdAt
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

  async getRecentAgentRuns(limit = 20): Promise<MasterAgentRunRecord[]> {
    await this.initialize();
    const safeLimit = Math.max(1, Math.min(100, Number(limit) || 20));
    const rows = this.db
      .prepare("SELECT * FROM master_agent_runs ORDER BY created_at DESC LIMIT ?")
      .all(safeLimit) as Array<Record<string, unknown>>;

    return rows.map((r) => {
      let errors: string[] = [];
      try {
        const parsed = JSON.parse(String(r.errors_json || "[]"));
        if (Array.isArray(parsed)) errors = parsed.map(String);
      } catch {}
      return {
        id: String(r.id),
        agent: String(r.agent),
        discovered: Number(r.discovered || 0),
        processed: Number(r.processed || 0),
        errors,
        durationMs: Number(r.duration_ms || 0),
        triggerSource: String(r.trigger_source || "manual"),
        createdAt: String(r.created_at),
      };
    });
  }

  private mapRow(row: Record<string, unknown>): MasterSourceRecord {
    return {
      id: String(row.id),
      name: String(row.name),
      channelName: row.channel_name ? String(row.channel_name) : undefined,
      category: row.category ? String(row.category) : undefined,
      country: row.country ? String(row.country) : undefined,
      language: row.language ? String(row.language) : undefined,
      accessTier: String(row.access_tier || "UNKNOWN") as AccessTier,
      protocol: String(row.protocol || "UNKNOWN") as StreamProtocol,
      streamUrl: row.stream_url ? String(row.stream_url) : undefined,
      metadataUrl: row.metadata_url ? String(row.metadata_url) : undefined,
      epgId: row.epg_id ? String(row.epg_id) : undefined,
      drm: String(row.drm || "UNKNOWN") as DRMSystem,
      sourceName: row.source_name ? String(row.source_name) : undefined,
      authorized: Number(row.authorized || 0) === 1,
      status: String(row.status || "PENDING") as SourceStatus,
      lastError: row.last_error ? String(row.last_error) : null,
      lastCheckedAt: row.last_checked_at ? Number(row.last_checked_at) : null,
      discoveredAt: Number(row.discovered_at || Date.now()),
      updatedAt: Number(row.updated_at || Date.now()),
    };
  }
}

/** Real deduplication agent operating on stored SQLite records. */
export class DeduplicationAgent implements AgentAdapter {
  name = "DEDUPLICATION_AGENT";

  constructor(private repo: CoreStreamMasterSQLiteRepository) {}

  async execute(context: AgentContext): Promise<AgentResult> {
    const removed = await this.repo.deduplicateStored();
    return {
      agent: this.name,
      discovered: context.candidates.length,
      processed: removed,
      errors: [],
    };
  }
}

/** Real recovery agent that gently re-checks pending/inactive/error sources. */
export class RecoveryAgent implements AgentAdapter {
  name = "RECOVERY_AGENT";

  constructor(private repo: CoreStreamMasterSQLiteRepository, private batchSize = 8) {}

  async execute(context: AgentContext): Promise<AgentResult> {
    const candidates = await this.repo.listRecoverable(this.batchSize);
    let processed = 0;
    const errors: string[] = [];

    for (const c of candidates) {
      if (!c.streamUrl) continue;
      try {
        const res = await context.http.get(c.streamUrl, { timeoutMs: 9_000, maxBytes: 128 * 1024 });
        const status: SourceStatus =
          res.status >= 200 && res.status < 400
            ? "ACTIVE"
            : res.status === 403 || res.status === 429
            ? "RESTRICTED"
            : "INACTIVE";
        await this.repo.updateStatus(c.id, status, status === "ACTIVE" ? null : `HTTP ${res.status}`);
        processed++;
      } catch (err) {
        await this.repo.updateStatus(c.id, "ERROR", err instanceof Error ? err.message : String(err));
        errors.push(`${c.name}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    return {
      agent: this.name,
      discovered: candidates.length,
      processed,
      errors,
    };
  }
}

/** Connects the existing NVIDIA NIM AI agents safely with strict RPM budget capping. */
export class AiEnrichmentAgent implements AgentAdapter {
  name = "AI_ENRICHMENT_AGENT";

  async execute(context: AgentContext): Promise<AgentResult> {
    let processed = 0;
    let llmUsed = 0;
    const maxLlm = 3;
    const errors: string[] = [];

    // 1) Optional NVIDIA NIM grounded discovery when configured
    if (isNvidiaConfigured() && !isNvidiaCoolingDown().cooling && context.query.query) {
      try {
        const found = await discoverTurkishUrlsWithGeminiGrounding(context.query.query, "all");
        for (const item of found.slice(0, 6)) {
          if (!isSafePublicResearchUrl(item.url)) continue;
          await context.repository.upsert({
            name: item.title,
            category: "GENERAL",
            country: "TR",
            language: "tr",
            accessTier: "FREE",
            metadataUrl: item.url,
            sourceName: "nvidia_nim_grounding",
            authorized: false,
          });
          processed++;
        }
      } catch (err) {
        errors.push(`grounding: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    // 2) Enrich missing categories/names via local heuristic + bounded NVIDIA NIM calls
    for (const c of context.candidates.slice(0, 20)) {
      try {
        const heuristic = smartHeuristicResolve({
          title: c.name,
          stream_url: c.streamUrl || c.metadataUrl || "",
          source: c.sourceName,
        });
        let category = c.category || heuristic.category || "GENERAL";
        let country = c.country || heuristic.geo_country || undefined;

        if ((!c.category || c.category === "UNKNOWN") && llmUsed < maxLlm && isNvidiaConfigured() && !isNvidiaCoolingDown().cooling) {
          llmUsed++;
          const ai = await resolveStreamWithGemini({
            id: c.id,
            title: c.name,
            stream_url: c.streamUrl || c.metadataUrl || "https://example.invalid",
            category: c.category,
            source: c.sourceName,
          }).catch(() => heuristic);
          category = ai.category || category;
          country = ai.geo_country || country;
        }

        await context.repository.upsert({
          ...c,
          category,
          country,
        });
        processed++;
      } catch (err) {
        errors.push(`${c.name}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    return {
      agent: this.name,
      discovered: context.candidates.length,
      processed,
      errors,
    };
  }
}

/** Real project DiscoveryProviders while keeping IPTV-org and DuckDuckGo strictly disabled. */
export function createMasterDiscoveryProviders(): DiscoveryProvider[] {
  const activeStreamsCatalog: DiscoveryProvider = {
    name: "active_streams_catalog",
    enabled: true,
    async discover(query: DiscoveryQuery): Promise<DiscoveryCandidate[]> {
      const limit = Math.max(1, Math.min(40, Number(query.limit) || 15));
      const clauses = ["status = 'active'", "(stream_url LIKE '%.m3u8%' OR stream_url LIKE '%.mpd%')"];
      const params: Array<string | number> = [];

      if (query.category?.trim()) {
        clauses.push("LOWER(COALESCE(category, '')) LIKE ?");
        params.push(`%${query.category.trim().toLowerCase()}%`);
      }
      if (query.query?.trim()) {
        clauses.push("LOWER(title) LIKE ?");
        params.push(`%${query.query.trim().toLowerCase()}%`);
      }

      const rows = getRawDb()
        .prepare(
          `SELECT id, title, category, geo_country, stream_url, source
           FROM autonomous_streams
           WHERE ${clauses.join(" AND ")}
           ORDER BY updated_at DESC
           LIMIT ?`
        )
        .all(...params, limit) as unknown as Array<{
        id: string;
        title: string;
        category: string | null;
        geo_country: string | null;
        stream_url: string;
        source: string | null;
      }>;

      return rows
        .filter((r) => isSafePublicResearchUrl(r.stream_url))
        .map((r) => ({
          name: r.title,
          channelName: r.title,
          category: r.category || "GENERAL",
          country: r.geo_country || "TR",
          language: r.geo_country === "TR" ? "tr" : undefined,
          accessTier: "FREE" as AccessTier,
          protocol: r.stream_url.toLowerCase().includes(".mpd") ? "DASH" : "HLS",
          streamUrl: r.stream_url,
          drm: "UNKNOWN",
          sourceName: r.source || "active_streams_catalog",
          authorized: true,
        }));
    },
  };

  const officialTrPortals: DiscoveryProvider = {
    name: "official_tr_portals",
    enabled: true,
    async discover(query: DiscoveryQuery): Promise<DiscoveryCandidate[]> {
      const urls = await discoverFromPortal("official_tr", query.query || "").catch(() => [] as string[]);
      return urls
        .filter((u) => isSafePublicResearchUrl(u))
        .slice(0, Math.min(query.limit ?? 10, 15))
        .map((u) => ({
          name: (() => {
            try {
              return new URL(u).hostname;
            } catch {
              return "Resmî TR Portal";
            }
          })(),
          category: "GENERAL",
          country: "TR",
          language: "tr",
          accessTier: "FREE",
          protocol: inferProtocol(u),
          metadataUrl: u,
          drm: "UNKNOWN",
          sourceName: "official_tr_portals",
          authorized: false,
        }));
    },
  };

  const justWatchCatalog: DiscoveryProvider = {
    name: "justwatch_tr_catalog",
    enabled: true,
    async discover(query: DiscoveryQuery): Promise<DiscoveryCandidate[]> {
      try {
        const rows = listJustWatchCatalog({ search: query.query, limit: Math.min(query.limit ?? 10, 20) });
        return rows
          .filter((r) => Boolean(r.watchUrl && isSafePublicResearchUrl(r.watchUrl)))
          .map((r) => ({
            name: r.title,
            category: r.mediaType === "movie" ? "MOVIES" : "SERIES",
            country: "TR",
            language: "tr",
            accessTier: r.monetizationType === "FREE" || r.monetizationType === "ADS" ? "FREE" : "PREMIUM",
            metadataUrl: r.watchUrl || undefined,
            drm: "UNKNOWN",
            sourceName: r.providerName || "justwatch_tr_catalog",
            authorized: false,
          }));
      } catch {
        return [];
      }
    },
  };

  const cinemetaCatalog: DiscoveryProvider = {
    name: "cinemeta_top_catalog",
    enabled: true,
    async discover(query: DiscoveryQuery): Promise<DiscoveryCandidate[]> {
      try {
        const rows = listCinemetaCatalog({ search: query.query, limit: Math.min(query.limit ?? 10, 20) });
        return rows
          .filter((r) => isSafePublicResearchUrl(r.refUrl))
          .map((r) => ({
            name: r.title,
            category: r.mediaType === "movie" ? "MOVIES" : "SERIES",
            country: r.country || undefined,
            accessTier: "UNKNOWN",
            metadataUrl: r.refUrl,
            drm: "UNKNOWN",
            sourceName: "cinemeta_top_catalog",
            authorized: false,
          }));
      } catch {
        return [];
      }
    },
  };

  const premiumCatalogProvider: DiscoveryProvider = {
    name: "premium_catalog",
    enabled: true,
    async discover(): Promise<DiscoveryCandidate[]> {
      // Metadata-only records for premium channels (NO unauthorized stream URLs)
      return PREMIUM_CATALOG.map((item) => ({ ...item, streamUrl: undefined, authorized: false }));
    },
  };

  const duckDuckGoDisabled: DiscoveryProvider = {
    name: "duckduckgo",
    enabled: false,
    async discover(): Promise<DiscoveryCandidate[]> {
      return [];
    },
  };

  const iptvOrgDisabled: DiscoveryProvider = {
    name: "iptv_org",
    enabled: false,
    async discover(): Promise<DiscoveryCandidate[]> {
      return [];
    },
  };

  return [
    activeStreamsCatalog,
    officialTrPortals,
    justWatchCatalog,
    cinemetaCatalog,
    premiumCatalogProvider,
    duckDuckGoDisabled,
    iptvOrgDisabled,
  ];
}

interface MasterRuntime {
  discovery: UniversalDiscoveryEngine;
  repository: CoreStreamMasterSQLiteRepository;
  http: SafeHttpClient;
  drm: CoreStreamDRMIntelligence;
  drmAdapter: AuthorizedEnvDrmLicenseAdapter;
  orchestrator: CoreStreamOrchestrator;
  agentNames: string[];
  initialized: boolean;
}

let masterRuntime: MasterRuntime | null = null;
let activeMasterCycle: Promise<unknown> | null = null;

function buildSQLiteAdapter(): MasterSQLiteLike {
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

export async function getMasterEngineRuntime(): Promise<MasterRuntime> {
  if (!masterRuntime) {
    const discovery = new UniversalDiscoveryEngine();
    for (const provider of createMasterDiscoveryProviders()) {
      discovery.register(provider);
    }

    const repository = new CoreStreamMasterSQLiteRepository(buildSQLiteAdapter());
    const http = createMasterSafeHttpClient();
    const drm = new CoreStreamDRMIntelligence();
    const drmAdapter = new AuthorizedEnvDrmLicenseAdapter();

    const coordinator = new CoreStreamAgentCoordinator();
    const agents: AgentAdapter[] = [
      new MediaAnalysisAgent(),
      new ChannelClassificationAgent(),
      new StreamValidationAgent(),
      new DeduplicationAgent(repository),
      new RecoveryAgent(repository, 8),
      new AiEnrichmentAgent(),
    ];
    for (const agent of agents) coordinator.register(agent);

    const orchestrator = new CoreStreamOrchestrator(discovery, coordinator, repository, http);
    masterRuntime = {
      discovery,
      repository,
      http,
      drm,
      drmAdapter,
      orchestrator,
      agentNames: agents.map((a) => a.name),
      initialized: false,
    };
  }

  if (!masterRuntime.initialized) {
    await masterRuntime.orchestrator.initialize();
    masterRuntime.initialized = true;
  }

  return masterRuntime;
}

export async function runMasterEngineCycle(
  query: DiscoveryQuery = {},
  triggerSource: "manual" | "scheduler" | "api" = "manual"
) {
  if (activeMasterCycle) return activeMasterCycle;

  activeMasterCycle = (async () => {
    const started = Date.now();
    const rt = await getMasterEngineRuntime();
    const safeQuery: DiscoveryQuery = {
      query: typeof query.query === "string" ? query.query.trim().slice(0, 120) : undefined,
      category: typeof query.category === "string" ? query.category.trim().slice(0, 40) : undefined,
      country: typeof query.country === "string" ? query.country.trim().slice(0, 16) : undefined,
      language: typeof query.language === "string" ? query.language.trim().slice(0, 16) : undefined,
      limit: Math.max(1, Math.min(40, Number(query.limit) || 15)),
    };

    const results = await rt.orchestrator.execute(safeQuery);
    const durationMs = Date.now() - started;
    await rt.repository.recordAgentRuns(results, durationMs, triggerSource);

    const summary = await rt.repository.getSummary();
    try {
      getRawDb()
        .prepare("INSERT INTO scraper_logs (level, phase, message, meta, created_at) VALUES (?, 'master_engine', ?, ?, ?)")
        .run(
          "ok",
          `Master Engine (${triggerSource}): ${results.length} ajan çalıştı, toplam ${summary.total} kaynak (${summary.active} aktif, ${summary.premiumCount} premium katalog).`,
          JSON.stringify({ results, durationMs }),
          new Date().toISOString()
        );
    } catch {}

    return { ok: true, durationMs, agentResults: results, database: summary };
  })();

  try {
    return await activeMasterCycle;
  } finally {
    activeMasterCycle = null;
  }
}

export async function runMasterMonitorCycle(triggerSource: "manual" | "scheduler" | "api" = "manual") {
  if (activeMasterCycle) return activeMasterCycle;

  activeMasterCycle = (async () => {
    const started = Date.now();
    const rt = await getMasterEngineRuntime();
    const results = await rt.orchestrator.monitor();
    const durationMs = Date.now() - started;
    await rt.repository.recordAgentRuns(results, durationMs, `monitor:${triggerSource}`);
    const summary = await rt.repository.getSummary();
    return { ok: true, durationMs, agentResults: results, database: summary };
  })();

  try {
    return await activeMasterCycle;
  } finally {
    activeMasterCycle = null;
  }
}

export async function analyzeManifestDrm(input: { manifest?: string; url?: string }) {
  const rt = await getMasterEngineRuntime();
  let body = "";
  let finalUrl = input.url || "";
  let contentType = "";

  if (typeof input.manifest === "string" && input.manifest.trim()) {
    body = input.manifest.slice(0, 512 * 1024);
  } else if (typeof input.url === "string" && input.url.trim()) {
    const res = await rt.http.get(input.url.trim(), { timeoutMs: 12_000, maxBytes: 512 * 1024 });
    body = res.body;
    finalUrl = res.finalUrl;
    contentType = res.headers["content-type"] || "";
  } else {
    throw new Error("Analiz için manifest metni veya herkese açık HTTP/HTTPS url gereklidir.");
  }

  const protocol = inferProtocol(finalUrl, contentType, body);
  const drmSystem = rt.drm.detect(body);
  const drmStatus = rt.drmAdapter.getStatus();

  return {
    ok: true,
    protocol,
    drm: drmSystem,
    protected: drmSystem !== "NONE" && drmSystem !== "UNKNOWN",
    authorizedLicenseReady: drmStatus.configured,
    licenseMode: drmStatus.mode,
    url: finalUrl || null,
  };
}

export async function getMasterEngineStatus() {
  const rt = await getMasterEngineRuntime();
  const [dbSummary, recentAgentRuns] = await Promise.all([
    rt.repository.getSummary(),
    rt.repository.getRecentAgentRuns(24),
  ]);
  const providers = rt.discovery.getProviders();
  return {
    ok: true,
    running: rt.orchestrator.isRunning() || Boolean(activeMasterCycle),
    agents: rt.agentNames,
    providers,
    drm: rt.drmAdapter.getStatus(),
    ai: {
      provider: "NVIDIA NIM",
      configured: isNvidiaConfigured(),
      coolingDown: isNvidiaCoolingDown().cooling,
    },
    policy: {
      iptvDisabled: providers.filter((p) => p.name.toLowerCase().includes("iptv")).every((p) => !p.enabled),
      duckDuckGoDisabled: providers.filter((p) => p.name.toLowerCase().includes("duckduckgo")).every((p) => !p.enabled),
      drmBypassAllowed: false,
      premiumPlaybackRequiresAuthorizedLicense: true,
    },
    database: dbSummary,
    recentAgentRuns,
  };
}

export async function listMasterEngineSources(opts: {
  status?: SourceStatus;
  accessTier?: AccessTier;
  drm?: DRMSystem;
  protocol?: StreamProtocol;
  category?: string;
  search?: string;
  limit?: number;
  offset?: number;
}) {
  const rt = await getMasterEngineRuntime();
  return rt.repository.findFiltered(opts);
}

export { detectDRM, inferProtocol };
