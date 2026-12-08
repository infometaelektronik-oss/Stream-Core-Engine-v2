import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  isLiveTvBroadcastItem,
  isYesilcamMovie,
  isTurkishCinemaMovie,
  classifyMovieCinemaGroup,
  PURE_VOD_SQL_CONDITION,
  YESILCAM_SQL_CONDITION,
  TURK_SINEMA_SQL_CONDITION,
} from "./turkish-cinema-classifier";
import { getRawDb, cleanLegacyDiscoveryQueries, extractVodMetadata } from "./db";
import { getVodOverviewData } from "./scraper/turkish-media-crawler.server";
import { isApiKeyRequired } from "./server-api";
import { isSafeOutboundWebhookUrl } from "./scraper/webhooks.server";
import {
  formatFriendlyGeminiError,
  getGeminiQuotaStatus,
  isGeminiQuotaCoolingDown,
  isQuotaOrRateLimitError,
  resetGeminiQuotaGuardForTests,
  tripGeminiCooldown,
} from "./scraper/gemini-quota.server";

describe("turkish-cinema-classifier", () => {
  it("excludes Live TV 24/7 channels (iptv-org, Pluto, FilmBox, GEM) from VOD", () => {
    assert.equal(
      isLiveTvBroadcastItem({
        title: "FilmBox Arthouse",
        type: "movie",
        source: "IPTV-Org Movies",
        source_website: "https://iptv-org.github.io/iptv/categories/movies.m3u",
        stream_url: "https://live.example.com/live/filmbox.m3u8",
      }),
      true
    );
    assert.equal(
      isLiveTvBroadcastItem({
        title: "Pluto TV Action",
        type: "movie",
        stream_url: "https://jmp2.uk/plu-action.m3u8",
      }),
      true
    );
    assert.equal(
      isLiveTvBroadcastItem({
        title: "GEM Bollywood",
        type: "series",
        category: "Dizi Kanalları",
        stream_url: "https://stream.example.com/gem/index.m3u8",
      }),
      true
    );
    assert.equal(
      isLiveTvBroadcastItem({
        title: "Selvi Boylum Al Yazmalım (1977) — Türkan Şoray & Kadir İnanır",
        type: "movie",
        category: "Dram / Romantik (Yeşilçam Klasiği)",
        source: "Arşiv Sinema",
        stream_url: "https://archive.org/download/selvi-boylum-al-yazmalim_movie/Selvi.mp4",
      }),
      false
    );
  });

  it("classifies Yeşilçam classics, modern Turkish cinema, and foreign films cleanly", () => {
    assert.equal(
      classifyMovieCinemaGroup({
        title: "Hababam Sınıfı (1975) — Kemal Sunal & Münir Özkul",
        type: "movie",
        category: "Komedi / Yeşilçam Klasiği",
        geo_country: "TR",
        source: "Arşiv Sinema",
      }),
      "yesilcam"
    );
    assert.equal(
      classifyMovieCinemaGroup({
        title: "İyi Aile Çocuğu (1978) — Kemal Sunal",
        type: "movie",
        category: "Komedi / Yeşilçam Klasiği",
        geo_country: "TR",
        source: "Arşiv Sinema",
      }),
      "yesilcam"
    );
    assert.equal(
      classifyMovieCinemaGroup({
        title: "Vahşi Kan — Cüneyt Arkın",
        type: "movie",
        category: "Aksiyon / Macera (Yeşilçam)",
        geo_country: "TR",
        source: "Arşiv Sinema",
      }),
      "yesilcam"
    );
    assert.equal(
      classifyMovieCinemaGroup({
        title: "Arabesk (1989) — Şener Şen & Müjde Ar",
        type: "movie",
        category: "Komedi / Yeşilçam Klasiği",
        geo_country: "TR",
        source: "Arşiv Sinema",
      }),
      "yesilcam"
    );

    // 1990+ modern Turkish cinema
    assert.equal(
      classifyMovieCinemaGroup({
        title: "Karartma Geceleri (1990) — Tarık Akan",
        type: "movie",
        category: "Dram / Yeşilçam",
        geo_country: "TR",
        source: "Arşiv Sinema",
      }),
      "turk_sinema"
    );
    assert.equal(
      classifyMovieCinemaGroup({
        title: "Hababam Sınıfı Askerde (2005) — Şafak Sezer & Mehmet Ali Erbil",
        type: "movie",
        category: "Komedi / Türk Sineması",
        geo_country: "TR",
        source: "Arşiv Sinema",
      }),
      "turk_sinema"
    );
    assert.equal(
      classifyMovieCinemaGroup({
        title: "Kabadayı (2007) — Şener Şen & Kenan İmirzalıoğlu",
        type: "movie",
        category: "Dram / Suç (Türk Sineması)",
        geo_country: "TR",
        source: "Arşiv Sinema",
      }),
      "turk_sinema"
    );
    assert.equal(
      classifyMovieCinemaGroup({
        title: "Gemide (1998) — Erkan Can",
        type: "movie",
        category: "Dram / Suç (Türk Sineması)",
        geo_country: "TR",
        source: "Arşiv Sinema",
      }),
      "turk_sinema"
    );
    assert.equal(
      classifyMovieCinemaGroup({
        title: "Eşkıya (1996) — Şener Şen & Uğur Yücel",
        type: "movie",
        category: "Dram / Suç (Türk Sineması)",
        geo_country: "TR",
        source: "Arşiv Sinema",
      }),
      "turk_sinema"
    );

    // Foreign films must stay in Film & Dizi ("other"), not Türk Sineması
    assert.equal(
      classifyMovieCinemaGroup({
        title: "Örümcek-Adam: Yepyeni Bir Gün – Spider-Man: Brand New Day (2026)",
        type: "movie",
        category: "Sinema",
        geo_country: "TR",
        source: "InFilmizle",
        source_website: "https://infilmizle.com/filmlerss/orumcek-adam-yepyeni-bir-gun-izle-s5",
      }),
      "other"
    );
    assert.equal(
      classifyMovieCinemaGroup({
        title: "Where the Sidewalk Ends (1950 Restored HD)",
        type: "movie",
        category: "Suç / Kara Film (Dünya Klasikleri)",
        geo_country: "US",
        source: "Arşiv Sinema",
      }),
      "other"
    );
    assert.equal(
      classifyMovieCinemaGroup({
        title: "The Stranger (1946) — Orson Welles",
        type: "movie",
        category: "Gerilim / Yeşilçam",
        geo_country: "US",
        source: "Arşiv Sinema",
      }),
      "other"
    );
  });

  it("ensures SQL VOD queries partition Yeşilçam, Türk Sinema Filmleri, and Film & Dizi with zero overlap", () => {
    const db = getRawDb();
    const nowIso = new Date().toISOString();
    const fixtureIds = ["test-vod-yesilcam-1", "test-vod-turk-1", "test-vod-foreign-1"];

    // Verify archive.org is purged and never seeded into fresh DBs
    const archiveRows = db
      .prepare("SELECT count(*) as c FROM autonomous_streams WHERE lower(stream_url) LIKE '%archive.org%'")
      .get() as { c: number };
    assert.equal(archiveRows.c, 0, "Expected zero archive.org records in fresh DB");

    const insertStmt = db.prepare(`
      INSERT OR REPLACE INTO autonomous_streams (
        id, title, normalized_title, type, category, stream_url, source, source_website,
        geo_country, release_year, status, is_active, created_at, updated_at
      ) VALUES (?, ?, ?, 'movie', ?, ?, ?, ?, ?, ?, 'active', 1, ?, ?)
    `);
    insertStmt.run(
      fixtureIds[0],
      "Hababam Sınıfı (1975) — Kemal Sunal",
      "hababamsinifi1975",
      "Komedi / Yeşilçam Klasiği",
      "https://cdn.example.tv/vod/hababam_1975_1080p.mp4",
      "Türk Sineması",
      "https://www.trdiziizle.tv/hababam",
      "TR",
      1975,
      nowIso,
      nowIso
    );
    insertStmt.run(
      fixtureIds[1],
      "Eşkıya (1996) — Şener Şen",
      "eskiya1996",
      "Dram / Türk Sineması",
      "https://cdn.example.tv/vod/eskiya_1996_1080p.mp4",
      "Türk Sineması",
      "https://www.trdiziizle.tv/eskiya",
      "TR",
      1996,
      nowIso,
      nowIso
    );
    insertStmt.run(
      fixtureIds[2],
      "Inception (2010)",
      "inception2010",
      "Bilim Kurgu",
      "https://cdn.example.tv/vod/inception_2010_1080p.mp4",
      "InFilmizle",
      "https://infilmizle.com/inception",
      "US",
      2010,
      nowIso,
      nowIso
    );

    try {
      const overview = getVodOverviewData();

      assert.ok(overview.totalYesilcam >= 1, `Expected >=1 Yeşilçam films, got ${overview.totalYesilcam}`);
      assert.ok(overview.totalTurkSinema >= 1, `Expected >=1 Türk Sinema films, got ${overview.totalTurkSinema}`);
      assert.equal(overview.totalTurkishCinema, overview.totalYesilcam + overview.totalTurkSinema);
      assert.equal(overview.totalMovies, overview.totalTurkishCinema + overview.totalNonTurkishMovies);
      assert.equal(overview.totalNonTurkishVodStreams, overview.totalNonTurkishMovies + overview.totalSeries);

      const yesilcamRows = db
        .prepare(`SELECT id, title, source, source_website, stream_url FROM autonomous_streams WHERE ${PURE_VOD_SQL_CONDITION} AND (${YESILCAM_SQL_CONDITION})`)
        .all() as Array<{ id: string; title: string; source: string; source_website: string; stream_url: string }>;

      const turkSinemaRows = db
        .prepare(`SELECT id, title, source, source_website, stream_url FROM autonomous_streams WHERE ${PURE_VOD_SQL_CONDITION} AND (${TURK_SINEMA_SQL_CONDITION})`)
        .all() as Array<{ id: string; title: string; source: string; source_website: string; stream_url: string }>;

      const nonTurkishRows = db
        .prepare(
          `SELECT id, title, source, source_website, stream_url FROM autonomous_streams WHERE ${PURE_VOD_SQL_CONDITION} AND NOT ((${YESILCAM_SQL_CONDITION}) OR (${TURK_SINEMA_SQL_CONDITION}))`
        )
        .all() as Array<{ id: string; title: string; source: string; source_website: string; stream_url: string }>;

      assert.equal(yesilcamRows.length, overview.totalYesilcam);
      assert.equal(turkSinemaRows.length, overview.totalTurkSinema);
      assert.equal(nonTurkishRows.length, overview.totalNonTurkishVodStreams);

      const yesilcamIds = new Set(yesilcamRows.map((r) => r.id));
      const turkIds = new Set(turkSinemaRows.map((r) => r.id));
      for (const id of turkIds) {
        assert.equal(yesilcamIds.has(id), false, `Overlap between Yeşilçam and Türk Sineması for id=${id}`);
      }

      for (const row of [...yesilcamRows, ...turkSinemaRows, ...nonTurkishRows]) {
        assert.equal(
          isLiveTvBroadcastItem({
            title: row.title,
            source: row.source,
            source_website: row.source_website,
            stream_url: row.stream_url,
          }),
          false,
          `Live TV item leaked into VOD: ${row.title} (${row.stream_url})`
        );
        assert.equal(row.stream_url.includes("/aud/"), false, `Audio-only track leaked into VOD: ${row.id}`);
      }
    } finally {
      db.prepare("DELETE FROM autonomous_streams WHERE id IN (?, ?, ?)").run(...fixtureIds);
    }
  });
});

describe("system-upgrades-verification", () => {
  it("disables API key requirement by default unless REQUIRE_API_KEY=true", () => {
    const prev = process.env.REQUIRE_API_KEY;
    delete process.env.REQUIRE_API_KEY;
    assert.equal(isApiKeyRequired(), false);
    process.env.REQUIRE_API_KEY = "true";
    assert.equal(isApiKeyRequired(), true);
    if (prev === undefined) delete process.env.REQUIRE_API_KEY;
    else process.env.REQUIRE_API_KEY = prev;
  });

  it("extracts release_year, broadcaster, season_number, and episode_number accurately", () => {
    const m1 = extractVodMetadata(
      "Kızılcık Şerbeti 3. Sezon 85. Bölüm (2025)",
      "https://showtv.com.tr/diziler/kizilcik-serbeti",
      "Dizi",
      "Show TV",
      "https://www.showtv.com.tr"
    );
    assert.equal(m1.releaseYear, 2025);
    assert.equal(m1.broadcaster, "Show TV");
    assert.equal(m1.seasonNumber, 3);
    assert.equal(m1.episodeNumber, 85);

    const m2 = extractVodMetadata(
      "Kuruluş Osman 182. Bölüm",
      "https://atv.com.tr/kurulus-osman",
      "Dizi",
      "ATV",
      null
    );
    assert.equal(m2.broadcaster, "ATV");
    assert.equal(m2.episodeNumber, 182);
  });

  it("blocks SSRF private/loopback URLs while allowing safe HTTPS webhook/WhatsApp links", () => {
    assert.equal(isSafeOutboundWebhookUrl("http://127.0.0.1:8080/hook").valid, false);
    assert.equal(isSafeOutboundWebhookUrl("http://localhost:3000/api").valid, false);
    assert.equal(isSafeOutboundWebhookUrl("http://169.254.169.254/latest/meta-data").valid, false);
    assert.equal(isSafeOutboundWebhookUrl("http://192.168.1.50/notify").valid, false);
    assert.equal(isSafeOutboundWebhookUrl("http://10.0.0.8/notify").valid, false);
    assert.equal(isSafeOutboundWebhookUrl("file:///etc/passwd").valid, false);
    assert.equal(
      isSafeOutboundWebhookUrl("https://api.callmebot.com/whatsapp.php?phone=905551234567&text={text}&apikey=12345").valid,
      true
    );
  });

  it("deactivates stale iptv_org, archive.org, and Google dork discovery queries", () => {
    const db = getRawDb();
    const staleId = `test-stale-q-${Date.now()}`;
    const validId = `test-valid-q-${Date.now()}`;
    db.prepare(
      "INSERT INTO discovery_queries (id, engine, query, active, hit_count, created_at) VALUES (?, ?, ?, 1, 3838, ?)"
    ).run(staleId, "duckduckgo", 'inurl:"CinemaZengerEmuchu"', new Date().toISOString());
    db.prepare(
      "INSERT INTO discovery_queries (id, engine, query, active, hit_count, created_at) VALUES (?, ?, ?, 1, 0, ?)"
    ).run(validId, "ddizi", "https://www.ddizi.tel/yeni-bolumler", new Date().toISOString());

    cleanLegacyDiscoveryQueries(db);

    const staleRow = db.prepare("SELECT active FROM discovery_queries WHERE id = ?").get(staleId) as { active: number };
    const validRow = db.prepare("SELECT active FROM discovery_queries WHERE id = ?").get(validId) as { active: number };
    assert.equal(staleRow.active, 0);
    assert.equal(validRow.active, 1);

    db.prepare("DELETE FROM discovery_queries WHERE id IN (?, ?)").run(staleId, validId);
  });

  it("activates Gemini quota cooldown on 429 RESOURCE_EXHAUSTED and formats clean Turkish guidance", () => {
    resetGeminiQuotaGuardForTests();
    assert.equal(isGeminiQuotaCoolingDown("grounding"), false);
    const err429 = new Error(
      '{"error":{"code":429,"message":"You exceeded your current quota, please check your plan and billing details.","status":"RESOURCE_EXHAUSTED"}}'
    );
    assert.equal(isQuotaOrRateLimitError(err429), true);
    const delayMs = tripGeminiCooldown("grounding", err429);
    assert.ok(delayMs >= 60_000);
    assert.equal(isGeminiQuotaCoolingDown("grounding"), true);
    const status = getGeminiQuotaStatus();
    assert.equal(status.groundingCoolingDown, true);
    assert.ok(status.groundingRemainingSec > 0);
    const friendly = formatFriendlyGeminiError(err429);
    assert.ok(friendly.includes("429 RESOURCE_EXHAUSTED"));
    assert.ok(friendly.includes("Settings > Secrets"));
    resetGeminiQuotaGuardForTests();
  });
});
