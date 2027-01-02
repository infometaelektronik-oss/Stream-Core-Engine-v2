import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import zlib from "node:zlib";
import { TURKISH_CHANNELS } from "./turkish-channels";
import { HDFILMCEHENNEMI_MOVIES, HDFILMCEHENNEMI_PORTAL_SEEDS } from "./hdfilmcehennemi-catalog";
import { TURKISH_SERIES_EPISODES } from "./turkish-series-catalog";
import {
  PURE_VOD_SQL_CONDITION,
  PURE_LIVE_TV_SQL_CONDITION,
  PURE_NEWS_SQL_CONDITION,
  PURE_TV_PROGRAMS_SQL_CONDITION,
  COMEDY_TV_PROGRAM_SQL_CONDITION,
  TURKISH_PLATFORM_SQL_CONDITION,
  FOREIGN_PLATFORM_SQL_CONDITION,
  YESILCAM_SQL_CONDITION,
  TURK_SINEMA_SQL_CONDITION,
  FOREIGN_SERIES_SQL_CONDITION,
  detectVodAudioLanguage,
  detectPlatformBrand,
  detectTvProgramCategory,
  isTvOrComedyProgram,
  isNewsStreamOrProgram,
  isTurkishCinemaMovie,
  isYesilcamMovie,
  deriveTitleFromSlugUrl,
  stripBroadcasterAndShowNoise,
  computeIptvTaxonomy,
  type VodAudioLang,
  type MediaKind,
  type OriginScope,
} from "./turkish-cinema-classifier";
import { isBlockedMediaDomainOrUrl, isArchiveOrPlaceholderSource } from "./url-blocklist";
import { isKanalDHomepageOrShortUrl, isVerticalVideoUrl, isShortOrTrailer } from "./scraper/regex.server";

export interface StreamRow {
  id: string;
  title: string;
  normalized_title?: string | null;
  type: string;
  category?: string | null;
  stream_url: string;
  poster_image_url?: string | null;
  resolution?: string | null;
  source?: string | null;
  source_website?: string | null;
  custom_headers?: Record<string, string> | string;
  failover_group?: string | null;
  status: string;
  failure_count: number;
  last_checked_at?: string | null;
  last_pushed_at?: string | null;
  choicely_id?: string | null;
  is_active: number | boolean;
  bitrate_kbps?: number | null;
  quality_tier?: string | null;
  variants?: any[] | string;
  response_ms?: number | null;
  priority: number;
  geo_country?: string | null;
  created_at: string;
  updated_at: string;
}

export interface LogRow {
  id?: number;
  level: string;
  phase: string;
  message: string;
  meta?: any;
  created_at?: string;
}

export interface QueryRow {
  id: string;
  query: string;
  engine: string;
  active: number | boolean;
  hit_count: number;
  last_run_at?: string | null;
  created_at: string;
}

export interface ProxyRow {
  id: string;
  label: string;
  template: string;
  country?: string | null;
  success_count: number;
  fail_count: number;
  ban_count: number;
  active: number | boolean;
  created_at: string;
}

export interface ApiClientRow {
  id: string;
  name: string;
  key_hash: string;
  key_prefix: string;
  ip_whitelist: string[] | string;
  rate_limit_per_min: number;
  active: number | boolean;
  request_count: number;
  last_used_at?: string | null;
  created_at: string;
}

export interface WebhookRow {
  id: string;
  name: string;
  kind: string;
  url: string;
  telegram_chat_id?: string | null;
  events: string[] | string;
  active: number | boolean;
  last_status?: number | null;
  created_at: string;
}

export interface EpgSourceRow {
  id: string;
  url: string;
  active: number | boolean;
  last_synced_at?: string | null;
  program_count: number;
  created_at: string;
}

export interface CrawlJobRow {
  id: string;
  url: string;
  referer?: string | null;
  depth: number;
  status: string;
  attempts: number;
  error?: string | null;
  locked_at?: string | null;
  finished_at?: string | null;
  created_at: string;
}

let sqliteDbInstance: DatabaseSync | null = null;
let transactionCounter = 0;

export function withTransaction<T>(db: DatabaseSync, fn: () => T): T {
  const isNested = Boolean(db.isTransaction);
  if (!isNested) {
    db.exec("BEGIN IMMEDIATE;");
    try {
      const result = fn();
      db.exec("COMMIT;");
      return result;
    } catch (err) {
      try {
        db.exec("ROLLBACK;");
      } catch {}
      throw err;
    }
  }

  const savepoint = `sp_${Date.now()}_${++transactionCounter}`;
  db.exec(`SAVEPOINT ${savepoint};`);
  try {
    const result = fn();
    db.exec(`RELEASE SAVEPOINT ${savepoint};`);
    return result;
  } catch (err) {
    try {
      db.exec(`ROLLBACK TO SAVEPOINT ${savepoint};`);
      db.exec(`RELEASE SAVEPOINT ${savepoint};`);
    } catch {
      try {
        db.exec("ROLLBACK;");
      } catch {}
    }
    throw err;
  }
}

export function isCorruptionError(err: unknown): boolean {
  const msg = String((err as any)?.message || err || "").toLowerCase();
  return (
    msg.includes("malformed") ||
    msg.includes("corrupt") ||
    msg.includes("not a database") ||
    msg.includes("database is not open")
  );
}

function checkIntegrityOk(db: DatabaseSync, full = false): boolean {
  try {
    const rows = db
      .prepare(full ? "PRAGMA integrity_check;" : "PRAGMA quick_check(1);")
      .all() as Array<{ integrity_check?: string; quick_check?: string }>;
    if (!rows || rows.length === 0) return false;
    const val = full ? rows[0]?.integrity_check : rows[0]?.quick_check;
    return rows.length === 1 && val === "ok";
  } catch {
    return false;
  }
}

function tryReindexRepair(db: DatabaseSync): boolean {
  try {
    db.exec("PRAGMA wal_checkpoint(TRUNCATE);");
  } catch {}
  try {
    db.exec("REINDEX;");
  } catch {
    return false;
  }
  return checkIntegrityOk(db, true);
}

function openAndInitDb(dbPath: string): DatabaseSync {
  const pendingRestorePath = `${dbPath}.pending-restore`;
  if (fs.existsSync(pendingRestorePath)) {
    let probe: DatabaseSync | null = null;
    try {
      probe = new DatabaseSync(pendingRestorePath, { readOnly: true });
      const ok = checkIntegrityOk(probe, true);
      probe.close();
      probe = null;
      if (ok) {
        for (const suffix of ["-wal", "-shm", "-journal"]) {
          const sidecar = `${dbPath}${suffix}`;
          if (fs.existsSync(sidecar)) {
            try {
              fs.unlinkSync(sidecar);
            } catch {}
          }
        }
        fs.renameSync(pendingRestorePath, dbPath);
        console.log("[DB] Applied verified pending-restore snapshot atomically on startup.");
      }
    } catch (err: any) {
      try {
        probe?.close();
      } catch {}
      console.warn("[DB] Skipped invalid pending-restore snapshot:", err?.message);
    }
  }

  const db = new DatabaseSync(dbPath);

  // Set busy timeout so concurrent processes wait instead of locking
  try {
    db.exec("PRAGMA busy_timeout = 15000;");
  } catch {}

  // Clean up any stale transaction state if left over from a previous error
  try {
    db.exec("ROLLBACK;");
  } catch {}

  // 4.1: Enable WAL mode for safe concurrent reads/writes; skip re-setting if already WAL
  let activeJournalMode = "delete";
  try {
    const cur = db.prepare("PRAGMA journal_mode;").get() as { journal_mode?: string } | undefined;
    const curMode = String(cur?.journal_mode || "").toLowerCase();
    if (curMode === "wal") {
      activeJournalMode = "wal";
    } else {
      const row = db.prepare("PRAGMA journal_mode = WAL;").get() as { journal_mode?: string } | undefined;
      activeJournalMode = String(row?.journal_mode || "wal").toLowerCase();
    }
  } catch (err: any) {
    console.warn("[DB] WAL mode unsupported, falling back to DELETE:", err?.message);
    try {
      const row = db.prepare("PRAGMA journal_mode = DELETE;").get() as { journal_mode?: string } | undefined;
      activeJournalMode = String(row?.journal_mode || "delete").toLowerCase();
    } catch {}
  }
  try {
    // FULL durability prevents torn WAL frames if the container/process restarts abruptly
    db.exec("PRAGMA synchronous = FULL;");
  } catch {}
  try {
    db.exec("PRAGMA wal_autocheckpoint = 200;");
  } catch {}
  try {
    db.exec("PRAGMA foreign_keys = ON;");
  } catch {}
  try {
    db.exec("PRAGMA temp_store = MEMORY;");
  } catch {}
  try {
    db.exec("PRAGMA cache_size = -64000;"); // 64MB cache
  } catch {}

  // Verify database & B-tree index integrity on open (fast quick_check, full REINDEX only on anomaly)
  try {
    const quickOk = checkIntegrityOk(db, false);
    if (!quickOk) {
      const reindexed = tryReindexRepair(db);
      if (!reindexed) {
        try {
          db.close();
        } catch {}
        throw new Error("database disk image is malformed (integrity_check failed)");
      }
      console.warn("[DB Self-Heal] Repaired secondary index mismatch on startup via REINDEX (zero data loss).");
    }
  } catch (err) {
    if (isCorruptionError(err)) {
      try {
        db.close();
      } catch {}
      throw err;
    }
  }

  initSchema(db);
  seedIfEmpty(db);
  if (activeJournalMode !== "wal") {
    console.warn(`[DB] Running with journal_mode=${activeJournalMode} (WAL requested).`);
  }
  return db;
}

export function getDbPath(): string {
  const custom = process.env.CORE_STREAM_DB_PATH?.trim();
  if (custom) {
    return path.isAbsolute(custom) ? custom : path.resolve(process.cwd(), custom);
  }
  return path.join(path.resolve(process.cwd(), "data"), "streams.db");
}

export function getBackupDir(): string {
  const custom = process.env.CORE_STREAM_BACKUP_DIR?.trim();
  if (custom) {
    return path.isAbsolute(custom) ? custom : path.resolve(process.cwd(), custom);
  }
  return path.join(path.dirname(getDbPath()), "backup");
}

function getBackupStreamCount(dbFilePath: string): number {
  let probe: DatabaseSync | null = null;
  try {
    probe = new DatabaseSync(dbFilePath, { readOnly: true });
    const row = probe.prepare("SELECT count(*) as c FROM autonomous_streams").get() as { c?: number } | undefined;
    probe.close();
    return Number(row?.c || 0);
  } catch {
    try {
      probe?.close();
    } catch {}
    return 0;
  }
}

export function salvageDatabaseFromFile(
  sourceDbPath: string,
  targetDbInstance?: DatabaseSync
): {
  streamsRecovered: number;
  jobsRecovered: number;
  queriesRecovered: number;
  reliabilityRecovered: number;
} {
  const result = { streamsRecovered: 0, jobsRecovered: 0, queriesRecovered: 0, reliabilityRecovered: 0 };
  if (!fs.existsSync(sourceDbPath)) return result;

  const targetDb = targetDbInstance || getRawDb();
  let src: DatabaseSync | null = null;

  try {
    src = new DatabaseSync(sourceDbPath, { readOnly: true });

    // 1. Salvage autonomous_streams row-by-row across B-tree pages (resilient even if max(rowid) throws)
    try {
      let maxId = 0;
      try {
        const maxRow = src.prepare("SELECT max(rowid) as m FROM autonomous_streams NOT INDEXED").get() as { m?: number } | undefined;
        maxId = Number(maxRow?.m || 0);
      } catch {
        maxId = 100000;
      }
      if (maxId > 0) {
        const srcCols = new Set(
          (src.prepare("PRAGMA table_info(autonomous_streams)").all() as Array<{ name: string }>).map((c) => c.name)
        );
        const colOrNull = (name: string) => (srcCols.has(name) ? name : `NULL AS ${name}`);
        const selectRow = src.prepare(
          `SELECT id, title, normalized_title, type, category, stream_url, poster_image_url,
                  resolution, source, source_website, custom_headers, failover_group, status,
                  failure_count, last_checked_at, last_pushed_at, choicely_id, is_active,
                  bitrate_kbps, quality_tier, variants, response_ms, priority, geo_country,
                  created_at, updated_at,
                  ${colOrNull("quarantine_reason")}, ${colOrNull("first_failed_at")},
                  ${colOrNull("quarantined_at")}, ${colOrNull("quality_reason")}
           FROM autonomous_streams NOT INDEXED WHERE rowid = ?`
        );
        const insertStream = targetDb.prepare(
          `INSERT INTO autonomous_streams (
            id, title, normalized_title, type, category, stream_url, poster_image_url,
            resolution, source, source_website, custom_headers, failover_group, status,
            failure_count, last_checked_at, last_pushed_at, choicely_id, is_active,
            bitrate_kbps, quality_tier, variants, response_ms, priority, geo_country,
            created_at, updated_at, quarantine_reason, first_failed_at, quarantined_at, quality_reason
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(stream_url) DO UPDATE SET
            status = excluded.status,
            is_active = excluded.is_active,
            title = excluded.title,
            category = excluded.category,
            type = excluded.type,
            quality_tier = COALESCE(excluded.quality_tier, autonomous_streams.quality_tier),
            resolution = COALESCE(excluded.resolution, autonomous_streams.resolution),
            last_checked_at = COALESCE(excluded.last_checked_at, autonomous_streams.last_checked_at),
            updated_at = excluded.updated_at
          WHERE COALESCE(excluded.updated_at, '') > COALESCE(autonomous_streams.updated_at, '')`
        );

        const nowIso = new Date().toISOString();
        let consecutiveMiss = 0;
        withTransaction(targetDb, () => {
          for (let r = 1; r <= maxId; r++) {
            try {
              const row = selectRow.get(r) as any;
              if (!row || !row.stream_url) {
                consecutiveMiss++;
                if (r > 30000 && consecutiveMiss > 5000) break;
                continue;
              }
              consecutiveMiss = 0;

              if (isBlockedMediaDomainOrUrl(row.stream_url, row.source, row.category, row.id)) {
                continue;
              }
              const urlLower = String(row.stream_url || "").toLowerCase();
              const srcLower = String(row.source || "").toLowerCase();
              const srcWebLower = String(row.source_website || "").toLowerCase();
              const titleLower = String(row.title || "").toLowerCase();

              let resolvedType = row.type || "live_tv";
              let resolvedCategory = row.category || null;
              let resolvedStatus = row.status || "active";
              let resolvedActive = row.is_active ? 1 : 0;
              let resolvedReason = row.quarantine_reason || null;
              let resolvedTier = row.quality_tier || null;

              // Never allow IPTV-org / M3U / Pluto / FilmBox channels into VOD
              const isLinearIptv =
                srcLower.includes("iptv") ||
                srcLower.includes("vavtv") ||
                srcWebLower.includes("iptv-org") ||
                srcWebLower.includes(".m3u") ||
                urlLower.includes("jmp2.uk/plu-") ||
                urlLower.includes("xumo") ||
                urlLower.includes("amagi") ||
                urlLower.includes("live.php") ||
                urlLower.includes("extension=ts") ||
                titleLower.includes("filmbox") ||
                titleLower.includes("pluto tv") ||
                titleLower.includes("bein box office");

              if (isLinearIptv && (resolvedType === "movie" || resolvedType === "series")) {
                resolvedCategory = resolvedType === "movie" ? "Sinema Kanalları" : "Dizi Kanalları";
                resolvedType = "live_tv";
              } else if (
                urlLower.includes("kanaldvod.duhnet.tv") ||
                (urlLower.includes("vmcdn.ciner.com.tr") && !titleLower.includes("canlı") && !titleLower.includes("show tv hd"))
              ) {
                resolvedType = "series";
                if (!resolvedCategory || resolvedCategory === "Diğer" || resolvedCategory === "Ulusal") {
                  resolvedCategory = "Dizi";
                }
              }

              // Keep non-playable traps / audio tracks quarantined
              if (
                urlLower.includes("youtube.com/watch") ||
                urlLower.includes("youtu.be/") ||
                urlLower.includes("setplay.sbs/player")
              ) {
                resolvedStatus = "quarantined";
                resolvedActive = 0;
                resolvedReason = resolvedReason || "Gömülü HTML/YouTube akışı karantinada";
              } else if (urlLower.includes("/aud/") || urlLower.includes("/mp4a/") || urlLower.includes("~audio.txt")) {
                resolvedStatus = "quarantined";
                resolvedActive = 0;
                resolvedTier = "AUDIO";
                resolvedReason = resolvedReason || "Ses parçası (görüntüsüz audio akışı)";
              }

              const info = insertStream.run(
                row.id || crypto.randomUUID(),
                row.title || "Bilinmeyen Yayın",
                row.normalized_title || null,
                resolvedType,
                resolvedCategory,
                row.stream_url,
                row.poster_image_url || null,
                row.resolution || null,
                row.source || null,
                row.source_website || null,
                row.custom_headers || "{}",
                row.failover_group || null,
                resolvedStatus,
                Number(row.failure_count || 0),
                row.last_checked_at || null,
                row.last_pushed_at || null,
                row.choicely_id || null,
                resolvedActive,
                row.bitrate_kbps ?? null,
                resolvedTier,
                row.variants || "[]",
                row.response_ms ?? null,
                Number(row.priority || 0),
                row.geo_country || null,
                row.created_at || nowIso,
                row.updated_at || nowIso,
                resolvedReason,
                row.first_failed_at || null,
                row.quarantined_at || null,
                row.quality_reason || null
              );
              if (Number(info.changes || 0) > 0) result.streamsRecovered++;
            } catch {
              consecutiveMiss = 0;
              // Skip unreadable corrupt page rowid cleanly
            }
          }
        });
      }
    } catch {}

    // 2. Salvage crawl_jobs
    try {
      let maxId = 0;
      try {
        const maxJob = src.prepare("SELECT max(rowid) as m FROM crawl_jobs NOT INDEXED").get() as { m?: number } | undefined;
        maxId = Number(maxJob?.m || 0);
      } catch {
        maxId = 50000;
      }
      if (maxId > 0) {
        const selectJob = src.prepare(
          `SELECT id, url, referer, depth, status, attempts, error, locked_at, finished_at, created_at, next_retry_at, error_kind
           FROM crawl_jobs NOT INDEXED WHERE rowid = ?`
        );
        const insertJob = targetDb.prepare(
          `INSERT OR IGNORE INTO crawl_jobs (id, url, referer, depth, status, attempts, error, locked_at, finished_at, created_at, next_retry_at, error_kind)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        );
        const nowIso = new Date().toISOString();
        let consecutiveMiss = 0;
        withTransaction(targetDb, () => {
          for (let r = 1; r <= maxId; r++) {
            try {
              const row = selectJob.get(r) as any;
              if (!row || !row.url) {
                consecutiveMiss++;
                if (r > 15000 && consecutiveMiss > 4000) break;
                continue;
              }
              consecutiveMiss = 0;
              if (isBlockedMediaDomainOrUrl(row.url)) {
                continue;
              }
              const status = row.status === "running" ? "queued" : (row.status || "queued");
              const info = insertJob.run(
                row.id || crypto.randomUUID(),
                row.url,
                row.referer || null,
                Number(row.depth || 0),
                status,
                Number(row.attempts || 0),
                row.error || null,
                status === "queued" ? null : (row.locked_at || null),
                row.finished_at || null,
                row.created_at || nowIso,
                row.next_retry_at || null,
                row.error_kind || null
              );
              if (Number(info.changes || 0) > 0) result.jobsRecovered++;
            } catch {
              consecutiveMiss = 0;
            }
          }
        });
      }
    } catch {}

    // 3. Salvage discovery_queries
    try {
      const rows = src.prepare("SELECT id, query, engine, active, hit_count, last_run_at, created_at FROM discovery_queries").all() as any[];
      const ins = targetDb.prepare(
        `INSERT OR IGNORE INTO discovery_queries (id, query, engine, active, hit_count, last_run_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      );
      withTransaction(targetDb, () => {
        for (const q of rows) {
          try {
            const info = ins.run(
              q.id || crypto.randomUUID(),
              q.query,
              q.engine || "gemini_ai",
              q.active ? 1 : 0,
              Number(q.hit_count || 0),
              q.last_run_at || null,
              q.created_at || new Date().toISOString()
            );
            if (Number(info.changes || 0) > 0) result.queriesRecovered++;
          } catch {}
        }
      });
    } catch {}

    // 4. Salvage source_reliability
    try {
      const rows = src
        .prepare(
          `SELECT domain, source_name, success_count, ban_count, timeout_count, dead_count, score, cooldown_until, retry_after_until, last_outcome, updated_at
           FROM source_reliability`
        )
        .all() as any[];
      const ins = targetDb.prepare(
        `INSERT OR IGNORE INTO source_reliability (domain, source_name, success_count, ban_count, timeout_count, dead_count, score, cooldown_until, retry_after_until, last_outcome, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      withTransaction(targetDb, () => {
        for (const s of rows) {
          try {
            const info = ins.run(
              s.domain,
              s.source_name || null,
              Number(s.success_count || 0),
              Number(s.ban_count || 0),
              Number(s.timeout_count || 0),
              Number(s.dead_count || 0),
              Number(s.score ?? 75),
              s.cooldown_until || null,
              s.retry_after_until || null,
              s.last_outcome || null,
              s.updated_at || new Date().toISOString()
            );
            if (Number(info.changes || 0) > 0) result.reliabilityRecovered++;
          } catch {}
        }
      });
    } catch {}

    // 5. Salvage engine_settings (preserving cron_token, autonomous_vod_config, autonomous_vod_heartbeat, etc.)
    try {
      const rows = src.prepare("SELECT key, value, updated_at FROM engine_settings").all() as any[];
      const ins = targetDb.prepare(
        `INSERT OR REPLACE INTO engine_settings (key, value, updated_at) VALUES (?, ?, ?)`
      );
      withTransaction(targetDb, () => {
        for (const s of rows) {
          if (!s?.key || s?.value === undefined) continue;
          try {
            ins.run(s.key, String(s.value), s.updated_at || new Date().toISOString());
          } catch {}
        }
      });
    } catch {}

    // 6. Salvage operational config tables (proxies, webhooks, epg_sources, pool_sites, domain_cookies, api_clients)
    try {
      const copySimple = (table: string, cols: string[]) => {
        try {
          const rows = src!.prepare(`SELECT ${cols.join(", ")} FROM ${table}`).all() as any[];
          if (!rows.length) return;
          const ins = targetDb.prepare(
            `INSERT OR IGNORE INTO ${table} (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`
          );
          withTransaction(targetDb, () => {
            for (const r of rows) {
              try {
                ins.run(...cols.map((c) => (r[c] === undefined ? null : r[c])));
              } catch {}
            }
          });
        } catch {}
      };
      copySimple("proxies", ["id", "label", "template", "country", "success_count", "fail_count", "ban_count", "active", "created_at"]);
      copySimple("webhooks", ["id", "name", "kind", "url", "telegram_chat_id", "events", "active", "last_status", "created_at"]);
      copySimple("epg_sources", ["id", "url", "active", "last_synced_at", "program_count", "created_at"]);
      copySimple("pool_sites", ["id", "url", "label", "kind", "active", "last_crawled_at", "created_at"]);
      copySimple("domain_cookies", ["id", "domain", "name", "value", "path", "secure", "http_only", "same_site", "expires_at", "source", "updated_at"]);
      copySimple("api_clients", ["id", "name", "key_hash", "key_prefix", "ip_whitelist", "rate_limit_per_min", "active", "request_count", "last_used_at", "created_at"]);
    } catch {}
  } catch (err: any) {
    console.warn("[DB Salvage] Error reading source file:", err?.message);
  } finally {
    try {
      src?.close();
    } catch {}
  }

  return result;
}

function findLatestValidBackup(backupDir: string): string | null {
  try {
    if (!fs.existsSync(backupDir)) return null;
    const files = fs
      .readdirSync(backupDir)
      .filter((f) => /^streams-\d{8}-\d{6}\.db$/.test(f))
      .sort()
      .reverse();
    const candidates = [...files.map((f) => path.join(backupDir, f)), path.join(backupDir, "clean-backup.db")];
    let bestCandidate: { path: string; count: number } | null = null;
    for (const cand of candidates) {
      if (!fs.existsSync(cand)) continue;
      let probe: DatabaseSync | null = null;
      try {
        probe = new DatabaseSync(cand, { readOnly: true });
        const checkRows = probe.prepare("PRAGMA integrity_check;").all() as Array<{ integrity_check?: string }>;
        const isOk = checkRows.length === 1 && checkRows[0]?.integrity_check === "ok";
        let rowCount = 0;
        if (isOk) {
          const cnt = probe.prepare("SELECT count(*) as c FROM autonomous_streams").get() as { c?: number } | undefined;
          rowCount = Number(cnt?.c || 0);
        }
        probe.close();
        if (isOk) {
          if (!bestCandidate || rowCount > bestCandidate.count) {
            bestCandidate = { path: cand, count: rowCount };
          }
        }
      } catch {
        try {
          probe?.close();
        } catch {}
      }
    }
    return bestCandidate?.path || null;
  } catch {}
  return null;
}

let isRecoveringDb = false;
let lastDbRecoveryAtMs = 0;

export function recoverCorruptedDatabase(): DatabaseSync {
  const dbPath = getDbPath();
  const dataDir = path.dirname(dbPath);
  const backupDir = getBackupDir();

  if (sqliteDbInstance) {
    try {
      sqliteDbInstance.close();
    } catch {}
    sqliteDbInstance = null;
  }

  let corruptBackupPath: string | null = null;

  // Step 1: Try opening WITH WAL intact first so committed WAL frames are checkpointed rather than lost
  if (fs.existsSync(dbPath)) {
    let probe: DatabaseSync | null = null;
    try {
      probe = new DatabaseSync(dbPath);
      try {
        probe.exec("PRAGMA busy_timeout = 15000;");
      } catch {}
      const ok = tryReindexRepair(probe) || checkIntegrityOk(probe, true);
      probe.close();
      probe = null;
      if (ok) {
        console.warn("[DB Self-Heal] Database repaired in-place via WAL checkpoint + REINDEX (zero data loss).");
        sqliteDbInstance = openAndInitDb(dbPath);
        lastDbRecoveryAtMs = Date.now();
        return sqliteDbInstance;
      }
    } catch {
      try {
        probe?.close();
      } catch {}
    }

    // Step 2: Clear only stale lock/journal sidecars (preserve -wal first) and re-check
    for (const suffix of ["-shm", "-journal"]) {
      const sidecar = `${dbPath}${suffix}`;
      if (fs.existsSync(sidecar)) {
        try {
          fs.unlinkSync(sidecar);
        } catch {}
      }
    }
    try {
      probe = new DatabaseSync(dbPath);
      const ok = checkIntegrityOk(probe, true) || tryReindexRepair(probe);
      probe.close();
      probe = null;
      if (ok) {
        console.warn("[DB Self-Heal] Main database file verified healthy after clearing stale SHM/journal sidecars (zero rollback).");
        sqliteDbInstance = openAndInitDb(dbPath);
        lastDbRecoveryAtMs = Date.now();
        return sqliteDbInstance;
      }
    } catch {
      try {
        probe?.close();
      } catch {}
    }

    // Step 3: Preserve corrupt file (and remove orphaned -wal) before backup restore + row-by-row salvage
    for (const suffix of ["-wal", "-shm", "-journal"]) {
      const sidecar = `${dbPath}${suffix}`;
      if (fs.existsSync(sidecar)) {
        try {
          fs.unlinkSync(sidecar);
        } catch {}
      }
    }
    corruptBackupPath = path.join(dataDir, `streams-corrupt-${Date.now()}.db`);
    fs.renameSync(dbPath, corruptBackupPath);
  }

  const validBackup = findLatestValidBackup(backupDir);
  if (validBackup) {
    fs.copyFileSync(validBackup, dbPath);
    console.log(`[DB Self-Heal] Restored from backup: ${path.basename(validBackup)}`);
  } else {
    console.log("[DB Self-Heal] Backed up corrupted database and starting fresh.");
  }

  sqliteDbInstance = openAndInitDb(dbPath);

  if (corruptBackupPath && fs.existsSync(corruptBackupPath)) {
    const salvaged = salvageDatabaseFromFile(corruptBackupPath, sqliteDbInstance);
    if (salvaged.streamsRecovered > 0 || salvaged.jobsRecovered > 0) {
      console.log(
        `[DB Self-Heal] Salvaged ${salvaged.streamsRecovered} streams, ${salvaged.jobsRecovered} jobs from ${path.basename(corruptBackupPath)}.`
      );
    }
  }

  lastDbRecoveryAtMs = Date.now();
  return sqliteDbInstance;
}

/**
 * Runtime self-heal entry point for background workers & API handlers.
 * First attempts non-destructive REINDEX / WAL truncation; falls back to backup+salvage if image is genuinely corrupt.
 * Serialized and cooldown-guarded so concurrent loops never race during recovery.
 */
export function ensureHealthyDbOrRecover(err?: unknown): {
  recovered: boolean;
  method: "none" | "reindex" | "backup_salvage";
  db: DatabaseSync;
} {
  if (err !== undefined && !isCorruptionError(err) && sqliteDbInstance && checkIntegrityOk(sqliteDbInstance, false)) {
    return { recovered: false, method: "none", db: sqliteDbInstance };
  }

  if (isRecoveringDb && sqliteDbInstance) {
    return { recovered: false, method: "none", db: sqliteDbInstance };
  }

  // Avoid thrashing recovery multiple times within 2 seconds if another concurrent callback already healed it
  if (sqliteDbInstance && Date.now() - lastDbRecoveryAtMs < 2000 && checkIntegrityOk(sqliteDbInstance, false)) {
    return { recovered: false, method: "none", db: sqliteDbInstance };
  }

  isRecoveringDb = true;
  try {
    if (sqliteDbInstance) {
      // 1. Try zero-loss WAL checkpoint + REINDEX first if index/WAL desynced
      if (tryReindexRepair(sqliteDbInstance)) {
        lastDbRecoveryAtMs = Date.now();
        console.warn("[DB Self-Heal] Runtime index/WAL repair succeeded via REINDEX (zero data loss).");
        return { recovered: true, method: "reindex", db: sqliteDbInstance };
      }
    }

    // 2. Full backup restore + row-by-row NOT INDEXED salvage
    const healedDb = recoverCorruptedDatabase();
    return { recovered: true, method: "backup_salvage", db: healedDb };
  } finally {
    isRecoveringDb = false;
  }
}

export function closeRawDb(): void {
  if (!sqliteDbInstance) return;
  try {
    sqliteDbInstance.exec("PRAGMA wal_checkpoint(TRUNCATE);");
  } catch {}
  try {
    sqliteDbInstance.close();
  } catch {}
  sqliteDbInstance = null;
}

export function getRawDb(): DatabaseSync {
  if (sqliteDbInstance) return sqliteDbInstance;

  const dbPath = getDbPath();
  const dataDir = path.dirname(dbPath);
  if (!fs.existsSync(dataDir)) {
    fs.mkdirSync(dataDir, { recursive: true });
  }

  try {
    sqliteDbInstance = openAndInitDb(dbPath);
    return sqliteDbInstance;
  } catch (err: any) {
    if (isCorruptionError(err)) {
      console.warn("[DB Self-Heal] Detected corrupted database on startup. Searching for valid backup...");
      try {
        return recoverCorruptedDatabase();
      } catch (recoveryErr: any) {
        console.error("[DB Self-Heal Failed]:", recoveryErr);
        throw recoveryErr;
      }
    }
    throw err;
  }
}

export function getJournalMode(): string {
  try {
    const db = getRawDb();
    const row = db.prepare("PRAGMA journal_mode;").get() as { journal_mode?: string } | undefined;
    return String(row?.journal_mode || "unknown").toLowerCase();
  } catch {
    return "unknown";
  }
}

export function listDatabaseBackups(): Array<{ file: string; sizeBytes: number; createdAt: string }> {
  const backupDir = getBackupDir();
  if (!fs.existsSync(backupDir)) return [];
  return fs
    .readdirSync(backupDir)
    .filter((f) => /^streams-\d{8}-\d{6}\.db$/.test(f))
    .sort()
    .reverse()
    .map((file) => {
      const full = path.join(backupDir, file);
      const st = fs.statSync(full);
      return { file, sizeBytes: st.size, createdAt: st.mtime.toISOString() };
    });
}

function atomicWriteJson(filePath: string, data: unknown): void {
  const tmpPath = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data), "utf-8");
  fs.renameSync(tmpPath, filePath);
}

function atomicWriteGzipJson(filePath: string, data: unknown): void {
  const tmpPath = `${filePath}.${process.pid}.tmp`;
  const gz = zlib.gzipSync(Buffer.from(JSON.stringify(data), "utf-8"), { level: 9 });
  fs.writeFileSync(tmpPath, gz);
  fs.renameSync(tmpPath, filePath);
}

function readBackupJsonArray(filePath: string): any[] {
  try {
    if (!fs.existsSync(filePath)) return [];
    const buf = fs.readFileSync(filePath);
    const raw = filePath.endsWith(".gz") ? zlib.gunzipSync(buf).toString("utf-8") : buf.toString("utf-8");
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function readJsonArrayLength(filePath: string): number {
  return readBackupJsonArray(filePath).length;
}

export function backupDatabase(opts: { keep?: number } = {}): { ok: boolean; file?: string; pruned: number; error?: string } {
  const keep = Math.max(1, opts.keep ?? 5);
  try {
    const db = getRawDb();
    const backupDir = getBackupDir();
    if (!fs.existsSync(backupDir)) {
      fs.mkdirSync(backupDir, { recursive: true });
    }

    try {
      db.exec("PRAGMA wal_checkpoint(PASSIVE);");
    } catch {}

    const currentCountRow = db.prepare("SELECT count(*) as c FROM autonomous_streams").get() as { c?: number } | undefined;
    const currentStreamCount = Number(currentCountRow?.c || 0);
    const cleanPath = path.join(backupDir, "clean-backup.db");

    // Protect full backups from being pruned if the live DB ever experiences a sharp drop
    const existingFiles = fs
      .readdirSync(backupDir)
      .filter((f) => /^streams-\d{8}-\d{6}\.db$/.test(f))
      .sort()
      .reverse();
    let largestExisting: { file: string; count: number } | null = null;
    for (const f of existingFiles) {
      const c = getBackupStreamCount(path.join(backupDir, f));
      if (!largestExisting || c > largestExisting.count) {
        largestExisting = { file: f, count: c };
      }
    }
    if (largestExisting && largestExisting.count >= 500 && currentStreamCount < largestExisting.count * 0.5) {
      const cleanCount = fs.existsSync(cleanPath) ? getBackupStreamCount(cleanPath) : 0;
      if (largestExisting.count > cleanCount) {
        fs.copyFileSync(path.join(backupDir, largestExisting.file), cleanPath);
      }
    }

    const now = new Date();
    const stamp = `${now.getUTCFullYear()}${String(now.getUTCMonth() + 1).padStart(2, "0")}${String(
      now.getUTCDate()
    ).padStart(2, "0")}-${String(now.getUTCHours()).padStart(2, "0")}${String(now.getUTCMinutes()).padStart(
      2,
      "0"
    )}${String(now.getUTCSeconds()).padStart(2, "0")}`;
    const targetName = `streams-${stamp}.db`;
    const targetPath = path.join(backupDir, targetName);

    if (fs.existsSync(targetPath)) {
      fs.unlinkSync(targetPath);
    }

    // Atomic snapshot safe under WAL concurrency
    db.prepare("VACUUM INTO ?").run(targetPath);

    // Maintain a non-empty clean-backup.db whenever live catalog grows cleanly
    if (currentStreamCount >= 100) {
      const existingCleanCount = fs.existsSync(cleanPath) ? getBackupStreamCount(cleanPath) : 0;
      if (currentStreamCount >= existingCleanCount * 0.9) {
        try {
          fs.copyFileSync(targetPath, `${cleanPath}.tmp`);
          fs.renameSync(`${cleanPath}.tmp`, cleanPath);
        } catch {}
      }
    }

    // Shrink-proof compressed JSON mirror export (<2-3MB gzipped; survives container/git snapshot restores)
    try {
      const gzPath = path.join(backupDir, "streams_backup.json.gz");
      const cleanGzPath = path.join(backupDir, "streams_backup.clean.json.gz");
      const legacyJsonPath = path.join(backupDir, "autonomous_streams.json");
      const existingGzLen = readJsonArrayLength(gzPath);
      if (existingGzLen >= 100 && currentStreamCount < existingGzLen * 0.5) {
        const cleanGzLen = readJsonArrayLength(cleanGzPath);
        if (existingGzLen > cleanGzLen) {
          fs.copyFileSync(gzPath, cleanGzPath);
        }
      } else if (currentStreamCount > 0) {
        const allStreams = db
          .prepare(
            `SELECT id, title, normalized_title, type, category, stream_url, poster_image_url,
                    resolution, source, source_website, custom_headers, failover_group, status,
                    failure_count, last_checked_at, last_pushed_at, choicely_id, is_active,
                    bitrate_kbps, quality_tier, variants, response_ms, priority, geo_country,
                    release_year, broadcaster, season_number, episode_number, created_at, updated_at
             FROM autonomous_streams`
          )
          .all();
        atomicWriteGzipJson(gzPath, allStreams);
        if (currentStreamCount >= 100 && currentStreamCount >= readJsonArrayLength(cleanGzPath) * 0.9) {
          try {
            fs.copyFileSync(gzPath, `${cleanGzPath}.tmp`);
            fs.renameSync(`${cleanGzPath}.tmp`, cleanGzPath);
          } catch {}
        }
        if (fs.existsSync(legacyJsonPath)) {
          try {
            fs.unlinkSync(legacyJsonPath);
          } catch {}
        }
      }
      atomicWriteJson(
        path.join(backupDir, "discovery_queries.json"),
        db.prepare("SELECT * FROM discovery_queries").all()
      );
      atomicWriteJson(
        path.join(backupDir, "pool_sites.json"),
        db.prepare("SELECT * FROM pool_sites").all()
      );
      atomicWriteJson(
        path.join(backupDir, "engine_settings.json"),
        db.prepare("SELECT * FROM engine_settings").all()
      );
      const jobsPath = path.join(backupDir, "crawl_jobs.json");
      const cleanJobsPath = path.join(backupDir, "crawl_jobs.clean.json");
      const liveJobs = db.prepare("SELECT * FROM crawl_jobs ORDER BY created_at DESC LIMIT 5000").all() as any[];
      const existingJobsLen = readJsonArrayLength(jobsPath);
      const existingCleanJobsLen = readJsonArrayLength(cleanJobsPath);
      if (existingJobsLen >= 100 && liveJobs.length < existingJobsLen * 0.5) {
        if (existingJobsLen > existingCleanJobsLen) {
          fs.copyFileSync(jobsPath, cleanJobsPath);
        }
      } else if (liveJobs.length > 0) {
        atomicWriteJson(jobsPath, liveJobs);
        if (liveJobs.length >= 100 && liveJobs.length >= existingCleanJobsLen * 0.9) {
          try {
            fs.copyFileSync(jobsPath, `${cleanJobsPath}.tmp`);
            fs.renameSync(`${cleanJobsPath}.tmp`, cleanJobsPath);
          } catch {}
        }
      }
    } catch {}

    let pruned = 0;
    const files = fs
      .readdirSync(backupDir)
      .filter((f) => /^streams-\d{8}-\d{6}\.db$/.test(f))
      .sort()
      .reverse();
    for (const oldFile of files.slice(keep)) {
      const oldFull = path.join(backupDir, oldFile);
      const oldCount = getBackupStreamCount(oldFull);
      if (oldCount >= 500 && currentStreamCount < oldCount * 0.5) {
        const cleanCount = fs.existsSync(cleanPath) ? getBackupStreamCount(cleanPath) : 0;
        if (oldCount > cleanCount) {
          try {
            fs.copyFileSync(oldFull, cleanPath);
          } catch {}
        }
      }
      try {
        fs.unlinkSync(oldFull);
        pruned++;
      } catch {}
    }

    try {
      db.prepare("INSERT INTO scraper_logs (level, phase, message, meta, created_at) VALUES (?, ?, ?, ?, ?)").run(
        "ok",
        "backup",
        `Veritabanı tutarlı yedeği alındı: ${targetName} (${pruned} eski yedek temizlendi)`,
        JSON.stringify({ file: targetName, kept: Math.min(files.length, keep), pruned }),
        now.toISOString()
      );
    } catch {}

    return { ok: true, file: targetName, pruned };
  } catch (err: any) {
    return { ok: false, pruned: 0, error: err?.message || "Backup failed" };
  }
}

function initSchema(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS autonomous_streams (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      normalized_title TEXT,
      type TEXT NOT NULL DEFAULT 'live_tv',
      category TEXT,
      stream_url TEXT UNIQUE NOT NULL,
      poster_image_url TEXT,
      resolution TEXT,
      source TEXT,
      source_website TEXT,
      custom_headers TEXT DEFAULT '{}',
      failover_group TEXT,
      status TEXT NOT NULL DEFAULT 'active',
      failure_count INTEGER NOT NULL DEFAULT 0,
      last_checked_at TEXT,
      last_pushed_at TEXT,
      choicely_id TEXT,
      is_active INTEGER NOT NULL DEFAULT 1,
      bitrate_kbps INTEGER,
      quality_tier TEXT,
      variants TEXT DEFAULT '[]',
      response_ms INTEGER,
      priority INTEGER NOT NULL DEFAULT 0,
      geo_country TEXT,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
      updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    );

    CREATE INDEX IF NOT EXISTS idx_streams_status ON autonomous_streams(status);
    CREATE INDEX IF NOT EXISTS idx_streams_category ON autonomous_streams(category);
    CREATE INDEX IF NOT EXISTS idx_streams_tier ON autonomous_streams(quality_tier);
    CREATE INDEX IF NOT EXISTS idx_streams_priority ON autonomous_streams(priority DESC);
    CREATE INDEX IF NOT EXISTS idx_streams_type ON autonomous_streams(type);
    CREATE INDEX IF NOT EXISTS idx_streams_failover ON autonomous_streams(failover_group);
    CREATE INDEX IF NOT EXISTS idx_streams_source_website_norm ON autonomous_streams(rtrim(lower(coalesce(source_website, '')), '/')) WHERE status = 'active';

    CREATE TABLE IF NOT EXISTS discovery_queries (
      id TEXT PRIMARY KEY,
      query TEXT NOT NULL,
      engine TEXT NOT NULL DEFAULT 'duckduckgo',
      active INTEGER NOT NULL DEFAULT 1,
      hit_count INTEGER NOT NULL DEFAULT 0,
      last_run_at TEXT,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
      UNIQUE(engine, query)
    );

    CREATE TABLE IF NOT EXISTS scraper_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      level TEXT NOT NULL DEFAULT 'info',
      phase TEXT NOT NULL,
      message TEXT NOT NULL,
      meta TEXT DEFAULT '{}',
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    );
    CREATE INDEX IF NOT EXISTS idx_logs_created ON scraper_logs(created_at DESC);

    CREATE TABLE IF NOT EXISTS proxies (
      id TEXT PRIMARY KEY,
      label TEXT NOT NULL,
      template TEXT NOT NULL,
      country TEXT,
      success_count INTEGER NOT NULL DEFAULT 0,
      fail_count INTEGER NOT NULL DEFAULT 0,
      ban_count INTEGER NOT NULL DEFAULT 0,
      active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    );

    CREATE TABLE IF NOT EXISTS api_clients (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      key_hash TEXT NOT NULL UNIQUE,
      key_prefix TEXT NOT NULL,
      ip_whitelist TEXT NOT NULL DEFAULT '[]',
      rate_limit_per_min INTEGER NOT NULL DEFAULT 60,
      active INTEGER NOT NULL DEFAULT 1,
      request_count INTEGER NOT NULL DEFAULT 0,
      last_used_at TEXT,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    );

    CREATE TABLE IF NOT EXISTS api_rate_buckets (
      client_id TEXT NOT NULL,
      window_start TEXT NOT NULL,
      hits INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (client_id, window_start)
    );

    CREATE TABLE IF NOT EXISTS webhooks (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'generic',
      url TEXT NOT NULL,
      telegram_chat_id TEXT,
      events TEXT NOT NULL DEFAULT '["stream_down","new_source","run_failed"]',
      active INTEGER NOT NULL DEFAULT 1,
      last_status INTEGER,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    );

    CREATE TABLE IF NOT EXISTS crawl_jobs (
      id TEXT PRIMARY KEY,
      url TEXT NOT NULL,
      referer TEXT,
      depth INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'queued',
      attempts INTEGER NOT NULL DEFAULT 0,
      error TEXT,
      locked_at TEXT,
      finished_at TEXT,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    );
    CREATE INDEX IF NOT EXISTS idx_jobs_status ON crawl_jobs(status, created_at);

    CREATE TABLE IF NOT EXISTS epg_sources (
      id TEXT PRIMARY KEY,
      url TEXT NOT NULL UNIQUE,
      active INTEGER NOT NULL DEFAULT 1,
      last_synced_at TEXT,
      program_count INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    );

    CREATE TABLE IF NOT EXISTS epg_programs (
      id TEXT PRIMARY KEY,
      channel_key TEXT NOT NULL,
      channel_name TEXT,
      title TEXT NOT NULL,
      description TEXT,
      start_at TEXT NOT NULL,
      stop_at TEXT NOT NULL,
      UNIQUE(channel_key, start_at)
    );
    CREATE INDEX IF NOT EXISTS idx_epg_stop ON epg_programs(stop_at);

    CREATE TABLE IF NOT EXISTS engine_metrics (
      id TEXT PRIMARY KEY,
      ts TEXT NOT NULL,
      kind TEXT NOT NULL,
      requests INTEGER NOT NULL DEFAULT 0,
      success INTEGER NOT NULL DEFAULT 0,
      failed INTEGER NOT NULL DEFAULT 0,
      banned INTEGER NOT NULL DEFAULT 0,
      timeouts INTEGER NOT NULL DEFAULT 0,
      avg_ms INTEGER NOT NULL DEFAULT 0,
      found INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    );
    CREATE INDEX IF NOT EXISTS idx_metrics_ts ON engine_metrics(ts DESC);

    CREATE TABLE IF NOT EXISTS feed_cache (
      key TEXT PRIMARY KEY,
      body TEXT NOT NULL,
      content_type TEXT NOT NULL,
      expires_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS engine_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS user_roles (
      user_id TEXT PRIMARY KEY,
      role TEXT NOT NULL DEFAULT 'admin',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS pool_sites (
      id TEXT PRIMARY KEY,
      url TEXT NOT NULL UNIQUE,
      label TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'auto',
      active INTEGER NOT NULL DEFAULT 1,
      last_crawled_at TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS domain_cookies (
      id TEXT PRIMARY KEY,
      domain TEXT NOT NULL,
      name TEXT NOT NULL,
      value TEXT NOT NULL,
      path TEXT NOT NULL DEFAULT '/',
      secure INTEGER NOT NULL DEFAULT 1,
      http_only INTEGER NOT NULL DEFAULT 0,
      same_site TEXT,
      expires_at INTEGER,
      source TEXT NOT NULL DEFAULT 'netscape',
      updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
      UNIQUE(domain, name, path)
    );
    CREATE INDEX IF NOT EXISTS idx_cookies_domain ON domain_cookies(domain);

    CREATE TABLE IF NOT EXISTS deleted_streams_log (
      id TEXT PRIMARY KEY,
      stream_id TEXT NOT NULL,
      title TEXT NOT NULL,
      type TEXT,
      category TEXT,
      stream_url TEXT NOT NULL,
      reason TEXT NOT NULL,
      classification TEXT NOT NULL DEFAULT 'kesin_olu',
      http_status INTEGER,
      deleted_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    );
    CREATE INDEX IF NOT EXISTS idx_deleted_streams_at ON deleted_streams_log(deleted_at DESC);

    CREATE TABLE IF NOT EXISTS source_reliability (
      domain TEXT PRIMARY KEY,
      source_name TEXT,
      success_count INTEGER NOT NULL DEFAULT 0,
      ban_count INTEGER NOT NULL DEFAULT 0,
      timeout_count INTEGER NOT NULL DEFAULT 0,
      dead_count INTEGER NOT NULL DEFAULT 0,
      score REAL NOT NULL DEFAULT 75.0,
      cooldown_until TEXT,
      retry_after_until TEXT,
      last_outcome TEXT,
      updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    );
    CREATE INDEX IF NOT EXISTS idx_reliability_score ON source_reliability(score DESC);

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

  try {
    db.exec("ALTER TABLE engine_metrics ADD COLUMN created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));");
  } catch {}
  try {
    db.exec("ALTER TABLE engine_metrics ADD COLUMN timeouts INTEGER NOT NULL DEFAULT 0;");
  } catch {}
  try {
    db.exec("ALTER TABLE autonomous_streams ADD COLUMN quarantine_reason TEXT;");
  } catch {}
  try {
    db.exec("ALTER TABLE autonomous_streams ADD COLUMN first_failed_at TEXT;");
  } catch {}
  try {
    db.exec("ALTER TABLE autonomous_streams ADD COLUMN quarantined_at TEXT;");
  } catch {}
  try {
    db.exec("ALTER TABLE autonomous_streams ADD COLUMN quality_reason TEXT;");
  } catch {}
  try {
    db.exec("ALTER TABLE crawl_jobs ADD COLUMN next_retry_at TEXT;");
  } catch {}
  try {
    db.exec("ALTER TABLE crawl_jobs ADD COLUMN error_kind TEXT;");
  } catch {}
  try {
    db.exec("ALTER TABLE proxies ADD COLUMN cooldown_until TEXT;");
  } catch {}
  try {
    db.exec("ALTER TABLE proxies ADD COLUMN last_error TEXT;");
  } catch {}
  try {
    db.exec("ALTER TABLE autonomous_streams ADD COLUMN release_year INTEGER;");
  } catch {}
  try {
    db.exec("ALTER TABLE autonomous_streams ADD COLUMN broadcaster TEXT;");
  } catch {}
  try {
    db.exec("ALTER TABLE autonomous_streams ADD COLUMN season_number INTEGER;");
  } catch {}
  try {
    db.exec("ALTER TABLE autonomous_streams ADD COLUMN episode_number INTEGER;");
  } catch {}
  try {
    db.exec("ALTER TABLE autonomous_streams ADD COLUMN audio_lang TEXT;");
  } catch {}
  try {
    db.exec("ALTER TABLE autonomous_streams ADD COLUMN platform_brand TEXT;");
  } catch {}
  try {
    db.exec("ALTER TABLE autonomous_streams ADD COLUMN origin_scope TEXT;");
  } catch {}
  try {
    db.exec("ALTER TABLE autonomous_streams ADD COLUMN media_kind TEXT;");
  } catch {}
  try {
    db.exec("ALTER TABLE autonomous_streams ADD COLUMN iptv_group TEXT;");
  } catch {}
  try {
    db.exec("ALTER TABLE autonomous_streams ADD COLUMN genres TEXT;");
  } catch {}
  try {
    db.exec("CREATE INDEX IF NOT EXISTS idx_streams_year ON autonomous_streams(release_year DESC);");
    db.exec("CREATE INDEX IF NOT EXISTS idx_streams_broadcaster ON autonomous_streams(broadcaster);");
    db.exec("CREATE INDEX IF NOT EXISTS idx_streams_audio_lang ON autonomous_streams(audio_lang);");
    db.exec("CREATE INDEX IF NOT EXISTS idx_streams_platform_brand ON autonomous_streams(platform_brand);");
    db.exec("CREATE INDEX IF NOT EXISTS idx_streams_origin_scope ON autonomous_streams(origin_scope);");
    db.exec("CREATE INDEX IF NOT EXISTS idx_streams_media_kind ON autonomous_streams(media_kind);");
    db.exec("CREATE INDEX IF NOT EXISTS idx_streams_iptv_group ON autonomous_streams(iptv_group);");
  } catch {}

  // 1.5: Deduplicate active crawl_jobs (queued/running) and enforce partial unique index
  try {
    db.exec(`
      DELETE FROM crawl_jobs
      WHERE id IN (
        SELECT id FROM crawl_jobs c1
        WHERE status IN ('queued', 'running')
          AND EXISTS (
            SELECT 1 FROM crawl_jobs c2
            WHERE c2.url = c1.url
              AND c2.status IN ('queued', 'running')
              AND c2.rowid < c1.rowid
          )
      );
      CREATE UNIQUE INDEX IF NOT EXISTS idx_jobs_active_url
        ON crawl_jobs(url)
        WHERE status IN ('queued', 'running');
      CREATE INDEX IF NOT EXISTS idx_jobs_status_retry
        ON crawl_jobs(status, next_retry_at, created_at);
    `);
  } catch {}
}

export function seedTurkishChannels(dbInstance?: DatabaseSync) {
  const db = dbInstance || getRawDb();
  try {
    const insert = db.prepare(`
      INSERT OR REPLACE INTO autonomous_streams (
        id, title, normalized_title, type, category, stream_url, poster_image_url,
        resolution, source, source_website, custom_headers, failover_group, status,
        quarantine_reason, failure_count, last_checked_at, is_active, quality_tier, priority, geo_country,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    withTransaction(db, () => {
      const now = new Date().toISOString();
      for (const c of TURKISH_CHANNELS) {
        const chStatus = (c as any).status || "active";
        insert.run(
          c.id,
          c.title,
          c.title.toLowerCase().replace(/[^a-z0-9]/g, ""),
          c.type,
          c.category,
          c.stream_url,
          c.poster_image_url || null,
          c.resolution,
          c.source,
          c.source_website,
          c.custom_headers ? JSON.stringify(c.custom_headers) : "{}",
          c.title.toLowerCase().replace(/[^a-z0-9]/g, ""),
          chStatus,
          (c as any).quarantine_reason || null,
          chStatus === "quarantined" ? 1 : 0,
          now,
          chStatus === "active" ? 1 : 0,
          c.quality_tier,
          c.priority,
          "TR",
          now,
          now
        );
      }
    });
    console.log(`[DB] Successfully loaded/updated ${TURKISH_CHANNELS.length} verified Turkish live channels.`);
  } catch (err) {
    console.error("[DB] Error loading Turkish channels:", err);
  }
}

export function seedHdFilmCehennemi(dbInstance?: DatabaseSync) {
  const db = dbInstance || getRawDb();
  const validMovies = HDFILMCEHENNEMI_MOVIES.filter(
    (m) => !isBlockedMediaDomainOrUrl(m.stream_url, m.source, m.category, m.id) && (m.status || "active") === "active"
  );
  if (validMovies.length > 0) {
    try {
      const insert = db.prepare(`
        INSERT OR REPLACE INTO autonomous_streams (
          id, title, normalized_title, type, category, stream_url, poster_image_url,
          resolution, source, source_website, custom_headers, failover_group, status,
          quarantine_reason, failure_count, last_checked_at, is_active, quality_tier, priority, geo_country,
          created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);

      withTransaction(db, () => {
        const now = new Date().toISOString();
        for (const m of validMovies) {
          insert.run(
            m.id,
            m.title,
            m.title.toLowerCase().replace(/[^a-z0-9]/g, ""),
            "movie",
            m.category,
            m.stream_url,
            m.poster_image_url,
            m.resolution,
            m.source,
            m.source_website,
            "{}",
            m.title.toLowerCase().replace(/[^a-z0-9]/g, ""),
            m.status || "active",
            m.quarantine_reason || null,
            0,
            now,
            1,
            m.quality_tier,
            m.priority,
            m.geo_country || "TR",
            now,
            now
          );
        }
      });
      console.log(`[DB] Loaded/updated ${validMovies.length} valid VOD movies.`);
    } catch (err) {
      console.error("[DB] Error loading VOD movies:", err);
    }
  }

  // Ensure HDFilmCehennemi film portal seeds are queued in crawl_jobs if no active HD Film Cehennemi streams exist yet
  try {
    const activeHdf = Number(
      (
        db
          .prepare(
            `SELECT count(*) as c FROM autonomous_streams WHERE status = 'active' AND type = 'movie' AND source = 'HD Film Cehennemi'`
          )
          .get() as { c: number } | undefined
      )?.c || 0
    );
    if (activeHdf === 0 && HDFILMCEHENNEMI_PORTAL_SEEDS.length > 0) {
      const now = new Date().toISOString();
      const seedStmt = db.prepare(`
        INSERT OR IGNORE INTO crawl_jobs (id, url, referer, depth, status, attempts, created_at)
        VALUES (?, ?, 'https://www.hdfilmcehennemi.land/', 0, 'queued', 0, ?)
      `);
      for (const seedUrl of HDFILMCEHENNEMI_PORTAL_SEEDS) {
        const jobId = `hdf_seed_${crypto.createHash("sha256").update(seedUrl).digest("hex").slice(0, 12)}`;
        seedStmt.run(jobId, seedUrl, now);
      }
    }
  } catch {
    // Ignore if crawl_jobs does not exist in isolated test DBs
  }
}

export function seedTurkishSeries(dbInstance?: DatabaseSync) {
  const db = dbInstance || getRawDb();
  try {
    const insert = db.prepare(`
      INSERT OR REPLACE INTO autonomous_streams (
        id, title, normalized_title, type, category, stream_url, poster_image_url,
        resolution, source, source_website, custom_headers, failover_group, status,
        quarantine_reason, failure_count, last_checked_at, is_active, quality_tier, priority, geo_country,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    withTransaction(db, () => {
      const now = new Date().toISOString();
      for (const s of TURKISH_SERIES_EPISODES) {
        insert.run(
          s.id,
          s.title,
          s.title.toLowerCase().replace(/[^a-z0-9]/g, ""),
          "series",
          s.category,
          s.stream_url,
          s.poster_image_url,
          s.resolution,
          s.source,
          s.source_website,
          "{}",
          s.title.toLowerCase().replace(/[^a-z0-9]/g, ""),
          s.status || "active",
          s.quarantine_reason || null,
          0,
          now,
          (s.status || "active") === "active" ? 1 : 0,
          s.quality_tier,
          s.priority,
          "TR",
          now,
          now
        );
      }
    });
    console.log(`[DB] Successfully loaded/updated ${TURKISH_SERIES_EPISODES.length} Turkish series episodes.`);
  } catch (err) {
    console.error("[DB] Error loading Turkish series episodes:", err);
  }
}

function seedIfEmpty(db: DatabaseSync) {
  // 6.1: Generate a cryptographically random cron_token on initial setup (never hardcode default secret)
  const tokenRow = db.prepare("SELECT value FROM engine_settings WHERE key = 'cron_token'").get() as { value?: string } | undefined;
  const currentVal = tokenRow?.value || "";
  const isLegacyDefault = currentVal.startsWith("cron_live_core_stream_engine");
  if (!tokenRow || !currentVal || isLegacyDefault) {
    const generatedToken = `cron_${crypto.randomBytes(32).toString("hex")}`;
    db.prepare("INSERT OR REPLACE INTO engine_settings (key, value, updated_at) VALUES ('cron_token', ?, ?)").run(
      generatedToken,
      new Date().toISOString()
    );
  }

  // Check admin user role
  const adminRow = db.prepare("SELECT user_id FROM user_roles WHERE role = 'admin' LIMIT 1").get();
  if (!adminRow) {
    db.prepare("INSERT OR REPLACE INTO user_roles (user_id, role, created_at) VALUES ('admin_local_user', 'admin', ?)").run(new Date().toISOString());
  }

  // Check streams count — automatically recover from clean-backup.db or JSON mirror if live DB started empty/tiny
  const streamCount = (db.prepare("SELECT count(*) as c FROM autonomous_streams").get() as { c: number }).c;
  const backupDir = getBackupDir();
  if (streamCount < 200) {
    const cleanDbCandidate = findLatestValidBackup(backupDir);
    if (cleanDbCandidate && getBackupStreamCount(cleanDbCandidate) >= 200) {
      try {
        const salvaged = salvageDatabaseFromFile(cleanDbCandidate, db);
        if (salvaged.streamsRecovered > 0) {
          console.log(`[DB Auto-Restore] Restored ${salvaged.streamsRecovered} streams & ${salvaged.jobsRecovered} jobs from ${path.basename(cleanDbCandidate)}.`);
        }
      } catch (err) {
        console.warn("[DB Auto-Restore] Backup DB salvage error:", err);
      }
    }
  }

  const streamCountAfterDb = (db.prepare("SELECT count(*) as c FROM autonomous_streams").get() as { c: number }).c;
  if (streamCountAfterDb === 0 || streamCountAfterDb < 200) {
    const jsonCandidates = [
      path.join(backupDir, "streams_backup.clean.json.gz"),
      path.join(backupDir, "streams_backup.json.gz"),
      path.join(backupDir, "autonomous_streams.clean.json"),
      path.join(backupDir, "autonomous_streams.json"),
    ];
    let bestItems: any[] = [];
    let bestName = "";
    for (const candPath of jsonCandidates) {
      const arr = readBackupJsonArray(candPath);
      if (arr.length > bestItems.length) {
        bestItems = arr;
        bestName = path.basename(candPath);
      }
    }
    if (bestItems.length > streamCountAfterDb) {
      try {
        const items = bestItems;
        if (Array.isArray(items) && items.length > streamCountAfterDb) {
        console.log(`[DB] Seeding autonomous_streams from backup (${bestName}: ${items.length} items)...`);
        const insert = db.prepare(`
          INSERT OR IGNORE INTO autonomous_streams (
            id, title, normalized_title, type, category, stream_url, poster_image_url,
            resolution, source, source_website, custom_headers, failover_group, status,
            failure_count, last_checked_at, last_pushed_at, choicely_id, is_active,
            bitrate_kbps, quality_tier, variants, response_ms, priority, geo_country,
            release_year, broadcaster, season_number, episode_number,
            created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);

        withTransaction(db, () => {
          for (const s of items) {
            if (isBlockedMediaDomainOrUrl(s.stream_url, s.source, s.category, s.id)) {
              continue;
            }
            let title = s.title || "Untitled";
            let category = s.category || null;
            let geo_country = s.geo_country || null;
            let priority = s.priority || 0;
            const urlLower = (s.stream_url || "").toLowerCase();

            // Intelligent pre-resolution for cryptic / unknown Turkish streams
            if (urlLower.includes("trt1") || urlLower.includes("trt_1")) {
              title = "TRT 1 HD"; category = "Ulusal"; geo_country = "TR"; priority = Math.max(priority, 90);
            } else if (urlLower.includes("trthaber")) {
              title = "TRT Haber HD"; category = "Haber"; geo_country = "TR"; priority = Math.max(priority, 90);
            } else if (urlLower.includes("trtspor")) {
              title = "TRT Spor HD"; category = "Spor"; geo_country = "TR"; priority = Math.max(priority, 90);
            } else if (urlLower.includes("trtcocuk")) {
              title = "TRT Çocuk HD"; category = "Çocuk"; geo_country = "TR"; priority = Math.max(priority, 85);
            } else if (urlLower.includes("trtbelgesel")) {
              title = "TRT Belgesel HD"; category = "Belgesel"; geo_country = "TR"; priority = Math.max(priority, 85);
            } else if (urlLower.includes("trtworld")) {
              title = "TRT World FHD"; category = "Haber"; geo_country = "TR"; priority = Math.max(priority, 85);
            } else if (urlLower.includes("kanald") || urlLower.includes("kanal_d")) {
              if (title === "Bilinmeyen" || title.includes("GitHub") || title.includes(".m3u8")) {
                title = "Kanal D HD"; category = "Ulusal"; geo_country = "TR"; priority = Math.max(priority, 90);
              }
            } else if (urlLower.includes("atv") && !urlLower.includes("xatv")) {
              if (title === "Bilinmeyen" || title.includes("GitHub") || title.includes(".m3u8")) {
                title = "ATV HD"; category = "Ulusal"; geo_country = "TR"; priority = Math.max(priority, 90);
              }
            } else if (urlLower.includes("startv")) {
              if (title === "Bilinmeyen" || title.includes("GitHub")) {
                title = "Star TV HD"; category = "Ulusal"; geo_country = "TR"; priority = Math.max(priority, 90);
              }
            } else if (urlLower.includes("showtv")) {
              if (title === "Bilinmeyen" || title.includes("GitHub")) {
                title = "Show TV HD"; category = "Ulusal"; geo_country = "TR"; priority = Math.max(priority, 90);
              }
            } else if (urlLower.includes("tv8")) {
              if (title === "Bilinmeyen" || title.includes("GitHub")) {
                title = "TV8 HD"; category = "Ulusal"; geo_country = "TR"; priority = Math.max(priority, 90);
              }
            }

            insert.run(
              s.id || crypto.randomUUID(),
              title,
              s.normalized_title || null,
              s.type || "live_tv",
              category,
              s.stream_url,
              s.poster_image_url || null,
              s.resolution || null,
              s.source || null,
              s.source_website || null,
              typeof s.custom_headers === "object" ? JSON.stringify(s.custom_headers) : (s.custom_headers || "{}"),
              s.failover_group || null,
              s.status || "active",
              s.failure_count || 0,
              s.last_checked_at || null,
              s.last_pushed_at || null,
              s.choicely_id || null,
              s.is_active ? 1 : 0,
              s.bitrate_kbps || null,
              s.quality_tier || null,
              typeof s.variants === "object" ? JSON.stringify(s.variants) : (s.variants || "[]"),
              s.response_ms || null,
              priority,
              geo_country,
              s.release_year ?? null,
              s.broadcaster || null,
              s.season_number ?? null,
              s.episode_number ?? null,
              s.created_at || new Date().toISOString(),
              s.updated_at || new Date().toISOString()
            );
          }
        });
        console.log(`[DB] Successfully seeded ${items.length} autonomous streams.`);
        }
      } catch (err) {
        console.error("[DB] Error seeding autonomous_streams:", err);
      }
    }
  }

  // Auto-restore missing crawl_jobs from backup JSON if live queue shrank after a container/DB reset
  try {
    const liveJobCount = (db.prepare("SELECT count(*) as c FROM crawl_jobs").get() as { c: number }).c;
    const jobCandidates = [
      path.join(backupDir, "crawl_jobs.clean.json"),
      path.join(backupDir, "crawl_jobs.json"),
    ];
    let bestJobs: any[] = [];
    let bestJobFile = "";
    for (const cand of jobCandidates) {
      const arr = readBackupJsonArray(cand);
      if (arr.length > bestJobs.length) {
        bestJobs = arr;
        bestJobFile = path.basename(cand);
      }
    }
    if (bestJobs.length >= 100 && liveJobCount < bestJobs.length * 0.5) {
      let restoredJobs = 0;
      const insertJob = db.prepare(`
        INSERT OR IGNORE INTO crawl_jobs (
          id, url, referer, depth, status, attempts, error, locked_at, finished_at, created_at, next_retry_at, error_kind
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      withTransaction(db, () => {
        for (const j of bestJobs) {
          if (!j?.url || isBlockedMediaDomainOrUrl(j.url, "crawl_job", undefined, j.id)) continue;
          const rawStatus = String(j.status || "queued");
          const safeStatus = rawStatus === "running" ? "queued" : rawStatus;
          const info = insertJob.run(
            j.id || crypto.randomUUID(),
            String(j.url),
            j.referer || null,
            Number(j.depth || 0),
            safeStatus,
            Number(j.attempts || 0),
            j.error || null,
            safeStatus === "queued" ? null : (j.locked_at || null),
            safeStatus === "queued" ? null : (j.finished_at || null),
            j.created_at || new Date().toISOString(),
            j.next_retry_at || null,
            j.error_kind || null
          );
          if (Number((info as any)?.changes || 0) > 0) restoredJobs++;
        }
      });
      if (restoredJobs > 0) {
        console.log(`[DB Auto-Restore] Merged ${restoredJobs} missing crawl_jobs from ${bestJobFile} (live was ${liveJobCount}, backup had ${bestJobs.length}).`);
      }
    }
  } catch (err) {
    console.warn("[DB Auto-Restore] crawl_jobs merge error:", err);
  }

  // Always ensure official Turkish channels & series are loaded cleanly
  seedTurkishChannels(db);
  seedHdFilmCehennemi(db);
  seedTurkishSeries(db);

  // Permanently purge all Archive.org / Arşiv Sinema / Tears of Steel records and clean blocked crawl_jobs
  try {
    purgeBlockedArchiveAndNoiseEntries(db);
  } catch (err) {
    console.error("[DB] Error purging blocked archive entries:", err);
  }

  // Seed curated IPTV/VOD Forum + Portal Pool if empty
  try {
    seedDefaultPoolSites(db);
  } catch (err) {
    console.error("[DB] Error seeding pool_sites:", err);
  }

  // Quarantine non-playable web watch / HTML-embed trap URLs so active views stay 100% playable
  try {
    withTransaction(db, () => {
      const nowIso = new Date().toISOString();
      db.prepare(`
        UPDATE autonomous_streams
        SET status = 'quarantined',
            quarantine_reason = 'YouTube watch URL dahili oynatıcıda doğrudan akış desteklemiyor',
            is_active = 0,
            updated_at = ?
        WHERE status != 'quarantined'
          AND (lower(stream_url) LIKE '%youtube.com/watch%' OR lower(stream_url) LIKE '%youtu.be/%')
      `).run(nowIso);

      db.prepare(`
        UPDATE autonomous_streams
        SET status = 'quarantined',
            quarantine_reason = 'SetPlay gömülü HTML oynatıcı doğrudan video akışı vermiyor (SPG koruması)',
            is_active = 0,
            updated_at = ?
        WHERE status != 'quarantined'
          AND lower(stream_url) LIKE '%setplay.sbs/player%'
      `).run(nowIso);

      db.prepare(`
        UPDATE autonomous_streams
        SET status = 'quarantined',
            quarantine_reason = 'HTML web sayfası — doğrudan video akışı değil',
            is_active = 0,
            updated_at = ?
        WHERE status != 'quarantined'
          AND (
            lower(stream_url) LIKE '%hdfilmcehennemi.life/film/%'
            OR (type IN ('movie', 'series') AND lower(poster_image_url) LIKE '%images.unsplash.com%')
          )
      `).run(nowIso);

      // Reclassify 24/7 IPTV live broadcast channels mistakenly tagged as VOD movie/series back to live_tv
      db.prepare(`
        UPDATE autonomous_streams
        SET type = 'live_tv',
            category = CASE
              WHEN type = 'movie' AND (category IS NULL OR category IN ('Sinema', 'Movies', 'Diğer', 'Movies;Religious')) THEN 'Sinema Kanalları'
              WHEN type = 'series' AND (category IS NULL OR category IN ('Dizi', 'Series', 'Diğer')) THEN 'Dizi Kanalları'
              ELSE category
            END,
            updated_at = ?
        WHERE type IN ('movie', 'series')
          AND (
            lower(coalesce(source, '')) LIKE '%iptv%'
            OR lower(coalesce(source, '')) LIKE '%vavtv%'
            OR lower(coalesce(source_website, '')) LIKE '%iptv-org%'
            OR lower(coalesce(source_website, '')) LIKE '%.m3u%'
            OR lower(stream_url) LIKE '%jmp2.uk/plu-%'
            OR lower(stream_url) LIKE '%xumo%'
            OR lower(stream_url) LIKE '%amagi%'
            OR lower(stream_url) LIKE '%live.php%'
            OR lower(stream_url) LIKE '%extension=ts%'
            OR lower(title) LIKE '%filmbox%'
            OR lower(title) LIKE '%pluto tv%'
            OR lower(title) LIKE '%bein box office%'
          )
      `).run(nowIso);

      // Keep audio-only DASH/HLS segments out of VOD video listings
      db.prepare(`
        UPDATE autonomous_streams
        SET status = 'quarantined',
            quality_tier = 'AUDIO',
            quarantine_reason = 'Ses parçası (görüntüsüz audio akışı) — VOD video akışı değil',
            is_active = 0,
            updated_at = ?
        WHERE status != 'quarantined'
          AND type IN ('movie', 'series')
          AND (
            lower(stream_url) LIKE '%/aud/%'
            OR lower(stream_url) LIKE '%/mp4a/%'
            OR lower(stream_url) LIKE '%~audio.txt%'
          )
      `).run(nowIso);

      // Reclassify Kanal D / Show TV VOD episodes mistakenly saved as live_tv back to series
      db.prepare(`
        UPDATE autonomous_streams
        SET type = 'series',
            category = CASE
              WHEN category IS NULL OR category IN ('Diğer', 'Ulusal', 'Canlı TV') THEN 'Dizi'
              ELSE category
            END,
            updated_at = ?
        WHERE type = 'live_tv'
          AND (
            lower(stream_url) LIKE '%kanaldvod.duhnet.tv%'
            OR (
              lower(stream_url) LIKE '%vmcdn.ciner.com.tr%'
              AND lower(title) NOT LIKE '%canlı%'
              AND lower(title) NOT LIKE '%canli%'
              AND lower(title) != 'show tv hd'
            )
          )
      `).run(nowIso);
      // Isolate news broadcasts/programs (e.g. ATV Hafta Sonu, Kanal D Ana Haber, Kahvaltı Haberleri) into type='news'
      db.prepare(`
        UPDATE autonomous_streams
        SET type = 'news',
            category = 'Haber Programları',
            updated_at = ?
        WHERE type IN ('movie', 'series')
          AND (
            lower(title) LIKE '%ana haber%'
            OR lower(title) LIKE '%hafta sonu%'
            OR lower(title) LIKE '%kahvaltı haber%'
            OR lower(title) LIKE '%kahvalti haber%'
            OR lower(title) LIKE '%haber bülteni%'
            OR lower(title) LIKE '%gün ortası%'
            OR lower(coalesce(source_website, '')) LIKE '%ana-haber%'
            OR lower(coalesce(source_website, '')) LIKE '%hafta-sonu%'
            OR lower(coalesce(source_website, '')) LIKE '%kahvalti-haber%'
          )
      `).run(nowIso);

      // Normalize all Yeşilçam movies (including yesilcamtv.com.tr captures stored as live_tv/Diğer)
      db.prepare(`
        UPDATE autonomous_streams
        SET type = 'movie',
            category = 'Yeşilçam',
            geo_country = 'TR',
            audio_lang = 'yerli',
            title = trim(replace(replace(title, ' YESILCAM TV', ''), ' YEŞİLÇAM TV', '')),
            updated_at = ?
        WHERE (
            lower(coalesce(source_website, '')) LIKE '%yesilcam%'
            OR lower(coalesce(source, '')) LIKE '%yesilcam%'
            OR lower(coalesce(source, '')) LIKE '%yeşilçam%'
            OR lower(coalesce(category, '')) LIKE '%yeşilçam%'
            OR lower(coalesce(category, '')) LIKE '%yesilcam%'
            OR lower(title) LIKE '%yesilcam tv%'
          )
          AND status != 'quarantined'
      `).run(nowIso);

      // Quarantine genuinely non-media search/sample/clip pages (never blanket-ban gist.github.com HLS or ATV video clips)
      db.prepare(`
        UPDATE autonomous_streams
        SET status = 'quarantined',
            quarantine_reason = 'Eğitim / Arama / Test akışı veya kısa özel klip — medya kataloğundan çıkarıldı',
            is_active = 0,
            updated_at = ?
        WHERE status != 'quarantined'
          AND (
            lower(coalesce(source, '')) IN ('gs.yandex.com.tr', 'electronics.alibaba.com', 'developerinsider.co')
            OR lower(title) LIKE '%how to download%'
            OR lower(title) LIKE '%yandex video%'
            OR lower(stream_url) LIKE '%sample.vodobox.net%'
            OR lower(stream_url) LIKE '%videocdn.alibaba.com%'
            OR lower(stream_url) LIKE '%video-preview.s3.yandex.net%'
            OR lower(stream_url) LIKE '%cloud.video.taobao.com%'
          )
      `).run(nowIso);

      // Reclassify ATV TV program/special-clip rows mistakenly tagged as cinema movies into 'program'
      db.prepare(`
        UPDATE autonomous_streams
        SET type = 'program',
            media_kind = 'program',
            category = CASE WHEN category IS NULL OR category IN ('Diğer', 'Sinema', 'Film') THEN 'TV Programı' ELSE category END,
            updated_at = ?
        WHERE type = 'movie'
          AND lower(coalesce(source, '')) = 'www.atv.com.tr'
          AND (
            lower(title) LIKE '%programı%'
            OR lower(title) LIKE '%müge anlı%'
            OR lower(title) LIKE '%nihat hatipoğlu%'
            OR lower(title) LIKE '%özel videosu%'
            OR lower(title) LIKE '%esra erol%'
          )
      `).run(nowIso);

      // Ensure YouTube watch URLs in quarantine always have an explicit, readable reason
      db.prepare(`
        UPDATE autonomous_streams
        SET quarantine_reason = 'YouTube watch URL dahili oynatıcıda doğrudan HLS/MP4 akışı vermiyor',
            updated_at = ?
        WHERE status = 'quarantined'
          AND (quarantine_reason IS NULL OR trim(quarantine_reason) = '')
          AND (lower(stream_url) LIKE '%youtube.com/watch%' OR lower(stream_url) LIKE '%youtu.be/%')
      `).run(nowIso);

      // Normalize TrDiziIzle & Turkish national series rows so they stay in Yerli Diziler, not Yabancı Diziler
      db.prepare(`
        UPDATE autonomous_streams
        SET audio_lang = 'yerli',
            geo_country = 'TR',
            platform_brand = COALESCE(platform_brand, 'Ulusal TV'),
            updated_at = ?
        WHERE type IN ('series', 'movie')
          AND (
            lower(coalesce(source, '')) LIKE '%trdizi%'
            OR lower(coalesce(source_website, '')) LIKE '%trdizi%'
            OR lower(coalesce(source_website, '')) LIKE '%recep-ivedik%'
            OR lower(title) LIKE '%teşkilat%'
            OR title LIKE '%Teşkilat%'
            OR lower(title) LIKE '%masterchef%'
            OR lower(title) LIKE '%recep ivedik%'
            OR title LIKE '%Recep İvedik%'
            OR lower(title) LIKE '%sevdan bir ateş%'
          )
      `).run(nowIso);

      // Quarantine bare channel homepages or "Home" listing pages mistakenly ingested as VOD items
      db.prepare(`
        UPDATE autonomous_streams
        SET status = 'quarantined',
            quarantine_reason = 'Kanal ana sayfası / liste sayfası — tekil içerik değil',
            is_active = 0,
            updated_at = ?
        WHERE status != 'quarantined'
          AND type IN ('movie', 'series', 'program')
          AND (
            lower(trim(title)) IN ('home', 'ana sayfa', 'anasayfa', 'diziler', 'programlar', 'filmler')
            OR (
              lower(trim(title)) IN ('tv8 hd', 'atv hd', 'kanal d hd', 'show tv hd', 'star tv hd', 'trt 1 hd', 'now tv hd')
              AND (
                coalesce(source_website, '') = ''
                OR lower(rtrim(source_website, '/')) LIKE '%/diziler'
                OR lower(rtrim(source_website, '/')) LIKE '%/programlar'
                OR lower(rtrim(source_website, '/')) LIKE '%/dizi'
              )
            )
          )
      `).run(nowIso);

      // Isolate ALL TV & Comedy programs (Güldür Güldür, Çok Güzel Hareketler, Konuşanlar, Survivor, MasterChef,
      // Var Mısın Yok Musun, Kim Milyoner Olmak İster, Müge Anlı, Esra Erol, Nihat Hatipoğlu, Yemekteyiz, etc.)
      // strictly into type = 'program' and clean boilerplate channel H1 titles from URL slugs.
      const programCandidateRows = db
        .prepare(
          `SELECT id, title, type, category, stream_url, source, source_website, broadcaster, platform_brand, season_number, episode_number, geo_country
           FROM autonomous_streams
           WHERE status != 'quarantined'
             AND type IN ('movie', 'series', 'program')
             AND NOT (${PURE_NEWS_SQL_CONDITION.replace(/status = 'active'\s+AND/i, "")})`
        )
        .all() as Array<{
        id: string;
        title: string;
        type: string;
        category?: string | null;
        stream_url: string;
        source?: string | null;
        source_website?: string | null;
        broadcaster?: string | null;
        platform_brand?: string | null;
        season_number?: number | null;
        episode_number?: number | null;
        geo_country?: string | null;
      }>;

      const upProgramStmt = db.prepare(
        `UPDATE autonomous_streams
         SET type = 'program',
             category = ?,
             title = ?,
             normalized_title = ?,
             audio_lang = 'yerli',
             geo_country = 'TR',
             origin_scope = 'yerli',
             media_kind = 'program',
             iptv_group = ?,
             updated_at = ?
         WHERE id = ?`
      );
      const upCleanTitleStmt = db.prepare(
        `UPDATE autonomous_streams
         SET title = ?,
             normalized_title = ?,
             updated_at = ?
         WHERE id = ?`
      );

      // Reclaim known TV drama series accidentally tagged as 'program' by legacy TV8 rules
      db.prepare(`
        UPDATE autonomous_streams
        SET type = 'series',
            category = 'Yerli Dizi',
            updated_at = ?
        WHERE type = 'program'
          AND (
            lower(title) LIKE '%kirmizi oda%'
            OR lower(title) LIKE '%kırmızı oda%'
            OR lower(title) LIKE '%dogdugun ev%'
            OR lower(title) LIKE '%doğduğun ev%'
          )
      `).run(nowIso);

      for (const row of programCandidateRows) {
        const cleanedTitle = deriveTitleFromSlugUrl(row.source_website, row.title);
        const isProg = isTvOrComedyProgram({
          title: row.title,
          type: row.type,
          category: row.category,
          stream_url: row.stream_url,
          source: row.source,
          source_website: row.source_website,
        });
        if (isProg) {
          const progCat = detectTvProgramCategory({
            title: cleanedTitle,
            category: row.category,
            stream_url: row.stream_url,
            source: row.source,
            source_website: row.source_website,
          });
          upProgramStmt.run(
            progCat,
            cleanedTitle,
            cleanedTitle.toLowerCase().replace(/[^a-z0-9ğüşıöç]/gi, ""),
            progCat,
            nowIso,
            row.id
          );
        } else if (cleanedTitle && cleanedTitle !== row.title && !cleanedTitle.includes("Bilinmeyen")) {
          upCleanTitleStmt.run(
            cleanedTitle,
            cleanedTitle.toLowerCase().replace(/[^a-z0-9ğüşıöç]/gi, ""),
            nowIso,
            row.id
          );
        }
      }

      // Clear broken/dead/placeholder posters on VOD & program rows so poster-resolver can fetch genuine artwork
      db.prepare(`
        UPDATE autonomous_streams
        SET poster_image_url = NULL,
            updated_at = ?
        WHERE type IN ('movie', 'series', 'program')
          AND poster_image_url IS NOT NULL
          AND (
            lower(poster_image_url) LIKE '%upload.wikimedia.org%kanal_d%'
            OR lower(poster_image_url) LIKE '%.svg%'
            OR lower(poster_image_url) LIKE '%image.kanald.com.tr%'
            OR lower(poster_image_url) LIKE '%images.unsplash.com%'
            OR trim(poster_image_url) = ''
          )
      `).run(nowIso);

      // Clean foreign vs Turkish cinema category tags on HD Film Cehennemi / FilmMakinesi / InFilmizle rows
      db.prepare(`
        UPDATE autonomous_streams
        SET category = 'Türk Sineması',
            audio_lang = 'yerli',
            geo_country = 'TR',
            updated_at = ?
        WHERE type = 'movie'
          AND (
            lower(title) LIKE '%atatürk 1881%'
            OR lower(title) LIKE '%müjdemi isterim%'
            OR lower(title) LIKE '%prestij meselesi%'
            OR lower(title) LIKE '%alice müzikali%'
            OR lower(title) LIKE '%cem karaca%'
          )
      `).run(nowIso);

      db.prepare(`
        UPDATE autonomous_streams
        SET category = 'Sinema (Yabancı)',
            geo_country = 'GLOBAL',
            audio_lang = CASE WHEN audio_lang = 'yerli' THEN 'orijinal' ELSE audio_lang END,
            updated_at = ?
        WHERE type = 'movie'
          AND (
            (
              lower(coalesce(category, '')) LIKE '%türk sineması%'
              AND (
                lower(title) LIKE '%simpsons%'
                OR lower(title) LIKE '%star wars%'
                OR lower(title) LIKE '%mandalorian%'
                OR lower(title) LIKE '%backrooms%'
                OR lower(title) LIKE '%28 yıl sonra%'
                OR title LIKE '%28 Yıl Sonra%'
                OR lower(title) LIKE '%kemik tapınağı%'
                OR lower(title) LIKE '%harry potter%'
                OR lower(title) LIKE '%spider-man%'
                OR lower(title) LIKE '%john wick%'
                OR lower(coalesce(audio_lang, '')) IN ('dublaj', 'altyazili')
              )
            )
            OR (
              lower(coalesce(source, '')) LIKE '%film cehennemi%'
              AND lower(coalesce(category, '')) NOT LIKE '%türk sineması%'
              AND lower(coalesce(category, '')) NOT LIKE '%yeşilçam%'
              AND lower(title) NOT LIKE '%atatürk%'
              AND lower(title) NOT LIKE '%müjdemi isterim%'
              AND lower(title) NOT LIKE '%prestij meselesi%'
              AND lower(title) NOT LIKE '%alice müzikali%'
              AND lower(title) NOT LIKE '%cem karaca%'
              AND lower(coalesce(category, '')) = 'sinema'
            )
          )
      `).run(nowIso);

      // Backfill release_year, broadcaster, season_number, episode_number, audio_lang, platform_brand,
      // origin_scope, media_kind, and iptv_group across all catalog entries
      const missingMetaRows = db.prepare(
        `SELECT id, title, type, stream_url, category, source, source_website, variants, geo_country, audio_lang, platform_brand
         FROM autonomous_streams
         WHERE release_year IS NULL
            OR broadcaster IS NULL
            OR audio_lang IS NULL
            OR origin_scope IS NULL
            OR media_kind IS NULL
            OR iptv_group IS NULL
            OR (type IN ('series', 'program') AND (episode_number IS NULL OR platform_brand IS NULL))
         ORDER BY
           CASE WHEN type IN ('movie', 'series', 'program', 'news') THEN 0 ELSE 1 END,
           CASE WHEN status = 'active' THEN 0 ELSE 1 END,
           updated_at DESC
         LIMIT 6000`
      ).all() as Array<{
        id: string;
        title: string;
        type: string;
        stream_url: string;
        category?: string;
        source?: string;
        source_website?: string;
        variants?: string;
        geo_country?: string;
        audio_lang?: string;
        platform_brand?: string;
      }>;
      if (missingMetaRows.length > 0) {
        const upMeta = db.prepare(
          `UPDATE autonomous_streams
           SET release_year = COALESCE(release_year, ?),
               broadcaster = COALESCE(broadcaster, ?),
               season_number = COALESCE(season_number, ?),
               episode_number = COALESCE(episode_number, ?),
               audio_lang = COALESCE(audio_lang, ?),
               platform_brand = COALESCE(platform_brand, ?),
               origin_scope = COALESCE(origin_scope, ?),
               media_kind = COALESCE(media_kind, ?),
               iptv_group = COALESCE(iptv_group, ?)
           WHERE id = ?`
        );
        for (const r of missingMetaRows) {
          const meta = extractVodMetadata(r.title, r.stream_url, r.category, r.source, r.source_website, r.variants, r.type, r.geo_country);
          upMeta.run(
            meta.releaseYear,
            meta.broadcaster,
            meta.seasonNumber,
            meta.episodeNumber,
            meta.audioLang,
            meta.platformBrand,
            meta.originScope,
            meta.mediaKind,
            meta.iptvGroup,
            r.id
          );
        }
      }
    });
  } catch (err) {
    console.error("[DB] Error sanitizing incompatible embed streams:", err);
  }

  // Check discovery queries
  const queryCount = (db.prepare("SELECT count(*) as c FROM discovery_queries").get() as { c: number }).c;
  if (queryCount === 0) {
    const backupPath = path.resolve(process.cwd(), "data/backup/discovery_queries.json");
    if (fs.existsSync(backupPath)) {
      try {
        const raw = fs.readFileSync(backupPath, "utf-8");
        const items = JSON.parse(raw);
        const insert = db.prepare("INSERT OR IGNORE INTO discovery_queries (id, query, engine, active, hit_count, last_run_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)");
        withTransaction(db, () => {
          for (const q of items) {
            const qText = String(q.query || "");
            const isDorkOrLegacy = /inurl:|"index of"|filetype:|github\.com|iptv-org|archive\.org/i.test(qText) || q.engine === "github";
            const mappedEngine =
              q.engine === "duckduckgo"
                ? "gemini_ai"
                : q.engine === "github"
                ? "official_tr"
                : (q.engine || "gemini_ai");
            insert.run(
              q.id || crypto.randomUUID(),
              qText,
              mappedEngine,
              isDorkOrLegacy ? 0 : (q.active ? 1 : 0),
              isDorkOrLegacy ? 0 : (q.hit_count || 0),
              q.last_run_at || null,
              q.created_at || new Date().toISOString()
            );
          }
        });
        console.log(`[DB] Successfully seeded ${items.length} discovery queries.`);
      } catch (err) {
        console.error("[DB] Error seeding discovery_queries:", err);
      }
    }
  }

  // Clean legacy duckduckgo/github/dork/iptv_org queries and ensure clean Turkish autonomous seeds exist
  try {
    cleanLegacyDiscoveryQueries(db);
  } catch (err) {
    console.error("[DB] Error migrating discovery_queries:", err);
  }

  // Check scraper logs
  const logCount = (db.prepare("SELECT count(*) as c FROM scraper_logs").get() as { c: number }).c;
  if (logCount === 0) {
    const backupPath = path.resolve(process.cwd(), "data/backup/scraper_logs.json");
    if (fs.existsSync(backupPath)) {
      try {
        const raw = fs.readFileSync(backupPath, "utf-8");
        const items = JSON.parse(raw);
        const insert = db.prepare("INSERT INTO scraper_logs (level, phase, message, meta, created_at) VALUES (?, ?, ?, ?, ?)");
        withTransaction(db, () => {
          for (const l of items.slice(0, 500)) {
            insert.run(l.level || "info", l.phase || "general", l.message || "", typeof l.meta === "object" ? JSON.stringify(l.meta) : (l.meta || "{}"), l.created_at || new Date().toISOString());
          }
        });
        console.log(`[DB] Successfully seeded ${items.length} logs.`);
      } catch (err) {
        console.error("[DB] Error seeding scraper_logs:", err);
      }
    }
  }

  // Seed default Turkish XMLTV EPG source once if none exist yet
  try {
    const epgSeeded = db.prepare("SELECT value FROM engine_settings WHERE key = 'default_epg_seeded_v1'").get();
    if (!epgSeeded) {
      const epgCount = (db.prepare("SELECT count(*) as c FROM epg_sources").get() as { c: number }).c;
      if (epgCount === 0) {
        db.prepare(
          `INSERT OR IGNORE INTO epg_sources (id, url, active, program_count, created_at)
           VALUES (?, ?, 1, 0, ?)`
        ).run("epg_tr_default_1", "https://epgshare01.online/epgshare01/epg_ripper_TR1.xml.gz", new Date().toISOString());
      }
      db.prepare("INSERT OR REPLACE INTO engine_settings (key, value, updated_at) VALUES ('default_epg_seeded_v1', '1', ?)").run(
        new Date().toISOString()
      );
    }
  } catch (err) {
    console.error("[DB] Error seeding default EPG source:", err);
  }
  // One-time requeue for FilmMakinesi (pilavyerplay.top) + Turkcell TV+ + D-Smart Go after player extractor fixes
  try {
    const rqDone = db.prepare("SELECT value FROM engine_settings WHERE key = 'pilavyerplay_requeue_v2'").get();
    if (!rqDone) {
      db.prepare(`
        UPDATE OR IGNORE crawl_jobs
        SET status = 'queued', attempts = 0, error = NULL, error_kind = NULL, next_retry_at = NULL
        WHERE status IN ('failed', 'skipped', 'dead', 'done')
          AND (
            lower(url) LIKE '%filmakinesi.%'
            OR lower(url) LIKE '%filmmakinesi.%'
            OR lower(url) LIKE '%tvplus.com.tr%'
            OR lower(url) LIKE '%dsmartgo.com%'
            OR lower(url) LIKE '%infilmizle.%'
          )
      `).run();
      db.prepare("INSERT OR REPLACE INTO engine_settings (key, value, updated_at) VALUES ('pilavyerplay_requeue_v2', '1', ?)").run(
        new Date().toISOString()
      );
    }
  } catch (err) {
    console.error("[DB] Error running pilavyerplay_requeue_v2:", err);
  }

  // One-time cleanup for legacy generic titles ('Program İzle – ...', non-live 'Home' / 'TV8 HD', trailing ' Son', or HTTP URL titles)
  try {
    const titleDone = db.prepare("SELECT value FROM engine_settings WHERE key = 'title_cleanup_v2'").get();
    if (!titleDone) {
      const candidates = db.prepare(`
        SELECT id, title, type, source_website, stream_url
        FROM autonomous_streams
        WHERE title LIKE 'Program İzle%'
           OR title LIKE 'http%'
           OR title LIKE '% Son'
           OR (type != 'live_tv' AND (lower(trim(title)) IN ('home', 'ana sayfa', 'tv8 hd', 'tv8')))
      `).all() as Array<{ id: string; title: string; type: string; source_website?: string | null; stream_url: string }>;

      const updateTitleStmt = db.prepare(`
        UPDATE autonomous_streams
        SET title = ?, normalized_title = ?
        WHERE id = ?
      `);
      withTransaction(db, () => {
        for (const r of candidates) {
          const isHttpTitle = /^https?:\/\//i.test(r.title.trim());
          const urlHint = r.source_website || (isHttpTitle ? r.title : r.stream_url);
          const cleaned = deriveTitleFromSlugUrl(urlHint, isHttpTitle ? null : r.title);
          if (cleaned && cleaned !== r.title && !/^https?:\/\//i.test(cleaned) && !/^(home|ana sayfa)$/i.test(cleaned)) {
            updateTitleStmt.run(
              cleaned,
              cleaned.toLowerCase().replace(/[^a-z0-9çğıöşü]+/g, " ").trim(),
              r.id
            );
          }
        }
      });
      db.prepare("INSERT OR REPLACE INTO engine_settings (key, value, updated_at) VALUES ('title_cleanup_v2', '1', ?)").run(
        new Date().toISOString()
      );
    }
  } catch (err) {
    console.error("[DB] Error running title_cleanup_v2:", err);
  }

  // One-time catalog integrity hardening v3:
  // 1) Quarantine all vertical/portrait videos, Kanal D homepage scrapes, promo shorts (tntkisa/manset)
  // 2) Clean Show TV clickbait question titles + InFilmizle multi-episode paths + false-positive platform brands + audio_lang
  // 3) Clean junk queued crawl_jobs (oyuncular/galeri/kanald root/shorts)
  try {
    const v3Done = db.prepare("SELECT value FROM engine_settings WHERE key = 'catalog_integrity_cleanup_v3'").get();
    if (!v3Done) {
      const nowV3 = new Date().toISOString();
      withTransaction(db, () => {
        const qCandidates = db.prepare(`
          SELECT id, title, type, stream_url, source_website, resolution
          FROM autonomous_streams
          WHERE status != 'quarantined'
            AND type IN ('movie', 'series', 'program', 'news')
        `).all() as Array<{
          id: string;
          title: string;
          type: string;
          stream_url: string;
          source_website?: string | null;
          resolution?: string | null;
        }>;

        const quarantineStmt = db.prepare(`
          UPDATE autonomous_streams
          SET status = 'quarantined',
              quarantine_reason = ?,
              is_active = 0,
              updated_at = ?
          WHERE id = ?
        `);

        for (const r of qCandidates) {
          const isVerticalRes = Boolean(
            r.resolution &&
              /^(608x1080|720x1280|406x720|576x1024|480x854|360x640|540x960|1080x1920)$/i.test(r.resolution.trim())
          );
          const isVerticalOrKd =
            isVerticalRes ||
            isVerticalVideoUrl(r.stream_url) ||
            isKanalDHomepageOrShortUrl(r.source_website || r.stream_url, r.title) ||
            isKanalDHomepageOrShortUrl(r.stream_url, r.title) ||
            (r.type !== "news" && isShortOrTrailer(r.title, r.stream_url));

          if (isVerticalOrKd) {
            quarantineStmt.run(
              isVerticalRes || isVerticalVideoUrl(r.stream_url)
                ? "Dikey video / Shorts kesiti yasak kuralı gereği karantinaya alındı"
                : "Kanal D anasayfa / kısa tanıtım kesiti yasaklandı",
              nowV3,
              r.id
            );
          }
        }

        const activeRows = db.prepare(`
          SELECT id, title, type, category, stream_url, source, source_website, variants, geo_country, audio_lang, platform_brand, season_number, episode_number
          FROM autonomous_streams
          WHERE status != 'quarantined'
        `).all() as Array<{
          id: string;
          title: string;
          type: string;
          category?: string | null;
          stream_url: string;
          source?: string | null;
          source_website?: string | null;
          variants?: string | null;
          geo_country?: string | null;
          audio_lang?: string | null;
          platform_brand?: string | null;
          season_number?: number | null;
          episode_number?: number | null;
        }>;

        const upCleanVod = db.prepare(`
          UPDATE autonomous_streams
          SET title = ?,
              normalized_title = ?,
              failover_group = ?,
              season_number = ?,
              episode_number = ?,
              audio_lang = ?,
              platform_brand = ?,
              origin_scope = ?,
              media_kind = ?,
              iptv_group = ?,
              updated_at = ?
          WHERE id = ?
        `);

        const upNonVodBrand = db.prepare(`
          UPDATE autonomous_streams
          SET platform_brand = ?,
              updated_at = ?
          WHERE id = ?
        `);

        for (const r of activeRows) {
          if (r.type === "movie" || r.type === "series" || r.type === "program") {
            const cleanedTitle = deriveTitleFromSlugUrl(r.source_website || r.stream_url, r.title);
            const finalTitle =
              cleanedTitle && cleanedTitle !== "Bilinmeyen" && !/^https?:\/\//i.test(cleanedTitle)
                ? cleanedTitle
                : r.title;
            const meta = extractVodMetadata(
              finalTitle,
              r.stream_url,
              r.category,
              r.source,
              r.source_website,
              r.variants,
              r.type,
              r.geo_country
            );
            const finalAudio =
              r.audio_lang === "dublaj" || r.audio_lang === "altyazili"
                ? r.audio_lang
                : meta.audioLang;
            const finalSeason = meta.seasonNumber ?? r.season_number ?? null;
            const finalEp = meta.episodeNumber ?? r.episode_number ?? null;
            const normTitle = finalTitle.toLowerCase().replace(/[^a-z0-9çğıöşü]+/g, " ").trim();
            const fGroup = normalizeFailoverGroup(finalTitle, r.type);

            upCleanVod.run(
              finalTitle,
              normTitle,
              fGroup,
              finalSeason,
              finalEp,
              finalAudio,
              meta.platformBrand,
              meta.originScope,
              meta.mediaKind,
              meta.iptvGroup,
              nowV3,
              r.id
            );
          } else {
            const fixedBrand = detectPlatformBrand(r.title, r.stream_url, r.source, r.source_website, r.category);
            if (fixedBrand !== (r.platform_brand || null)) {
              upNonVodBrand.run(fixedBrand, nowV3, r.id);
            }
          }
        }

        db.prepare(`
          UPDATE crawl_jobs
          SET status = 'skipped',
              error = 'Gereksiz oyuncu/galeri/anasayfa/shorts işi temizlendi',
              locked_at = NULL,
              finished_at = ?
          WHERE status IN ('queued', 'running')
            AND (
              lower(url) LIKE '%/oyuncular%'
              OR lower(url) LIKE '%/galeri%'
              OR lower(url) LIKE '%/foto-galeri%'
              OR lower(url) LIKE '%/biyografi%'
              OR lower(url) LIKE '%/shorts%'
              OR lower(url) LIKE '%tntkisa%'
              OR lower(url) LIKE '%manset%'
              OR lower(rtrim(url, '/')) IN ('https://www.kanald.com.tr', 'http://www.kanald.com.tr', 'https://kanald.com.tr', 'https://www.kanald.com.tr/anasayfa')
            )
        `).run(nowV3);
      });

      db.prepare("INSERT OR REPLACE INTO engine_settings (key, value, updated_at) VALUES ('catalog_integrity_cleanup_v3', '1', ?)").run(
        nowV3
      );
      console.log("[DB] Completed catalog_integrity_cleanup_v3 (vertical/KanalD ban, title/episode normalization, queue cleanup).");
    }
  } catch (err) {
    console.error("[DB] Error running catalog_integrity_cleanup_v3:", err);
  }

  // Incremental catalog metadata polish v7: clean ?yorum= duplicates, live_tv/news/radio platform_brand false positives & Netflix/Disney+ originals
  try {
    const v4Done = db.prepare("SELECT value FROM engine_settings WHERE key = 'catalog_integrity_cleanup_v7'").get();
    if (!v4Done) {
      const nowV4 = new Date().toISOString();
      withTransaction(db, () => {
        const kdEmbedJunk = db.prepare(`
          SELECT id, title, stream_url, source_website
          FROM autonomous_streams
          WHERE status != 'quarantined'
            AND type IN ('movie', 'series', 'program')
            AND (
              lower(coalesce(source_website, '')) LIKE '%kanald.com.tr/embed/%'
              OR title GLOB '[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]*'
            )
        `).all() as Array<{ id: string; title: string; stream_url: string; source_website?: string | null }>;
        const qJunkStmt = db.prepare(`
          UPDATE autonomous_streams
          SET status = 'quarantined',
              quarantine_reason = 'Kanal D embed / tanımsız hex ID kaydı yasaklandı',
              is_active = 0,
              updated_at = ?
          WHERE id = ?
        `);
        for (const j of kdEmbedJunk) {
          if (/^[a-f0-9]{12,}$/i.test(j.title.trim()) || isKanalDHomepageOrShortUrl(j.source_website || j.stream_url, j.title)) {
            qJunkStmt.run(nowV4, j.id);
          }
        }
        // Ban fake aggregator listings mistakenly tagged as movie (e.g. freetv.fun/latest-streams)
        db.prepare(`
          UPDATE autonomous_streams
          SET status = 'quarantined',
              quarantine_reason = 'Sahte/toplayıcı liste başlığı yasaklandı',
              is_active = 0,
              updated_at = ?
          WHERE status != 'quarantined'
            AND type IN ('movie', 'series', 'program')
            AND (
              lower(title) LIKE '%just added tv%'
              OR lower(title) LIKE '%new tv channels%'
              OR lower(coalesce(source_website, '')) LIKE '%freetv.fun/latest-streams%'
              OR lower(coalesce(source_website, '')) LIKE '%?yorum=%'
            )
        `).run(nowV4);
        // Restore /film/ items whose movie title happened to include '-bolum' (e.g. Bir Mil: İkinci Bölüm)
        db.prepare(`
          UPDATE autonomous_streams
          SET type = 'movie',
              updated_at = ?
          WHERE status != 'quarantined'
            AND type = 'series'
            AND lower(coalesce(source_website, '')) LIKE '%/film/%'
            AND lower(coalesce(source_website, '')) NOT LIKE '%/dizi/%'
        `).run(nowV4);
        // Requeue platform / altyazili / filmakinesi VOD crawl_jobs prematurely marked 'done' by Live TV worker
        db.prepare(`
          UPDATE crawl_jobs
          SET status = 'queued',
              attempts = 0,
              locked_at = NULL,
              finished_at = NULL,
              error = NULL
          WHERE status = 'done'
            AND (
              coalesce(referer, '') LIKE '%/platform/%'
              OR lower(url) LIKE '%filmakinesi.biz/film/%'
              OR lower(url) LIKE '%filmakinesi.biz/dizi/%'
              OR lower(url) LIKE '%turkce-altyazili%'
            )
            AND NOT EXISTS (
              SELECT 1 FROM autonomous_streams s
              WHERE s.source_website = crawl_jobs.url
                AND s.status != 'quarantined'
            )
        `).run();

        const rows = db.prepare(`
          SELECT id, title, type, category, stream_url, source, source_website, variants, geo_country, audio_lang, platform_brand, season_number, episode_number
          FROM autonomous_streams
          WHERE status != 'quarantined'
        `).all() as Array<{
          id: string;
          title: string;
          type: string;
          category?: string | null;
          stream_url: string;
          source?: string | null;
          source_website?: string | null;
          variants?: string | null;
          geo_country?: string | null;
          audio_lang?: string | null;
          platform_brand?: string | null;
          season_number?: number | null;
          episode_number?: number | null;
        }>;

        const upVod = db.prepare(`
          UPDATE autonomous_streams
          SET title = ?,
              normalized_title = ?,
              failover_group = ?,
              season_number = ?,
              episode_number = ?,
              platform_brand = ?,
              origin_scope = ?,
              media_kind = ?,
              iptv_group = ?,
              updated_at = ?
          WHERE id = ?
        `);
        const upBrand = db.prepare(`UPDATE autonomous_streams SET platform_brand = ?, updated_at = ? WHERE id = ?`);

        for (const r of rows) {
          if (r.type === "movie" || r.type === "series" || r.type === "program") {
            const cleanedTitle = deriveTitleFromSlugUrl(r.source_website || r.stream_url, r.title);
            const finalTitle =
              cleanedTitle && cleanedTitle !== "Bilinmeyen" && !/^https?:\/\//i.test(cleanedTitle)
                ? cleanedTitle
                : r.title;
            const meta = extractVodMetadata(
              finalTitle,
              r.stream_url,
              r.category,
              r.source,
              r.source_website,
              r.variants,
              r.type,
              r.geo_country
            );
            const finalSeason = meta.seasonNumber ?? r.season_number ?? null;
            const finalEp = meta.episodeNumber ?? r.episode_number ?? null;
            const normTitle = finalTitle.toLowerCase().replace(/[^a-z0-9çğıöşü]+/g, " ").trim();
            const fGroup = normalizeFailoverGroup(finalTitle, r.type);
            upVod.run(
              finalTitle,
              normTitle,
              fGroup,
              finalSeason,
              finalEp,
              meta.platformBrand,
              meta.originScope,
              meta.mediaKind,
              meta.iptvGroup,
              nowV4,
              r.id
            );
          } else {
            const fixedBrand = detectPlatformBrand(r.title, r.stream_url, r.source, r.source_website, r.category, r.type);
            if (fixedBrand !== (r.platform_brand || null)) {
              upBrand.run(fixedBrand, nowV4, r.id);
            }
          }
        }
      });
      db.prepare("INSERT OR REPLACE INTO engine_settings (key, value, updated_at) VALUES ('catalog_integrity_cleanup_v7', '1', ?)").run(
        nowV4
      );
      console.log("[DB] Completed catalog_integrity_cleanup_v7.");
    }
  } catch (err) {
    console.error("[DB] Error running catalog_integrity_cleanup_v7:", err);
  }

  // Incremental catalog integrity v8:
  // 1) Strip "Engelsiz", "Program İzle – ", "Yeni Bölüm İzle", TV8 dates/IDs from DB titles
  // 2) Unify Jasmine (HBO Max) as a single series (S1E1..S1E6), fix Bir Mil / Recep İvedik 8 as movies
  // 3) Reclassify Apartmanlar Yarışıyor / Lezzet Düşkünleri / Temizlik Benim İşim / Eser Yenenler / Var Mısın Yok Musun as 'program'
  // 4) Deduplicate identical active stream_url rows + identical episode/movie copies
  // 5) Assign clean sequential season=1, episode=1..N on TV programs lacking valid numbers (e.g. Var Mısın Yok Musun, Eser Yenenler Show, Apartmanlar Yarışıyor, Lezzet Düşkünleri)
  // 6) Clear unrelated Wikimedia thumbs on series/program so IMDb/TVmaze resolves authentic show posters
  // 7) Fix Siccin / Turkish cinema category & audio_lang tagging
  try {
    const v8Done = db.prepare("SELECT value FROM engine_settings WHERE key = 'catalog_integrity_cleanup_v8'").get();
    if (!v8Done) {
      const nowV8 = new Date().toISOString();
      withTransaction(db, () => {
        // Re-tag Jasmine (2025) HBO Max Dizisi rows to type='series', platform_brand='Max / HBO'
        db.prepare(`
          UPDATE autonomous_streams
          SET type = 'series',
              category = 'Yabancı Dizi',
              platform_brand = 'Max / HBO',
              origin_scope = 'yabanci',
              media_kind = 'series',
              iptv_group = 'Yabancı Platform · Max / HBO',
              audio_lang = 'altyazili',
              season_number = COALESCE(season_number, 1),
              episode_number = COALESCE(episode_number, 1),
              updated_at = ?
          WHERE status != 'quarantined'
            AND lower(title) LIKE '%jasmine%hbo max%'
        `).run(nowV8);

        // Fix Recep İvedik 8 & Bir Mil marked as series
        db.prepare(`
          UPDATE autonomous_streams
          SET type = 'movie',
              category = 'Türk Sineması',
              audio_lang = 'yerli',
              origin_scope = 'yerli',
              media_kind = 'movie',
              iptv_group = 'Güncel Türk Sineması',
              updated_at = ?
          WHERE status != 'quarantined'
            AND (lower(title) LIKE '%recep ivedik 8%' OR lower(title) LIKE '%recep i̇vedik 8%' OR lower(title) LIKE '%bir mil: i̇kinci%' OR lower(title) LIKE '%bir mil: ikinci%')
        `).run(nowV8);

        // Fix TV8 / ATV / Show TV programs mistakenly stored as series
        db.prepare(`
          UPDATE autonomous_streams
          SET type = 'program',
              media_kind = 'program',
              updated_at = ?
          WHERE status != 'quarantined'
            AND type = 'series'
            AND (
              lower(title) LIKE '%apartmanlar%'
              OR lower(title) LIKE '%lezzet d%'
              OR lower(title) LIKE '%temizlik benim%'
              OR lower(title) LIKE '%eser yenenler%'
              OR lower(title) LIKE '%var m%'
              OR lower(title) LIKE '%masterchef%'
              OR lower(title) LIKE '%survivor%'
              OR lower(title) LIKE '%güldür güldür%'
              OR lower(title) LIKE '%guldur guldur%'
              OR lower(title) LIKE '%çok güzel hareketler%'
              OR lower(title) LIKE '%program izle%'
              OR lower(title) LIKE '%programı izle%'
            )
        `).run(nowV8);

        // Clear false Wikipedia thumbnails on series/programs so poster resolver fetches authentic show artwork
        db.prepare(`
          UPDATE autonomous_streams
          SET poster_image_url = NULL,
              updated_at = ?
          WHERE status != 'quarantined'
            AND type IN ('series', 'program')
            AND lower(coalesce(poster_image_url, '')) LIKE '%upload.wikimedia.org%'
        `).run(nowV8);

        // Normalize all active movie / series / program metadata
        const allVod = db.prepare(`
          SELECT id, title, type, category, stream_url, source, source_website, variants,
                 geo_country, audio_lang, platform_brand, broadcaster, release_year,
                 season_number, episode_number, priority, response_ms, poster_image_url
          FROM autonomous_streams
          WHERE status = 'active'
            AND type IN ('movie', 'series', 'program')
          ORDER BY priority DESC, COALESCE(response_ms, 99999) ASC, updated_at DESC
        `).all() as Array<any>;

        const upClean = db.prepare(`
          UPDATE autonomous_streams
          SET title = ?,
              normalized_title = ?,
              failover_group = ?,
              category = ?,
              broadcaster = ?,
              platform_brand = ?,
              audio_lang = ?,
              origin_scope = ?,
              media_kind = ?,
              iptv_group = ?,
              season_number = ?,
              episode_number = ?,
              release_year = ?,
              updated_at = ?
          WHERE id = ?
        `);
        const markDup = db.prepare(`
          UPDATE autonomous_streams
          SET status = 'inactive',
              is_active = 0,
              quarantine_reason = 'Mükerrer kopya birleştirildi',
              updated_at = ?
          WHERE id = ?
        `);

        // Track unique stream_urls and unique (type + failover_group + audio_lang) for deduplication
        const seenStreamUrl = new Set<string>();
        const seenCanonical = new Set<string>();
        const keptPrograms: Array<{
          id: string;
          baseKey: string;
          baseName: string;
          type: string;
          season: number;
          ep: number | null;
          year: number | null;
          rawTitle: string;
        }> = [];

        for (const r of allVod) {
          const urlKey = (r.stream_url || "").trim().toLowerCase();
          if (urlKey && seenStreamUrl.has(urlKey)) {
            markDup.run(nowV8, r.id);
            continue;
          }

          let cleaned = deriveTitleFromSlugUrl(r.source_website || r.stream_url, r.title);
          if (!cleaned || cleaned === "Bilinmeyen" || /^https?:\/\//i.test(cleaned)) {
            cleaned = stripBroadcasterAndShowNoise(r.title) || r.title;
          }
          // Special cleanup for Jasmine
          if (/^jasmine/i.test(cleaned) && (r.type === "series" || /hbo|dizisi/i.test(r.title))) {
            const epM = cleaned.match(/(\d{1,2})\.\s*b[oö]l[uü]m/i) || r.title.match(/(\d{1,2})\.\s*b[oö]l[uü]m/i);
            const epN = epM ? parseInt(epM[1], 10) : r.episode_number || 1;
            cleaned = `Jasmine 1. Sezon ${epN}. Bölüm`;
          }

          const meta = extractVodMetadata(
            cleaned,
            r.stream_url,
            r.category,
            r.source,
            r.source_website,
            r.variants,
            r.type,
            r.geo_country
          );

          const finalSeason =
            r.type === "series" || r.type === "program"
              ? meta.seasonNumber ?? r.season_number ?? 1
              : null;
          let finalEp =
            r.type === "series" || r.type === "program"
              ? meta.episodeNumber ?? r.episode_number ?? null
              : null;
          // Discard bogus year-as-episode (e.g. 2014 stored as episode_number on Var Mısın Yok Musun)
          if (finalEp !== null && finalEp >= 1900 && finalEp <= 2030) {
            finalEp = null;
          }

          // Reconstruct clean canonical title with S. Sezon E. Bölüm for Tuzak / Şaşkın Bakkal
          if ((r.type === "series" || r.type === "program") && finalEp !== null && !/\b\d+\.\s*B[oö]l[uü]m\b/i.test(cleaned)) {
            cleaned = `${cleaned} ${finalSeason || 1}. Sezon ${finalEp}. Bölüm`;
          }

          // Fix Turkish cinema categorization on Siccin / Dabbe / modern Turkish movies
          let finalCat = r.category || "Sinema";
          let finalAudio = meta.audioLang;
          const releaseYear = meta.releaseYear ?? r.release_year ?? null;
          if (
            r.type === "movie" &&
            isTurkishCinemaMovie({
              title: cleaned,
              category: finalCat,
              source: r.source,
              source_website: r.source_website,
              stream_url: r.stream_url,
              geo_country: r.geo_country,
              release_year: releaseYear,
              type: "movie",
            })
          ) {
            finalCat = isYesilcamMovie({
              title: cleaned,
              category: finalCat,
              source: r.source,
              source_website: r.source_website,
              geo_country: r.geo_country,
              release_year: releaseYear,
              type: "movie",
            })
              ? "Yeşilçam"
              : "Türk Sineması";
            if (!/\b(dublaj|altyaz)/i.test(cleaned)) {
              finalAudio = "yerli";
            }
          } else if (r.type === "program") {
            finalCat = detectTvProgramCategory({
              title: cleaned,
              category: finalCat,
              source_website: r.source_website,
              stream_url: r.stream_url,
              type: "program",
            });
            finalAudio = "yerli";
          }

          const updatedTax = computeIptvTaxonomy({
            title: cleaned,
            type: r.type,
            category: finalCat,
            geo_country: r.geo_country,
            source: r.source,
            source_website: r.source_website,
            stream_url: r.stream_url,
            audio_lang: finalAudio,
            platform_brand: meta.platformBrand,
            broadcaster: meta.broadcaster || r.broadcaster,
            release_year: releaseYear,
          });

          const normTitle = cleaned.toLowerCase().replace(/[^a-z0-9çğıöşü]+/g, " ").trim();
          const fGroup = normalizeFailoverGroup(cleaned, r.type);

          // For series/movies with clear episode or movie identity, collapse identical mirrors cleanly
          const canDedupKey =
            r.type === "movie"
              ? `movie:${fGroup}`
              : finalEp !== null && !/var mısın|eser yenenler|apartmanlar|lezzet düşkünleri|müge anlı|esra erol|nihat hatipoğlu|temizlik benim/i.test(cleaned)
              ? `${r.type}:${fGroup}`
              : null;

          if (canDedupKey && seenCanonical.has(canDedupKey)) {
            markDup.run(nowV8, r.id);
            continue;
          }
          if (urlKey) seenStreamUrl.add(urlKey);
          if (canDedupKey) seenCanonical.add(canDedupKey);

          upClean.run(
            cleaned,
            normTitle,
            fGroup,
            finalCat,
            meta.broadcaster || r.broadcaster || null,
            meta.platformBrand,
            finalAudio,
            updatedTax.originScope,
            updatedTax.mediaKind,
            updatedTax.iptvGroup,
            finalSeason,
            finalEp,
            releaseYear,
            nowV8,
            r.id
          );

          if (r.type === "program") {
            const baseName = stripBroadcasterAndShowNoise(cleaned)
              .replace(/\s+\d+\.\s*Sezon.*$/i, "")
              .replace(/\s+\d+\.\s*B[oö]l[uü]m.*$/i, "")
              .replace(/\s+Cem Y[ıi]lmaz$/i, "")
              .trim();
            keptPrograms.push({
              id: r.id,
              baseKey: baseName.toLowerCase(),
              baseName,
              type: r.type,
              season: finalSeason || 1,
              ep: finalEp,
              year: releaseYear,
              rawTitle: cleaned,
            });
          }
        }

        // Sequential episode numbering for TV programs that had null or identical placeholder episode_number (like Var Mısın Yok Musun = 55)
        const progGroups = new Map<string, typeof keptPrograms>();
        for (const p of keptPrograms) {
          if (!progGroups.has(p.baseKey)) progGroups.set(p.baseKey, []);
          progGroups.get(p.baseKey)!.push(p);
        }
        const upProgEp = db.prepare(`
          UPDATE autonomous_streams
          SET title = ?, normalized_title = ?, failover_group = ?, season_number = ?, episode_number = ?, updated_at = ?
          WHERE id = ?
        `);
        for (const [, items] of progGroups) {
          if (items.length <= 1 && items[0]?.ep !== null) continue;
          const epCounts = new Map<number, number>();
          for (const it of items) {
            if (it.ep !== null) epCounts.set(it.ep, (epCounts.get(it.ep) || 0) + 1);
          }
          const needsSequential =
            items.some((it) => it.ep === null) ||
            Array.from(epCounts.values()).some((cnt) => cnt > 1);
          if (!needsSequential) continue;

          // Sort ascending by existing ep/year/id so numbering is stable 1..N
          items.sort((a, b) => (a.ep || 9999) - (b.ep || 9999) || (a.year || 2026) - (b.year || 2026) || a.id.localeCompare(b.id));
          items.forEach((it, idx) => {
            const epNum = idx + 1;
            const sNum = 1;
            const newTitle = `${it.baseName} ${sNum}. Sezon ${epNum}. Bölüm`;
            const norm = newTitle.toLowerCase().replace(/[^a-z0-9çğıöşü]+/g, " ").trim();
            const fg = normalizeFailoverGroup(newTitle, "program");
            upProgEp.run(newTitle, norm, fg, sNum, epNum, nowV8, it.id);
          });
        }
      });
      db.prepare("INSERT OR REPLACE INTO engine_settings (key, value, updated_at) VALUES ('catalog_integrity_cleanup_v8', '1', ?)").run(
        nowV8
      );
      console.log("[DB] Completed catalog_integrity_cleanup_v8.");
    }
  } catch (err) {
    console.error("[DB] Error running catalog_integrity_cleanup_v8:", err);
  }

  // Incremental catalog integrity v9: catch Turkish uppercase İ prefixes, Jasmine series conversion,
  // double episode numbers ("77. 1. Sezon 77. Bölüm"), TV8 clickbait promo clips, and Wikimedia Commons thumbnails
  try {
    const v9Done = db.prepare("SELECT value FROM engine_settings WHERE key = 'catalog_integrity_cleanup_v9'").get();
    if (!v9Done) {
      const nowV9 = new Date().toISOString();
      withTransaction(db, () => {
        // 1. Force ALL Jasmine episodes into a single Max / HBO series
        const jasRows = db.prepare(`
          SELECT id, title, episode_number, season_number
          FROM autonomous_streams
          WHERE status = 'active' AND lower(title) LIKE 'jasmine%'
        `).all() as Array<{ id: string; title: string; episode_number?: number | null; season_number?: number | null }>;
        const upJas = db.prepare(`
          UPDATE autonomous_streams
          SET type = 'series',
              title = ?,
              normalized_title = ?,
              failover_group = ?,
              category = 'Yabancı Dizi',
              platform_brand = 'Max / HBO',
              origin_scope = 'yabanci',
              media_kind = 'series',
              iptv_group = 'Yabancı Platform · Max / HBO',
              audio_lang = 'altyazili',
              season_number = 1,
              episode_number = ?,
              updated_at = ?
          WHERE id = ?
        `);
        for (const j of jasRows) {
          const epM = j.title.match(/(\d{1,2})\.\s*b[oö]l[uü]m/i);
          const epN = j.episode_number || (epM ? parseInt(epM[1], 10) : 1);
          const tNew = `Jasmine 1. Sezon ${epN}. Bölüm`;
          upJas.run(tNew, tNew.toLowerCase().replace(/[^a-z0-9çğıöşü]+/g, " ").trim(), normalizeFailoverGroup(tNew, "series"), epN, nowV9, j.id);
        }

        // 2. Quarantine TV8 short promo/clickbait news clips misclassified as program/series
        db.prepare(`
          UPDATE autonomous_streams
          SET status = 'quarantined',
              quarantine_reason = 'Kısa promo / tanıtım kesiti (bölüm değil)',
              is_active = 0,
              updated_at = ?
          WHERE status = 'active'
            AND type IN ('series', 'program')
            AND (
              lower(title) LIKE '%yakında s%rle%'
              OR lower(title) LIKE '%yakında sizlerle%'
              OR lower(title) LIKE '%soke eden olay%'
              OR lower(title) LIKE '%şoke eden olay%'
              OR lower(title) LIKE '%unlu sunucu%'
              OR lower(title) LIKE '%gozyaslarini tutamadi%'
              OR lower(title) LIKE '%gözyaşlarını tutamadı%'
              OR lower(title) LIKE '%yasamdan hikayeler de%'
              OR lower(title) LIKE '%90 larin populer%'
            )
        `).run(nowV9);

        // 3. Clear Wikimedia Commons random photos on series/programs
        db.prepare(`
          UPDATE autonomous_streams
          SET poster_image_url = NULL, updated_at = ?
          WHERE status != 'quarantined'
            AND type IN ('series', 'program')
            AND lower(coalesce(poster_image_url, '')) LIKE '%upload.wikimedia.org/wikipedia/commons/%'
        `).run(nowV9);

        // 4. Re-clean all active movie/series/program titles with fixed Turkish İ regex
        const activeRows = db.prepare(`
          SELECT id, title, type, season_number, episode_number, release_year
          FROM autonomous_streams
          WHERE status = 'active' AND type IN ('movie', 'series', 'program')
        `).all() as Array<{ id: string; title: string; type: string; season_number?: number | null; episode_number?: number | null; release_year?: number | null }>;
        const upTitle = db.prepare(`
          UPDATE autonomous_streams
          SET title = ?, normalized_title = ?, failover_group = ?, updated_at = ?
          WHERE id = ?
        `);
        for (const r of activeRows) {
          let cleaned = stripBroadcasterAndShowNoise(r.title);
          if (r.type === "series" || r.type === "program") {
            cleaned = cleaned.replace(/\s+(\d{1,4})\.\s+(\d{1,2}\.\s*Sezon\s+\1\.\s*B[oö]l[uü]m)/gi, " $2");
            if (/^tuzak\b/i.test(cleaned) && r.episode_number && !/\bsezon\b/i.test(cleaned)) {
              cleaned = `Tuzak ${r.season_number || 1}. Sezon ${r.episode_number}. Bölüm`;
            }
          }
          if (cleaned && cleaned !== r.title && cleaned.length >= 2) {
            upTitle.run(
              cleaned,
              cleaned.toLowerCase().replace(/[^a-z0-9çğıöşü]+/g, " ").trim(),
              normalizeFailoverGroup(cleaned, r.type),
              nowV9,
              r.id
            );
          }
        }
      });
      db.prepare("INSERT OR REPLACE INTO engine_settings (key, value, updated_at) VALUES ('catalog_integrity_cleanup_v9', '1', ?)").run(
        nowV9
      );
      console.log("[DB] Completed catalog_integrity_cleanup_v9.");
    }
  } catch (err) {
    console.error("[DB] Error running catalog_integrity_cleanup_v9:", err);
  }

  // Incremental catalog integrity v10: unescape HTML entities in stream_url, fix Kırmızı Oda / Şaşkın Bakkal 216 /
  // Var Mısın Yok Musun / Recep İvedik 8 / Temizlik Benim İşim / Halef, and collapse duplicate episode mirrors
  try {
    const v10Done = db.prepare("SELECT value FROM engine_settings WHERE key = 'catalog_integrity_cleanup_v10'").get();
    if (!v10Done) {
      const nowV10 = new Date().toISOString();
      withTransaction(db, () => {
        // 1. Decode &amp; in stream_url across all streams safely (deactivating duplicate if unescaped URL already exists)
        const ampRows = db.prepare(`SELECT id, stream_url FROM autonomous_streams WHERE stream_url LIKE '%&amp;%'`).all() as Array<{ id: string; stream_url: string }>;
        for (const ar of ampRows) {
          const cleanUrl = ar.stream_url.replace(/&amp;/g, "&");
          const existingClean = db.prepare(`SELECT id FROM autonomous_streams WHERE stream_url = ? AND id != ?`).get(cleanUrl, ar.id) as { id: string } | undefined;
          if (existingClean) {
            db.prepare(`DELETE FROM autonomous_streams WHERE id = ?`).run(ar.id);
          } else {
            db.prepare(`UPDATE autonomous_streams SET stream_url = ?, updated_at = ? WHERE id = ?`).run(cleanUrl, nowV10, ar.id);
          }
        }

        // 2. Fix Recep İvedik 8 misclassified as series ("Recep İvedik 8 Bölüm 1: Veresiye 2026 1. Sezon 8. Bölüm")
        const activeRecep8Movie = db.prepare(`
          SELECT id FROM autonomous_streams
          WHERE status = 'active' AND type = 'movie' AND lower(title) LIKE '%recep İvedik 8%' OR (status = 'active' AND type = 'movie' AND lower(title) LIKE '%recep ivedik 8%')
          LIMIT 1
        `).get() as { id: string } | undefined;
        const badRecepRows = db.prepare(`
          SELECT id FROM autonomous_streams
          WHERE status = 'active' AND type = 'series' AND (lower(title) LIKE '%recep ivedik 8%' OR lower(title) LIKE '%recep İvedik 8%')
        `).all() as Array<{ id: string }>;
        for (const br of badRecepRows) {
          if (activeRecep8Movie) {
            db.prepare(`UPDATE autonomous_streams SET status = 'inactive', is_active = 0, quarantine_reason = 'Mükerrer film kaydı birleştirildi', updated_at = ? WHERE id = ?`).run(nowV10, br.id);
          } else {
            db.prepare(`
              UPDATE autonomous_streams
              SET type = 'movie',
                  title = 'Recep İvedik 8: Veresiye',
                  normalized_title = 'recep i vedik 8 veresiye',
                  failover_group = 'movie:recepivedik8veresiye',
                  category = 'Sinema',
                  media_kind = 'movie',
                  origin_scope = 'yerli',
                  iptv_group = 'Türk Sineması',
                  platform_brand = 'Disney+',
                  audio_lang = 'yerli',
                  release_year = 2026,
                  season_number = NULL,
                  episode_number = NULL,
                  updated_at = ?
              WHERE id = ?
            `).run(nowV10, br.id);
          }
        }

        // 3. Ensure Kırmızı Oda is series (not program), remove program duplicates, clean doubled title
        db.prepare(`
          UPDATE autonomous_streams
          SET type = 'series', category = 'Dizi', media_kind = 'series', iptv_group = 'Ulusal Kanallar · TV8', updated_at = ?
          WHERE status = 'active' AND lower(title) LIKE '%kırmızı oda%'
        `).run(nowV10);

        // 4. Şaşkın Bakkal 216: standardize on single series ("Şaşkın Bakkal 216 1. Sezon 3. Bölüm"), deactivate duplicate program row
        db.prepare(`
          UPDATE autonomous_streams
          SET status = 'inactive', is_active = 0, quarantine_reason = 'Mükerrer program kaydı (dizi altında gruplandı)', updated_at = ?
          WHERE status = 'active' AND type = 'program' AND lower(title) LIKE '%şaşkın bakkal%'
        `).run(nowV10);
        db.prepare(`
          UPDATE autonomous_streams
          SET title = 'Şaşkın Bakkal 216 1. Sezon 3. Bölüm',
              normalized_title = 'şaşkın bakkal 216 1 sezon 3 bölüm',
              failover_group = 'series:saskinbakkal216s1e3',
              category = 'Dizi',
              season_number = 1,
              episode_number = 3,
              updated_at = ?
          WHERE status = 'active' AND lower(title) LIKE '%şaşkın bakkal%'
        `).run(nowV10);

        // 5. Re-clean all active series/program titles (fixes Var Mısın Yok Musun 427, Kırmızı Oda Kırmızı Oda, Temizlik Benim İşim, Halef)
        const spRows = db.prepare(`
          SELECT id, title, type, season_number, episode_number, stream_url
          FROM autonomous_streams
          WHERE status = 'active' AND type IN ('series', 'program')
          ORDER BY
            CASE WHEN lower(stream_url) LIKE '%.m3u8%' THEN 0 ELSE 1 END ASC,
            COALESCE(season_number, 1) ASC,
            COALESCE(episode_number, 9999) ASC,
            updated_at DESC
        `).all() as Array<{
          id: string;
          title: string;
          type: string;
          season_number: number | null;
          episode_number: number | null;
          stream_url: string;
        }>;

        const upSp = db.prepare(`
          UPDATE autonomous_streams
          SET title = ?, normalized_title = ?, failover_group = ?, season_number = ?, episode_number = ?, updated_at = ?
          WHERE id = ?
        `);
        const markDupSp = db.prepare(`
          UPDATE autonomous_streams
          SET status = 'inactive', is_active = 0, quarantine_reason = 'Mükerrer bölüm kaydı tekilleştirildi', updated_at = ?
          WHERE id = ?
        `);

        const seenEpKey = new Set<string>();
        const seenStreamUrl = new Set<string>();
        for (const r of spRows) {
          let cleaned = stripBroadcasterAndShowNoise(r.title);
          let sNum = r.season_number || 1;
          let eNum = r.episode_number;
          if (!eNum) {
            const m = cleaned.match(/(\d{1,4})\.\s*B[oö]l[uü]m/i);
            if (m) eNum = parseInt(m[1], 10);
          }
          if (eNum && !/\d+\.\s*Sezon/i.test(cleaned)) {
            const baseOnly = cleaned.replace(/\s+\d{1,4}\.\s*B[oö]l[uü]m.*$/i, "").trim();
            if (baseOnly.length >= 2) {
              cleaned = `${baseOnly} ${sNum}. Sezon ${eNum}. Bölüm`;
            }
          }
          const urlKey = (r.stream_url || "").trim().toLowerCase();
          const fGroup = normalizeFailoverGroup(cleaned, r.type);

          // Special check for Var Mısın Yok Musun: ATV has clean ep 1..39, TV8 had duplicate Cem Yılmaz part1..5 rows under ep 1..12
          const isVmymTv8Dup =
            /^var mısın yok musun\b/i.test(cleaned) &&
            /varmisin_yokmusun_cmylmz/i.test(urlKey) &&
            seenStreamUrl.has(urlKey);

          const dedupKey = eNum ? `${r.type}:${fGroup}` : null;
          if (isVmymTv8Dup || (dedupKey && seenEpKey.has(dedupKey))) {
            markDupSp.run(nowV10, r.id);
            continue;
          }
          if (urlKey) seenStreamUrl.add(urlKey);
          if (dedupKey) seenEpKey.add(dedupKey);

          upSp.run(
            cleaned,
            cleaned.toLowerCase().replace(/[^a-z0-9çğıöşü]+/g, " ").trim(),
            fGroup,
            sNum,
            eNum,
            nowV10,
            r.id
          );
        }
      });
      db.prepare("INSERT OR REPLACE INTO engine_settings (key, value, updated_at) VALUES ('catalog_integrity_cleanup_v10', '1', ?)").run(
        nowV10
      );
      console.log("[DB] Completed catalog_integrity_cleanup_v10.");
    }
  } catch (err) {
    console.error("[DB] Error running catalog_integrity_cleanup_v10:", err);
  }
}

// ----------------------------------------------------
// High-Level Data Methods
// ----------------------------------------------------

export function detectNationalBroadcasterByTitle(title: string): string | null {
  const folded = (title || "")
    .replace(/İ/g, "i")
    .replace(/I/g, "i")
    .toLowerCase()
    .replace(/ı/g, "i")
    .replace(/ğ/g, "g")
    .replace(/ü/g, "u")
    .replace(/ş/g, "s")
    .replace(/ö/g, "o")
    .replace(/ç/g, "c");

  if (/\b(uzak sehir|esref ruya|arka sokaklar|inci taneleri|guller ve gunahlar|tatli intikam|omur usta|uc kiz kardes|yargi|annem ankara|gelinim mutfakta|neler oluyor hayatta)\b/.test(folded)) {
    return "Kanal D";
  }
  if (/\b(teskilat|gonul dagi|mehmed:? fetihler sultani|tasacak bu deniz|kudus fatihi|bir zamanlar istanbul|kod adi kirlangic|yeditepe istanbul|seksenler|tuzlu kahve|3'?te 3)\b/.test(folded)) {
    return "TRT 1";
  }
  if (/\b(kizil goncalar|halef|yeralti|hudutsuz sevda|sakir pasa|kirli sepeti|kiskanmak|yabani|mucize doktor|ilk sevdan|leyla:? hayat)\b/.test(folded)) {
    return "NOW";
  }
  if (/\b(sahipsizler|yali capkini|kral kaybederse|sevdigim sensin|carpinti|kaderimin oyunu|sefirin kizi|anne yarisi|sen aglama istanbul)\b/.test(folded)) {
    return "Star TV";
  }
  if (/\b(kizilcik serbeti|bahar\b|sandik kokusu|deha\b|siyah kalp|sevdan bir ates|muhtemel ask|deniz yildizi|guldur guldur|veliaht)\b/.test(folded)) {
    return "Show TV";
  }
  if (/\b(kurulus osman|kurulus orhan|bir gece masali|can borcu|kardelenler|sustali ceylan|kim milyoner|muge anli|esra erol|nihat hatipoglu|gunesin dogdugu yer|alti ustu istanbul)\b/.test(folded)) {
    return "ATV";
  }
  if (/\b(tuzak\b|saskin bakkal|kirmizi oda|survivor|masterchef|o ses turkiye|eser yenenler|apartmanlar yarisiyor|lezzet duskunleri|temizlik benim isim|yemekteyiz|zuhal topal)\b/.test(folded)) {
    return "TV8";
  }
  return null;
}

export function extractVodMetadata(
  title: string,
  streamUrl?: string | null,
  category?: string | null,
  source?: string | null,
  sourceWebsite?: string | null,
  variantsOrHeaders?: string | any[] | null,
  typeHint?: string | null,
  geoCountryHint?: string | null
): {
  releaseYear: number | null;
  broadcaster: string | null;
  seasonNumber: number | null;
  episodeNumber: number | null;
  audioLang: VodAudioLang;
  platformBrand: string | null;
  originScope: OriginScope;
  mediaKind: MediaKind;
  iptvGroup: string;
} {
  const t = stripBroadcasterAndShowNoise(title || "") || title || "";
  const combined = `${t} ${category || ""} ${source || ""} ${sourceWebsite || ""} ${streamUrl || ""}`.toLowerCase();

  let releaseYear: number | null = null;
  const parenYear = `${title || ""} ${t}`.match(/\((19[5-9]\d|20[0-2]\d)\)/);
  if (parenYear) {
    releaseYear = parseInt(parenYear[1], 10);
  } else {
    const bareYear = `${title || ""} ${t} ${sourceWebsite || ""}`.match(/\b(19[5-9]\d|20[0-2]\d)\b/);
    if (bareYear) releaseYear = parseInt(bareYear[1], 10);
  }

  let broadcaster: string | null = null;
  if (/\batv\b|atv\.com\.tr|turkuvaz/i.test(combined)) broadcaster = "ATV";
  else if (/show\s*tv|showtv|ciner\.com\.tr/i.test(combined)) broadcaster = "Show TV";
  else if (/kanal\s*d|kanald|duhnet\.tv/i.test(combined)) broadcaster = "Kanal D";
  else if (/star\s*tv|startv/i.test(combined)) broadcaster = "Star TV";
  else if (/now\s*tv|nowtv|\bnow\b|foxtv|fox\s*tv/i.test(combined)) broadcaster = "NOW";
  else if (/tv8|acunn/i.test(combined)) broadcaster = "TV8";
  else if (/\btrt\b|trt1|trtizle|medya\.trt/i.test(combined)) broadcaster = "TRT 1";
  else if (/puhutv/i.test(combined)) broadcaster = "PuhuTV";
  else if (/tv\s*\+|tvplus|turkcell/i.test(combined)) broadcaster = "Turkcell TV+";
  else if (/todtv|digiturk|bein/i.test(combined)) broadcaster = "TOD / beIN";
  else if (/d-smart|dsmart/i.test(combined)) broadcaster = "D-Smart Go";
  else if (/tabii/i.test(combined)) broadcaster = "Tabii";
  else if (/ddizi/i.test(combined)) broadcaster = "DDizi";
  else if (/trdiziizle/i.test(combined)) broadcaster = "TrDiziİzle";
  else if (/filmmakinesi|filmakinesi/i.test(combined)) broadcaster = "FilmMakinesi";
  else if (/dizipal/i.test(combined)) broadcaster = "DiziPal";

  // Upgrade aggregator/missing broadcaster to authentic national TV broadcaster when show identity is known
  const nationalMatch = detectNationalBroadcasterByTitle(t);
  if (nationalMatch && (!broadcaster || ["DDizi", "TrDiziİzle", "PuhuTV", "FilmMakinesi"].includes(broadcaster))) {
    broadcaster = nationalMatch;
  }

  let seasonNumber: number | null = null;
  let episodeNumber: number | null = null;
  const seMatch = `${t} ${streamUrl || ""} ${sourceWebsite || ""}`.match(/\bS(\d{1,2})\s*E(\d{1,3})\b/i);
  if (seMatch) {
    seasonNumber = parseInt(seMatch[1], 10);
    episodeNumber = parseInt(seMatch[2], 10);
  } else {
    const trSeason = `${t} ${sourceWebsite || ""}`.match(
      /(\d{1,2})[-_.]?\s*sezon|sezon[-_=]?(\d{1,2})|activeSeasonNumber=(\d{1,2})/i
    );
    if (trSeason) seasonNumber = parseInt(trSeason[1] || trSeason[2] || trSeason[3], 10);
    const trEp = `${t} ${sourceWebsite || ""}`.match(
      /(\d{1,4})[-_.]?\s*b[oö]l[uü]m|bolum[-_=]?(\d{1,4})/i
    );
    if (trEp) episodeNumber = parseInt(trEp[1] || trEp[2], 10);

    // Handle multi-episode path URLs like infilmizle.com/...-1-sezon-s/2/ or .../house-of-the-dragon-3-sezon-2026-s/12/
    if (episodeNumber === null && sourceWebsite) {
      const pathEpMatch = sourceWebsite.match(/sezon[^/]*\/(\d{1,3})\/?(?:[?#].*)?$/i);
      if (pathEpMatch) {
        episodeNumber = parseInt(pathEpMatch[1], 10);
      } else if (/sezon(?:-s)?\/?(?:[?#].*)?$/i.test(sourceWebsite) && (typeHint === "series" || seasonNumber !== null)) {
        episodeNumber = 1;
      }
    }
  }

  let audioLang = detectVodAudioLanguage(t, streamUrl, category, source, sourceWebsite, variantsOrHeaders);
  let platformBrand = detectPlatformBrand(t, streamUrl, source, sourceWebsite, category, typeHint);
  if (!platformBrand && broadcaster && ["ATV", "Show TV", "Kanal D", "Star TV", "NOW", "TV8", "TRT 1"].includes(broadcaster)) {
    platformBrand = "Ulusal TV";
  }
  if (/^jasmine\b/i.test(t) && (typeHint === "series" || /hbo|dizisi/i.test(title || ""))) {
    platformBrand = "Max / HBO";
    if (audioLang === "orijinal") audioLang = "altyazili";
  }
  if (broadcaster && ["ATV", "Show TV", "Kanal D", "Star TV", "NOW", "TV8", "TRT 1"].includes(broadcaster)) {
    if (audioLang === "orijinal") audioLang = "yerli";
  }
  const tax = computeIptvTaxonomy({
    title: t,
    type: typeHint || undefined,
    category,
    geo_country: geoCountryHint,
    source,
    source_website: sourceWebsite,
    stream_url: streamUrl,
    audio_lang: audioLang,
    platform_brand: platformBrand,
    broadcaster,
    release_year: releaseYear,
  });

  return {
    releaseYear,
    broadcaster,
    seasonNumber,
    episodeNumber,
    audioLang,
    platformBrand,
    originScope: tax.originScope,
    mediaKind: tax.mediaKind,
    iptvGroup: tax.iptvGroup,
  };
}

export function cleanLegacyDiscoveryQueries(dbInstance?: DatabaseSync): { deactivated: number; inserted: number } {
  const db = dbInstance || getRawDb();
  let deactivated = 0;
  let inserted = 0;
  withTransaction(db, () => {
    const r1 = db.prepare(
      `UPDATE discovery_queries
       SET active = 0
       WHERE active = 1
         AND (
           engine IN ('duckduckgo', 'github', 'iptv_org')
           OR lower(query) LIKE '%inurl:%'
           OR lower(query) LIKE '%"index of"%'
           OR lower(query) LIKE '%filetype:%'
           OR lower(query) LIKE '%site:github%'
           OR lower(query) LIKE '%archive.org%'
           OR lower(query) LIKE '%iptv-org%'
         )`
    ).run();
    deactivated = Number(r1.changes || 0);

    // Permanently delete any archive.org discovery queries
    db.prepare(`DELETE FROM discovery_queries WHERE lower(query) LIKE '%archive.org%' OR id = 'dq_archive_org'`).run();

    // Update dq_vod_archive label so it reflects Turkish modern cinema + portals instead of Archive.org
    db.prepare(
      `UPDATE discovery_queries
       SET query = 'Türk Sineması & Güncel Yerli Film Portalları (HDFilmCehennemi / FullHD)'
       WHERE id = 'dq_vod_archive'`
    ).run();

    const curatedQueries = [
      { id: "dq_ddizi_main", engine: "ddizi", query: "https://www.ddizi.tel/" },
      { id: "dq_ddizi_latest", engine: "ddizi", query: "https://www.ddizi.tel/yeni-eklenenler" },
      { id: "dq_dizipal_main", engine: "dizipal", query: "https://dizipal1601.com/" },
      { id: "dq_official_tr_hls", engine: "official_tr", query: "TRT 1, Show TV, Kanal D, ATV, Star TV, NOW TV, TV8 Resmi Diziler (1-Son Bölüm)" },
      { id: "dq_vod_archive", engine: "vod_portals", query: "Türk Sineması & Yeşilçam Portalları (HDFilmCehennemi / FullHDFilmizlesene / FilmMakinesi)" },
      { id: "dq_news_bots", engine: "news_bot", query: "TRT Haber, NTV, Habertürk, ATV Hafta Sonu, Kanal D Ana Haber Bot Taraması" },
      { id: "dq_cosstm_platforms", engine: "cosstm", query: "D-Smart Go, Digiturk, TOD, Netflix, Turkcell TV+, BluTV, Gain Açık Ayna" },
      { id: "dq_cdn_scanner", engine: "cdn_scanner", query: "TR Canlı Yayın ve 1080P Saf M3U8 Düğüm Taraması" },
      { id: "dq_gemini_auto", engine: "gemini_ai", query: "Türkiye Canlı TV, Dizi (1-Son Bölüm), Yabancı Diziler ve Sinema Otonom Keşif" },
      { id: "dq_forum_bots", engine: "forum_crawler", query: "IPTV Forumları & Bot Paylaşım Havuzu (M3U / VOD / Xtream)" },
    ];
    const ins = db.prepare("INSERT OR IGNORE INTO discovery_queries (id, engine, query, active, hit_count, created_at) VALUES (?, ?, ?, 1, 0, ?)");
    const nowIso = new Date().toISOString();
    for (const cq of curatedQueries) {
      const info = ins.run(cq.id, cq.engine, cq.query, nowIso);
      inserted += Number(info.changes || 0);
    }
  });
  return { deactivated, inserted };
}

export function purgeBlockedArchiveAndNoiseEntries(dbInstance?: DatabaseSync): {
  deletedStreams: number;
  deletedJobs: number;
  reclaimedRunningJobs: number;
} {
  const db = dbInstance || getRawDb();
  let deletedStreams = 0;
  let deletedJobs = 0;
  let reclaimedRunningJobs = 0;

  withTransaction(db, () => {
    const sRes = db
      .prepare(
        `DELETE FROM autonomous_streams
         WHERE lower(stream_url) LIKE '%archive.org%'
            OR lower(coalesce(source, '')) LIKE '%arşiv sinema%'
            OR lower(coalesce(source, '')) LIKE '%arsiv sinema%'
            OR lower(coalesce(source, '')) LIKE '%archive.org%'
            OR lower(coalesce(source_website, '')) LIKE '%archive.org%'
            OR lower(coalesce(category, '')) LIKE '%arşiv sinema%'
            OR lower(coalesce(category, '')) LIKE '%arsiv sinema%'
            OR lower(id) LIKE 'archive-%'
            OR lower(stream_url) LIKE '%tears_of_steel%'
            OR lower(stream_url) LIKE '%tears-of-steel%'
            OR lower(stream_url) LIKE '%big_buck_bunny%'`
      )
      .run();
    deletedStreams = Number(sRes.changes || 0);

    db.prepare(`DELETE FROM discovery_queries WHERE lower(query) LIKE '%archive.org%'`).run();

    // Remove blocked crawl_jobs (archive.org + GitHub non-media repo UI pages)
    const jobRows = db
      .prepare(
        `SELECT id, url FROM crawl_jobs
         WHERE status IN ('queued', 'running')
           AND (
             lower(url) LIKE '%archive.org%'
             OR lower(url) LIKE '%github.com%'
             OR lower(url) LIKE '%youtube.com/watch%'
             OR lower(url) LIKE '%youtu.be/%'
             OR lower(url) LIKE '%tears_of_steel%'
           )`
      )
      .all() as Array<{ id: string; url: string }>;

    const idsToDelete: string[] = [];
    for (const r of jobRows) {
      if (isBlockedMediaDomainOrUrl(r.url) || isArchiveOrPlaceholderSource(r.url)) {
        idsToDelete.push(r.id);
      }
    }
    if (idsToDelete.length > 0) {
      const delJob = db.prepare(`DELETE FROM crawl_jobs WHERE id = ?`);
      for (const jid of idsToDelete) {
        deletedJobs += Number(delJob.run(jid).changes || 0);
      }
    }

    // Reclaim stuck running crawl_jobs older than 4 minutes back to queued
    const staleCutoff = new Date(Date.now() - 4 * 60 * 1000).toISOString();
    const rec = db
      .prepare(
        `UPDATE crawl_jobs
         SET status = 'queued', locked_at = NULL, next_retry_at = NULL
         WHERE status = 'running' AND (locked_at IS NULL OR locked_at < ?)`
      )
      .run(staleCutoff);
    reclaimedRunningJobs = Number(rec.changes || 0);
  });

  if (deletedStreams > 0 || deletedJobs > 0 || reclaimedRunningJobs > 0) {
    console.log(
      `[DB Purge] Removed ${deletedStreams} archive/placeholder streams, ${deletedJobs} blocked crawl jobs, reclaimed ${reclaimedRunningJobs} stuck running jobs.`
    );
  }
  return { deletedStreams, deletedJobs, reclaimedRunningJobs };
}

export interface PoolSiteRow {
  id: string;
  url: string;
  label: string;
  kind: "forum" | "portal" | "bot_source" | "tvbro_target" | "auto";
  active: number;
  last_crawled_at: string | null;
  created_at: string;
}

const DEFAULT_POOL_SITES: Array<{ id: string; url: string; label: string; kind: PoolSiteRow["kind"] }> = [
  { id: "pool_forum_iptvcat", url: "https://iptvcat.com/turkey", label: "IPTV Cat Türkiye Listeleri", kind: "forum" },
  { id: "pool_forum_iptv4sat", url: "https://www.iptv4sat.com/category/turkiye-iptv/", label: "IPTV4Sat Türkiye Forum Paylaşımları", kind: "forum" },
  { id: "pool_forum_iptvsharing", url: "https://iptvsharing.com/category/turkey-iptv-m3u/", label: "IPTVSharing Türkiye M3U Bot Listeleri", kind: "bot_source" },
  { id: "pool_forum_dailyiptv", url: "https://dailyiptvlists.com/europe/turkey/", label: "DailyIPTVLists Türkiye Kaynakları", kind: "bot_source" },
  { id: "pool_forum_donanim", url: "https://www.forumtr.com/iptv-paylasimlari/", label: "ForumTR IPTV & Kanal Paylaşımları", kind: "forum" },
  { id: "pool_portal_ddizi", url: "https://www.ddizi.tel/yeni-eklenenler", label: "DDizi Güncel Bölümler (TV-Bro Hedefi)", kind: "tvbro_target" },
  { id: "pool_portal_dizipal", url: "https://dizipal1595.com/", label: "DiziPal Güncel Dizi & Film (TV-Bro Hedefi)", kind: "tvbro_target" },
  { id: "pool_portal_hdfilm", url: "https://www.hdfilmcehennemi.land/", label: "HDFilmCehennemi Sinema Portalı", kind: "portal" },
  { id: "pool_portal_fullhd", url: "https://www.fullhdfilmizlesene.now/", label: "FullHDFilmizlesene Film Portalı", kind: "portal" },
  { id: "pool_portal_infilm", url: "https://infilmizle.com/", label: "InFilmizle Yerli & Yabancı Filmler", kind: "portal" },
  { id: "pool_portal_puhutv", url: "https://puhutv.com/diziler", label: "PuhuTV Resmi Dizi & Sinema", kind: "tvbro_target" },
  { id: "pool_portal_trtizle", url: "https://www.trtizle.com/canli-tv", label: "TRT İzle Canlı TV & VOD", kind: "tvbro_target" },
];

export function seedDefaultPoolSites(dbInstance?: DatabaseSync): number {
  const db = dbInstance || getRawDb();
  const nowIso = new Date().toISOString();
  let inserted = 0;
  const ins = db.prepare(
    `INSERT OR IGNORE INTO pool_sites (id, url, label, kind, active, last_crawled_at, created_at)
     VALUES (?, ?, ?, ?, 1, NULL, ?)`
  );
  withTransaction(db, () => {
    for (const s of DEFAULT_POOL_SITES) {
      if (isBlockedMediaDomainOrUrl(s.url)) continue;
      const info = ins.run(s.id, s.url, s.label, s.kind, nowIso);
      inserted += Number(info.changes || 0);
    }
  });
  return inserted;
}

export function listPoolSites(opts?: { activeOnly?: boolean; kinds?: string[] }): PoolSiteRow[] {
  const db = getRawDb();
  let sql = `SELECT id, url, label, kind, active, last_crawled_at, created_at FROM pool_sites WHERE 1=1`;
  const params: any[] = [];
  if (opts?.activeOnly) {
    sql += ` AND active = 1`;
  }
  if (opts?.kinds && opts.kinds.length > 0) {
    sql += ` AND kind IN (${opts.kinds.map(() => "?").join(", ")})`;
    params.push(...opts.kinds);
  }
  sql += ` ORDER BY active DESC, COALESCE(last_crawled_at, '') ASC, created_at DESC`;
  return db.prepare(sql).all(...params) as unknown as PoolSiteRow[];
}

export function addPoolSite(input: { url: string; label?: string; kind?: string }): { ok: boolean; site?: PoolSiteRow; error?: string } {
  const cleanUrl = (input.url || "").trim();
  if (!/^https?:\/\//i.test(cleanUrl)) {
    return { ok: false, error: "Geçerli bir http:// veya https:// URL girin." };
  }
  if (isBlockedMediaDomainOrUrl(cleanUrl)) {
    return { ok: false, error: "Archive.org veya engellenmiş alan adları eklenemez." };
  }
  let parsedHost = cleanUrl;
  try {
    parsedHost = new URL(cleanUrl).hostname.replace(/^www\./, "");
  } catch {
    return { ok: false, error: "URL formatı geçersiz." };
  }
  const db = getRawDb();
  const id = `pool_${crypto.randomBytes(6).toString("hex")}`;
  const nowIso = new Date().toISOString();
  const validKinds = new Set(["forum", "portal", "bot_source", "tvbro_target", "auto"]);
  const kind = validKinds.has(input.kind || "") ? (input.kind as PoolSiteRow["kind"]) : "forum";
  const label = (input.label || "").trim() || parsedHost;

  try {
    db.prepare(
      `INSERT INTO pool_sites (id, url, label, kind, active, last_crawled_at, created_at)
       VALUES (?, ?, ?, ?, 1, NULL, ?)
       ON CONFLICT(url) DO UPDATE SET label = excluded.label, kind = excluded.kind, active = 1`
    ).run(id, cleanUrl, label, kind, nowIso);
    const saved = db.prepare(`SELECT id, url, label, kind, active, last_crawled_at, created_at FROM pool_sites WHERE url = ?`).get(cleanUrl) as unknown as PoolSiteRow;
    return { ok: true, site: saved };
  } catch (err: any) {
    return { ok: false, error: err?.message || "Site eklenemedi." };
  }
}

export function togglePoolSite(id: string, active: boolean): boolean {
  const db = getRawDb();
  const res = db.prepare(`UPDATE pool_sites SET active = ? WHERE id = ?`).run(active ? 1 : 0, id);
  return Number(res.changes || 0) > 0;
}

export function deletePoolSite(id: string): boolean {
  const db = getRawDb();
  const res = db.prepare(`DELETE FROM pool_sites WHERE id = ?`).run(id);
  return Number(res.changes || 0) > 0;
}

export function markPoolSiteCrawled(id: string): void {
  const db = getRawDb();
  db.prepare(`UPDATE pool_sites SET last_crawled_at = ? WHERE id = ?`).run(new Date().toISOString(), id);
}

export function getScrapingSkillsStatus() {
  const db = getRawDb();
  const cookieCount = (db.prepare("SELECT count(*) as c FROM domain_cookies").get() as { c: number })?.c || 0;
  const activeProxyCount = (db.prepare("SELECT count(*) as c FROM proxies WHERE active = 1").get() as { c: number })?.c || 0;
  const hasNvidia = Boolean(process.env.NVIDIA_API_KEY?.trim() || process.env.NVIDIA_NIM_API_KEY?.trim());
  const hasCaptcha = Boolean(process.env.CAPTCHA_API_KEY?.trim());

  return [
    {
      id: "skill_adaptive_recon",
      name: "Adaptive Recon (HTTP + Cheerio + JSON-LD)",
      status: "active" as const,
      detail: "HTML sayfalarından, gömülü JSON/iframe kaynaklarından ve ağ yanıtlarından doğrudan M3U8/MP4 çıkarır.",
      metric: "Birincil Motor",
    },
    {
      id: "skill_playwright_stealth",
      name: "Headless Chromium Stealth Tarayıcı",
      status: "active" as const,
      detail: "Dinamik JS oynatıcılarını (SetPlay, FastPlay, HotStream) ağ dinleyicisi ile yakalar.",
      metric: "JS Oynatıcı Çözücü",
    },
    {
      id: "skill_cookie_vault",
      name: "Oturum & Çerez Enjektörü (Cookie Vault)",
      status: cookieCount > 0 ? ("active" as const) : ("ready" as const),
      detail: "Bot korumalı ve oturum isteyen video kaynaklarına domain bazlı çerez enjekte eder.",
      metric: `${cookieCount} Çerez Kayıtlı`,
    },
    {
      id: "skill_cors_tunnel",
      name: "Akıllı CORS & Referer Spoof Tüneli",
      status: "active" as const,
      detail: "Yayın oynatımında Origin/Referer kısıtlamalarını ve Mixed Content engellerini aşar.",
      metric: "7/24 Aktif Tünel",
    },
    {
      id: "skill_nvidia_nim",
      name: "NVIDIA NIM Yapay Zeka Motoru (40 İstek/dk)",
      status: hasNvidia ? ("active" as const) : ("standby" as const),
      detail: "Resmi yayıncı akış sayfalarını, VOD sınıflandırmasını ve kuyruk triyajını yalnızca NVIDIA NIM modelleriyle yürütür.",
      metric: hasNvidia ? "NVIDIA NIM Aktif" : "NVIDIA_API_KEY Gerekli",
    },
    {
      id: "skill_proxy_rotation",
      name: "Co-Location Proxy & Cooldown Rotasyonu",
      status: activeProxyCount > 0 || hasCaptcha ? ("active" as const) : ("ready" as const),
      detail: "HTTP 403/429 engellerinde domain puanına göre otomatik bekleme ve proxy geçişi uygular.",
      metric: activeProxyCount > 0 ? `${activeProxyCount} Harici Proxy` : "Doğrudan + Akıllı Backoff",
    },
  ];
}

export function getOverviewData() {
  const db = getRawDb();
  const fhdCond = `(
    upper(coalesce(quality_tier, '')) IN ('1080P', 'FHD', '4K', 'UHD', '2K')
    OR resolution LIKE '%1080%'
    OR resolution LIKE '%1440%'
    OR resolution LIKE '%2160%'
    OR upper(coalesce(resolution, '')) LIKE '%4K%'
  )`;
  const hdCond = `(
    NOT ${fhdCond}
    AND (upper(coalesce(quality_tier, '')) IN ('720P', 'HD') OR resolution LIKE '%720%')
  )`;
  const sdCond = `(
    NOT ${fhdCond}
    AND NOT (upper(coalesce(quality_tier, '')) IN ('720P', 'HD') OR resolution LIKE '%720%')
    AND (
      upper(coalesce(quality_tier, '')) IN ('480P', 'SD', '360P', 'AUDIO')
      OR resolution LIKE '%576%'
      OR resolution LIKE '%540%'
      OR resolution LIKE '%480%'
      OR resolution LIKE '%360%'
      OR resolution LIKE '%270%'
      OR resolution LIKE '%240%'
      OR upper(coalesce(resolution, '')) = 'SD'
    )
  )`;

  const streamCounts = db
    .prepare(
      `SELECT
         count(*) as total,
         coalesce(sum(CASE WHEN status = 'active' THEN 1 ELSE 0 END), 0) as active,
         coalesce(sum(CASE WHEN status = 'pending' THEN 1 ELSE 0 END), 0) as pending,
         coalesce(sum(CASE WHEN status = 'quarantined' THEN 1 ELSE 0 END), 0) as quarantined,
         coalesce(sum(CASE WHEN status IN ('dead', 'inactive') THEN 1 ELSE 0 END), 0) as dead,
         coalesce(sum(CASE WHEN status = 'active' AND ${fhdCond} THEN 1 ELSE 0 END), 0) as fhd,
         coalesce(sum(CASE WHEN status = 'active' AND ${hdCond} THEN 1 ELSE 0 END), 0) as hd,
         coalesce(sum(CASE WHEN status = 'active' AND ${sdCond} THEN 1 ELSE 0 END), 0) as sd,
          coalesce(sum(CASE WHEN ${PURE_LIVE_TV_SQL_CONDITION} THEN 1 ELSE 0 END), 0) as liveTvActive,
          coalesce(sum(CASE WHEN ${PURE_NEWS_SQL_CONDITION} THEN 1 ELSE 0 END), 0) as newsCount,
          coalesce(sum(CASE WHEN ${PURE_TV_PROGRAMS_SQL_CONDITION} THEN 1 ELSE 0 END), 0) as programCount,
          coalesce(sum(CASE WHEN ${PURE_TV_PROGRAMS_SQL_CONDITION} AND (${COMEDY_TV_PROGRAM_SQL_CONDITION}) THEN 1 ELSE 0 END), 0) as comedyProgramCount
        FROM autonomous_streams`
    )
    .get() as {
      total: number;
      active: number;
      pending: number;
      quarantined: number;
      dead: number;
      fhd: number;
      hd: number;
      sd: number;
      liveTvActive: number;
      newsCount: number;
      programCount: number;
      comedyProgramCount: number;
    };

  const vodBreakdown = db
    .prepare(
      `SELECT
         count(*) as vodTotal,
         coalesce(sum(CASE WHEN type = 'movie' THEN 1 ELSE 0 END), 0) as vodMovies,
         coalesce(sum(CASE WHEN type = 'series' THEN 1 ELSE 0 END), 0) as vodSeries,
         coalesce(sum(CASE WHEN ${fhdCond} THEN 1 ELSE 0 END), 0) as vodFhd,
         coalesce(sum(CASE WHEN (${YESILCAM_SQL_CONDITION}) THEN 1 ELSE 0 END), 0) as vodYesilcam,
         coalesce(sum(CASE WHEN (${TURK_SINEMA_SQL_CONDITION}) THEN 1 ELSE 0 END), 0) as vodTurkSinema,
         coalesce(sum(CASE WHEN (${FOREIGN_SERIES_SQL_CONDITION}) THEN 1 ELSE 0 END), 0) as vodForeignSeries,
         coalesce(sum(CASE WHEN (${TURKISH_PLATFORM_SQL_CONDITION}) THEN 1 ELSE 0 END), 0) as vodYerliPlatforms,
         coalesce(sum(CASE WHEN (${FOREIGN_PLATFORM_SQL_CONDITION}) THEN 1 ELSE 0 END), 0) as vodYabanciPlatforms,
         coalesce(sum(CASE WHEN lower(coalesce(audio_lang, '')) = 'dublaj' THEN 1 ELSE 0 END), 0) as vodDublaj,
         coalesce(sum(CASE WHEN lower(coalesce(audio_lang, '')) = 'altyazili' THEN 1 ELSE 0 END), 0) as vodAltyazili
       FROM autonomous_streams
       WHERE ${PURE_VOD_SQL_CONDITION}`
    )
    .get() as {
      vodTotal: number;
      vodMovies: number;
      vodSeries: number;
      vodFhd: number;
      vodYesilcam: number;
      vodTurkSinema: number;
      vodForeignSeries: number;
      vodYerliPlatforms: number;
      vodYabanciPlatforms: number;
      vodDublaj: number;
      vodAltyazili: number;
    };

  const excludedStats = db
    .prepare(
      `SELECT
         coalesce(sum(CASE WHEN lower(stream_url) LIKE '%archive.org%' THEN 1 ELSE 0 END), 0) as archiveCount,
         coalesce(sum(CASE WHEN lower(stream_url) LIKE '%github%' OR lower(coalesce(source_website,'')) LIKE '%iptv-org%' THEN 1 ELSE 0 END), 0) as githubIptvCount,
         coalesce(sum(CASE WHEN lower(stream_url) LIKE '%setplay.sbs%' OR lower(stream_url) LIKE '%youtube%' OR lower(coalesce(quality_tier,'')) = 'AUDIO' THEN 1 ELSE 0 END), 0) as embedAudioCount
       FROM autonomous_streams`
    )
    .get() as {
      archiveCount: number;
      githubIptvCount: number;
      embedAudioCount: number;
    };

  const { total, active, pending, quarantined, dead, fhd, hd, sd, liveTvActive, newsCount, programCount, comedyProgramCount } = streamCounts;
  const jobStatusRows = db
    .prepare("SELECT status, count(*) as c FROM crawl_jobs GROUP BY status")
    .all() as Array<{ status: string; c: number }>;
  const jobCounts: Record<string, number> = { queued: 0, running: 0, done: 0, skipped: 0, dead: 0 };
  for (const r of jobStatusRows) {
    jobCounts[r.status] = Number(r.c || 0);
  }
  const queuedJobs = jobCounts.queued || 0;
  const runningJobs = jobCounts.running || 0;
  const doneJobs = jobCounts.done || 0;
  const skippedJobs = jobCounts.skipped || 0;
  const deadJobs = jobCounts.dead || 0;
  const activeProxies = (db.prepare("SELECT count(*) as c FROM proxies WHERE active = 1 AND (cooldown_until IS NULL OR cooldown_until <= ?)").get(new Date().toISOString()) as { c: number }).c;
  const activeClients = (db.prepare("SELECT count(*) as c FROM api_clients WHERE active = 1").get() as { c: number }).c;
  const totalQueries = (db.prepare("SELECT count(*) as c FROM discovery_queries WHERE active = 1").get() as { c: number }).c;
  const deletedAuditCount = (db.prepare("SELECT count(*) as c FROM deleted_streams_log").get() as { c: number })?.c || 0;
  const scrapingSkills = getScrapingSkillsStatus();
  const activeSkillsCount = scrapingSkills.filter((s) => s.status === "active" || s.status === "ready").length;

  let lastHealthCheckAt: string | null = null;
  let lastHealthSummary: any = null;
  try {
    const hsRow = db.prepare("SELECT value, updated_at FROM engine_settings WHERE key = 'last_health_summary'").get() as
      | { value?: string; updated_at?: string }
      | undefined;
    if (hsRow?.value) {
      lastHealthSummary = safeJsonParse(hsRow.value);
      lastHealthCheckAt = lastHealthSummary?.updatedAt || hsRow.updated_at || null;
    }
  } catch {}
  const activeAndQuarantined = Math.max(1, (active || 0) + (quarantined || 0));
  const computedHealthScore =
    typeof lastHealthSummary?.healthScore === "number"
      ? lastHealthSummary.healthScore
      : Math.round(((active || 0) / activeAndQuarantined) * 100);

  const logs = db.prepare("SELECT * FROM scraper_logs ORDER BY id DESC LIMIT 50").all().map((r: any) => ({
    ...r,
    meta: typeof r.meta === "string" ? safeJsonParse(r.meta) : r.meta
  }));

  const metrics = db.prepare("SELECT * FROM engine_metrics ORDER BY ts DESC LIMIT 20").all();
  const topSources = db.prepare("SELECT domain, source_name, score, success_count, ban_count, timeout_count, dead_count, cooldown_until, last_outcome FROM source_reliability ORDER BY score DESC, success_count DESC LIMIT 12").all();

  return {
    streams: {
      total,
      active,
      pending,
      quarantined,
      dead,
      fhd,
      hd,
      sd,
      liveTvActive,
      newsCount,
      programCount,
      comedyProgramCount,
      vodTotal: vodBreakdown.vodTotal || 0,
      vodMovies: vodBreakdown.vodMovies || 0,
      vodSeries: vodBreakdown.vodSeries || 0,
      vodFhd: vodBreakdown.vodFhd || 0,
      vodYesilcam: vodBreakdown.vodYesilcam || 0,
      vodTurkSinema: vodBreakdown.vodTurkSinema || 0,
      vodForeignSeries: vodBreakdown.vodForeignSeries || 0,
      vodYerliPlatforms: vodBreakdown.vodYerliPlatforms || 0,
      vodYabanciPlatforms: vodBreakdown.vodYabanciPlatforms || 0,
      vodDublaj: vodBreakdown.vodDublaj || 0,
      vodAltyazili: vodBreakdown.vodAltyazili || 0,
      excludedCount: (quarantined || 0) + (dead || 0),
      deletedAuditCount,
      breakdownNote: {
        archiveCount: excludedStats.archiveCount || 0,
        githubIptvCount: excludedStats.githubIptvCount || 0,
        embedAudioCount: excludedStats.embedAudioCount || 0,
      },
    },
    engine: {
      queuedJobs,
      runningJobs,
      doneJobs,
      skippedJobs,
      deadJobs,
      activeProxies,
      activeSkillsCount,
      scrapingSkills,
      activeClients,
      totalQueries,
      journalMode: getJournalMode(),
      sourceReliability: topSources,
      healthScore: computedHealthScore,
      lastHealthCheckAt,
      lastHealthSummary,
    },
    logs,
    metrics,
    lastChecked: new Date().toISOString(),
  };
}

export function listStreamsFiltered(opts: {
  q?: string;
  status?: string;
  tier?: string;
  type?: string;
  onlyTurkish?: boolean;
  onlyUnknown?: boolean;
  onlyM3u?: boolean;
  onlyLiveTv?: boolean;
  onlyNews?: boolean;
  onlyVod?: boolean;
  onlyQuarantined?: boolean;
  excludeForeign?: boolean;
  limit?: number;
  offset?: number;
}) {
  const db = getRawDb();
  let sql = `SELECT id, title, type, category, stream_url, poster_image_url, resolution, quality_tier, bitrate_kbps, response_ms, status, failure_count, source, source_website, priority, geo_country, audio_lang, platform_brand, origin_scope, media_kind, iptv_group, release_year, broadcaster, season_number, episode_number, last_checked_at, failover_group, custom_headers, quarantine_reason FROM autonomous_streams WHERE 1=1`;
  const params: any[] = [];

  if (opts.q) {
    sql += ` AND (title LIKE ? OR stream_url LIKE ? OR category LIKE ? OR source LIKE ?)`;
    const pattern = `%${opts.q}%`;
    params.push(pattern, pattern, pattern, pattern);
  }

  if (opts.onlyQuarantined) {
    sql += ` AND status = 'quarantined'`;
  } else if (opts.status) {
    sql += ` AND status = ?`;
    params.push(opts.status);
  } else {
    // Normal listings hide quarantined/dead/inactive streams so users don't see broken links
    sql += ` AND status NOT IN ('quarantined', 'inactive', 'dead')`;
  }

  if (opts.tier) {
    sql += ` AND quality_tier = ?`;
    params.push(opts.tier.toUpperCase());
  }

  if (opts.type) {
    sql += ` AND type = ?`;
    params.push(opts.type);
  }

  if (opts.onlyTurkish) {
    sql += ` AND (geo_country = 'TR' OR title LIKE '%TRT%' OR title LIKE '%ATV%' OR title LIKE '%KANAL D%' OR title LIKE '%STAR TV%' OR title LIKE '%SHOW TV%' OR title LIKE '%TV8%' OR title LIKE '%SÖZCÜ%' OR title LIKE '%HALK TV%' OR title LIKE '%TELE1%' OR title LIKE '%NTV%' OR title LIKE '%HABERTÜRK%' OR title LIKE '%CNN TÜRK%' OR stream_url LIKE '%trt%' OR stream_url LIKE '%duhnet%' OR stream_url LIKE '%turknet%')`;
  }

  if (opts.onlyM3u) {
    sql += ` AND (source LIKE '%M3U%' OR source LIKE '%toplu%' OR source LIKE '%iptv%' OR source_website LIKE '%.m3u%' OR title LIKE '%M3U%' OR title LIKE '%IPTV%' OR stream_url LIKE '%.m3u%')`;
  }

  if (opts.onlyNews) {
    sql += ` AND (${PURE_NEWS_SQL_CONDITION})`;
  } else if (opts.onlyLiveTv) {
    sql += ` AND (${PURE_LIVE_TV_SQL_CONDITION})`;
  }
  if (opts.excludeForeign) {
    sql += ` AND upper(trim(coalesce(geo_country, ''))) IN ('', 'TR', 'UNKNOWN')`;
  }

  if (opts.onlyVod) {
    sql += ` AND (${PURE_VOD_SQL_CONDITION})`;
  }

  if (opts.onlyUnknown) {
    sql += ` AND (title = 'Bilinmeyen' OR title = 'BILINMEYEN' OR title LIKE '%unknown%' OR title LIKE '%untitled%') AND title NOT LIKE '%.m3u%' AND title NOT LIKE '%github.com%' AND category NOT IN ('Canlı TV', 'Canli TV', 'Ulusal', 'Haber', 'Spor', 'Sinema', 'Sinema Kanalları', 'Yabancı Sinema', 'Dizi', 'Çocuk', 'Belgesel', 'Müzik')`;
  }

  sql += ` ORDER BY priority DESC, updated_at DESC LIMIT ? OFFSET ?`;
  params.push(opts.limit ?? 300, opts.offset ?? 0);

  const rows = db.prepare(sql).all(...params) as any[];
  return rows.map((r) => ({
    ...r,
    custom_headers: typeof r.custom_headers === "string" ? safeJsonParse(r.custom_headers) : r.custom_headers,
  }));
}

export function quarantineStream(id: string, reason: string) {
  const db = getRawDb();
  const now = new Date().toISOString();
  db.prepare(`
    UPDATE autonomous_streams
    SET status = 'quarantined',
        quarantine_reason = ?,
        quarantined_at = COALESCE(quarantined_at, ?),
        first_failed_at = COALESCE(first_failed_at, ?),
        failure_count = failure_count + 1,
        is_active = 0,
        last_checked_at = ?,
        updated_at = ?
    WHERE id = ?
  `).run(reason || "URL doğrulanamadı / Oynatma hatası", now, now, now, now, id);

  try {
    db.prepare("INSERT INTO scraper_logs (level, phase, message, meta) VALUES (?, ?, ?, ?)").run("warn", "quarantine", `Akış karantinaya alındı [${id}]: ${reason}`, JSON.stringify({ id, reason }));
  } catch {}
  return { success: true };
}

export function quarantineFailoverGroup(failoverGroup: string, reason: string): number {
  if (!failoverGroup) return 0;
  const db = getRawDb();
  const now = new Date().toISOString();
  const info = db.prepare(`
    UPDATE autonomous_streams
    SET status = 'quarantined',
        quarantine_reason = ?,
        quarantined_at = COALESCE(quarantined_at, ?),
        first_failed_at = COALESCE(first_failed_at, ?),
        is_active = 0,
        last_checked_at = ?,
        updated_at = ?
    WHERE failover_group = ? AND status = 'active'
  `).run(reason, now, now, now, now, failoverGroup);
  return Number(info.changes || 0);
}

export function normalizeFailoverGroup(title: string, type?: string): string {
  const raw = stripBroadcasterAndShowNoise(title || "").trim() || (title || "").trim();
  const lower = raw.toLowerCase();
  const baseNorm = lower
    .replace(/&[a-z]+;/g, " ")
    .replace(/\b(hd|fhd|uhd|4k|sd|tv|canli|canlı|izle|1080p|720p|480p|türkçe|turkce|dublaj|altyazili|altyazılı|engelsiz|program|yeni|bölümü)\b/g, " ")
    .replace(/\b\d+\.?\s*sezon\b/gi, " ")
    .replace(/\b\d+\.?\s*b[oö]l[uü]m\b/gi, " ")
    .replace(/\bs\d{1,2}\s*e\d{1,3}\b/gi, " ")
    .replace(/\(\s*(?:19|20)\d{2}\s*\)/g, " ")
    .replace(/[^a-z0-9ğüşıöç]+/g, "")
    .trim();

  if (type === "series" || type === "program" || /\b(s\d+e\d+|sezon|b[oö]l[uü]m)\b/i.test(lower)) {
    const se = lower.match(/\bs(\d{1,2})\s*e(\d{1,3})\b/i);
    if (se) {
      return `${baseNorm || "series"}_s${se[1].padStart(2, "0")}e${se[2].padStart(2, "0")}`;
    }
    const trSe = lower.match(/(\d{1,2})\.?\s*sezon[^0-9]{0,12}(\d{1,3})\.?\s*b[oö]l[uü]m/i);
    if (trSe) {
      return `${baseNorm || "series"}_s${trSe[1].padStart(2, "0")}e${trSe[2].padStart(2, "0")}`;
    }
    const trEp = lower.match(/(\d{1,3})\.?\s*b[oö]l[uü]m/i);
    if (trEp) {
      return `${baseNorm || "series"}_s01e${trEp[1].padStart(2, "0")}`;
    }
  }
  return baseNorm || "stream";
}

export function restoreQuarantineStream(id: string, newUrl?: string) {
  const db = getRawDb();
  const now = new Date().toISOString();
  if (newUrl) {
    db.prepare(`
      UPDATE autonomous_streams
      SET status = 'active',
          stream_url = ?,
          quarantine_reason = NULL,
          quarantined_at = NULL,
          first_failed_at = NULL,
          failure_count = 0,
          is_active = 1,
          last_checked_at = ?,
          updated_at = ?
      WHERE id = ?
    `).run(newUrl, now, now, id);
  } else {
    db.prepare(`
      UPDATE autonomous_streams
      SET status = 'active',
          quarantine_reason = NULL,
          quarantined_at = NULL,
          first_failed_at = NULL,
          failure_count = 0,
          is_active = 1,
          last_checked_at = ?,
          updated_at = ?
      WHERE id = ?
    `).run(now, now, id);
  }

  try {
    db.prepare("INSERT INTO scraper_logs (level, phase, message, meta) VALUES (?, ?, ?, ?)").run("info", "quarantine", `Akış karantinadan çıkarıldı [${id}]`, JSON.stringify({ id, newUrl }));
  } catch {}
  return { success: true };
}

export function extractDomainHost(rawUrlOrDomain: string): string {
  if (!rawUrlOrDomain) return "unknown";
  const trimmed = rawUrlOrDomain.trim().toLowerCase();
  try {
    const parsed = trimmed.includes("://") ? new URL(trimmed) : new URL(`https://${trimmed}`);
    return parsed.hostname.replace(/^www\./, "") || "unknown";
  } catch {
    return trimmed.replace(/^www\./, "").split("/")[0] || "unknown";
  }
}

export function recordDomainOutcome(
  urlOrDomain: string,
  outcome: "success" | "ban" | "timeout" | "dead" | "fail",
  opts: { retryAfterSec?: number; cooldownSec?: number; sourceName?: string } = {}
): { domain: string; score: number; cooldownUntil: string | null } {
  const domain = extractDomainHost(urlOrDomain);
  if (domain === "unknown") return { domain, score: 75, cooldownUntil: null };
  const db = getRawDb();
  const now = Date.now();
  const nowIso = new Date(now).toISOString();

  const existing = db
    .prepare("SELECT score, success_count, ban_count, timeout_count, dead_count, cooldown_until FROM source_reliability WHERE domain = ?")
    .get(domain) as
    | { score: number; success_count: number; ban_count: number; timeout_count: number; dead_count: number; cooldown_until: string | null }
    | undefined;

  const prevScore = existing?.score ?? 75;
  const targetWeight =
    outcome === "success" ? 100 : outcome === "timeout" ? 30 : outcome === "fail" ? 25 : outcome === "ban" ? 5 : 0;
  // Recency-weighted EMA: recent outcomes shift score noticeably without erratic single-blip swings
  const alpha = outcome === "success" ? 0.18 : outcome === "ban" ? 0.25 : 0.15;
  const nextScore = Math.max(0, Math.min(100, Math.round((prevScore * (1 - alpha) + targetWeight * alpha) * 10) / 10));

  let cooldownUntil: string | null = existing?.cooldown_until ?? null;
  if (outcome === "success") {
    cooldownUntil = null;
  } else if (opts.retryAfterSec && opts.retryAfterSec > 0) {
    const bounded = Math.min(3600, Math.max(5, opts.retryAfterSec));
    cooldownUntil = new Date(now + bounded * 1000).toISOString();
  } else if (opts.cooldownSec && opts.cooldownSec > 0) {
    cooldownUntil = new Date(now + opts.cooldownSec * 1000).toISOString();
  } else if (outcome === "ban") {
    const consecutiveBans = (existing?.ban_count ?? 0) % 4;
    const backoffSec = Math.min(1800, 60 * Math.pow(2, consecutiveBans));
    cooldownUntil = new Date(now + backoffSec * 1000).toISOString();
  }

  const sInc = outcome === "success" ? 1 : 0;
  const bInc = outcome === "ban" ? 1 : 0;
  const tInc = outcome === "timeout" || outcome === "fail" ? 1 : 0;
  const dInc = outcome === "dead" ? 1 : 0;

  db.prepare(`
    INSERT INTO source_reliability (domain, source_name, success_count, ban_count, timeout_count, dead_count, score, cooldown_until, retry_after_until, last_outcome, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(domain) DO UPDATE SET
      source_name = COALESCE(excluded.source_name, source_reliability.source_name),
      success_count = source_reliability.success_count + excluded.success_count,
      ban_count = source_reliability.ban_count + excluded.ban_count,
      timeout_count = source_reliability.timeout_count + excluded.timeout_count,
      dead_count = source_reliability.dead_count + excluded.dead_count,
      score = excluded.score,
      cooldown_until = excluded.cooldown_until,
      retry_after_until = COALESCE(excluded.retry_after_until, source_reliability.retry_after_until),
      last_outcome = excluded.last_outcome,
      updated_at = excluded.updated_at
  `).run(
    domain,
    opts.sourceName || null,
    sInc,
    bInc,
    tInc,
    dInc,
    nextScore,
    cooldownUntil,
    opts.retryAfterSec ? cooldownUntil : null,
    outcome,
    nowIso
  );

  return { domain, score: nextScore, cooldownUntil };
}

export function getDomainScore(urlOrDomain: string): number {
  const domain = extractDomainHost(urlOrDomain);
  if (domain === "unknown") return 75;
  try {
    const db = getRawDb();
    const row = db.prepare("SELECT score FROM source_reliability WHERE domain = ?").get(domain) as { score: number } | undefined;
    return row?.score ?? 75;
  } catch {
    return 75;
  }
}

export function isDomainCooledDown(urlOrDomain: string): { cooledDown: boolean; until?: string; waitMs?: number } {
  const domain = extractDomainHost(urlOrDomain);
  if (domain === "unknown") return { cooledDown: false };
  try {
    const db = getRawDb();
    const row = db
      .prepare("SELECT cooldown_until FROM source_reliability WHERE domain = ?")
      .get(domain) as { cooldown_until?: string | null } | undefined;
    if (!row?.cooldown_until) return { cooledDown: false };
    const waitMs = new Date(row.cooldown_until).getTime() - Date.now();
    if (waitMs > 0) {
      return { cooledDown: true, until: row.cooldown_until, waitMs };
    }
    return { cooledDown: false };
  } catch {
    return { cooledDown: false };
  }
}

export function getSourceReliabilitySnapshot(limit = 30) {
  const db = getRawDb();
  return db
    .prepare(
      `SELECT domain, source_name, success_count, ban_count, timeout_count, dead_count, score, cooldown_until, last_outcome, updated_at
       FROM source_reliability
       ORDER BY score DESC, success_count DESC
       LIMIT ?`
    )
    .all(limit);
}

export function enqueueCrawlJobs(
  items: Array<{ url: string; referer?: string | null; depth?: number; idPrefix?: string }>
): number {
  if (!items.length) return 0;
  const db = getRawDb();
  const nowIso = new Date().toISOString();
  const recentDoneIso = new Date(Date.now() - 2 * 3600 * 1000).toISOString();
  const recentDeadIso = new Date(Date.now() - 24 * 3600 * 1000).toISOString();

  const deduped = new Map<string, { url: string; referer: string | null; depth: number; idPrefix: string }>();
  for (const it of items) {
    const u = (it.url || "").trim();
    if (!/^https?:\/\//i.test(u)) continue;
    if (isBlockedMediaDomainOrUrl(u, undefined, undefined, undefined)) continue;
    if (!deduped.has(u)) {
      deduped.set(u, {
        url: u,
        referer: it.referer ?? null,
        depth: it.depth ?? 0,
        idPrefix: it.idPrefix || "job",
      });
    }
  }
  if (!deduped.size) return 0;

  let inserted = 0;
  const checkRecentStmt = db.prepare(
    `SELECT 1 FROM crawl_jobs
     WHERE url = ?
       AND (
         status IN ('queued', 'running')
         OR (status IN ('done', 'skipped') AND COALESCE(finished_at, created_at) >= ?)
         OR (status IN ('dead', 'failed') AND COALESCE(finished_at, created_at) >= ?)
       )
     LIMIT 1`
  );
  const insertStmt = db.prepare(
    `INSERT OR IGNORE INTO crawl_jobs (id, url, referer, depth, status, attempts, created_at)
     VALUES (?, ?, ?, ?, 'queued', 0, ?)`
  );

  withTransaction(db, () => {
    for (const item of deduped.values()) {
      const skip = checkRecentStmt.get(item.url, recentDoneIso, recentDeadIso);
      if (skip) continue;
      const info = insertStmt.run(
        `${item.idPrefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        item.url,
        item.referer,
        item.depth,
        nowIso
      );
      inserted += Number(info.changes || 0);
    }
  });
  return inserted;
}

export function computeDynamicBatchSize(kind: "worker" | "vod" | "health" | "pending", concurrency = 6): number {
  const db = getRawDb();
  const getSettingNum = (key: string, fallback: number): number => {
    try {
      const row = db.prepare("SELECT value FROM engine_settings WHERE key = ?").get(key) as { value?: string } | undefined;
      const n = Number(row?.value);
      return Number.isFinite(n) && n > 0 ? n : fallback;
    } catch {
      return fallback;
    }
  };

  if (kind === "worker") {
    const queued = (db.prepare("SELECT count(*) as c FROM crawl_jobs WHERE status = 'queued'").get() as { c: number }).c;
    const minB = getSettingNum("worker_batch_min", 6);
    const maxB = Math.min(concurrency * 4, getSettingNum("worker_batch_max", 24));
    if (queued <= 10) return Math.min(minB, Math.max(4, queued || minB));
    if (queued <= 50) return Math.min(maxB, Math.max(minB, concurrency * 2));
    if (queued <= 250) return Math.min(maxB, Math.max(minB, concurrency * 3));
    return maxB;
  }

  if (kind === "vod") {
    const queuedVod = (
      db
        .prepare(
          `SELECT count(*) as c FROM crawl_jobs
           WHERE status = 'queued'
             AND (url LIKE '%dizi%' OR url LIKE '%film%' OR url LIKE '%izle%' OR url LIKE '%ddizi%' OR url LIKE '%trdiziizle%' OR url LIKE '%puhutv%' OR url LIKE '%tvplus%' OR url LIKE '%fullhdfilmizlesene%' OR url LIKE '%infilmizle%' OR url LIKE '%filmmakinesi%' OR url LIKE '%dizipal%')`
        )
        .get() as { c: number }
    ).c;
    const maxVod = Math.min(concurrency * 4, getSettingNum("vod_batch_max", 20));
    if (queuedVod <= 12) return 8;
    if (queuedVod <= 100) return Math.min(maxVod, 14);
    return maxVod;
  }

  if (kind === "pending") {
    const pendingCount = (db.prepare("SELECT count(*) as c FROM autonomous_streams WHERE status = 'pending'").get() as { c: number }).c;
    if (pendingCount <= 20) return Math.max(10, pendingCount);
    if (pendingCount <= 500) return 36;
    return getSettingNum("pending_batch_max", 60);
  }

  const totalActive = (db.prepare("SELECT count(*) as c FROM autonomous_streams WHERE status IN ('active', 'quarantined')").get() as { c: number }).c;
  if (totalActive <= 200) return 24;
  if (totalActive <= 2000) return 48;
  return getSettingNum("health_batch_max", 72);
}

const RETRY_BACKOFF_SECONDS = [60, 300, 1800]; // 1m, 5m, 30m (max 3 re-queues)

export function scheduleJobRetryOrDead(opts: {
  id: string;
  httpStatus?: number | null;
  error: string;
  errorKind?: string | null;
  retryAfterSec?: number | null;
}): { finalStatus: "queued" | "dead"; nextRetryAt: string | null; attempts: number } {
  const db = getRawDb();
  const nowIso = new Date().toISOString();
  const row = db.prepare("SELECT attempts FROM crawl_jobs WHERE id = ?").get(opts.id) as { attempts?: number } | undefined;
  const attempts = Number(row?.attempts ?? 1);
  const status = opts.httpStatus ?? 0;
  const isPermanent = status === 404 || status === 410 || opts.errorKind === "permanent";

  // Initial try = 1; up to 3 re-queues (1m, 5m, 30m) -> 4th attempt failing marks dead
  if (isPermanent || attempts >= 4) {
    db.prepare(
      `UPDATE crawl_jobs
       SET status = 'dead',
           error = ?,
           error_kind = ?,
           locked_at = NULL,
           next_retry_at = NULL,
           finished_at = ?
       WHERE id = ?`
    ).run(
      opts.error.slice(0, 400),
      isPermanent ? "permanent_http" : opts.errorKind || "max_attempts",
      nowIso,
      opts.id
    );
    return { finalStatus: "dead", nextRetryAt: null, attempts };
  }

  const baseDelaySec = RETRY_BACKOFF_SECONDS[Math.max(0, Math.min(attempts - 1, RETRY_BACKOFF_SECONDS.length - 1))];
  const delaySec = Math.max(baseDelaySec, Math.min(3600, opts.retryAfterSec || 0));
  const nextRetryAt = new Date(Date.now() + delaySec * 1000).toISOString();

  db.prepare(
    `UPDATE crawl_jobs
     SET status = 'queued',
         error = ?,
         error_kind = ?,
         locked_at = NULL,
         next_retry_at = ?,
         finished_at = NULL
     WHERE id = ?`
  ).run(opts.error.slice(0, 400), opts.errorKind || "transient", nextRetryAt, opts.id);

  return { finalStatus: "queued", nextRetryAt, attempts };
}

export function deleteStream(id: string) {
  const db = getRawDb();
  db.prepare(`DELETE FROM autonomous_streams WHERE id = ?`).run(id);
  try {
    db.prepare("INSERT INTO scraper_logs (level, phase, message, meta) VALUES (?, ?, ?, ?)").run("info", "cleanup", `Akış kalıcı olarak silindi [${id}]`, JSON.stringify({ id }));
  } catch {}
  return { success: true };
}

export function autoDeleteDeadStream(opts: {
  id: string;
  reason: string;
  classification: "kesin_olu" | "supheli";
  httpStatus?: number | null;
}) {
  const db = getRawDb();
  const row = db
    .prepare("SELECT id, title, type, category, stream_url FROM autonomous_streams WHERE id = ? LIMIT 1")
    .get(opts.id) as { id: string; title: string; type?: string; category?: string; stream_url: string } | undefined;

  if (!row) return { deleted: false, quarantined: false };

  const nowIso = new Date().toISOString();
  const nextStatus = opts.classification === "kesin_olu" ? "inactive" : "quarantined";
  const safeReason = `${opts.reason} [Nomos Kalkanı: Silinmeden korundu]`;
  withTransaction(db, () => {
    db.prepare(
      `UPDATE autonomous_streams
       SET status = ?,
           is_active = 0,
           quarantine_reason = ?,
           updated_at = ?
       WHERE id = ?`
    ).run(nextStatus, safeReason, nowIso, row.id);

    db.prepare(
      "INSERT INTO scraper_logs (level, phase, message, meta, created_at) VALUES (?, ?, ?, ?, ?)"
    ).run(
      "info",
      "nomos_guard",
      `Otomatik silme engellendi (Nomos Kalkanı) — ${nextStatus} yapıldı [${opts.classification}]: ${row.title} (${opts.reason})`,
      JSON.stringify({
        streamId: row.id,
        streamUrl: row.stream_url,
        classification: opts.classification,
        httpStatus: opts.httpStatus ?? null,
        reason: safeReason,
        preserved: true,
        updatedAt: nowIso,
      }),
      nowIso
    );
  });

  return { deleted: false, quarantined: true, title: row.title, streamUrl: row.stream_url };
}

export function updateStreamItem(data: { id: string; priority?: number; status?: string; remove?: boolean }) {
  const db = getRawDb();
  if (data.remove) {
    db.prepare("DELETE FROM autonomous_streams WHERE id = ?").run(data.id);
    return { ok: true };
  }

  const updates: string[] = [];
  const params: any[] = [];

  if (data.priority !== undefined) {
    updates.push("priority = ?");
    params.push(data.priority);
  }

  if (data.status) {
    updates.push("status = ?");
    updates.push("is_active = ?");
    params.push(data.status, data.status === "active" ? 1 : 0);
  }

  updates.push("updated_at = ?");
  params.push(new Date().toISOString());

  params.push(data.id);
  db.prepare(`UPDATE autonomous_streams SET ${updates.join(", ")} WHERE id = ?`).run(...params);
  return { ok: true };
}

export function getResourcesData() {
  const db = getRawDb();
  const proxies = db.prepare("SELECT * FROM proxies ORDER BY created_at DESC").all();
  const clients = db.prepare("SELECT id, name, key_prefix, ip_whitelist, rate_limit_per_min, active, request_count, last_used_at, created_at FROM api_clients ORDER BY created_at DESC").all().map((c: any) => ({
    ...c,
    ip_whitelist: typeof c.ip_whitelist === "string" ? safeJsonParse(c.ip_whitelist) : c.ip_whitelist,
  }));
  const webhooks = db.prepare("SELECT * FROM webhooks ORDER BY created_at DESC").all().map((w: any) => ({
    ...w,
    events: typeof w.events === "string" ? safeJsonParse(w.events) : w.events,
  }));
  const epg = db.prepare("SELECT * FROM epg_sources ORDER BY created_at DESC").all();
  const queries = db.prepare("SELECT id, engine, query, active, hit_count, last_run_at FROM discovery_queries ORDER BY active DESC, hit_count DESC LIMIT 200").all();
  const scrapingSkills = getScrapingSkillsStatus();

  return {
    proxies,
    scrapingSkills,
    clients,
    webhooks,
    epg,
    queries,
    captchaReady: !!process.env.CAPTCHA_API_KEY,
  };
}

// ----------------------------------------------------
// Supabase-Compatible Query Builder Facade
// Allows all scraper and API files to work without rewriting their internals
// ----------------------------------------------------

class QueryBuilder {
  private table: string;
  private selectCols: string = "*";
  private whereClauses: string[] = [];
  private whereParams: any[] = [];
  private orderClause: string = "";
  private limitCount?: number;
  private offsetCount?: number;
  private isSingle: boolean = false;
  private isMaybeSingle: boolean = false;
  private mutationType?: "insert" | "update" | "delete" | "upsert";
  private mutationData?: any;
  private upsertOptions?: { onConflict?: string };

  constructor(table: string) {
    this.table = table;
  }

  select(columns: string = "*") {
    this.selectCols = columns;
    return this;
  }

  eq(column: string, value: any) {
    this.whereClauses.push(`${column} = ?`);
    this.whereParams.push(value === true ? 1 : value === false ? 0 : value);
    return this;
  }

  neq(column: string, value: any) {
    this.whereClauses.push(`${column} != ?`);
    this.whereParams.push(value === true ? 1 : value === false ? 0 : value);
    return this;
  }

  in(column: string, values: any[]) {
    if (!values || values.length === 0) {
      this.whereClauses.push("1=0");
      return this;
    }
    const placeholders = values.map(() => "?").join(", ");
    this.whereClauses.push(`${column} IN (${placeholders})`);
    this.whereParams.push(...values);
    return this;
  }

  ilike(column: string, pattern: string) {
    this.whereClauses.push(`${column} LIKE ?`);
    this.whereParams.push(pattern);
    return this;
  }

  gte(column: string, value: any) {
    this.whereClauses.push(`${column} >= ?`);
    this.whereParams.push(value);
    return this;
  }

  lte(column: string, value: any) {
    this.whereClauses.push(`${column} <= ?`);
    this.whereParams.push(value);
    return this;
  }

  or(expr: string) {
    // simplified handler for simple OR clauses
    if (expr.includes("status.in")) {
      this.whereClauses.push(`(status IN ('queued', 'running'))`);
    } else {
      this.whereClauses.push(`(${expr})`);
    }
    return this;
  }

  order(column: string, opts?: { ascending?: boolean; nullsFirst?: boolean }) {
    const dir = opts?.ascending === false ? "DESC" : "ASC";
    const nulls = opts?.nullsFirst ? `NULLS FIRST` : "";
    this.orderClause = `ORDER BY ${column} ${dir} ${nulls}`.trim();
    return this;
  }

  not(column: string, operator: string, value: any) {
    if (operator === "like") {
      this.whereClauses.push(`${column} NOT LIKE ?`);
      this.whereParams.push(value);
    } else {
      this.whereClauses.push(`${column} != ?`);
      this.whereParams.push(value);
    }
    return this;
  }

  limit(n: number) {
    this.limitCount = n;
    return this;
  }

  range(from: number, to: number) {
    this.offsetCount = from;
    this.limitCount = Math.max(1, to - from + 1);
    return this;
  }

  single() {
    this.isSingle = true;
    this.limitCount = 1;
    return this;
  }

  maybeSingle() {
    this.isMaybeSingle = true;
    this.limitCount = 1;
    return this;
  }

  insert(data: any | any[]) {
    this.mutationType = "insert";
    this.mutationData = Array.isArray(data) ? data : [data];
    return this;
  }

  upsert(data: any | any[], opts?: { onConflict?: string }) {
    this.mutationType = "upsert";
    this.mutationData = Array.isArray(data) ? data : [data];
    this.upsertOptions = opts;
    return this;
  }

  update(patch: any) {
    this.mutationType = "update";
    this.mutationData = patch;
    return this;
  }

  delete() {
    this.mutationType = "delete";
    return this;
  }

  // Promise resolution
  then<TResult1 = any, TResult2 = never>(
    onfulfilled?: ((value: { data: any; error: any }) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: any) => TResult2 | PromiseLike<TResult2>) | null
  ): Promise<TResult1 | TResult2> {
    const p = this.execute();
    return p.then(onfulfilled, onrejected);
  }

  private async execute(retriedAfterHeal = false): Promise<{ data: any; error: any }> {
    try {
      const db = getRawDb();

      if (this.mutationType === "insert" || this.mutationType === "upsert") {
        const rawRows = this.mutationData || [];
        if (rawRows.length === 0) return { data: [], error: null };

        const now = new Date().toISOString();
        const rows = rawRows.map((raw: any) => {
          const row = { ...raw };

          if (
            this.table !== "engine_settings" &&
            this.table !== "feed_cache" &&
            this.table !== "api_rate_buckets" &&
            this.table !== "epg_programs"
          ) {
            if (row.created_at === undefined || row.created_at === null) {
              row.created_at = now;
            }
          }

          if (
            (this.table === "autonomous_streams" || this.table === "engine_settings") &&
            (row.updated_at === undefined || row.updated_at === null)
          ) {
            row.updated_at = now;
          }

          if (row.id === undefined || row.id === null) {
            if (
              this.table !== "scraper_logs" &&
              this.table !== "engine_settings" &&
              this.table !== "feed_cache" &&
              this.table !== "api_rate_buckets"
            ) {
              row.id = crypto.randomUUID();
            }
          }

          if (this.table === "autonomous_streams") {
            if (row.type === undefined || row.type === null) row.type = "live_tv";
            if (row.status === undefined || row.status === null) row.status = "active";
            if (row.failure_count === undefined || row.failure_count === null) row.failure_count = 0;
            if (row.priority === undefined || row.priority === null) row.priority = 0;
            if (row.is_active === undefined || row.is_active === null) row.is_active = 1;
            if (row.custom_headers === undefined || row.custom_headers === null) row.custom_headers = "{}";
            if (row.variants === undefined || row.variants === null) row.variants = "[]";
          } else if (this.table === "crawl_jobs") {
            if (row.depth === undefined || row.depth === null) row.depth = 0;
            if (row.status === undefined || row.status === null) row.status = "queued";
            if (row.attempts === undefined || row.attempts === null) row.attempts = 0;
          } else if (this.table === "engine_metrics") {
            if (row.ts === undefined || row.ts === null) row.ts = now;
            if (row.requests === undefined || row.requests === null) row.requests = 0;
            if (row.success === undefined || row.success === null) row.success = 0;
            if (row.failed === undefined || row.failed === null) row.failed = 0;
            if (row.banned === undefined || row.banned === null) row.banned = 0;
            if (row.timeouts === undefined || row.timeouts === null) row.timeouts = 0;
            if (row.avg_ms === undefined || row.avg_ms === null) row.avg_ms = 0;
            if (row.found === undefined || row.found === null) row.found = 0;
          } else if (this.table === "discovery_queries") {
            if (row.engine === undefined || row.engine === null) row.engine = "duckduckgo";
            if (row.active === undefined || row.active === null) row.active = 1;
            if (row.hit_count === undefined || row.hit_count === null) row.hit_count = 0;
          } else if (this.table === "scraper_logs") {
            if (row.level === undefined || row.level === null) row.level = "info";
            if (row.meta === undefined || row.meta === null) row.meta = "{}";
          } else if (this.table === "proxies") {
            if (row.active === undefined || row.active === null) row.active = 1;
            if (row.success_count === undefined || row.success_count === null) row.success_count = 0;
            if (row.fail_count === undefined || row.fail_count === null) row.fail_count = 0;
            if (row.ban_count === undefined || row.ban_count === null) row.ban_count = 0;
          }

          return row;
        });

        const allKeys = Array.from(new Set(rows.flatMap((r: any) => Object.keys(r)))) as string[];
        const placeholders = allKeys.map(() => "?").join(", ");

        let conflictClause = "";
        if (this.mutationType === "upsert") {
          if (this.upsertOptions?.onConflict) {
            const updateCols = allKeys.filter(
              (k) => k !== this.upsertOptions?.onConflict && k !== "id" && k !== "created_at"
            );
            if (updateCols.length > 0) {
              conflictClause = `ON CONFLICT(${this.upsertOptions.onConflict}) DO UPDATE SET ${updateCols
                .map((k) => `${k}=excluded.${k}`)
                .join(", ")}`;
            } else {
              conflictClause = `ON CONFLICT(${this.upsertOptions.onConflict}) DO NOTHING`;
            }
          } else {
            conflictClause = "OR REPLACE";
          }
        }

        const sql = `INSERT ${conflictClause === "OR REPLACE" ? "OR REPLACE" : ""} INTO ${this.table} (${allKeys.join(", ")}) VALUES (${placeholders}) ${conflictClause.startsWith("ON CONFLICT") ? conflictClause : ""}`;
        const stmt = db.prepare(sql);

        withTransaction(db, () => {
          for (const row of rows as any[]) {
            const values = allKeys.map((k) => {
              const v = (row as any)[k];
              if (v === undefined || v === null) return null;
              if (typeof v === "object") return JSON.stringify(v);
              if (typeof v === "boolean") return v ? 1 : 0;
              return v;
            });
            stmt.run(...values);
          }
        });

        const returnData = (this.selectCols && this.selectCols !== "*")
          ? rows.map((r: any) => {
              const cols = this.selectCols.split(",").map((c) => c.trim());
              const projected: any = {};
              for (const c of cols) projected[c] = (r as any)[c];
              return projected;
            })
          : rows;

        return { data: returnData, error: null };
      }

      if (this.mutationType === "update") {
        const rawPatch = this.mutationData || {};
        const patch = { ...rawPatch };

        if (this.table === "autonomous_streams" && patch.updated_at === undefined) {
          patch.updated_at = new Date().toISOString();
        }

        const keys = Object.keys(patch).filter((k) => patch[k] !== undefined);
        if (keys.length === 0) return { data: null, error: null };

        const setClauses = keys.map((k) => `${k} = ?`).join(", ");
        const setValues = keys.map((k) => {
          const v = patch[k];
          if (v === null) return null;
          if (typeof v === "object") return JSON.stringify(v);
          if (typeof v === "boolean") return v ? 1 : 0;
          return v;
        });

        let sql = `UPDATE ${this.table} SET ${setClauses}`;
        if (this.whereClauses.length > 0) {
          sql += ` WHERE ${this.whereClauses.join(" AND ")}`;
        }

        db.prepare(sql).run(...setValues, ...this.whereParams);
        return { data: patch, error: null };
      }

      if (this.mutationType === "delete") {
        let sql = `DELETE FROM ${this.table}`;
        if (this.whereClauses.length > 0) {
          sql += ` WHERE ${this.whereClauses.join(" AND ")}`;
        }
        db.prepare(sql).run(...this.whereParams);
        return { data: true, error: null };
      }

      // SELECT
      let sql = `SELECT ${this.selectCols === "*" ? "*" : this.selectCols} FROM ${this.table}`;
      if (this.whereClauses.length > 0) {
        sql += ` WHERE ${this.whereClauses.join(" AND ")}`;
      }
      if (this.orderClause) {
        sql += ` ${this.orderClause}`;
      }
      if (this.limitCount !== undefined) {
        sql += ` LIMIT ${this.limitCount}`;
      }
      if (this.offsetCount !== undefined) {
        sql += ` OFFSET ${this.offsetCount}`;
      }

      const rows = db.prepare(sql).all(...this.whereParams) as any[];

      // Parse JSON fields where appropriate
      const parsed = rows.map((r) => {
        const item: any = { ...r };
        for (const k of ["custom_headers", "variants", "meta", "events", "ip_whitelist"]) {
          if (typeof item[k] === "string") {
            item[k] = safeJsonParse(item[k]);
          }
        }
        return item;
      });

      if (this.isSingle) {
        return { data: parsed[0] || null, error: parsed.length === 0 ? { message: "Not found" } : null };
      }
      if (this.isMaybeSingle) {
        return { data: parsed[0] || null, error: null };
      }

      return { data: parsed, error: null };
    } catch (err: any) {
      if (!retriedAfterHeal && isCorruptionError(err)) {
        try {
          console.warn(`[DB Self-Heal] Runtime corruption detected on ${this.table}, running auto-recovery...`);
          ensureHealthyDbOrRecover(err);
          return await this.execute(true);
        } catch (healErr: any) {
          console.error(`[DB Self-Heal Failed ${this.table}]:`, healErr);
        }
      }
      console.error(`[DB Error ${this.table}]:`, err);
      return { data: null, error: err };
    }
  }
}

export const dbAdmin = {
  from(table: string) {
    return new QueryBuilder(table);
  },

  async rpc(fnName: string, args: Record<string, any> = {}) {
    const db = getRawDb();

    if (fnName === "api_hit") {
      const clientId = args._client;
      const limit = args._limit || 60;
      const now = new Date();
      const windowStart = new Date(Math.floor(now.getTime() / 60000) * 60000).toISOString();

      try {
        const hits = withTransaction(db, () => {
          db.prepare(`
            INSERT INTO api_rate_buckets (client_id, window_start, hits)
            VALUES (?, ?, 1)
            ON CONFLICT(client_id, window_start)
            DO UPDATE SET hits = api_rate_buckets.hits + 1
          `).run(clientId, windowStart);

          const bucket = db.prepare("SELECT hits FROM api_rate_buckets WHERE client_id = ? AND window_start = ?").get(clientId, windowStart) as { hits: number } | undefined;
          const currentHits = bucket?.hits || 1;

          db.prepare("UPDATE api_clients SET request_count = request_count + 1, last_used_at = ? WHERE id = ?").run(now.toISOString(), clientId);
          const bucketCutoffIso = new Date(Date.now() - 10 * 60_000).toISOString();
          db.prepare("DELETE FROM api_rate_buckets WHERE window_start < ?").run(bucketCutoffIso);
          return currentHits;
        });

        return { data: hits <= limit, error: null };
      } catch (err) {
        return { data: false, error: err };
      }
    }

    if (fnName === "claim_jobs") {
      const n = Math.max(1, Math.min(Number(args._n) || 10, 48));
      const perDomainCap = Math.max(2, Math.min(Number(args._perDomainCap) || Math.ceil(n / 3), 6));
      const excludeVodPortals = Boolean(args._excludeVodPortals);
      const nowIso = new Date().toISOString();

      const staleCutoffIso = new Date(Date.now() - 5 * 60_000).toISOString();
      const requeueRetryIso = new Date(Date.now() + 60_000).toISOString();

      try {
        const jobs = withTransaction(db, () => {
          // 1.4: Permanently fail stalled jobs that have exhausted retry limit (initial try + 3 retries)
          db.prepare(
            `UPDATE crawl_jobs
             SET status = 'dead',
                 error = COALESCE(error, 'Takılı iş limiti aşıldı (> 3 yeniden deneme)'),
                 error_kind = 'stalled_max_attempts',
                 locked_at = NULL,
                 next_retry_at = NULL,
                 finished_at = ?
             WHERE status = 'running'
               AND locked_at < ?
               AND attempts >= 4`
          ).run(nowIso, staleCutoffIso);

          // Re-queue stalled jobs that still have attempts left
          db.prepare(
            `UPDATE crawl_jobs
             SET status = 'queued',
                 locked_at = NULL,
                 next_retry_at = ?
             WHERE status = 'running'
               AND locked_at < ?
               AND attempts < 4`
          ).run(requeueRetryIso, staleCutoffIso);

          // Load domain reliability scores & active cooldowns
          const relRows = db
            .prepare("SELECT domain, score, cooldown_until FROM source_reliability")
            .all() as Array<{ domain: string; score: number; cooldown_until: string | null }>;
          const relMap = new Map<string, { score: number; cooledDown: boolean }>();
          for (const r of relRows) {
            const cooledDown = Boolean(r.cooldown_until && r.cooldown_until > nowIso);
            relMap.set(r.domain, { score: r.score ?? 75, cooledDown });
          }

          // Select ready queued jobs from a candidate window for fair domain balancing & reliability ranking
          const candidateWindow = Math.max(n * 8, 80);
          const vodExcludeSql = excludeVodPortals
            ? `AND id NOT LIKE 'vod_%'
               AND coalesce(referer, '') NOT LIKE '%/platform/%'
               AND lower(url) NOT LIKE '%ddizi%'
               AND lower(url) NOT LIKE '%trdiziizle%'
               AND lower(url) NOT LIKE '%fullhdfilmizlesene%'
               AND lower(url) NOT LIKE '%infilmizle%'
               AND lower(url) NOT LIKE '%filmakinesi%'
               AND lower(url) NOT LIKE '%filmmakinesi%'
               AND lower(url) NOT LIKE '%filmcehennemi%'
               AND lower(url) NOT LIKE '%dizipal%'
               AND lower(url) NOT LIKE '%puhutv.com/dizi%'
               AND lower(url) NOT LIKE '%puhutv.com/yerli-diziler%'
               AND lower(url) NOT LIKE '%tvplus.com.tr%'
               AND lower(url) NOT LIKE '%dsmartgo%'
               AND lower(url) NOT LIKE '%/dizi/%'
               AND lower(url) NOT LIKE '%/film/%'
               AND lower(url) NOT LIKE '%turkce-dublaj%'
               AND lower(url) NOT LIKE '%turkce-altyaz%'
               AND lower(url) NOT LIKE '%showtv.com.tr/diz%'
               AND lower(url) NOT LIKE '%kanald.com.tr/diz%'
               AND lower(url) NOT LIKE '%trt1.com.tr/diz%'
               AND lower(url) NOT LIKE '%atv.com.tr/diz%'`
            : "";
          const pool = (
            db
              .prepare(
                `SELECT * FROM crawl_jobs
                 WHERE status = 'queued'
                   AND (next_retry_at IS NULL OR next_retry_at <= ?)
                   ${vodExcludeSql}
                 ORDER BY depth ASC, created_at ASC
                 LIMIT ?`
              )
              .all(nowIso, candidateWindow) as unknown
          ) as CrawlJobRow[];

          // 1.7: Rank candidates keeping shallow depth favored while sorting by source reliability bucket
          const scoredPool = pool
            .map((job) => {
              const domain = extractDomainHost(job.url);
              const rel = relMap.get(domain);
              return {
                job,
                domain,
                score: rel?.score ?? 75,
                cooledDown: rel?.cooledDown ?? false,
              };
            })
            .filter((item) => !item.cooledDown)
            .sort((a, b) => {
              if (a.job.depth !== b.job.depth) return a.job.depth - b.job.depth;
              const bucketA = Math.floor(a.score / 20);
              const bucketB = Math.floor(b.score / 20);
              if (bucketA !== bucketB) return bucketB - bucketA;
              return (a.job.created_at || "").localeCompare(b.job.created_at || "");
            });

          // 1.6: Enforce per-domain fairness cap inside each claimed batch
          const claimed: CrawlJobRow[] = [];
          const domainCounts = new Map<string, number>();
          for (const entry of scoredPool) {
            if (claimed.length >= n) break;
            const cur = domainCounts.get(entry.domain) || 0;
            if (cur >= perDomainCap) continue;
            domainCounts.set(entry.domain, cur + 1);
            claimed.push(entry.job);
          }

          if (claimed.length > 0) {
            const ids = claimed.map((j) => j.id);
            const placeholders = ids.map(() => "?").join(", ");
            db.prepare(
              `UPDATE crawl_jobs SET status = 'running', locked_at = ?, attempts = attempts + 1 WHERE id IN (${placeholders})`
            ).run(nowIso, ...ids);
          }
          return claimed;
        });

        return { data: jobs, error: null };
      } catch (err) {
        return { data: [], error: err };
      }
    }

    if (fnName === "proxy_stat") {
      const id = args._id;
      const outcome = args._outcome;
      const reason = typeof args._reason === "string" ? args._reason : null;
      try {
        if (outcome === "success") {
          db.prepare("UPDATE proxies SET success_count = success_count + 1, cooldown_until = NULL, last_error = NULL WHERE id = ?").run(id);
        } else {
          if (outcome === "ban") {
            db.prepare("UPDATE proxies SET ban_count = ban_count + 1, last_error = COALESCE(?, 'ban') WHERE id = ?").run(reason, id);
          } else {
            db.prepare("UPDATE proxies SET fail_count = fail_count + 1, last_error = COALESCE(?, 'fail') WHERE id = ?").run(reason, id);
          }
          // Put poorly performing proxies on temporary cooldown instead of spamming dead gateways
          const pRow = db
            .prepare("SELECT success_count, fail_count, ban_count FROM proxies WHERE id = ?")
            .get(id) as { success_count: number; fail_count: number; ban_count: number } | undefined;
          if (pRow) {
            const bad = (pRow.fail_count || 0) + (pRow.ban_count || 0) * 2;
            const total = (pRow.success_count || 0) + (pRow.fail_count || 0) + (pRow.ban_count || 0);
            if (total >= 3 && bad > (pRow.success_count || 0) * 2) {
              const cooldownSec = Math.min(1800, 120 * Math.max(1, pRow.ban_count || 1));
              const until = new Date(Date.now() + cooldownSec * 1000).toISOString();
              db.prepare("UPDATE proxies SET cooldown_until = ? WHERE id = ?").run(until, id);
            }
          }
        }
        return { data: true, error: null };
      } catch (err) {
        return { data: false, error: err };
      }
    }

    return { data: null, error: new Error(`Unknown RPC ${fnName}`) };
  },
};

// Export compatibility alias for any existing files
export const supabaseAdmin = dbAdmin;

function safeJsonParse(val: string): any {
  try {
    return JSON.parse(val);
  } catch {
    return val;
  }
}
