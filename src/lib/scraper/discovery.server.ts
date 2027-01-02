// Otonom keşif motoru (NVIDIA NIM + DDizi + DiziPal + Resmi TR Yayıncılar + Yerli/Güncel VOD Portalları)
// DuckDuckGo, GitHub Code Search, iptv-org ve eski siyah-beyaz Archive.org taramaları devre dışı bırakıldı.
import { smartFetch as safeFetch } from "./fetch.server";

export const DIRECT_PORTAL_SEEDS: Record<string, string[]> = {
  ddizi: [
    "https://www.ddizi.tel/",
    "https://www.ddizi.tel/yeni-eklenenler",
    "https://www.ddizi.tel/yerli-diziler",
  ],
  dizipal: [
    "https://dizipal1595.com/",
    "https://dizipal1595.com/diziler",
    "https://dizipal1595.com/filmler",
  ],
  official_tr: [
    "https://www.trtizle.com/",
    "https://www.showtv.com.tr/diziler",
    "https://www.kanald.com.tr/diziler",
    "https://www.atv.com.tr/diziler",
    "https://www.startv.com.tr/dizi",
    "https://www.nowtv.com.tr/diziler",
    "https://www.trt1.com.tr/diziler",
  ],
  vod_portals: [
    "https://www.hdfilmcehennemi.land/",
    "https://www.fullhdfilmizlesene.now/",
    "https://infilmizle.com/",
    "https://filmmakinesi.to/",
    "https://puhutv.com/diziler",
    "https://www.trdiziizle.tv/",
  ],
  cdn_scanner: [
    "https://www.atv.com.tr/canli-yayin",
    "https://www.showtv.com.tr/canli-yayin",
    "https://www.kanald.com.tr/canli-yayin",
    "https://www.startv.com.tr/canli-yayin",
    "https://www.nowtv.com.tr/canli-yayin",
    "https://www.trtizle.com/canli-tv",
  ],
  world_live: [
    // Global News & Documentary
    "https://www.dw.com/en/live-tv/s-100825",
    "https://www.france24.com/en/live",
    "https://www.euronews.com/live",
    "https://www.aljazeera.com/live",
    "https://www3.nhk.or.jp/nhkworld/en/live/",
    "https://news.sky.com/watch-live",
    // Global Sports, Movies, Entertainment & Multi-Country FAST
    "https://pluto.tv/en/live-tv",
    "https://watch.plex.tv/live-tv",
    "https://www.xumo.tv/channels",
    "https://www.rtve.es/play/videos/directo/",
    "https://www.raiplay.it/dirette",
    "https://www.arte.tv/en/live/",
    "https://www.cbsnews.com/live/",
    "https://abcnews.go.com/Live",
    "https://www.redbull.com/int-en/tv/live",
    "https://www.cbc.ca/player/live",
    "https://www.zdf.de/live-tv",
    "https://www.ardmediathek.de/live",
  ],
};

const BLOCKED_DISCOVERY_HOSTS = /archive\.org|github\.com|raw\.githubusercontent\.com|iptv-org\.github\.io|youtube\.com|youtu\.be/i;

export async function discoverFromPortal(engine: string, query: string): Promise<string[]> {
  const lowerQuery = (query || "").toLowerCase();
  const seeds = (DIRECT_PORTAL_SEEDS[engine] || DIRECT_PORTAL_SEEDS.vod_portals).filter(
    (u) => !BLOCKED_DISCOVERY_HOSTS.test(u)
  );
  const discovered = new Set<string>(seeds);

  // If the query itself is a direct URL, prioritize scanning it directly (skip blocked domains)
  if (/^https?:\/\//i.test(query.trim()) && !BLOCKED_DISCOVERY_HOSTS.test(query)) {
    discovered.add(query.trim());
  }

  for (const targetUrl of Array.from(discovered).slice(0, 4)) {
    try {
      const r = await safeFetch(targetUrl, { timeoutMs: 9000, kind: "document", country: "TR" });
      if (!r.text || r.status >= 400) continue;

      // Extract internal episode/movie/stream page links matching Turkish media patterns
      const linkRe = /href=["']([^"'#]+)["']/gi;
      let m: RegExpExecArray | null;
      let added = 0;
      while ((m = linkRe.exec(r.text)) && added < 35) {
        try {
          const abs = new URL(m[1], targetUrl).toString();
          if (BLOCKED_DISCOVERY_HOSTS.test(abs)) continue;
          if (
            abs.includes("ddizi") ||
            abs.includes("dizipal") ||
            abs.includes("filmcehennemi") ||
            abs.includes("fullhdfilmizlesene") ||
            abs.includes("infilmizle") ||
            abs.includes("filmmakinesi") ||
            abs.includes("puhutv") ||
            abs.includes("trdiziizle") ||
            abs.includes(".m3u8") ||
            abs.includes("bolum") ||
            abs.includes("dizi") ||
            abs.includes("film") ||
            abs.includes("izle") ||
            (lowerQuery.length > 3 && abs.toLowerCase().includes(lowerQuery.split(/\s+/)[0]))
          ) {
            if (!discovered.has(abs)) {
              discovered.add(abs);
              added++;
            }
          }
        } catch {
          /* ignore */
        }
      }
    } catch {
      /* ignore */
    }
  }

  return Array.from(discovered);
}

/** GitHub / IPTV-Org toplu M3U seed'leri kullanıcı talebi gereği devre dışı bırakıldı. */
export const SEED_PLAYLISTS: string[] = [];

export type IptvOrgStream = {
  url: string;
  title: string;
  category: string;
  country: string | null;
  quality: string | null;
  referrer: string | null;
  user_agent: string | null;
};

/** iptv-org çekimi devre dışı (yalnızca boş dizi döndürür). */
export async function fetchIptvOrgIndex(): Promise<IptvOrgStream[]> {
  return [];
}
