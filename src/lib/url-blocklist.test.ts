import test from "node:test";
import assert from "node:assert/strict";
import {
  isArchiveOrPlaceholderSource,
  isBlockedMediaDomainOrUrl,
  isNonMediaGithubUrl,
  isNonPlayableEmbedUrl,
  isPlayableDirectStreamUrl,
} from "./url-blocklist";

test("blocks archive.org domains, Arşiv Sinema labels, and placeholder media", () => {
  assert.equal(isArchiveOrPlaceholderSource("https://archive.org/download/movie.mp4"), true);
  assert.equal(isArchiveOrPlaceholderSource("https://ia800100.us.archive.org/12/items/test/test.mp4"), true);
  assert.equal(isArchiveOrPlaceholderSource("https://example.com/stream.mp4", "Arşiv Sinema"), true);
  assert.equal(isArchiveOrPlaceholderSource("https://example.com/stream.mp4", null, "Arşiv Sinema"), true);
  assert.equal(isArchiveOrPlaceholderSource("https://cdn.example.com/tears_of_steel_720p.mp4"), true);
  assert.equal(isArchiveOrPlaceholderSource("https://tv-trt1.medya.trt.com.tr/master_720.m3u8", "TRT 1"), false);
});

test("blocks non-media GitHub navigation pages while allowing raw M3U playlists", () => {
  assert.equal(isNonMediaGithubUrl("https://github.com/iptv-org/iptv/security"), true);
  assert.equal(isNonMediaGithubUrl("https://github.com/iptv-org/iptv/pulse"), true);
  assert.equal(isNonMediaGithubUrl("https://github.com/iptv-org/iptv/forks"), true);
  assert.equal(isNonMediaGithubUrl("https://github.com/iptv-org/iptv/projects"), true);
  assert.equal(isNonMediaGithubUrl("https://github.com/example/repo/raw/main/tr.m3u"), false);
  assert.equal(isNonMediaGithubUrl("https://raw.githubusercontent.com/example/repo/main/tr.m3u8"), false);
});

test("identifies non-playable watch/embed pages and valid direct streams", () => {
  assert.equal(isNonPlayableEmbedUrl("https://www.youtube.com/watch?v=dQw4w9WgXcQ"), true);
  assert.equal(isNonPlayableEmbedUrl("https://setplay.sbs/player/12345"), true);
  assert.equal(isNonPlayableEmbedUrl("https://tv-trt1.medya.trt.com.tr/master.m3u8"), false);

  assert.equal(isBlockedMediaDomainOrUrl("https://archive.org/details/sample"), true);
  assert.equal(isBlockedMediaDomainOrUrl("https://github.com/foo/bar/security"), true);
  assert.equal(isBlockedMediaDomainOrUrl("https://tv-trt1.medya.trt.com.tr/master.m3u8", "TRT 1"), false);

  assert.equal(isPlayableDirectStreamUrl("https://cdn.example.com/live/stream.m3u8"), true);
  assert.equal(isPlayableDirectStreamUrl("https://cdn.example.com/movie/film.mp4"), true);
  assert.equal(isPlayableDirectStreamUrl("https://archive.org/download/film.mp4"), false);
  assert.equal(isPlayableDirectStreamUrl("https://www.youtube.com/watch?v=1234"), false);
});
