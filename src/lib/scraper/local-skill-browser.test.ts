import test from "node:test";
import assert from "node:assert/strict";
import {
  classifyLocalPageState,
  computeCanonicalMediaKey,
  configureLocalSkillStore,
  decideNextAutonomousAction,
  extractEpisodeNumbers,
  getLocalSkillSummary,
  getSiteSkillPlan,
  normalizeLocalMediaItems,
  recordSiteSkillOutcome,
  type SiteSkillProfile,
} from "./local-skill-browser.server";

function useInMemoryStore() {
  let data: Record<string, SiteSkillProfile> = {};
  configureLocalSkillStore({
    loadAll: () => data,
    saveAll: (next) => {
      data = next;
    },
  });
}

test("classifyLocalPageState accurately detects ready, js_shell, rate_limited, blocked_challenge, empty, and not_found", () => {
  assert.equal(classifyLocalPageState(404, "<html>Not found</html>"), "not_found");
  assert.equal(classifyLocalPageState(410, ""), "not_found");
  assert.equal(classifyLocalPageState(429, "Too Many Requests"), "rate_limited");
  assert.equal(classifyLocalPageState(503, "Service Unavailable"), "rate_limited");
  assert.equal(classifyLocalPageState(403, "<html>Forbidden</html>"), "blocked_challenge");
  assert.equal(
    classifyLocalPageState(200, "<html><head><title>Just a moment...</title></head><body>cf-chl</body></html>"),
    "blocked_challenge"
  );
  assert.equal(
    classifyLocalPageState(200, "<html><body><div class='cf-turnstile' data-sitekey='x'></div>" + "a".repeat(250) + "</body></html>"),
    "blocked_challenge"
  );
  assert.equal(classifyLocalPageState(200, ""), "empty");
  assert.equal(
    classifyLocalPageState(200, "<html><body><div id='root'></div><script src='/app.js'></script>" + " ".repeat(200) + "</body></html>"),
    "js_shell"
  );
  assert.equal(
    classifyLocalPageState(200, "<!doctype html><html><head><title>Test Film</title></head><body><h1>Test Film</h1><p>" + "x".repeat(250) + "</p></body></html>"),
    "ready"
  );
});

test("local Skill Forge learns preferred strategy per domain and skips static-first when Playwright consistently wins", () => {
  useInMemoryStore();

  const url = "https://www.dynamic-site.example/film/ornek";
  for (let i = 0; i < 4; i++) {
    recordSiteSkillOutcome({ urlOrDomain: url, strategy: "http_static", state: "js_shell", ms: 400, nowMs: 1000 + i });
  }
  recordSiteSkillOutcome({ urlOrDomain: url, strategy: "playwright_network", state: "ready", ms: 2200, nowMs: 2000 });
  recordSiteSkillOutcome({ urlOrDomain: url, strategy: "playwright_network", state: "ready", ms: 2000, nowMs: 3000 });

  const plan = getSiteSkillPlan(url, 3500);
  assert.equal(plan.domain, "dynamic-site.example");
  assert.equal(plan.preferredStrategy, "playwright_network");
  assert.equal(plan.skipStaticFirst, true);
  assert.equal(plan.inCooldown, false);

  const summary = getLocalSkillSummary();
  assert.equal(summary.domainCount, 1);
  assert.equal(summary.playwrightPreferredCount, 1);

  // Blocked challenge applies automatic cooldown without human pause
  recordSiteSkillOutcome({ urlOrDomain: url, strategy: "playwright_network", state: "blocked_challenge", ms: 500, nowMs: 4000 });
  const cooled = getSiteSkillPlan(url, 4500);
  assert.equal(cooled.inCooldown, true);
  assert.ok(cooled.cooldownRemainingSec > 0);

  configureLocalSkillStore(null);
});

test("decideNextAutonomousAction never pauses for humans and handles switch, cooldown_and_requeue, and skip_permanent", () => {
  const switchRes = decideNextAutonomousAction({
    state: "js_shell",
    currentStrategy: "http_static",
    triedStrategies: [],
  });
  assert.equal(switchRes.action, "switch_strategy");
  assert.equal(switchRes.nextStrategy, "playwright_dom");

  const blockedRes = decideNextAutonomousAction({
    state: "blocked_challenge",
    currentStrategy: "playwright_network",
    triedStrategies: ["http_static", "playwright_dom"],
  });
  assert.equal(blockedRes.action, "cooldown_and_requeue");
  assert.ok(blockedRes.cooldownSec >= 120);
  assert.ok(blockedRes.reason.includes("insan beklemeden"));

  const rateLimitRes = decideNextAutonomousAction({
    state: "rate_limited",
    currentStrategy: "http_static",
    triedStrategies: [],
    attempts: 1,
  });
  assert.equal(rateLimitRes.action, "cooldown_and_requeue");

  const skipRes = decideNextAutonomousAction({
    state: "not_found",
    currentStrategy: "http_static",
    triedStrategies: [],
  });
  assert.equal(skipRes.action, "skip_permanent");
});

test("normalizeLocalMediaItems excludes music/shorts/trailers, keeps 1 row per episode, and merges across sources", () => {
  const items = normalizeLocalMediaItems(
    [
      { title: "Gibi 1. Sezon 2. Bölüm", type: "series", url: "https://site-a.example/dizi/gibi/sezon-1-bolum-2", source: "Site A" },
      {
        title: "Gibi S01E02 1080p HD",
        type: "series",
        url: "https://site-b.example/dizi/gibi-s01e02",
        stream_url: "https://cdn-b.example/gibi/s01e02/index.m3u8",
        poster: "https://cdn-b.example/gibi.jpg",
        source: "Site B",
      },
      { title: "Örnek Film Fragmanı", type: "movie", url: "https://site-a.example/film/ornek-fragman" },
      { title: "Konser Gecesi Canlı Müzik", type: "movie", url: "https://site-a.example/muzik/konser" },
      { title: "Kısa Film Festivali", type: "movie", url: "https://site-a.example/kisa-film/deneme" },
      { title: "Kelebekler 2018", type: "movie", url: "https://site-a.example/film/kelebekler?utm_source=test", source: "Site A" },
      {
        title: "Kelebekler 2018 1080p Türkçe Dublaj",
        type: "movie",
        url: "https://site-b.example/film/kelebekler-izle",
        stream_url: "https://cdn-b.example/kelebekler/master.m3u8",
        source: "Site B",
      },
    ],
    "https://site-a.example"
  );

  assert.equal(items.length, 2);
  const ep = items.find((i) => i.type === "series");
  assert.ok(ep);
  assert.equal(ep.seasonNumber, 1);
  assert.equal(ep.episodeNumber, 2);
  assert.equal(ep.streamUrl, "https://cdn-b.example/gibi/s01e02/index.m3u8");
  assert.equal(ep.posterUrl, "https://cdn-b.example/gibi.jpg");

  const movie = items.find((i) => i.type === "movie");
  assert.ok(movie);
  assert.equal(movie.streamUrl, "https://cdn-b.example/kelebekler/master.m3u8");
  assert.equal(
    computeCanonicalMediaKey({ title: "Gibi 1. Sezon 2. Bölüm", type: "series", seasonNumber: 1, episodeNumber: 2 }),
    computeCanonicalMediaKey({ title: "Gibi S01E02 - 1080p HD", type: "series", seasonNumber: 1, episodeNumber: 2 })
  );
  assert.deepEqual(extractEpisodeNumbers("Behzat Ç. 3. Sezon 14. Bölüm", ""), {
    seasonNumber: 3,
    episodeNumber: 14,
  });
});
