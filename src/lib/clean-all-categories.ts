import { getRawDb, withTransaction, seedTurkishChannels, seedHdFilmCehennemi, seedTurkishSeries } from "./db";
import { HDFILMCEHENNEMI_MOVIES } from "./hdfilmcehennemi-catalog";
import { TURKISH_SERIES_EPISODES } from "./turkish-series-catalog";
import fs from "node:fs";
import path from "node:path";

export function cleanAllCategoriesAndChannels() {
  const db = getRawDb();
  console.log("=== STARTING FULL CATEGORY & CHANNEL SANITIZATION ===");

  const hdfMovieIds = new Set(HDFILMCEHENNEMI_MOVIES.map((m) => m.id));
  const seriesIds = new Set(TURKISH_SERIES_EPISODES.map((s) => s.id));

  // --------------------------------------------------------------------------
  // 1. DELETE DEAD WEB PAGE URLs & BROKEN FORUM REDIRECTS
  // --------------------------------------------------------------------------
  console.log("1. Purging non-stream web pages and dead redirects...");
  const deleteNonStreams = db.prepare(`
    DELETE FROM autonomous_streams
    WHERE stream_url LIKE '%github.com/%/blob/%'
       OR stream_url LIKE '%github.com/%/tree/%'
       OR stream_url LIKE '%forum.donanimhaber.com%'
       OR stream_url LIKE '%electronics.alibaba.com%'
       OR stream_url LIKE '%samsun.bel.tr%'
       OR stream_url LIKE '%.html%'
       OR title LIKE '%how to download%'
       OR title LIKE '%how to set up%'
       OR title LIKE '%guncel_liste.m3u%'
       OR title LIKE '%Full Fox List Test.m3u8%'
       OR title LIKE '%TRDECesitlikanallar.m3u%'
       OR title LIKE '%turkce.m3u8 at main%'
       OR title LIKE '%BDNLTR.m3u at master%'
       OR title LIKE '%Playlist-Turkish.m3u8%'
       OR title LIKE '%VideoPlayer MPD/M3U8%'
       OR title LIKE '%Dcast HLS Player%'
  `).run();
  console.log(`Purged non-stream rows: ${deleteNonStreams.changes}`);

  // --------------------------------------------------------------------------
  // 2. MIGRATE ALL LINEAR CINEMA & FOREIGN TV CHANNELS OUT OF MOVIES (VOD)
  // --------------------------------------------------------------------------
  console.log("2. Moving all linear foreign and domestic cinema TV channels to Canlı TV...");
  const vodRows = db.prepare(`SELECT id, title, type, category, geo_country, stream_url FROM autonomous_streams WHERE type = 'movie'`).all() as any[];

  let movedTvChannels = 0;
  withTransaction(db, () => {
    const updateStmt = db.prepare(`
      UPDATE autonomous_streams
      SET type = 'live_tv', category = ?
      WHERE id = ?
    `);

    for (const r of vodRows) {
      if (hdfMovieIds.has(r.id)) continue; // keep genuine VOD standalone films

      const t = (r.title || "").toLowerCase();
      const u = (r.stream_url || "").toLowerCase();
      const isTurkish = r.geo_country === "TR" || t.includes("türk") || t.includes("turk") || t.includes("yerli");

      // Check if it's a linear TV channel
      const isLinearChannel =
        t.includes("tv") ||
        t.includes("kanal") ||
        t.includes("cinema") ||
        t.includes("movie") ||
        t.includes("film") ||
        t.includes("hbo") ||
        t.includes("kino") ||
        t.includes("mozi") ||
        t.includes("channel") ||
        t.includes("broadcast") ||
        t.includes("amg") ||
        t.includes("pluto") ||
        t.includes("bollywood") ||
        t.includes("axn") ||
        t.includes("filmbox") ||
        t.includes("supersat") ||
        u.includes("/live/") ||
        u.includes("live.m3u8") ||
        u.includes("chunklist.m3u8");

      if (isLinearChannel) {
        const targetCategory = isTurkish ? "Sinema Kanalları" : "Yabancı Sinema";
        updateStmt.run(targetCategory, r.id);
        movedTvChannels++;
      }
    }
  });
  console.log(`Moved ${movedTvChannels} linear cinema channels to Canlı TV.`);

  // --------------------------------------------------------------------------
  // 2b. REMOVE ANY TV CHANNELS (INCLUDING IPTV-ORG) MISTAKENLY LABELED AS 'movie' OR 'series'
  // --------------------------------------------------------------------------
  console.log("2b. Removing TV channels mistakenly labeled as movie or series...");
  const tvInVodRows = db.prepare(`
    SELECT id, title, stream_url
    FROM autonomous_streams
    WHERE type IN ('movie', 'series')
      AND (
        source LIKE '%iptv-org%' OR source_website LIKE '%iptv-org%'
        OR title LIKE '% tv%' OR title LIKE '% tv' OR title LIKE 'tv %'
        OR title LIKE '%channel%' OR title LIKE '%tntseries%' OR title LIKE '%haunt tv%'
        OR stream_url LIKE '%/live/%' OR stream_url LIKE '%live.m3u8%'
        OR stream_url LIKE '%chunklist.m3u8%' OR stream_url LIKE '%amagi.tv%'
      )
  `).all() as any[];

  let fixedVodTv = 0;
  withTransaction(db, () => {
    const fixTvStmt = db.prepare(`
      UPDATE autonomous_streams
      SET type = 'live_tv',
          category = CASE
            WHEN lower(title) LIKE '%sinema%' OR lower(title) LIKE '%cinema%' OR lower(title) LIKE '%movie%' OR lower(title) LIKE '%film%'
            THEN 'Yabancı Sinema'
            ELSE 'Canlı TV'
          END
      WHERE id = ?
    `);
    for (const r of tvInVodRows) {
      fixTvStmt.run(r.id);
      fixedVodTv++;
    }
  });
  console.log(`Moved ${fixedVodTv} TV channels out of VOD into Canlı TV / Yabancı Sinema.`);

  // --------------------------------------------------------------------------
  // 2c. PURGE MISMATCHED LINKS & RESEED HD FILM CEHENNEMI & TURKISH SERIES
  // --------------------------------------------------------------------------
  console.log("2c. Purging mismatched series links and activating standalone SetPlay embeds...");
  db.prepare(`
    DELETE FROM autonomous_streams
    WHERE id IN ('hdf-movie-bizimicinsampiyon', 'hdf-movie-topgun', 'hdf-movie-lotr1', 'series-yeralti-ep20', 'series-behzatc-ep01')
       OR stream_url LIKE '%Tears-of-Steel%'
       OR stream_url LIKE '%test-streams.mux.dev%'
       OR stream_url LIKE '%archive.org%tears%'
       OR (source = 'HD Film Cehennemi' AND stream_url LIKE '%/film/%')
  `).run();

  db.prepare(`
    UPDATE autonomous_streams
    SET status = 'active',
        quarantine_reason = NULL,
        failure_count = 0
    WHERE source = 'HD Film Cehennemi'
  `).run();

  // --------------------------------------------------------------------------
  // 3. CLEAN UP & MIGRATE 'Bilinmeyen' AND 'Diğer' TO 'Canlı TV' OR M3U TAG
  // --------------------------------------------------------------------------
  console.log("3. Automatically moving all Bilinmeyen & Diğer IPTV streams to Canlı TV...");
  const unknownRows = db.prepare(`
    SELECT id, title, category, type, source, stream_url, geo_country
    FROM autonomous_streams
    WHERE category = 'Bilinmeyen'
       OR category = 'Diğer'
       OR category IS NULL
       OR title = 'Bilinmeyen'
       OR title = 'BILINMEYEN'
       OR title LIKE '%unknown%'
       OR title LIKE '%untitled%'
       OR title LIKE '%github.com%'
       OR title LIKE '%.m3u%'
       OR title LIKE '%cesitli%'
       OR title LIKE '%çeşitli%'
       OR title LIKE '%tara %'
       OR title LIKE '%hayati%'
       OR source LIKE '%tara%'
       OR source LIKE '%github%'
  `).all() as any[];

  let updatedUnknowns = 0;
  withTransaction(db, () => {
    const updateStmt = db.prepare(`
      UPDATE autonomous_streams
      SET category = 'Canlı TV',
          type = 'live_tv',
          title = CASE
            WHEN title = 'Bilinmeyen' OR title = 'BILINMEYEN' OR title LIKE '%unknown%' OR title LIKE '%untitled%'
            THEN 'IPTV Canlı Yayın ' || substr(id, 1, 6)
            ELSE title
          END,
          source = CASE
            WHEN source IS NULL OR source = '' OR source = 'Diğer' OR source LIKE '%github%'
            THEN 'Toplu M3U / IPTV Listesi'
            ELSE source
          END
      WHERE id = ?
    `);

    for (const r of unknownRows) {
      updateStmt.run(r.id);
      updatedUnknowns++;
    }
  });
  console.log(`Migrated ${updatedUnknowns} unknown streams to category 'Canlı TV'.`);

  // --------------------------------------------------------------------------
  // 4. ENSURE ALL VERIFIED TURKISH CHANNELS, MOVIES, AND SERIES ARE SEEDED
  // --------------------------------------------------------------------------
  console.log("4. Seeding official Turkish channels, verified movies & series...");
  seedTurkishChannels(db);
  seedHdFilmCehennemi(db);
  seedTurkishSeries(db);

  // --------------------------------------------------------------------------
  // 5. UPDATE CLEAN BACKUP
  // --------------------------------------------------------------------------
  const backupDir = path.resolve(process.cwd(), "data/backup");
  if (!fs.existsSync(backupDir)) fs.mkdirSync(backupDir, { recursive: true });
  fs.copyFileSync(
    path.resolve(process.cwd(), "data/streams.db"),
    path.join(backupDir, "clean-backup.db")
  );
  console.log("5. Updated clean database backup at data/backup/clean-backup.db");
  console.log("=== FULL SANITIZATION COMPLETED ===");
}

if (process.argv[1] && process.argv[1].includes("clean-all-categories")) {
  cleanAllCategoriesAndChannels();
}
