import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  canonicalizeMediaUrl,
  isStrictMovieOrSeriesItem,
  parseJsonLdMedia,
  parseNextDataMedia,
  parseSitemapXml,
  parseHtmlCatalogAndNextPage,
  titleFromUrlSlug,
} from "./adaptive-recon.server";
import { readExternalCookieFiles } from "./cookie-vault.server";

test("titleFromUrlSlug skips numeric trailing IDs like Show TV /83250", () => {
  const title = titleFromUrlSlug(
    "https://www.showtv.com.tr/dizi/tum_bolumler/kuzey-yildizi-ilk-ask-sezon-1-bolum-1-izle/83250"
  );
  assert.equal(title.includes("83250"), false);
  assert.equal(/kuzey/i.test(title), true);
});

test("canonicalizeMediaUrl normalizes trailing slashes, hashes, and tracking query params", () => {
  const a = canonicalizeMediaUrl("https://infilmizle.com/ornek-film-izle/?utm_source=x&fbclid=123#player");
  const b = canonicalizeMediaUrl("https://infilmizle.com/ornek-film-izle");
  assert.equal(a, "https://infilmizle.com/ornek-film-izle");
  assert.equal(a, b);
});

test("isStrictMovieOrSeriesItem rejects trailers, short films, and music while keeping movies and series", () => {
  assert.equal(isStrictMovieOrSeriesItem("Hızlı ve Öfkeli 10 Fragman", "https://site.com/film-fragman"), false);
  assert.equal(isStrictMovieOrSeriesItem("Kısa Film Yarışması", "https://site.com/kisa-film-izle"), false);
  assert.equal(isStrictMovieOrSeriesItem("Tarkan Konser Klip", "https://site.com/muzik/konser"), false);
  assert.equal(isStrictMovieOrSeriesItem("Çaykovski: Aydınlıktan Karanlığa Konseri", "https://puhutv.com/caykovski-konseri-izle"), false);
  assert.equal(isStrictMovieOrSeriesItem("Anadolu Ateşi Aspendos Gösterisi", "https://puhutv.com/anadolu-atesi-aspendos-gosterisi-izle"), false);
  assert.equal(
    isStrictMovieOrSeriesItem("Örnek Video", "https://site.com/video-izle", {
      schemaType: "MusicVideo",
    }),
    false
  );
  assert.equal(
    isStrictMovieOrSeriesItem("Kısa Kesit", "https://site.com/video-izle", {
      schemaType: "VideoObject",
      durationSeconds: 180,
    }),
    false
  );
  assert.equal(
    isStrictMovieOrSeriesItem("Cinayet Kitabı (2026)", "https://infilmizle.com/cinayet-kitabi/", {
      schemaType: "Movie",
      durationSeconds: 6400,
    }),
    true
  );
  assert.equal(
    isStrictMovieOrSeriesItem("Ömür Usta 6. Bölüm", "https://www.trdiziizle.tv/omur-usta-6-bolum-izle/", {
      schemaType: "TVEpisode",
    }),
    true
  );
});

test("parseJsonLdMedia extracts Movie/TVSeries/ItemList and filters MusicVideo or short VideoObject", () => {
  const html = `
    <html><head>
      <script type="application/ld+json">
      {
        "@context": "https://schema.org",
        "@type": "ItemList",
        "itemListElement": [
          { "@type": "Movie", "name": "Son Yemek (2026)", "url": "https://infilmizle.com/son-yemek/?utm_medium=home" },
          { "@type": "MusicVideo", "name": "Şarkı Klibi", "url": "https://infilmizle.com/klip" },
          { "@type": "VideoObject", "name": "Fragman Tanıtım", "url": "https://infilmizle.com/tanitim", "duration": "PT2M10S" },
          { "@type": "TVSeries", "name": "Gönül Dağı", "url": "https://www.ddizi.tel/dizi/gonul-dagi" }
        ]
      }
      </script>
    </head><body></body></html>
  `;
  const items = parseJsonLdMedia(html, "https://infilmizle.com/", "InFilmizle", "movie");
  assert.equal(items.length, 2);
  assert.deepEqual(
    items.map((i) => ({ title: i.title, type: i.type, url: i.url })),
    [
      { title: "Son Yemek", type: "movie", url: "https://infilmizle.com/son-yemek" },
      { title: "Gönül Dağı", type: "series", url: "https://www.ddizi.tel/dizi/gonul-dagi" },
    ]
  );
});

test("parseNextDataMedia extracts media items from __NEXT_DATA__ script payload", () => {
  const html = `
    <html><body>
      <script id="__NEXT_DATA__" type="application/json">
      {"props":{"pageProps":{"data":{"items":[
        {"name":"Şahsiyet","slug":"/sahsiyet-detay","type":"SERIE"},
        {"name":"Fragman Kesit","slug":"/sahsiyet-fragman-izle","type":"CLIP"}
      ]}}}}
      </script>
    </body></html>
  `;
  const items = parseNextDataMedia(html, "https://puhutv.com/dizi", "PuhuTV", "series");
  assert.equal(items.length, 1);
  assert.equal(items[0].title, "Şahsiyet");
  assert.equal(items[0].type, "series");
  assert.equal(items[0].url, "https://puhutv.com/sahsiyet-detay");
});

test("parseSitemapXml parses child sitemaps and filters non-media entries", () => {
  const indexXml = `<?xml version="1.0" encoding="UTF-8"?>
    <sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
      <sitemap><loc>https://puhutv.com/sitemap/filmler/1.xml</loc></sitemap>
      <sitemap><loc>https://puhutv.com/sitemap/diziler/1.xml</loc></sitemap>
      <sitemap><loc>https://puhutv.com/sitemap/kategoriler/1.xml</loc></sitemap>
    </sitemapindex>`;
  const parsedIdx = parseSitemapXml(indexXml, "https://puhutv.com/dizi");
  assert.deepEqual(parsedIdx.childSitemaps, [
    "https://puhutv.com/sitemap/filmler/1.xml",
    "https://puhutv.com/sitemap/diziler/1.xml",
  ]);

  const urlsetXml = `<?xml version="1.0" encoding="UTF-8"?>
    <urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
      <url><loc>https://puhutv.com/sahsiyet-detay</loc></url>
      <url><loc>https://puhutv.com/sahsiyet-fragman-izle</loc></url>
      <url><loc>https://puhutv.com/kisa-film-ozel</loc></url>
    </urlset>`;
  const parsedUrls = parseSitemapXml(urlsetXml, "https://puhutv.com/dizi");
  assert.deepEqual(parsedUrls.pageUrls, ["https://puhutv.com/sahsiyet-detay"]);
});

test("parseHtmlCatalogAndNextPage extracts unique movies/series and pagination via Cheerio", () => {
  const html = `
    <html>
      <head><link rel="next" href="/page/2/" /></head>
      <body>
        <a href="/ornek-film-izle/"><h2>Örnek Film (2026)</h2></a>
        <a href="/ornek-film-izle/?utm_source=dup">Örnek Film Tekrar</a>
        <a href="/ornek-fragman-izle/">Örnek Fragman</a>
        <a href="/kategori/aksiyon/">Aksiyon Filmleri</a>
      </body>
    </html>
  `;
  const parsed = parseHtmlCatalogAndNextPage(html, "https://infilmizle.com/", "InFilmizle", "movie");
  assert.equal(parsed.items.length, 1);
  assert.equal(parsed.items[0].title, "Örnek Film");
  assert.equal(parsed.items[0].url, "https://infilmizle.com/ornek-film-izle");
  assert.equal(parsed.nextPageUrl, "https://infilmizle.com/page/2");
});

test("readExternalCookieFiles loads cookies from COOKIES_FILE_PATH cleanly", () => {
  const tmpFile = path.join(os.tmpdir(), `test-cookies-${Date.now()}.json`);
  fs.writeFileSync(
    tmpFile,
    JSON.stringify([
      {
        domain: ".example-vod.tv",
        name: "session_token",
        value: "secret_abc_123",
        path: "/",
        secure: true,
        httpOnly: true,
      },
    ]),
    "utf8"
  );
  const prev = process.env.COOKIES_FILE_PATH;
  process.env.COOKIES_FILE_PATH = tmpFile;
  try {
    const loaded = readExternalCookieFiles();
    assert.equal(loaded.some((c) => c.domain === ".example-vod.tv" && c.name === "session_token"), true);
  } finally {
    if (prev === undefined) delete process.env.COOKIES_FILE_PATH;
    else process.env.COOKIES_FILE_PATH = prev;
    fs.unlinkSync(tmpFile);
  }
});
