import test from "node:test";
import assert from "node:assert/strict";
import {
  parseJustWatchEdges,
  resolveJustWatchPosterUrl,
  resolveJustWatchWatchUrl,
} from "./justwatch.server";

test("resolveJustWatchPosterUrl and resolveJustWatchWatchUrl format relative JustWatch paths cleanly", () => {
  assert.equal(
    resolveJustWatchPosterUrl("/poster/323088029/{profile}/gassal.{format}"),
    "https://images.justwatch.com/poster/323088029/s718/gassal.jpg"
  );
  assert.equal(resolveJustWatchPosterUrl(null), null);
  assert.equal(
    resolveJustWatchWatchUrl("/tr/film/the-90s-club", null),
    "https://www.justwatch.com/tr/film/the-90s-club"
  );
  assert.equal(
    resolveJustWatchWatchUrl("/tr/dizi/gassal", "https://www.tabii.com/detail/438813/gassal"),
    "https://www.tabii.com/detail/438813/gassal"
  );
});

test("parseJustWatchEdges extracts movies, series, and 1 row per episode while filtering trailers/music/shorts", () => {
  const edges = [
    {
      node: {
        id: "tm1176108",
        objectType: "MOVIE",
        content: {
          title: "The 90s Club",
          originalTitle: "The 90s Club",
          fullPath: "/tr/film/the-90s-club",
          originalReleaseYear: 2022,
          posterUrl: "/poster/359544722/{profile}/the-90s-club.{format}",
          externalIds: { imdbId: "tt18225078", tmdbId: "950237" },
        },
        offers: [
          {
            monetizationType: "FREE",
            standardWebURL: null,
            package: { clearName: "JustWatch TV Beta", shortName: "jfb" },
          },
        ],
      },
    },
    {
      node: {
        id: "tm999999",
        objectType: "MOVIE",
        content: {
          title: "Yeni Film Fragmanı",
          fullPath: "/tr/film/yeni-film-fragmani",
          originalReleaseYear: 2026,
        },
        offers: [],
      },
    },
    {
      node: {
        id: "ts463583",
        objectType: "SHOW",
        content: {
          title: "Gassal",
          originalTitle: "Gassal",
          fullPath: "/tr/tv-sovu/gassal",
          originalReleaseYear: 2024,
          posterUrl: "/poster/323088029/{profile}/gassal.{format}",
          externalIds: { imdbId: "tt35082593", tmdbId: "280030" },
        },
        offers: [
          {
            monetizationType: "ADS",
            standardWebURL: "https://www.tabii.com/detail/438813/gassal",
            package: { clearName: "tabii", shortName: "tab" },
          },
          {
            monetizationType: "FLATRATE",
            standardWebURL: "https://www.netflix.com/title/123456",
            package: { clearName: "Netflix", shortName: "nfx" },
          },
        ],
        seasons: [
          {
            id: "tss1",
            content: { title: "Sezon 1", seasonNumber: 1 },
            episodes: [
              { id: "tse1", content: { title: "1. Bölüm", episodeNumber: 1, seasonNumber: 1 } },
              { id: "tse2", content: { title: "Yeni Başlangıç", episodeNumber: 2, seasonNumber: 1 } },
            ],
          },
        ],
      },
    },
  ];

  const { rows, freePublicUrls } = parseJustWatchEdges(edges, { preferredPackages: ["jfb", "tab"] });
  assert.equal(rows.length, 4); // 1 movie + 1 series + 2 episodes (trailer excluded)

  const movie = rows.find((r) => r.mediaType === "movie");
  assert.ok(movie);
  assert.equal(movie.providerName, "JustWatch TV Beta");
  assert.equal(movie.watchUrl, "https://www.justwatch.com/tr/film/the-90s-club");
  assert.equal(movie.imdbId, "tt18225078");

  const eps = rows.filter((r) => r.mediaType === "episode");
  assert.equal(eps.length, 2);
  assert.equal(eps[0].seasonNumber, 1);
  assert.equal(eps[0].episodeNumber, 1);
  assert.equal(eps[0].title, "Gassal 1. Sezon 1. Bölüm");
  assert.equal(eps[1].title, "Gassal 1. Sezon 2. Bölüm - Yeni Başlangıç");
  assert.equal(eps[0].canonicalKey, "series:gassal:s01e001");
  assert.equal(eps[1].canonicalKey, "series:gassal:s01e002");

  // Only free public tabii URL enqueued — NEVER Netflix paywall URL!
  assert.deepEqual(freePublicUrls, ["https://www.tabii.com/detail/438813/gassal"]);
});
