export interface MovieItem {
  id: string;
  title: string;
  stream_url: string;
  category: string;
  type: "movie";
  resolution: string;
  quality_tier: string;
  poster_image_url: string;
  source: string;
  source_website: string;
  priority: number;
  geo_country?: string;
  status?: string;
  quarantine_reason?: string;
}

/**
 * HDFilmCehennemi dinamik SetPlay -> FastPlay (X-Sp / verify) imzalı HLS kullandığı için
 * sabit süre-sonlu akış linkleri statik dizi yerine canlı keşif tohumları üzerinden
 * gerçek zamanlı çözülüp doğrulanarak autonomous_streams tablosuna eklenir.
 */
export const HDFILMCEHENNEMI_PORTAL_SEEDS: readonly string[] = [
  "https://www.hdfilmcehennemi.land/film/",
  "https://www.hdfilmcehennemi.land/yerli-film-izle-3/",
  "https://www.hdfilmcehennemi.land/turkce-dublaj-filmler-izle-1/",
  "https://www.hdfilmcehennemi.land/turkce-altyazili-filmler-izle-1/",
  "https://www.hdfilmcehennemi.land/dizi/",
  "https://www.hdfilmcehennemi.land/turkce-dublaj-diziler-izle-1/",
  "https://www.hdfilmcehennemi.land/turkce-altyazili-diziler-izle/",
  "https://www.hdfilmcehennemi.land/yerli-dizi-izle-3/",
  "https://www.hdfilmcehennemi.land/",
];

export const HDFILMCEHENNEMI_MOVIES: MovieItem[] = [];
