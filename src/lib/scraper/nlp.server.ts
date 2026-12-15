// AI-assisted content categorization, normalization & autonomous query generation using Gemini 4 Hydrogen
import { GoogleGenAI, ThinkingLevel, Type } from "@google/genai";
import {
  formatFriendlyGeminiError,
  getCachedGroundingResults,
  getGeminiQuotaStatus,
  isGeminiQuotaCoolingDown,
  isQuotaOrRateLimitError,
  runSerializedGrounding,
  setCachedGroundingResults,
  tripGeminiCooldown,
  type GeminiQuotaStatus,
} from "./gemini-quota.server";

export const GEMINI_MODEL = "gemini-4-hydrogen";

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
  quotaStatus?: GeminiQuotaStatus;
}

export function getAiEngineStatus(): AiEngineStatus {
  const configured = Boolean(process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY.trim().length > 0);
  const quotaStatus = getGeminiQuotaStatus();
  const coolingDown = quotaStatus.generalCoolingDown || quotaStatus.groundingCoolingDown;
  return {
    provider: "Google Gemini SDK (@google/genai)",
    model: GEMINI_MODEL,
    configured,
    thinkingLevel: "LOW / HIGH",
    quotaStatus,
    capabilities: [
      "Google Search & URL Context Grounding (Gerçek Web Kaynak Keşfi)",
      "Otonom Keşif Sorgusu Üretimi (DDizi, DiziPal, TRT, ATV, Show TV, Star TV, Kanal D, NOW)",
      "Akış Başlık, Yıl, Bölüm (1→Son) & Yayıncı Normalizasyonu",
      "Üçlü AI Konsorsiyumu (Gemini 4 Hydrogen + Claude Sonnet 5.5 + ChatGPT GPT-5) & 9 Alt Ajan",
      "Otomatik Tekrar Temizleme, Ölü Akış Doğrulama ve Canlı/VOD Sınıflandırma",
    ],
    message: !configured
      ? "GEMINI_API_KEY tanımlı değil. Yapay zeka destekli Search/URL Context keşfi için ortam değişkeni olarak GEMINI_API_KEY ekleyin."
      : coolingDown
      ? `Gemini kota koruması aktif (${Math.ceil(Math.max(quotaStatus.generalRemainingSec, quotaStatus.groundingRemainingSec) / 60)} dk soğutma). Doğrudan Türk portal tarayıcıları ve yerel kural motoru kesintisiz çalışıyor.`
      : "Gemini 4 Hydrogen (Search + URL Context) aktif — tam sistem denetimi, bölüm takibi ve otonom keşif hazır.",
  };
}

const BLOCKED_GROUNDING_HOST_RE =
  /(archive\.org|github\.com|githubusercontent\.com|iptv-org|duckduckgo\.com|google\.com|youtube\.com|youtu\.be|facebook\.com|instagram\.com|twitter\.com|x\.com)/i;

/**
 * Discovers real Turkish VOD / Live TV URLs using Gemini 4 Hydrogen with Google Search & URL Context grounding.
 */
export async function discoverTurkishUrlsWithGeminiGrounding(
  query: string,
  focus: "all" | "live_tv" | "movies" | "series" = "all"
): Promise<Array<{ url: string; title: string; source: string }>> {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) return [];

  const cacheKey = `${focus}:${query}`;
  const cached = getCachedGroundingResults(cacheKey);
  if (cached) return cached;

  if (isGeminiQuotaCoolingDown("grounding")) {
    return [];
  }

  return runSerializedGrounding(async () => {
    const cachedAgain = getCachedGroundingResults(cacheKey);
    if (cachedAgain) return cachedAgain;
    if (isGeminiQuotaCoolingDown("grounding")) return [];

    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: {
        timeout: 18000,
        headers: {
          "User-Agent": "aistudio-build",
        },
      },
    });

    const focusHint =
      focus === "live_tv"
        ? "Resmi Türk canlı TV yayın sayfaları veya doğrudan HLS .m3u8 akış sayfaları (TRT, ATV, Show TV, Star TV, Kanal D, NOW, TV8)"
        : focus === "series"
        ? "Türk dizileri tam bölüm sayfaları (1. bölümden son bölüme kadar ddizi, puhutv, trdiziizle, dizipal, kanald, atv)"
        : focus === "movies"
        ? "Güncel Türk sineması (1990-2026) ve Yeşilçam (1950-1989) tam film izleme sayfaları (fullhdfilmizlesene, infilmizle, filmmakinesi)"
        : "Türkçe Canlı TV, yerli dizi tam bölümler (1→son) ve Türk sinema filmleri (archive.org ve github hariç)";

    const prompt = `Aşağıdaki keşif sorgusu için Google Search ve URL Context araçlarını kullanarak gerçek, erişilebilir Türkçe medya sayfalarının doğrudan URL'lerini bul.
Arama Sorgusu: ${query}
Odak: ${focusHint}
Önemli Kurallar:
- archive.org, github.com, iptv-org, fragman/short sitelerini KESİNLİKLE döndürme.
- Bulduğun geçerli HTTPS URL'lerini liste halinde yaz ve her URL'nin ne içerdiğini kısaca belirt.`;

    try {
      const response = await Promise.race([
        ai.models.generateContent({
          model: GEMINI_MODEL,
          contents: prompt,
          config: {
            thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
            tools: [{ googleSearch: {} }, { urlContext: {} }],
            toolConfig: { includeServerSideToolInvocations: true },
          },
        }),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error("Gemini Search Grounding timeout")), 18000)
        ),
      ]);

      const found = new Map<string, { url: string; title: string; source: string }>();

      const chunks = response.candidates?.[0]?.groundingMetadata?.groundingChunks || [];
      for (const chunk of chunks as any[]) {
        const uri = chunk?.web?.uri;
        if (typeof uri === "string" && /^https?:\/\//i.test(uri) && !BLOCKED_GROUNDING_HOST_RE.test(uri)) {
          found.set(uri, {
            url: uri,
            title: String(chunk?.web?.title || "Gemini Search Grounding").slice(0, 120),
            source: "gemini_grounding",
          });
        }
      }

      const text = response.text ?? "";
      const urlMatches = text.match(/https?:\/\/[^\s"'<>)\]]+/gi) || [];
      for (const raw of urlMatches) {
        const clean = raw.replace(/[.,;!?]+$/, "");
        if (!BLOCKED_GROUNDING_HOST_RE.test(clean) && !found.has(clean)) {
          found.set(clean, {
            url: clean,
            title: "Gemini 4 URL Context",
            source: "gemini_url_context",
          });
        }
      }

      const items = Array.from(found.values()).slice(0, 15);
      setCachedGroundingResults(cacheKey, items);
      return items;
    } catch (err: any) {
      if (isQuotaOrRateLimitError(err)) {
        tripGeminiCooldown("grounding", err);
      } else {
        console.info("[Gemini Grounding Fallback]:", formatFriendlyGeminiError(err));
      }
      return [];
    }
  });
}

/**
 * Generates autonomous Turkish IPTV / Movie / Series discovery queries using Gemini 4 Hydrogen.
 * Explicitly fails if GEMINI_API_KEY is missing or the Gemini request fails (never spoofs AI output).
 */
export async function generateAutonomousDiscoveryQueries(opts: {
  existingQueries?: string[];
  focus?: "all" | "live_tv" | "movies" | "series";
  count?: number;
}): Promise<Array<{ engine: string; query: string; reasoning: string }>> {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  const count = Math.min(Math.max(opts.count || 6, 1), 12);
  const focus = opts.focus || "all";
  const recent = (opts.existingQueries || []).slice(-15);

  const prompt = `Sen Core Stream Engine otonom IPTV keşif sistemi için çalışan keşif planlama motorusun.
DuckDuckGo, GitHub, archive.org veya iptv-org KULLANMADAN çalışacak ${count} adet yeni, benzersiz Türk Canlı TV, yerli dizi (1. bölümden son bölüme), Yeşilçam (1950-1989) ve Güncel Türk Sineması (1990-2026) keşif hedefi/sorgusu üret.

Odak Alanı: ${focus}
Mevcut Sorgular (bunları tekrarlama): ${JSON.stringify(recent)}

Sadece şu engine değerlerinden birini seç:
- "ddizi" (https://www.ddizi.tel/ bölüm ve dizi taraması için)
- "dizipal" (https://dizipal1595.com/ dizi/film taraması için)
- "official_tr" (TRT, ATV, Show TV, Star TV, Kanal D, NOW, DaionCDN ulusal yayın akışları için)
- "vod_portals" (FullHDFilmİzlesene, İnFilmİzle, FilmMakinesi, PuhuTV, TRDiziİzle açık sinema ve dizi katalogları için)
- "cdn_scanner" (Doğrudan Türk yayıncı canlı yayın / HLS düğüm keşfi için)
- "gemini_ai" (Otonom Türkçe medya keşfi için)

JSON döndür: {"queries": [{"engine": "...", "query": "...", "reasoning": "..."}]}`;

  const allowedEngines = new Set([
    "gemini_ai",
    "ddizi",
    "dizipal",
    "official_tr",
    "vod_portals",
    "cdn_scanner",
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

  const runDiscoveryPlannerFallback = async (): Promise<
    Array<{ engine: string; query: string; reasoning: string }>
  > => {
    const { runRoleStructuredTask } = await import("./ai-router.server");
    const res = await runRoleStructuredTask<{
      queries?: Array<{ engine?: string; query?: string; reasoning?: string }>;
    }>(
      "discovery_planner",
      "Sen Otonom Keşif ve Sorgu Planlayıcı Ajanısın. Verilen odak alanına göre yeni Türkçe dizi, sinema ve canlı TV keşif sorguları üret.",
      prompt,
      () => ({ queries: [] })
    );
    const items = Array.isArray(res.data?.queries) ? res.data.queries : [];
    const cleaned = normalizeItems(items, `${res.provider}:${res.model} otonom önerisi`);
    if (cleaned.length > 0) return cleaned;
    return [];
  };

  if (!apiKey || isGeminiQuotaCoolingDown("general")) {
    const viaRouter = await runDiscoveryPlannerFallback();
    if (viaRouter.length > 0) return viaRouter;
    throw new Error(
      !apiKey
        ? "GEMINI_API_KEY tanımlı değil ve alternatif OpenRouter/OpenAI keşif planlayıcısı yanıt vermedi."
        : formatFriendlyGeminiError({ status: 429 })
    );
  }

  const ai = new GoogleGenAI({
    apiKey,
    httpOptions: {
      timeout: 15000,
      headers: {
        "User-Agent": "aistudio-build",
      },
    },
  });

  let response;
  try {
    response = await Promise.race([
      ai.models.generateContent({
        model: GEMINI_MODEL,
        contents: prompt,
        config: {
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          responseMimeType: "application/json",
          responseSchema: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                engine: { type: Type.STRING },
                query: { type: Type.STRING },
                reasoning: { type: Type.STRING },
              },
              required: ["engine", "query", "reasoning"],
            },
          },
        },
      }),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error("Gemini 4 Hydrogen yanıt süresi aşıldı (15sn) — lütfen tekrar deneyin.")), 15000)
      ),
    ]);
  } catch (err: any) {
    if (isQuotaOrRateLimitError(err)) {
      tripGeminiCooldown("general", err);
    }
    const viaRouter = await runDiscoveryPlannerFallback();
    if (viaRouter.length > 0) return viaRouter;
    throw new Error(formatFriendlyGeminiError(err));
  }

  const text = (response.text ?? "").trim();
  if (!text) {
    const viaRouter = await runDiscoveryPlannerFallback();
    if (viaRouter.length > 0) return viaRouter;
    throw new Error("Gemini 4 Hydrogen boş yanıt döndürdü.");
  }

  const parsedRaw = JSON.parse(text) as
    | Array<{ engine: string; query: string; reasoning: string }>
    | { queries?: Array<{ engine: string; query: string; reasoning: string }> };
  const parsed = Array.isArray(parsedRaw) ? parsedRaw : parsedRaw.queries || [];

  return normalizeItems(parsed, "Gemini 4 Hydrogen otonom önerisi");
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
  } else if (isLinearLiveBroadcast && (url.includes("ntv") || /ntv\s*haber|ntv\s*canli/i.test(rawTitle))) {
    title = "NTV HD"; category = "Haber"; geo_country = "TR"; confidence = 0.95;
  } else if (isLinearLiveBroadcast && (url.includes("showtv") || url.includes("show_tv") || /show\s*tv/i.test(rawTitle))) {
    title = "Show TV HD"; category = "Ulusal"; geo_country = "TR"; confidence = 0.95;
  } else if (isLinearLiveBroadcast && (url.includes("haberturk") || /haber\s*türk|haberturk/i.test(rawTitle))) {
    title = "Habertürk TV HD"; category = "Haber"; geo_country = "TR"; confidence = 0.95;
  } else if (isLinearLiveBroadcast && (url.includes("atv") || /atv\s*canli|atv\s*türkiye/i.test(rawTitle))) {
    if (url.includes("aspor")) { title = "A Spor HD"; category = "Spor"; }
    else if (url.includes("ahaber")) { title = "A Haber HD"; category = "Haber"; }
    else if (url.includes("apara")) { title = "A Para HD"; category = "Haber"; }
    else if (url.includes("a2")) { title = "A2 TV HD"; category = "Ulusal"; }
    else { title = "ATV HD"; category = "Ulusal"; }
    geo_country = "TR"; confidence = 0.95;
  } else if (isLinearLiveBroadcast && (url.includes("tv8") || /tv8\s*canli/i.test(rawTitle))) {
    title = url.includes("bucuk") || url.includes("8bucuk") || url.includes("8.5") ? "TV8.5 HD" : "TV8 HD";
    category = "Ulusal"; geo_country = "TR"; confidence = 0.95;
  } else if (isLinearLiveBroadcast && (url.includes("nowtv") || url.includes("foxtv") || /now\s*tv|fox\s*tv/i.test(rawTitle))) {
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
  } else if (isLinearLiveBroadcast && (url.includes("dmax") || /dmax/i.test(rawTitle))) {
    title = "DMAX Türkiye HD"; category = "Belgesel"; geo_country = "TR"; confidence = 0.90;
  } else if (isLinearLiveBroadcast && (url.includes("tlc") || /tlc/i.test(rawTitle))) {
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
 * Resolves a single stream with Google Gemini 4 Hydrogen API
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
  const apiKey = process.env.GEMINI_API_KEY;

  if (apiKey && !isGeminiQuotaCoolingDown("general")) {
    try {
      const ai = new GoogleGenAI({
        apiKey,
        httpOptions: {
          headers: {
            "User-Agent": "aistudio-build",
          },
        },
      });

      const prompt = `Sen dünya çapında ve özellikle Türkiye'deki IPTV, canlı televizyon, radyo, sinema filmi ve dizi akışlarını inceleyen uzman bir yapay zekasın.
Aşağıda verilen akış linkini, mevcut başlığını ve domain bilgilerini incele.
Eğer başlık "Bilinmeyen", "Untitled" veya anlamsızsa, akış linkinin URL yapısından gerçek kanal, film veya yayın ismini tespit et.
Özellikle Türkiye kanalları (TRT kanalları, ATV, Kanal D, Star TV, Show TV, NOW TV, TV8, Sözcü TV, Halk TV, Tele1, Habertürk, CNN Türk, NTV vb.) için standart resmi Türkçe kanal ismini yaz.

İncelenecek Akış Verisi:
- Başlık: ${stream.title || "Bilinmeyen"}
- URL: ${stream.stream_url}
- Kaynak Site: ${stream.source_website || stream.source || "Bilinmiyor"}
- Mevcut Kategori: ${stream.category || "Bilinmiyor"}

JSON Formatında döndür:
{
  "title": "Temizlenmiş, standart ve doğru kanal / film adı",
  "type": "live_tv | movie | series | radio",
  "category": "Ulusal | Haber | Spor | Belgesel | Sinema | Dizi | Çocuk | Müzik | Eğlence | Dini | Radyo | Diğer",
  "quality": "4K | 1080P | 720P | 480P | SD | AUDIO",
  "isTurkish": true / false,
  "reasoning": "Kısa açıklama"
}`;

      const response = await ai.models.generateContent({
        model: GEMINI_MODEL,
        contents: prompt,
        config: {
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          responseMimeType: "application/json",
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              title: { type: Type.STRING },
              type: { type: Type.STRING },
              category: { type: Type.STRING },
              quality: { type: Type.STRING },
              isTurkish: { type: Type.BOOLEAN },
              reasoning: { type: Type.STRING },
            },
            required: ["title", "type", "category"],
          },
        },
      });

      const jsonStr = (response.text ?? "").trim();
      if (jsonStr) {
        const parsed = JSON.parse(jsonStr);
        const validTypes = ["live_tv", "movie", "series", "radio"] as const;
        const mappedType = validTypes.includes(parsed.type) ? parsed.type : "live_tv";

        return {
          title: parsed.title || stream.title || "Bilinmeyen Akış",
          type: mappedType,
          category: parsed.category || "Diğer",
          quality: parsed.quality || "720P",
          geo_country: parsed.isTurkish ? "TR" : null,
          confidence: 0.98,
          reasoning: parsed.reasoning,
        };
      }
    } catch (err: any) {
      if (isQuotaOrRateLimitError(err)) {
        tripGeminiCooldown("general", err);
      } else {
        console.info("[Gemini AI classify fallback]:", formatFriendlyGeminiError(err));
      }
    }
  }

  return smartHeuristicResolve(stream);
}

/**
 * Batch resolves multiple streams at once using Gemini 4 Hydrogen for maximum speed
 */
export async function batchResolveStreamsWithGemini(
  streams: Array<{ id: string; title?: string; stream_url: string; category?: string }>
): Promise<Map<string, StreamResolutionResult>> {
  const results = new Map<string, StreamResolutionResult>();
  if (!streams.length) return results;

  const apiKey = process.env.GEMINI_API_KEY;

  if (apiKey && !isGeminiQuotaCoolingDown("general")) {
    try {
      const ai = new GoogleGenAI({
        apiKey,
        httpOptions: {
          headers: {
            "User-Agent": "aistudio-build",
          },
        },
      });

      const streamList = streams.map((s, idx) => ({
        index: idx,
        id: s.id,
        currentTitle: s.title || "Bilinmeyen",
        url: s.stream_url,
      }));

      const prompt = `Sen profesyonel IPTV akış analiz motorusun. Aşağıdaki ${streams.length} adet akışın linklerini ve başlıklarını analiz et.
Her biri için gerçek kanal veya film/dizi adını tespit et. Türkiye kanallarını standart resmi Türkçe adıyla adlandır ve isTurkish: true yap.

Akış Listesi:
${JSON.stringify(streamList, null, 2)}`;

      const response = await ai.models.generateContent({
        model: GEMINI_MODEL,
        contents: prompt,
        config: {
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          responseMimeType: "application/json",
          responseSchema: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                id: { type: Type.STRING },
                title: { type: Type.STRING },
                type: { type: Type.STRING },
                category: { type: Type.STRING },
                quality: { type: Type.STRING },
                isTurkish: { type: Type.BOOLEAN },
              },
              required: ["id", "title", "type", "category"],
            },
          },
        },
      });

      const jsonStr = (response.text ?? "").trim();
      if (jsonStr) {
        const items = JSON.parse(jsonStr) as Array<{
          id: string;
          title: string;
          type: "live_tv" | "movie" | "series" | "radio";
          category: string;
          quality?: string;
          isTurkish?: boolean;
        }>;

        for (const item of items) {
          results.set(item.id, {
            title: item.title,
            type: item.type || "live_tv",
            category: item.category || "Diğer",
            quality: item.quality || "720P",
            geo_country: item.isTurkish ? "TR" : null,
            confidence: 0.98,
          });
        }
      }
    } catch (err: any) {
      if (isQuotaOrRateLimitError(err)) {
        tripGeminiCooldown("general", err);
      } else {
        console.info("[Gemini Batch Fallback]:", formatFriendlyGeminiError(err));
      }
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
