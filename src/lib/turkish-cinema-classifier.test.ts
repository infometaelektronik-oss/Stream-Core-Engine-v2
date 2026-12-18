import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  isLiveTvBroadcastItem,
  isNewsStreamOrProgram,
  isYesilcamMovie,
  isTurkishCinemaMovie,
  isForeignOrPlatformSeries,
  isTvOrComedyProgram,
  detectTvProgramCategory,
  deriveTitleFromSlugUrl,
  computeIptvTaxonomy,
  detectVodAudioLanguage,
  detectPlatformBrand,
  classifyMovieCinemaGroup,
  PURE_LIVE_TV_SQL_CONDITION,
  PURE_NEWS_SQL_CONDITION,
  PURE_TV_PROGRAMS_SQL_CONDITION,
  COMEDY_TV_PROGRAM_SQL_CONDITION,
  PURE_VOD_SQL_CONDITION,
  FOREIGN_SERIES_SQL_CONDITION,
  YESILCAM_SQL_CONDITION,
  TURK_SINEMA_SQL_CONDITION,
} from "./turkish-cinema-classifier";
import { getRawDb, cleanLegacyDiscoveryQueries, extractVodMetadata } from "./db";
import { getVodOverviewData } from "./scraper/turkish-media-crawler.server";
import { isApiKeyRequired } from "./server-api";
import { getSmartStreamHeaders } from "./scraper/smart-referrer";
import { isAudioOnlyOrSubVariantUrl } from "./scraper/validate.server";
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

    // 1990 stays Yeşilçam (1950–1990); 1991+ moves strictly to Güncel Türk Sineması
    assert.equal(
      classifyMovieCinemaGroup({
        title: "Karartma Geceleri (1990) — Tarık Akan",
        type: "movie",
        category: "Dram / Yeşilçam",
        geo_country: "TR",
        source: "Arşiv Sinema",
        release_year: 1990,
      }),
      "yesilcam"
    );
    assert.equal(
      classifyMovieCinemaGroup({
        title: "Siccin (2014)",
        type: "movie",
        category: "Türk Sineması",
        geo_country: "TR",
        source: "HD Film Cehennemi",
        release_year: 2014,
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

  it("isolates Haberler programs (ATV'de Hafta Sonu, Ana Haber) from Diziler & Live TV, and foreign films from Türk Sineması", () => {
    assert.equal(
      isNewsStreamOrProgram({
        title: "ATV'de Hafta Sonu 186. Bölüm",
        type: "series",
        category: "Dizi",
        source: "ATV",
        source_website: "https://www.atv.com.tr/atvde-hafta-sonu",
      }),
      true
    );
    assert.equal(
      isNewsStreamOrProgram({
        title: "Kanal D Ana Haber",
        type: "news",
        category: "Haber",
      }),
      true
    );
    assert.equal(
      isTurkishCinemaMovie({
        title: "John Wick 4 (2023) Türkçe Dublaj",
        type: "movie",
        category: "Aksiyon",
        geo_country: "TR",
        source: "HD Film Cehennemi",
      }),
      false
    );
    assert.equal(
      isTurkishCinemaMovie({
        title: "In the Grey (2026) Türkçe Altyazılı",
        type: "movie",
        category: "Aksiyon",
        geo_country: "TR",
        source: "FilmMakinesi",
      }),
      false
    );

    assert.equal(detectVodAudioLanguage("Matrix (1999) Türkçe Dublaj", "https://cdn.example/matrix.mp4", "Bilim Kurgu"), "dublaj");
    assert.equal(detectVodAudioLanguage("Dark S01E01 Türkçe Altyazılı", "https://cdn.example/dark.m3u8", "Dizi"), "altyazili");
    assert.equal(detectVodAudioLanguage("Kızılcık Şerbeti 85. Bölüm", "https://cdn.example/ks.m3u8", "Dizi", "Show TV", "https://www.showtv.com.tr"), "yerli");

    assert.equal(detectPlatformBrand("Stranger Things 4. Sezon", "https://cdn.example/st.m3u8", "Netflix", "https://filmakinesi.biz/platform/netflix"), "Netflix");
    assert.equal(detectPlatformBrand("Sorgu 1. Bölüm", "https://cdn.example/sorgu.m3u8", "TOD / beIN", "https://filmakinesi.biz/platform/tod"), "TOD / beIN");

    assert.equal(
      isForeignOrPlatformSeries({
        title: "Stranger Things 4. Sezon 1. Bölüm",
        type: "series",
        category: "Yabancı Dizi",
        platform_brand: "Netflix",
        audio_lang: "dublaj",
      }),
      true
    );
    assert.equal(
      isForeignOrPlatformSeries({
        title: "Kızılcık Şerbeti 85. Bölüm",
        type: "series",
        category: "Yerli Dizi",
        broadcaster: "Show TV",
        audio_lang: "yerli",
        geo_country: "TR",
      }),
      false
    );
    assert.equal(
      detectVodAudioLanguage("Teşkilat 197. Bölüm", "https://cdn.example/t197.m3u8", "Dizi", "TrDiziİzle", "https://www.trdiziizle.tv/teskilat"),
      "yerli"
    );
    assert.equal(
      isForeignOrPlatformSeries({
        title: "Teşkilat 197. Bölüm",
        type: "series",
        category: "Dizi",
        source: "TrDiziİzle",
        source_website: "https://www.trdiziizle.tv/teskilat-197-bolum",
        audio_lang: "orijinal",
        geo_country: "TR",
      }),
      false
    );

    const db = getRawDb();
    const nowIso = new Date().toISOString();
    const ids = ["iso-test-news", "iso-test-foreign-mov", "iso-test-foreign-ser", "iso-test-tr-ser"];
    const ins = db.prepare(`
      INSERT OR REPLACE INTO autonomous_streams (
        id, title, normalized_title, type, category, stream_url, source, source_website,
        geo_country, audio_lang, platform_brand, status, is_active, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', 1, ?, ?)
    `);
    ins.run(ids[0], "ATV'de Hafta Sonu 186. Bölüm", "atvdehaftasonu186", "news", "Haber Programları", "https://cdn.example/atv-hs.m3u8", "ATV Haber Botu", "https://www.atv.com.tr/atvde-hafta-sonu", "TR", "yerli", "Ulusal TV", nowIso, nowIso);
    ins.run(ids[1], "John Wick 4 (2023) Türkçe Dublaj", "johnwick4", "movie", "Aksiyon", "https://cdn.example/jw4.mp4", "HD Film Cehennemi", "https://hdfilmcehennemi.land/john-wick-4", "TR", "dublaj", null, nowIso, nowIso);
    ins.run(ids[2], "Wednesday 1. Sezon 1. Bölüm Türkçe Dublaj", "wednesdays01e01", "series", "Yabancı Dizi", "https://cdn.example/wed.m3u8", "DiziPal", "https://dizipal.example/wednesday", "GLOBAL", "dublaj", "Netflix", nowIso, nowIso);
    ins.run(ids[3], "Kızılcık Şerbeti 85. Bölüm", "kizilcikserbeti85", "series", "Yerli Dizi", "https://cdn.example/ks85.m3u8", "Show TV", "https://www.showtv.com.tr/diziler/kizilcik-serbeti", "TR", "yerli", "Ulusal TV", nowIso, nowIso);

    try {
      const newsIds = new Set((db.prepare(`SELECT id FROM autonomous_streams WHERE ${PURE_NEWS_SQL_CONDITION}`).all() as { id: string }[]).map((r) => r.id));
      const liveIds = new Set((db.prepare(`SELECT id FROM autonomous_streams WHERE ${PURE_LIVE_TV_SQL_CONDITION}`).all() as { id: string }[]).map((r) => r.id));
      const vodIds = new Set((db.prepare(`SELECT id FROM autonomous_streams WHERE ${PURE_VOD_SQL_CONDITION}`).all() as { id: string }[]).map((r) => r.id));
      const foreignSerIds = new Set((db.prepare(`SELECT id FROM autonomous_streams WHERE ${PURE_VOD_SQL_CONDITION} AND (${FOREIGN_SERIES_SQL_CONDITION})`).all() as { id: string }[]).map((r) => r.id));
      const turkCinIds = new Set((db.prepare(`SELECT id FROM autonomous_streams WHERE ${PURE_VOD_SQL_CONDITION} AND ((${YESILCAM_SQL_CONDITION}) OR (${TURK_SINEMA_SQL_CONDITION}))`).all() as { id: string }[]).map((r) => r.id));

      assert.equal(newsIds.has(ids[0]), true);
      assert.equal(vodIds.has(ids[0]), false);
      assert.equal(liveIds.has(ids[0]), false);
      assert.equal(liveIds.has(ids[1]), false);
      assert.equal(turkCinIds.has(ids[1]), false, "Foreign dubbed movie must NOT enter Turkish Cinema");
      assert.equal(foreignSerIds.has(ids[2]), true);
      assert.equal(foreignSerIds.has(ids[3]), false, "Turkish national series must NOT enter Foreign Series");
    } finally {
      db.prepare("DELETE FROM autonomous_streams WHERE id IN (?, ?, ?, ?)").run(...ids);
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

  it("isolates TV & Comedy programs from VOD/Series while preserving news isolation", () => {
    assert.equal(isTvOrComedyProgram({ title: "Güldür Güldür Show 405. Bölüm", type: "series" }), true);
    assert.equal(
      detectTvProgramCategory({ title: "Güldür Güldür Show 405. Bölüm", type: "program" }),
      "Komedi TV Programları"
    );
    assert.equal(
      detectTvProgramCategory({ title: "Çok Güzel Hareketler 2 195. Bölüm", type: "program" }),
      "Komedi TV Programları"
    );
    assert.equal(
      detectTvProgramCategory({ title: "Var Mısın Yok Musun 12. Bölüm", type: "program" }),
      "Yarışma & Reality"
    );
    assert.equal(
      detectTvProgramCategory({ title: "MasterChef Türkiye 2025", type: "program" }),
      "Yarışma & Reality"
    );
    assert.equal(
      detectTvProgramCategory({ title: "Müge Anlı ile Tatlı Sert", type: "program" }),
      "Gündüz & Talk Show"
    );
    assert.equal(
      isTvOrComedyProgram({ title: "ATV'de Hafta Sonu 186. Bölüm", type: "news", source: "ATV" }),
      false,
      "News programs must never be reclassified as TV entertainment programs"
    );

    const db = getRawDb();
    const nowIso = new Date().toISOString();
    const ids = ["tvp-test-comedy", "tvp-test-reality", "tvp-test-series"];
    const ins = db.prepare(`
      INSERT OR REPLACE INTO autonomous_streams (
        id, title, normalized_title, type, category, stream_url, source, source_website,
        geo_country, audio_lang, platform_brand, status, is_active, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', 1, ?, ?)
    `);
    ins.run(ids[0], "Güldür Güldür Show 405. Bölüm", "guldurguldur405", "program", "Komedi TV Programları", "https://cdn.example/gg405.m3u8", "Show TV", "https://www.showtv.com.tr/programlar/guldur-guldur/1534", "TR", "yerli", "Ulusal TV", nowIso, nowIso);
    ins.run(ids[1], "Survivor All Star 2025 14. Bölüm", "survivor14", "program", "Yarışma & Reality", "https://cdn.example/surv14.m3u8", "TV8", "https://www.tv8.com.tr/survivor", "TR", "yerli", "Ulusal TV", nowIso, nowIso);
    ins.run(ids[2], "Bahar 35. Bölüm", "bahar35", "series", "Yerli Dizi", "https://cdn.example/bahar35.m3u8", "Show TV", "https://www.showtv.com.tr/diziler/bahar", "TR", "yerli", "Ulusal TV", nowIso, nowIso);

    try {
      const progIds = new Set(
        (db.prepare(`SELECT id FROM autonomous_streams WHERE ${PURE_TV_PROGRAMS_SQL_CONDITION}`).all() as { id: string }[]).map((r) => r.id)
      );
      const comedyIds = new Set(
        (db.prepare(`SELECT id FROM autonomous_streams WHERE ${PURE_TV_PROGRAMS_SQL_CONDITION} AND (${COMEDY_TV_PROGRAM_SQL_CONDITION})`).all() as { id: string }[]).map((r) => r.id)
      );
      const vodIds = new Set(
        (db.prepare(`SELECT id FROM autonomous_streams WHERE ${PURE_VOD_SQL_CONDITION}`).all() as { id: string }[]).map((r) => r.id)
      );
      assert.equal(progIds.has(ids[0]), true);
      assert.equal(progIds.has(ids[1]), true);
      assert.equal(progIds.has(ids[2]), false);
      assert.equal(comedyIds.has(ids[0]), true);
      assert.equal(comedyIds.has(ids[1]), false);
      assert.equal(vodIds.has(ids[0]), false, "Comedy TV show must NOT appear in VOD");
      assert.equal(vodIds.has(ids[1]), false, "Reality show must NOT appear in VOD");
      assert.equal(vodIds.has(ids[2]), true);
    } finally {
      db.prepare("DELETE FROM autonomous_streams WHERE id IN (?, ?, ?)").run(...ids);
    }
  });

  it("computes IPTV taxonomy across Yerli/Yabancı platforms, cleans generic titles, and validates PilavyerPlay rules", () => {
    const cleanedTitle = deriveTitleFromSlugUrl(
      "https://www.tv8.com.tr/survivor/survivor-2025-45-bolum",
      "TV8 HD"
    );
    assert.ok(!/^tv8\s*hd$/i.test(cleanedTitle), `Expected slug title instead of TV8 HD, got ${cleanedTitle}`);
    assert.ok(cleanedTitle.toLowerCase().includes("survivor"));

    const taxYerli = computeIptvTaxonomy({
      title: "Prens 2. Sezon 1. Bölüm",
      type: "series",
      platform_brand: "BluTV",
      source_website: "https://blutv.com",
    });
    assert.equal(taxYerli.originScope, "yerli");
    assert.equal(taxYerli.mediaKind, "series");
    assert.equal(taxYerli.iptvGroup, "Yerli Platform · BluTV");

    const taxYabanci = computeIptvTaxonomy({
      title: "Severance 2. Sezon 1. Bölüm",
      type: "series",
      platform_brand: "Apple TV+",
      audio_lang: "altyazili",
    });
    assert.equal(taxYabanci.originScope, "yabanci");
    assert.equal(taxYabanci.mediaKind, "series");
    assert.equal(taxYabanci.iptvGroup, "Yabancı Platform · Apple TV+");

    assert.equal(detectPlatformBrand("Prens", "https://cdn.example/p.m3u8", "D-Smart Go", "https://dsmartgo.com.tr"), "D-Smart Go");
    assert.equal(detectPlatformBrand("Gassal", "https://cdn.example/g.m3u8", "Tabii", "https://tabii.com"), "Tabii");

    const headers = getSmartStreamHeaders("https://cdns3.pilavyerplay.top/api/stream.php?v=xyz", "https://filmakinesi.net/");
    assert.equal(headers.Referer, "https://cdns3.pilavyerplay.top/");
    assert.equal(headers.Origin, "https://cdns3.pilavyerplay.top");

    assert.equal(
      isAudioOnlyOrSubVariantUrl("https://cdns3.pilavyerplay.top/api/stream.php?v=xyz&p=stream_a0"),
      true
    );
    assert.equal(
      isAudioOnlyOrSubVariantUrl("https://cdns3.pilavyerplay.top/api/stream.php?v=xyz"),
      false
    );
  });

  it("canonicalizes Show TV clickbait questions, extracts InFilmizle /N/ episodes, rejects TV+ false positives, and excludes vertical/KanalD rows in SQL", () => {
    const showCanon = deriveTitleFromSlugUrl(
      "https://www.showtv.com.tr/dizi/sahne/deniz-yildizi-1-sezon-18-bolum/123456",
      "İsmail için bodrumdan çıkan Fırat şimdi ne yapacak?"
    );
    assert.equal(showCanon, "Deniz Yıldızı 1. Sezon 18. Bölüm");

    const infRoot = extractVodMetadata(
      deriveTitleFromSlugUrl("https://infilmizle.com/blade-runner-2099-bicak-sirti-1-sezon-s/", "Blade Runner 2099 1. Sezon"),
      "https://infilmizle.com/blade-runner-2099-bicak-sirti-1-sezon-s/",
      "Dizi",
      "InFilmizle",
      "https://infilmizle.com/blade-runner-2099-bicak-sirti-1-sezon-s/"
    );
    const infEp2 = extractVodMetadata(
      deriveTitleFromSlugUrl("https://infilmizle.com/blade-runner-2099-bicak-sirti-1-sezon-s/2/", "Blade Runner 2099"),
      "https://infilmizle.com/blade-runner-2099-bicak-sirti-1-sezon-s/2/",
      "Dizi",
      "InFilmizle",
      "https://infilmizle.com/blade-runner-2099-bicak-sirti-1-sezon-s/2/"
    );
    const hotdEp12 = extractVodMetadata(
      deriveTitleFromSlugUrl("https://infilmizle.com/house-of-the-dragon-3-sezon-2026-s/12/", "House of the Dragon"),
      "https://infilmizle.com/house-of-the-dragon-3-sezon-2026-s/12/",
      "Dizi",
      "InFilmizle",
      "https://infilmizle.com/house-of-the-dragon-3-sezon-2026-s/12/"
    );
    assert.equal(infRoot.seasonNumber, 1);
    assert.equal(infRoot.episodeNumber, 1);
    assert.equal(infEp2.seasonNumber, 1);
    assert.equal(infEp2.episodeNumber, 2);
    assert.equal(hotdEp12.seasonNumber, 3);
    assert.equal(hotdEp12.episodeNumber, 12);

    // Reject foreign/unrelated Live TV false positives for Turkcell TV+ and Apple TV+
    assert.equal(detectPlatformBrand("TV+ Chincha", "https://live.example.com/tvplus-chincha.m3u8", "Canlı TV", null, null, "live_tv"), null);
    assert.equal(detectPlatformBrand("Oromar TV+", "https://live.example.com/oromar.m3u8", "Canlı TV", null, null, "live_tv"), null);
    assert.equal(detectPlatformBrand("NTV+", "https://live.example.com/ntvplus.m3u8", "Haber", null, null, "live_tv"), null);
    assert.equal(detectPlatformBrand("Banner TV", "https://live.example.com/bannertv.m3u8", "Ulusal", null, null, "live_tv"), null);
    assert.equal(detectPlatformBrand("Star TV HD", "https://live.example.com/startv.m3u8", "Doğuş Yayın Grubu", "https://www.startv.com.tr/canli-yayin", "Ulusal", "live_tv"), "Ulusal TV");
    assert.equal(detectPlatformBrand("Güneydoğu TV", "https://live.example.com/gd.m3u8", "iptv-org", null, "Bölgesel", "live_tv"), null);

    // Valid attribution across major paid/digital platforms
    assert.equal(detectPlatformBrand("Dark 1. Sezon", "https://cdn.example/dark.m3u8", "Netflix", "https://hdfilmcehennemi.land/netflix-dizileri-izle/"), "Netflix");
    assert.equal(detectPlatformBrand("The Mandalorian", "https://cdn.example/mando.m3u8", "Disney+", "https://dizipal.example/disney-plus/"), "Disney+");
    assert.equal(detectPlatformBrand("The Boys", "https://cdn.example/boys.m3u8", "Prime Video", "https://amazon.example/boys"), "Prime Video");
    assert.equal(detectPlatformBrand("House of the Dragon", "https://cdn.example/hotd.m3u8", "HBO Max", "https://hbo.example/hotd"), "Max / HBO");
    assert.equal(detectPlatformBrand("Severance", "https://cdn.example/sev.m3u8", "Apple TV+", "https://tv.apple.com/tr/show/severance"), "Apple TV+");
    assert.equal(detectPlatformBrand("Bad Monkey 1. Sezon 1. Bölüm", "https://cdn.example/bm.m3u8", "HD Film Cehennemi", "https://www.hdfilmcehennemi.land/bolum/bad-monkey-1-sezon-1-bolum/"), "Apple TV+");
    assert.equal(detectPlatformBrand("Gibi 5. Sezon", "https://cdn.example/gibi.m3u8", "Exxen", "https://exxen.com/gibi"), "Exxen");
    assert.equal(detectPlatformBrand("Prens 2. Sezon", "https://cdn.example/prens.m3u8", "BluTV", "https://blutv.com/prens"), "BluTV");
    assert.equal(detectPlatformBrand("Şahsiyet 2. Sezon", "https://cdn.example/sahsiyet.m3u8", "Gain", "https://gain.tv/sahsiyet"), "Gain");
    assert.equal(detectPlatformBrand("Mahsun J 1. Sezon 1. Bölüm", "https://cdn.example/mj.m3u8", "FilmMakinesi", "https://filmakinesi.biz/dizi/mahsun-j/sezon-1/bolum-1"), "Gain");
    assert.equal(detectPlatformBrand("Turkcell TV+ Sinema", "https://tvplus.com.tr/vod/movie.m3u8", "Turkcell TV+", "https://tvplus.com.tr"), "Turkcell TV+");

    const db = getRawDb();
    const nowIso = new Date().toISOString();
    const badIds = ["bad-vert-1", "bad-kd-1", "bad-tnt-1"];
    const ins = db.prepare(`
      INSERT OR REPLACE INTO autonomous_streams (
        id, title, normalized_title, type, category, resolution, stream_url, source, source_website,
        status, is_active, created_at, updated_at
      ) VALUES (?, ?, ?, 'series', 'Dizi', ?, ?, 'Kanal D', ?, 'active', 1, ?, ?)
    `);
    ins.run(badIds[0], "Dikey Klip", "dikeyklip", "608x1080", "https://cdn.example/vert_608x1080.mp4", "https://www.kanald.com.tr/dizi/clip", nowIso, nowIso);
    ins.run(badIds[1], "Kanal D - Anasayfa", "kanald", "1920x1080", "https://cdn.example/home.m3u8", "https://www.kanald.com.tr/", nowIso, nowIso);
    ins.run(badIds[2], "Kısa Tanıtım", "kisatanitim", "1280x720", "https://cdn.example/tntkisa_promo.m3u8", "https://www.kanald.com.tr/shorts/1", nowIso, nowIso);

    try {
      const vodIds = new Set(
        (db.prepare(`SELECT id FROM autonomous_streams WHERE ${PURE_VOD_SQL_CONDITION}`).all() as { id: string }[]).map((r) => r.id)
      );
      for (const bid of badIds) {
        assert.equal(vodIds.has(bid), false, `Expected ${bid} to be excluded by PURE_VOD_SQL_CONDITION`);
      }
    } finally {
      db.prepare("DELETE FROM autonomous_streams WHERE id IN (?, ?, ?)").run(...badIds);
    }
  });

  it("strips Engelsiz/Program İzle/CMS IDs and keeps Jasmine grouped as Max / HBO series", () => {
    const tuzak = deriveTitleFromSlugUrl(
      "https://www.tv8.com.tr/tuzak/tuzak-dizisi-engelsiz-izle-22-bolum-138622-video.htm",
      "Tuzak Dizisi Engelsiz İzle - 22. - TV8"
    );
    assert.equal(tuzak, "Tuzak 22. Bölüm");

    const vmym = deriveTitleFromSlugUrl(
      "https://www.atv.com.tr/var-misin-yok-musun",
      "Program İzle – Var Mısın Yok Musun"
    );
    assert.equal(vmym, "Var Mısın Yok Musun");

    const jas = extractVodMetadata(
      "Jasmine (2025) HBO Max Dizisi 1. Bölüm",
      "https://cdn.example/jasmine-1.m3u8",
      "Dizi",
      "InFilmizle",
      "https://infilmizle.com/filmlerss/jasmine-1-sezon/",
      null,
      "series"
    );
    assert.equal(jas.platformBrand, "Max / HBO");
    assert.equal(jas.seasonNumber, 1);
    assert.equal(jas.episodeNumber, 1);
  });
});

