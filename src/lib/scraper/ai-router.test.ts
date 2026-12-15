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

test("role configs expose all 12 operational AI roles with distinct specialized models, bound skill files, and persist updates", () => {
  const defaults = getAiRoleConfigs();
  assert.ok(defaults.catalog_audit);
  assert.ok(defaults.active_guard);
  assert.ok(defaults.queue_worker);
  assert.ok(defaults.pending_verify);
  assert.ok(defaults.forum_validator);
  assert.ok(defaults.tvbro_playwright);
  assert.ok(defaults.vod_classifier);
  assert.ok(defaults.discovery_planner);
  assert.ok(defaults.dead_stream_doctor);
  assert.ok(defaults.epg_matcher);
  assert.ok(defaults.playlist_surgeon);
  assert.ok(defaults.quality_shield);

  const distinctModels = new Set(Object.values(defaults).map((r) => `${r.primaryProvider}:${r.primaryModel}`));
  assert.equal(distinctModels.size, 12);

  for (const roleId of Object.keys(defaults) as AiRoleId[]) {
    const spec = getRoleSkillSpec(roleId);
    assert.equal(spec.loaded, true, `Skill file missing for ${roleId}: ${spec.filePath}`);
    assert.ok(spec.rules.includes("Zorunlu Kurallar"), `Skill rules incomplete for ${roleId}`);
  }

  const dash = getMultiAiRoleDashboardState();
  assert.equal(dash.roles.length, 12);
  assert.ok(dash.roles.every((r) => Boolean(r.skillFile) && r.skillLoaded === true));

  const originalForum = structuredClone(defaults.forum_validator);
  try {
    const updated = saveAiRoleConfig({
      forum_validator: { primaryProvider: "openai", primaryModel: "gpt-5", enabled: true },
    });
    assert.equal(updated.forum_validator.primaryProvider, "openai");
    assert.equal(updated.forum_validator.primaryModel, "gpt-5");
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
  assert.ok(providers.some((p) => p.provider === "local_heuristic" && p.configured));
  assert.ok(providers.some((p) => p.provider === "claude"));
  assert.ok(providers.some((p) => p.provider === "openai"));
  assert.ok(providers.some((p) => p.provider === "openrouter" && p.availableModels.length >= 12));
  assert.ok(providers.some((p) => p.provider === "gemini"));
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
