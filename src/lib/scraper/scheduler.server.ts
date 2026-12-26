// Autonomous Persistent Engine Scheduler (1.1 + 24/7 VOD Daemon)
// Manages continuous queue draining, persistent 24/7 autonomous Film & Dizi discovery/extraction,
// periodic verification, health checks, AI agent maintenance, EPG sync, and VACUUM INTO backups,
// plus external cron cycle execution for headless/serverless 24/7 operation.
import {
  getRawDb,
  backupDatabase,
  listDatabaseBackups,
  computeDynamicBatchSize,
  isCorruptionError,
  ensureHealthyDbOrRecover,
} from "../db";
import { runDiscovery, runWorker, runHealthCheck, runPendingVerification } from "./orchestrator.server";
import {
  runTurkishMediaCrawler,
  runVodWorker,
  getVodOverviewData,
  reconcileMovieCrawlQueue,
  MAX_VOD_QUEUE_BACKLOG,
} from "./turkish-media-crawler.server";
import { runAiMaintenanceAgent } from "./ai-agent.server";
import { syncEpg } from "./epg.server";
import { runForumCrawler } from "./forum-crawler.server";
import { runAutonomousTvBroAgent } from "./tvbro-agent.server";
import { backfillMissingVodPosters } from "./poster-resolver.server";
import { getJustWatchCatalogSummary, syncJustWatchTrCatalog } from "./justwatch.server";
import { getCinemetaCatalogSummary, syncCinemetaTopCatalog } from "./cinemeta.server";
import { runAutonomousEngineCycle } from "./autonomous-engine.server";
import { runMasterEngineCycle } from "./master-engine.server";

export interface SchedulerIntervals {
  idleSleepMinMs: number;
  idleSleepMaxMs: number;
  busyDelayMs: number;
  vodWorkerMs: number;
  posterBackfillMs: number;
  pendingVerifyMs: number;
  healthCheckMs: number;
  discoverMs: number;
  vodCrawlerMs: number;
  forumCrawlerMs: number;
  tvBroAgentMs: number;
  aiAgentMs: number;
  epgSyncMs: number;
  justWatchSyncMs: number;
  cinemetaSyncMs: number;
  autonomousEngineMs: number;
  masterEngineMs: number;
  backupMs: number;
}

export type AutonomousProfile = "balanced" | "intensive" | "ultra";

export interface AutonomousVodConfig {
  enabled: boolean;
  profile: AutonomousProfile;
  vodWorkerIntervalSec: number;
  vodCrawlerIntervalMin: number;
  crawlerMaxPages: number;
  workerBatchSize: number;
  verifyPendingAfterCrawl: boolean;
  updatedAt: string;
}

export interface AutonomousVodHeartbeat {
  cyclesCompleted: number;
  totalPagesScanned: number;
  totalItemsDiscovered: number;
  totalStreamsAdded: number;
  totalErrors: number;
  lastCycleStartedAt: string | null;
  lastCycleFinishedAt: string | null;
  lastCycleSource: "scheduler" | "cron" | "manual" | null;
  lastCycleSummary: string;
  lastError: string | null;
}

const PROFILE_PRESETS: Record<
  AutonomousProfile,
  Pick<AutonomousVodConfig, "vodWorkerIntervalSec" | "vodCrawlerIntervalMin" | "crawlerMaxPages" | "workerBatchSize">
> = {
  balanced: {
    vodWorkerIntervalSec: 90,
    vodCrawlerIntervalMin: 25,
    crawlerMaxPages: 3,
    workerBatchSize: 6,
  },
  intensive: {
    vodWorkerIntervalSec: 40,
    vodCrawlerIntervalMin: 12,
    crawlerMaxPages: 5,
    workerBatchSize: 10,
  },
  ultra: {
    vodWorkerIntervalSec: 20,
    vodCrawlerIntervalMin: 5,
    crawlerMaxPages: 8,
    workerBatchSize: 16,
  },
};

const CONFIG_KEY = "autonomous_vod_config";
const HEARTBEAT_KEY = "autonomous_vod_heartbeat";

export function getAutonomousVodConfig(): AutonomousVodConfig {
  const defaults: AutonomousVodConfig = {
    enabled: true,
    profile: "intensive",
    ...PROFILE_PRESETS.intensive,
    verifyPendingAfterCrawl: true,
    updatedAt: new Date().toISOString(),
  };

  try {
    const db = getRawDb();
    const row = db.prepare("SELECT value FROM engine_settings WHERE key = ?").get(CONFIG_KEY) as
      | { value?: string }
      | undefined;
    if (!row?.value) {
      db.prepare("INSERT OR IGNORE INTO engine_settings (key, value, updated_at) VALUES (?, ?, ?)").run(
        CONFIG_KEY,
        JSON.stringify(defaults),
        defaults.updatedAt
      );
      return defaults;
    }
    const parsed = JSON.parse(row.value) as Partial<AutonomousVodConfig>;
    const profile: AutonomousProfile =
      parsed.profile === "balanced" || parsed.profile === "intensive" || parsed.profile === "ultra"
        ? parsed.profile
        : "intensive";
    return {
      enabled: parsed.enabled !== false,
      profile,
      vodWorkerIntervalSec: Math.max(15, Math.min(600, Number(parsed.vodWorkerIntervalSec) || PROFILE_PRESETS[profile].vodWorkerIntervalSec)),
      vodCrawlerIntervalMin: Math.max(3, Math.min(240, Number(parsed.vodCrawlerIntervalMin) || PROFILE_PRESETS[profile].vodCrawlerIntervalMin)),
      crawlerMaxPages: Math.max(1, Math.min(15, Number(parsed.crawlerMaxPages) || PROFILE_PRESETS[profile].crawlerMaxPages)),
      workerBatchSize: Math.max(2, Math.min(30, Number(parsed.workerBatchSize) || PROFILE_PRESETS[profile].workerBatchSize)),
      verifyPendingAfterCrawl: parsed.verifyPendingAfterCrawl !== false,
      updatedAt: parsed.updatedAt || defaults.updatedAt,
    };
  } catch (err) {
    if (isCorruptionError(err)) {
      try {
        ensureHealthyDbOrRecover(err);
      } catch {}
    }
    return defaults;
  }
}

export function updateAutonomousVodConfig(patch: Partial<AutonomousVodConfig>): AutonomousVodConfig {
  const current = getAutonomousVodConfig();
  const nextProfile: AutonomousProfile =
    patch.profile === "balanced" || patch.profile === "intensive" || patch.profile === "ultra"
      ? patch.profile
      : current.profile;

  const presetValues =
    patch.profile && patch.profile !== current.profile ? PROFILE_PRESETS[nextProfile] : undefined;

  const merged: AutonomousVodConfig = {
    enabled: typeof patch.enabled === "boolean" ? patch.enabled : current.enabled,
    profile: nextProfile,
    vodWorkerIntervalSec: Math.max(
      15,
      Math.min(600, Number(patch.vodWorkerIntervalSec ?? presetValues?.vodWorkerIntervalSec ?? current.vodWorkerIntervalSec))
    ),
    vodCrawlerIntervalMin: Math.max(
      3,
      Math.min(240, Number(patch.vodCrawlerIntervalMin ?? presetValues?.vodCrawlerIntervalMin ?? current.vodCrawlerIntervalMin))
    ),
    crawlerMaxPages: Math.max(
      1,
      Math.min(15, Number(patch.crawlerMaxPages ?? presetValues?.crawlerMaxPages ?? current.crawlerMaxPages))
    ),
    workerBatchSize: Math.max(
      2,
      Math.min(30, Number(patch.workerBatchSize ?? presetValues?.workerBatchSize ?? current.workerBatchSize))
    ),
    verifyPendingAfterCrawl:
      typeof patch.verifyPendingAfterCrawl === "boolean"
        ? patch.verifyPendingAfterCrawl
        : current.verifyPendingAfterCrawl,
    updatedAt: new Date().toISOString(),
  };

  const db = getRawDb();
  db.prepare("INSERT OR REPLACE INTO engine_settings (key, value, updated_at) VALUES (?, ?, ?)").run(
    CONFIG_KEY,
    JSON.stringify(merged),
    merged.updatedAt
  );

  try {
    getGlobalSchedulerHandle()?.wake();
  } catch {}

  return merged;
}

export function getAutonomousVodHeartbeat(): AutonomousVodHeartbeat {
  const empty: AutonomousVodHeartbeat = {
    cyclesCompleted: 0,
    totalPagesScanned: 0,
    totalItemsDiscovered: 0,
    totalStreamsAdded: 0,
    totalErrors: 0,
    lastCycleStartedAt: null,
    lastCycleFinishedAt: null,
    lastCycleSource: null,
    lastCycleSummary: "Henüz tam otonom tur çalışmadı.",
    lastError: null,
  };
  try {
    const db = getRawDb();
    const row = db.prepare("SELECT value FROM engine_settings WHERE key = ?").get(HEARTBEAT_KEY) as
      | { value?: string }
      | undefined;
    if (!row?.value) return empty;
    return { ...empty, ...(JSON.parse(row.value) as Partial<AutonomousVodHeartbeat>) };
  } catch {
    return empty;
  }
}

function saveAutonomousVodHeartbeat(hb: AutonomousVodHeartbeat): void {
  try {
    const db = getRawDb();
    db.prepare("INSERT OR REPLACE INTO engine_settings (key, value, updated_at) VALUES (?, ?, ?)").run(
      HEARTBEAT_KEY,
      JSON.stringify(hb),
      new Date().toISOString()
    );
  } catch (err) {
    console.warn("[Scheduler:heartbeat] Kaydedilemedi:", err instanceof Error ? err.message : String(err));
  }
}

let activeVodCyclePromise: Promise<{
  ok: boolean;
  skipped?: boolean;
  source: "scheduler" | "cron" | "manual";
  pagesScanned: number;
  itemsDiscovered: number;
  processedJobs: number;
  streamsAdded: number;
  pendingVerified: number;
  durationMs: number;
  summary: string;
  heartbeat: AutonomousVodHeartbeat;
}> | null = null;

export async function runFullAutonomousVodCycle(opts: {
  source?: "scheduler" | "cron" | "manual";
  maxPages?: number;
  batchSize?: number;
  forceCrawler?: boolean;
} = {}) {
  if (activeVodCyclePromise) {
    return activeVodCyclePromise;
  }

  const source = opts.source || "manual";
  activeVodCyclePromise = (async () => {
    const startedMs = Date.now();
    const startedIso = new Date(startedMs).toISOString();
    const cfg = getAutonomousVodConfig();
    const prevHb = getAutonomousVodHeartbeat();

    let pagesScanned = 0;
    let itemsDiscovered = 0;
    let processedJobs = 0;
    let streamsAdded = 0;
    let pendingVerified = 0;
    let errorsCount = 0;

    saveAutonomousVodHeartbeat({
      ...prevHb,
      lastCycleStartedAt: startedIso,
      lastCycleSource: source,
      lastError: null,
    });

    try {
      const vodOverview = getVodOverviewData();
      const lastFinishedMs = prevHb.lastCycleFinishedAt ? Date.parse(prevHb.lastCycleFinishedAt) : 0;
      const crawlerIntervalMs = cfg.vodCrawlerIntervalMin * 60_000;
      const canBypassBacklog = Boolean(opts.forceCrawler) && source === "manual";
      const belowBacklogCap = vodOverview.queuedVodJobs < MAX_VOD_QUEUE_BACKLOG;
      const shouldCrawl =
        canBypassBacklog ||
        (belowBacklogCap &&
          (source === "cron" ||
            vodOverview.queuedVodJobs < 25 ||
            !lastFinishedMs ||
            Date.now() - lastFinishedMs >= crawlerIntervalMs));

      if (shouldCrawl) {
        const crawlRes = await runTurkishMediaCrawler(opts.maxPages ?? cfg.crawlerMaxPages, { skipAutoWorker: true });
        pagesScanned += crawlRes.pagesScanned || 0;
        itemsDiscovered += crawlRes.itemsDiscovered || 0;
        streamsAdded += crawlRes.streamsAdded || 0;

        try {
          const forumRes = await runForumCrawler({ maxSites: 2 });
          pagesScanned += forumRes.sitesScanned + forumRes.threadPagesScanned;
          itemsDiscovered += forumRes.linksExtracted;
          streamsAdded += forumRes.inserted;
        } catch {}

        try {
          const tvbroRes = await runAutonomousTvBroAgent({ maxTargets: 1 });
          pagesScanned += tvbroRes.targetsVisited + tvbroRes.subpagesVisited;
          itemsDiscovered += tvbroRes.capturedCount;
          streamsAdded += tvbroRes.verifiedAdmitted;
        } catch {}
      }

      const dynamicBatch =
        opts.batchSize ??
        (vodOverview.queuedVodJobs > 500
          ? 40
          : vodOverview.queuedVodJobs > 100
          ? 28
          : cfg.workerBatchSize);
      const workerRes = await runVodWorker(dynamicBatch);
      processedJobs += workerRes.processed || 0;
      streamsAdded += workerRes.streamsFound || 0;
      errorsCount += workerRes.errors || 0;

      const activeTasks = getGlobalSchedulerHandle()?.getStatus().activeTasks || [];
      if (cfg.verifyPendingAfterCrawl && !activeTasks.includes("pending_verify")) {
        try {
          const verRes: any = await runPendingVerification();
          pendingVerified = Number(verRes?.activated || verRes?.verified || 0);
        } catch {}
      }

      const durationMs = Date.now() - startedMs;
      const summary = `7/24 Otonom Tur (${source}): ${pagesScanned} sayfa tarandı, ${itemsDiscovered} içerik bulundu, ${processedJobs} kuyruk işlendi, ${streamsAdded} yeni film/dizi akışı eklendi (${Math.round(
        durationMs / 1000
      )} sn).`;

      const nextHb: AutonomousVodHeartbeat = {
        cyclesCompleted: (prevHb.cyclesCompleted || 0) + 1,
        totalPagesScanned: (prevHb.totalPagesScanned || 0) + pagesScanned,
        totalItemsDiscovered: (prevHb.totalItemsDiscovered || 0) + itemsDiscovered,
        totalStreamsAdded: (prevHb.totalStreamsAdded || 0) + streamsAdded,
        totalErrors: (prevHb.totalErrors || 0) + errorsCount,
        lastCycleStartedAt: startedIso,
        lastCycleFinishedAt: new Date().toISOString(),
        lastCycleSource: source,
        lastCycleSummary: summary,
        lastError: null,
      };
      saveAutonomousVodHeartbeat(nextHb);

      try {
        const db = getRawDb();
        db.prepare(
          `INSERT INTO scraper_logs (level, phase, message, meta, created_at)
           VALUES ('ok', 'autonomous_vod', ?, ?, ?)`
        ).run(
          summary,
          JSON.stringify({ source, pagesScanned, itemsDiscovered, processedJobs, streamsAdded, pendingVerified, durationMs }),
          new Date().toISOString()
        );
      } catch {}

      return {
        ok: true,
        source,
        pagesScanned,
        itemsDiscovered,
        processedJobs,
        streamsAdded,
        pendingVerified,
        durationMs,
        summary,
        heartbeat: nextHb,
      };
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err || "Otonom VOD hatası");
      const nextHb: AutonomousVodHeartbeat = {
        ...prevHb,
        totalErrors: (prevHb.totalErrors || 0) + 1,
        lastCycleStartedAt: startedIso,
        lastCycleFinishedAt: new Date().toISOString(),
        lastCycleSource: source,
        lastError: msg,
      };
      saveAutonomousVodHeartbeat(nextHb);
      throw err;
    } finally {
      activeVodCyclePromise = null;
    }
  })();

  return activeVodCyclePromise;
}

export function getConfiguredIntervals(overrides: Partial<SchedulerIntervals> = {}): SchedulerIntervals {
  const numEnv = (name: string, fallback: number): number => {
    const v = Number(process.env[name]);
    return Number.isFinite(v) && v >= 1000 ? v : fallback;
  };
  const vodCfg = getAutonomousVodConfig();
  let adaptivePendingMs = 2 * 60_000;
  let adaptiveVodWorkerMs = vodCfg.vodWorkerIntervalSec * 1000;
  let adaptiveHealthMs = 5 * 60_000;
  try {
    const db = getRawDb();
    const pendingRow = db
      .prepare("SELECT count(*) as c FROM autonomous_streams WHERE status = 'pending'")
      .get() as { c: number } | undefined;
    if (Number(pendingRow?.c || 0) > 10) {
      adaptivePendingMs = 20_000;
    }
    const qRow = db
      .prepare("SELECT count(*) as c FROM autonomous_streams WHERE status = 'quarantined'")
      .get() as { c: number } | undefined;
    const qCount = Number(qRow?.c || 0);
    if (qCount > 200) {
      adaptiveHealthMs = 45_000;
    } else if (qCount > 50) {
      adaptiveHealthMs = 90_000;
    }
    const vodBacklogRow = db
      .prepare("SELECT count(*) as c FROM crawl_jobs WHERE status = 'queued'")
      .get() as { c: number } | undefined;
    if (Number(vodBacklogRow?.c || 0) > 30) {
      adaptiveVodWorkerMs = Math.min(adaptiveVodWorkerMs, 15_000);
    }
  } catch {}
  return {
    idleSleepMinMs: overrides.idleSleepMinMs ?? numEnv("SCHED_IDLE_MIN_MS", 30_000),
    idleSleepMaxMs: overrides.idleSleepMaxMs ?? numEnv("SCHED_IDLE_MAX_MS", 60_000),
    busyDelayMs: overrides.busyDelayMs ?? 500,
    vodWorkerMs: overrides.vodWorkerMs ?? numEnv("SCHED_VOD_WORKER_MS", adaptiveVodWorkerMs),
    posterBackfillMs: overrides.posterBackfillMs ?? numEnv("SCHED_POSTER_BACKFILL_MS", 2 * 60_000),
    pendingVerifyMs: overrides.pendingVerifyMs ?? numEnv("SCHED_PENDING_VERIFY_MS", adaptivePendingMs),
    healthCheckMs: overrides.healthCheckMs ?? numEnv("SCHED_HEALTH_MS", adaptiveHealthMs),
    discoverMs: overrides.discoverMs ?? numEnv("SCHED_DISCOVER_MS", 20 * 60_000),
    vodCrawlerMs: overrides.vodCrawlerMs ?? numEnv("SCHED_VOD_CRAWLER_MS", vodCfg.vodCrawlerIntervalMin * 60_000),
    forumCrawlerMs: overrides.forumCrawlerMs ?? numEnv("SCHED_FORUM_CRAWLER_MS", 15 * 60_000),
    tvBroAgentMs: overrides.tvBroAgentMs ?? numEnv("SCHED_TVBRO_AGENT_MS", 12 * 60_000),
    aiAgentMs: overrides.aiAgentMs ?? numEnv("SCHED_AI_AGENT_MS", 45 * 60_000),
    epgSyncMs: overrides.epgSyncMs ?? numEnv("SCHED_EPG_MS", 2 * 3600_000),
    justWatchSyncMs: overrides.justWatchSyncMs ?? numEnv("SCHED_JUSTWATCH_MS", 60 * 60_000),
    cinemetaSyncMs: overrides.cinemetaSyncMs ?? numEnv("SCHED_CINEMETA_MS", 60 * 60_000),
    autonomousEngineMs: overrides.autonomousEngineMs ?? numEnv("SCHED_AUTONOMOUS_ENGINE_MS", 30 * 60_000),
    masterEngineMs: overrides.masterEngineMs ?? numEnv("SCHED_MASTER_ENGINE_MS", 30 * 60_000),
    backupMs: overrides.backupMs ?? numEnv("SCHED_BACKUP_MS", 5 * 60_000),
  };
}

export interface SchedulerHandle {
  stop: (graceMs?: number) => Promise<void>;
  wake: () => void;
  getStatus: () => {
    running: boolean;
    startedAt: string;
    activeTasks: string[];
    lastRunAt: Record<string, string>;
    lastErrors: Record<string, string>;
    intervals: SchedulerIntervals;
    cycleRunning: boolean;
  };
}

const GLOBAL_SCHEDULER_KEY = "__cseSchedulerHandle";
let cachedVodOverview: { atMs: number; data: ReturnType<typeof getVodOverviewData> } | null = null;

function getGlobalSchedulerHandle(): SchedulerHandle | null {
  return ((globalThis as Record<string, unknown>)[GLOBAL_SCHEDULER_KEY] as SchedulerHandle | undefined) || null;
}

export function getActiveSchedulerStatus() {
  const handle = getGlobalSchedulerHandle();
  const config = getAutonomousVodConfig();
  const heartbeat = getAutonomousVodHeartbeat();

  const now = Date.now();
  let vodOverview = cachedVodOverview?.data;
  if (!vodOverview || now - (cachedVodOverview?.atMs || 0) > 10_000) {
    try {
      vodOverview = getVodOverviewData();
      cachedVodOverview = { atMs: now, data: vodOverview };
    } catch {
      vodOverview = cachedVodOverview?.data || {
        totalMovies: 0,
        totalSeries: 0,
        totalVodStreams: 0,
        totalNonTurkishMovies: 0,
        totalNonTurkishVodStreams: 0,
        totalForeignSeries: 0,
        totalTurkishSeries: 0,
        totalDublaj: 0,
        totalAltyazili: 0,
        totalNews: 0,
        totalTvPrograms: 0,
        totalComedyPrograms: 0,
        totalYerliPlatforms: 0,
        totalYabanciPlatforms: 0,
        totalYesilcam: 0,
        totalTurkSinema: 0,
        totalTurkishCinema: 0,
        totalYesilcamFhd: 0,
        totalTurkSinemaFhd: 0,
        totalTurkishCinemaFhd: 0,
        queuedVodJobs: 0,
        runningVodJobs: 0,
        completedVodJobs: 0,
        platforms: [],
      };
    }
  }

  return {
    daemonRunning: Boolean(handle?.getStatus().running),
    startedAt: handle?.getStatus().startedAt || null,
    activeTasks: handle?.getStatus().activeTasks || [],
    lastRunAt: handle?.getStatus().lastRunAt || {},
    lastErrors: handle?.getStatus().lastErrors || {},
    cycleRunning: Boolean(activeVodCyclePromise),
    config,
    heartbeat,
    vodOverview,
  };
}

function recordSchedulerLog(level: "info" | "ok" | "warn" | "error", phase: string, message: string, meta?: Record<string, unknown>) {
  try {
    const db = getRawDb();
    db.prepare(
      `INSERT INTO scraper_logs (level, phase, message, meta, created_at)
       VALUES (?, ?, ?, ?, ?)`
    ).run(level, phase, message, JSON.stringify(meta || {}), new Date().toISOString());
  } catch {
    /* ignore DB logging error */
  }
}

function recordSchedulerError(task: string, err: unknown) {
  const message = err instanceof Error ? err.message : String(err || "Bilinmeyen hata");
  recordSchedulerLog(
    "error",
    "scheduler",
    `[Zamanlayıcı] ${task} hatası (döngü devam ediyor): ${message}`,
    { task, message }
  );
  console.warn(`[Scheduler:${task}]`, message);
}

function hasReadyQueuedJobs(): boolean {
  const queryReady = () => {
    const db = getRawDb();
    const nowIso = new Date().toISOString();
    const row = db
      .prepare(
        `SELECT 1 FROM crawl_jobs
         WHERE status = 'queued'
           AND (next_retry_at IS NULL OR next_retry_at <= ?)
         LIMIT 1`
      )
      .get(nowIso);
    return Boolean(row);
  };
  try {
    return queryReady();
  } catch (err) {
    if (isCorruptionError(err)) {
      try {
        ensureHealthyDbOrRecover(err);
        return queryReady();
      } catch {
        return false;
      }
    }
    return false;
  }
}

export function startAutonomousScheduler(overrides: Partial<SchedulerIntervals> = {}): SchedulerHandle {
  const baseOverrides = overrides;
  const runningTasks = new Set<string>();
  const inFlight = new Set<Promise<void>>();
  const lastRunMs = new Map<string, number>();
  const lastRunAt: Record<string, string> = {};
  const lastErrors: Record<string, string> = {};
  const startedAtMs = Date.now();
  const startedAtIso = new Date(startedAtMs).toISOString();

  // Release any orphaned 'running' locks left behind by a previous process crash/restart
  try {
    const res = getRawDb()
      .prepare("UPDATE crawl_jobs SET status = 'queued', locked_at = NULL WHERE status = 'running'")
      .run();
    const released = Number((res as any)?.changes || 0);
    if (released > 0) {
      recordSchedulerLog(
        "info",
        "scheduler",
        `[Başlangıç Kurtarma] Önceki oturumdan kalan ${released} kilitli 'running' kuyruk işi tekrar kuyruğa alındı.`,
        { released }
      );
      console.log(`[Scheduler:startup] Released ${released} orphaned running crawl_jobs back to queued.`);
    }
  } catch (err) {
    console.warn("[Scheduler:startup] Orphaned lock release skipped:", err instanceof Error ? err.message : String(err));
  }

  let stopped = false;
  let sleepResolve: (() => void) | null = null;
  let sleepTimer: ReturnType<typeof setTimeout> | null = null;

  const interruptibleSleep = (ms: number) =>
    new Promise<void>((resolve) => {
      if (stopped) {
        resolve();
        return;
      }
      sleepResolve = resolve;
      sleepTimer = setTimeout(() => {
        sleepTimer = null;
        sleepResolve = null;
        resolve();
      }, ms);
    });

  const runExclusive = (task: string, fn: () => Promise<unknown>): Promise<void> | null => {
    if (stopped || runningTasks.has(task)) return null;
    runningTasks.add(task);
    lastRunMs.set(task, Date.now());
    lastRunAt[task] = new Date().toISOString();

    let p!: Promise<void>;
    p = (async () => {
      try {
        await fn();
        delete lastErrors[task];
      } catch (err) {
        if (isCorruptionError(err)) {
          try {
            const heal = ensureHealthyDbOrRecover(err);
            recordSchedulerLog(
              "warn",
              "db_self_heal",
              `[DB Self-Heal] ${task} sırasında veritabanı bozulması algılandı ve otomatik onarıldı (${heal.method}).`,
              { task, method: heal.method }
            );
            await fn();
            delete lastErrors[task];
            return;
          } catch (retryErr) {
            const msg = retryErr instanceof Error ? retryErr.message : String(retryErr);
            lastErrors[task] = msg;
            recordSchedulerError(task, retryErr);
            return;
          }
        }
        const msg = err instanceof Error ? err.message : String(err);
        lastErrors[task] = msg;
        recordSchedulerError(task, err);
      } finally {
        runningTasks.delete(task);
        inFlight.delete(p);
      }
    })();

    inFlight.add(p);
    return p;
  };

  // Continuous worker drain loop
  const workerLoop = (async () => {
    await interruptibleSleep(8_000);
    while (!stopped) {
      const intervals = getConfiguredIntervals(baseOverrides);
      if (hasReadyQueuedJobs()) {
        const taskPromise = runExclusive("worker", async () => {
          const res = await runWorker({ batch: computeDynamicBatchSize("worker", 6) });
          if (res.pages > 0 || res.inserted > 0) {
            console.log(
              `[Scheduler:worker] Pages=${res.pages}, Inserted=${res.inserted}, Updated=${res.updated}`
            );
          }
        });
        if (taskPromise) {
          await taskPromise;
        }
        await interruptibleSleep(intervals.busyDelayMs);
      } else {
        const span = Math.max(0, intervals.idleSleepMaxMs - intervals.idleSleepMinMs);
        const jitterWait = intervals.idleSleepMinMs + Math.floor(Math.random() * (span + 1));
        await interruptibleSleep(jitterWait);
      }
    }
  })();
  inFlight.add(workerLoop);

  // Continuous 24/7 VOD & Series queue drain loop (processes backlog non-stop without waiting for 15s/40s ticker)
  const vodWorkerLoop = (async () => {
    await interruptibleSleep(5_000);
    try {
      const cleaned = reconcileMovieCrawlQueue();
      if (cleaned.cleanedOembed > 0) {
        recordSchedulerLog(
          "ok",
          "vod_worker",
          `Kuyruk Temizliği: ${cleaned.cleanedOembed} liste/çöp ve zaten aktif mükerrer kayıt kuyruktan temizlendi.`
        );
      }
    } catch {}
    while (!stopped) {
      const vodCfg = getAutonomousVodConfig();
      if (!vodCfg.enabled) {
        await interruptibleSleep(20_000);
        continue;
      }
      let qCount = 0;
      try {
        const staleCutoff = new Date(Date.now() - 3 * 60 * 1000).toISOString();
        getRawDb()
          .prepare(
            `UPDATE crawl_jobs SET status = 'queued', locked_at = NULL WHERE status = 'running' AND (locked_at IS NULL OR locked_at < ?)`
          )
          .run(staleCutoff);
        qCount = Number(
          (getRawDb().prepare("SELECT count(*) as c FROM crawl_jobs WHERE status = 'queued'").get() as { c: number } | undefined)?.c || 0
        );
      } catch {}

      if (qCount > 0 && hasReadyQueuedJobs()) {
        const dynBatch = qCount > 500 ? 40 : qCount > 100 ? 28 : vodCfg.workerBatchSize;
        const taskPromise = runExclusive("vod_worker", () => runVodWorker(dynBatch));
        if (taskPromise) {
          await taskPromise;
        }
        const sleepMs = qCount > 100 ? 1_500 : qCount > 20 ? 4_000 : Math.min(vodCfg.vodWorkerIntervalSec * 1000, 15_000);
        await interruptibleSleep(sleepMs);
      } else {
        await interruptibleSleep(Math.min(vodCfg.vodWorkerIntervalSec * 1000, 30_000));
      }
    }
  })();
  inFlight.add(vodWorkerLoop);

  const scheduleDueTasks = () => {
    if (stopped) return;
    const now = Date.now();
    const intervals = getConfiguredIntervals(baseOverrides);
    const vodCfg = getAutonomousVodConfig();

    const due = (key: string, intervalMs: number, initialOffsetMs: number): boolean => {
      const prev = lastRunMs.get(key);
      if (prev === undefined) {
        return now - startedAtMs >= initialOffsetMs;
      }
      return now - prev >= intervalMs;
    };

    if (vodCfg.enabled) {
      if (due("vod_crawler", intervals.vodCrawlerMs, 3 * 60_000)) {
        void runExclusive("vod_crawler", () =>
          runFullAutonomousVodCycle({
            source: "scheduler",
            maxPages: vodCfg.crawlerMaxPages,
            batchSize: vodCfg.workerBatchSize,
            forceCrawler: false,
          })
        );
      }
    }

    if (due("poster_backfill", intervals.posterBackfillMs, 90_000)) {
      void runExclusive("poster_backfill", () => backfillMissingVodPosters(30));
    }
    if (due("pending_verify", intervals.pendingVerifyMs, 50_000)) {
      void runExclusive("pending_verify", () => runPendingVerification());
    }
    if (due("forum_crawler", intervals.forumCrawlerMs, 2 * 60_000)) {
      void runExclusive("forum_crawler", () => runForumCrawler({ maxSites: 3 }));
    }
    if (due("tvbro_agent", intervals.tvBroAgentMs, 4 * 60_000)) {
      void runExclusive("tvbro_agent", () => runAutonomousTvBroAgent({ maxTargets: 2 }));
    }
    if (due("health", intervals.healthCheckMs, 25_000)) {
      void runExclusive("health", async () => {
        const summary = await runHealthCheck();
        if (summary.quarantined > 0 || summary.killed > 0 || summary.restored > 0) {
          console.log(
            `[Scheduler:health] Checked=${summary.checked}, Quarantined=${summary.quarantined}, Deleted=${summary.killed}, Restored=${summary.restored}`
          );
        }
      });
    }
    if (due("discover", intervals.discoverMs, 5 * 60_000)) {
      void runExclusive("discover", () => runDiscovery({ manual: false }));
    }
    if (due("ai_agent", intervals.aiAgentMs, 2.5 * 60_000)) {
      void runExclusive("ai_agent", () => runAiMaintenanceAgent());
    }
    if (due("epg", intervals.epgSyncMs, 110_000)) {
      void runExclusive("epg", () => syncEpg());
    }
    if (due("justwatch_sync", intervals.justWatchSyncMs, 45_000)) {
      let skipRecent = false;
      try {
        const lastIso = getJustWatchCatalogSummary().lastSync?.syncedAt;
        if (lastIso && now - Date.parse(lastIso) < 20 * 60_000) {
          lastRunMs.set("justwatch_sync", Date.parse(lastIso));
          skipRecent = true;
        }
      } catch {}
      if (!skipRecent) {
        void runExclusive("justwatch_sync", () => syncJustWatchTrCatalog());
      }
    }
    if (due("cinemeta_sync", intervals.cinemetaSyncMs, 65_000)) {
      let skipRecent = false;
      try {
        const lastIso = getCinemetaCatalogSummary().lastSync?.syncedAt;
        if (lastIso && now - Date.parse(lastIso) < 20 * 60_000) {
          lastRunMs.set("cinemeta_sync", Date.parse(lastIso));
          skipRecent = true;
        }
      } catch {}
      if (!skipRecent) {
        void runExclusive("cinemeta_sync", () => syncCinemetaTopCatalog());
      }
    }
    if (due("autonomous_engine", intervals.autonomousEngineMs, 80_000)) {
      void runExclusive("autonomous_engine", () => runAutonomousEngineCycle({ limit: 30 }, "scheduler"));
    }
    if (due("master_engine", intervals.masterEngineMs, 95_000)) {
      void runExclusive("master_engine", () => runMasterEngineCycle({ limit: 20 }, "scheduler"));
    }
    if (due("backup", intervals.backupMs, 3.5 * 60_000)) {
      const existingBackups = listDatabaseBackups();
      const latestMs = existingBackups[0]?.createdAt ? Date.parse(existingBackups[0].createdAt) : 0;
      if (!latestMs || now - latestMs >= intervals.backupMs) {
        void runExclusive("backup", async () => {
          const b = backupDatabase({ keep: 5 });
          if (b.ok) {
            console.log(`[Scheduler:backup] Snapshot saved: ${b.file} (pruned ${b.pruned})`);
          }
        });
      } else {
        lastRunMs.set("backup", latestMs);
      }
    }
  };

  const periodicTicker = setInterval(scheduleDueTasks, 15_000);

  const handle: SchedulerHandle = {
    async stop(graceMs = 8_000) {
      if (stopped) return;
      stopped = true;
      clearInterval(periodicTicker);
      if (sleepTimer) {
        clearTimeout(sleepTimer);
        sleepTimer = null;
      }
      if (sleepResolve) {
        sleepResolve();
        sleepResolve = null;
      }
      const pending = Array.from(inFlight);
      if (pending.length > 0) {
        await Promise.race([
          Promise.allSettled(pending),
          new Promise<void>((r) => setTimeout(r, graceMs)),
        ]);
      }
      if ((globalThis as Record<string, unknown>)[GLOBAL_SCHEDULER_KEY] === handle) {
        delete (globalThis as Record<string, unknown>)[GLOBAL_SCHEDULER_KEY];
      }
    },
    wake() {
      scheduleDueTasks();
    },
    getStatus() {
      return {
        running: !stopped,
        startedAt: startedAtIso,
        activeTasks: Array.from(runningTasks),
        lastRunAt: { ...lastRunAt },
        lastErrors: { ...lastErrors },
        intervals: getConfiguredIntervals(baseOverrides),
        cycleRunning: Boolean(activeVodCyclePromise),
      };
    },
  };

  (globalThis as Record<string, unknown>)[GLOBAL_SCHEDULER_KEY] = handle;
  return handle;
}
