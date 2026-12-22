/**
 * Role-Based NVIDIA NIM AI Orchestration Router
 * Single AI provider powering all 12 operational roles exclusively through NVIDIA NIM
 * (40 RPM free tier, safely rate-limited at 38 RPM in nvidia-nim.server.ts).
 *
 * Each role is governed by an explicit Markdown skill contract under src/lib/scraper/ai-skills/*.skill.md.
 * Secrets are read strictly from server-side process.env (NVIDIA_API_KEY / NVIDIA_NIM_API_KEY).
 * When NVIDIA_API_KEY is not yet configured or hits the 40 RPM cooldown, calls fall back gracefully
 * to the deterministic Local Rule Engine so background queues never stall.
 */
import fs from "node:fs";
import path from "node:path";
import { getRawDb } from "../db";
import { isBlockedMediaDomainOrUrl, isNonPlayableEmbedUrl } from "../url-blocklist";
import {
  detectPlatformBrand,
  detectVodAudioLanguage,
  isNewsStreamOrProgram,
  type VodAudioLang,
} from "../turkish-cinema-classifier";
import { smartHeuristicResolve } from "./nlp.server";
import {
  CURATED_NVIDIA_MODELS,
  NVIDIA_PRIMARY_MODEL,
  getActiveNvidiaModels,
  getNvidiaApiKey,
  getNvidiaRateBudget,
  isNvidiaCoolingDown,
  nvidiaNimChatJson,
  refreshNvidiaModelsInBackground,
} from "./nvidia-nim.server";

export { getActiveNvidiaModels, refreshNvidiaModelsInBackground };

export type AiRoleId =
  | "catalog_audit"
  | "active_guard"
  | "queue_worker"
  | "pending_verify"
  | "forum_validator"
  | "tvbro_playwright"
  | "vod_classifier"
  | "discovery_planner"
  | "dead_stream_doctor"
  | "epg_matcher"
  | "playlist_surgeon"
  | "quality_shield";

export type AiProviderId = "nvidia" | "local_heuristic";

export interface AiRoleConfig {
  roleId: AiRoleId;
  label: string;
  description: string;
  primaryProvider: AiProviderId;
  primaryModel: string;
  fallbackOpenRouterModel?: string;
  fallbackChain: AiProviderId[];
  enabled: boolean;
  skillFile?: string;
  skillLoaded?: boolean;
}

export interface ProviderAvailability {
  provider: AiProviderId;
  label: string;
  envVarName: string;
  configured: boolean;
  coolingDown: boolean;
  cooldownRemainingSec: number;
  lastError: string | null;
  availableModels: Array<{ id: string; label: string }>;
  rateLimitPerMin?: number;
  remainingThisMin?: number;
}

export interface StreamPreAdmitVerdict {
  approved: boolean;
  reason: string;
  title: string;
  category: string;
  type: "live_tv" | "movie" | "series" | "radio" | "news";
  quality: string;
  country: string;
  audioLang: VodAudioLang;
  platformBrand: string | null;
  usedProvider: AiProviderId;
  usedModel: string;
  confidence: number;
}

export interface AiRoleRuntimeStat {
  roleId: AiRoleId;
  calls: number;
  approved: number;
  rejected: number;
  lastRunAt: string | null;
  lastProvider: AiProviderId | null;
  lastModel: string | null;
  lastSummary: string | null;
}

const SETTINGS_KEY = "ai_role_routing_config";
const STATS_SETTINGS_KEY = "ai_role_runtime_stats";

export const ROLE_SKILL_FILES: Record<AiRoleId, string> = {
  catalog_audit: "catalog-audit.skill.md",
  active_guard: "active-guard.skill.md",
  queue_worker: "queue-worker.skill.md",
  pending_verify: "pending-verify.skill.md",
  forum_validator: "forum-validator.skill.md",
  tvbro_playwright: "tvbro-playwright.skill.md",
  vod_classifier: "vod-classifier.skill.md",
  discovery_planner: "discovery-planner.skill.md",
  dead_stream_doctor: "dead-stream-doctor.skill.md",
  epg_matcher: "epg-matcher.skill.md",
  playlist_surgeon: "playlist-surgeon.skill.md",
  quality_shield: "quality-shield.skill.md",
};

export interface RoleSkillSpec {
  roleId: AiRoleId;
  fileName: string;
  filePath: string;
  rules: string;
  loaded: boolean;
}

const roleSkillCache = new Map<AiRoleId, RoleSkillSpec>();

export function getRoleSkillSpec(roleId: AiRoleId): RoleSkillSpec {
  const cached = roleSkillCache.get(roleId);
  if (cached) return cached;

  const fileName = ROLE_SKILL_FILES[roleId];
  const filePath = path.join(process.cwd(), "src", "lib", "scraper", "ai-skills", fileName);
  let rules = "";
  let loaded = false;

  try {
    if (fs.existsSync(filePath)) {
      rules = fs.readFileSync(filePath, "utf8").trim();
      loaded = rules.length > 0;
    }
  } catch {
    loaded = false;
  }

  const spec: RoleSkillSpec = { roleId, fileName, filePath, rules, loaded };
  if (loaded) roleSkillCache.set(roleId, spec);
  return spec;
}

export const PROVIDER_CATALOG: Record<
  AiProviderId,
  {
    label: string;
    envVarName: string;
    models: Array<{ id: string; label: string }>;
  }
> = {
  nvidia: {
    label: "NVIDIA NIM (40 İstek/dk)",
    envVarName: "NVIDIA_API_KEY",
    models: CURATED_NVIDIA_MODELS,
  },
  local_heuristic: {
    label: "Yerel Kural Motoru (Yedek)",
    envVarName: "DAIMA_AKTIF",
    models: [{ id: "tr-media-heuristic-v4", label: "Yerel Hızlı Sınıflandırıcı" }],
  },
};

export const DEFAULT_ROLE_CONFIGS: Record<AiRoleId, AiRoleConfig> = {
  catalog_audit: {
    roleId: "catalog_audit",
    label: "Toplam Katalog Denetimi (Sıfır Silme)",
    description: "Tüm katalogda Yeşilçam / Türk Sineması ayrımı, ayna düzenleme ve meta doğrulama yapar; hiçbir kaydı silmez.",
    primaryProvider: "nvidia",
    primaryModel: "moonshotai/kimi-k3.1-pro",
    fallbackChain: ["nvidia", "local_heuristic"],
    enabled: true,
  },
  active_guard: {
    roleId: "active_guard",
    label: "Aktif Yayınlar Koruması",
    description: "Canlı yayın ve VOD akışlarının başlık-URL uyumunu ve bozuk/fragman kaçaklarını denetler.",
    primaryProvider: "nvidia",
    primaryModel: "nvidia/nemotron-3.5-lightning-30b-a3b",
    fallbackChain: ["nvidia", "local_heuristic"],
    enabled: true,
  },
  queue_worker: {
    roleId: "queue_worker",
    label: "Kuyruk İşleri & Triyaj",
    description: "Bekleyen crawl işlerini önceliklendirir, spam veya boş sayfaları beklemeden eler.",
    primaryProvider: "nvidia",
    primaryModel: "nvidia/nemotron-3.5-bolt-e4b",
    fallbackChain: ["nvidia", "local_heuristic"],
    enabled: true,
  },
  pending_verify: {
    roleId: "pending_verify",
    label: "Bekleyen Onay Kapısı",
    description: "Pending akışları bekletmeden tek tek analiz eder; çalışanları aktif eder, arızalıları karantinaya alır.",
    primaryProvider: "nvidia",
    primaryModel: "nvidia/nemotron-3.5-decision-8b",
    fallbackChain: ["nvidia", "local_heuristic"],
    enabled: true,
  },
  forum_validator: {
    roleId: "forum_validator",
    label: "IPTV Forum & Bot Doğrulayıcı",
    description: "Forum ve bot paylaşımlarından çekilen M3U/Xtream linklerini sisteme eklemeden önce süzer.",
    primaryProvider: "nvidia",
    primaryModel: "perplexity-ai/pplx-decider-v1.3",
    fallbackChain: ["nvidia", "local_heuristic"],
    enabled: true,
  },
  tvbro_playwright: {
    roleId: "tvbro_playwright",
    label: "TV-Bro Playwright Ajanı",
    description: "Motor içi tarayıcıda sayfa navigasyonu, oynatıcı tıklama ve yakalanan akış onayını yönetir.",
    primaryProvider: "nvidia",
    primaryModel: "nvidia/nemotron-3.5-super-vl-120b-a12b",
    fallbackChain: ["nvidia", "local_heuristic"],
    enabled: true,
  },
  vod_classifier: {
    roleId: "vod_classifier",
    label: "Film, Dizi & Yeşilçam Sınıflandırıcı",
    description: "Film ile diziyi ayırır, Yeşilçam / Güncel Türk Sineması, sezon-bölüm ve yayıncı etiketlerini üretir.",
    primaryProvider: "nvidia",
    primaryModel: "qwen/qwen4-35b-a3b",
    fallbackChain: ["nvidia", "local_heuristic"],
    enabled: true,
  },
  discovery_planner: {
    roleId: "discovery_planner",
    label: "Derin Keşif Lideri (TV · Film · Dizi)",
    description: "En güçlü model (550B): canlı TV, film (Yeşilçam + Güncel + Yabancı) ve dizi (1→Son bölüm) kaynaklarını derinlemesine tarar; hiçbir veriyi silmez.",
    primaryProvider: "nvidia",
    primaryModel: "nvidia/nemotron-3-ultra-550b-a55b",
    fallbackChain: ["nvidia", "local_heuristic"],
    enabled: true,
  },
  dead_stream_doctor: {
    roleId: "dead_stream_doctor",
    label: "Ölü Yayın & Hata Teşhis Uzmanı",
    description: "Başarısız 403/404/timeout problarını analiz edip geçici engel ile kalıcı kırık akışı ayırır.",
    primaryProvider: "nvidia",
    primaryModel: "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning",
    fallbackChain: ["nvidia", "local_heuristic"],
    enabled: true,
  },
  epg_matcher: {
    roleId: "epg_matcher",
    label: "EPG & Canlı Kanal Eşleştirici",
    description: "XMLTV yayın rehberi kanal adlarını katalogdaki canlı kanalların standart anahtarlarıyla eşler.",
    primaryProvider: "nvidia",
    primaryModel: "google/gemma-3-12b-it",
    fallbackChain: ["nvidia", "local_heuristic"],
    enabled: true,
  },
  playlist_surgeon: {
    roleId: "playlist_surgeon",
    label: "Toplu M3U & Xtream Paket Cerrahı",
    description: "Toplu M3U/Xtream paketlerindeki bozuk grup başlıklarını temizleyip Türkçe kategorilere ayırır.",
    primaryProvider: "nvidia",
    primaryModel: "minimaxai/minimax-m3.1-flash",
    fallbackChain: ["nvidia", "local_heuristic"],
    enabled: true,
  },
  quality_shield: {
    roleId: "quality_shield",
    label: "Kalite, CORS & Oynatıcı Kalkanı",
    description: "HLS çözünürlük kalitesini, ses-video ayrışmasını ve yayıncı Referer/CORS uyumunu denetler.",
    primaryProvider: "nvidia",
    primaryModel: "z-ai/glm-5.3-flash",
    fallbackChain: ["nvidia", "local_heuristic"],
    enabled: true,
  },
};

function getEnvKeyForProvider(provider: AiProviderId): string | null {
  if (provider === "nvidia") return getNvidiaApiKey();
  return "built-in";
}

function isProviderCoolingDown(provider: AiProviderId): { cooling: boolean; remainingSec: number; lastError: string | null } {
  if (provider === "nvidia") return isNvidiaCoolingDown();
  return { cooling: false, remainingSec: 0, lastError: null };
}

let roleStatsCache: Record<AiRoleId, AiRoleRuntimeStat> | null = null;
let roleStatsDirtyCount = 0;
let lastStatsFlushMs = 0;

function createEmptyRoleStats(): Record<AiRoleId, AiRoleRuntimeStat> {
  const out = {} as Record<AiRoleId, AiRoleRuntimeStat>;
  for (const roleId of Object.keys(DEFAULT_ROLE_CONFIGS) as AiRoleId[]) {
    out[roleId] = {
      roleId,
      calls: 0,
      approved: 0,
      rejected: 0,
      lastRunAt: null,
      lastProvider: null,
      lastModel: null,
      lastSummary: null,
    };
  }
  return out;
}

function ensureRoleStatsLoaded(): Record<AiRoleId, AiRoleRuntimeStat> {
  if (roleStatsCache) return roleStatsCache;
  const base = createEmptyRoleStats();
  try {
    const db = getRawDb();
    const row = db.prepare("SELECT value FROM engine_settings WHERE key = ?").get(STATS_SETTINGS_KEY) as
      | { value?: string }
      | undefined;
    if (row?.value) {
      const parsed = JSON.parse(row.value) as Partial<Record<AiRoleId, Partial<AiRoleRuntimeStat>>>;
      for (const roleId of Object.keys(base) as AiRoleId[]) {
        if (parsed[roleId]) {
          const rawProv = String(parsed[roleId]?.lastProvider || "");
          const safeProv: AiProviderId | null =
            rawProv === "nvidia" || rawProv === "local_heuristic" ? rawProv : null;
          base[roleId] = {
            ...base[roleId],
            ...parsed[roleId],
            roleId,
            lastProvider: safeProv,
          };
        }
      }
    }
  } catch {}
  roleStatsCache = base;
  return base;
}

export function recordAiRoleExecution(
  roleId: AiRoleId,
  provider: AiProviderId,
  model: string,
  outcome: "approved" | "rejected" | "neutral",
  summary?: string
): void {
  const stats = ensureRoleStatsLoaded();
  const entry = stats[roleId];
  entry.calls += 1;
  if (outcome === "approved") entry.approved += 1;
  else if (outcome === "rejected") entry.rejected += 1;
  entry.lastRunAt = new Date().toISOString();
  entry.lastProvider = provider;
  entry.lastModel = model;
  if (summary) entry.lastSummary = summary.slice(0, 140);

  roleStatsDirtyCount += 1;
  const now = Date.now();
  if (roleStatsDirtyCount >= 5 || now - lastStatsFlushMs >= 15_000) {
    roleStatsDirtyCount = 0;
    lastStatsFlushMs = now;
    try {
      const db = getRawDb();
      db.prepare(
        `INSERT INTO engine_settings (key, value, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
      ).run(STATS_SETTINGS_KEY, JSON.stringify(stats), entry.lastRunAt);
    } catch {}
  }
}

export function getAiRoleRuntimeStats(): Record<AiRoleId, AiRoleRuntimeStat> {
  return structuredClone(ensureRoleStatsLoaded());
}

export function getAiRoleConfigs(): Record<AiRoleId, AiRoleConfig> {
  const result: Record<AiRoleId, AiRoleConfig> = structuredClone(DEFAULT_ROLE_CONFIGS);
  try {
    const db = getRawDb();
    const row = db.prepare("SELECT value FROM engine_settings WHERE key = ?").get(SETTINGS_KEY) as
      | { value?: string }
      | undefined;
    if (row?.value) {
      const parsed = JSON.parse(row.value) as Partial<Record<AiRoleId, Partial<AiRoleConfig>>>;
      for (const roleId of Object.keys(result) as AiRoleId[]) {
        const override = parsed[roleId];
        if (!override) continue;
        // Force any legacy non-NVIDIA provider override straight to NVIDIA NIM
        const prov: AiProviderId =
          override.primaryProvider === "local_heuristic" ? "local_heuristic" : "nvidia";
        const model =
          override.primaryProvider === "nvidia" &&
          typeof override.primaryModel === "string" &&
          override.primaryModel.trim().length > 0
            ? override.primaryModel.trim()
            : prov === "local_heuristic"
            ? PROVIDER_CATALOG.local_heuristic.models[0].id
            : result[roleId].primaryModel;

        result[roleId] = {
          ...result[roleId],
          primaryProvider: prov,
          primaryModel: model,
          fallbackChain: prov === "local_heuristic" ? ["local_heuristic"] : ["nvidia", "local_heuristic"],
          enabled: typeof override.enabled === "boolean" ? override.enabled : result[roleId].enabled,
        };
      }
    }
  } catch {}
  return result;
}

export function saveAiRoleConfig(
  updates: Partial<Record<AiRoleId, Partial<Pick<AiRoleConfig, "primaryProvider" | "primaryModel" | "fallbackChain" | "enabled">>>>
): Record<AiRoleId, AiRoleConfig> {
  const current = getAiRoleConfigs();
  for (const roleId of Object.keys(current) as AiRoleId[]) {
    const patch = updates[roleId];
    if (!patch) continue;
    if (patch.primaryProvider && PROVIDER_CATALOG[patch.primaryProvider]) {
      current[roleId].primaryProvider = patch.primaryProvider;
      const validModels =
        patch.primaryProvider === "nvidia"
          ? getActiveNvidiaModels().map((m) => m.id)
          : PROVIDER_CATALOG[patch.primaryProvider].models.map((m) => m.id);
      if (patch.primaryModel && validModels.includes(patch.primaryModel)) {
        current[roleId].primaryModel = patch.primaryModel;
      } else if (!validModels.includes(current[roleId].primaryModel)) {
        current[roleId].primaryModel = validModels[0];
      }
    } else if (patch.primaryModel && typeof patch.primaryModel === "string") {
      current[roleId].primaryModel = patch.primaryModel.trim();
    }
    if (Array.isArray(patch.fallbackChain)) {
      const cleaned = patch.fallbackChain.filter((p): p is AiProviderId => Boolean(PROVIDER_CATALOG[p]));
      if (!cleaned.includes("local_heuristic")) cleaned.push("local_heuristic");
      current[roleId].fallbackChain = cleaned;
    }
    if (typeof patch.enabled === "boolean") {
      current[roleId].enabled = patch.enabled;
    }
  }

  const db = getRawDb();
  db.prepare(
    `INSERT INTO engine_settings (key, value, updated_at)
     VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
  ).run(SETTINGS_KEY, JSON.stringify(current), new Date().toISOString());

  return current;
}

export function getProviderAvailabilityList(): ProviderAvailability[] {
  refreshNvidiaModelsInBackground();
  const budget = getNvidiaRateBudget();
  return (Object.keys(PROVIDER_CATALOG) as AiProviderId[]).map((provider) => {
    const meta = PROVIDER_CATALOG[provider];
    const configured = Boolean(getEnvKeyForProvider(provider));
    const cd = isProviderCoolingDown(provider);
    return {
      provider,
      label: meta.label,
      envVarName: meta.envVarName,
      configured,
      coolingDown: cd.cooling,
      cooldownRemainingSec: cd.remainingSec,
      lastError: cd.lastError,
      availableModels: provider === "nvidia" ? getActiveNvidiaModels() : meta.models,
      rateLimitPerMin: provider === "nvidia" ? budget.limitPerMin : undefined,
      remainingThisMin: provider === "nvidia" ? budget.remainingThisMin : undefined,
    };
  });
}

export function getParallelAiWorkerSlots(): Array<{ provider: AiProviderId; model: string }> {
  refreshNvidiaModelsInBackground();
  if (getEnvKeyForProvider("nvidia") && !isProviderCoolingDown("nvidia").cooling) {
    return getActiveNvidiaModels()
      .slice(0, 16)
      .map((m) => ({ provider: "nvidia" as const, model: m.id }));
  }
  return [
    {
      provider: "local_heuristic",
      model: PROVIDER_CATALOG.local_heuristic.models[0].id,
    },
  ];
}

export function getMultiAiRoleDashboardState(): {
  roles: AiRoleConfig[];
  providers: ProviderAvailability[];
  roleStats: Record<AiRoleId, AiRoleRuntimeStat>;
} {
  const configs = getAiRoleConfigs();
  const enrichedRoles = Object.values(configs).map((role) => {
    const skill = getRoleSkillSpec(role.roleId);
    return {
      ...role,
      skillFile: skill.fileName,
      skillLoaded: skill.loaded,
    };
  });
  return {
    roles: enrichedRoles,
    providers: getProviderAvailabilityList(),
    roleStats: getAiRoleRuntimeStats(),
  };
}

export async function runRoleStructuredTask<T>(
  roleId: AiRoleId,
  systemPrompt: string,
  userPrompt: string,
  heuristicFallback: () => T,
  preferredOverride?: { provider: AiProviderId; model: string }
): Promise<{ data: T; provider: AiProviderId; model: string }> {
  const configs = getAiRoleConfigs();
  const roleCfg = configs[roleId];
  if (!roleCfg || !roleCfg.enabled) {
    return {
      data: heuristicFallback(),
      provider: "local_heuristic",
      model: PROVIDER_CATALOG.local_heuristic.models[0].id,
    };
  }

  const targetModel =
    preferredOverride?.provider === "nvidia" && preferredOverride.model
      ? preferredOverride.model
      : roleCfg.primaryProvider === "nvidia"
      ? roleCfg.primaryModel
      : NVIDIA_PRIMARY_MODEL;

  const skill = getRoleSkillSpec(roleId);
  const governedSystemPrompt = skill.loaded
    ? `[AJAN SKILL DOSYASI: ${skill.fileName}]\n${skill.rules}\n\n[GÖREV TALİMATI]\n${systemPrompt}`
    : systemPrompt;

  if (getEnvKeyForProvider("nvidia") && roleCfg.primaryProvider !== "local_heuristic") {
    const res = await nvidiaNimChatJson<T>({
      model: targetModel,
      systemPrompt: governedSystemPrompt,
      userPrompt,
      timeoutMs: 11_000,
    });
    if (res) {
      recordAiRoleExecution(roleId, "nvidia", res.model, "neutral");
      return { data: res.data, provider: "nvidia", model: res.model };
    }
  }

  const localModel = PROVIDER_CATALOG.local_heuristic.models[0].id;
  recordAiRoleExecution(roleId, "local_heuristic", localModel, "neutral");
  return {
    data: heuristicFallback(),
    provider: "local_heuristic",
    model: localModel,
  };
}

const TRAILER_OR_AD_PATTERN =
  /\b(fragman|trailer|teaser|tanıtım|tanitim|özet|ozet|short|klip|promo|reklam|preroll|sample|demo)\b/i;

export async function aiVerifyStreamPreAdmit(
  roleId: AiRoleId,
  candidate: {
    url: string;
    title?: string;
    category?: string;
    source?: string;
    type?: string;
    referer?: string;
    bitrateKbps?: number | null;
    resolution?: string | null;
    preferredProvider?: { provider: AiProviderId; model: string };
  }
): Promise<StreamPreAdmitVerdict> {
  const url = (candidate.url || "").trim();
  const rawTitle = (candidate.title || "").trim();

  if (isBlockedMediaDomainOrUrl(url, candidate.source, candidate.category) || isNonPlayableEmbedUrl(url)) {
    return {
      approved: false,
      reason: "Engellenmiş kaynak (Archive.org / gömülü oynatıcı / medya dışı URL)",
      title: rawTitle || "Engellenen Kayıt",
      category: "Reddedildi",
      type: "live_tv",
      quality: "SD",
      country: "TR",
      audioLang: "orijinal",
      platformBrand: null,
      usedProvider: "local_heuristic",
      usedModel: "url-blocklist-guard",
      confidence: 1,
    };
  }

  if (TRAILER_OR_AD_PATTERN.test(`${rawTitle} ${url}`)) {
    return {
      approved: false,
      reason: "Fragman, özet veya reklam kesiti tespit edildi (tam yayın değil)",
      title: rawTitle || "Fragman",
      category: "Reddedildi",
      type: "movie",
      quality: "SD",
      country: "TR",
      audioLang: "orijinal",
      platformBrand: null,
      usedProvider: "local_heuristic",
      usedModel: "trailer-filter",
      confidence: 0.96,
    };
  }

  const heuristicRun = () => {
    const h = smartHeuristicResolve({
      title: rawTitle,
      stream_url: url,
      source: candidate.source || candidate.referer || "",
    });
    const combined = `${h.title} ${url} ${candidate.category || ""}`.toLowerCase();
    let type: StreamPreAdmitVerdict["type"] = "live_tv";
    if (
      candidate.type === "news" ||
      isNewsStreamOrProgram({
        title: rawTitle,
        stream_url: url,
        category: candidate.category,
        source: candidate.source,
        source_website: candidate.referer,
      })
    ) {
      type = "news";
    } else if (candidate.type === "movie" || candidate.type === "series" || candidate.type === "radio") {
      type = candidate.type;
    } else if (/b[oö]l[uü]m|sezon|s\d{1,2}e\d{1,3}|ddizi|dizipal|series/i.test(combined)) {
      type = "series";
    } else if (/\.mp4|\.mkv|film|movie|sinema|hdfilm|fullhd/i.test(combined) && !/live|canlı|tv\b/i.test(combined)) {
      type = "movie";
    } else if (/radyo|radio|\.aac|\.mp3/i.test(combined)) {
      type = "radio";
    }
    const finalCat =
      type === "news"
        ? candidate.category && /haber/i.test(candidate.category)
          ? candidate.category
          : "Haber"
        : candidate.category || h.category || "Genel";
    return {
      approved: true,
      reason: "Doğrudan oynatılabilir akış olarak yerel kural motoru ile doğrulandı",
      title: h.title || rawTitle || "Doğrulanmış Akış",
      category: finalCat,
      type,
      quality: candidate.resolution?.includes("1080") ? "1080P" : h.quality || "720P",
      country: h.geo_country || "TR",
      audioLang: detectVodAudioLanguage(rawTitle, url, finalCat, candidate.source, candidate.referer),
      platformBrand: detectPlatformBrand(rawTitle, url, candidate.source, candidate.referer, finalCat),
      confidence: 0.91,
    };
  };

  const res = await runRoleStructuredTask<{
    approved: boolean;
    reason?: string;
    title?: string;
    category?: string;
    type?: string;
    quality?: string;
    country?: string;
    audio_lang?: string;
    platform_brand?: string;
    confidence?: number;
  }>(
    roleId,
    `Sen IPTV & VOD Medya Dogrulama Ajanisin (${roleId}).
Verilen aday akis URL'sini ve basligini incele:
- Fragman, teaser, tanitim, reklam, Archive.org, HTML web sayfasi, arama sayfasi veya calismayacak sahte/test linki ise approved=false ver.
- Haber kanali veya haber programi (Ana Haber, Hafta Sonu, Kahvalti Haberleri, Haber Bulteni) ise type="news" ver.
- Tam canli TV kanali, tam film, tam dizi bolumu veya radyo ise approved=true ver; audio_lang (dublaj|altyazili|yerli|orijinal), platform_brand (Netflix|TOD / beIN|Disney+|Prime Video|Max / HBO|Gain|BluTV|Exxen|Ulusal TV|null) uret.`,
    `Baslik: ${rawTitle || "Bilinmeyen"}
URL: ${url}
Kaynak: ${candidate.source || "Bilinmiyor"}
Referer: ${candidate.referer || "Yok"}
Kategori ipucu: ${candidate.category || "Yok"}
Tip ipucu: ${candidate.type || "Bilinmiyor"}
Cozunurluk: ${candidate.resolution || "Bilinmiyor"}`,
    heuristicRun,
    candidate.preferredProvider
  );

  const fallback = heuristicRun();
  const d = res.data || fallback;
  const approved = typeof d.approved === "boolean" ? d.approved : fallback.approved;
  const validType: StreamPreAdmitVerdict["type"] =
    d.type === "live_tv" || d.type === "movie" || d.type === "series" || d.type === "radio" || d.type === "news"
      ? d.type
      : fallback.type;
  const finalTitle = String(d.title || fallback.title).trim();
  const finalCategory = String(d.category || fallback.category).trim();
  const rawAudio = String(d.audio_lang || fallback.audioLang).toLowerCase();
  const audioLang: VodAudioLang =
    rawAudio === "dublaj" || rawAudio === "altyazili" || rawAudio === "yerli" || rawAudio === "orijinal"
      ? rawAudio
      : fallback.audioLang;
  const platformBrand =
    typeof d.platform_brand === "string" && d.platform_brand.trim() && d.platform_brand !== "null"
      ? d.platform_brand.trim()
      : fallback.platformBrand;

  recordAiRoleExecution(
    roleId,
    res.provider,
    res.model,
    approved ? "approved" : "rejected",
    `${approved ? "Onay" : "Ret"}: ${finalTitle}`
  );

  return {
    approved,
    reason: String(d.reason || fallback.reason),
    title: finalTitle,
    category: finalCategory,
    type: validType,
    quality: String(d.quality || fallback.quality),
    country: String(d.country || fallback.country),
    audioLang,
    platformBrand,
    usedProvider: res.provider,
    usedModel: res.model,
    confidence: Number(d.confidence ?? 0.92),
  };
}

export async function aiTriageCrawlJobs(
  jobs: Array<{ id: string; url: string; depth: number }>
): Promise<{
  dropIds: string[];
  priorityIds: string[];
  provider: AiProviderId;
  model: string;
}> {
  const dropSet = new Set<string>();
  const prioritySet = new Set<string>();

  for (const j of jobs) {
    const isJunkPath =
      /\/(login|register|signup|privacy|terms|contact|about|tag\/|author\/|wp-login|tur\/|yil\/|kategori\/|category\/|oyuncular|galeri|biyografi|kesfet|takvim|forum|shorts|account\/|arsiv|tntkisa)/i.test(
        j.url
      ) ||
      (/\/platform\//i.test(j.url) && !/\/(film|dizi|bolum|izle)\//i.test(j.url));
    if (isBlockedMediaDomainOrUrl(j.url) || isJunkPath) {
      dropSet.add(j.id);
    } else if (/(\.m3u8?|\.mp4|bolum|film|izle|canli)/i.test(j.url)) {
      prioritySet.add(j.id);
    }
  }

  const remaining = jobs.filter((j) => !dropSet.has(j.id)).slice(0, 20);
  if (remaining.length === 0) {
    return {
      dropIds: Array.from(dropSet),
      priorityIds: Array.from(prioritySet),
      provider: "local_heuristic",
      model: "url-triage",
    };
  }

  const out = await runRoleStructuredTask<{ dropIds?: string[]; priorityIds?: string[] }>(
    "queue_worker",
    "Sen Kuyruk Isleri Triyaj Ajanisin. Verilen tarama URL listesinden medya/yayin icermeyecek cop sayfalari (dropIds) ve hemen islenmesi gereken yuksek verimli film/dizi/IPTV sayfalarini (priorityIds) sec.",
    `Isler:\n${remaining.map((j) => `${j.id} -> ${j.url}`).join("\n")}\nJSON: {"dropIds": string[], "priorityIds": string[]}`,
    () => ({ dropIds: Array.from(dropSet), priorityIds: Array.from(prioritySet) })
  );

  for (const id of out.data.dropIds || []) {
    if (remaining.some((r) => r.id === id)) dropSet.add(id);
  }
  for (const id of out.data.priorityIds || []) {
    if (remaining.some((r) => r.id === id)) prioritySet.add(id);
  }

  recordAiRoleExecution(
    "queue_worker",
    out.provider,
    out.model,
    "neutral",
    `${prioritySet.size} öncelikli, ${dropSet.size} çöp URL elendi`
  );

  return {
    dropIds: Array.from(dropSet),
    priorityIds: Array.from(prioritySet),
    provider: out.provider,
    model: out.model,
  };
}

export async function aiPlanTvBroNavigation(
  pageUrl: string,
  anchors: Array<{ href: string; text: string }>
): Promise<{
  targetUrls: string[];
  provider: AiProviderId;
  model: string;
}> {
  const validAnchors = anchors
    .filter((a) => /^https?:\/\//i.test(a.href) && !isBlockedMediaDomainOrUrl(a.href))
    .slice(0, 40);

  const heuristicPick = () => {
    const scored = validAnchors
      .map((a) => {
        const hrefLower = a.href.toLowerCase();
        const s = `${hrefLower} ${a.text}`.toLowerCase();
        let score = 0;
        const isWatchDetail =
          /\/(?:film|filmlerss|izle|watch|player)\/[^/?#]{3,}/i.test(hrefLower) ||
          /-\d{4}-izle|-\d+-bolum|sezon-\d+/i.test(hrefLower);
        const isCategoryListing =
          /\/(?:turkce-dublaj-filmler-izle|altyazili-filmler-izle|yerli-film-izle|yabanci-film-izle|film-izle|dizi-izle|filmler|diziler|kategori|tur|yil)(?:-\d{1,2})?\/?$/i.test(
            hrefLower
          );
        if (isWatchDetail) score += 8;
        if (/izle|bolum|part|player|embed|canli|live|m3u/.test(s)) score += 3;
        if (/film|dizi|sinema|movie|series|sezon/.test(s)) score += 2;
        if (/iptv|playlist|xtream/.test(s)) score += 2;
        if (isCategoryListing) score -= 4;
        if (/fragman|haberler|iletisim|login|kayit|privacy|cookie|hesabim|feed/.test(s)) score -= 6;
        return { href: a.href, score };
      })
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, 5)
      .map((x) => x.href);
    return { targetUrls: scored };
  };

  if (validAnchors.length === 0) {
    return { targetUrls: [], provider: "local_heuristic", model: "tvbro-nav" };
  }

  const out = await runRoleStructuredTask<{ targetUrls?: string[] }>(
    "tvbro_playwright",
    "Sen Otonom TV-Bro Playwright Navigasyon Ajanisin. Verilen sayfadaki linklerden gercek video oynaticisi veya tam film/dizi/canli TV bolumu acma ihtimali en yuksek en fazla 5 URL'yi sec. Fragman veya uyelik sayfalarini secme.",
    `Sayfa: ${pageUrl}\nLinkler:\n${validAnchors.map((a, i) => `${i + 1}. [${a.text.slice(0, 50)}] ${a.href}`).join("\n")}\nJSON: {"targetUrls": string[]}`,
    heuristicPick
  );

  const safeTargets = (out.data.targetUrls || [])
    .filter((u) => typeof u === "string" && /^https?:\/\//i.test(u) && !isBlockedMediaDomainOrUrl(u))
    .slice(0, 5);

  const finalTargets = safeTargets.length > 0 ? safeTargets : heuristicPick().targetUrls;
  recordAiRoleExecution(
    "tvbro_playwright",
    out.provider,
    out.model,
    "neutral",
    `${finalTargets.length} izleme alt sayfası seçildi`
  );

  return {
    targetUrls: finalTargets,
    provider: out.provider,
    model: out.model,
  };
}
