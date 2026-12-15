// Modular classifier and SQL predicates separating:
// 1) Pure VOD vs Live TV broadcast channels vs News channels/programs
// 2) Turkish Cinema sub-groups: "yesilcam" (Yeşilçam Filmleri) vs "turk_sinema" (Güncel Türk Sineması), ZERO foreign leakage
// 3) Foreign / Streaming Platform Series vs Turkish National Broadcaster Series
// 4) Audio language classification: dublaj | altyazili | yerli | orijinal
// 5) TV & Comedy Programs isolated strictly from Movies, Series, Live TV, and News
// 6) IPTV taxonomy (origin_scope, media_kind, iptv_group) for downstream IPTV ingestion

export type CinemaSubGroup = "yesilcam" | "turk_sinema" | "other";
export type VodAudioLang = "dublaj" | "altyazili" | "yerli" | "orijinal";
export type MediaKind = "live_tv" | "news" | "movie" | "series" | "program" | "radio";
export type OriginScope = "yerli" | "yabanci";
export type TvProgramCategory = "Komedi TV Programları" | "Yarışma & Reality" | "Gündüz & Talk Show";

export const TV_PROGRAM_CATEGORIES: readonly TvProgramCategory[] = [
  "Komedi TV Programları",
  "Yarışma & Reality",
  "Gündüz & Talk Show",
];

export const TURKISH_PLATFORM_BRANDS = [
  "TOD / beIN",
  "D-Smart Go",
  "Turkcell TV+",
  "BluTV",
  "Gain",
  "Exxen",
  "PuhuTV",
  "Tabii",
] as const;

export const FOREIGN_PLATFORM_BRANDS = [
  "Netflix",
  "Disney+",
  "Prime Video",
  "Max / HBO",
  "Apple TV+",
] as const;

export const ALL_DIGITAL_PLATFORM_BRANDS = [
  ...FOREIGN_PLATFORM_BRANDS,
  ...TURKISH_PLATFORM_BRANDS,
] as const;

export interface StreamClassifyInput {
  title?: string | null;
  category?: string | null;
  type?: string | null;
  geo_country?: string | null;
  source?: string | null;
  source_website?: string | null;
  stream_url?: string | null;
  quality_tier?: string | null;
  audio_lang?: string | null;
  platform_brand?: string | null;
  broadcaster?: string | null;
  release_year?: number | null;
}

const YESILCAM_PATTERN =
  /yeşilçam|yesilcam|kemal sunal|cüneyt arkın|cuneyt arkin|türkan şoray|turkan soray|kadir inanır|kadir inanir|tarık akan|tarik akan|hülya koçyiğit|hulya kocyigit|orhan gencebay|fikret hakan|müjdat gezen|mujdat gezen|kartal tibet|sadri alışık|sadri alisik|münir özkul|munir ozkul|adile naşit|adile nasit|ayhan ışık|ayhan isik|ediz hun|fatma girik|filiz akın|filiz akin|ferdi tayfur|ilyas salman|şabanoğlu|sabanoglu|süt kardeşler|sut kardesler|tosun paşa|tosun pasa|sahte kabadayı|sahte kabadayi|zübük|zubuk|davaro|yüz numaralı adam|yuz numarali adam|inek şaban|inek saban|korkusuz korkak|çiçek abbas|cicek abbas|kanlı nigar|kanli nigar|selvi boylum|ali baba ve kırk haramiler|ali baba ve kirk haramiler|çöpçüler kralı|kibar feyzo|kapıcılar kralı|sakar şakir|vahşi kan|vahsi kan|bir araya gelemeyiz|sayılı kabadayılar|sayili kabadayilar|aman ne gırgır|aman ne girgir|iyi aile çocuğu|iyi aile cocugu|hababam sınıfı s[ıi]n[ıi]fta kald[ıi]|hababam sınıfı uyan[ıi]yor|hababam sınıfı tatilde|hababam sınıfı dokuz doğuruyor|hababam sınıfı güle güle|hababam sınıfı \(197\d\)|^hababam sınıfı$/i;

const YESILCAM_ERA_YEAR_PATTERN = /\b(195\d|196\d|197\d|198\d)\b/;

const MODERN_REMAKE_EXCLUSION_PATTERN =
  /\b(199\d|200\d|201\d|202\d)\b|hababam sınıfı askerde|hababam sınıfı üç buçuk|hababam sınıfı yaz oyunları|\bkabadayı\b|\bfetih 1453\b|\bgemide\b|\beşkıya\b|\beskiya\b|\bamerikalı\b|\bamerikali\b|\bgecem gündüzüm\b|\bnefes\b|\bbir tat bir doku\b|\bdağ 2\b|\bbabam ve oğlum\b|\bmüslüm\b|\bcep herkülü\b/i;

const TURKISH_CINEMA_HINT_PATTERN =
  /türk sineması|turk sinemasi|türk filmi|turk filmi|yerli film|arşiv sinema|arsiv sinema|gemide|amerikalı|amerikali|gecem gündüzüm|eşkıya|eskiya|kabadayı|kabadayi|fetih 1453|nefes:? vatan|bir tat bir doku|cem yılmaz|cem yilmaz|şener şen|sener sen|erkan can|hababam sınıfı|babam ve oğlum|dağ 2|müslüm|cep herkülü|g\.o\.r\.a|a\.r\.o\.g|yahşi batı|yahsi bati|recep ivedik|kolpaçino|kolpacino|çakallarla dans|organize işler|vizontele|mucize|ayla\b|bergen\b|lohusa\b|ıssız adam|issiz adam|kış uykusu|ahlat ağacı|kurtlar vadisi|behzat ç|atatürk 1881|müjdemi isterim|prestij meselesi|alice müzikali/i;

const WORLD_CLASSICS_PATTERN =
  /dünya klasikleri|dunya klasikleri|where the sidewalk ends|the stranger|orson welles|oppenheimer|interstellar|inception|dark knight|gladyatör|matrix|odyssey|resident evil|dune|john wick|hızlı ve öfkeli|hizli ve ofkeli|fast and furious|suç takımı|robin hood|in the grey|minyonlar|freddy/i;

const NEWS_PROGRAM_PATTERN =
  /\b(ana\s*haber|hafta\s*sonu\s*haber|haber\s*hafta\s*sonu|atv'?de\s*hafta\s*sonu|atv\s*hafta\s*sonu|atvde-hafta-sonu|kahvalt[ıi]\s*haberleri?|g[üu]n\s*ortas[ıi]|gece\s*b[üu]lteni|haber\s*b[üu]lteni|s[ıi]cak\s*geli[şs]me|son\s*dakika|bas[ıi]n\s*toplant[ıi]s[ıi]|hava\s*durumu|ekonomi\s*b[üu]lteni|spor\s*b[üu]lteni|sabah\s*haberleri?|[öo][ğg]le\s*haberleri?|ak[şs]am\s*haberleri?|gece\s*haberleri?)\b/i;

const MULTI_REGION_PORTAL_PATTERN =
  /infilmizle|fullhdfilmizlesene|filmmakinesi|filmakinesi|film\s*cehennemi|filmcehennemi|dizipal|hdfilm/i;

export function isNewsStreamOrProgram(item: StreamClassifyInput): boolean {
  const type = (item.type || "").toLowerCase();
  const cat = (item.category || "").toLowerCase().trim();
  const title = item.title || "";
  const url = item.stream_url || "";
  const site = item.source_website || "";

  if (type === "news") return true;
  if (cat === "haber" || cat.includes("haber bülten") || cat.includes("haber program") || cat.includes("canlı haber")) {
    return true;
  }
  if (
    NEWS_PROGRAM_PATTERN.test(title) ||
    NEWS_PROGRAM_PATTERN.test(url) ||
    /ana-haber|hafta-sonu|kahvalti-haber|haber-bulteni|gun-ortasi/i.test(site)
  ) {
    return true;
  }
  return false;
}

function foldTrForMatch(text: string): string {
  return (text || "")
    .replace(/İ/g, "i")
    .replace(/I/g, "i")
    .toLowerCase()
    .replace(/ı/g, "i")
    .replace(/ğ/g, "g")
    .replace(/ü/g, "u")
    .replace(/ş/g, "s")
    .replace(/ö/g, "o")
    .replace(/ç/g, "c");
}

const COMEDY_TV_PROGRAM_PATTERN =
  /\b(guldur\s*guldur|guldur-guldur|cok\s*guzel\s*hareketler|konusanlar|tolgshow|arkadasim\s*hosgeldin|komedi\s*dukkani|beyaz\s*show|ibrahim\s*selim|eser\s*yenenler|talk\s*show|stand[-\s]*up|ata\s*demirer\s*gazinosu|dogu\s*demirkol|hasan\s*can\s*kaya|mahser[- ]?i\s*cumbus|buyur\s*bi\s*burdan\s*bak|komedi\s*tv\s*program)\b/i;

const REALITY_DAYTIME_TV_PROGRAM_PATTERN =
  /\b(survivor|masterchef|o\s*ses\s*turkiye|var\s*misin\s*yok\s*musun|kim\s*milyoner\s*olmak\s*ister|milyoner|muge\s*anli|esra\s*erol|nihat\s*hatipoglu|zuhal\s*topal|gelinim\s*mutfakta|yemekteyiz|kismetse\s*olur|3'?te\s*3|didem\s*arslan|neler\s*oluyor\s*hayatta|soylemezsem\s*olmaz|magazin\s*d|cumartesi\s*surprizi|pazar\s*surprizi|gel\s*konusalim|arnavutkoy|yerli\s*program|tv\s*programi|yarisma\s*&\s*reality|gunduz\s*&\s*talk\s*show)\b/i;

export function isComedyTvProgram(item: StreamClassifyInput): boolean {
  if (isNewsStreamOrProgram(item)) return false;
  const cat = foldTrForMatch(item.category || "");
  const title = item.title || "";
  const url = item.stream_url || "";
  const site = item.source_website || "";
  if (cat.includes("komedi tv") || cat.includes("komedi program")) return true;
  return COMEDY_TV_PROGRAM_PATTERN.test(foldTrForMatch(`${title} ${site} ${url}`));
}

export function isRealityOrDaytimeTvProgram(item: StreamClassifyInput): boolean {
  if (isNewsStreamOrProgram(item)) return false;
  const cat = foldTrForMatch(item.category || "");
  const title = item.title || "";
  const url = item.stream_url || "";
  const site = item.source_website || "";
  if (
    cat.includes("yarisma") ||
    cat.includes("reality") ||
    cat.includes("gunduz") ||
    cat.includes("talk show") ||
    cat.includes("yerli program")
  ) {
    return true;
  }
  if (/\/programlar\/|\/program-izle\//i.test(`${site} ${url}`) && !isNewsStreamOrProgram(item)) {
    return true;
  }
  return REALITY_DAYTIME_TV_PROGRAM_PATTERN.test(foldTrForMatch(`${title} ${site} ${url}`));
}

export function isTvOrComedyProgram(item: StreamClassifyInput): boolean {
  if (isNewsStreamOrProgram(item)) return false;
  if ((item.type || "").toLowerCase() === "program") return true;
  return isComedyTvProgram(item) || isRealityOrDaytimeTvProgram(item);
}

export function detectTvProgramCategory(item: StreamClassifyInput): TvProgramCategory {
  if (isComedyTvProgram(item)) return "Komedi TV Programları";
  const text = foldTrForMatch(`${item.title || ""} ${item.category || ""} ${item.source_website || ""} ${item.stream_url || ""}`);
  if (
    /\b(muge\s*anli|esra\s*erol|nihat\s*hatipo\w*|zuhal\s*topal|didem\s*arslan|neler\s*oluyor\s*hayatta|soylemezsem\s*olmaz|magazin|surpriz|gel\s*konusalim|gunduz|talk\s*show)\b/i.test(
      text
    )
  ) {
    return "Gündüz & Talk Show";
  }
  return "Yarışma & Reality";
}

export function deriveTitleFromSlugUrl(sourceWebsite?: string | null, fallbackTitle?: string | null): string {
  const cleanFallback = String(fallbackTitle || "").replace(/\s+/g, " ").trim();
  const isUrlFallback = /^https?:\/\//i.test(cleanFallback);
  const genericHeadings =
    /^(home|ana\s*sayfa|tv8\s*hd|atv\s*hd|kanal\s*d\s*hd|show\s*tv\s*hd|star\s*tv\s*hd|trt\s*1\s*hd|now\s*tv\s*hd|program\s*izle|bölümler|diziler|programlar|videolar)$/i;
  const programSuffixJunk = /^program\s*izle\s*[–\-—:]\s*/i;

  const trySlug = (rawUrl?: string | null): string | null => {
    if (!rawUrl || !/^https?:\/\//i.test(rawUrl)) return null;
    try {
      const u = new URL(rawUrl);
      const segments = u.pathname
        .split("/")
        .map((s) => s.trim())
        .filter(Boolean);
      const stopSlugs = new Set([
        "tr",
        "programlar",
        "program-izle",
        "diziler",
        "dizi",
        "dizi-izle",
        "filmler",
        "film",
        "video",
        "bolumler",
        "tanitim",
        "izle",
        "tum-bolumler",
        "tum_bolumler",
      ]);
      // Drop pure numeric IDs at end (e.g. /1534) or .htm suffixes
      const meaningful = segments
        .map((s) => s.replace(/-video\.html?$/i, "").replace(/\.html?$/i, ""))
        .filter((s) => s && !/^\d+$/.test(s) && !stopSlugs.has(s.toLowerCase()));
      if (meaningful.length === 0) return null;

      let chosen = meaningful[meaningful.length - 1];
      // If last segment is very generic like "son-bolum" or "1-bolum", prefer combining with previous slug
      if (meaningful.length >= 2 && /^(?:\d+-?bolum|son-bolum|sezon-\d+)$/i.test(chosen)) {
        chosen = `${meaningful[meaningful.length - 2]} ${chosen}`;
      }
      const words = chosen
        .replace(/[-_]+/g, " ")
        .replace(/\s+/g, " ")
        .trim()
        .split(" ")
        .filter(Boolean)
        .map((w) => {
          const low = w.toLowerCase();
          if (/^\d+$/.test(low)) return low;
          const trMap: Record<string, string> = {
            guldur: "Güldür",
            turkiye: "Türkiye",
            cok: "Çok",
            guzel: "Güzel",
            konusanlar: "Konuşanlar",
            misin: "Misiniz",
            var: "Var",
            yok: "Yok",
            muge: "Müge",
            anli: "Anlı",
            esra: "Esra",
            erolda: "Erol'da",
            hatipoglu: "Hatipoğlu",
            milyoner: "Milyoner",
            bolum: "Bölüm",
            bolumu: "Bölümü",
            sezon: "Sezon",
            kismetse: "Kısmetse",
            sarki: "Şarkı",
            yil: "Yıl",
            son: "Son",
          };
          if (trMap[low]) return trMap[low];
          return w.charAt(0).toUpperCase() + w.slice(1);
        });
      const candidate = words.join(" ").trim();
      if (candidate.length >= 3 && !genericHeadings.test(candidate)) {
        return candidate;
      }
    } catch {}
    return null;
  };

  if (cleanFallback && !isUrlFallback && !genericHeadings.test(cleanFallback)) {
    const stripped = cleanFallback
      .replace(programSuffixJunk, "")
      .replace(/\s+son\s*bölüm\s*tek\s*parça\s*izle.*$/i, "")
      .replace(/\s*\|\s*(tv8|atv|kanal\s*d|show\s*tv|star\s*tv|trt\s*1|now).*$/i, "")
      .replace(/\s+son(\s+bölüm)?$/i, "")
      .trim();
    if (stripped.length >= 3 && !genericHeadings.test(stripped)) {
      return stripped;
    }
  }

  const fromSlug = trySlug(sourceWebsite);
  if (fromSlug) return fromSlug;

  if (cleanFallback) {
    return cleanFallback
      .replace(programSuffixJunk, "")
      .replace(/\s+son$/i, "")
      .trim();
  }
  return "Bilinmeyen";
}

export function isLiveTvBroadcastItem(item: StreamClassifyInput): boolean {
  const type = (item.type || "").toLowerCase();
  const cat = (item.category || "").toLowerCase();
  const title = (item.title || "").toLowerCase();
  const src = (item.source || "").toLowerCase();
  const site = (item.source_website || "").toLowerCase();
  const url = (item.stream_url || "").toLowerCase();

  if (/yesilcamtv|yeşilçam/i.test(`${title} ${src} ${site} ${cat}`)) return false;
  if (type === "live" || type === "live_tv" || type === "radio") return true;
  if (
    cat.includes("sinema kanalları") ||
    cat.includes("dizi kanalları") ||
    cat.includes("canlı tv") ||
    cat.includes("canli tv") ||
    ["ulusal", "haber", "spor", "yerel", "dini", "müzik"].includes(cat.trim())
  ) {
    return true;
  }
  if (
    src.includes("iptv") ||
    site.includes("iptv-org") ||
    site.endsWith(".m3u") ||
    site.includes(".m3u#") ||
    src.includes("vavtv")
  ) {
    return true;
  }
  if (
    url.includes("/live/") ||
    url.includes("live.m3u8") ||
    url.includes("chunklist.m3u8") ||
    url.includes("chunks.m3u8") ||
    url.includes("jmp2.uk/plu-") ||
    url.includes("xumo") ||
    url.includes("amagi") ||
    url.includes("live.php") ||
    url.includes("extension=ts")
  ) {
    return true;
  }
  if (
    title.includes("filmbox") ||
    title.includes("pluto tv") ||
    title.includes("supersat") ||
    title.includes("bein box office") ||
    title.startsWith("gem ") ||
    (title.endsWith(" tv") && !title.includes("bölüm")) ||
    (title.includes(" tv ") && !title.includes("bölüm"))
  ) {
    return true;
  }
  return false;
}

export function isYesilcamMovie(item: StreamClassifyInput): boolean {
  if (isLiveTvBroadcastItem(item) || isNewsStreamOrProgram(item)) return false;
  if (item.type && item.type !== "movie") return false;

  const title = item.title || "";
  const cat = item.category || "";
  const combined = `${title} ${cat}`;

  if (WORLD_CLASSICS_PATTERN.test(combined)) return false;
  // Modern movies (1990+) belong strictly to Türk Sinema Filmleri, never Yeşilçam
  if (
    MODERN_REMAKE_EXCLUSION_PATTERN.test(title) ||
    (item.release_year && item.release_year >= 1990) ||
    /türk sineması|turk sinemasi/i.test(cat)
  ) {
    return false;
  }
  if (/yeşilçam|yesilcam/i.test(cat)) return true;
  if (YESILCAM_PATTERN.test(combined)) return true;
  if (
    YESILCAM_ERA_YEAR_PATTERN.test(title) &&
    (item.geo_country === "TR" || /yerli film|arşiv sinema/i.test(`${cat} ${item.source || ""}`)) &&
    !MULTI_REGION_PORTAL_PATTERN.test(item.source || "")
  ) {
    return true;
  }
  return false;
}

export function isTurkishCinemaMovie(item: StreamClassifyInput): boolean {
  if (isLiveTvBroadcastItem(item) || isNewsStreamOrProgram(item)) return false;
  if (item.type && item.type !== "movie") return false;
  if (isYesilcamMovie(item)) return true;

  const title = item.title || "";
  const cat = item.category || "";
  const src = item.source || "";
  const site = item.source_website || "";
  const combined = `${title} ${cat} ${src}`;

  if (WORLD_CLASSICS_PATTERN.test(combined)) return false;
  if (/yabancı|yabanci|dünya klasikleri|dunya klasikleri/i.test(cat)) return false;

  // Explicit dubbed / subtitled foreign markers are NEVER Turkish Cinema unless tagged explicitly as yerli/türk filmi
  if (
    /\b(türkçe\s*dublaj|turkce\s*dublaj|türkçe\s*altyaz[ıi]l[ıi]|turkce\s*altyaz[ıi]l[ıi]|altyaz[ıi]l[ıi])\b/i.test(
      `${title} ${cat} ${site}`
    ) &&
    !/türk sineması|turk sinemasi|yerli film|türk filmi|turk filmi/i.test(cat)
  ) {
    return false;
  }

  if (/türk sineması|turk sinemasi|yerli film|türk filmi|turk filmi/i.test(cat)) return true;
  if (/yerli-film|turk-film/i.test(site)) return true;
  if (TURKISH_CINEMA_HINT_PATTERN.test(`${title} ${cat}`)) return true;

  // Multi-region movie portals scrape foreign Hollywood films with geo_country='TR'
  // unless their category or title explicitly identifies them as Turkish cinema.
  if (MULTI_REGION_PORTAL_PATTERN.test(src) || MULTI_REGION_PORTAL_PATTERN.test(site)) {
    return false;
  }

  if ((item.geo_country || "").toUpperCase() === "TR") {
    return true;
  }
  return false;
}

export function classifyMovieCinemaGroup(item: StreamClassifyInput): CinemaSubGroup {
  if (isYesilcamMovie(item)) return "yesilcam";
  if (isTurkishCinemaMovie(item)) return "turk_sinema";
  return "other";
}

export function detectPlatformBrand(
  title?: string | null,
  streamUrl?: string | null,
  source?: string | null,
  sourceWebsite?: string | null,
  category?: string | null
): string | null {
  const combined = `${title || ""} ${category || ""} ${source || ""} ${sourceWebsite || ""} ${streamUrl || ""}`.toLowerCase();
  if (/netflix|nflx|stranger\s*things|wednesday|squid\s*game|tyson\s*fury|\/platform\/netflix/i.test(combined)) return "Netflix";
  if (/\btod\b|todtv|digiturk|bein\s*(connect|sports|movies|series|originals)?|beinconnect|mobland|\bsorgu\b|\/platform\/tod/i.test(combined)) return "TOD / beIN";
  if (/d-smart|dsmart|dsmartgo|\/platform\/d-smart/i.test(combined)) return "D-Smart Go";
  if (/disney\s*\+|disneyplus|\/platform\/disney/i.test(combined)) return "Disney+";
  if (/prime\s*video|amazon\s*prime|rings\s*of\s*power|güç\s*yüzükleri|blade\s*runner\s*2099|reacher|the\s*boys|\/platform\/amazon-prime/i.test(combined)) return "Prime Video";
  if (/\bhbo\b|hbo\s*max|\bmax\s+orijinal|house\s*of\s*the\s*dragon|the\s*last\s*of\s*us|euphoria|\/platform\/hbo/i.test(combined)) return "Max / HBO";
  if (/\bgain\b|gain\.tv|\/platform\/gain/i.test(combined)) return "Gain";
  if (/blutv|\/platform\/blutv/i.test(combined)) return "BluTV";
  if (/exxen|\/platform\/exxen/i.test(combined)) return "Exxen";
  if (/apple\s*tv\s*\+|appletv|severance|silo|ted\s*lasso|\/platform\/apple-tv/i.test(combined)) return "Apple TV+";
  if (/tv\s*\+|tvplus\.com\.tr|turkcell|\/platform\/tv-plus/i.test(combined)) return "Turkcell TV+";
  if (/puhutv|\/platform\/puhutv/i.test(combined)) return "PuhuTV";
  if (/\btabii\b|tabii\.com|\/platform\/tabii/i.test(combined)) return "Tabii";
  if (/\b(trt\s*1|atv|kanal\s*d|show\s*tv|star\s*tv|now\s*tv|tv8|ddizi|trtizle)\b/i.test(combined)) return "Ulusal TV";
  return null;
}

export function isTurkishPlatformBrand(brand?: string | null): boolean {
  if (!brand) return false;
  return (TURKISH_PLATFORM_BRANDS as readonly string[]).includes(brand);
}

export function isForeignPlatformBrand(brand?: string | null): boolean {
  if (!brand) return false;
  return (FOREIGN_PLATFORM_BRANDS as readonly string[]).includes(brand);
}

export function computeOriginScope(item: StreamClassifyInput): OriginScope {
  const brand = item.platform_brand || detectPlatformBrand(item.title, item.stream_url, item.source, item.source_website, item.category);
  if (isForeignPlatformBrand(brand)) return "yabanci";
  if (isTurkishPlatformBrand(brand)) return "yerli";
  const lang = (item.audio_lang || "").toLowerCase();
  if (lang === "dublaj" || lang === "altyazili") return "yabanci";
  if (lang === "yerli") return "yerli";
  if (isTvOrComedyProgram(item) || isYesilcamMovie(item) || isTurkishCinemaMovie(item)) return "yerli";
  const type = (item.type || "").toLowerCase();
  if (type === "series" && !isForeignOrPlatformSeries(item)) return "yerli";
  if (type === "news" || type === "live_tv" || type === "radio") {
    return (item.geo_country || "").toUpperCase() === "TR" || !item.geo_country ? "yerli" : "yabanci";
  }
  return (item.geo_country || "").toUpperCase() === "TR" ? "yerli" : "yabanci";
}

export function computeIptvTaxonomy(item: StreamClassifyInput): {
  originScope: OriginScope;
  mediaKind: MediaKind;
  iptvGroup: string;
} {
  const rawType = (item.type || "").toLowerCase();
  const cat = item.category || "";
  const brand = item.platform_brand || detectPlatformBrand(item.title, item.stream_url, item.source, item.source_website, cat);
  const originScope = computeOriginScope({ ...item, platform_brand: brand });

  let mediaKind: MediaKind = "live_tv";
  if (isNewsStreamOrProgram(item) || rawType === "news") {
    mediaKind = "news";
  } else if (isTvOrComedyProgram(item) || rawType === "program") {
    mediaKind = "program";
  } else if (rawType === "radio") {
    mediaKind = "radio";
  } else if (rawType === "movie") {
    mediaKind = "movie";
  } else if (rawType === "series") {
    mediaKind = "series";
  } else if (isLiveTvBroadcastItem(item)) {
    mediaKind = "live_tv";
  }

  let iptvGroup = "Canlı TV · Ulusal";
  if (mediaKind === "news") {
    iptvGroup = "Haberler";
  } else if (mediaKind === "program") {
    iptvGroup = detectTvProgramCategory(item);
  } else if (mediaKind === "radio") {
    iptvGroup = "Radyo";
  } else if (mediaKind === "movie") {
    if (isYesilcamMovie(item)) iptvGroup = "Yeşilçam Filmleri";
    else if (isTurkishCinemaMovie(item)) iptvGroup = "Güncel Türk Sineması";
    else if (isTurkishPlatformBrand(brand)) iptvGroup = `Yerli Platform · ${brand}`;
    else if (isForeignPlatformBrand(brand)) iptvGroup = `Yabancı Platform · ${brand}`;
    else iptvGroup = originScope === "yerli" ? "Yerli Filmler" : "Yabancı Filmler";
  } else if (mediaKind === "series") {
    if (isTurkishPlatformBrand(brand)) iptvGroup = `Yerli Platform · ${brand}`;
    else if (isForeignPlatformBrand(brand)) iptvGroup = `Yabancı Platform · ${brand}`;
    else iptvGroup = originScope === "yerli" ? "Yerli Diziler" : "Yabancı Diziler";
  } else {
    iptvGroup = cat ? `Canlı TV · ${cat}` : "Canlı TV";
  }

  return { originScope, mediaKind, iptvGroup };
}

export function detectVodAudioLanguage(
  title?: string | null,
  streamUrl?: string | null,
  category?: string | null,
  source?: string | null,
  sourceWebsite?: string | null,
  variantsOrHeaders?: string | any[] | null
): VodAudioLang {
  const variantsText = Array.isArray(variantsOrHeaders)
    ? JSON.stringify(variantsOrHeaders)
    : String(variantsOrHeaders || "");
  const combined = `${title || ""} ${category || ""} ${source || ""} ${sourceWebsite || ""} ${streamUrl || ""} ${variantsText}`.toLowerCase();

  if (
    /türkçe\s*dublaj|turkce\s*dublaj|tr\s*dublaj|\bdublaj\b|turkce-dublaj|tur~audio/i.test(combined)
  ) {
    return "dublaj";
  }
  if (
    /türkçe\s*altyaz[ıi]l[ıi]|turkce\s*altyaz[ıi]l[ıi]|tr\s*altyaz[ıi]|\baltyaz[ıi]l[ıi]?\b|turkce-altyazi|eng~audio/i.test(
      combined
    )
  ) {
    return "altyazili";
  }

  const isTurkish =
    isTurkishCinemaMovie({ title, category, source, source_website: sourceWebsite, stream_url: streamUrl, type: "movie" }) ||
    /yerli\s*dizi|yerli\s*film|türk\s*dizisi|yeşilçam|yesilcam|trdiziizle|ddizi|puhutv|kanald|showtv|startv|trt1|trtizle|atv\.com\.tr|tv8\.com\.tr|nowtv|teşkilat|teskilat|masterchef|survivor\s*20|kızılcık|kuruluş|eşref\s*rüya|uzak\s*şehir|sahipsizler|gönül\s*dağı|kızıl\s*goncalar|masumlar\s*apartmanı|recep\s*ivedik/i.test(
      combined
    );

  if (isTurkish) return "yerli";
  return "orijinal";
}

export function isForeignOrPlatformSeries(item: StreamClassifyInput): boolean {
  if ((item.type || "").toLowerCase() !== "series") return false;
  if (isNewsStreamOrProgram(item) || isTvOrComedyProgram(item)) return false;

  const title = item.title || "";
  const cat = (item.category || "").toLowerCase();
  const src = (item.source || "").toLowerCase();
  const site = (item.source_website || "").toLowerCase();
  const brand = (item.platform_brand || detectPlatformBrand(title, item.stream_url, src, site, cat) || "").toLowerCase();
  const lang = (item.audio_lang || "").toLowerCase();

  if (
    [
      "netflix",
      "tod / bein",
      "disney+",
      "prime video",
      "max / hbo",
      "gain",
      "blutv",
      "exxen",
      "apple tv+",
      "d-smart go",
      "turkcell tv+",
      "tabii",
      "puhutv",
    ].includes(brand)
  ) {
    return true;
  }

  const isTurkishBroadcaster =
    /yerli\s*dizi|trdizi|ddizi|puhutv|kanald|show\s*tv|showtv|star\s*tv|startv|trt\s*1|trt1|trtizle|\batv\b|now\s*tv|nowtv|tv8|teşkilat|teskilat|masterchef|survivor\s*20|kızılcık|kuruluş|eşref\s*rüya|uzak\s*şehir|sahipsizler|gönül\s*dağı|kızıl\s*goncalar|masumlar\s*apartmanı|recep\s*ivedik/i.test(
      `${title} ${src} ${site} ${cat} ${item.broadcaster || ""}`
    );

  if (isTurkishBroadcaster || lang === "yerli") return false;

  if (
    cat.includes("yabancı") ||
    cat.includes("yabanci") ||
    cat.includes("netflix") ||
    cat.includes("tod") ||
    cat.includes("disney") ||
    cat.includes("prime") ||
    cat.includes("hbo") ||
    cat.includes("platform")
  ) {
    return true;
  }

  if (lang === "dublaj" || lang === "altyazili") {
    return true;
  }

  if (/yabanci-dizi|dublaj|altyaz/i.test(`${title} ${site}`)) {
    return true;
  }

  if (item.geo_country && item.geo_country.toUpperCase() !== "TR") {
    return true;
  }

  if (
    /film\s*cehennemi|filmcehennemi|dizipal|infilmizle|cosstm/i.test(`${src} ${site}`) &&
    !cat.includes("yerli")
  ) {
    return true;
  }

  return false;
}

// Strict SQL condition shared across Pure Live TV listings so VOD movies/series/clips never leak into Canlı TV & Akışlar.
export const PURE_LIVE_TV_SQL_CONDITION = `
  status = 'active'
  AND type = 'live_tv'
  AND lower(title) NOT LIKE '%bölüm%'
  AND lower(title) NOT LIKE '%bolum%'
  AND lower(coalesce(source, '')) NOT IN (
    'www.takvim.com.tr', 'electronics.alibaba.com', 'gist.github.com', 'developerinsider.co',
    'hd film cehennemi', 'infilmizle', 'ddizi', 'trdiziizle', 'filmmakinesi', 'gs.yandex.com.tr'
  )
  AND lower(stream_url) NOT LIKE '%sample.vodobox%'
  AND lower(stream_url) NOT LIKE '%videocdn.alibaba%'
  AND lower(stream_url) NOT LIKE '%takvim-vod%'
  AND lower(stream_url) NOT LIKE '%kanaldvod.duhnet.tv%'
  AND lower(stream_url) NOT LIKE '%/movie/%'
  AND lower(stream_url) NOT LIKE '%/series/%'
  AND lower(stream_url) NOT LIKE '%/film/%'
  AND lower(coalesce(source_website, '')) NOT LIKE '%ozelvideo/izle%'
`;

// Strict SQL condition for Haberler (both live news networks + news programs/bulletins/bots)
export const PURE_NEWS_SQL_CONDITION = `
  status = 'active'
  AND (
    type = 'news'
    OR lower(coalesce(category, '')) = 'haber'
    OR lower(coalesce(category, '')) LIKE '%haber bülten%'
    OR lower(coalesce(category, '')) LIKE '%haber program%'
    OR lower(coalesce(category, '')) LIKE '%canlı haber%'
    OR lower(title) LIKE '%ana haber%'
    OR lower(title) LIKE '%hafta sonu%'
    OR lower(title) LIKE '%kahvaltı haber%'
    OR lower(title) LIKE '%kahvalti haber%'
    OR lower(title) LIKE '%haber bülteni%'
    OR lower(title) LIKE '%gün ortası%'
    OR lower(coalesce(source_website, '')) LIKE '%ana-haber%'
    OR lower(coalesce(source_website, '')) LIKE '%hafta-sonu%'
  )
`;

// Strict SQL predicate matching Comedy TV stage shows (Güldür Güldür, Çok Güzel Hareketler, Konuşanlar, Tolgshow, Beyaz Show...)
export const COMEDY_TV_PROGRAM_SQL_CONDITION = `
  (
    lower(coalesce(category, '')) LIKE '%komedi tv%'
    OR lower(coalesce(category, '')) LIKE '%komedi program%'
    OR lower(title) LIKE '%güldür güldür%'
    OR lower(title) LIKE '%guldur guldur%'
    OR lower(coalesce(source_website, '')) LIKE '%guldur-guldur%'
    OR lower(title) LIKE '%çok güzel hareketler%'
    OR lower(title) LIKE '%cok guzel hareketler%'
    OR lower(coalesce(source_website, '')) LIKE '%cok-guzel-hareketler%'
    OR lower(title) LIKE '%konuşanlar%'
    OR lower(title) LIKE '%konusanlar%'
    OR lower(title) LIKE '%tolgshow%'
    OR lower(title) LIKE '%arkadaşım hoşgeldin%'
    OR lower(title) LIKE '%komedi dükkanı%'
    OR lower(title) LIKE '%beyaz show%'
    OR lower(title) LIKE '%ata demirer gazinosu%'
    OR lower(title) LIKE '%doğu demirkol%'
    OR lower(title) LIKE '%hasan can kaya%'
  )
`;

// Strict SQL predicate matching ALL TV & Comedy programs (isolated from Film & Dizi, Diziler, Live TV, and News)
export const TV_PROGRAM_SQL_CONDITION = `
  (
    type = 'program'
    OR ${COMEDY_TV_PROGRAM_SQL_CONDITION}
    OR lower(coalesce(category, '')) LIKE '%yarışma%'
    OR lower(coalesce(category, '')) LIKE '%yarisma%'
    OR lower(coalesce(category, '')) LIKE '%reality%'
    OR lower(coalesce(category, '')) LIKE '%gündüz%'
    OR lower(coalesce(category, '')) LIKE '%talk show%'
    OR lower(coalesce(category, '')) LIKE '%yerli program%'
    OR lower(coalesce(category, '')) LIKE '%tv program%'
    OR lower(coalesce(source_website, '')) LIKE '%/programlar/%'
    OR lower(coalesce(source_website, '')) LIKE '%/program-izle/%'
    OR lower(title) LIKE '%survivor%'
    OR lower(title) LIKE '%masterchef%'
    OR lower(title) LIKE '%o ses türkiye%'
    OR lower(title) LIKE '%o ses turkiye%'
    OR lower(title) LIKE '%var mısın yok musun%'
    OR lower(title) LIKE '%var misin yok musun%'
    OR lower(title) LIKE '%kim milyoner%'
    OR lower(title) LIKE '%müge anlı%'
    OR lower(title) LIKE '%muge anli%'
    OR lower(title) LIKE '%esra erol%'
    OR lower(title) LIKE '%nihat hatipo%'
    OR lower(title) LIKE '%zuhal topal%'
    OR lower(title) LIKE '%gelinim mutfakta%'
    OR lower(title) LIKE '%yemekteyiz%'
    OR lower(title) LIKE '%kısmetse olur%'
    OR lower(title) LIKE '%kismetse olur%'
    OR lower(title) LIKE '%3''te 3%'
    OR lower(title) LIKE '%didem arslan%'
    OR lower(title) LIKE '%neler oluyor hayatta%'
    OR lower(title) LIKE '%program izle%'
  )
`;

export const PURE_TV_PROGRAMS_SQL_CONDITION = `
  status = 'active'
  AND (${TV_PROGRAM_SQL_CONDITION})
  AND NOT (${PURE_NEWS_SQL_CONDITION.replace(/status = 'active'\s+AND/i, "")})
`;

export const TURKISH_PLATFORM_SQL_CONDITION = `
  lower(coalesce(platform_brand, '')) IN (
    'tod / bein', 'd-smart go', 'turkcell tv+', 'blutv', 'gain', 'exxen', 'puhutv', 'tabii'
  )
`;

export const FOREIGN_PLATFORM_SQL_CONDITION = `
  lower(coalesce(platform_brand, '')) IN (
    'netflix', 'disney+', 'prime video', 'max / hbo', 'apple tv+'
  )
`;

// Strict SQL condition shared across VOD queries so Live TV channels, news programs, TV/comedy programs,
// audio-only segments, HTML wrappers, search-engine pages, and trailers never leak into Film & Dizi, Yabancı Diziler, or Türk Sineması.
export const PURE_VOD_SQL_CONDITION = `
  status = 'active'
  AND type IN ('movie', 'series')
  AND NOT (${TV_PROGRAM_SQL_CONDITION})
  AND lower(coalesce(quality_tier, '')) != 'audio'
  AND lower(coalesce(category, '')) NOT IN (
    'sinema kanalları', 'dizi kanalları', 'canlı tv', 'canli tv',
    'ulusal', 'haber', 'spor', 'yerel', 'dini', 'müzik', 'movies;religious', 'haber programları'
  )
  AND lower(coalesce(source, '')) NOT LIKE '%iptv%'
  AND lower(coalesce(source, '')) NOT LIKE '%vavtv%'
  AND lower(coalesce(source, '')) NOT IN ('gist.github.com', 'gs.yandex.com.tr', 'electronics.alibaba.com', 'developerinsider.co')
  AND lower(coalesce(source_website, '')) NOT LIKE '%iptv-org%'
  AND lower(coalesce(source_website, '')) NOT LIKE '%.m3u%'
  AND lower(coalesce(source_website, '')) NOT LIKE '%yandex.com%'
  AND lower(coalesce(source_website, '')) NOT LIKE '%ozelvideo/izle%'
  AND lower(coalesce(source_website, '')) NOT LIKE '%ana-haber%'
  AND lower(coalesce(source_website, '')) NOT LIKE '%hafta-sonu%'
  AND lower(title) NOT LIKE '%canlı%'
  AND lower(title) NOT LIKE '%canli%'
  AND lower(title) NOT LIKE '%players system%'
  AND lower(title) NOT LIKE '%yandex video%'
  AND lower(title) NOT LIKE '%how to download%'
  AND lower(title) NOT LIKE '%ana haber%'
  AND lower(title) NOT LIKE '%hafta sonu%'
  AND lower(title) NOT LIKE '%kahvaltı haber%'
  AND lower(title) NOT LIKE '%kahvalti haber%'
  AND lower(title) NOT LIKE '%haber bülteni%'
  AND lower(title) NOT LIKE '%gün ortası%'
  AND lower(stream_url) NOT LIKE '%/live/%'
  AND lower(stream_url) NOT LIKE '%live.m3u8%'
  AND lower(stream_url) NOT LIKE '%chunklist.m3u8%'
  AND lower(stream_url) NOT LIKE '%chunks.m3u8%'
  AND lower(stream_url) NOT LIKE '%jmp2.uk/plu-%'
  AND lower(stream_url) NOT LIKE '%xumo%'
  AND lower(stream_url) NOT LIKE '%amagi%'
  AND lower(stream_url) NOT LIKE '%live.php%'
  AND lower(stream_url) NOT LIKE '%extension=ts%'
  AND lower(stream_url) NOT LIKE '%youtube.com/watch%'
  AND lower(stream_url) NOT LIKE '%youtu.be/%'
  AND lower(stream_url) NOT LIKE '%setplay.sbs%'
  AND lower(stream_url) NOT LIKE '%hdfilmcehennemi.life/film/%'
  AND lower(stream_url) NOT LIKE '%/aud/%'
  AND lower(stream_url) NOT LIKE '%/audio/%'
  AND lower(stream_url) NOT LIKE '%~audio.txt%'
  AND lower(stream_url) NOT LIKE '%/mp4a/%'
  AND NOT (
    lower(title) LIKE '%filmbox%'
    OR lower(title) LIKE '%supersat%'
    OR lower(title) LIKE '%pluto tv%'
    OR lower(title) LIKE '%bein box office%'
    OR lower(title) LIKE 'gem %'
    OR (lower(title) LIKE '% tv' AND lower(title) NOT LIKE '%bölüm%' AND lower(title) NOT LIKE '%yesilcam%' AND lower(title) NOT LIKE '%yeşilçam%')
    OR (lower(title) LIKE '% tv %' AND lower(title) NOT LIKE '%bölüm%')
    OR lower(title) LIKE '%channel%'
  )
  AND NOT (
    lower(title) LIKE '%fragman%' OR lower(title) LIKE '%özet%' OR lower(title) LIKE '%ozet%'
    OR lower(title) LIKE '%kısa%' OR lower(title) LIKE '%kisa%' OR lower(title) LIKE '%kesit%'
    OR lower(title) LIKE '%tanıtım%' OR lower(title) LIKE '%tanitim%' OR lower(title) LIKE '%teaser%'
    OR lower(title) LIKE '%trailer%' OR lower(title) LIKE '%short%' OR lower(title) LIKE '%klip%'
    OR lower(title) LIKE '%önizleme%' OR lower(title) LIKE '%promo%' OR lower(title) LIKE '%sahne%'
    OR lower(stream_url) LIKE '%fragman%' OR lower(stream_url) LIKE '%short%' OR lower(stream_url) LIKE '%kisa%'
    OR lower(stream_url) LIKE '%preview%' OR lower(stream_url) LIKE '%trailer%' OR lower(stream_url) LIKE '%teaser%'
    OR lower(stream_url) LIKE '%ozet%' OR lower(stream_url) LIKE '%promo%' OR lower(stream_url) LIKE '%tntkisa%'
  )
`;

export const YESILCAM_SQL_CONDITION = `
  type = 'movie'
  AND lower(coalesce(category, '')) NOT LIKE '%dünya klasikleri%'
  AND lower(coalesce(category, '')) NOT LIKE '%dunya klasikleri%'
  AND (
    lower(coalesce(category, '')) LIKE '%yeşilçam%'
    OR lower(coalesce(category, '')) LIKE '%yesilcam%'
    OR coalesce(category, '') LIKE '%YEŞİLÇAM%'
    OR lower(coalesce(source, '')) LIKE '%yeşilçam%'
    OR lower(coalesce(source, '')) LIKE '%yesilcam%'
    OR lower(coalesce(source_website, '')) LIKE '%yesilcam%'
    OR (
      lower(coalesce(category, '')) NOT LIKE '%türk sineması%'
      AND lower(coalesce(category, '')) NOT LIKE '%turk sinemasi%'
      AND coalesce(category, '') NOT LIKE '%TÜRK SİNEMASI%'
      AND (release_year IS NULL OR release_year < 1990)
      AND (
        lower(title) LIKE '%kemal sunal%'
        OR lower(title) LIKE '%cüneyt arkın%'
        OR lower(title) LIKE '%orhan gencebay%'
        OR lower(title) LIKE '%hülya koçyiğit%'
        OR lower(title) LIKE '%türkan şoray%'
        OR lower(title) LIKE '%kadir inanır%'
        OR lower(title) LIKE '%tarık akan%'
        OR lower(title) LIKE '%kartal tibet%'
        OR lower(title) LIKE '%sadri alışık%'
        OR lower(title) LIKE '%fatma girik%'
        OR lower(title) LIKE '%ilyas salman%'
        OR lower(title) LIKE '%süt kardeşler%'
        OR lower(title) LIKE '%tosun paşa%'
        OR lower(title) LIKE '%sahte kabadayı%'
        OR lower(title) LIKE '%zübük%'
        OR lower(title) LIKE '%davaro%'
        OR lower(title) LIKE '%yüz numaralı adam%'
        OR lower(title) LIKE '%inek şaban%'
        OR title LIKE '%İnek Şaban%'
        OR lower(title) LIKE '%korkusuz korkak%'
        OR lower(title) LIKE '%çiçek abbas%'
        OR title LIKE '%Çiçek Abbas%'
        OR lower(title) LIKE '%kanlı nigâr%'
        OR lower(title) LIKE '%selvi boylum%'
        OR lower(title) LIKE '%ali baba ve kırk haramiler%'
        OR lower(title) LIKE '%vahşi kan%'
        OR lower(title) LIKE '%bir araya gelemeyiz%'
        OR lower(title) LIKE '%sayılı kabadayılar%'
        OR lower(title) LIKE '%aman ne gırgır%'
        OR lower(title) LIKE '%iyi aile çocuğu%'
        OR title LIKE '%İyi Aile Çocuğu%'
        OR lower(title) LIKE '%hababam sınıfı (197%'
        OR lower(title) LIKE '%hababam sınıfı sınıfta kaldı%'
        OR lower(title) LIKE '%hababam sınıfı uyanıyor%'
        OR lower(title) LIKE '%hababam sınıfı tatilde%'
        OR lower(title) LIKE '%hababam sınıfı dokuz doğuruyor%'
        OR lower(title) LIKE '%hababam sınıfı güle güle%'
      )
    )
  )
`;

export const TURK_SINEMA_SQL_CONDITION = `
  type = 'movie'
  AND NOT (${YESILCAM_SQL_CONDITION})
  AND lower(coalesce(category, '')) NOT LIKE '%dünya klasikleri%'
  AND lower(coalesce(category, '')) NOT LIKE '%dunya klasikleri%'
  AND lower(coalesce(category, '')) NOT LIKE '%yabancı%'
  AND lower(coalesce(category, '')) NOT LIKE '%yabanci%'
  AND lower(coalesce(audio_lang, '')) NOT IN ('dublaj', 'altyazili')
  AND lower(title) NOT LIKE '%john wick%'
  AND lower(title) NOT LIKE '%hızlı ve öfkeli%'
  AND lower(title) NOT LIKE '%daha hızlı daha öfkeli%'
  AND lower(title) NOT LIKE '%hobbs ve shaw%'
  AND lower(title) NOT LIKE '%suç takımı%'
  AND lower(title) NOT LIKE '%in the grey%'
  AND lower(title) NOT LIKE '%robin hood%'
  AND lower(title) NOT LIKE '%minyonlar%'
  AND lower(title) NOT LIKE '%freddy%'
  AND lower(title) NOT LIKE '%simpsons%'
  AND lower(title) NOT LIKE '%star wars%'
  AND lower(title) NOT LIKE '%mandalorian%'
  AND lower(title) NOT LIKE '%backrooms%'
  AND lower(title) NOT LIKE '%28 yıl sonra%'
  AND title NOT LIKE '%28 Yıl Sonra%'
  AND lower(title) NOT LIKE '%kemik tapınağı%'
  AND (
    lower(coalesce(category, '')) LIKE '%türk sineması%'
    OR lower(coalesce(category, '')) LIKE '%turk sinemasi%'
    OR coalesce(category, '') LIKE '%TÜRK SİNEMASI%'
    OR lower(coalesce(category, '')) LIKE '%yerli film%'
    OR coalesce(category, '') LIKE '%YERLİ FİLM%'
    OR lower(coalesce(category, '')) LIKE '%türk filmi%'
    OR lower(coalesce(category, '')) LIKE '%turk filmi%'
    OR lower(coalesce(source_website, '')) LIKE '%yerli-film%'
    OR lower(coalesce(source_website, '')) LIKE '%turk-film%'
    OR lower(title) LIKE '%atatürk 1881%'
    OR lower(title) LIKE '%müjdemi isterim%'
    OR lower(title) LIKE '%prestij meselesi%'
    OR lower(title) LIKE '%alice müzikali%'
    OR lower(title) LIKE '%kolpaçino%'
    OR lower(title) LIKE '%recep ivedik%'
    OR title LIKE '%Recep İvedik%'
    OR lower(title) LIKE '%çakallarla dans%'
    OR lower(title) LIKE '%organize işler%'
    OR lower(title) LIKE '%vizontele%'
    OR (
      upper(coalesce(geo_country, '')) = 'TR'
      AND lower(coalesce(source, '')) NOT LIKE '%iptv%'
      AND lower(coalesce(source, '')) NOT LIKE '%infilmizle%'
      AND lower(coalesce(source, '')) NOT LIKE '%fullhdfilmizlesene%'
      AND lower(coalesce(source, '')) NOT LIKE '%filmmakinesi%'
      AND lower(coalesce(source, '')) NOT LIKE '%filmakinesi%'
      AND lower(coalesce(source, '')) NOT LIKE '%filmcehennemi%'
      AND lower(coalesce(source, '')) NOT LIKE '%film cehennemi%'
      AND lower(coalesce(source, '')) NOT LIKE '%hd film%'
      AND lower(coalesce(source, '')) NOT LIKE '%dizipal%'
    )
  )
`;

export const FOREIGN_SERIES_SQL_CONDITION = `
  type = 'series'
  AND NOT (${TV_PROGRAM_SQL_CONDITION})
  AND lower(coalesce(source, '')) NOT LIKE '%trdizi%'
  AND lower(coalesce(source_website, '')) NOT LIKE '%trdizi%'
  AND lower(coalesce(source_website, '')) NOT LIKE '%recep-ivedik%'
  AND ((${TURKISH_PLATFORM_SQL_CONDITION}) OR (${FOREIGN_PLATFORM_SQL_CONDITION}) OR lower(coalesce(audio_lang, '')) != 'yerli')
  AND lower(title) NOT LIKE '%teşkilat%'
  AND title NOT LIKE '%Teşkilat%'
  AND lower(title) NOT LIKE '%masterchef%'
  AND title NOT LIKE '%MasterChef%'
  AND lower(title) NOT LIKE '%kızılcık%'
  AND title NOT LIKE '%Kızılcık%'
  AND lower(title) NOT LIKE '%kuruluş%'
  AND title NOT LIKE '%Kuruluş%'
  AND lower(title) NOT LIKE '%uzak şehir%'
  AND title NOT LIKE '%Uzak Şehir%'
  AND lower(title) NOT LIKE '%sahipsizler%'
  AND lower(title) NOT LIKE '%gönül dağı%'
  AND lower(title) NOT LIKE '%masumlar apartmanı%'
  AND lower(title) NOT LIKE '%recep ivedik%'
  AND title NOT LIKE '%Recep İvedik%'
  AND (
    lower(coalesce(platform_brand, '')) IN (
      'netflix', 'tod / bein', 'disney+', 'prime video', 'max / hbo',
      'gain', 'blutv', 'exxen', 'apple tv+', 'd-smart go', 'turkcell tv+', 'tabii', 'puhutv'
    )
    OR lower(coalesce(category, '')) LIKE '%yabancı%'
    OR lower(coalesce(category, '')) LIKE '%yabanci%'
    OR lower(coalesce(category, '')) LIKE '%netflix%'
    OR lower(coalesce(category, '')) LIKE '%tod%'
    OR lower(coalesce(category, '')) LIKE '%disney%'
    OR lower(coalesce(category, '')) LIKE '%prime%'
    OR lower(coalesce(category, '')) LIKE '%hbo%'
    OR lower(coalesce(category, '')) LIKE '%platform%'
    OR lower(coalesce(audio_lang, '')) IN ('dublaj', 'altyazili')
    OR lower(coalesce(source_website, '')) LIKE '%yabanci-dizi%'
    OR lower(title) LIKE '%dublaj%'
    OR lower(title) LIKE '%altyaz%'
    OR (
      upper(coalesce(geo_country, '')) NOT IN ('', 'TR')
      AND lower(coalesce(source, '')) NOT LIKE '%ddizi%'
      AND lower(coalesce(source, '')) NOT LIKE '%puhutv%'
      AND lower(coalesce(source, '')) NOT LIKE '%kanald%'
      AND lower(coalesce(source, '')) NOT LIKE '%showtv%'
      AND lower(coalesce(source, '')) NOT LIKE '%startv%'
      AND lower(coalesce(source, '')) NOT LIKE '%atv%'
      AND lower(coalesce(source, '')) NOT LIKE '%trt%'
    )
    OR (
      (
        lower(coalesce(source, '')) LIKE '%film cehennemi%'
        OR lower(coalesce(source, '')) LIKE '%filmcehennemi%'
        OR lower(coalesce(source, '')) LIKE '%infilmizle%'
        OR lower(coalesce(source, '')) LIKE '%dizipal%'
        OR lower(coalesce(source, '')) LIKE '%cosstm%'
      )
      AND lower(coalesce(category, '')) NOT LIKE '%yerli%'
    )
  )
`;
