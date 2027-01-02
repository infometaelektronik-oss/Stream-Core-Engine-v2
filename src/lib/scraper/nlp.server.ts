// AI-assisted content categorization, normalization & autonomous query generation using NVIDIA NIM exclusively
import {
  NVIDIA_PRIMARY_MODEL,
  getNvidiaNimStatus,
  isNvidiaConfigured,
  isNvidiaCoolingDown,
  nvidiaNimChatJson,
} from "./nvidia-nim.server";

export const GEMINI_MODEL = NVIDIA_PRIMARY_MODEL;

export interface StreamResolutionResult {
  title: string;
  type: "live_tv" | "movie" | "series" | "radio";
  category: string;
  quality: string;
  geo_country?: string | null;
  isTurkish?: boolean;
  confidence: number;
  reasoning?: string;
}

export interface AiEngineStatus {
  provider: string;
  model: string;
  configured: boolean;
  thinkingLevel: string;
  capabilities: string[];
  message: string;
  rateBudget?: {
    limitPerMin: number;
    safeLimitPerMin: number;
    usedLastMin: number;
    remainingThisMin: number;
  };
  activeModelCount?: number;
}

export function getAiEngineStatus(): AiEngineStatus {
  const status = getNvidiaNimStatus();
  return {
    provider: "NVIDIA NIM (integrate.api.nvidia.com)",
    model: status.model,
    configured: status.configured,
    thinkingLevel: `${status.rateBudget.remainingThisMin}/${status.rateBudget.limitPerMin} RPM`,
    rateBudget: status.rateBudget,
    activeModelCount: status.activeModelCount,
    capabilities: [
      "Tek AI Sağlayıcı: NVIDIA NIM (Ücretsiz 40 İstek/Dakika Limit Korumalı)",
      "Derin Keşif Lideri: Nemotron 3 Ultra 550B (Canlı TV · Film · Dizi 1→Son Bölüm)",
      "Nomos Sıfır-Silme Kalkanı: Otonom ajanlar hiçbir yayını silemez (yalnızca pasif/karantina)",
      "Üçlü NVIDIA NIM Model Konsorsiyumu & 12 Canlı Rol Sözleşmesi",
      "Otomatik Ayna Düzenleme, Ölü Akış Doğrulama ve Canlı/VOD Sınıflandırma",
    ],
    message: !status.configured
      ? "NVIDIA_API_KEY tanımlı değil. NVIDIA NIM yapay zekasını etkinleştirmek için Settings > Secrets paneline NVIDIA_API_KEY ekleyin."
      : status.coolingDown
      ? `NVIDIA NIM 40/dk hız sınırı koruması aktif (${status.cooldownRemainingSec} sn soğutma). Yerel kural motoru kesintisiz devam ediyor.`
      : `NVIDIA NIM aktif (${status.activeModelCount} model hazır · kalan bütçe: ${status.rateBudget.remainingThisMin}/${status.rateBudget.limitPerMin} istek/dk).`,
  };
}

const BLOCKED_GROUNDING_HOST_RE =
  /(archive\.org|github\.com|githubusercontent\.com|iptv-org|duckduckgo\.com|google\.com|youtube\.com|youtu\.be|facebook\.com|instagram\.com|twitter\.com|x\.com)/i;

/**
 * Suggests real Turkish VOD / Live TV portal URLs using NVIDIA NIM exclusively.
 */
export async function discoverTurkishUrlsWithGeminiGrounding(
  query: string,
  focus: "all" | "live_tv" | "movies" | "series" = "all"
): Promise<Array<{ url: string; title: string; source: string }>> {
  if (!isNvidiaConfigured() || isNvidiaCoolingDown().cooling) return [];

  const focusHint =
    focus === "live_tv"
      ? "Resmi Türk canlı TV yayın sayfaları (TRT, ATV, Show TV, Star TV, Kanal D, NOW, TV8)"
      : focus === "series"
      ? "Türk dizileri tam bölüm sayfaları (ddizi.tel, puhutv.com, trdiziizle.tv, kanald.com.tr, atv.com.tr)"
      : focus === "movies"
      ? "Güncel Türk sineması (1991-2026) ve Yeşilçam (1950-1990) tam film sayfaları (fullhdfilmizlesene, infilmizle, filmakinesi, hdfilmcehennemi)"
      : "Türkçe Canlı TV, yerli dizi tam bölümler ve Türk sinema filmleri (archive.org ve github hariç)";

  const res = await nvidiaNimChatJson<{ items?: Array<{ url?: string; title?: string }> }>({
    model: "nvidia/nemotron-3-ultra-550b-a55b",
    fallbackModels: ["moonshotai/kimi-k3.1-pro", "qwen/qwen4-35b-a3b"],
    systemPrompt:
      "Sen Core Stream Engine'in en güçlü Derin Keşif Ajanısın (Canlı TV, Film, Dizi). Herkese açık resmi yayıncı ve Türkçe portal URL'lerini eksiksiz tara. archive.org, github.com, iptv-org, fragman sitelerini KESİNLİKLE döndürme. Hiçbir silme eylemi önerme. JSON: {\"items\": [{\"url\": string, \"title\": string}]}",
    userPrompt: `Sorgu: ${query}\nOdak: ${focusHint}\nCanlı TV, uzun metraj film (Yeşilçam 1950-1989, Güncel Türk 1990-2026, Yabancı) ve dizi (1. bölümden son bölüme, 13 dijital platform dahil) için en fazla 15 farklı gerçek HTTPS portal veya yayıncı sayfası URL'si öner.`,
    maxTokens: 900,
    timeoutMs: 22_000,
  });

  const found = new Map<string, { url: string; title: string; source: string }>();
  for (const it of res?.data?.items || []) {
    const uri = String(it?.url || "").trim();
    if (/^https?:\/\//i.test(uri) && !BLOCKED_GROUNDING_HOST_RE.test(uri) && !found.has(uri)) {
      found.set(uri, {
        url: uri,
        title: String(it?.title || "NVIDIA NIM Keşfi").slice(0, 120),
        source: "nvidia_nim",
      });
    }
  }
  return Array.from(found.values()).slice(0, 15);
}

/**
 * Generates autonomous Turkish IPTV / Movie / Series discovery queries using NVIDIA NIM exclusively.
 */
export async function generateAutonomousDiscoveryQueries(opts: {
  existingQueries?: string[];
  focus?: "all" | "live_tv" | "movies" | "series";
  count?: number;
}): Promise<Array<{ engine: string; query: string; reasoning: string }>> {
  const count = Math.min(Math.max(opts.count || 10, 1), 15);
  const focus = opts.focus || "all";
  const recent = (opts.existingQueries || []).slice(-15);

  const prompt = `Sen Core Stream Engine otonom IPTV sisteminin en güçlü Derin Keşif Liderisin (Nemotron 3 Ultra 550B).
Görevin: DuckDuckGo, GitHub, archive.org veya iptv-org KULLANMADAN çalışacak ${count} adet yeni, benzersiz, maksimum kapsamlı keşif hedefi üretmek:
1. Türk Canlı TV (Ulusal, Haber, Spor, Belgesel, Yerel, Çocuk, Müzik — sadece TR)
2. Yabancı / Dünya Canlı TV ("world_live" motoru ile ülke ülke ayrılmış: US, UK, DE, FR, IT, ES, NL, RU, AZ, PL, RO, HU, GR, UA, IN, BR, MX, AR, PE, CL, JP, KR, CN, CA, AU, Arap Dünyası — Spor, Haber, Sinema, Dizi, Belgesel, Çocuk, Müzik, Eğlence, Kültür dahil TÜM türlerde; Türk kanallarıyla asla karıştırma)
3. Film (Yeşilçam 1950-1989, Güncel Türk Sineması 1990-2026, Yabancı FHD/4K)
4. Dizi (1. bölümden son bölüme tam sezon, 13 dijital platform: Netflix, Disney+, Prime Video, Max, Apple TV+, TOD/beIN, D-Smart Go, Turkcell TV+, BluTV, Gain, Exxen, PuhuTV, Tabii)

Odak Alanı: ${focus}
Mevcut Sorgular (bunları tekrarlama): ${JSON.stringify(recent)}

Sadece şu engine değerlerinden birini seç:
- "ddizi"
- "dizipal"
- "official_tr"
- "vod_portals"
- "cdn_scanner"
- "world_live"
- "nvidia_ai"

JSON döndür: {"queries": [{"engine": "...", "query": "...", "reasoning": "..."}]}`;

  const allowedEngines = new Set([
    "nvidia_ai",
    "gemini_ai",
    "ddizi",
    "dizipal",
    "official_tr",
    "vod_portals",
    "cdn_scanner",
    "world_live",
  ]);

  const normalizeItems = (
    items: Array<{ engine?: string; query?: string; reasoning?: string }>,
    defaultReason: string
  ) =>
    items
      .filter((item) => item && typeof item.query === "string" && item.query.trim().length > 2)
      .filter((item) => !/(archive\.org|github|iptv-org|duckduckgo|inurl:)/i.test(item.query!))
      .map((item) => ({
        engine: item.engine && allowedEngines.has(item.engine) ? item.engine : "vod_portals",
        query: item.query!.trim(),
        reasoning: item.reasoning || defaultReason,
      }));

  if (!isNvidiaConfigured()) {
    throw new Error("NVIDIA_API_KEY tanımlı değil. Settings > Secrets panelinden NVIDIA_API_KEY ekleyin.");
  }
  if (isNvidiaCoolingDown().cooling) {
    throw new Error("NVIDIA NIM 40/dk hız sınırı soğutmasında — birkaç saniye sonra tekrar deneyin.");
  }

  const res = await nvidiaNimChatJson<
    | Array<{ engine?: string; query?: string; reasoning?: string }>
    | { queries?: Array<{ engine?: string; query?: string; reasoning?: string }> }
  >({
    model: "nvidia/nemotron-3-ultra-550b-a55b",
    fallbackModels: ["moonshotai/kimi-k3.1-pro", "qwen/qwen4-35b-a3b"],
    systemPrompt: "Sen Derin Keşif ve Sorgu Planlayıcı Ajanısın. Hiçbir silme önerme. Sadece geçerli JSON döndür.",
    userPrompt: prompt,
    maxTokens: 1100,
    timeoutMs: 24_000,
  });

  if (!res) {
    throw new Error("NVIDIA NIM sorgu üretimi şu an yanıt vermedi (40/dk limit veya bağlantı hatası).");
  }

  const parsed = Array.isArray(res.data) ? res.data : res.data?.queries || [];
  return normalizeItems(parsed, `NVIDIA NIM (${res.model}) otonom önerisi`);
}

/**
 * Enhanced smart heuristic pattern resolver for Turkish and international channels/streams.
 * Resolves cryptic stream URLs, slugs, and "Bilinmeyen" titles for background workers.
 */
export function smartHeuristicResolve(stream: {
  title?: string;
  stream_url?: string;
  url?: string;
  source?: string;
  source_website?: string;
}): StreamResolutionResult {
  const url = (stream.stream_url || stream.url || "").toLowerCase();
  const sourceWeb = (stream.source_website || "").toLowerCase();
  const sourceHost = (stream.source || "").toLowerCase();
  const rawTitle = (stream.title || "").trim();
  const isUnknown =
    !rawTitle ||
    /^(bilinmeyen|unknown|untitled|stream|live|film|video|tv|channel|broadcast|isimsiz)$/i.test(rawTitle) ||
    rawTitle.startsWith("http://") ||
    rawTitle.startsWith("https://") ||
    rawTitle.includes(".m3u8");

  const isVodSourceContext =
    /kanaldvod\.duhnet\.tv|vmcdn\.ciner\.com\.tr|fastplay\.mom|hotstream\.club|vidmoly|setplay\.sbs/i.test(url) ||
    /\/(?:diziler|dizi|film|filmler|bolum|izle)\//i.test(sourceWeb) ||
    /ddizi|trdiziizle|dizipal|fullhdfilmizlesene|infilmizle|filmmakinesi|filmcehennemi|puhutv|tvplus/i.test(
      `${sourceWeb} ${sourceHost}`
    );
  const hasSeriesSignals =
    url.includes("/series/") ||
    /dizi|series|bölüm|bolum|sezon|tek\s*parça|tek\s*parca/i.test(`${rawTitle} ${sourceWeb}`) ||
    /kanaldvod\.duhnet\.tv/i.test(url) ||
    (/vmcdn\.ciner\.com\.tr/i.test(url) && !/canlı|canli/i.test(rawTitle));
  const hasMovieSignals =
    url.includes("/movie/") ||
    url.includes("/movies/") ||
    url.includes("cinema") ||
    /\/filmler\/|\/film\/|fullhdfilmizlesene|infilmizle|filmmakinesi|filmcehennemi/i.test(`${url} ${sourceWeb}`) ||
    /film|movie|sinema/i.test(rawTitle);

  let title = isUnknown ? "" : rawTitle;
  let category = "Diğer";
  let type: StreamResolutionResult["type"] = hasMovieSignals && !hasSeriesSignals
    ? "movie"
    : hasSeriesSignals
    ? "series"
    : url.includes("/radio/") || /radyo|radio/i.test(rawTitle)
    ? "radio"
    : "live_tv";
  let quality = "unknown";
  let geo_country: string | null = isVodSourceContext ? "TR" : null;
  let confidence = 0.5;

  if (type === "series" && category === "Diğer") {
    category = "Dizi";
  } else if (type === "movie" && category === "Diğer") {
    category = "Sinema";
  }

  const isLinearLiveBroadcast = type === "live_tv" && !isVodSourceContext;

  if (isLinearLiveBroadcast && (url.includes("trt1") || url.includes("trt_1") || /trt\s*1/i.test(rawTitle))) {
    title = "TRT 1 HD"; category = "Ulusal"; geo_country = "TR"; confidence = 0.95;
  } else if (isLinearLiveBroadcast && (url.includes("trthaber") || url.includes("trt_haber") || /trt\s*haber/i.test(rawTitle))) {
    title = "TRT Haber HD"; category = "Haber"; geo_country = "TR"; confidence = 0.95;
  } else if (isLinearLiveBroadcast && (url.includes("trtspor") || url.includes("trt_spor") || /trt\s*spor/i.test(rawTitle))) {
    title = url.includes("yildiz") ? "TRT Spor Yıldız HD" : "TRT Spor HD";
    category = "Spor"; geo_country = "TR"; confidence = 0.95;
  } else if (isLinearLiveBroadcast && (url.includes("trtcocuk") || url.includes("trt_cocuk") || /trt\s*çocuk|trt\s*cocuk/i.test(rawTitle))) {
    title = url.includes("diyanet") ? "TRT Diyanet Çocuk" : "TRT Çocuk HD";
    category = "Çocuk"; geo_country = "TR"; confidence = 0.95;
  } else if (isLinearLiveBroadcast && (url.includes("trtbelgesel") || url.includes("trt_belgesel") || /trt\s*belgesel/i.test(rawTitle))) {
    title = "TRT Belgesel HD"; category = "Belgesel"; geo_country = "TR"; confidence = 0.95;
  } else if (isLinearLiveBroadcast && (url.includes("trtmuzik") || url.includes("trt_muzik") || /trt\s*müzik|trt\s*muzik/i.test(rawTitle))) {
    title = "TRT Müzik HD"; category = "Müzik"; geo_country = "TR"; confidence = 0.95;
  } else if (isLinearLiveBroadcast && (url.includes("trtworld") || url.includes("trt_world") || /trt\s*world/i.test(rawTitle))) {
    title = "TRT World FHD"; category = "Haber"; geo_country = "TR"; confidence = 0.95;
  } else if (isLinearLiveBroadcast && (url.includes("trtturk") || url.includes("trt_turk") || /trt\s*türk|trt\s*turk/i.test(rawTitle))) {
    title = "TRT Türk HD"; category = "Ulusal"; geo_country = "TR"; confidence = 0.95;
  } else if (isLinearLiveBroadcast && (url.includes("trtavaz") || url.includes("trt_avaz"))) {
    title = "TRT Avaz HD"; category = "Ulusal"; geo_country = "TR"; confidence = 0.95;
  } else if (isLinearLiveBroadcast && (url.includes("trtkurdi") || url.includes("trt_kurdi"))) {
    title = "TRT Kurdî HD"; category = "Ulusal"; geo_country = "TR"; confidence = 0.95;
  } else if (isLinearLiveBroadcast && (url.includes("trt2") || url.includes("trt_2"))) {
    title = "TRT 2 Kültür Sanat HD"; category = "Ulusal"; geo_country = "TR"; confidence = 0.95;
  } else if (isLinearLiveBroadcast && (url.includes("kanald") || url.includes("kanal_d") || /kanal\s*d/i.test(rawTitle))) {
    title = "Kanal D HD"; category = "Ulusal"; geo_country = "TR"; confidence = 0.95;
  } else if (isLinearLiveBroadcast && (url.includes("cnnturk") || url.includes("cnn_turk") || /cnn\s*türk|cnn\s*turk/i.test(rawTitle))) {
    title = "CNN Türk HD"; category = "Haber"; geo_country = "TR"; confidence = 0.95;
  } else if (isLinearLiveBroadcast && (url.includes("startv") || url.includes("star_tv") || /star\s*tv/i.test(rawTitle))) {
    title = "Star TV HD"; category = "Ulusal"; geo_country = "TR"; confidence = 0.95;
  } else if (
    isLinearLiveBroadcast &&
    !/(?:\.(?:in|pe|cl|ro|mk|es|ru|lk|pk|bd|id|gh|nl|hu|pl|gr|de|fr|it|br|mx|co|ec|cr|do|gt|ve|py|bo|nz|ar)(?:[/:?#]|$)|test_atv_(?:hungary|spirit)|postatv|mariatvcdn|amelbatv|streamhispanatv|sonarbanglatv|tangotv|ottlive|voxtvhd|al-zahratv|shockmedia|emisoras\.tv|tanitweb|lequipe|bucovinatv|alcarria|estrellatv|amritatv|darshanatv|harekrsnatv|kappatv|diyatv|dumatv|holatv|intermediatv|jalwatv|jayatv|karibenatv|margamarga|markatv|mastvgt|megatv|chadatv|atvijf|ghanatv|manatv|bild-und-ton|30a-tv|mjunoon|tustreaming|egostreaming|innovatestream|nasatv\.com\.mk)/i.test(url) &&
    (/(?:^|[/._-])ntv(?:$|[/._-])/.test(url) || /ntv\s*haber|ntv\s*canli/i.test(rawTitle))
  ) {
    title = "NTV HD"; category = "Haber"; geo_country = "TR"; confidence = 0.95;
  } else if (isLinearLiveBroadcast && (url.includes("showtv") || url.includes("show_tv") || /show\s*tv/i.test(rawTitle))) {
    title = "Show TV HD"; category = "Ulusal"; geo_country = "TR"; confidence = 0.95;
  } else if (isLinearLiveBroadcast && (url.includes("haberturk") || /haber\s*türk|haberturk/i.test(rawTitle))) {
    title = "Habertürk TV HD"; category = "Haber"; geo_country = "TR"; confidence = 0.95;
  } else if (
    isLinearLiveBroadcast &&
    !/(?:\.(?:in|pe|cl|ro|mk|es|ru|lk|pk|bd|id|gh|nl|hu|pl|gr|de|fr|it|br|mx|co|ec|cr|do|gt|ve|py|bo|nz|ar)(?:[/:?#]|$)|test_atv_(?:hungary|spirit)|postatv|mariatvcdn|amelbatv|streamhispanatv|sonarbanglatv|tangotv|ottlive|voxtvhd|al-zahratv|shockmedia|emisoras\.tv|tanitweb|lequipe|bucovinatv|alcarria|estrellatv|amritatv|darshanatv|harekrsnatv|kappatv|diyatv|dumatv|holatv|intermediatv|jalwatv|jayatv|karibenatv|margamarga|markatv|mastvgt|megatv|chadatv|atvijf|ghanatv|manatv|bild-und-ton|30a-tv|mjunoon|tustreaming|egostreaming|innovatestream|nasatv\.com\.mk)/i.test(url) &&
    (/(?:^|[/._-])atv(?:$|[/._-])/.test(url) || /atv\s*canli|atv\s*türkiye/i.test(rawTitle))
  ) {
    if (url.includes("aspor")) { title = "A Spor HD"; category = "Spor"; }
    else if (url.includes("ahaber")) { title = "A Haber HD"; category = "Haber"; }
    else if (url.includes("apara")) { title = "A Para HD"; category: "Haber"; }
    else if (url.includes("a2")) { title = "A2 TV HD"; category: "Ulusal"; }
    else { title = "ATV HD"; category = "Ulusal"; }
    geo_country = "TR"; confidence = 0.95;
  } else if (isLinearLiveBroadcast && (/(?:^|[/._-])tv[_-]?8(?:$|[/._-])/.test(url) || /tv8\s*canli/i.test(rawTitle))) {
    title = url.includes("bucuk") || url.includes("8bucuk") || url.includes("8.5") ? "TV8.5 HD" : "TV8 HD";
    category = "Ulusal"; geo_country = "TR"; confidence = 0.95;
  } else if (isLinearLiveBroadcast && (/(?:^|[/._-])now[_-]?tv(?:$|[/._-])|foxtv/.test(url) || /now\s*tv|fox\s*tv/i.test(rawTitle))) {
    title = "NOW TV HD (Fox)"; category = "Ulusal"; geo_country = "TR"; confidence = 0.95;
  } else if (isLinearLiveBroadcast && (url.includes("sozcu") || url.includes("szctv") || /sözcü|sozcu|szc/i.test(rawTitle))) {
    title = "Sözcü TV HD (SZC)"; category = "Haber"; geo_country = "TR"; confidence = 0.95;
  } else if (isLinearLiveBroadcast && (url.includes("halktv") || url.includes("halk_tv") || /halk\s*tv/i.test(rawTitle))) {
    title = "Halk TV HD"; category = "Haber"; geo_country = "TR"; confidence = 0.95;
  } else if (isLinearLiveBroadcast && (url.includes("tele1") || /tele\s*1/i.test(rawTitle))) {
    title = "Tele1 HD"; category = "Haber"; geo_country = "TR"; confidence = 0.95;
  } else if (isLinearLiveBroadcast && (url.includes("bloomberght") || /bloomberg\s*ht/i.test(rawTitle))) {
    title = "Bloomberg HT HD"; category = "Haber"; geo_country = "TR"; confidence = 0.95;
  } else if (isLinearLiveBroadcast && (url.includes("kanal7") || /kanal\s*7/i.test(rawTitle))) {
    title = "Kanal 7 HD"; category = "Ulusal"; geo_country = "TR"; confidence = 0.95;
  } else if (isLinearLiveBroadcast && (url.includes("teve2") || /teve\s*2/i.test(rawTitle))) {
    title = "teve2 HD"; category = "Ulusal"; geo_country = "TR"; confidence = 0.95;
  } else if (isLinearLiveBroadcast && (/(?:^|[/._-])dmax(?:$|[/._-])/.test(url) || /dmax\s*t[üu]rkiye/i.test(rawTitle))) {
    title = "DMAX Türkiye HD"; category = "Belgesel"; geo_country = "TR"; confidence = 0.90;
  } else if (isLinearLiveBroadcast && (/(?:^|[/._-])tlc(?:$|[/._-])/.test(url) || /tlc\s*t[üu]rkiye/i.test(rawTitle))) {
    title = "TLC Türkiye HD"; category = "Belgesel"; geo_country = "TR"; confidence = 0.90;
  } else if (isLinearLiveBroadcast && (url.includes("kralpop") || url.includes("kralpoptv"))) {
    title = "Kral Pop TV HD"; category = "Müzik"; geo_country = "TR"; confidence = 0.90;
  } else if (isLinearLiveBroadcast && (url.includes("powerturk") || url.includes("power_turk"))) {
    title = "Power Türk TV HD"; category = "Müzik"; geo_country = "TR"; confidence = 0.90;
  }

  if (!title) {
    if (url.includes("bbc")) { title = "BBC News HD"; category = "Haber"; }
    else if (url.includes("cnn") && !url.includes("turk")) { title = "CNN International HD"; category = "Haber"; }
    else if (url.includes("aljazeera")) { title = "Al Jazeera English HD"; category = "Haber"; }
    else if (url.includes("eurosport")) { title = "Eurosport HD"; category = "Spor"; }
    else if (url.includes("disney")) { title = "Disney Channel HD"; category = "Çocuk"; }
    else if (url.includes("cartoon")) { title = "Cartoon Network HD"; category = "Çocuk"; }
    else if (url.includes("discovery")) { title = "Discovery Channel HD"; category = "Belgesel"; }
    else if (url.includes("natgeo") || url.includes("nationalgeographic")) { title = "National Geographic HD"; category = "Belgesel"; }
    else if (url.includes("sport") || /sport|futbol|fifa|uefa/i.test(url)) { title = "Spor Yayını"; category = "Spor"; }
    else if (url.includes("movie") || url.includes("cinema") || url.includes("film")) { title = "Sinema Kanalı"; category = "Sinema"; type = "movie"; }
    else if (url.includes("series") || url.includes("dizi")) { title = "Dizi Kanalı"; category = "Dizi"; type = "series"; }
    else if (url.includes("radio") || url.includes("radyo")) { title = "Canlı Radyo"; category = "Radyo"; type = "radio"; }
    else {
      try {
        const u = new URL(stream.stream_url || stream.url || "http://localhost");
        const parts = u.pathname.split("/").filter(Boolean);
        const last = parts[parts.length - 1] || "";
        const cleanSlug = last.replace(/\.(m3u8|mp4|m3u|ts)$/i, "").replace(/[-_]/g, " ").trim();
        if (cleanSlug && cleanSlug.length > 2 && !/^(master|index|playlist|live|stream|chunklist)$/i.test(cleanSlug)) {
          title = cleanSlug.charAt(0).toUpperCase() + cleanSlug.slice(1);
        } else {
          title = u.hostname.replace(/^www\./, "").split(".")[0].toUpperCase() + " Yayını";
        }
      } catch {
        title = "Canlı Akış";
      }
    }
  }

  if (url.includes("1080") || /1080p|fhd/i.test(title)) quality = "1080P";
  else if (url.includes("720") || /720p|hd/i.test(title)) quality = "720P";
  else if (url.includes("480") || /480p|sd/i.test(title)) quality = "480P";
  else if (url.includes("4k") || url.includes("2160")) quality = "4K";
  else if (type === "radio") quality = "AUDIO";

  return {
    title,
    type,
    category,
    quality,
    geo_country,
    isTurkish: geo_country === "TR",
    confidence,
  };
}

/**
 * Resolves a single stream with NVIDIA NIM exclusively.
 */
export async function resolveStreamWithGemini(stream: {
  id?: string;
  title?: string;
  stream_url: string;
  category?: string;
  resolution?: string;
  source?: string;
  source_website?: string;
}): Promise<StreamResolutionResult> {
  if (isNvidiaConfigured() && !isNvidiaCoolingDown().cooling) {
    const res = await nvidiaNimChatJson<{
      title?: string;
      type?: "live_tv" | "movie" | "series" | "radio";
      category?: string;
      quality?: string;
      isTurkish?: boolean;
      reasoning?: string;
    }>({
      model: NVIDIA_PRIMARY_MODEL,
      systemPrompt:
        'IPTV/VOD akış sınıflandırıcısısın. JSON döndür: {"title": string, "type": "live_tv"|"movie"|"series"|"radio", "category": string, "quality": string, "isTurkish": boolean, "reasoning": string}',
      userPrompt: `Başlık: ${stream.title || "Bilinmeyen"}\nURL: ${stream.stream_url}\nKaynak: ${
        stream.source_website || stream.source || "Bilinmiyor"
      }\nKategori: ${stream.category || "Bilinmiyor"}`,
      timeoutMs: 12_000,
    });
    if (res?.data?.title) {
      const validTypes = ["live_tv", "movie", "series", "radio"] as const;
      const mappedType = res.data.type && validTypes.includes(res.data.type) ? res.data.type : "live_tv";
      return {
        title: res.data.title || stream.title || "Bilinmeyen Akış",
        type: mappedType,
        category: res.data.category || "Diğer",
        quality: res.data.quality || "720P",
        geo_country: res.data.isTurkish ? "TR" : null,
        confidence: 0.96,
        reasoning: res.data.reasoning,
      };
    }
  }

  return smartHeuristicResolve(stream);
}

/**
 * Batch resolves multiple streams at once using NVIDIA NIM exclusively.
 */
export async function batchResolveStreamsWithGemini(
  streams: Array<{ id: string; title?: string; stream_url: string; category?: string }>
): Promise<Map<string, StreamResolutionResult>> {
  const results = new Map<string, StreamResolutionResult>();
  if (!streams.length) return results;

  if (isNvidiaConfigured() && !isNvidiaCoolingDown().cooling) {
    const streamList = streams.map((s, idx) => ({
      index: idx,
      id: s.id,
      currentTitle: s.title || "Bilinmeyen",
      url: s.stream_url,
    }));
    const res = await nvidiaNimChatJson<
      | Array<{
          id: string;
          title: string;
          type: "live_tv" | "movie" | "series" | "radio";
          category: string;
          quality?: string;
          isTurkish?: boolean;
        }>
      | {
          items?: Array<{
            id: string;
            title: string;
            type: "live_tv" | "movie" | "series" | "radio";
            category: string;
            quality?: string;
            isTurkish?: boolean;
          }>;
        }
    >({
      model: NVIDIA_PRIMARY_MODEL,
      systemPrompt:
        'Profesyonel IPTV akış analiz motorusun. Her akış için gerçek ad, tip, kategori, kalite ve isTurkish üret. JSON döndür: {"items": [{"id": string, "title": string, "type": "live_tv"|"movie"|"series"|"radio", "category": string, "quality": string, "isTurkish": boolean}]}',
      userPrompt: `Akış Listesi:\n${JSON.stringify(streamList, null, 2)}`,
      timeoutMs: 14_000,
    });

    const items = Array.isArray(res?.data) ? res.data : res?.data?.items || [];
    for (const item of items) {
      if (!item?.id) continue;
      results.set(item.id, {
        title: item.title,
        type: item.type || "live_tv",
        category: item.category || "Diğer",
        quality: item.quality || "720P",
        geo_country: item.isTurkish ? "TR" : null,
        confidence: 0.96,
      });
    }
  }

  for (const s of streams) {
    if (!results.has(s.id)) {
      results.set(s.id, smartHeuristicResolve(s));
    }
  }

  return results;
}

export async function classifyContent(
  hint: { title?: string; description?: string; sourceUrl?: string; streamUrl: string }
) {
  const res = await resolveStreamWithGemini({
    title: hint.title,
    stream_url: hint.streamUrl,
    source_website: hint.sourceUrl,
  });

  return {
    title: res.title,
    type: res.type,
    category: res.category,
    quality: res.quality,
  };
}
