import test from "node:test";
import assert from "node:assert/strict";
import {
  classifyBrowseCapture,
  deleteTvBroStreams,
  deriveCleanStreamTitle,
  isNonMediaTrapUrl,
  listTvBroDbStreams,
  persistCapturedStreamToDb,
} from "./browse-persist";

test("isNonMediaTrapUrl blocks YouTube watch pages and analytics trackers", () => {
  assert.equal(isNonMediaTrapUrl("https://www.youtube.com/watch?v=dQw4w9WgXcQ"), true);
  assert.equal(isNonMediaTrapUrl("https://youtu.be/abc123"), true);
  assert.equal(isNonMediaTrapUrl("https://www.googletagmanager.com/gtag/js"), true);
  assert.equal(isNonMediaTrapUrl("https://video.twimg.com/amplify_video/123/pl/stream.m3u8"), false);
});

test("deriveCleanStreamTitle cleans generic titles and URL segments", () => {
  assert.equal(
    deriveCleanStreamTitle("Yakalanan Akış (12:00)", "https://cdn.example.com/movies/gemide-1998-hd.mp4"),
    "gemide 1998 hd"
  );
  assert.equal(
    deriveCleanStreamTitle("Mehmed Fetihler Sultanı 92. Bölüm", "https://eu1.tabii.com/pbr/711824.m3u8"),
    "Mehmed Fetihler Sultanı 92. Bölüm"
  );
});

test("classifyBrowseCapture honors explicit targetType and infers series/movies", () => {
  const seriesRes = classifyBrowseCapture({
    url: "https://cdn.example.com/tuzlu_kahve_11_bolum.m3u8",
    referer: "https://www.ddizi.tel/",
    targetType: "auto",
  });
  assert.equal(seriesRes.persistedType, "series");
  assert.equal(seriesRes.resolvedCategory, "Diziler (TV-Bro)");

  const movieRes = classifyBrowseCapture({
    url: "https://cdn.example.com/archive/sample.m3u8",
    targetType: "movie",
    quality: "1080P",
  });
  assert.equal(movieRes.persistedType, "movie");
  assert.equal(movieRes.resolvedCategory, "Filmler (TV-Bro)");
  assert.equal(movieRes.qualityTier, "1080P");
});

test("persistCapturedStreamToDb inserts, lists, updates and deletes TV-Bro streams cleanly", () => {
  const uniqueUrl = `https://cdn.example.com/tvbro-test-${Date.now()}/master.m3u8`;
  const created = persistCapturedStreamToDb({
    url: uniqueUrl,
    title: "TV-Bro Test Canlı Yayın",
    referer: "https://www.ddizi.tel/",
    userAgent: "TestUA/1.0",
    targetType: "live_tv",
  });

  assert.ok(created && created.id.startsWith("tvbro_"));
  assert.equal(created.isNew, true);
  assert.equal(created.persistedType, "live_tv");

  const listed = listTvBroDbStreams(50);
  const found = listed.find((item) => item.id === created.id);
  assert.ok(found, "Persisted TV-Bro stream must appear in DB list");
  assert.equal(found?.referer, "https://www.ddizi.tel/");

  const updated = persistCapturedStreamToDb({
    url: uniqueUrl,
    title: "TV-Bro Test Güncel Dizi 5. Bölüm",
    targetType: "series",
  });
  assert.ok(updated);
  assert.equal(updated.isNew, false);
  assert.equal(updated.persistedType, "series");

  deleteTvBroStreams(created.id);
  const afterDelete = listTvBroDbStreams(50).find((item) => item.id === created.id);
  assert.equal(afterDelete, undefined);
});
