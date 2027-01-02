/**
 * Shared country-based taxonomy and helpers for "Yabancı Kanallar" (World Live TV).
 * Keeps foreign channels strictly isolated from Turkish national Live TV with
 * country sub-categories and genre filters (Spor, Haber, Sinema, Belgesel, etc.).
 */

export interface CountryMeta {
  code: string;
  name: string;
  flag: string;
  region: string;
}

export const COUNTRY_META: Record<string, CountryMeta> = {
  US: { code: "US", name: "ABD", flag: "🇺🇸", region: "Amerika" },
  GB: { code: "UK", name: "İngiltere", flag: "🇬🇧", region: "Avrupa" },
  UK: { code: "UK", name: "İngiltere", flag: "🇬🇧", region: "Avrupa" },
  DE: { code: "DE", name: "Almanya", flag: "🇩🇪", region: "Avrupa" },
  FR: { code: "FR", name: "Fransa", flag: "🇫🇷", region: "Avrupa" },
  IT: { code: "IT", name: "İtalya", flag: "🇮🇹", region: "Avrupa" },
  ES: { code: "ES", name: "İspanya", flag: "🇪🇸", region: "Avrupa" },
  NL: { code: "NL", name: "Hollanda", flag: "🇳🇱", region: "Avrupa" },
  BE: { code: "BE", name: "Belçika", flag: "🇧🇪", region: "Avrupa" },
  PT: { code: "PT", name: "Portekiz", flag: "🇵🇹", region: "Avrupa" },
  AT: { code: "AT", name: "Avusturya", flag: "🇦🇹", region: "Avrupa" },
  CH: { code: "CH", name: "İsviçre", flag: "🇨🇭", region: "Avrupa" },
  SE: { code: "SE", name: "İsveç", flag: "🇸🇪", region: "Avrupa" },
  NO: { code: "NO", name: "Norveç", flag: "🇳🇴", region: "Avrupa" },
  DK: { code: "DK", name: "Danimarka", flag: "🇩🇰", region: "Avrupa" },
  FI: { code: "FI", name: "Finlandiya", flag: "🇫🇮", region: "Avrupa" },
  IE: { code: "IE", name: "İrlanda", flag: "🇮🇪", region: "Avrupa" },
  PL: { code: "PL", name: "Polonya", flag: "🇵🇱", region: "Avrupa" },
  RO: { code: "RO", name: "Romanya", flag: "🇷🇴", region: "Avrupa" },
  HU: { code: "HU", name: "Macaristan", flag: "🇭🇺", region: "Avrupa" },
  CZ: { code: "CZ", name: "Çekya", flag: "🇨🇿", region: "Avrupa" },
  SK: { code: "SK", name: "Slovakya", flag: "🇸🇰", region: "Avrupa" },
  BG: { code: "BG", name: "Bulgaristan", flag: "🇧🇬", region: "Avrupa" },
  GR: { code: "GR", name: "Yunanistan", flag: "🇬🇷", region: "Avrupa" },
  UA: { code: "UA", name: "Ukrayna", flag: "🇺🇦", region: "Avrupa" },
  MK: { code: "MK", name: "Kuzey Makedonya", flag: "🇲🇰", region: "Avrupa" },
  RS: { code: "RS", name: "Sırbistan", flag: "🇷🇸", region: "Avrupa" },
  HR: { code: "HR", name: "Hırvatistan", flag: "🇭🇷", region: "Avrupa" },
  BA: { code: "BA", name: "Bosna-Hersek", flag: "🇧🇦", region: "Avrupa" },
  AL: { code: "AL", name: "Arnavutluk", flag: "🇦🇱", region: "Avrupa" },
  MD: { code: "MD", name: "Moldova", flag: "🇲🇩", region: "Avrupa" },
  RU: { code: "RU", name: "Rusya", flag: "🇷🇺", region: "Avrasya" },
  AZ: { code: "AZ", name: "Azerbaycan", flag: "🇦🇿", region: "Avrasya" },
  KZ: { code: "KZ", name: "Kazakistan", flag: "🇰🇿", region: "Avrasya" },
  UZ: { code: "UZ", name: "Özbekistan", flag: "🇺🇿", region: "Avrasya" },
  GE: { code: "GE", name: "Gürcistan", flag: "🇬🇪", region: "Avrasya" },
  AM: { code: "AM", name: "Ermenistan", flag: "🇦🇲", region: "Avrasya" },
  BY: { code: "BY", name: "Belarus", flag: "🇧🇾", region: "Avrasya" },
  CA: { code: "CA", name: "Kanada", flag: "🇨🇦", region: "Amerika" },
  MX: { code: "MX", name: "Meksika", flag: "🇲🇽", region: "Amerika" },
  BR: { code: "BR", name: "Brezilya", flag: "🇧🇷", region: "Amerika" },
  AR: { code: "AR", name: "Arjantin", flag: "🇦🇷", region: "Amerika" },
  CL: { code: "CL", name: "Şili", flag: "🇨🇱", region: "Amerika" },
  PE: { code: "PE", name: "Peru", flag: "🇵🇪", region: "Amerika" },
  CO: { code: "CO", name: "Kolombiya", flag: "🇨🇴", region: "Amerika" },
  EC: { code: "EC", name: "Ekvador", flag: "🇪🇨", region: "Amerika" },
  VE: { code: "VE", name: "Venezuela", flag: "🇻🇪", region: "Amerika" },
  BO: { code: "BO", name: "Bolivya", flag: "🇧🇴", region: "Amerika" },
  PY: { code: "PY", name: "Paraguay", flag: "🇵🇾", region: "Amerika" },
  UY: { code: "UY", name: "Uruguay", flag: "🇺🇾", region: "Amerika" },
  DO: { code: "DO", name: "Dominik Cum.", flag: "🇩🇴", region: "Amerika" },
  CR: { code: "CR", name: "Kosta Rika", flag: "🇨🇷", region: "Amerika" },
  GT: { code: "GT", name: "Guatemala", flag: "🇬🇹", region: "Amerika" },
  HN: { code: "HN", name: "Honduras", flag: "🇭🇳", region: "Amerika" },
  PA: { code: "PA", name: "Panama", flag: "🇵🇦", region: "Amerika" },
  CU: { code: "CU", name: "Küba", flag: "🇨🇺", region: "Amerika" },
  IN: { code: "IN", name: "Hindistan", flag: "🇮🇳", region: "Asya" },
  PK: { code: "PK", name: "Pakistan", flag: "🇵🇰", region: "Asya" },
  BD: { code: "BD", name: "Bangladeş", flag: "🇧🇩", region: "Asya" },
  LK: { code: "LK", name: "Sri Lanka", flag: "🇱🇰", region: "Asya" },
  ID: { code: "ID", name: "Endonezya", flag: "🇮🇩", region: "Asya" },
  VN: { code: "VN", name: "Vietnam", flag: "🇻🇳", region: "Asya" },
  TH: { code: "TH", name: "Tayland", flag: "🇹🇭", region: "Asya" },
  PH: { code: "PH", name: "Filipinler", flag: "🇵🇭", region: "Asya" },
  MY: { code: "MY", name: "Malezya", flag: "🇲🇾", region: "Asya" },
  SG: { code: "SG", name: "Singapur", flag: "🇸🇬", region: "Asya" },
  CN: { code: "CN", name: "Çin", flag: "🇨🇳", region: "Asya" },
  TW: { code: "TW", name: "Tayvan", flag: "🇹🇼", region: "Asya" },
  HK: { code: "HK", name: "Hong Kong", flag: "🇭🇰", region: "Asya" },
  JP: { code: "JP", name: "Japonya", flag: "🇯🇵", region: "Asya" },
  KR: { code: "KR", name: "Güney Kore", flag: "🇰🇷", region: "Asya" },
  MN: { code: "MN", name: "Moğolistan", flag: "🇲🇳", region: "Asya" },
  AE: { code: "AE", name: "BAE", flag: "🇦🇪", region: "Orta Doğu & Afrika" },
  SA: { code: "SA", name: "Suudi Arabistan", flag: "🇸🇦", region: "Orta Doğu & Afrika" },
  QA: { code: "QA", name: "Katar", flag: "🇶🇦", region: "Orta Doğu & Afrika" },
  EG: { code: "EG", name: "Mısır", flag: "🇪🇬", region: "Orta Doğu & Afrika" },
  MA: { code: "MA", name: "Fas", flag: "🇲🇦", region: "Orta Doğu & Afrika" },
  TN: { code: "TN", name: "Tunus", flag: "🇹🇳", region: "Orta Doğu & Afrika" },
  DZ: { code: "DZ", name: "Cezayir", flag: "🇩🇿", region: "Orta Doğu & Afrika" },
  IQ: { code: "IQ", name: "Irak", flag: "🇮🇶", region: "Orta Doğu & Afrika" },
  IR: { code: "IR", name: "İran", flag: "🇮🇷", region: "Orta Doğu & Afrika" },
  IL: { code: "IL", name: "İsrail", flag: "🇮🇱", region: "Orta Doğu & Afrika" },
  LB: { code: "LB", name: "Lübnan", flag: "🇱🇧", region: "Orta Doğu & Afrika" },
  JO: { code: "JO", name: "Ürdün", flag: "🇯🇴", region: "Orta Doğu & Afrika" },
  GH: { code: "GH", name: "Gana", flag: "🇬🇭", region: "Orta Doğu & Afrika" },
  NG: { code: "NG", name: "Nijerya", flag: "🇳🇬", region: "Orta Doğu & Afrika" },
  ZA: { code: "ZA", name: "Güney Afrika", flag: "🇿🇦", region: "Orta Doğu & Afrika" },
  KE: { code: "KE", name: "Kenya", flag: "🇰🇪", region: "Orta Doğu & Afrika" },
  AU: { code: "AU", name: "Avustralya", flag: "🇦🇺", region: "Okyanusya" },
  NZ: { code: "NZ", name: "Yeni Zelanda", flag: "🇳🇿", region: "Okyanusya" },
  INT: { code: "INT", name: "Uluslararası", flag: "🌍", region: "Küresel" },
};

export const FOREIGN_GENRES = [
  "Spor",
  "Haber",
  "Sinema Kanalları",
  "Dizi Kanalları",
  "Belgesel",
  "Çocuk",
  "Müzik",
  "Eğlence",
  "Kültür",
  "Dini",
  "Ulusal",
  "Diğer",
] as const;

/**
 * Normalizes ISO country codes (e.g. GB -> UK) for consistent sub-category grouping.
 */
export function normalizeGeoCountryCode(raw?: string | null): string {
  const code = String(raw || "").trim().toUpperCase();
  if (!code || code === "UNKNOWN" || code === "NONE" || code === "NULL") return "";
  if (code === "GB") return "UK";
  return code;
}

export function getCountryMeta(rawCode?: string | null): CountryMeta {
  const code = normalizeGeoCountryCode(rawCode) || "INT";
  const found = COUNTRY_META[code];
  if (found) return found;
  return {
    code,
    name: code,
    flag: "🌐",
    region: "Diğer",
  };
}

/**
 * Normalizes raw category strings into canonical Turkish genre names so
 * foreign country sub-categories stay clean and never overlap.
 */
export function normalizeForeignGenre(rawCategory?: string | null, title?: string | null): string {
  const c = String(rawCategory || "").trim().toLocaleLowerCase("tr-TR");
  const t = String(title || "").trim().toLocaleLowerCase("tr-TR");
  const hay = `${c} ${t}`;

  if (/\b(?:spor|sport|sports|futbol|soccer|nba|nfl|ufc|espn|fox sports|bein|eurosport|fight|racing|golf|tennis)\b/i.test(c) || /\b(?:espn|fox sports|eurosport|sky sports|bein sport|dazn|sport\s*tv)\b/i.test(t)) {
    return "Spor";
  }
  if (/\b(?:haber|news|noticias|actualit|info|cnn|bbc|dw|france ?24|euronews|al jazeera|nhk world|cgtn)\b/i.test(hay)) {
    return "Haber";
  }
  if (/\b(?:sinema|film|movie|cinema|cine|kino|hbo|starz|showtime|filmbox)\b/i.test(c)) {
    return "Sinema Kanalları";
  }
  if (/\b(?:dizi|series|drama|novela|telenovela|sitcom)\b/i.test(c)) {
    return "Dizi Kanalları";
  }
  if (/\b(?:belgesel|doc|documentary|history|discovery|nat geo|nature|science|wildlife|animal planet)\b/i.test(c)) {
    return "Belgesel";
  }
  if (/\b(?:çocuk|cocuk|kids|cartoon|anime|nick|disney|junior|boomer|family)\b/i.test(c)) {
    return "Çocuk";
  }
  if (/\b(?:müzik|muzik|music|mtv|vh1|trace|radio tv|rock|pop|jazz|hits)\b/i.test(c)) {
    return "Müzik";
  }
  if (/\b(?:eğlence|eglence|entertainment|comedy|lifestyle|food|travel|reality|hgtv|tlc)\b/i.test(c)) {
    return "Eğlence";
  }
  if (/\b(?:kültür|kultur|culture|arte|education|eğitim|egitim|art)\b/i.test(c)) {
    return "Kültür";
  }
  if (/\b(?:dini|religion|religious|islamic|christian|catholic|gospel|church|quran)\b/i.test(c)) {
    return "Dini";
  }
  if (/\b(?:ulusal|general|genel|public|national|tv)\b/i.test(c)) {
    return "Ulusal";
  }
  return "Diğer";
}

/**
 * SQL condition matching ONLY foreign/world live TV channels.
 * Strictly disjoint from Turkish Live TV (geo_country = 'TR').
 */
export const FOREIGN_LIVE_SQL_CONDITION = `status = 'active' AND type = 'live_tv' AND upper(trim(coalesce(geo_country, ''))) NOT IN ('', 'TR', 'UNKNOWN')`;
