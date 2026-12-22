import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import {
  ChannelClassificationAgent,
  CoreStreamAgentCoordinator,
  CoreStreamDRMIntelligence,
  CoreStreamOrchestrator,
  MediaAnalysisAgent,
  StreamValidationAgent,
  UniversalDiscoveryEngine,
  detectDRM,
  inferProtocol,
} from "../../../CORE_STREAM_AUTONOMOUS_MASTER";
import {
  AuthorizedEnvDrmLicenseAdapter,
  CoreStreamMasterSQLiteRepository,
  DeduplicationAgent,
  RecoveryAgent,
} from "./master-engine.server";

test("detectDRM and inferProtocol accurately classify HLS, DASH, Widevine, PlayReady, FairPlay, ClearKey, and non-manifest HTML", () => {
  assert.equal(inferProtocol("https://cdn.example.com/live/master.m3u8"), "HLS");
  assert.equal(inferProtocol("https://cdn.example.com/live/manifest.mpd"), "DASH");
  assert.equal(inferProtocol("https://example.com/page.html", "text/html", "<html>hello</html>"), "UNKNOWN");

  assert.equal(detectDRM("#EXTM3U\n#EXT-X-VERSION:3\n#EXTINF:6,\nseg1.ts"), "NONE");
  assert.equal(detectDRM("#EXTM3U\n#EXT-X-KEY:METHOD=NONE"), "NONE");
  assert.equal(detectDRM('<MPD xmlns="urn:mpeg:dash:schema:mpd:2011"><Period/></MPD>'), "NONE");
  assert.equal(detectDRM("<html>Error 404</html>"), "UNKNOWN");
  assert.equal(detectDRM('<ContentProtection schemeIdUri="urn:uuid:edef8ba9-79d6-4ace-a3c8-27dcd51d21ed"/>'), "WIDEVINE");
  assert.equal(detectDRM('<ContentProtection schemeIdUri="urn:uuid:9a04f079-9840-4286-ab92-e65be0885f95"/>'), "PLAYREADY");
  assert.equal(detectDRM('#EXT-X-KEY:METHOD=SAMPLE-AES,URI="skd://asset-key"'), "FAIRPLAY");
  assert.equal(detectDRM('<ContentProtection schemeIdUri="urn:uuid:e2719d58-a985-b3c9-781a-b030af78d30e"/>'), "CLEARKEY");
});

test("Master engine locks IPTV-org and DuckDuckGo disabled and enforces authorized DRM license adapter checks", async () => {
  const discovery = new UniversalDiscoveryEngine();
  discovery.register({ name: "duckduckgo", enabled: true, async discover() { return []; } });
  discovery.register({ name: "iptv_org", enabled: true, async discover() { return []; } });
  const providers = discovery.getProviders();
  assert.equal(providers.find((p) => p.name === "duckduckgo")?.enabled, false);
  assert.equal(providers.find((p) => p.name === "iptv_org")?.enabled, false);

  const drm = new CoreStreamDRMIntelligence();
  const unconfigured = new AuthorizedEnvDrmLicenseAdapter("", "");
  assert.equal(unconfigured.getStatus().configured, false);
  assert.equal(unconfigured.getStatus().mode, "detection_only");

  await assert.rejects(
    () => drm.requestAuthorizedLicense(unconfigured, "WIDEVINE", new ArrayBuffer(4), ""),
    /Yetkili lisans/i
  );
  await assert.rejects(
    () => drm.requestAuthorizedLicense(unconfigured, "WIDEVINE", new ArrayBuffer(4), "sample-token"),
    /DRM_LICENSE_ENDPOINT/i
  );
});

test("CoreStreamOrchestrator runs real agents and persists PREMIUM metadata and analyzed HLS/DASH streams in SQLite", async () => {
  const memDb = new DatabaseSync(":memory:");
  const repo = new CoreStreamMasterSQLiteRepository({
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

  const discovery = new UniversalDiscoveryEngine();
  discovery.register({
    name: "test_provider",
    enabled: true,
    async discover() {
      return [
        {
          name: "TRT Haber Live",
          country: "TR",
          accessTier: "FREE",
          streamUrl: "https://tv-trthaber.medya.trt.com.tr/master.m3u8",
          sourceName: "test_provider",
        },
        {
          name: "Protected DASH Demo",
          country: "TR",
          accessTier: "PREMIUM",
          streamUrl: "https://cdn.example.org/stream.mpd",
          sourceName: "test_provider",
        },
      ];
    },
  });

  const http = {
    async get(url: string) {
      if (url.endsWith(".m3u8")) {
        return {
          status: 200,
          headers: { "content-type": "application/vnd.apple.mpegurl" },
          body: "#EXTM3U\n#EXTINF:6,\nseg.ts",
          finalUrl: url,
        };
      }
      return {
        status: 200,
        headers: { "content-type": "application/dash+xml" },
        body: '<MPD><ContentProtection schemeIdUri="urn:uuid:edef8ba9-79d6-4ace-a3c8-27dcd51d21ed"/></MPD>',
        finalUrl: url,
      };
    },
  };

  const coordinator = new CoreStreamAgentCoordinator();
  coordinator.register(new MediaAnalysisAgent());
  coordinator.register(new ChannelClassificationAgent());
  coordinator.register(new StreamValidationAgent());
  coordinator.register(new DeduplicationAgent(repo));
  coordinator.register(new RecoveryAgent(repo, 5));

  const orchestrator = new CoreStreamOrchestrator(discovery, coordinator, repo, http);
  await orchestrator.initialize();

  const results = await orchestrator.execute({ limit: 10 });
  assert.equal(results.length, 5);

  await repo.recordAgentRuns(results, 25, "test");
  const runs = await repo.getRecentAgentRuns(10);
  assert.equal(runs.length, 5);

  const summary = await repo.getSummary();
  // 2 seeded premium catalog entries (beIN SPORTS 1/2) + 2 discovered streams
  assert.equal(summary.total, 4);
  assert.equal(summary.premiumCount, 3); // beIN 1, beIN 2, Protected DASH Demo
  assert.equal(summary.active, 2);

  const dash = await repo.findFiltered({ drm: "WIDEVINE" });
  assert.equal(dash.total, 1);
  assert.equal(dash.items[0].protocol, "DASH");

  const bein = await repo.findFiltered({ accessTier: "PREMIUM", search: "bein" });
  assert.equal(bein.total, 2);
  assert.equal(bein.items[0].authorized, false);
  assert.equal(bein.items[0].streamUrl, undefined);

  memDb.close();
});
