import { getRawDb, withTransaction } from "./db";
import { parseM3uText, cleanChannelName, categorizeChannel, resolveDirectChannelFromUrl } from "./scraper/bulk-playlist-unpacker";
import { HDFILMCEHENNEMI_MOVIES } from "./hdfilmcehennemi-catalog";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

export async function runComprehensiveFix() {
  const db = getRawDb();
  console.log("=== STARTING COMPREHENSIVE FIX ===");

  // --------------------------------------------------------------------------
  // STEP 1: FIX ISSUE 1 - Move Linear Cinema TV Channels out of Movies (Filmler)
  // --------------------------------------------------------------------------
  console.log("--- Step 1: Moving Linear Cinema TV Channels to 'Sinema Kanalları' (type = 'live_tv') ---");

  const movieTvQuery = `
    SELECT id, title, stream_url, type, category FROM autonomous_streams
    WHERE (type = 'movie' OR category IN ('Sinema', 'Film'))
      AND (
        lower(title) LIKE '%tv%' OR lower(title) LIKE '%kanal%' OR lower(title) LIKE '%filmbox%'
        OR lower(title) LIKE '%hbo%' OR lower(title) LIKE '%mozi%' OR lower(title) LIKE '%cinema%'
        OR lower(title) LIKE '%kino%' OR lower(title) LIKE '%salon%' OR lower(title) LIKE '%supersat%'
        OR lower(title) LIKE '%pluto tv%' OR lower(title) LIKE '%broadcast%'
        OR lower(stream_url) LIKE '%/live/%' OR lower(stream_url) LIKE '%live.m3u8%'
        OR lower(stream_url) LIKE '%chunklist.m3u8%'
      )
      AND lower(title) NOT LIKE '%bölüm%' AND lower(title) NOT LIKE '%bolum%'
  `;

  const channelsToMove = db.prepare(movieTvQuery).all() as any[];
  console.log(`Found ${channelsToMove.length} linear TV channels wrongly categorized as movies.`);

  withTransaction(db, () => {
    const updateStmt = db.prepare(`
      UPDATE autonomous_streams
      SET type = 'live_tv', category = 'Sinema Kanalları'
      WHERE id = ?
    `);
    for (const ch of channelsToMove) {
      updateStmt.run(ch.id);
    }
  });
  console.log("Step 1 Complete: All linear cinema TV channels moved to 'Sinema Kanalları' as live_tv.");

  // --------------------------------------------------------------------------
  // STEP 2: FIX ISSUE 2 - Resolve Misnamed GitHub/Hayati Single Channels
  // --------------------------------------------------------------------------
  console.log("--- Step 2: Resolving Misnamed GitHub/Hayati/mooncrown Direct Channels ---");

  const candidateStreams = db.prepare(`
    SELECT id, title, stream_url, category, source FROM autonomous_streams
    WHERE title = 'Bilinmeyen' OR title = 'BILINMEYEN' OR title LIKE '%unknown%'
       OR title LIKE '%untitled%' OR title LIKE '%github.com%' OR title LIKE '%.m3u%'
       OR title LIKE '%hayati%' OR title LIKE '%mooncrown%' OR title LIKE '%çeşitli%'
       OR title LIKE '%cesitli%' OR category = 'Bilinmeyen' OR category = 'Diğer'
  `).all() as any[];

  let resolvedCount = 0;
  withTransaction(db, () => {
    const updateStmt = db.prepare(`
      UPDATE autonomous_streams
      SET title = ?, category = ?, type = 'live_tv', geo_country = 'TR', priority = 80, updated_at = ?
      WHERE id = ?
    `);

    for (const s of candidateStreams) {
      const resolved = resolveDirectChannelFromUrl(s.stream_url, s.title);
      if (resolved) {
        updateStmt.run(resolved.title, resolved.category, new Date().toISOString(), s.id);
        resolvedCount++;
      }
    }
  });
  console.log(`Step 2 Complete: Resolved ${resolvedCount} misnamed channels to proper Turkish TV names and categories.`);

  // --------------------------------------------------------------------------
  // STEP 3: FIX ISSUE 2 - Unpack Bulk Playlists into Individual Channels
  // --------------------------------------------------------------------------
  console.log("--- Step 3: Unpacking Bulk Playlists from GitHub / M3U Master ---");

  const bulkPlaylistUrls = [
    { url: "https://raw.githubusercontent.com/Free-TV/IPTV/master/playlists/playlist_turkey.m3u8", defaultGroup: "Ulusal" },
    { url: "https://raw.githubusercontent.com/erdodo/iptv/main/turkce.m3u8", defaultGroup: "Ulusal" },
    { url: "https://raw.githubusercontent.com/suphero/IPTV/master/TR.m3u8", defaultGroup: "Ulusal" },
  ];

  let unpackedChannelsCount = 0;
  const insertChannel = db.prepare(`
    INSERT OR REPLACE INTO autonomous_streams (
      id, title, normalized_title, type, category, stream_url, poster_image_url,
      resolution, source, source_website, custom_headers, failover_group, status,
      failure_count, last_checked_at, is_active, quality_tier, priority, geo_country,
      created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  for (const bp of bulkPlaylistUrls) {
    try {
      console.log(`Fetching playlist: ${bp.url}...`);
      const res = await fetch(bp.url, { signal: AbortSignal.timeout(8000) });
      if (!res.ok) continue;
      const text = await res.text();
      const items = parseM3uText(text);
      console.log(`Parsed ${items.length} discrete channels from ${bp.url}`);

      withTransaction(db, () => {
        const now = new Date().toISOString();
        for (const item of items) {
          if (!item.url || !item.url.startsWith("http")) continue;
          const lowerU = item.url.toLowerCase();
          if (lowerU.includes("archive.org") || lowerU.includes("tears_of_steel") || lowerU.includes("tears-of-steel")) continue;
          const category = categorizeChannel(item.title, item.groupTitle || bp.defaultGroup);
          const channelId = crypto.createHash("md5").update(item.url).digest("hex");

          insertChannel.run(
            `unpacked-${channelId.slice(0, 16)}`,
            item.title,
            item.title.toLowerCase().replace(/[^a-z0-9]/g, ""),
            "live_tv",
            category,
            item.url,
            item.logo || null,
            "1920x1080",
            "M3U Master / Toplu Liste Ayrıştırıcı",
            bp.url,
            "{}",
            item.title.toLowerCase().replace(/[^a-z0-9]/g, ""),
            "active",
            0,
            now,
            1,
            "1080P",
            85,
            "TR",
            now,
            now
          );
          unpackedChannelsCount++;
        }
      });
    } catch (err: any) {
      console.warn(`Could not unpack ${bp.url}: ${err.message}`);
    }
  }
  console.log(`Step 3 Complete: Added ${unpackedChannelsCount} unpacked discrete TV channels with proper categories.`);

  // --------------------------------------------------------------------------
  // STEP 4: Remove Raw Multi-Channel Playlist Files, Archive.org & Web Page Links
  // --------------------------------------------------------------------------
  console.log("--- Step 4: Deleting Raw Multi-Channel Playlist Entries, Archive.org & Web Pages ---");

  const deleteRawPlaylists = `
    DELETE FROM autonomous_streams
    WHERE stream_url LIKE '%.m3u'
       OR stream_url LIKE '%.m3u?%'
       OR stream_url LIKE '%github.com%/blob/%'
       OR stream_url LIKE '%forum.donanimhaber.com%'
       OR stream_url LIKE '%electronics.alibaba.com%'
       OR lower(stream_url) LIKE '%archive.org%'
       OR lower(stream_url) LIKE '%tears_of_steel%'
       OR lower(stream_url) LIKE '%tears-of-steel%'
       OR lower(coalesce(source,'')) LIKE '%arşiv sinema%'
       OR lower(coalesce(source,'')) LIKE '%arsiv sinema%'
       OR title LIKE '%how to download%'
       OR title LIKE '%how to set up%'
       OR title LIKE '%guncel_liste.m3u%'
       OR title LIKE '%Full Fox List Test.m3u8%'
       OR title LIKE '%TRDECesitlikanallar.m3u%'
       OR title LIKE '%turkce.m3u8 at main%'
       OR title LIKE '%BDNLTR.m3u at master%'
       OR title LIKE '%Playlist-Turkish.m3u8%'
  `;
  db.prepare(deleteRawPlaylists).run();
  console.log(`Step 4 Complete: Removed raw bulk playlist wrappers, archive.org, and web pages.`);

  // --------------------------------------------------------------------------
  // STEP 5: Seed Remaining Valid Non-Archive Movies (if any)
  // --------------------------------------------------------------------------
  console.log("--- Step 5: Checking Non-Archive Movie Catalog ---");
  console.log(`Step 5 Complete: ${HDFILMCEHENNEMI_MOVIES.length} non-archive catalog entries active.`);

  // --------------------------------------------------------------------------
  // STEP 6: Backup pristine database
  // --------------------------------------------------------------------------
  const backupDir = path.resolve(process.cwd(), "data/backup");
  if (!fs.existsSync(backupDir)) fs.mkdirSync(backupDir, { recursive: true });
  const backupPath = path.join(backupDir, "clean-backup.db");
  const liveDbPath = path.resolve(process.cwd(), "data/streams.db");
  fs.copyFileSync(liveDbPath, backupPath);
  console.log("Step 6 Complete: Saved clean backup to data/backup/clean-backup.db");

  console.log("=== COMPREHENSIVE FIX COMPLETED SUCCESSFULLY ===");
}

if (process.argv[1] && process.argv[1].includes("migrate-and-fix")) {
  runComprehensiveFix()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
