import test from "node:test";
import assert from "node:assert/strict";
import {
  getAiRoleConfigs,
  saveAiRoleConfig,
  getProviderAvailabilityList,
  getRoleSkillSpec,
  getMultiAiRoleDashboardState,
  aiVerifyStreamPreAdmit,
  aiTriageCrawlJobs,
  aiPlanTvBroNavigation,
  type AiRoleId,
} from "./ai-router.server";
import { autoDeleteDeadStream, getRawDb } from "../db";
import { NOMOS_ZERO_DELETE_POLICY, evaluateAutonomousAction } from "./nomos-guard";

test("role configs expose all 12 operational AI roles backed exclusively by NVIDIA NIM (plus local heuristic fallback)", () => {
  const defaults = getAiRoleConfigs();
  const roleIds: AiRoleId[] = [
    "catalog_audit",
    "active_guard",
    "queue_worker",
    "pending_verify",
    "forum_validator",
    "tvbro_playwright",
    "vod_classifier",
    "discovery_planner",
    "dead_stream_doctor",
    "epg_matcher",
    "playlist_surgeon",
    "quality_shield",
  ];
  for (const id of roleIds) {
    assert.ok(defaults[id], `Missing role ${id}`);
    assert.equal(defaults[id].primaryProvider, "nvidia", `Role ${id} must use nvidia exclusively`);
    assert.ok(defaults[id].fallbackChain.includes("nvidia"));
    assert.ok(defaults[id].fallbackChain.includes("local_heuristic"));
  }

  for (const roleId of Object.keys(defaults) as AiRoleId[]) {
    const spec = getRoleSkillSpec(roleId);
    assert.equal(spec.loaded, true, `Skill file missing for ${roleId}: ${spec.filePath}`);
    assert.ok(spec.rules.includes("Zorunlu Kurallar"), `Skill rules incomplete for ${roleId}`);
  }

  const dash = getMultiAiRoleDashboardState();
  assert.equal(dash.roles.length, 12);
  assert.ok(dash.roles.every((r) => Boolean(r.skillFile) && r.skillLoaded === true));

  // Verify legacy non-NVIDIA provider records in DB are automatically migrated to nvidia
  const db = getRawDb();
  const savedRow = db
    .prepare("SELECT value FROM engine_settings WHERE key = 'ai_role_routing_config'")
    .get() as { value?: string } | undefined;
  try {
    db.prepare(
      "INSERT OR REPLACE INTO engine_settings (key, value, updated_at) VALUES ('ai_role_routing_config', ?, ?)"
    ).run(
      JSON.stringify({
        forum_validator: { primaryProvider: "openai", primaryModel: "gpt-5", enabled: true },
        catalog_audit: { primaryProvider: "claude", primaryModel: "claude-sonnet-5-5", enabled: true },
        queue_worker: { primaryProvider: "gemini", primaryModel: "gemini-helium", enabled: true },
      }),
      new Date().toISOString()
    );
    const migrated = getAiRoleConfigs();
    assert.equal(migrated.forum_validator.primaryProvider, "nvidia");
    assert.equal(migrated.catalog_audit.primaryProvider, "nvidia");
    assert.equal(migrated.queue_worker.primaryProvider, "nvidia");
  } finally {
    if (savedRow?.value) {
      db.prepare(
        "INSERT OR REPLACE INTO engine_settings (key, value, updated_at) VALUES ('ai_role_routing_config', ?, ?)"
      ).run(savedRow.value, new Date().toISOString());
    } else {
      db.prepare("DELETE FROM engine_settings WHERE key = 'ai_role_routing_config'").run();
    }
  }

  const originalForum = structuredClone(defaults.forum_validator);
  try {
    const updated = saveAiRoleConfig({
      forum_validator: {
        primaryProvider: "nvidia",
        primaryModel: "moonshotai/kimi-k3.1-pro",
        enabled: true,
      },
    });
    assert.equal(updated.forum_validator.primaryProvider, "nvidia");
    assert.equal(updated.forum_validator.primaryModel, "moonshotai/kimi-k3.1-pro");
  } finally {
    saveAiRoleConfig({
      forum_validator: {
        primaryProvider: originalForum.primaryProvider,
        primaryModel: originalForum.primaryModel,
        fallbackChain: originalForum.fallbackChain,
        enabled: originalForum.enabled,
      },
    });
  }

  const providers = getProviderAvailabilityList();
  const providerIds = providers.map((p) => p.provider).sort();
  assert.deepEqual(providerIds, ["local_heuristic", "nvidia"]);
  const nvidiaMeta = providers.find((p) => p.provider === "nvidia");
  assert.ok(nvidiaMeta && nvidiaMeta.availableModels.length >= 10);
  assert.equal(nvidiaMeta.rateLimitPerMin, 40);
  assert.ok(providers.some((p) => p.provider === "local_heuristic" && p.configured));
});

test("aiVerifyStreamPreAdmit rejects archive.org, trailers, and embed traps while approving valid streams", async () => {
  const archived = await aiVerifyStreamPreAdmit("forum_validator", {
    url: "https://archive.org/download/yesilcam/film.mp4",
    title: "Eski Film",
    source: "Arşiv Sinema",
  });
  assert.equal(archived.approved, false);

  const trailer = await aiVerifyStreamPreAdmit("pending_verify", {
    url: "https://cdn.example.com/videos/yeni-dizi-fragman.mp4",
    title: "Yeni Dizi 12. Bölüm Fragmanı",
  });
  assert.equal(trailer.approved, false);

  const embed = await aiVerifyStreamPreAdmit("tvbro_playwright", {
    url: "https://setplay.sbs/player/998877",
    title: "Film İzle",
  });
  assert.equal(embed.approved, false);

  const validLive = await aiVerifyStreamPreAdmit("queue_worker", {
    url: "https://tv-trt1.medya.trt.com.tr/master_1080.m3u8",
    title: "TRT 1 HD",
    category: "Ulusal",
    resolution: "1920x1080",
  });
  assert.equal(validLive.approved, true);
  assert.equal(validLive.type, "live_tv");
});

test("aiTriageCrawlJobs drops blocked archive/github navigation URLs and prioritizes direct streams", async () => {
  const triage = await aiTriageCrawlJobs([
    { id: "j1", url: "https://archive.org/details/cinema", depth: 0 },
    { id: "j2", url: "https://github.com/iptv-org/iptv/security", depth: 1 },
    { id: "j3", url: "https://www.ddizi.tel/dizi-1-bolum-izle", depth: 1 },
  ]);
  assert.ok(triage.dropIds.includes("j1"));
  assert.ok(triage.dropIds.includes("j2"));
  assert.ok(!triage.dropIds.includes("j3"));
  assert.ok(triage.priorityIds.includes("j3"));
});

test("aiPlanTvBroNavigation selects playable watch links and filters out blocked URLs", async () => {
  const plan = await aiPlanTvBroNavigation("https://example-portal.tv/", [
    { href: "https://archive.org/details/old-movie", text: "Arşiv İzle" },
    { href: "https://example-portal.tv/iletisim", text: "İletişim" },
    { href: "https://example-portal.tv/film-izle-1080p", text: "Tam Film İzle" },
    { href: "https://example-portal.tv/canli-tv", text: "Canlı Yayın" },
  ]);
  assert.ok(!plan.targetUrls.some((u) => u.includes("archive.org")));
  assert.ok(plan.targetUrls.includes("https://example-portal.tv/film-izle-1080p"));
});

test("Nomos zero-delete guardrail blocks autonomous deletions and assigns flagship 550B model to discovery", () => {
  const decision = evaluateAutonomousAction("delete_stream");
  assert.equal(decision.allowed, false);
  assert.equal(decision.substituteAction, "quarantine_stream");
  assert.equal(NOMOS_ZERO_DELETE_POLICY.allowAutonomousStreamDelete, false);
  assert.equal(NOMOS_ZERO_DELETE_POLICY.leadDiscoveryModel, "nvidia/nemotron-3-ultra-550b-a55b");

  const roles = getAiRoleConfigs();
  assert.equal(roles.discovery_planner.primaryModel, "nvidia/nemotron-3-ultra-550b-a55b");

  // Verify autoDeleteDeadStream preserves the row instead of deleting it
  const db = getRawDb();
  const testId = "nomos-guard-test-stream";
  const nowIso = new Date().toISOString();
  db.prepare(
    `INSERT OR REPLACE INTO autonomous_streams (id, title, stream_url, type, status, is_active, created_at, updated_at)
     VALUES (?, ?, ?, 'live_tv', 'active', 1, ?, ?)`
  ).run(testId, "Nomos Test Kanal", `https://example.test/${testId}.m3u8`, nowIso, nowIso);
  try {
    const res = autoDeleteDeadStream({
      id: testId,
      reason: "Test 404",
      classification: "kesin_olu",
      httpStatus: 404,
    });
    assert.equal(res.deleted, false);
    assert.equal(res.quarantined, true);
    const preserved = db
      .prepare("SELECT status, is_active, quarantine_reason FROM autonomous_streams WHERE id = ?")
      .get(testId) as { status: string; is_active: number; quarantine_reason: string } | undefined;
    assert.ok(preserved, "Row must still exist in autonomous_streams");
    assert.equal(preserved.status, "inactive");
    assert.equal(preserved.is_active, 0);
    assert.ok(preserved.quarantine_reason.includes("Nomos"));
  } finally {
    db.prepare("DELETE FROM autonomous_streams WHERE id = ?").run(testId);
  }
});
