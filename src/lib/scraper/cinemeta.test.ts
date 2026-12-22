import test from "node:test";
import assert from "node:assert/strict";
import {
  parseCinemetaMetas,
  parseCinemetaYear,
  resolveSafeHttpUrl,
} from "./cinemeta.server";

test("parseCinemetaYear and resolveSafeHttpUrl validate years and block unsafe schemes", () => {
  assert.equal(parseCinemetaYear("2026", undefined), 2026);
  assert.equal(parseCinemetaYear(undefined, "2024–"), 2024);
  assert.equal(parseCinemetaYear(null, "unknown"), null);

  assert.equal(
    resolveSafeHttpUrl("https://images.metahub.space/poster/small/tt18270542/img"),
    "https://images.metahub.space/poster/small/tt18270542/img"
  );
  assert.equal(resolveSafeHttpUrl("javascript:alert(1)"), null);
  assert.equal(resolveSafeHttpUrl("data:image/png;base64,abc"), null);
  assert.equal(resolveSafeHttpUrl("magnet:?xt=urn:btih:12345"), null);
});

test("parseCinemetaMetas parses movies, series, and regular episodes while skipping season 0 extras and invalid items", () => {
  const movieRows = parseCinemetaMetas(
    [
      {
        id: "tt18270542",
        name: "Ray Gunn",
        year: "2026",
        moviedb_id: 999123,
        imdbRating: "8.1",
        genres: ["Animation", "Sci-Fi"],
        poster: "https://images.metahub.space/poster/small/tt18270542/img",
      },
      {
        id: "invalid-id",
        name: "Bad Entry",
      },
      {
        id: "tt1111111",
        name: "Yeni Film Fragmanı",
      },
    ],
    "movie"
  );

  assert.equal(movieRows.length, 1);
  assert.equal(movieRows[0].imdbId, "tt18270542");
  assert.equal(movieRows[0].releaseYear, 2026);
  assert.equal(movieRows[0].imdbRating, 8.1);
  assert.equal(movieRows[0].refUrl, "https://www.imdb.com/title/tt18270542/");
  assert.equal(movieRows[0].genres, "Animation, Sci-Fi");

  const seriesRows = parseCinemetaMetas(
    [
      {
        id: "tt33043892",
        name: "Dexter: Resurrection",
        releaseInfo: "2025–",
        imdbRating: "9.0",
        genres: ["Crime", "Drama"],
        poster: "https://images.metahub.space/poster/small/tt33043892/img",
        videos: [
          { season: 0, episode: 1, name: "Behind the Scenes" },
          { season: 1, episode: 1, name: "A Beating Heart", thumbnail: "https://episodes.metahub.space/tt33043892/1/1/w780.jpg" },
          { season: 1, number: 2, name: "Camera Shy" },
        ],
      },
    ],
    "series"
  );

  assert.equal(seriesRows.length, 3); // 1 series + 2 regular episodes (season 0 skipped)
  const eps = seriesRows.filter((r) => r.mediaType === "episode");
  assert.equal(eps.length, 2);
  assert.equal(eps[0].seasonNumber, 1);
  assert.equal(eps[0].episodeNumber, 1);
  assert.equal(eps[1].episodeNumber, 2);
  assert.equal(eps[0].title, "Dexter: Resurrection 1. Sezon 1. Bölüm - A Beating Heart");
  assert.equal(eps[0].canonicalKey, "series:dexter resurrection:s01e001");
  assert.equal(eps[0].posterUrl, "https://episodes.metahub.space/tt33043892/1/1/w780.jpg");
});
