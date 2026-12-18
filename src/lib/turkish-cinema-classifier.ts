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

const YESILCAM_ERA_YEAR_PATTERN = /\b(195\d|196\d|197\d|198\d|1990)\b/;

const MODERN_REMAKE_EXCLUSION_PATTERN =
  /\b(199[1-9]|20[0-2]\d)\b|hababam sınıfı askerde|hababam sınıfı üç buçuk|hababam sınıfı yaz oyunları|\bkabadayı\b|\bfetih 1453\b|\bgemide\b|\beşkıya\b|\beskiya\b|\bamerikalı\b|\bamerikali\b|\bgecem gündüzüm\b|\bnefes\b|\bbir tat bir doku\b|\bdağ 2\b|\bbabam ve oğlum\b|\bmüslüm\b|\bcep herkülü\b|\bsiccin\b|\bdabbe\b/i;

const TURKISH_CINEMA_HINT_PATTERN =
  /türk sineması|turk sinemasi|türk filmi|turk filmi|yerli film|arşiv sinema|arsiv sinema|gemide|amerikalı|amerikali|gecem gündüzüm|eşkıya|eskiya|kabadayı|kabadayi|fetih 1453|nefes:? vatan|bir tat bir doku|cem yılmaz|cem yilmaz|şener şen|sener sen|erkan can|hababam sınıfı|babam ve oğlum|dağ 2|müslüm|cep herkülü|g\.o\.r\.a|a\.r\.o\.g|yahşi batı|yahsi bati|recep ivedik|kolpaçino|kolpacino|çakallarla dans|organize işler|vizontele|mucize|ayla\b|bergen\b|lohusa\b|ıssız adam|issiz adam|kış uykusu|ahlat ağacı|kurtlar vadisi|behzat ç|atatürk 1881|müjdemi isterim|prestij meselesi|alice müzikali|siccin|dabbe|kutsal damacana|aile arasında|iki aile arasında|ölümlü dünya|eyvah eyvah|düğün dernek|kardeşim benim|deliha|eltilerin savaşı|görümce|son yemek|çatlı|catli|şeytan çocuk|seytan cocuk|aşk tesadüfleri sever|cem karaca/i;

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
  /\b(survivor|masterchef|o\s*ses\s*turkiye|var\s*misin(?:iz)?\s*yok\s*musun|kim\s*milyoner\s*olmak\s*ister|milyoner|muge\s*anli|esra\s*erol|nihat\s*hatipoglu|zuhal\s*topal|gelinim\s*mutfakta|yemekteyiz|kismetse\s*olur|3'?te\s*3|didem\s*arslan|neler\s*oluyor\s*hayatta|soylemezsem\s*olmaz|magazin\s*d|cumartesi\s*surprizi|pazar\s*surprizi|gel\s*konusalim|apartmanlar\s*yarisiyor|lezzet\s*duskunler\w*|temizlik\s*benim\s*isim|yerli\s*program|tv\s*programi|yarisma\s*&\s*reality|gunduz\s*&\s*talk\s*show)\b/i;

export function isComedyTvProgram(item: StreamClassifyInput): boolean {
  if (isNewsStreamOrProgram(item)) return false;
  const cat = foldTrForMatch(item.category || "");
  const title = item.title || "";
  const url = item.stream_url || "";
  const site = item.source_website || "";
  if (cat.includes("komedi tv") || cat.includes("komedi program")) return true;
  if (/binlerce\s*yillik\s*klasik\s*eserler/i.test(foldTrForMatch(title))) return false;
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

const TR_SLUG_WORDS: Record<string, string> = {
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
  deniz: "Deniz",
  yildizi: "Yıldızı",
  kizilcik: "Kızılcık",
  serbeti: "Şerbeti",
  kuzey: "Kuzey",
  ask: "Aşk",
  ilk: "İlk",
  sevdan: "Sevdan",
  ates: "Ateş",
  muhtemel: "Muhtemel",
  bicak: "Bıçak",
  sirti: "Sırtı",
  yesil: "Yeşil",
  gun: "Gün",
  ozel: "Özel",
  hayati: "Hayatı",
  baskalarinin: "Başkalarının",
  cicekci: "Çiçekçi",
  kiz: "Kız",
  sahipsizler: "Sahipsizler",
  uzak: "Uzak",
  sehir: "Şehir",
  esref: "Eşref",
  ruya: "Rüya",
  teskilat: "Teşkilat",
  kurulus: "Kuruluş",
  gonul: "Gönül",
  dagi: "Dağı",
  kizil: "Kızıl",
  kardesler: "Kardeşler",
  tasacak: "Taşacak",
  mehmed: "Mehmed",
  fetihler: "Fetihler",
  kod: "Kod",
  adi: "Adı",
  kirlangic: "Kırlangıç",
  evlilik: "Evlilik",
  omur: "Ömür",
  yeralti: "Yeraltı",
};

function formatTrSlugWords(slug: string): string {
  return slug
    .replace(/[-_]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .split(" ")
    .filter(Boolean)
    .map((w) => {
      const low = w.toLowerCase();
      if (/^\d+$/.test(low)) return low;
      if (TR_SLUG_WORDS[low]) return TR_SLUG_WORDS[low];
      return w.charAt(0).toUpperCase() + w.slice(1);
    })
    .join(" ")
    .trim();
}

function decodeHtmlEntitiesBasic(input: string): string {
  return (input || "")
    .replace(/&#0*39;|&#x0*27;|&apos;|&rsquo;|&lsquo;/gi, "'")
    .replace(/&quot;|&#0*34;|&ldquo;|&rdquo;/gi, '"')
    .replace(/&amp;/gi, "&")
    .replace(/&ndash;/gi, "–")
    .replace(/&mdash;/gi, "—")
    .replace(/&nbsp;/gi, " ");
}

function normalizeKnownShowPhrasing(text: string): string {
  return (text || "")
    .replace(/\bSaskin\s+Bakkal\b/gi, "Şaşkın Bakkal")
    .replace(/\bLezzet\s+Duskunler[iıİI]?\b/gi, "Lezzet Düşkünleri")
    .replace(/\bApartmanlar\s+Yarisiyor\b/gi, "Apartmanlar Yarışıyor")
    .replace(/\bVar\s+M[iıİI]s[iıİI]n(?:[iıİI]z)?\s+Yok\s+Musun(?:\s+Cem\s+Y[iıİI]lmaz)?\b/gi, "Var Mısın Yok Musun")
    .replace(/\bTemizlik\s+Benim\s+[iıİI]sim\b/gi, "Temizlik Benim İşim")
    .replace(/\bK[iıİI]rm[iıİI]z[iıİI]\s+Oda\b/gi, "Kırmızı Oda")
    .replace(/\bK[iıİI]z\s+Babas[iıİI]\b/gi, "Kız Babası")
    .replace(/\bMehmed\s*:?\s*Fetihler\s+Sultani\b/gi, "Mehmed: Fetihler Sultanı")
    .replace(/\bGunesli\s+Gunler\b/gi, "Güneşli Günler")
    .replace(/\bCicekci\s+Kiz\b/gi, "Çiçekçi Kız")
    .replace(/\bSevdan\s+Bir\s+Ates\b/gi, "Sevdan Bir Ateş")
    .replace(/\bAnne\s+Yarisi\b/gi, "Anne Yarısı")
    .replace(/\bSonra\s+Gozler\s+Gorur\b/gi, "Sonra Gözler Görür")
    .replace(/\bYeditepe\s+Istanbul\b/gi, "Yeditepe İstanbul")
    .replace(/\bEbru\s+[iıİI]le\s+8\s*['’]?\s*[Dd]e\s+Sa[gğ]l[iıİI]k\b/gi, "Ebru ile 8'de Sağlık")
    .replace(/\bZuhal\s+Topal\s*(?:'?[Ll]a|\s+[Ll]a)\s*Yemekteyiz\b/gi, "Zuhal Topal'la Yemekteyiz")
    .replace(/\bJasmine\s*\(\s*2025\s*\)\s*(?:HBO\s*Max\s*)?Dizisi\b/gi, "Jasmine")
    .replace(/\bJasmine\s+HBO\s*Max\s*Dizisi\b/gi, "Jasmine");
}

export function stripBroadcasterAndShowNoise(raw: string): string {
  let s = decodeHtmlEntitiesBasic(raw || "")
    .replace(/\s+/g, " ")
    .trim();

  s = s
    // Remove leading prefixes like "Program İzle – ", "Programı İzle - ", "TV8'in yeni dizisi "
    .replace(/^(?:program[iıİI]?|dizi(?:si)?|film)\s*[iıİI]zle\s*[–\-—:]\s*/gi, "")
    .replace(/^TV8(?:'|\u2019)?in\s+yeni\s+dizisi\s+/gi, "")
    // Remove leading broadcast dates on show titles: "12 Mart 2020 Eser Yenenler Show"
    .replace(
      /^\d{1,2}\s+(?:ocak|şubat|subat|mart|nisan|mayıs|mayis|haziran|temmuz|ağustos|agustos|eylül|eylul|ekim|kasım|kasim|aralık|aralik)\s+(?:19\d\d|20\d\d)\s+/gi,
      ""
    )
    // Remove embedded broadcast dates like "8 Subat 2020", "24 Haziran 2020", "12 Eylul 2014", "17.12.2026", "14 12 2026"
    .replace(
      /\s+\d{1,2}\s+(?:ocak|şubat|subat|mart|nisan|mayıs|mayis|haziran|temmuz|ağustos|agustos|eylül|eylul|ekim|kasım|kasim|aralık|aralik)\s+(?:19\d\d|20\d\d)\b/gi,
      ""
    )
    .replace(/\s+\d{1,2}[.\s]\d{1,2}[.\s](?:19\d\d|20\d\d)\b/g, "")
    // Remove "Dizisi Engelsiz İzle", "Engelsiz İzle", "Engelsiz"
    .replace(/\s*dizisi\s+engelsiz(?:\s+[iıİI]zle)?/gi, "")
    .replace(/\s*\(?\s*engelsiz(?:\s+[iıİI]zle)?\s*\)?/gi, "")
    // Fix "Tuzak - 22. - TV8" -> "Tuzak 22. Bölüm" BEFORE stripping broadcaster suffix
    .replace(/\s*[-–—:]\s*(\d{1,3})\.(?:\s*[-–—]\s*(?:tv8|atv|kanal\s*d|show\s*tv))?(?:\s|$)/gi, " $1. Bölüm ")
    // Remove "Yeni Bölüm İzle", "Tüm Bölüm İzle", "Bölümü İzle", "Programı İzle", "Program İzle" (preserving earlier <num>. Bölüm!)
    .replace(/\b(?:yeni\s+b[oö]l[uü]m|t[uü]m\s+b[oö]l[uü]m)\s+[iıİI]zle\b/gi, "")
    .replace(/\bprogram[iıİI]?\s+[iıİI]zle\b/gi, "")
    .replace(/\bb[oö]l[uü]m[uü]?\s+[iıİI]zle\b/gi, "Bölüm")
    .replace(/\s*\|\s*(?:tv8|atv|kanal\s*d|show\s*tv|star\s*tv|trt\s*1|now).*$/gi, "")
    .replace(/\s*[-–—]\s*(?:tv8|atv|kanal\s*d|show\s*tv|star\s*tv|trt\s*1|now)\s*$/gi, "")
    // Remove trailing 5-7 digit CMS post IDs (e.g. "78109", "90484", "86220", "75312", "42731")
    .replace(/\s+\d{5,7}\s*$/g, "")
    .replace(/\s+son\s*b[oö]l[uü]m\s*tek\s*par[çc]a\s*[iıİI]zle.*$/gi, "")
    .replace(/\s+tek\s+par[çc]a(?:\s+final)?\b/gi, "")
    .replace(/\b(?:full\s+tek\s+par[çc]a|tek\s+par[çc]a\s+full\s+hd|full\s+hd\s+[iıİI]zle|full\s+[iıİI]zle|[iıİI]zle)\b/gi, " ")
    // Fix accidental "Uzak Şehir 77. 1. Sezon 77. Bölüm" or "Var Mısın Yok Musun 427 1. Sezon 6. Bölüm"
    .replace(/\s+(\d{1,4})\.?\s+(\d{1,2}\.\s*Sezon\s+\d{1,4}\.\s*B[oö]l[uü]m)/gi, " $2")
    // Fix repeated show name + "N Bölüm" or "N <Show> Son İzle atv" before "1. Sezon N. Bölüm"
    .replace(/^(.{3,45}?)\s+\d{1,4}\s+\1(?:\s+son\s+[iıİI]zle\s+(?:atv|tv8|show\s*tv|kanal\s*d|now|trt\s*1))?\s+(\d{1,2}\.\s*Sezon\s+\d{1,4}\.\s*B[oö]l[uü]m)/gi, "$1 $2")
    .replace(/^(.{3,45}?)\s+\d{1,4}\s*b[oö]l[uü]m\s+(\d{1,2}\.\s*Sezon\s+\d{1,4}\.\s*B[oö]l[uü]m)/gi, "$1 $2")
    .replace(/^(.{4,40}?)\s+\1\s+\d{1,4}\s*b[oö]l[uü]m\s+(\d{1,2}\.\s*Sezon\s+\d{1,4}\.\s*B[oö]l[uü]m)/gi, "$1 $2")
    .replace(/\s*\[\s*\]|\(\s*\)/g, "")
    .replace(/[–\-:|]+\s*$/g, "")
    .replace(/\s+/g, " ")
    .trim();

  s = normalizeKnownShowPhrasing(s);
  return s.replace(/\s+/g, " ").trim();
}

export function deriveTitleFromSlugUrl(sourceWebsite?: string | null, fallbackTitle?: string | null): string {
  const rawClean = decodeHtmlEntitiesBasic(String(fallbackTitle || "")).replace(/\s+/g, " ").trim();
  const cleanFallback = stripBroadcasterAndShowNoise(rawClean);
  const isUrlFallback = /^https?:\/\//i.test(rawClean);
  const genericHeadings =
    /^(home|ana\s*sayfa|kanal\s*d(?:\s*-\s*anasayfa)?|tv8\s*hd|atv\s*hd|a2\s*tv(?:\s*hd)?|kanal\s*d\s*hd|show\s*tv\s*hd|star\s*tv\s*hd|trt\s*1\s*hd|now\s*tv\s*hd|program\s*izle|bölümler|diziler|programlar|videolar)$/i;
  const clickbaitHeadingRe =
    /\?$|şimdi ne yapacak|öğrenebilecek mi|kurtulabilecek mi|engel olacak mı|uzak durabilecek|sıyrılabilecek mi|karısını|rehin aldı|büyük sırrı|büyük aşka|adamlarından|tepkisi\b|için tıklayın|neler olacak|şok gelişme|itiraf etti|karşı karşıya/i;

  const siteUrl = (sourceWebsite || "").trim();

  // Rule 1: Canonical Show TV / broadcaster episode URL patterns (/dizi/tum_bolumler/<slug>-sezon-<S>-bolum-<E>-izle)
  if (siteUrl) {
    const showEpMatch = siteUrl.match(
      /\/(?:dizi\/tum_bolumler|diziler)\/([a-z0-9-]+?)-sezon-(\d{1,2})-bolum-(\d{1,4})(?:-izle)?(?:\/|\?|$)/i
    );
    if (showEpMatch) {
      const showTitle = normalizeKnownShowPhrasing(formatTrSlugWords(showEpMatch[1]));
      const sNum = parseInt(showEpMatch[2], 10);
      const eNum = parseInt(showEpMatch[3], 10);
      const foldedFb = foldTrForMatch(cleanFallback);
      const foldedShow = foldTrForMatch(showTitle);
      if (
        showTitle.length >= 2 &&
        (!cleanFallback ||
          isUrlFallback ||
          clickbaitHeadingRe.test(cleanFallback) ||
          (foldedShow.length >= 4 && !foldedFb.includes(foldedShow)))
      ) {
        return `${showTitle} ${sNum}. Sezon ${eNum}. Bölüm`;
      }
    }

    // Rule 2: Kanal D / Star TV / NOW / TRT1 episode URL patterns (/bolumler/<S>-sezon-<E>-bolum or /<slug>/<E>-bolum)
    const trEpSlugMatch = siteUrl.match(
      /\/([a-z0-9-]+?)(?:-(\d{1,2})-sezon)?-(\d{1,4})-bolum(?:-izle|-hd)?(?:[./?]|$)/i
    );
    if (
      trEpSlugMatch &&
      (!cleanFallback || isUrlFallback || clickbaitHeadingRe.test(cleanFallback) || genericHeadings.test(cleanFallback))
    ) {
      const showTitle = normalizeKnownShowPhrasing(formatTrSlugWords(trEpSlugMatch[1]));
      const sNum = trEpSlugMatch[2] ? parseInt(trEpSlugMatch[2], 10) : 1;
      const eNum = parseInt(trEpSlugMatch[3], 10);
      if (showTitle.length >= 2 && !/^(bolum|sezon|izle|tum)$/i.test(showTitle)) {
        return `${showTitle} ${sNum}. Sezon ${eNum}. Bölüm`;
      }
    }
  }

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
        "filmlerss",
        "video",
        "bolumler",
        "tanitim",
        "izle",
        "tum-bolumler",
        "tum_bolumler",
      ]);
      const meaningful = segments
        .map((s) => s.replace(/-video\.html?$/i, "").replace(/\.html?$/i, ""))
        .filter((s) => s && !/^\d+$/.test(s) && !stopSlugs.has(s.toLowerCase()));
      if (meaningful.length === 0) return null;

      let chosen = meaningful[meaningful.length - 1];
      if (meaningful.length >= 2 && /^(?:\d+-?bolum|son-bolum|sezon-\d+)$/i.test(chosen)) {
        chosen = `${meaningful[meaningful.length - 2]} ${chosen}`;
      }
      const candidate = normalizeKnownShowPhrasing(formatTrSlugWords(chosen));
      if (candidate.length >= 3 && !genericHeadings.test(candidate)) {
        return candidate;
      }
    } catch {}
    return null;
  };

  if (cleanFallback && !isUrlFallback && !genericHeadings.test(cleanFallback) && !clickbaitHeadingRe.test(cleanFallback)) {
    let stripped = cleanFallback
      .replace(/\s+\d+\s+[A-ZÇĞIÖŞÜa-zçğıöşü0-9\s]{2,40}?\s+Son\s+(?:İzle\s+)?atv$/i, (m) => {
        const num = m.match(/(\d+)/)?.[1];
        return num ? ` ${num}. Bölüm` : "";
      })
      .replace(/\s+son(\s+bölüm)?$/i, "")
      .replace(/(\d+)\.\s*[Ss]ezon\b/g, "$1. Sezon")
      .replace(/(\d+)\.\s*[Bb][oö]l[uü]m\b/g, "$1. Bölüm")
      // Fix missing space before number like "Klasik Eserler2. Bölüm" or "Azmin Hikâyesi3. Bölüm"
      .replace(/([a-zçğıöşüâîû])(\d{1,3}\.\s*(?:Sezon|Bölüm))/gi, "$1 $2")
      .replace(/\s+/g, " ")
      .trim();

    // If URL is a numbered multi-episode path on InFilmizle/etc. (e.g. .../1-sezon-s/3/ or .../2/), append Episode N cleanly
    if (siteUrl && !/\b\d+\.?\s*b[oö]l[uü]m\b/i.test(stripped)) {
      const multiEpMatch = siteUrl.match(/\/(?:[a-z0-9-]+(?:-sezon[^/]*)?)\/(\d{1,3})\/?$/i);
      const isSeasonPath = /sezon|dizi|series|jasmine/i.test(`${stripped} ${siteUrl}`);
      if (multiEpMatch && isSeasonPath) {
        const epNum = parseInt(multiEpMatch[1], 10);
        if (epNum >= 1 && epNum <= 250) {
          stripped = `${stripped} ${epNum}. Bölüm`;
        }
      } else if (/sezon(?:-s)?\/?$/i.test(siteUrl) && /\d+\.\s*Sezon/i.test(stripped)) {
        stripped = `${stripped} 1. Bölüm`;
      }
    }

    if (stripped.length >= 3 && !genericHeadings.test(stripped)) {
      return stripped;
    }
  }

  const fromSlug = trySlug(sourceWebsite);
  if (fromSlug) return fromSlug;

  if (cleanFallback) {
    return cleanFallback.replace(/\s+son$/i, "").trim();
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
  // Modern movies (1991+) belong strictly to Türk Sinema Filmleri, never Yeşilçam
  if (
    MODERN_REMAKE_EXCLUSION_PATTERN.test(title) ||
    (item.release_year && item.release_year >= 1991) ||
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
  category?: string | null,
  mediaType?: string | null
): string | null {
  const cleanTitleStr = (title || "").trim().toLowerCase();
  if (!cleanTitleStr || cleanTitleStr === "bilinmeyen") return null;

  const combined = `${title || ""} ${category || ""} ${source || ""} ${sourceWebsite || ""} ${streamUrl || ""}`.toLowerCase();

  // Never assign streaming VOD platform tags to raw GitHub/IPTV playlist filenames
  if (/github\.com|iptv-org/i.test(`${source || ""} ${sourceWebsite || ""}`) && /\.m3u8?/i.test(cleanTitleStr)) {
    return null;
  }

  // Live TV / News / Radio items should only match explicit platform brands, never VOD show-title heuristics
  const isNonVodChannel = mediaType === "live_tv" || mediaType === "news" || mediaType === "radio";

  // Guard against South American / Greek / promotional banner live TV false positives (TV+ Chincha, Oromar TV+, NTV+, Banner TV)
  const isLatinOrForeignLiveTvFalsePositive = /\b(chincha|oromar|ntv\+|ecuador|peru|chile|redebrasil|epsilontv|pluto\s*tv|samsung\s*tv\+|banner\s*tv)\b/i.test(
    combined
  );

  if (
    /\bnetflix\b|\bnflx\b|\/platform\/netflix|\/netflix\//i.test(combined) ||
    (!isNonVodChannel &&
      /stranger\s*things|wednesday|squid\s*game|tyson\s*fury|la\s*casa\s*de\s*papel|money\s*heist|the\s*witcher|bridgerton|cobra\s*kai|black\s*mirror|narcos|arcane|3\s*body\s*problem|one\s*piece\s*(?:2023|live)|queen['’]?s\s*gambit|brooklyn\s*nine|\bdark\b.*\b(?:sezon|bolum|bölüm)|unspeakable\s*sins|lucifer\b|ozark\b|peaky\s*blinders|lupin\b|the\s*sandman|ataturk\s*1881|er[şs]an\s*kuneri|k[üu]bra|zeytin\s*a[ğg]ac[ıi]|terzi|kul[üu]p|şahmaran|sahmaran|bir\s*başkad[ıi]r|kimler\s*geldi\s*kimler\s*geçti|mezarl[ıi]k|ka[ğg][ıi]ttan\s*hayatlar|kagittan\s*hayatlar|yar[ıi]na\s*tek\s*bilet|azizler\b|beni\s*[çc]ok\s*sev|ge[çc]en\s*yaz|a[şs]k[ıi]n\s*k[ıi]yameti|a[şs][ıi]klar\s*bayram[ıi]|babam[ıi]n\s*keman[ıi]|[öo]zel\s*ders|yolun\s*a[çc][ıi]k\s*olsun|sen\s*hi[çc]\s*ate[şs]\s*b[oö]ce[ğg]i/i.test(
        combined
      ))
  ) {
    return "Netflix";
  }
  if (
    /\btod\b|todtv|tod\s*\/\s*bein|digiturk|bein\s*(connect|sports|movies|series|originals)?|beinconnect|\/platform\/tod/i.test(combined) ||
    (!isNonVodChannel && /mobland|\bsorgu\b|hayaller\s*ve\s*hayatlar|var\s*bunlar|erkek\s*sever|a[şs]k\s*kumard[ıi]r|zaman\s*a[şs][ıi]m[ıi]|[çc]i[çc]ek[çc]i\s*k[ıi]z/i.test(combined))
  ) {
    return "TOD / beIN";
  }
  if (/d-smart|dsmart|dsmartgo|\/platform\/d-smart|d-smart\s*go|moviesmart|dizismart|spor\s*smart/i.test(combined)) {
    return "D-Smart Go";
  }
  if (
    /disney\s*\+|disneyplus|\/platform\/disney|\/disney\//i.test(combined) ||
    (!isNonVodChannel &&
      /the\s*mandalorian|mandalorian|andor\b|obi-?wan|ahsoka|the\s*bear|shogun|shōgun|loki\b|moon\s*knight|wandavision|tantara\b|kaçış|kacis|aktris|dünyayla\s*benim\s*aramda|atatürk\s*1881|ben\s*gri|recep\s*ivedik\s*7|alice\s*m[üu]zikali/i.test(
        combined
      ))
  ) {
    return "Disney+";
  }
  if (
    /prime\s*video|amazon\s*prime|\/platform\/amazon-prime|\/prime-video\//i.test(combined) ||
    (!isNonVodChannel &&
      /rings\s*of\s*power|güç\s*yüzükleri|blade\s*runner\s*2099|off\s*campus|reacher\b|the\s*boys|fallout\b|jack\s*ryan|invincible|mr\.?\s*&\s*mrs\.?\s*smith|gen\s*v|bihter|rüyanda\s*görürsün|aşk\s*mevsimi|di[ğg]er\s*zoey/i.test(
        combined
      ))
  ) {
    return "Prime Video";
  }
  if (
    /\bhbo\b|hbo\s*max|\bmax\s+orijinal|\/platform\/hbo/i.test(combined) ||
    (!isNonVodChannel &&
      /house\s*of\s*the\s*dragon|the\s*last\s*of\s*us|euphoria|the\s*penguin|succession|white\s*lotus|true\s*detective|game\s*of\s*thrones|chernobyl|jasmine\s*\(?2025\)?\s*hbo/i.test(
        combined
      ))
  ) {
    return "Max / HBO";
  }
  if (
    /\bgain\b|gain\.tv|\/platform\/gain/i.test(combined) ||
    (!isNonVodChannel &&
      /mahsun\s*j\b|ayak\s*işleri|ayak\s*isleri|şahsiyet\s*2|sahsiyet|ru\b.*gain|10\s*bin\s*ad[ıi]m|do[ğg]u\s+(?:\d+\.?\s*sezon|gain|demirkol|\(202)|mevzular\s*a[çc][ıi]k\s*mikrofon|hezeyanlar/i.test(
        combined
      ))
  ) {
    return "Gain";
  }
  if (
    /blutv|\/platform\/blutv|\/blutv\//i.test(combined) ||
    (!isNonVodChannel &&
      /prens\b|magarsus|sayg[ıi]\b|yeşilçam\s*2021|bozk[ıi]r|ilk\s*ve\s*son|çekiç\s*ve\s*gül|behzat\s*ç|sıfır\s*bir|soka[ğg][ıi]n\s*çocuklar[ıi]/i.test(
        combined
      ))
  ) {
    return "BluTV";
  }
  if (
    /exxen|\/platform\/exxen|\/exxen\//i.test(combined) ||
    (!isNonVodChannel &&
      /\bgibi\b|leyla\s*ile\s*mecnun\s*\(?202|konu[şs]anlar|sadece\s*arkada[şs][ıi]z|tolgshow\s*filtresiz|vahşi\s*şeyler|ola[ğg]an\s*şüpheliler|hükümsüz|ilginç\s*baz[ıi]\s*olaylar/i.test(
        combined
      ))
  ) {
    return "Exxen";
  }
  if (
    /apple\s*tv\s*\+|appletv|\/platform\/apple-tv/i.test(combined) ||
    (!isNonVodChannel &&
      /severance|silo\b|ted\s*lasso|bad\s*monkey|\bstick\b.*\b(?:sezon|bolum|bölüm)|foundation\b|for\s*all\s*mankind|the\s*morning\s*show|presumed\s*innocent|slow\s*horses|dark\s*matter|monarch|hijack\b|shrinking|pachinko|masters\s*of\s*the\s*air|killers\s*of\s*the\s*flower\s*moon|napoleon|your\s*friends\s*(?:&|and)\s*neighbors|the\s*studio\b/i.test(
        combined
      ))
  ) {
    return "Apple TV+";
  }
  if (
    !isLatinOrForeignLiveTvFalsePositive &&
    (/tvplus\.com\.tr|turkcell\s*tv\s*\+|\/platform\/tv-plus|tv\+\s*orijinal/i.test(combined) ||
      (/turkcell/i.test(combined) && /\btv\s*\+/i.test(combined)))
  ) {
    return "Turkcell TV+";
  }
  if (/puhutv|\/platform\/puhutv|fi\b.*puhu|dip\b.*puhu/i.test(combined)) {
    return "PuhuTV";
  }
  if (
    /\btabii\b|tabii\.com|\/platform\/tabii/i.test(combined) ||
    (!isNonVodChannel &&
      /gassal|mevlana\s*celaleddin|hür\b|kızılelma:\s*bir\s*fetih|altay\b.*tabii|modern\s*doğu\s*masalları|dayı\s*şov/i.test(
        combined
      ))
  ) {
    return "Tabii";
  }
  if (/\b(trt\s*1|atv|kanal\s*d|show\s*tv|star\s*tv|now\s*tv|tv8|ddizi|trtizle)\b/i.test(combined)) {
    return "Ulusal TV";
  }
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
  if (type === "movie") {
    const portalText = `${item.source || ""} ${item.source_website || ""}`;
    if (MULTI_REGION_PORTAL_PATTERN.test(portalText)) return "yabanci";
  }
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
    /türkçe\s*dublaj|turkce\s*dublaj|tr[-\s_]*dublaj|dublaj[-\s_]*(?:izle|hd)|\bdublaj\b|turkce-dublaj|tur~audio|"language"\s*:\s*"(?:tr|tur|trk)"|"name"\s*:\s*"(?:türkçe|turkce|turkish)"/i.test(
      combined
    )
  ) {
    return "dublaj";
  }
  if (
    /türkçe\s*altyaz[ıi]l[ıi]|turkce\s*altyaz[ıi]l[ıi]|tr[-\s_]*altyaz[ıi]|altyaz[ıi]l[ıi][-\s_]*(?:izle|hd)|\baltyaz[ıi]l[ıi]?\b|turkce-altyazi|altyazi|eng~audio|\bsubtitles?\b.*\b(tr|tur|türkçe)\b/i.test(
      combined
    )
  ) {
    return "altyazili";
  }

  const isTurkish =
    isTurkishCinemaMovie({ title, category, source, source_website: sourceWebsite, stream_url: streamUrl, type: "movie" }) ||
    /yerli\s*dizi|yerli\s*film|türk\s*dizisi|yeşilçam|yesilcam|trdiziizle|ddizi|puhutv|kanald|showtv|startv|trt1|trtizle|atv\.com\.tr|tv8\.com\.tr|nowtv|teşkilat|teskilat|masterchef|survivor\s*20|kızılcık|kuruluş|eşref\s*rüya|uzak\s*şehir|sahipsizler|gönül\s*dağı|kızıl\s*goncalar|masumlar\s*apartmanı|recep\s*ivedik|deniz\s*yıldızı|sevdan\s*bir\s*ateş|muhtemel\s*aşk/i.test(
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
    OR lower(title) LIKE '%apartmanlar yarışıyor%'
    OR lower(title) LIKE '%apartmanlar yarisiyor%'
    OR lower(title) LIKE '%lezzet düşkünleri%'
    OR lower(title) LIKE '%lezzet duskunler%'
    OR lower(title) LIKE '%temizlik benim işim%'
    OR lower(title) LIKE '%temizlik benim isim%'
    OR lower(title) LIKE '%eser yenenler%'
    OR lower(title) LIKE '%program izle%'
    OR lower(title) LIKE '%programı izle%'
  )
`;

export const PURE_TV_PROGRAMS_SQL_CONDITION = `
  status = 'active'
  AND (${TV_PROGRAM_SQL_CONDITION})
  AND NOT (${PURE_NEWS_SQL_CONDITION.replace(/status = 'active'\s+AND/i, "")})
  AND lower(coalesce(source_website, '')) NOT IN (
    'https://www.kanald.com.tr/', 'https://www.kanald.com.tr',
    'http://www.kanald.com.tr/', 'http://www.kanald.com.tr',
    'https://www.kanald.com.tr/anasayfa', 'https://kanald.com.tr/'
  )
  AND lower(trim(title)) NOT IN ('kanal d', 'kanal d - anasayfa', 'kanal d anasayfa', 'bilinmeyen')
  AND lower(coalesce(resolution, '')) NOT IN ('608x1080', '720x1280', '406x720', '576x1024', '480x854', '360x640', '540x960', '1080x1920')
  AND lower(stream_url) NOT LIKE '%608x1080%'
  AND lower(stream_url) NOT LIKE '%720x1280%'
  AND lower(stream_url) NOT LIKE '%406x720%'
  AND lower(stream_url) NOT LIKE '%576x1024%'
  AND lower(stream_url) NOT LIKE '%tntkisa%'
  AND lower(stream_url) NOT LIKE '%manset%'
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
  AND lower(coalesce(source_website, '')) NOT IN (
    'https://www.kanald.com.tr/', 'https://www.kanald.com.tr',
    'http://www.kanald.com.tr/', 'http://www.kanald.com.tr',
    'https://www.kanald.com.tr/anasayfa', 'https://kanald.com.tr/'
  )
  AND lower(trim(title)) NOT IN ('kanal d', 'kanal d - anasayfa', 'kanal d anasayfa', 'bilinmeyen')
  AND lower(coalesce(resolution, '')) NOT IN ('608x1080', '720x1280', '406x720', '576x1024', '480x854', '360x640', '540x960', '1080x1920')
  AND lower(stream_url) NOT LIKE '%608x1080%'
  AND lower(stream_url) NOT LIKE '%720x1280%'
  AND lower(stream_url) NOT LIKE '%406x720%'
  AND lower(stream_url) NOT LIKE '%576x1024%'
  AND lower(stream_url) NOT LIKE '%480x854%'
  AND lower(stream_url) NOT LIKE '%360x640%'
  AND lower(stream_url) NOT LIKE '%540x960%'
  AND lower(stream_url) NOT LIKE '%1080x1920%'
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
    OR lower(title) LIKE '%manşet%' OR lower(title) LIKE '%manset%'
    OR lower(stream_url) LIKE '%fragman%' OR lower(stream_url) LIKE '%short%' OR lower(stream_url) LIKE '%kisa%'
    OR lower(stream_url) LIKE '%preview%' OR lower(stream_url) LIKE '%trailer%' OR lower(stream_url) LIKE '%teaser%'
    OR lower(stream_url) LIKE '%ozet%' OR lower(stream_url) LIKE '%promo%' OR lower(stream_url) LIKE '%tntkisa%'
    OR lower(stream_url) LIKE '%manset%'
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
      AND (release_year IS NULL OR release_year <= 1990)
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
    OR lower(title) LIKE '%siccin%'
    OR lower(title) LIKE '%dabbe%'
    OR lower(title) LIKE '%kutsal damacana%'
    OR lower(title) LIKE '%aile arasında%'
    OR lower(title) LIKE '%ölümlü dünya%'
    OR lower(title) LIKE '%eyvah eyvah%'
    OR lower(title) LIKE '%düğün dernek%'
    OR lower(title) LIKE '%deliha%'
    OR lower(title) LIKE '%lohusa%'
    OR lower(title) LIKE '%son yemek%'
    OR lower(title) LIKE '%çatlı%'
    OR lower(title) LIKE '%şeytan çocuk%'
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
