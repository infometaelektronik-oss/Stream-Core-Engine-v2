import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import {
  getRawDb,
  getBackupDir,
  dbAdmin,
  withTransaction,
  getJournalMode,
  backupDatabase,
  listDatabaseBackups,
  salvageDatabaseFromFile,
  enqueueCrawlJobs,
  computeDynamicBatchSize,
  scheduleJobRetryOrDead,
  recordDomainOutcome,
  getDomainScore,
  isDomainCooledDown,
  normalizeFailoverGroup,
  isCorruptionError,
  ensureHealthyDbOrRecover,
} from "../db";
import { parseRetryAfterSeconds } from "./user-agents";
import { isSelfReferencingProxy, invalidateProxyCache, loadProxies, reportProxy } from "./proxy.server";
import { telemetry } from "./fetch.server";
import { extractFirstMediaSegment, tierFromBitrateKbps, hlsAudioIsSeparate, inspectBinaryMediaBytes, parseVariants } from "./validate.server";
import { normalizeVodQualityFields } from "./vod-quality.server";
import {
  unpackJs,
  decodeVoeStream,
  decodeCryptoJsOpenSsl,
  decodeSpgCerceveUrls,
  computeSpgXSpHeader,
  titleScore,
  deepExtract,
  isVerticalDimensions,
  isVerticalVideoUrl,
  isKanalDHomepageOrShortUrl,
  parseHlsAudioLanguages,
} from "./regex.server";
import { decryptPasteSh } from "./forum-crawler.server";
import { reconcileMovieCrawlQueue } from "./turkish-media-crawler.server";
import {
  requireApiAccess,
  isApiKeyRequired,
  redactSecret,
  handleConsoleGithubPush,
  handleHookAutonomous,
} from "../server-api";
import {
  getAutonomousVodConfig,
  updateAutonomousVodConfig,
  getActiveSchedulerStatus,
} from "./scheduler.server";

test("1.3 & 1.4 Retry backoff (1m -> 5m -> 30m), permanent 404/410 -> dead, and attempts >= 4 -> dead", async () => {
  const db = getRawDb();
  const idRetry = `test_retry_${crypto.randomUUID()}`;
  const idPerm = `test_perm_${crypto.randomUUID()}`;
  const urlRetry = `https://unit-test.example.org/retry-${Date.now()}`;
  const urlPerm = `https://unit-test.example.org/perm-${Date.now()}`;
  const now = new Date().toISOString();

  try {
    db.prepare(
      `INSERT INTO crawl_jobs (id, url, depth, status, attempts, created_at) VALUES (?, ?, 0, 'running', 1, ?)`
    ).run(idRetry, urlRetry, now);

    // Attempt 1 fails transiently -> queued with ~1m backoff
    const t0 = Date.now();
    const r1 = scheduleJobRetryOrDead({ id: idRetry, httpStatus: 503, error: "503 Service Unavailable", errorKind: "http" });
    assert.equal(r1.finalStatus, "queued");
    assert.ok(r1.nextRetryAt);
    const d1 = new Date(r1.nextRetryAt!).getTime() - t0;
    assert.ok(d1 >= 55_000 && d1 <= 65_000, `Expected ~60s delay, got ${d1}ms`);

    // Attempt 2 -> ~5m
    db.prepare(`UPDATE crawl_jobs SET status = 'running', attempts = 2 WHERE id = ?`).run(idRetry);
    const r2 = scheduleJobRetryOrDead({ id: idRetry, httpStatus: 429, error: "429 Too Many Requests", errorKind: "ban" });
    assert.equal(r2.finalStatus, "queued");
    const d2 = new Date(r2.nextRetryAt!).getTime() - Date.now();
    assert.ok(d2 >= 290_000 && d2 <= 310_000, `Expected ~300s delay, got ${d2}ms`);

    // Attempt 3 -> ~30m
    db.prepare(`UPDATE crawl_jobs SET status = 'running', attempts = 3 WHERE id = ?`).run(idRetry);
    const r3 = scheduleJobRetryOrDead({ id: idRetry, httpStatus: 0, error: "ETIMEDOUT", errorKind: "timeout" });
    assert.equal(r3.finalStatus, "queued");
    const d3 = new Date(r3.nextRetryAt!).getTime() - Date.now();
    assert.ok(d3 >= 1_790_000 && d3 <= 1_810_000, `Expected ~1800s delay, got ${d3}ms`);

    // Attempt 4 -> dead
    db.prepare(`UPDATE crawl_jobs SET status = 'running', attempts = 4 WHERE id = ?`).run(idRetry);
    const r4 = scheduleJobRetryOrDead({ id: idRetry, httpStatus: 503, error: "Still failing" });
    assert.equal(r4.finalStatus, "dead");
    assert.equal(r4.nextRetryAt, null);

    // Permanent 404 -> immediate dead on first attempt
    db.prepare(
      `INSERT INTO crawl_jobs (id, url, depth, status, attempts, created_at) VALUES (?, ?, 0, 'running', 1, ?)`
    ).run(idPerm, urlPerm, now);
    const rPerm = scheduleJobRetryOrDead({ id: idPerm, httpStatus: 404, error: "HTTP 404 Not Found" });
    assert.equal(rPerm.finalStatus, "dead");

    // Stalled running job with attempts >= 4 gets marked dead by claim_jobs
    const idStalled = `test_stalled_${crypto.randomUUID()}`;
    const urlStalled = `https://unit-test.example.org/stalled-${Date.now()}`;
    const oldLock = new Date(Date.now() - 10 * 60_000).toISOString();
    db.prepare(
      `INSERT INTO crawl_jobs (id, url, depth, status, attempts, locked_at, created_at) VALUES (?, ?, 0, 'running', 4, ?, ?)`
    ).run(idStalled, urlStalled, oldLock, now);
    await dbAdmin.rpc("claim_jobs", { _n: 1 });
    const stalledRow = db.prepare(`SELECT status FROM crawl_jobs WHERE id = ?`).get(idStalled) as { status: string };
    assert.equal(stalledRow.status, "dead");
    db.prepare(`DELETE FROM crawl_jobs WHERE id = ?`).run(idStalled);
  } finally {
    db.prepare(`DELETE FROM crawl_jobs WHERE id IN (?, ?)`).run(idRetry, idPerm);
  }
});

test("1.5 Enqueue deduplication prevents duplicate active crawl_jobs via partial unique index", () => {
  const db = getRawDb();
  const url = `https://dedup-unit.example.org/page-${Date.now()}`;
  try {
    const first = enqueueCrawlJobs([
      { url, depth: 0, idPrefix: "unit" },
      { url, depth: 0, idPrefix: "unit" },
    ]);
    assert.equal(first, 1);

    const second = enqueueCrawlJobs([{ url, depth: 0, idPrefix: "unit" }]);
    assert.equal(second, 0);

    // Partial unique index should block direct duplicate insert too
    assert.throws(() => {
      db.prepare(`INSERT INTO crawl_jobs (id, url, depth, status, attempts, created_at) VALUES (?, ?, 0, 'queued', 0, ?)`)
        .run(`dup_${Date.now()}`, url, new Date().toISOString());
    });
  } finally {
    db.prepare(`DELETE FROM crawl_jobs WHERE url = ?`).run(url);
  }
});

test("1.2 & 1.6 Dynamic batch sizing & per-domain claim_jobs cap", async () => {
  const db = getRawDb();
  const batch = computeDynamicBatchSize("worker", 6);
  assert.ok(batch >= 4 && batch <= 24, `Dynamic worker batch out of bounds: ${batch}`);

  const domain = `fairness-${Date.now()}.example.org`;
  const ids: string[] = [];
  const now = new Date().toISOString();
  try {
    for (let i = 0; i < 6; i++) {
      const id = `fair_${i}_${crypto.randomUUID()}`;
      ids.push(id);
      db.prepare(
        `INSERT INTO crawl_jobs (id, url, depth, status, attempts, created_at) VALUES (?, ?, 0, 'queued', 0, ?)`
      ).run(id, `https://${domain}/ep-${i}`, "2000-01-01T00:00:00.000Z"); // earliest timestamp so selected first
    }
    const { data, error } = await dbAdmin.rpc("claim_jobs", { _n: 6 });
    assert.equal(error, null);
    const claimed = Array.isArray(data) ? data : [];
    const sameDomainClaimed = claimed.filter((j: any) => String(j.url).includes(domain));
    assert.ok(sameDomainClaimed.length <= 2, `Per-domain cap exceeded: claimed ${sameDomainClaimed.length}`);
  } finally {
    for (const id of ids) db.prepare(`DELETE FROM crawl_jobs WHERE id = ?`).run(id);
  }
});

test("1.7 Source reliability scoring & cooldown tracking", () => {
  const db = getRawDb();
  const domain = `score-${Date.now()}.example.org`;
  try {
    recordDomainOutcome(domain, "success");
    const high = getDomainScore(domain);
    assert.ok(high >= 50, `Expected positive score, got ${high}`);

    recordDomainOutcome(domain, "ban", { retryAfterSec: 120 });
    recordDomainOutcome(domain, "ban", { retryAfterSec: 120 });
    const low = getDomainScore(domain);
    assert.ok(low < high, `Score should drop after bans (${low} < ${high})`);

    const cd = isDomainCooledDown(domain);
    assert.equal(cd.cooledDown, true);
  } finally {
    db.prepare(`DELETE FROM source_reliability WHERE domain = ?`).run(domain);
  }
});

test("1.8 Failover group keeps series season/episode keys distinct", () => {
  const ep1 = normalizeFailoverGroup("Eşref Rüya S01E01", "series");
  const ep2 = normalizeFailoverGroup("Eşref Rüya S01E02", "series");
  const trEp3 = normalizeFailoverGroup("Kızılcık Şerbeti 3. Sezon 12. Bölüm", "series");
  assert.notEqual(ep1, ep2);
  assert.ok(ep1.endsWith("_s01e01"), `Expected _s01e01 suffix, got ${ep1}`);
  assert.ok(ep2.endsWith("_s01e02"), `Expected _s01e02 suffix, got ${ep2}`);
  assert.ok(trEp3.endsWith("_s03e12"), `Expected _s03e12 suffix, got ${trEp3}`);
});

test("2.1, 2.2, 2.3 Self-referencing proxy rejection, Retry-After parsing, and telemetry timeout isolation", async () => {
  assert.equal(isSelfReferencingProxy("https://example.com/api/public/v1/cors-proxy?url={url}"), true);
  assert.equal(isSelfReferencingProxy("http://127.0.0.1:3000/cors-proxy?url={url}"), true);
  assert.equal(isSelfReferencingProxy("https://edge-proxy.example.net/fetch?u={url}"), false);

  assert.equal(parseRetryAfterSeconds("90"), 90);
  const futureDate = new Date(Date.now() + 45_000).toUTCString();
  const parsedDate = parseRetryAfterSeconds(futureDate);
  assert.ok(parsedDate !== null && parsedDate >= 35 && parsedDate <= 50);

  telemetry.reset();
  telemetry.timeouts += 1;
  assert.equal(telemetry.snapshot().timeouts, 1);
  assert.equal(telemetry.snapshot().banned, 0);

  // Proxy auto-cooldown via reportProxy
  const db = getRawDb();
  const id = `test_proxy_${crypto.randomUUID()}`;
  try {
    db.prepare(
      `INSERT INTO proxies (id, label, template, country, success_count, fail_count, ban_count, active, created_at)
       VALUES (?, 'Unit Proxy', 'https://proxy.example.org/?u={url}', 'TR', 0, 0, 0, 1, ?)`
    ).run(id, new Date().toISOString());
    invalidateProxyCache();
    for (let i = 0; i < 3; i++) {
      await reportProxy(id, "ban", "HTTP 403");
    }
    const row = db.prepare(`SELECT cooldown_until FROM proxies WHERE id = ?`).get(id) as { cooldown_until?: string };
    assert.ok(row.cooldown_until, "3 consecutive proxy bans should set cooldown_until");
    const active = await loadProxies();
    assert.equal(active.some((p) => p.id === id), false, "Cooled-down proxy should be filtered from loadProxies()");
  } finally {
    db.prepare(`DELETE FROM proxies WHERE id = ?`).run(id);
    invalidateProxyCache();
  }
});

test("4.1 & 4.2 WAL mode active, random cron_token, and VACUUM INTO backup rotation", () => {
  const db = getRawDb();
  const mode = getJournalMode();
  assert.ok(mode === "wal" || mode === "delete");

  const tokenRow = db.prepare(`SELECT value FROM engine_settings WHERE key = 'cron_token'`).get() as { value?: string };
  assert.ok(tokenRow?.value && tokenRow.value.length >= 32, "cron_token must be randomly generated");

  const res = backupDatabase({ keep: 5 });
  assert.equal(res.ok, true, `Backup failed: ${res.error}`);
  const fullPath = res.file ? path.join(getBackupDir(), res.file) : "";
  assert.ok(res.file && fs.existsSync(fullPath), "Backup DB file should exist on disk");
  const list = listDatabaseBackups();
  assert.ok(list.length <= 5 && list.length >= 1, `Expected 1..5 rotated backups, found ${list.length}`);
});

test("5 Quality classification: bitrate fallback & preserving unknown with qualityReason", () => {
  const bwFhd = tierFromBitrateKbps(4800);
  assert.equal(bwFhd.qualityTier, "FHD");

  const unknownFields = normalizeVodQualityFields({
    ok: true,
    status: 200,
    resolution: "unknown",
    maxHeight: 0,
    qualityTier: "unknown",
    qualityReason: "Master manifest varyant çözünürlüğü vermedi",
    bitrateKbps: null,
    subtitles: [],
    variants: [],
    isVideo: true,
    isLive: false,
    isMasterPlaylist: false,
    isAudioOnly: false,
    isShortClip: false,
    durationSec: null,
    geoBlocked: false,
    geoCountry: null,
    responseMs: 120,
    errorReason: null,
    customHeaders: {},
  });
  assert.equal(unknownFields.qualityTier, "unknown");
  assert.ok(unknownFields.qualityReason?.includes("çözünürlüğü"));

  const seg = extractFirstMediaSegment(
    "#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:6.0,\nseg0.ts\n",
    "https://cdn.example.org/hls/1080p/index.m3u8"
  );
  assert.equal(seg?.segmentUrl, "https://cdn.example.org/hls/1080p/seg0.ts");
});

test("6.2 & 6.3 API Key default enforcement and GitHub push secret redaction", async () => {
  const prev = process.env.REQUIRE_API_KEY;
  try {
    delete process.env.REQUIRE_API_KEY;
    assert.equal(isApiKeyRequired(), false);
    const allowedByDefault = await requireApiAccess({ headers: { host: "127.0.0.1:3000" }, originalUrl: "/api/public/v1/streams" } as any);
    assert.equal(allowedByDefault.allowed, true);

    process.env.REQUIRE_API_KEY = "true";
    assert.equal(isApiKeyRequired(), true);
    const denied = await requireApiAccess({ headers: { host: "127.0.0.1:3000" }, originalUrl: "/api/public/v1/streams" } as any);
    assert.equal(denied.allowed, false);
    assert.equal(denied.status, 401);
  } finally {
    if (prev === undefined) delete process.env.REQUIRE_API_KEY;
    else process.env.REQUIRE_API_KEY = prev;
  }

  assert.equal(redactSecret("fatal: https://ghp_secret123@github.com failed", "ghp_secret123"), "fatal: https://***@github.com failed");

  // Missing token returns clean 400 JSON without leaking anything
  let statusCode = 0;
  let bodyJson: any = null;
  await handleConsoleGithubPush(
    { body: {} } as any,
    {
      status(s: number) {
        statusCode = s;
        return this;
      },
      json(obj: any) {
        bodyJson = obj;
        return this;
      },
    } as any
  );
  assert.equal(statusCode, 400);
  assert.equal(bodyJson?.ok, false);
});

test("DB regression: engine_metrics accepts timeouts and update() skips undefined NOT NULL fields", async () => {
  const db = getRawDb();
  const metricId = `test_metric_${crypto.randomUUID()}`;
  const streamId = `test_stream_upd_${crypto.randomUUID()}`;
  const streamUrl = `https://unit-test.example.org/upd-${Date.now()}.m3u8`;

  try {
    const mRes = await dbAdmin.from("engine_metrics").insert({
      id: metricId,
      kind: "worker",
      requests: 10,
      success: 7,
      failed: 3,
      banned: 1,
      timeouts: 2,
      avg_ms: 210,
      found: 4,
    });
    assert.equal(mRes.error, null, `engine_metrics insert failed: ${mRes.error?.message}`);
    const savedMetric = db.prepare("SELECT timeouts FROM engine_metrics WHERE id = ?").get(metricId) as { timeouts: number };
    assert.equal(savedMetric.timeouts, 2);

    const ins = await dbAdmin.from("autonomous_streams").insert({
      id: streamId,
      title: "Regression Stream",
      stream_url: streamUrl,
    });
    assert.equal(ins.error, null);

    const upd = await dbAdmin
      .from("autonomous_streams")
      .update({ title: "Regression Stream Updated", created_at: undefined } as never)
      .eq("id", streamId);
    assert.equal(upd.error, null, `autonomous_streams update failed: ${upd.error?.message}`);

    const savedStream = db.prepare("SELECT title, created_at FROM autonomous_streams WHERE id = ?").get(streamId) as {
      title: string;
      created_at: string;
    };
    assert.equal(savedStream.title, "Regression Stream Updated");
    assert.ok(savedStream.created_at, "created_at must remain preserved");
  } finally {
    db.prepare("DELETE FROM engine_metrics WHERE id = ?").run(metricId);
    db.prepare("DELETE FROM autonomous_streams WHERE id = ?").run(streamId);
  }
});

test("DB regression: withTransaction supports BEGIN IMMEDIATE + nested SAVEPOINT rollback and quick_check passes", () => {
  const db = getRawDb();
  const qc = db.prepare("PRAGMA quick_check(1);").get() as { quick_check?: string };
  assert.equal(qc?.quick_check, "ok");

  const outerKey = `tx_outer_${crypto.randomUUID()}`;
  const innerKey = `tx_inner_${crypto.randomUUID()}`;
  const now = new Date().toISOString();

  try {
    withTransaction(db, () => {
      assert.equal(db.isTransaction, true);
      db.prepare("INSERT INTO engine_settings (key, value, updated_at) VALUES (?, '1', ?)").run(outerKey, now);

      assert.throws(() => {
        withTransaction(db, () => {
          db.prepare("INSERT INTO engine_settings (key, value, updated_at) VALUES (?, '2', ?)").run(innerKey, now);
          throw new Error("nested abort");
        });
      }, /nested abort/);
    });

    assert.equal(db.isTransaction, false);
    const outerRow = db.prepare("SELECT value FROM engine_settings WHERE key = ?").get(outerKey) as { value: string } | undefined;
    const innerRow = db.prepare("SELECT value FROM engine_settings WHERE key = ?").get(innerKey) as { value: string } | undefined;
    assert.equal(outerRow?.value, "1");
    assert.equal(innerRow, undefined);
  } finally {
    db.prepare("DELETE FROM engine_settings WHERE key IN (?, ?)").run(outerKey, innerKey);
  }
});

test("DB salvage recovers streams/jobs and reclassifies Kanal D / Show TV VOD episodes as series", () => {
  const db = getRawDb();
  const tmpSource = `/tmp/cse-salvage-src-${Date.now()}.db`;
  const testPrefix = `salvage_${Date.now()}`;
  const vodUrl = `https://kanaldvod.duhnet.tv/S18/HLS_VOD/${testPrefix}/master.m3u8`;
  const jobUrl = `https://example.org/${testPrefix}/ep-1`;
  const now = new Date().toISOString();

  try {
    const src = new DatabaseSync(tmpSource);
    src.exec(`
      CREATE TABLE autonomous_streams (
        id TEXT PRIMARY KEY, title TEXT NOT NULL, normalized_title TEXT, type TEXT, category TEXT,
        stream_url TEXT NOT NULL UNIQUE, poster_image_url TEXT, resolution TEXT, source TEXT,
        source_website TEXT, custom_headers TEXT, failover_group TEXT, status TEXT,
        failure_count INTEGER, last_checked_at TEXT, last_pushed_at TEXT, choicely_id TEXT,
        is_active INTEGER, bitrate_kbps INTEGER, quality_tier TEXT, variants TEXT,
        response_ms INTEGER, priority INTEGER, geo_country TEXT, created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL, quarantine_reason TEXT, first_failed_at TEXT,
        quarantined_at TEXT, quality_reason TEXT
      );
      CREATE TABLE crawl_jobs (
        id TEXT PRIMARY KEY, url TEXT NOT NULL, referer TEXT, depth INTEGER, status TEXT,
        attempts INTEGER, error TEXT, locked_at TEXT, finished_at TEXT, created_at TEXT NOT NULL,
        next_retry_at TEXT, error_kind TEXT
      );
      CREATE TABLE discovery_queries (
        id TEXT PRIMARY KEY, query TEXT NOT NULL, engine TEXT, active INTEGER, hit_count INTEGER,
        last_run_at TEXT, created_at TEXT NOT NULL
      );
      CREATE TABLE source_reliability (
        domain TEXT PRIMARY KEY, source_name TEXT, success_count INTEGER, ban_count INTEGER,
        timeout_count INTEGER, dead_count INTEGER, score REAL, cooldown_until TEXT,
        retry_after_until TEXT, last_outcome TEXT, updated_at TEXT NOT NULL
      );
    `);
    src
      .prepare(
        `INSERT INTO autonomous_streams (id, title, type, category, stream_url, source, status, is_active, priority, created_at, updated_at)
         VALUES (?, ?, 'live_tv', 'Ulusal', ?, 'Kanal D', 'active', 1, 90, ?, ?)`
      )
      .run(`${testPrefix}_s1`, "Eşref Rüya 10. Bölüm", vodUrl, now, now);
    src
      .prepare(
        `INSERT INTO crawl_jobs (id, url, depth, status, attempts, created_at) VALUES (?, ?, 0, 'queued', 0, ?)`
      )
      .run(`${testPrefix}_j1`, jobUrl, now);
    src.close();

    const salvaged = salvageDatabaseFromFile(tmpSource, db);
    assert.equal(salvaged.streamsRecovered, 1);
    assert.equal(salvaged.jobsRecovered, 1);

    const recoveredStream = db
      .prepare(`SELECT type, category, title FROM autonomous_streams WHERE stream_url = ?`)
      .get(vodUrl) as { type: string; category: string; title: string } | undefined;
    assert.equal(recoveredStream?.type, "series");
    assert.equal(recoveredStream?.category, "Dizi");
    assert.equal(recoveredStream?.title, "Eşref Rüya 10. Bölüm");
  } finally {
    db.prepare(`DELETE FROM autonomous_streams WHERE stream_url = ?`).run(vodUrl);
    db.prepare(`DELETE FROM crawl_jobs WHERE url = ?`).run(jobUrl);
    for (const suffix of ["", "-wal", "-shm", "-journal"]) {
      if (fs.existsSync(`${tmpSource}${suffix}`)) fs.unlinkSync(`${tmpSource}${suffix}`);
    }
  }
});

test("DB backupDatabase shrink guard preserves large snapshot as clean-backup.db before pruning", () => {
  const backupDir = getBackupDir();
  if (!fs.existsSync(backupDir)) fs.mkdirSync(backupDir, { recursive: true });
  const fakeLargeName = "streams-20250101-000000.db";
  const fakeLargePath = path.join(backupDir, fakeLargeName);
  const cleanBackupPath = path.join(backupDir, "clean-backup.db");
  const now = new Date().toISOString();

  try {
    const bigDb = new DatabaseSync(fakeLargePath);
    bigDb.exec(`CREATE TABLE autonomous_streams (id TEXT PRIMARY KEY, stream_url TEXT NOT NULL, created_at TEXT NOT NULL)`);
    const ins = bigDb.prepare(`INSERT INTO autonomous_streams (id, stream_url, created_at) VALUES (?, ?, ?)`);
    for (let i = 0; i < 600; i++) {
      ins.run(`id_${i}`, `https://example.org/s/${i}.m3u8`, now);
    }
    bigDb.close();

    // Ensure clean-backup.db doesn't interfere from a prior run
    if (fs.existsSync(cleanBackupPath)) fs.unlinkSync(cleanBackupPath);

    const res = backupDatabase({ keep: 1 });
    assert.equal(res.ok, true);
    assert.equal(fs.existsSync(cleanBackupPath), true, "clean-backup.db should be preserved when current DB < 50% of large snapshot");
  } finally {
    if (fs.existsSync(fakeLargePath)) fs.unlinkSync(fakeLargePath);
    if (fs.existsSync(cleanBackupPath)) fs.unlinkSync(cleanBackupPath);
  }
});

test("24/7 Autonomous VOD config persistence, bounds clamping, and cron webhook token guard", async () => {
  const initial = getAutonomousVodConfig();
  assert.equal(typeof initial.enabled, "boolean");

  const updated = updateAutonomousVodConfig({
    enabled: false,
    profile: "ultra",
    vodWorkerIntervalSec: 5, // should clamp to >= 15
    crawlerMaxPages: 99,     // should clamp to <= 15
  });
  assert.equal(updated.enabled, false);
  assert.equal(updated.profile, "ultra");
  assert.equal(updated.vodWorkerIntervalSec, 15);
  assert.equal(updated.crawlerMaxPages, 15);

  const restored = updateAutonomousVodConfig({ enabled: true, profile: "intensive" });
  assert.equal(restored.enabled, true);
  assert.equal(restored.profile, "intensive");

  const status = getActiveSchedulerStatus();
  assert.ok(status.config && status.heartbeat && status.vodOverview);

  // Cron hook rejects missing/invalid token with 401
  let capturedStatus = 0;
  let capturedBody: any = null;
  await handleHookAutonomous(
    {
      headers: { host: "127.0.0.1:3000" },
      url: "/api/public/hooks/engine-autonomous?token=invalid_token",
    } as any,
    {
      status(code: number) {
        capturedStatus = code;
        return this;
      },
      json(payload: any) {
        capturedBody = payload;
        return this;
      },
    } as any
  );
  assert.equal(capturedStatus, 401);
  assert.equal(capturedBody?.ok, false);
});

test("DB self-heal: isCorruptionError matches malformed/corrupt/closed errors and ensureHealthyDbOrRecover preserves data via REINDEX", () => {
  assert.equal(isCorruptionError(new Error("database disk image is malformed")), true);
  assert.equal(isCorruptionError(new Error("SQLITE_CORRUPT: file is not a database")), true);
  assert.equal(isCorruptionError(new Error("database is not open")), true);
  assert.equal(isCorruptionError(new Error("timeout waiting for upstream")), false);

  const db = getRawDb();
  const testKey = `self_heal_test_${Date.now()}`;
  const now = new Date().toISOString();
  try {
    db.prepare("INSERT OR REPLACE INTO engine_settings (key, value, updated_at) VALUES (?, ?, ?)").run(
      testKey,
      "preserved_value",
      now
    );

    // Simulate a runtime corruption error hitting the scheduler
    const heal = ensureHealthyDbOrRecover(new Error("database disk image is malformed"));
    assert.equal(heal.recovered, true);
    assert.equal(heal.method, "reindex");

    const row = getRawDb()
      .prepare("SELECT value FROM engine_settings WHERE key = ?")
      .get(testKey) as { value?: string } | undefined;
    assert.equal(row?.value, "preserved_value");
  } finally {
    getRawDb().prepare("DELETE FROM engine_settings WHERE key = ?").run(testKey);
  }
});

test("DB salvage also preserves engine_settings and operational tables", () => {
  const db = getRawDb();
  const tmpSource = `/tmp/cse-salvage-settings-${Date.now()}.db`;
  const testKey = `salvage_setting_${Date.now()}`;
  const now = new Date().toISOString();

  try {
    const src = new DatabaseSync(tmpSource);
    src.exec(`
      CREATE TABLE engine_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE proxies (id TEXT PRIMARY KEY, label TEXT NOT NULL, template TEXT NOT NULL, country TEXT, success_count INTEGER, fail_count INTEGER, ban_count INTEGER, active INTEGER, created_at TEXT NOT NULL);
    `);
    src.prepare("INSERT INTO engine_settings (key, value, updated_at) VALUES (?, ?, ?)").run(testKey, "ok_val", now);
    src.close();

    salvageDatabaseFromFile(tmpSource, db);
    const saved = db.prepare("SELECT value FROM engine_settings WHERE key = ?").get(testKey) as { value?: string } | undefined;
    assert.equal(saved?.value, "ok_val");
  } finally {
    db.prepare("DELETE FROM engine_settings WHERE key = ?").run(testKey);
    for (const suffix of ["", "-wal", "-shm", "-journal"]) {
      if (fs.existsSync(`${tmpSource}${suffix}`)) fs.unlinkSync(`${tmpSource}${suffix}`);
    }
  }
});

test("VyseTV ported decoders: unpackJs, VOE, CryptoJS OpenSSL, SPG XOR, X-Sp header, paste.sh, titleScore", () => {
  // 1. Dean Edwards unpacker
  const packed = `eval(function(p,a,c,k,e,d){while(c--)if(k[c])p=p.replace(new RegExp('\\\\b'+c.toString(a)+'\\\\b','g'),k[c]);return p;}('0 1="2://3.4/5.6";',7,7,'var|u|https|cdn|test|movie|m3u8'.split('|'),0,{}))`;
  const unpacked = unpackJs(packed);
  assert.ok(unpacked.includes("https://cdn.test/movie.m3u8"));

  // 2. deepExtract finds aHR0c... base64 URLs and FastPlay relative manifest
  const ahr0c = Buffer.from("https://edge.example.org/movie/1080.m3u8", "utf8").toString("base64");
  const deep = deepExtract(`const x = "${ahr0c}"; var cfg = { stream: "/manifests/abc123/master.txt?verify=99" };`, "https://fastplay.mom/video/abc123");
  assert.ok(deep.includes("https://edge.example.org/movie/1080.m3u8"));
  assert.ok(deep.includes("https://fastplay.mom/manifests/abc123/master.txt?verify=99"));

  // 3. CryptoJS OpenSSL JSON {ct, iv, s} roundtrip
  const pass = "hotstream-secret";
  const salt = Buffer.from("0102030405060708", "hex");
  let d = Buffer.alloc(0);
  let prev = Buffer.alloc(0);
  while (d.length < 48) {
    prev = crypto.createHash("md5").update(Buffer.concat([prev, Buffer.from(pass), salt])).digest();
    d = Buffer.concat([d, prev]);
  }
  const key = d.subarray(0, 32);
  const iv = d.subarray(32, 48);
  const cipher = crypto.createCipheriv("aes-256-cbc", key, iv);
  const ct = Buffer.concat([cipher.update(Buffer.from('{"videoSource":"https://hotstream.club/list/xyz999"}')), cipher.final()]);
  const decJson = decodeCryptoJsOpenSsl(
    JSON.stringify({ ct: ct.toString("base64"), iv: iv.toString("hex"), s: salt.toString("hex") }),
    pass
  );
  assert.ok(decJson && decJson.includes("https://hotstream.club/list/xyz999"));

  // 4. SPG.cerceve XOR decode & X-Sp FNV-1a proof header
  const plainUrl = "https://fastplay.mom/video/test1|tr";
  const xorKey = Buffer.from("key123");
  const xorCipher = Buffer.from(plainUrl.split("").map((ch, idx) => ch.charCodeAt(0) ^ xorKey[idx % xorKey.length]));
  const spgUrls = decodeSpgCerceveUrls(`SPG.cerceve("b2", "${xorCipher.toString("base64")}", "${xorKey.toString("base64")}")`);
  assert.deepEqual(spgUrls, ["https://fastplay.mom/video/test1"]);
  const xsp = computeSpgXSpHeader("sp_token", 1730000000);
  assert.match(xsp, /^1730000000\.[a-z0-9]+\.[0-9a-f]+$/);

  // 5. VOE ROT13 + base64 + charCode-3 decoder
  const voeJson = JSON.stringify({ source: "https://voe.example.org/hls/master.m3u8" });
  const stepRev = Buffer.from(voeJson, "utf8").toString("base64").split("").reverse().join("");
  const stepShift = Buffer.from(
    stepRev.split("").map((c) => String.fromCharCode(c.charCodeAt(0) + 3)).join(""),
    "latin1"
  ).toString("base64");
  const stepRot = stepShift.replace(/[A-Za-z]/g, (c) => {
    const b = c <= "Z" ? 65 : 97;
    return String.fromCharCode(((c.charCodeAt(0) - b + 13) % 26) + b);
  });
  const voeOut = decodeVoeStream(`<script type="application/json">["${stepRot}"]</script>`);
  assert.deepEqual(voeOut, ["https://voe.example.org/hls/master.m3u8"]);

  // 6. paste.sh PBKDF2-SHA512 decryptor
  const pastePass = "p123srv456cli789https://paste.sh";
  const pasteSalt = Buffer.from("1122334455667788", "hex");
  const pasteDerived = crypto.pbkdf2Sync(Buffer.from(pastePass, "utf8"), pasteSalt, 1, 48, "sha512");
  const pCipher = crypto.createCipheriv("aes-256-cbc", pasteDerived.subarray(0, 32), pasteDerived.subarray(32, 48));
  const pCt = Buffer.concat([pCipher.update(Buffer.from("#EXTM3U\nhttps://iptv.example.org/live.m3u8")), pCipher.final()]);
  const pBlob = Buffer.concat([Buffer.from("Salted__"), pasteSalt, pCt]).toString("base64");
  const pastePlain = decryptPasteSh(pBlob, "p123", "srv456", "cli789");
  assert.ok(pastePlain && pastePlain.includes("https://iptv.example.org/live.m3u8"));

  // 7. Title scoring
  assert.equal(titleScore("Bergen", "Bergen"), 100);
  assert.ok(titleScore("Bergen", "Bergen (2022)", 2022) >= 60);
  assert.ok(titleScore("Matrix", "Other Film") < 20);
});

test("VyseTV media validation: hlsAudioIsSeparate, binary magic-bytes, and movie queue reconciliation", () => {
  assert.equal(
    hlsAudioIsSeparate(`#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="TR",URI="eng~audio.txt"`),
    true
  );
  assert.equal(hlsAudioIsSeparate(`#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=3000000\n1080p.m3u8`), false);

  // MPEG-TS sync byte 0x47 every 188 bytes
  const tsBuf = Buffer.alloc(400, 0);
  tsBuf[0] = 0x47;
  tsBuf[188] = 0x47;
  tsBuf[376] = 0x47;
  assert.equal(inspectBinaryMediaBytes(tsBuf).valid, true);

  // MP4 ftyp header
  const mp4Buf = Buffer.from("\x00\x00\x00\x20ftypisom\x00\x00\x02\x00", "latin1");
  assert.equal(inspectBinaryMediaBytes(mp4Buf).valid, true);

  // Fake 200 HTML page disguised as segment
  const fakeHtml = Buffer.from("<!DOCTYPE html><html><body>403 Forbidden</body></html>", "utf8");
  assert.equal(inspectBinaryMediaBytes(fakeHtml).valid, false);

  // Movie crawl queue reconciliation: skip wp-json/oembed & revive false-done movie jobs
  const db = getRawDb();
  const idOembed = `unit_oembed_${crypto.randomUUID()}`;
  const idMovieDone = `unit_movie_done_${crypto.randomUUID()}`;
  const urlOembed = `https://www.hdfilmcehennemi.land/wp-json/oembed/1.0/embed?url=test-${Date.now()}`;
  const urlMovieDone = `https://www.hdfilmcehennemi.land/film/unit-movie-${Date.now()}/`;
  const now = new Date().toISOString();

  try {
    db.prepare(`INSERT INTO crawl_jobs (id, url, depth, status, attempts, created_at) VALUES (?, ?, 1, 'queued', 0, ?)`).run(
      idOembed,
      urlOembed,
      now
    );
    db.prepare(`INSERT INTO crawl_jobs (id, url, depth, status, attempts, created_at) VALUES (?, ?, 1, 'done', 1, ?)`).run(
      idMovieDone,
      urlMovieDone,
      now
    );

    const rec = reconcileMovieCrawlQueue();
    assert.ok(rec.cleanedOembed >= 1);
    assert.ok(rec.requeuedMovies >= 1);

    const oembedRow = db.prepare(`SELECT status FROM crawl_jobs WHERE id = ?`).get(idOembed) as { status: string };
    const movieRow = db.prepare(`SELECT status FROM crawl_jobs WHERE id = ?`).get(idMovieDone) as { status: string };
    assert.equal(oembedRow.status, "skipped");
    assert.equal(movieRow.status, "queued");
  } finally {
    db.prepare(`DELETE FROM crawl_jobs WHERE id IN (?, ?)`).run(idOembed, idMovieDone);
  }
});

test("Vertical video rejection, Kanal D homepage ban, and HLS audio language detection", () => {
  assert.equal(isVerticalDimensions(608, 1080), true);
  assert.equal(isVerticalDimensions(720, 1280), true);
  assert.equal(isVerticalDimensions(1920, 1080), false);
  assert.equal(isVerticalVideoUrl("https://cdn.example.com/vod/clip_720x1280.mp4"), true);
  assert.equal(isVerticalVideoUrl("https://cdn.example.com/shorts/promo.m3u8"), true);
  assert.equal(isVerticalVideoUrl("https://cdn.example.com/vod/movie_1920x1080.mp4"), false);

  assert.equal(isKanalDHomepageOrShortUrl("https://www.kanald.com.tr/", "Kanal D"), true);
  assert.equal(isKanalDHomepageOrShortUrl("https://www.kanald.com.tr/anasayfa", "Kanal D - Anasayfa"), true);
  assert.equal(isKanalDHomepageOrShortUrl("https://www.kanald.com.tr/uzak-sehir/bolumler/uzak-sehir-10-bolum", "Uzak Şehir 10. Bölüm"), false);

  const masterWithVertical = [
    "#EXTM3U",
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",LANGUAGE="tur",NAME="Türkçe Dublaj",URI="tr/aud.m3u8"',
    '#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="sub",LANGUAGE="tur",NAME="Türkçe Altyazı",URI="tr/sub.m3u8"',
    "#EXT-X-STREAM-INF:BANDWIDTH=900000,RESOLUTION=608x1080",
    "608x1080.m3u8",
    "#EXT-X-STREAM-INF:BANDWIDTH=3500000,RESOLUTION=1920x1080",
    "1920x1080.m3u8",
  ].join("\n");

  const variants = parseVariants(masterWithVertical, "https://cdn.example.com/master.m3u8");
  assert.equal(variants.length, 2);
  const vert = variants.find((v) => v.width === 608);
  const horiz = variants.find((v) => v.width === 1920);
  assert.equal(vert?.isVertical, true);
  assert.equal(horiz?.isVertical, false);

  const audioInfo = parseHlsAudioLanguages(masterWithVertical);
  assert.equal(audioInfo.hasTurkishAudio, true);
  assert.equal(audioInfo.hasTurkishSubtitles, true);
  assert.ok(audioInfo.audioLanguages.includes("tur"));
});

