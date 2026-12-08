import test from "node:test";
import assert from "node:assert/strict";
import {
  inferResolutionFromUrl,
  isAudioOnlyOrSubVariantUrl,
  parseVariants,
} from "./validate.server";
import {
  expandHigherQualitySiblings,
  isNonPlayableWrapperUrl,
  normalizeVodQualityFields,
  scoreVodCandidate,
} from "./vod-quality.server";
import { getSmartStreamHeaders } from "./smart-referrer";

test("inferResolutionFromUrl detects 4K, 1080p, 720p, 480p, 360p, 270p patterns", () => {
  assert.equal(inferResolutionFromUrl("https://cdn.example.com/movie_3840x2160.mp4").height, 2160);
  assert.equal(inferResolutionFromUrl("https://cdn.example.com/video_1920x1080.mp4").height, 1080);
  assert.equal(inferResolutionFromUrl("https://cdn.example.com/video_1080p.mp4").qualityTier, "FHD");
  assert.equal(inferResolutionFromUrl("https://cdn.example.com/video_1280x720.mp4").height, 720);
  assert.equal(inferResolutionFromUrl("https://cdn.example.com/avc1/640x360/stream.m3u8").height, 360);
  assert.equal(inferResolutionFromUrl("https://cdn.example.com/avc1/480x270/stream.m3u8").height, 270);
  assert.equal(inferResolutionFromUrl("https://archive.org/download/gemideonboarderkancan1080pyoutube/Gemide.mp4").height, 1080);
});

test("isAudioOnlyOrSubVariantUrl flags audio-only and single-resolution sub-playlists", () => {
  assert.equal(isAudioOnlyOrSubVariantUrl("https://fastplay.mom/manifests/abc/tur~audio.txt"), true);
  assert.equal(isAudioOnlyOrSubVariantUrl("https://fastplay.mom/manifests/abc/video~video.txt"), true);
  assert.equal(isAudioOnlyOrSubVariantUrl("https://cdn.tabii.com/hls/123/audio/aac/tr_org/stream.m3u8"), true);
  assert.equal(isAudioOnlyOrSubVariantUrl("https://cdn.tabii.com/hls/123/media-1/stream.m3u8"), true);
  assert.equal(isAudioOnlyOrSubVariantUrl("https://video.twimg.com/amplify_video/1/pl/mp4a/128000/abc.m3u8"), true);
  assert.equal(isAudioOnlyOrSubVariantUrl("https://video.twimg.com/amplify_video/1/pl/avc1/480x270/abc.m3u8"), true);
  assert.equal(isAudioOnlyOrSubVariantUrl("https://fastplay.mom/manifests/abc/master.txt"), false);
  assert.equal(isAudioOnlyOrSubVariantUrl("https://video.twimg.com/amplify_video/1/pl/abc.m3u8?tag=29"), false);
});

test("parseVariants sorts HLS master variants highest resolution and bitrate first", () => {
  const manifest = `#EXTM3U
#EXT-X-STREAM-INF:BANDWIDTH=247000,RESOLUTION=480x270
/amplify_video/1/pl/avc1/480x270/low.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=1970000,RESOLUTION=1280x720
/amplify_video/1/pl/avc1/1280x720/hd.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=7455000,RESOLUTION=1920x1080
/amplify_video/1/pl/avc1/1920x1080/fhd.m3u8`;

  const variants = parseVariants(manifest, "https://video.twimg.com/amplify_video/1/pl/master.m3u8");
  assert.equal(variants.length, 3);
  assert.equal(variants[0].height, 1080);
  assert.equal(variants[0].resolution, "1080p");
  assert.equal(variants[0].bandwidth, 7455);
  assert.equal(variants[1].height, 720);
  assert.equal(variants[2].height, 270);
});

test("expandHigherQualitySiblings upgrades Show TV 720p MP4 and Tabii media-1 URLs", () => {
  const showExpanded = expandHigherQualitySiblings([
    "https://vmcdn.ciner.com.tr/ht/2025/01/01/abc_1280x720.mp4",
  ]);
  assert.ok(showExpanded.includes("https://vmcdn.ciner.com.tr/ht/2025/01/01/abc.m3u8"));
  assert.ok(showExpanded.includes("https://vmcdn.ciner.com.tr/ht/2025/01/01/abc_1920x1080.mp4"));

  const tabiiExpanded = expandHigherQualitySiblings([
    "https://cdn.tabii.com/hls/xyz/media-1/stream.m3u8",
  ]);
  assert.ok(tabiiExpanded.includes("https://cdn.tabii.com/hls/xyz/master.m3u8"));
  assert.ok(tabiiExpanded.includes("https://cdn.tabii.com/hls/xyz/media-5/stream.m3u8"));
  assert.ok(tabiiExpanded.includes("https://cdn.tabii.com/hls/xyz/media-4/stream.m3u8"));
});

test("scoreVodCandidate strongly ranks 1080p master playlists above 720p, sub-variants, and HTML wrappers", () => {
  const master1080 = scoreVodCandidate("https://fastplay.mom/manifests/abc/master.txt", {
    ok: true,
    status: 200,
    resolution: "1080p",
    maxHeight: 1080,
    qualityTier: "FHD",
    bitrateKbps: 5000,
    variants: [{ resolution: "1080p", height: 1080, bandwidth: 5000, url: null }],
    subtitles: [],
    isVideo: true,
    isLive: false,
    isMasterPlaylist: true,
    isAudioOnly: false,
    isShortClip: false,
    durationSec: 6400,
    geoBlocked: false,
    geoCountry: null,
    responseMs: 120,
    customHeaders: {},
  });
  const mp4_720 = scoreVodCandidate("https://vmcdn.ciner.com.tr/ht/2025/01/01/abc_1280x720.mp4");
  const subVar = scoreVodCandidate("https://cdn.tabii.com/hls/xyz/media-1/stream.m3u8");
  const wrapper = scoreVodCandidate("https://setplay.sbs/player/?t=123");

  assert.ok(master1080 > mp4_720);
  assert.ok(mp4_720 > 0);
  assert.ok(subVar < 0);
  assert.ok(wrapper < subVar);
  assert.equal(isNonPlayableWrapperUrl("https://setplay.sbs/player/?t=123"), true);
});

test("normalizeVodQualityFields maps validation metrics into consistent DB fields", () => {
  const fhd = normalizeVodQualityFields({
    ok: true,
    status: 200,
    resolution: "1080p",
    maxHeight: 1080,
    qualityTier: "FHD",
    bitrateKbps: 7455,
    variants: [],
    subtitles: [],
    isVideo: true,
    isLive: false,
    isMasterPlaylist: true,
    isAudioOnly: false,
    isShortClip: false,
    durationSec: null,
    geoBlocked: false,
    geoCountry: null,
    responseMs: 100,
    customHeaders: {},
  });
  assert.equal(fhd.resolution, "1080p");
  assert.equal(fhd.qualityTier, "1080P");
  assert.equal(fhd.priorityBoost, 85);
});

test("isNonPlayableWrapperUrl rejects Yandex image previews while keeping real Yandex video links", () => {
  assert.equal(
    isNonPlayableWrapperUrl(
      "https://downloader.disk.yandex.ru/preview/abc?filename=KSE+59.mp4&content_type=image%2Fjpeg"
    ),
    true
  );
  assert.equal(
    isNonPlayableWrapperUrl(
      "https://downloader.disk.yandex.ru/disk/abc?filename=KSE%2059.mp4&content_type=video%2Fmp4"
    ),
    false
  );
});

test("getSmartStreamHeaders enforces HotStream origin and avoids third-party Referer on Yandex Disk", () => {
  const hs = getSmartStreamHeaders("https://hotstream.club/list/abc123", "https://infilmizle.com/apex-2026/");
  assert.equal(hs.Referer, "https://hotstream.club/");
  assert.equal(hs.Origin, "https://hotstream.club");

  const yx = getSmartStreamHeaders("https://downloader.disk.yandex.ru/disk/abc?filename=KSE.mp4", "https://www.ddizi.tel/");
  assert.equal(yx.Referer, undefined);
});
