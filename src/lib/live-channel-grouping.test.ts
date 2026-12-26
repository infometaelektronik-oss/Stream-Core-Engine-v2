import test from "node:test";
import assert from "node:assert/strict";
import {
  normalizeLiveChannelKey,
  groupLiveChannelBackups,
  type GroupableStream,
} from "./live-channel-grouping";

test("normalizeLiveChannelKey merges quality/live suffix variants while keeping unidentified rows separate", () => {
  assert.equal(normalizeLiveChannelKey("ATV"), "atv");
  assert.equal(normalizeLiveChannelKey("ATV HD"), "atv");
  assert.equal(normalizeLiveChannelKey("ATV Canlı Yayın"), "atv");
  assert.equal(normalizeLiveChannelKey("NOW TV HD (FOX)"), "now tv");
  assert.equal(normalizeLiveChannelKey("NOW TV"), "now tv");
  assert.equal(normalizeLiveChannelKey("Star TV Canlı Yayın"), "star tv");
  assert.equal(normalizeLiveChannelKey("Star TV HD"), "star tv");
  assert.equal(normalizeLiveChannelKey("Show TV HD"), "show tv");
  assert.equal(normalizeLiveChannelKey("TV8 HD"), "tv8");

  // Unidentified rows & playlist dumps must NOT collapse together
  assert.equal(normalizeLiveChannelKey("Bilinmeyen"), null);
  assert.equal(normalizeLiveChannelKey("Unknown Channel"), null);
  assert.equal(normalizeLiveChannelKey("iptv/tr.m3u at master · user/repo · github"), null);
});

test("groupLiveChannelBackups picks highest-quality active stream as primary and preserves unique backups", () => {
  const rows: GroupableStream[] = [
    {
      id: "atv-sd",
      title: "ATV",
      stream_url: "https://cdn1.example/atv_sd.m3u8",
      status: "active",
      quality_tier: "480P",
      priority: 50,
      response_ms: 900,
    },
    {
      id: "atv-fhd",
      title: "ATV HD",
      stream_url: "https://cdn2.example/atv_1080p.m3u8",
      status: "active",
      quality_tier: "1080P",
      priority: 95,
      response_ms: 180,
    },
    {
      id: "atv-hd",
      title: "ATV Canlı Yayın",
      stream_url: "https://cdn3.example/atv_720p.m3u8",
      status: "active",
      quality_tier: "720P",
      priority: 95,
      response_ms: 240,
    },
    {
      id: "atv-dup-url",
      title: "ATV FHD",
      stream_url: "https://cdn2.example/atv_1080p.m3u8",
      status: "active",
      quality_tier: "1080P",
      priority: 95,
      response_ms: 190,
    },
    {
      id: "unk-1",
      title: "Bilinmeyen",
      stream_url: "https://cdn4.example/1.m3u8",
      status: "active",
    },
    {
      id: "unk-2",
      title: "Bilinmeyen",
      stream_url: "https://cdn4.example/2.m3u8",
      status: "active",
    },
  ];

  const grouped = groupLiveChannelBackups(rows);
  assert.equal(grouped.length, 3); // 1 ATV + 2 separate Bilinmeyen

  const atv = grouped[0];
  assert.equal(atv.id, "atv-fhd");
  assert.equal(atv.backup_count, 2); // dup URL skipped, 720p & 480p kept as backups
  assert.deepEqual(
    atv.backups.map((b) => b.id),
    ["atv-hd", "atv-sd"]
  );
});
