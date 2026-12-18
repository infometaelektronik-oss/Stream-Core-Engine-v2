import test from "node:test";
import assert from "node:assert/strict";
import {
  ClientCache,
  ClientRequestQueue,
  executeJsonFetch,
  isClientRateLimited,
  resetClientRateLimitCooldown,
} from "./client-cache-queue";

test("ClientCache stores, evicts LRU entries, and tracks TTL/SWR freshness", () => {
  const cache = new ClientCache(10);
  const t0 = 1_000_000;

  cache.set("k1", { ok: 1 }, 5000, 10000, t0);
  const fresh = cache.get<{ ok: number }>("k1", t0 + 1000);
  assert.equal(fresh.hit, true);
  assert.equal(fresh.stale, false);
  assert.equal(fresh.value?.ok, 1);

  const stale = cache.get<{ ok: number }>("k1", t0 + 7000);
  assert.equal(stale.hit, true);
  assert.equal(stale.stale, true);

  const expired = cache.get<{ ok: number }>("k1", t0 + 20000);
  assert.equal(expired.hit, false);

  // Fill beyond maxEntries=10 to verify LRU eviction
  for (let i = 0; i < 12; i++) {
    cache.set(`item-${i}`, i, 5000, 5000, t0);
  }
  const stats = cache.getStats();
  assert.equal(stats.entries, 10);
  assert.ok(stats.evictions >= 2);
});

test("ClientCache invalidatePrefix removes only matching entries", () => {
  const cache = new ClientCache(20);
  cache.set("/api/console/streams?a=1", [1]);
  cache.set("/api/console/streams?a=2", [2]);
  cache.set("/api/console/overview", { total: 5 });

  const removed = cache.invalidatePrefix("/api/console/streams");
  assert.equal(removed, 2);
  assert.equal(cache.get("/api/console/streams?a=1").hit, false);
  assert.equal(cache.get("/api/console/overview").hit, true);
});

test("ClientRequestQueue enforces concurrency limit, respects priority, and deduplicates in-flight keys", async () => {
  const queue = new ClientRequestQueue(2);
  let active = 0;
  let maxObservedActive = 0;
  const executionOrder: string[] = [];

  const makeTask = (id: string, delayMs = 25) => async () => {
    active += 1;
    maxObservedActive = Math.max(maxObservedActive, active);
    executionOrder.push(id);
    await new Promise((r) => setTimeout(r, delayMs));
    active -= 1;
    return id;
  };

  // Start 2 slow normal tasks to saturate concurrency=2, then queue low + high tasks
  const p1 = queue.enqueue(makeTask("first", 30), { priority: "normal" });
  const p2 = queue.enqueue(makeTask("second", 30), { priority: "normal" });
  const pLow = queue.enqueue(makeTask("low-task", 5), { priority: "low" });
  const pHigh = queue.enqueue(makeTask("high-task", 5), { priority: "high" });

  // Deduplication check on identical key
  let singleExecCount = 0;
  const dedupeFn = async () => {
    singleExecCount += 1;
    await new Promise((r) => setTimeout(r, 15));
    return "shared";
  };
  const d1 = queue.enqueue(dedupeFn, { key: "same-url", priority: "high" });
  const d2 = queue.enqueue(dedupeFn, { key: "same-url", priority: "high" });

  const results = await Promise.all([p1, p2, pLow, pHigh, d1, d2]);
  assert.deepEqual(results, ["first", "second", "low-task", "high-task", "shared", "shared"]);
  assert.equal(maxObservedActive, 2);
  assert.equal(singleExecCount, 1);

  const highIdx = executionOrder.indexOf("high-task");
  const lowIdx = executionOrder.indexOf("low-task");
  assert.ok(highIdx < lowIdx, `Expected high-task (${highIdx}) before low-task (${lowIdx})`);
  assert.equal(queue.getStats().deduped, 1);
});

test("executeJsonFetch retries transient 502/HTML/network errors and recovers cleanly", async () => {
  const origFetch = globalThis.fetch;
  try {
    let calls = 0;
    globalThis.fetch = (async () => {
      calls += 1;
      if (calls === 1) {
        return new Response("<html>502 Bad Gateway</html>", {
          status: 502,
          headers: { "content-type": "text/html" },
        });
      }
      if (calls === 2) {
        throw new TypeError("Failed to fetch");
      }
      return new Response(JSON.stringify({ ok: true, recovered: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as typeof fetch;

    const data = await executeJsonFetch<{ ok: boolean; recovered: boolean }>(
      "/api/console/jobs",
      5000,
      "Kuyruk işleri yüklenemedi",
      2,
      10
    );
    assert.equal(calls, 3);
    assert.deepEqual(data, { ok: true, recovered: true });
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("executeJsonFetch retries transient HTML 200 fallback and surfaces explicit JSON error without unnecessary retries", async () => {
  const origFetch = globalThis.fetch;
  try {
    let htmlCalls = 0;
    globalThis.fetch = (async () => {
      htmlCalls += 1;
      if (htmlCalls === 1) {
        return new Response("<!doctype html><html></html>", {
          status: 200,
          headers: { "content-type": "text/html" },
        });
      }
      return new Response(JSON.stringify({ streams: { total: 42 } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as typeof fetch;

    const overview = await executeJsonFetch<{ streams: { total: number } }>(
      "/api/console/overview",
      5000,
      "Genel durum verisi alınamadı",
      2,
      10
    );
    assert.equal(htmlCalls, 2);
    assert.equal(overview.streams.total, 42);

    let errCalls = 0;
    globalThis.fetch = (async () => {
      errCalls += 1;
      return new Response(JSON.stringify({ error: "Özel sunucu hatası" }), {
        status: 400,
        headers: { "content-type": "application/json" },
      });
    }) as typeof fetch;

    await assert.rejects(
      () => executeJsonFetch("/api/console/overview", 5000, "Genel durum verisi alınamadı", 2, 10),
      /Özel sunucu hatası/
    );
    assert.equal(errCalls, 1);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("executeJsonFetch stops retrying on 429 Rate exceeded and trips client cooldown", async () => {
  const origFetch = globalThis.fetch;
  resetClientRateLimitCooldown();
  try {
    let calls = 0;
    globalThis.fetch = (async () => {
      calls += 1;
      return new Response("Rate exceeded", {
        status: 429,
        headers: { "content-type": "text/plain" },
      });
    }) as typeof fetch;

    await assert.rejects(
      () => executeJsonFetch("/api/console/overview", 5000, "Genel durum verisi alınamadı", 3, 10),
      /Rate exceeded/
    );
    assert.equal(calls, 1);
    assert.equal(isClientRateLimited(), true);
  } finally {
    resetClientRateLimitCooldown();
    globalThis.fetch = origFetch;
  }
});
