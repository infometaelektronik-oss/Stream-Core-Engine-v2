// Modular classifier and SQL predicates separating:
// 1) Pure VOD vs Live TV broadcast channels (iptv-org, .m3u, Pluto/Xumo/FilmBox/GEM/audio-only chunks)
// 2) Turkish Cinema sub-groups: "yesilcam" (Yeşilçam Filmleri) vs "turk_sinema" (Türk Sinema Filmleri)

export type CinemaSubGroup = "yesilcam" | "turk_sinema" | "other";

export interface StreamClassifyInput {
  title?: string | null;
  category?: string | null;
  type?: string | null;
  geo_country?: string | null;
  source?: string | null;
  source_website?: string | null;
  stream_url?: string | null;
  quality_tier?: string | null;
}

const YESILCAM_PATTERN =
  /yeşilçam|yesilcam|kemal sunal|cüneyt arkın|cuneyt arkin|türkan şoray|turkan soray|kadir inanır|kadir inanir|tarık akan|tarik akan|hülya koçyiğit|hulya kocyigit|orhan gencebay|fikret hakan|müjdat gezen|mujdat gezen|kartal tibet|sadri alışık|sadri alisik|münir özkul|munir ozkul|adile naşit|adile nasit|ayhan ışık|ayhan isik|ediz hun|fatma girik|filiz akın|filiz akin|ferdi tayfur|ilyas salman|şabanoğlu|sabanoglu|süt kardeşler|sut kardesler|tosun paşa|tosun pasa|sahte kabadayı|sahte kabadayi|zübük|zubuk|davaro|yüz numaralı adam|yuz numarali adam|inek şaban|inek saban|korkusuz korkak|çiçek abbas|cicek abbas|kanlı nigar|kanli nigar|selvi boylum|ali baba ve kırk haramiler|ali baba ve kirk haramiler|çöpçüler kralı|kibar feyzo|kapıcılar kralı|sakar şakir|vahşi kan|vahsi kan|bir araya gelemeyiz|sayılı kabadayılar|sayili kabadayilar|aman ne gırgır|aman ne girgir|iyi aile çocuğu|iyi aile cocugu|hababam sınıfı s[ıi]n[ıi]fta kald[ıi]|hababam sınıfı uyan[ıi]yor|hababam sınıfı tatilde|hababam sınıfı dokuz doğuruyor|hababam sınıfı güle güle|hababam sınıfı \(197\d\)|^hababam sınıfı$/i;

const YESILCAM_ERA_YEAR_PATTERN = /\b(195\d|196\d|197\d|198\d)\b/;

const MODERN_REMAKE_EXCLUSION_PATTERN =
  /\b(199\d|200\d|201\d|202\d)\b|hababam sınıfı askerde|hababam sınıfı üç buçuk|hababam sınıfı yaz oyunları|\bkabadayı\b|\bfetih 1453\b|\bgemide\b|\beşkıya\b|\beskiya\b|\bamerikalı\b|\bamerikali\b|\bgecem gündüzüm\b|\bnefes\b|\bbir tat bir doku\b|\bdağ 2\b|\bbabam ve oğlum\b|\bmüslüm\b|\bcep herkülü\b/i;

const TURKISH_CINEMA_HINT_PATTERN =
  /türk sineması|turk sinemasi|türk filmi|turk filmi|yerli film|arşiv sinema|arsiv sinema|hd film cehennemi|gemide|amerikalı|amerikali|gecem gündüzüm|eşkıya|eskiya|kabadayı|kabadayi|fetih 1453|nefes:? vatan|bir tat bir doku|cem yılmaz|cem yilmaz|şener şen|sener sen|erkan can|hababam sınıfı|babam ve oğlum|dağ 2|müslüm|cep herkülü|g\.o\.r\.a|a\.r\.o\.g|yahşi batı|yahsi bati|recep ivedik|kolpaçino|kolpacino|çakallarla dans|organize işler|vizontele|mucize|ayla\b|bergen\b|lohusa\b|ıssız adam|issiz adam|kış uykusu|ahlat ağacı|kurtlar vadisi|behzat ç/i;

const WORLD_CLASSICS_PATTERN =
  /dünya klasikleri|dunya klasikleri|where the sidewalk ends|the stranger|orson welles|oppenheimer|interstellar|inception|dark knight|gladyatör|matrix|odyssey|resident evil|dune/i;

export function isLiveTvBroadcastItem(item: StreamClassifyInput): boolean {
  const type = (item.type || "").toLowerCase();
  const cat = (item.category || "").toLowerCase();
  const title = (item.title || "").toLowerCase();
  const src = (item.source || "").toLowerCase();
  const site = (item.source_website || "").toLowerCase();
  const url = (item.stream_url || "").toLowerCase();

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
  if (isLiveTvBroadcastItem(item)) return false;
  if (item.type && item.type !== "movie") return false;

  const title = item.title || "";
  const cat = item.category || "";
  const combined = `${title} ${cat}`;

  if (WORLD_CLASSICS_PATTERN.test(combined)) return false;
  // Modern movies (1990+) belong strictly to Türk Sinema Filmleri, never Yeşilçam
  if (MODERN_REMAKE_EXCLUSION_PATTERN.test(title) || /türk sineması|turk sinemasi/i.test(cat)) {
    return false;
  }
  if (/yeşilçam|yesilcam/i.test(cat)) return true;
  if (YESILCAM_PATTERN.test(combined)) return true;
  if (YESILCAM_ERA_YEAR_PATTERN.test(title) && (item.geo_country === "TR" || /yerli film|arşiv sinema/i.test(`${cat} ${item.source || ""}`))) {
    return true;
  }
  return false;
}

const MULTI_REGION_PORTAL_PATTERN =
  /infilmizle|fullhdfilmizlesene|filmmakinesi|filmcehennemi|dizipal/i;

export function isTurkishCinemaMovie(item: StreamClassifyInput): boolean {
  if (isLiveTvBroadcastItem(item)) return false;
  if (item.type && item.type !== "movie") return false;
  if (isYesilcamMovie(item)) return true;

  const title = item.title || "";
  const cat = item.category || "";
  const src = item.source || "";
  const site = item.source_website || "";
  const combined = `${title} ${cat} ${src}`;

  if (WORLD_CLASSICS_PATTERN.test(combined)) return false;
  if (/türk sineması|turk sinemasi|yerli film/i.test(cat)) return true;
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

// Strict SQL condition shared across VOD queries so Live TV channels, audio-only segments,
// HTML wrappers, and trailers never leak into Film & Dizi or Türk Sineması.
export const PURE_VOD_SQL_CONDITION = `
  status = 'active'
  AND type IN ('movie', 'series')
  AND lower(coalesce(quality_tier, '')) != 'audio'
  AND lower(coalesce(category, '')) NOT IN (
    'sinema kanalları', 'dizi kanalları', 'canlı tv', 'canli tv',
    'ulusal', 'haber', 'spor', 'yerel', 'dini', 'müzik', 'movies;religious'
  )
  AND lower(coalesce(source, '')) NOT LIKE '%iptv%'
  AND lower(coalesce(source, '')) NOT LIKE '%vavtv%'
  AND lower(coalesce(source_website, '')) NOT LIKE '%iptv-org%'
  AND lower(coalesce(source_website, '')) NOT LIKE '%.m3u%'
  AND lower(title) NOT LIKE '%canlı%'
  AND lower(title) NOT LIKE '%canli%'
  AND lower(title) NOT LIKE '%players system%'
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
    OR (lower(title) LIKE '% tv' AND lower(title) NOT LIKE '%bölüm%')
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
  AND (
    lower(coalesce(category, '')) LIKE '%yeşilçam%'
    OR lower(coalesce(category, '')) LIKE '%yesilcam%'
    OR coalesce(category, '') LIKE '%YEŞİLÇAM%'
    OR (
      lower(coalesce(category, '')) NOT LIKE '%türk sineması%'
      AND lower(coalesce(category, '')) NOT LIKE '%turk sinemasi%'
      AND coalesce(category, '') NOT LIKE '%TÜRK SİNEMASI%'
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
  AND (
    lower(coalesce(category, '')) LIKE '%türk sineması%'
    OR lower(coalesce(category, '')) LIKE '%turk sinemasi%'
    OR coalesce(category, '') LIKE '%TÜRK SİNEMASI%'
    OR lower(coalesce(category, '')) LIKE '%yerli film%'
    OR coalesce(category, '') LIKE '%YERLİ FİLM%'
    OR lower(coalesce(source_website, '')) LIKE '%yerli-film%'
    OR lower(coalesce(source_website, '')) LIKE '%turk-film%'
    OR (
      upper(coalesce(geo_country, '')) = 'TR'
      AND lower(coalesce(source, '')) NOT LIKE '%iptv%'
      AND lower(coalesce(source, '')) NOT LIKE '%infilmizle%'
      AND lower(coalesce(source, '')) NOT LIKE '%fullhdfilmizlesene%'
      AND lower(coalesce(source, '')) NOT LIKE '%filmmakinesi%'
      AND lower(coalesce(source, '')) NOT LIKE '%filmcehennemi%'
      AND lower(coalesce(source, '')) NOT LIKE '%dizipal%'
    )
  )
`;
