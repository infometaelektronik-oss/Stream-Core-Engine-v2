import * as cheerio from "cheerio";
import { smartFetch } from "./fetch.server";
import { cleanTitle, isShortOrTrailer, isKanalDHomepageOrShortUrl, isVerticalVideoUrl } from "./regex.server";

export type ReconStrategy = "api_json" | "sitemap" | "http_cheerio" | "playwright";

export interface DiscoveredMediaItem {
  title: string;
  type: "movie" | "series" | "news" | "program";
  source: string;
  url: string;
  posterUrl?: string | null;
  strategy: ReconStrategy;
}

export interface AdaptiveReconResult {
  items: DiscoveredMediaItem[];
  pagesScanned: number;
  strategyUsed: ReconStrategy;
  logs: string[];
}

export interface ReconTarget {
  url: string;
  altUrls?: string[];
  type: "series" | "movie" | "live_tv" | "news" | "program";
  category: string;
  platform: string;
  drmProtected?: boolean;
  requiresJs?: boolean;
}

const STRICT_EXCLUDED_RE =
  /\b(fragman(?:lar[ıi]?|[ıi])?|teaser(?:lar)?|trailer(?:lar)?|özet(?:i|ler)?|ozet(?:i|ler)?|kesit(?:i|ler)?|tanıtım(?:ı|lar)?|tanitim(?:i|lar)?|önizleme|onizleme|klip|klibi|klipler(?:i)?|müzik(?:ler|i|leri)?|muzik(?:ler|i|leri)?|müziği|muzigi|music|konser(?:i|ler|leri)?|concert|gösteri(?:si|leri)?|gosteri(?:si|leri)?|resital(?:i)?|senfoni(?:si)?|şarkı(?:lar|sı|lari|si)?|sarki(?:lar|si)?|kısa\s*film(?:i|ler|leri)?|kisa\s*film(?:i|ler|leri)?|short\s*film|shorts|sahne|kamera\s*arkası|kamera\s*arkasi|röportaj(?:ı|lar)?|roportaj(?:i|lar)?|podcast|canlı\s*yayın|canli\s*yayin)\b/i;

const TRACKING_PARAMS = new Set([
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_term",
  "utm_content",
  "fbclid",
  "gclid",
  "ref",
  "source",
]);

/**
 * Normalizes URLs for strict deduplication (strips hash, tracking query params,
 * normalizes trailing slash differences).
 */
export function canonicalizeMediaUrl(rawUrl: string, baseUrl?: string): string | null {
  try {
    const u = baseUrl ? new URL(rawUrl, baseUrl) : new URL(rawUrl);
    if (!/^https?:$/i.test(u.protocol)) return null;
    u.hash = "";
    for (const key of Array.from(u.searchParams.keys())) {
      if (TRACKING_PARAMS.has(key.toLowerCase())) {
        u.searchParams.delete(key);
      }
    }
    const cleanPath = u.pathname.replace(/\/+$/, "") || "/";
    u.pathname = cleanPath;
    return u.toString();
  } catch {
    return null;
  }
}

/**
 * Checks whether a candidate is strictly a full-length movie or series (no music, short films, trailers, or nav links).
 */
export function isStrictMovieOrSeriesItem(
  title: string,
  url: string,
  options?: { schemaType?: string | null; durationSeconds?: number | null }
): boolean {
  const schema = (options?.schemaType || "").toLowerCase();
  if (schema) {
    if (/(musicrecording|musicalbum|musicvideo|musicgroup|clip|short)/i.test(schema)) {
      return false;
    }
  }
  if (typeof options?.durationSeconds === "number" && options.durationSeconds > 0 && options.durationSeconds < 600) {
    return false;
  }

  if (isKanalDHomepageOrShortUrl(url, title) || isVerticalVideoUrl(url)) return false;
  if (isShortOrTrailer(title, url)) return false;

  const combined = `${title || ""} ${url || ""}`;
  if (STRICT_EXCLUDED_RE.test(combined)) return false;

  if (/\/(?:muzik|music|kisa-film|short-film|shorts|fragman|trailer|teaser|klip|konser|gosteri|resital|senfoni|sarki|canli-yayin|canli-tv)(?:\/|$|-)/i.test(url)) {
    return false;
  }

  return true;
}

export function inferMediaType(
  title: string,
  url: string,
  defaultType: "movie" | "series" | "news" | "program",
  schemaType?: string | null
): "movie" | "series" | "news" | "program" {
  if (defaultType === "news") return "news";
  const schema = (schemaType || "").toLowerCase();
  const hay = `${title} ${url}`.toLowerCase();
  if (/\b(ana\s*haber|hafta\s*sonu|atvde-hafta-sonu|kahvalt[ıi]\s*haber|haber\s*b[üu]lteni|g[üu]n\s*ortas[ıi])\b/i.test(hay)) {
    return "news";
  }
  if (
    defaultType === "program" ||
    /\b(güldür\s*güldür|guldur\s*guldur|çok\s*güzel\s*hareketler|konuşanlar|tolgshow|survivor|masterchef|var\s*mısın\s*yok\s*musun|kim\s*milyoner|müge\s*anlı|esra\s*erol|nihat\s*hatipo|yemekteyiz|programlar|program-izle)\b/i.test(
      hay
    )
  ) {
    return "program";
  }
  if (schema.includes("movie")) return "movie";
  if (schema.includes("tvseries") || schema.includes("tvepisode") || schema.includes("series")) return "series";

  if (/\b\d+\.?\s*sezon|\b\d+\.?\s*b[oö]l[uü]m|-bolum|\/bolum\/|\/tum_bolumler\/|\/diziler\/|\/dizi\/|-sezon-|\/dizi-izle/i.test(hay)) {
    return "series";
  }
  if (/\/filmler\/|\/film\/|-film-izle|fullhdfilmizlesene|infilmizle|filmmakinesi|filmakinesi|filmcehennemi|yesilcamtv/i.test(hay)) {
    return "movie";
  }
  return defaultType;
}

function isMediaNavOrStaticPath(fullUrl: string, listingUrl: string): boolean {
  try {
    const u = new URL(fullUrl);
    const base = new URL(listingUrl);
    const path = u.pathname.replace(/\/+$/, "");
    const hasMediaPagination =
      u.search !== base.search &&
      /[?&](?:sezon|season|activeseasonnumber|page|sayfa|s)=/i.test(u.search);
    if (!path || (path === base.pathname.replace(/\/+$/, "") && !hasMediaPagination)) return true;
    if (isKanalDHomepageOrShortUrl(fullUrl) || isVerticalVideoUrl(fullUrl)) return true;
    if (
      /^\/?(tr|diziler|dizi|film|filmler|eski\.diziler|eski-diziler|dizi-tv|arsiv|son-bolumler|yabanci-dizi-izle1|iletisim|dmca|hesabim|account|arama|search|feed|wp-json|kategori|category|etiket|tag|uye-ol|giris-yap|kayit-ol|kvkk|gizlilik|gizlilik-politikasi|yardim|hakkimizda|canli-tv|yerli-diziler|puhutv-orijinal|cocuk|yasam|izleyici-temsilcisi|trend-filmler|populer-filmler|populer-izle|oylananlar|haberler|imdb-en-iyiler-izle|boxset-izle|fdrobot|en-cok-izlenen-filmler|en-cok-oy-alan-filmler|film-listeleri|seri-filmler|tavsiye-filmler|imdb-top-250|belgesel|belgeseller|programlar|haber|spor|muzik|kesfet|takvim|istek|film-izle-\d+|yerli-film-izle-\d+|yerli-dizi-izle-\d+|son-bolum-hd-izle-\d+|turkce-dublaj-[a-z0-9-]+|turkce-altyazili-[a-z0-9-]+)$/i.test(
        path
      )
    ) {
      return true;
    }
    if (
      /\/(?:tur|kategori|category|yonetmen|oyuncu|ulke|yil|etiket|tag|sayfa|page|filmizle|liste|araclar|yardim|uyelik|kullanim|account|izleyici-temsilcisi|arsiv|author|feed|wp-content|wp-includes|wp-json)\//i.test(
        `${path}/`
      )
    ) {
      return true;
    }
    if (/canli-yayin|\/program-izle\/.*(?:atletico|getafe|real-madrid|barcelona|fenerbahce|galatasaray|besiktas|trabzonspor|vs-)/i.test(path)) {
      return true;
    }
    if (/\.(css|js|png|jpe?g|webp|gif|svg|ico|woff2?|xml|json)(\?|$)/i.test(path)) {
      return true;
    }
    return false;
  } catch {
    return true;
  }
}

function parseIsoDurationToSeconds(iso?: string | null): number | null {
  if (!iso || typeof iso !== "string") return null;
  const m = iso.match(/^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?$/i);
  if (!m) return null;
  const days = Number(m[1] || 0);
  const hours = Number(m[2] || 0);
  const mins = Number(m[3] || 0);
  const secs = Number(m[4] || 0);
  return days * 86400 + hours * 3600 + mins * 60 + secs;
}

/**
 * Extracts structured Movie / TVSeries / TVEpisode entries from JSON-LD `<script type="application/ld+json">`.
 */
export function parseJsonLdMedia(
  html: string,
  baseUrl: string,
  sourcePlatform: string,
  defaultType: "movie" | "series" | "news" | "program",
  strategy: ReconStrategy = "http_cheerio"
): DiscoveredMediaItem[] {
  const $ = cheerio.load(html);
  const items: DiscoveredMediaItem[] = [];
  const seen = new Set<string>();

  const visitNode = (node: any) => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      node.forEach(visitNode);
      return;
    }
    if (Array.isArray(node["@graph"])) {
      visitNode(node["@graph"]);
    }

    const rawType = Array.isArray(node["@type"]) ? node["@type"].join(",") : String(node["@type"] || "");
    if (/ItemList/i.test(rawType) && Array.isArray(node.itemListElement)) {
      for (const el of node.itemListElement) {
        visitNode(el?.item || el);
      }
      return;
    }

    if (/^(Movie|TVSeries|TVSeason|TVEpisode|VideoObject)$/i.test(rawType)) {
      const candidateUrl = node.url || node["@id"];
      const candidateTitle = String(node.name || node.headline || "").trim();
      const durationSec = parseIsoDurationToSeconds(node.duration);
      const canon = candidateUrl ? canonicalizeMediaUrl(String(candidateUrl), baseUrl) : null;

      if (
        canon &&
        candidateTitle.length >= 2 &&
        !isMediaNavOrStaticPath(canon, baseUrl) &&
        isStrictMovieOrSeriesItem(candidateTitle, canon, {
          schemaType: rawType,
          durationSeconds: durationSec,
        }) &&
        !seen.has(canon)
      ) {
        seen.add(canon);
        items.push({
          title: cleanTitle(candidateTitle),
          type: inferMediaType(candidateTitle, canon, defaultType, rawType),
          source: sourcePlatform,
          url: canon,
          posterUrl: typeof node.image === "string" ? node.image : node.image?.url || node.thumbnailUrl || null,
          strategy,
        });
      }
    }
  };

  $('script[type="application/ld+json"]').each((_, el) => {
    const raw = $(el).html();
    if (!raw) return;
    try {
      visitNode(JSON.parse(raw));
    } catch {
      /* malformed JSON-LD */
    }
  });

  return items;
}

/**
 * Extracts media slugs/titles embedded in Next.js `__NEXT_DATA__` payloads (e.g. PuhuTV).
 */
export function parseNextDataMedia(
  html: string,
  baseUrl: string,
  sourcePlatform: string,
  defaultType: "movie" | "series" | "news" | "program",
  strategy: ReconStrategy = "http_cheerio"
): DiscoveredMediaItem[] {
  const $ = cheerio.load(html);
  const nextRaw = $("#__NEXT_DATA__").html();
  if (!nextRaw) return [];

  const items: DiscoveredMediaItem[] = [];
  const seen = new Set<string>();

  try {
    const data = JSON.parse(nextRaw);
    const origin = new URL(baseUrl).origin;
    const queue: any[] = [data?.props?.pageProps];
    let visited = 0;

    while (queue.length > 0 && visited < 4000) {
      const cur = queue.shift();
      visited++;
      if (!cur || typeof cur !== "object") continue;

      if (Array.isArray(cur)) {
        for (const el of cur) queue.push(el);
        continue;
      }

      const rawTitle = String(cur.name || cur.title || cur.displayName || "").trim();
      const rawSlug = String(cur.slug || cur.url || cur.href || cur.canonical || "").trim();
      const rawType = String(cur.type || cur.contentType || cur.kind || "");

      if (rawTitle.length >= 2 && rawSlug && /detay|izle|film|dizi|bolum/i.test(`${rawSlug} ${rawType}`)) {
        const candidateUrl = rawSlug.startsWith("http")
          ? rawSlug
          : rawSlug.startsWith("/")
          ? `${origin}${rawSlug}`
          : `${origin}/${rawSlug}`;
        const canon = canonicalizeMediaUrl(candidateUrl, baseUrl);
        if (
          canon &&
          !isMediaNavOrStaticPath(canon, baseUrl) &&
          isStrictMovieOrSeriesItem(rawTitle, canon, { schemaType: rawType }) &&
          !seen.has(canon)
        ) {
          seen.add(canon);
          const itemType = /film|movie/i.test(`${rawType} ${canon}`)
            ? "movie"
            : /dizi|series|episode|bolum/i.test(`${rawType} ${canon}`)
            ? "series"
            : defaultType;
          items.push({
            title: cleanTitle(rawTitle),
            type: itemType,
            source: sourcePlatform,
            url: canon,
            posterUrl: typeof cur.image === "string" ? cur.image : cur.images?.poster || null,
            strategy,
          });
        }
      }

      for (const val of Object.values(cur)) {
        if (val && typeof val === "object") queue.push(val);
      }
    }
  } catch {
    /* ignore invalid __NEXT_DATA__ */
  }

  return items;
}

/**
 * Parses `<sitemapindex>` and `<urlset>` XML feeds cleanly.
 */
export function parseSitemapXml(
  xmlText: string,
  listingUrl: string
): { childSitemaps: string[]; pageUrls: string[] } {
  const childSitemaps: string[] = [];
  const pageUrls: string[] = [];
  if (!xmlText || (!xmlText.includes("<urlset") && !xmlText.includes("<sitemapindex"))) {
    return { childSitemaps, pageUrls };
  }

  const $ = cheerio.load(xmlText, { xmlMode: true });
  $("sitemap > loc").each((_, el) => {
    const loc = $(el).text().trim();
    if (loc && /^https?:\/\//i.test(loc)) {
      // Prioritize movie/series/post sitemaps and skip pure category/tag/kids/news sitemaps
      if (!/(kategoriler|category|post_tag|author|cocuk|news|haber|spor)/i.test(loc)) {
        childSitemaps.push(loc);
      }
    }
  });

  $("url > loc").each((_, el) => {
    const loc = $(el).text().trim();
    const canon = loc ? canonicalizeMediaUrl(loc, listingUrl) : null;
    if (canon && !isMediaNavOrStaticPath(canon, listingUrl) && isStrictMovieOrSeriesItem("", canon)) {
      pageUrls.push(canon);
    }
  });

  return {
    childSitemaps: Array.from(new Set(childSitemaps)),
    pageUrls: Array.from(new Set(pageUrls)),
  };
}

/**
 * Derives a readable title from a media page URL slug when XML/API lacked a friendly title.
 */
export function titleFromUrlSlug(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    const parts = u.pathname.split("/").filter(Boolean);
    let seg = parts[parts.length - 1] || "";
    if (/^\d+$/.test(seg) && parts.length >= 2) {
      seg = parts[parts.length - 2];
    }
    const decoded = decodeURIComponent(seg)
      .replace(/--\d+$/, "")
      .replace(/-(detay|izle|full-hd|turkce-dublaj|altyazili)$/gi, "")
      .replace(/[-_]+/g, " ")
      .trim();
    const cleaned = cleanTitle(decoded);
    return cleaned
      .split(/\s+/)
      .map((w) => (w ? w[0].toUpperCase() + w.slice(1) : ""))
      .join(" ");
  } catch {
    return "İçerik";
  }
}

/**
 * Uses Cheerio DOM parsing to extract genuine movie/series links AND next-page / load-more pagination links.
 */
export function parseHtmlCatalogAndNextPage(
  html: string,
  pageUrl: string,
  sourcePlatform: string,
  defaultType: "movie" | "series" | "news" | "program",
  strategy: ReconStrategy = "http_cheerio"
): { items: DiscoveredMediaItem[]; nextPageUrl: string | null; loadMoreApiUrl: string | null } {
  const $ = cheerio.load(html);
  const portalHost = new URL(pageUrl).hostname.replace(/^www\./, "");
  const dedup = new Map<string, DiscoveredMediaItem>();

  // 1. Seed with structured JSON-LD and __NEXT_DATA__ first (highest title/type fidelity)
  for (const item of parseJsonLdMedia(html, pageUrl, sourcePlatform, defaultType, strategy)) {
    dedup.set(item.url, item);
  }
  for (const item of parseNextDataMedia(html, pageUrl, sourcePlatform, defaultType, strategy)) {
    if (!dedup.has(item.url)) dedup.set(item.url, item);
  }

  // 2. DOM anchor scanning via Cheerio
  $("a[href]").each((_, el) => {
    const href = ($(el).attr("href") || "").trim();
    if (!href || href.startsWith("#") || href.startsWith("javascript:") || href.startsWith("mailto:")) return;

    const canon = canonicalizeMediaUrl(href, pageUrl);
    if (!canon) return;

    let linkHost = "";
    let linkPath = "";
    try {
      const parsed = new URL(canon);
      linkHost = parsed.hostname.replace(/^www\./, "");
      linkPath = parsed.pathname;
    } catch {
      return;
    }

    if (linkHost !== portalHost) return;
    if (isMediaNavOrStaticPath(canon, pageUrl)) return;

    const rawTitle =
      ($(el).attr("title") || "").trim() ||
      $(el).find("h1,h2,h3,h4,.title,.film-title,.name").first().text().trim() ||
      ($(el).find("img").first().attr("alt") || "").trim() ||
      $(el).text().replace(/\s+/g, " ").trim();

    const title = rawTitle.length >= 2 ? cleanTitle(rawTitle) : titleFromUrlSlug(canon);
    if (!isStrictMovieOrSeriesItem(title, canon)) return;

    const isPortalDetailUrl =
      /\/(?:izle|diziler|dizi|film|filmlerss|dizi-izle|film-izle|detay|bolumler|bolum|tum_bolumler|tanitim)\//i.test(linkPath) ||
      /-izle(?:-|\d|\/|$)|-bolum(?:-|\d|\/|$)|-detay(?:-|\d|\/|$)|-video\.htm$|--\d{5,}$/i.test(linkPath) ||
      /\/bolum\/\d+\/?$|\/[a-z0-9-]+\/izle\/?$/i.test(linkPath) ||
      ((portalHost.includes("infilmizle") ||
        portalHost.includes("hdonlineizle") ||
        portalHost.includes("filmmakinesi") ||
        portalHost.includes("filmakinesi") ||
        portalHost.includes("yesilcamtv") ||
        portalHost.includes("fullhdfilmizlesene")) &&
        /^\/[a-z0-9][a-z0-9-]{4,}\/?$/i.test(linkPath));

    if (!isPortalDetailUrl) return;

    const img = $(el).find("img").first();
    const posterUrl = img.attr("data-src") || img.attr("src") || null;

    if (!dedup.has(canon)) {
      dedup.set(canon, {
        title,
        type: inferMediaType(title, canon, defaultType),
        source: sourcePlatform,
        url: canon,
        posterUrl,
        strategy,
      });
    }
  });

  // 3. Pagination & "Load More" detection
  const nextRaw =
    $('link[rel="next"]').first().attr("href") ||
    $('a[rel="next"]').first().attr("href") ||
    $("a.next.page-numbers, .pagination a.next, a.next-page").first().attr("href") ||
    null;
  const nextPageUrl = nextRaw ? canonicalizeMediaUrl(nextRaw, pageUrl) : null;

  const loadMoreAttr =
    $("[data-next-url], [data-load-more-url], [data-ajax-url]").first().attr("data-next-url") ||
    $("[data-load-more-url]").first().attr("data-load-more-url") ||
    null;
  const loadMoreApiUrl = loadMoreAttr ? canonicalizeMediaUrl(loadMoreAttr, pageUrl) : null;

  const episodeKey = (u: string) => {
    const sMatch = u.match(/(\d{1,2})[-_]?sezon|sezon[-_]?(\d{1,2})/i);
    const eMatch = u.match(/(\d{1,4})[-_]?bolum|bolum[-_]?(\d{1,4})|\/bolum\/(\d{1,4})/i);
    const season = sMatch ? parseInt(sMatch[1] || sMatch[2], 10) : 1;
    const ep = eMatch ? parseInt(eMatch[1] || eMatch[2] || eMatch[3], 10) : Number.MAX_SAFE_INTEGER;
    return ep === Number.MAX_SAFE_INTEGER ? Number.MAX_SAFE_INTEGER : season * 10000 + ep;
  };

  const sortedItems = Array.from(dedup.values()).sort((a, b) => episodeKey(a.url) - episodeKey(b.url));

  return {
    items: sortedItems,
    nextPageUrl,
    loadMoreApiUrl,
  };
}

/**
 * Adaptive Reconnaissance Engine (inspired by yfe404/web-scraper):
 * Priority ladder:
 *   1) API / JSON endpoints (e.g. WP REST `/wp-json/wp/v2/posts`)
 *   2) `robots.txt` + `sitemap.xml`
 *   3) Plain HTTP + Cheerio + JSON-LD + `__NEXT_DATA__` + pagination
 *   4) Headless Playwright ONLY when HTTP is blocked/CF-challenged or yields empty JS shell
 */
export async function discoverCatalogAdaptive(
  target: ReconTarget,
  maxPages = 3,
  playwrightFetcher?: (url: string, prefetched?: { html: string; status: number }, forcePlaywright?: boolean) => Promise<{ html: string; status: number }>
): Promise<AdaptiveReconResult> {
  const logs: string[] = [];
  const defaultType: "movie" | "series" | "news" | "program" =
    target.type === "movie"
      ? "movie"
      : target.type === "news"
      ? "news"
      : target.type === "program"
      ? "program"
      : "series";
  const dedup = new Map<string, DiscoveredMediaItem>();
  let pagesScanned = 0;

  const origin = new URL(target.url).origin;
  const portalHost = new URL(target.url).hostname.replace(/^www\./, "");
  const targetPathname = new URL(target.url).pathname.replace(/\/+$/, "");
  const isScopedSectionTarget =
    targetPathname.length > 1 &&
    /\/(platform|category|kategori|tur|turkce-dublaj|turkce-altyaz|yerli-film|yerli-dizi|yerli-turk)/i.test(targetPathname);

  const pushUnique = (item: DiscoveredMediaItem) => {
    const canon = canonicalizeMediaUrl(item.url);
    if (!canon) return;
    if (!isStrictMovieOrSeriesItem(item.title, canon)) return;
    if (!dedup.has(canon)) {
      dedup.set(canon, { ...item, url: canon });
    }
  };

  // --- PHASE 1: Direct API / JSON Endpoint Discovery (WP movies/film/posts) ---
  if (!isScopedSectionTarget) try {
    const perPage = Math.min(40, Math.max(12, maxPages * 15));
    const wpEndpoints =
      defaultType === "movie"
        ? [`${origin}/wp-json/wp/v2/movies?per_page=${perPage}&page=1`, `${origin}/wp-json/wp/v2/film?per_page=${perPage}&page=1`, `${origin}/wp-json/wp/v2/posts?per_page=${perPage}&page=1`]
        : [`${origin}/wp-json/wp/v2/posts?per_page=${perPage}&page=1`];

    for (const wpUrl of wpEndpoints) {
      const apiRes = await smartFetch(wpUrl, {
        timeoutMs: 6500,
        kind: "api",
        country: "TR",
        attempts: 1,
      });
      if (apiRes.status >= 200 && apiRes.status < 300 && apiRes.text && apiRes.text.trim().startsWith("[")) {
        pagesScanned++;
        const posts = JSON.parse(apiRes.text) as Array<any>;
        for (const post of posts) {
          const rawTitle = cleanTitle(String(post?.title?.rendered || post?.title || ""));
          const link = String(post?.link || post?.url || "");
          const effectiveOrigin = apiRes.finalUrl ? new URL(apiRes.finalUrl).origin : origin;
          const canon = canonicalizeMediaUrl(link, effectiveOrigin);
          if (!canon || !rawTitle || isMediaNavOrStaticPath(canon, target.url)) continue;
          pushUnique({
            title: rawTitle,
            type: inferMediaType(rawTitle, canon, defaultType),
            source: target.platform,
            url: canon,
            strategy: "api_json",
          });
        }
        if (dedup.size > 0) {
          logs.push(`[API/JSON] ${target.platform}: /wp-json üzerinden ${dedup.size} içerik hızlıca çekildi.`);
          return {
            items: Array.from(dedup.values()),
            pagesScanned,
            strategyUsed: "api_json",
            logs,
          };
        }
      }
    }
  } catch {
    /* not WP-JSON, proceed to Phase 2 */
  }

  // --- PHASE 2: robots.txt + sitemap.xml Discovery (also handles valid XML returned with HTTP 404 like WordPress custom sitemaps) ---
  if (!isScopedSectionTarget) try {
    const sitemapUrls = new Set<string>([`${origin}/sitemap.xml`, `${origin}/wp-sitemap.xml`, `${origin}/sitemap/index.xml`]);
    const robotsRes = await smartFetch(`${origin}/robots.txt`, {
      timeoutMs: 4500,
      kind: "document",
      country: "TR",
      attempts: 1,
    });
    if (robotsRes.status >= 200 && robotsRes.status < 400 && robotsRes.text) {
      const matches = robotsRes.text.matchAll(/^Sitemap:\s*(https?:\/\/\S+)/gim);
      for (const m of matches) {
        try {
          const mHost = new URL(m[1]).hostname.replace(/^www\./, "");
          const robotsFinalHost = robotsRes.finalUrl ? new URL(robotsRes.finalUrl).hostname.replace(/^www\./, "") : portalHost;
          if (mHost === portalHost || mHost === robotsFinalHost) {
            sitemapUrls.add(m[1].trim());
          }
        } catch {}
      }
    }

    for (const smUrl of Array.from(sitemapUrls).slice(0, 3)) {
      const smRes = await smartFetch(smUrl, {
        timeoutMs: 6500,
        kind: "document",
        country: "TR",
        attempts: 1,
      });
      const smText = smRes.text || "";
      const isXmlSitemap = smText.includes("<urlset") || smText.includes("<sitemapindex");
      if (!isXmlSitemap && (smRes.status < 200 || smRes.status >= 400)) continue;
      if (!isXmlSitemap) continue;

      pagesScanned++;
      const effectiveBase = smRes.finalUrl || target.url;
      const parsed = parseSitemapXml(smText, effectiveBase);

      // Prioritize movie or series sitemaps matching target type
      const prioritizedChildren = parsed.childSitemaps.sort((a, b) => {
        const aPref = defaultType === "movie" ? (/(film|movie)/i.test(a) ? 0 : /(dizi|series)/i.test(a) ? 2 : 1) : (/(dizi|series|bolum)/i.test(a) ? 0 : 1);
        const bPref = defaultType === "movie" ? (/(film|movie)/i.test(b) ? 0 : /(dizi|series)/i.test(b) ? 2 : 1) : (/(dizi|series|bolum)/i.test(b) ? 0 : 1);
        return aPref - bPref;
      });

      for (const childUrl of prioritizedChildren.slice(0, Math.min(3, maxPages))) {
        const childRes = await smartFetch(childUrl, {
          timeoutMs: 6500,
          kind: "document",
          country: "TR",
          attempts: 1,
        });
        const childText = childRes.text || "";
        if (childText.includes("<urlset") || childText.includes("<sitemapindex")) {
          pagesScanned++;
          const childParsed = parseSitemapXml(childText, childRes.finalUrl || effectiveBase);
          const childDefaultType: "movie" | "series" | "news" | "program" = /(film|movie)/i.test(childUrl)
            ? "movie"
            : /(dizi|series|bolum)/i.test(childUrl)
            ? "series"
            : defaultType;
          for (const u of childParsed.pageUrls.slice(0, 120)) {
            const title = titleFromUrlSlug(u);
            pushUnique({
              title,
              type: inferMediaType(title, u, childDefaultType),
              source: target.platform,
              url: u,
              strategy: "sitemap",
            });
          }
        }
      }

      for (const u of parsed.pageUrls.slice(0, 120)) {
        const title = titleFromUrlSlug(u);
        pushUnique({
          title,
          type: inferMediaType(title, u, defaultType),
          source: target.platform,
          url: u,
          strategy: "sitemap",
        });
      }

      if (dedup.size >= 8) {
        logs.push(`[Sitemap] ${target.platform}: XML site haritasından ${dedup.size} film/dizi ayrıştırıldı.`);
        return {
          items: Array.from(dedup.values()),
          pagesScanned,
          strategyUsed: "sitemap",
          logs,
        };
      }
    }
  } catch {
    /* proceed to Phase 3 */
  }

  // --- PHASE 3: Plain HTTP + Cheerio + JSON-LD + __NEXT_DATA__ + Pagination ---
  let nextCandidateUrl: string | null = target.url;
  let lastFailedFetch: { html: string; status: number } | undefined;
  let blockedByWaf = false;

  for (let pageIdx = 1; pageIdx <= maxPages; pageIdx++) {
    const currentUrl =
      pageIdx === 1
        ? target.url
        : nextCandidateUrl && nextCandidateUrl !== target.url
        ? nextCandidateUrl
        : target.url.includes("page=")
        ? `${target.url}${pageIdx}`
        : target.altUrls?.[pageIdx - 2] || null;
    if (!currentUrl) break;

    const httpRes = await smartFetch(currentUrl, {
      timeoutMs: 7500,
      kind: "document",
      country: "TR",
      attempts: 1,
    });
    pagesScanned++;

    const html = httpRes.text || "";
    const isCfOrBlocked =
      httpRes.status >= 400 ||
      !html ||
      html.includes("Just a moment...") ||
      html.includes("Checking your browser") ||
      html.includes("cf-chl");

    if (isCfOrBlocked) {
      blockedByWaf = true;
      lastFailedFetch = { html, status: httpRes.status };
      break;
    }

    const effectivePageUrl = httpRes.finalUrl || currentUrl;
    const parsed = parseHtmlCatalogAndNextPage(html, effectivePageUrl, target.platform, defaultType, "http_cheerio");
    parsed.items.forEach(pushUnique);
    nextCandidateUrl = parsed.nextPageUrl || parsed.loadMoreApiUrl;

    if (!nextCandidateUrl && pageIdx >= 1 && target.altUrls && target.altUrls[pageIdx - 1]) {
      nextCandidateUrl = target.altUrls[pageIdx - 1];
    }
  }

  if (dedup.size > 0 && !blockedByWaf) {
    logs.push(`[HTTP+Cheerio] ${target.platform}: ${pagesScanned} sayfa üzerinden ${dedup.size} içerik bulundu (headless tarayıcı gerekmedi).`);
    return {
      items: Array.from(dedup.values()),
      pagesScanned,
      strategyUsed: "http_cheerio",
      logs,
    };
  }

  // --- PHASE 4: Last-Resort Headless Browser (Playwright) ---
  if (!target.drmProtected && playwrightFetcher && (blockedByWaf || dedup.size === 0)) {
    const pageUrlsToTry = [target.url, ...(target.altUrls || [])].slice(0, Math.min(2, maxPages));
    for (const pwUrl of pageUrlsToTry) {
      const pwRes = await playwrightFetcher(pwUrl, lastFailedFetch, true);
      pagesScanned++;
      if (pwRes.html && pwRes.status < 400) {
        const parsed = parseHtmlCatalogAndNextPage(pwRes.html, pwUrl, target.platform, defaultType, "playwright");
        parsed.items.forEach(pushUnique);
      }
    }
    if (dedup.size > 0) {
      logs.push(`[Playwright Yedek] ${target.platform}: HTTP engeli/JS nedeniyle tarayıcı üzerinden ${dedup.size} içerik kurtarıldı.`);
      return {
        items: Array.from(dedup.values()),
        pagesScanned,
        strategyUsed: "playwright",
        logs,
      };
    }
  }

  logs.push(`[Keşif] ${target.platform}: ${dedup.size} içerik bulundu (${blockedByWaf ? "WAF/koruma" : "boş"}).`);
  return {
    items: Array.from(dedup.values()),
    pagesScanned,
    strategyUsed: blockedByWaf ? "playwright" : "http_cheerio",
    logs,
  };
}
