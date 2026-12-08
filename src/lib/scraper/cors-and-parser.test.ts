import test from "node:test";
import assert from "node:assert/strict";
import { getSmartStreamHeaders } from "./smart-referrer.js";
import { parseM3uExtended } from "./m3u-parser.js";

test("getSmartStreamHeaders accurately maps Turkish broadcasters to official Referer & Origin", () => {
  // Show TV (Ciner / daioncdn)
  const showHeaders = getSmartStreamHeaders("https://ciner.daioncdn.net/showtv/showtv.m3u8?app=web");
  assert.equal(showHeaders.Referer, "https://www.showtv.com.tr/");
  assert.equal(showHeaders.Origin, "https://www.showtv.com.tr");

  // Star TV (Doğuş / daioncdn)
  const starHeaders = getSmartStreamHeaders("https://dogus.daioncdn.net/startv/startv.m3u8?app=web");
  assert.equal(starHeaders.Referer, "https://www.startv.com.tr/");
  assert.equal(starHeaders.Origin, "https://www.startv.com.tr");

  // ATV (TurkNet / ercdn)
  const atvHeaders = getSmartStreamHeaders("https://rnttwmjcin.turknet.ercdn.net/lcpmvefbyo/atv/atv_720p.m3u8");
  assert.equal(atvHeaders.Referer, "https://www.atv.com.tr/");
  assert.equal(atvHeaders.Origin, "https://www.atv.com.tr");

  // NOW TV
  const nowHeaders = getSmartStreamHeaders("https://rkhubpaomb.turknet.ercdn.net/nowtv/nowtv_720p.m3u8");
  assert.equal(nowHeaders.Referer, "https://www.nowtv.com.tr/");

  // Kanal D
  const kanalDHeaders = getSmartStreamHeaders("https://ackaxsqacw.turknet.ercdn.net/ozfkfbbjba/kanald/kanald_1080p.m3u8");
  assert.equal(kanalDHeaders.Referer, "https://www.kanald.com.tr/");

  // TV8
  const tv8Headers = getSmartStreamHeaders("https://tv8.daioncdn.net/tv8/tv8.m3u8");
  assert.equal(tv8Headers.Referer, "https://www.tv8.com.tr/");
});

test("parseM3uExtended correctly parses IPTV playlist with titles, logos, categories and VLC headers", () => {
  const sampleM3u = `#EXTM3U
#EXTINF:-1 tvg-id="trt1" tvg-name="TRT 1 HD" tvg-logo="https://example.com/trt1.png" group-title="Ulusal",TRT 1 HD
https://tv-trt1.medya.trt.com.tr/master_720.m3u8
#EXTINF:-1 tvg-id="show" tvg-name="Show TV" tvg-logo="https://example.com/show.png" group-title="Ulusal",Show TV HD
#EXTVLCOPT:http-referrer=https://www.showtv.com.tr/
https://ciner.daioncdn.net/showtv/showtv.m3u8?app=showtv_web
#EXTINF:-1 tvg-id="spor" group-title="Spor",TRT Spor HD
https://tv-trtspor.medya.trt.com.tr/master.m3u8
`;

  const parsed = parseM3uExtended(sampleM3u);
  assert.equal(parsed.items.length, 3);

  const trt1 = parsed.items[0];
  assert.equal(trt1.title, "TRT 1 HD");
  assert.equal(trt1.category, "Ulusal");
  assert.equal(trt1.logo, "https://example.com/trt1.png");
  assert.equal(trt1.epgId, "trt1");

  const show = parsed.items[1];
  assert.equal(show.title, "Show TV HD");
  assert.equal(show.category, "Ulusal");
  assert.equal(show.customHeaders["Referer"], "https://www.showtv.com.tr/");

  const spor = parsed.items[2];
  assert.equal(spor.title, "TRT Spor HD");
  assert.equal(spor.category, "Spor");
});

test("4-Tier screening protocol strictly rejects trailers, recaps, teasers, and short clips", async () => {
  const { isShortOrTrailer, isCdnShortOrTrailer, isManifestOrPayloadShort, isLiveBroadcast } = await import("./regex.server.js");

  // Tier 1: Lexical Turkish & Global terms
  assert.equal(isShortOrTrailer("Kurtlar Vadisi 45. Bölüm Fragmanı", "https://example.com/stream.m3u8"), true);
  assert.equal(isShortOrTrailer("Yalı Çapkını 23. Bölüm Özeti", "https://example.com/video.mp4"), true);
  assert.equal(isShortOrTrailer("Gönül Dağı Kısa Sahne", "https://example.com/video.mp4"), true);
  assert.equal(isShortOrTrailer("Inception Official Trailer HD", "https://example.com/video.mp4"), true);
  assert.equal(isShortOrTrailer("Teaser Video #1", "https://example.com/stream.m3u8"), true);
  assert.equal(isShortOrTrailer("Özel Sahne - Final", "https://example.com/stream.m3u8"), true);

  // Tier 2: CDN Path & URL patterns
  assert.equal(isCdnShortOrTrailer("https://cdn.example.com/vod/trailers/master.m3u8"), true);
  assert.equal(isCdnShortOrTrailer("https://video-preview.s3.yandex.net/clip.mp4"), true);
  assert.equal(isCdnShortOrTrailer("https://example.com/videos/haysiyet_10tntkisa_2400.mp4"), true);
  assert.equal(isCdnShortOrTrailer("https://example.com/dizi/short_promo_1.m3u8"), true);

  // Tier 3: Manifest duration check
  const shortManifest = `#EXTM3U
#EXT-X-TARGETDURATION:10
#EXTINF:10.0,
segment1.ts
#EXTINF:10.0,
segment2.ts
#EXT-X-ENDLIST`;
  assert.equal(isManifestOrPayloadShort(shortManifest), true); // 20s < 600s -> short clip!

  const fullMovieManifest = `#EXTM3U
#EXT-X-TARGETDURATION:10
#EXTINF:1800.0,
part1.ts
#EXTINF:1800.0,
part2.ts
#EXT-X-ENDLIST`;
  assert.equal(isManifestOrPayloadShort(fullMovieManifest), false); // 3600s = 1 hour -> full movie!

  // Valid full-length media must pass
  assert.equal(isShortOrTrailer("Ezel 1. Sezon 1. Bölüm", "https://example.com/ezel_s01e01.m3u8"), false);
  assert.equal(isShortOrTrailer("Babam ve Oğlum", "https://example.com/filmler/babam_ve_oglum.mp4"), false);

  // Live broadcast vs VOD separation
  assert.equal(isLiveBroadcast("TRT 1 Canlı Yayın", "https://example.com/live.m3u8", "Ulusal"), true);
  assert.equal(isLiveBroadcast("Kanal D Canlı", "https://example.com/stream.m3u8", "Ulusal"), true);
  assert.equal(isLiveBroadcast("Babam ve Oğlum (2005)", "https://example.com/movie.mp4", "Sinema"), false);
  assert.equal(
    isLiveBroadcast(
      "Kızılcık Şerbeti 149. Bölüm",
      "https://vod.example.com/stream/ep149/chunklist.m3u8",
      "Dizi",
      "#EXTM3U\n#EXT-X-PLAYLIST-TYPE:VOD\n#EXTINF:10.0,\nseg1.ts\n#EXT-X-ENDLIST"
    ),
    false
  );
  assert.equal(
    isLiveBroadcast("Yeşilçam Klasiği", "https://vod.example.com/stream/film_1080p.m3u8", "Sinema"),
    false
  );
});

test("getMediaContentType maps WebVTT subtitles, MPEG-TS, and ISO segments accurately", async () => {
  const { getMediaContentType } = await import("../server-api.js");

  assert.equal(getMediaContentType("https://example.com/subtitles_tr.vtt"), "text/vtt; charset=utf-8");
  assert.equal(getMediaContentType("https://example.com/subtitles_en.webvtt"), "text/vtt; charset=utf-8");
  assert.equal(getMediaContentType("https://example.com/subtitles.srt"), "text/plain; charset=utf-8");
  assert.equal(getMediaContentType("https://example.com/segment_01.ts"), "video/mp2t");
  assert.equal(getMediaContentType("https://example.com/init.m4s"), "video/iso.segment");
  assert.equal(getMediaContentType("https://example.com/movie.mp4"), "video/mp4");
  assert.equal(getMediaContentType("https://example.com/master.m3u8"), "application/vnd.apple.mpegurl; charset=utf-8");
});

test("resolveChannelFromUrl de-obfuscates raw slugs and maps Turkish/international channels", async () => {
  const { resolveChannelFromUrl } = await import("./channel-resolver.js");

  // Turkish national channel patterns
  const trt1 = resolveChannelFromUrl("https://tv-trt1.medya.trt.com.tr/trt_1_1080p.m3u8");
  assert.ok(trt1);
  assert.equal(trt1.title, "TRT 1 HD");
  assert.equal(trt1.category, "Ulusal");

  const show = resolveChannelFromUrl("https://ciner.daioncdn.net/showtv/showtv_live.m3u8");
  assert.ok(show);
  assert.equal(show.title, "Show TV HD");
  assert.equal(show.category, "Ulusal");

  // Domain & Subdomain intelligent extraction
  const petCollective = resolveChannelFromUrl("https://the-pet-collective-international-in.samsung.wurl.tv/playlist.m3u8");
  assert.ok(petCollective);
  assert.equal(petCollective.title, "The Pet Collective TV");

  const huacho = resolveChannelFromUrl("https://tv.huachotv.com/stream.m3u8");
  assert.ok(huacho);
  assert.equal(huacho.title, "Huacho TV");

  // Source website metadata
  const docChannel = resolveChannelFromUrl(
    "http://stream.mcquack.net/419/index.m3u8",
    "Bilinmeyen",
    "https://iptv-org.github.io/iptv/categories/documentary.m3u#offset=80"
  );
  assert.ok(docChannel);
  assert.equal(docChannel.category, "Belgesel");
  assert.notEqual(docChannel.title, "Bilinmeyen");
});

