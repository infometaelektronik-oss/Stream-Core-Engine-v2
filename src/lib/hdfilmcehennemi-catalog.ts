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
 * Archive.org / Arşiv Sinema ve Tears of Steel gibi sahte/düşük kaliteli katalog öğeleri
 * kullanıcı talebi gereği kalıcı olarak kaldırıldı.
 * Gerçek filmler VOD Portalları, Forum Tarayıcısı ve Otonom TV-Bro Playwright Ajanı ile
 * doğrudan oynatılabilir akış olarak doğrulanıp eklenir.
 */
export const HDFILMCEHENNEMI_MOVIES: MovieItem[] = [];
