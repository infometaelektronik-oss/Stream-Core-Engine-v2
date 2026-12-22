import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import {
  CoreStreamIntelligenceEngine,
  CoreStreamSQLiteRepository,
  CoreStreamSafeProbe,
  UniversalDiscoveryEngine,
  createMediaSource,
  deduplicateSources,
  detectCategory,
  detectProtocol,
} from "../../../CORE_STREAM_AUTONOMOUS_ENGINE";
import { createSmartFetchAdapter, isSafePublicResearchUrl } from "./autonomous-engine.server";

test("CORE_STREAM_AUTONOMOUS_ENGINE utilities detect protocol, category, and deduplicate URLs", () => {
  assert.equal(detectProtocol("https://example.com/live/master.m3u8"), "hls");
  assert.equal(detectProtocol("magnet:?xt=urn:btih:abcdef"), "magnet");
  assert.equal(detectCategory("Yeni Dizi 1. Sezon 2. Bölüm"), "series");
  assert.equal(detectCategory("Full Movie 2026"), "movie");

  const deduped = deduplicateSources([
    createMediaSource("https://EXAMPLE.COM/film/abc/", { title: "ABC" }),
    createMediaSource("https://example.com/film/abc#frag", { title: "ABC dup" }),
  ]);
  assert.equal(deduped.length, 1);
  assert.equal(deduped[0].url, "https://example.com/film/abc");
});

test("IPTV and DuckDuckGo stay disabled and SSRF/magnet URLs are blocked", async () => {
  const discovery = new UniversalDiscoveryEngine();
  discovery.registerProvider({ name: "duckduckgo", enabled: true, async search() { return []; } });
  discovery.registerProvider({ name: "iptv_org", enabled: true, async search() { return []; } });
  discovery.enableProvider("duckduckgo");
  discovery.enableProvider("iptv_org");

  const states = discovery.getProviders();
  assert.equal(states.find((p) => p.name === "duckduckgo")?.enabled, false);
  assert.equal(states.find((p) => p.name === "iptv_org")?.enabled, false);

  assert.equal(isSafePublicResearchUrl("https://www.trtizle.com/"), true);
  assert.equal(isSafePublicResearchUrl("http://127.0.0.1:3000/api/console/overview"), false);
  assert.equal(isSafePublicResearchUrl("http://169.254.169.254/latest/meta-data/"), false);
  assert.equal(isSafePublicResearchUrl("http://192.168.1.1/admin"), false);
  assert.equal(isSafePublicResearchUrl("https://duckduckgo.com/?q=film"), false);
  assert.equal(isSafePublicResearchUrl("https://iptv-org.github.io/iptv/index.m3u"), false);
  assert.equal(isSafePublicResearchUrl("magnet:?xt=urn:btih:12345"), false);
  assert.equal(isSafePublicResearchUrl("https://www.trtizle.com/%7B%7Bhref%7D%7D"), false);
  assert.equal(isSafePublicResearchUrl("https://www.trtizle.com/%7B%7B%20Email%20%7D%7D"), false);
  assert.equal(isSafePublicResearchUrl("https://www.trtizle.com/tr/change-password"), false);

  let called = false;
  const adapter = createSmartFetchAdapter(async () => {
    called = true;
    return { status: 200, text: "", headers: new Headers(), ms: 1, profile: "test", viaProxy: null, blocked: false, errorKind: "ok" };
  });
  const blockedRes = await adapter.request({ url: "http://127.0.0.1:8080/secret", method: "HEAD", timeoutMs: 1000 });
  assert.equal(blockedRes.blocked, true);
  assert.equal(called, false);
});

test("CoreStreamIntelligenceEngine runs full discovery -> AI enrich -> probe -> SQLite round-trip", async () => {
  const memDb = new DatabaseSync(":memory:");
  const repo = new CoreStreamSQLiteRepository({
    exec: (sql) => memDb.exec(sql),
    prepare: (sql) => {
      const stmt = memDb.prepare(sql);
      return {
        run: (...params) => stmt.run(...(params as any[])),
        get: (...params) => stmt.get(...(params as any[])),
        all: (...params) => stmt.all(...(params as any[])),
      };
    },
  });

  const discovery = new UniversalDiscoveryEngine({
    maxResults: 10,
    concurrency: 2,
    retryAttempts: 1,
    retryDelayMs: 50,
    validationTimeoutMs: 5000,
    monitoringIntervalMs: 60000,
    allowMagnet: false,
  });

  discovery.registerProvider({
    name: "test_vod",
    enabled: true,
    async search() {
      return [
        createMediaSource("https://www.trtizle.com/film/ornek", { title: "Örnek Film", category: "movie" }, "test_vod"),
        createMediaSource("magnet:?xt=urn:btih:should_be_dropped", { title: "Magnet", category: "movie" }, "test_vod"),
      ];
    },
  });

  const probe = new CoreStreamSafeProbe({
    async request() {
      return { status: 200, headers: { "content-type": "text/html" } };
    },
  });

  const engine = new CoreStreamIntelligenceEngine(discovery, probe, repo, {
    async enrich(src) {
      return { country: "TR", language: "tr", tags: [src.provider || "test"] };
    },
    async evaluate() {
      return 90;
    },
  });

  await engine.initialize();
  const result = await engine.run({ category: "movie" });

  assert.equal(result.discovered, 1); // magnet dropped
  assert.equal(result.validated, 1);
  assert.equal(result.valid, 1);

  const saved = await repo.findFiltered({ status: "valid", category: "movie", limit: 10 });
  assert.equal(saved.total, 1);
  assert.equal(saved.items[0].provider, "test_vod");
  assert.equal(saved.items[0].metadata.country, "TR");
  assert.equal(saved.items[0].healthScore, 95); // avg(100, 90)

  const summary = await repo.getSummary();
  assert.equal(summary.total, 1);
  assert.equal(summary.valid, 1);

  const runRec = await repo.recordRun({
    queryJson: JSON.stringify({ category: "movie" }),
    discovered: result.discovered,
    validated: result.validated,
    valid: result.valid,
    unavailable: result.unavailable,
    restricted: result.restricted,
    errors: result.errors,
    durationMs: 42,
    source: "test",
  });
  const runs = await repo.getRecentRuns(5);
  assert.equal(runs.length, 1);
  assert.equal(runs[0].id, runRec.id);

  assert.equal(await repo.deleteById(saved.items[0].id), true);
  assert.equal((await repo.getAll()).length, 0);
  memDb.close();
});
