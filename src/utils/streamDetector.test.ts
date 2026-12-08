import test from "node:test";
import assert from "node:assert/strict";
import { detectStreamType, isPrivateOrLoopback } from "./streamDetector";

test("detectStreamType classifies HLS, DASH, MP4 and rejects media segments", () => {
  assert.equal(detectStreamType("https://cdn.example.com/live/master.m3u8?token=abc"), "hls");
  assert.equal(detectStreamType("https://cdn.example.com/stream", "application/vnd.apple.mpegurl"), "hls");
  assert.equal(detectStreamType("https://cdn.example.com/live/manifest.mpd"), "dash");
  assert.equal(detectStreamType("https://archive.org/download/gemide/movie.mp4"), "mp4");
  assert.equal(detectStreamType("https://cdn.example.com/seg001.ts"), "unknown");
  assert.equal(detectStreamType("https://cdn.example.com/app.js"), "unknown");
});

test("isPrivateOrLoopback rejects loopback, LAN, metadata and non-http protocols", () => {
  assert.equal(isPrivateOrLoopback("http://localhost:3000/test.m3u8"), true);
  assert.equal(isPrivateOrLoopback("http://127.0.0.1/master.m3u8"), true);
  assert.equal(isPrivateOrLoopback("http://192.168.1.50/live.m3u8"), true);
  assert.equal(isPrivateOrLoopback("http://10.0.0.1/live.m3u8"), true);
  assert.equal(isPrivateOrLoopback("http://169.254.169.254/latest"), true);
  assert.equal(isPrivateOrLoopback("ftp://example.com/video.mp4"), true);
  assert.equal(isPrivateOrLoopback("https://tv-trt1.medya.trt.com.tr/master_720.m3u8"), false);
});
