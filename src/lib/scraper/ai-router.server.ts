/**
 * Role-Based Multi-AI Orchestration Router
 * Assigns distinct specialized AI providers/models across 8 operational roles,
 * each governed by an explicit Markdown skill contract under src/lib/scraper/ai-skills/*.skill.md.
 *
 * Keys are read strictly from server-side process.env variables (zero UI key inputs).
 * If a provider lacks an API key or hits a rate limit (429), calls fail over along
 * the configured fallback chain down to the deterministic Local Heuristic Engine.
 */
import fs from "node:fs";
import path from "node:path";
import { GoogleGenAI, ThinkingLevel } from "@google/genai";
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
  getGeminiQuotaStatus,
  isGeminiQuotaCoolingDown,
  isQuotaOrRateLimitError,
  tripGeminiCooldown,
} from "./gemini-quota.server";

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

export type AiProviderId =
  | "gemini"
  | "claude"
  | "openai"
  | "openrouter"
  | "deepseek"
  | "grok"
  | "local_heuristic";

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
  gemini: {
    label: "Google Gemini",
    envVarName: "GEMINI_API_KEY",
    models: [
      { id: "gemini-4-hydrogen", label: "Gemini 4 Hydrogen" },
      { id: "gemini-4-neon", label: "Gemini 4 Neon" },
      { id: "gemini-3.5-flash-lite", label: "Gemini 3.5 Flash Lite" },
    ],
  },
  claude: {
    label: "Anthropic Claude",
    envVarName: "ANTHROPIC_API_KEY",
    models: [
      { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5" },
      { id: "claude-opus-5-5", label: "Claude Opus 5.5" },
    ],
  },
  openai: {
    label: "OpenAI ChatGPT",
    envVarName: "OPENAI_API_KEY",
    models: [
      { id: "gpt-5", label: "ChatGPT GPT-5" },
      { id: "gpt-5-mini", label: "ChatGPT GPT-5 Mini" },
      { id: "gpt-5-pro", label: "ChatGPT GPT-5 Pro" },
    ],
  },
  openrouter: {
    label: "OpenRouter",
    envVarName: "OPENROUTER_API_KEY",
    models: [
      { id: "openai/gpt-5", label: "OpenRouter · GPT-5" },
      { id: "anthropic/claude-opus-5", label: "OpenRouter · Claude Opus 5" },
      { id: "deepseek/deepseek-v4.1-flash", label: "OpenRouter · DeepSeek V4.1 Flash" },
      { id: "deepseek/deepseek-v4-pro", label: "OpenRouter · DeepSeek V4 Pro" },
      { id: "google/gemini-4-hydrogen", label: "OpenRouter · Gemini 4 Hydrogen" },
      { id: "google/gemini-4-neon", label: "OpenRouter · Gemini 4 Neon" },
      { id: "qwen/qwen4-35b", label: "OpenRouter · Qwen 4 35B" },
      { id: "meta-llama/llama-4-maverick", label: "OpenRouter · Llama 4 Maverick" },
      { id: "meta-llama/llama-4-scout", label: "OpenRouter · Llama 4 Scout" },
      { id: "mistralai/mistral-large-instruct", label: "OpenRouter · Mistral Large Latest" },
      { id: "x-ai/grok-4.1-fast", label: "OpenRouter · Grok 4.1 Fast" },
      { id: "cohere/command-a", label: "OpenRouter · Cohere Command A" },
    ],
  },
  deepseek: {
    label: "DeepSeek",
    envVarName: "DEEPSEEK_API_KEY",
    models: [
      { id: "deepseek-chat", label: "DeepSeek V4 Chat" },
      { id: "deepseek-reasoner", label: "DeepSeek Reasoner" },
    ],
  },
  grok: {
    label: "xAI Grok",
    envVarName: "XAI_API_KEY",
    models: [
      { id: "grok-4", label: "Grok 4" },
      { id: "grok-4-fast", label: "Grok 4 Fast" },
    ],
  },
  local_heuristic: {
    label: "Yerel AI Kural Motoru",
    envVarName: "DAIMA_AKTIF",
    models: [{ id: "tr-media-heuristic-v4", label: "Yerel Hızlı Sınıflandırıcı" }],
  },
};

export const DEFAULT_ROLE_CONFIGS: Record<AiRoleId, AiRoleConfig> = {
  catalog_audit: {
    roleId: "catalog_audit",
    label: "Toplam Katalog Denetimi",
    description: "Tüm katalogda Yeşilçam / Türk Sineması ayrımı, duplicate temizliği ve meta doğrulama yapar.",
    primaryProvider: "openrouter",
    primaryModel: "anthropic/claude-opus-5",
    fallbackOpenRouterModel: "anthropic/claude-opus-5",
    fallbackChain: ["claude", "gemini", "openai", "local_heuristic"],
    enabled: true,
  },
  active_guard: {
    roleId: "active_guard",
    label: "Aktif Yayınlar Koruması",
    description: "Canlı yayın ve VOD akışlarının başlık-URL uyumunu ve bozuk/fragman kaçaklarını denetler.",
    primaryProvider: "openai",
    primaryModel: "gpt-5",
    fallbackOpenRouterModel: "openai/gpt-5",
    fallbackChain: ["openrouter", "gemini", "deepseek", "local_heuristic"],
    enabled: true,
  },
  queue_worker: {
    roleId: "queue_worker",
    label: "Kuyruk İşleri & Triyaj",
    description: "Bekleyen crawl işlerini önceliklendirir, spam veya boş sayfaları beklemeden eler.",
    primaryProvider: "gemini",
    primaryModel: "gemini-4-hydrogen",
    fallbackOpenRouterModel: "google/gemini-4-hydrogen",
    fallbackChain: ["openrouter", "deepseek", "openai", "local_heuristic"],
    enabled: true,
  },
  pending_verify: {
    roleId: "pending_verify",
    label: "Bekleyen Onay Kapısı",
    description: "Pending akışları bekletmeden tek tek analiz eder; çalışanları aktif eder, arızalıları karantinaya alır.",
    primaryProvider: "deepseek",
    primaryModel: "deepseek-chat",
    fallbackOpenRouterModel: "deepseek/deepseek-v4.1-flash",
    fallbackChain: ["openrouter", "gemini", "openai", "local_heuristic"],
    enabled: true,
  },
  forum_validator: {
    roleId: "forum_validator",
    label: "IPTV Forum & Bot Doğrulayıcı",
    description: "Forum ve bot paylaşımlarından çekilen M3U/Xtream linklerini sisteme eklemeden önce süzer.",
    primaryProvider: "openrouter",
    primaryModel: "meta-llama/llama-4-maverick",
    fallbackOpenRouterModel: "x-ai/grok-4.1-fast",
    fallbackChain: ["grok", "deepseek", "gemini", "openai", "local_heuristic"],
    enabled: true,
  },
  tvbro_playwright: {
    roleId: "tvbro_playwright",
    label: "TV-Bro Playwright Ajanı",
    description: "Motor içi tarayıcıda sayfa navigasyonu, oynatıcı tıklama ve yakalanan akış onayını yönetir.",
    primaryProvider: "openrouter",
    primaryModel: "qwen/qwen4-35b",
    fallbackOpenRouterModel: "qwen/qwen4-35b",
    fallbackChain: ["gemini", "openai", "deepseek", "local_heuristic"],
    enabled: true,
  },
  vod_classifier: {
    roleId: "vod_classifier",
    label: "Film, Dizi & Yeşilçam Sınıflandırıcı",
    description: "Film ile diziyi ayırır, Yeşilçam / Güncel Türk Sineması, sezon-bölüm ve yayıncı etiketlerini üretir.",
    primaryProvider: "openrouter",
    primaryModel: "mistralai/mistral-large-instruct",
    fallbackOpenRouterModel: "mistralai/mistral-large-instruct",
    fallbackChain: ["openai", "gemini", "deepseek", "local_heuristic"],
    enabled: true,
  },
  discovery_planner: {
    roleId: "discovery_planner",
    label: "Otonom Keşif & Sorgu Planlayıcı",
    description: "Dizi, sinema ve canlı TV keşif sorgularını planlar; yeni portallar ve eksik bölümler için hedef üretir.",
    primaryProvider: "openrouter",
    primaryModel: "deepseek/deepseek-v4-pro",
    fallbackOpenRouterModel: "deepseek/deepseek-v4-pro",
    fallbackChain: ["gemini", "openai", "deepseek", "local_heuristic"],
    enabled: true,
  },
  dead_stream_doctor: {
    roleId: "dead_stream_doctor",
    label: "Ölü Yayın & Hata Teşhis Uzmanı",
    description: "Başarısız 403/404/timeout problarını analiz edip geçici engel ile kalıcı kırık akışı ayırır.",
    primaryProvider: "openrouter",
    primaryModel: "x-ai/grok-4.1-fast",
    fallbackOpenRouterModel: "x-ai/grok-4.1-fast",
    fallbackChain: ["grok", "deepseek", "gemini", "openai", "local_heuristic"],
    enabled: true,
  },
  epg_matcher: {
    roleId: "epg_matcher",
    label: "EPG & Canlı Kanal Eşleştirici",
    description: "XMLTV yayın rehberi kanal adlarını katalogdaki canlı kanalların standart anahtarlarıyla eşler.",
    primaryProvider: "openrouter",
    primaryModel: "google/gemini-4-neon",
    fallbackOpenRouterModel: "google/gemini-4-neon",
    fallbackChain: ["gemini", "openai", "deepseek", "local_heuristic"],
    enabled: true,
  },
  playlist_surgeon: {
    roleId: "playlist_surgeon",
    label: "Toplu M3U & Xtream Paket Cerrahı",
    description: "Toplu M3U/Xtream paketlerindeki bozuk grup başlıklarını temizleyip Türkçe kategorilere ayırır.",
    primaryProvider: "openrouter",
    primaryModel: "meta-llama/llama-4-scout",
    fallbackOpenRouterModel: "meta-llama/llama-4-scout",
    fallbackChain: ["deepseek", "openai", "gemini", "local_heuristic"],
    enabled: true,
  },
  quality_shield: {
    roleId: "quality_shield",
    label: "Kalite, CORS & Oynatıcı Kalkanı",
    description: "HLS çözünürlük kalitesini, ses-video ayrışmasını ve yayıncı Referer/CORS uyumunu denetler.",
    primaryProvider: "openrouter",
    primaryModel: "cohere/command-a",
    fallbackOpenRouterModel: "cohere/command-a",
    fallbackChain: ["openai", "gemini", "deepseek", "local_heuristic"],
    enabled: true,
  },
};

const providerCooldowns = new Map<AiProviderId, { untilMs: number; lastError: string }>();

function getEnvKeyForProvider(provider: AiProviderId): string | null {
  switch (provider) {
    case "gemini":
      return process.env.GEMINI_API_KEY?.trim() || null;
    case "claude":
      return process.env.ANTHROPIC_API_KEY?.trim() || null;
    case "openai":
      return process.env.OPENAI_API_KEY?.trim() || null;
    case "openrouter":
      return process.env.OPENROUTER_API_KEY?.trim() || null;
    case "deepseek":
      return process.env.DEEPSEEK_API_KEY?.trim() || null;
    case "grok":
      return process.env.XAI_API_KEY?.trim() || null;
    case "local_heuristic":
      return "built-in";
  }
}

function tripProviderCooldown(provider: AiProviderId, reason: string, cooldownSec = 300): void {
  if (provider === "local_heuristic") return;
  providerCooldowns.set(provider, {
    untilMs: Date.now() + cooldownSec * 1000,
    lastError: reason.slice(0, 220),
  });
}

function isProviderCoolingDown(provider: AiProviderId): { cooling: boolean; remainingSec: number; lastError: string | null } {
  if (provider === "gemini") {
    const g = getGeminiQuotaStatus();
    if (g.generalCoolingDown) {
      return { cooling: true, remainingSec: g.generalRemainingSec, lastError: g.lastErrorReason };
    }
  }
  const entry = providerCooldowns.get(provider);
  if (!entry) return { cooling: false, remainingSec: 0, lastError: null };
  const rem = Math.ceil((entry.untilMs - Date.now()) / 1000);
  if (rem <= 0) {
    providerCooldowns.delete(provider);
    return { cooling: false, remainingSec: 0, lastError: null };
  }
  return { cooling: true, remainingSec: rem, lastError: entry.lastError };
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
    const row = db
      .prepare("SELECT value FROM engine_settings WHERE key = ?")
      .get(STATS_SETTINGS_KEY) as { value?: string } | undefined;
    if (row?.value) {
      const parsed = JSON.parse(row.value) as Partial<Record<AiRoleId, Partial<AiRoleRuntimeStat>>>;
      for (const roleId of Object.keys(base) as AiRoleId[]) {
        const s = parsed?.[roleId];
        if (!s) continue;
        base[roleId] = {
          roleId,
          calls: Number(s.calls || 0),
          approved: Number(s.approved || 0),
          rejected: Number(s.rejected || 0),
          lastRunAt: s.lastRunAt || null,
          lastProvider: s.lastProvider || null,
          lastModel: s.lastModel || null,
          lastSummary: s.lastSummary || null,
        };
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
    const row = db
      .prepare("SELECT value FROM engine_settings WHERE key = ?")
      .get(SETTINGS_KEY) as { value?: string } | undefined;
    if (row?.value) {
      const saved = JSON.parse(row.value) as Partial<Record<AiRoleId, Partial<AiRoleConfig>>>;
      for (const roleId of Object.keys(result) as AiRoleId[]) {
        const patch = saved?.[roleId];
        if (!patch) continue;
        if (patch.primaryProvider && PROVIDER_CATALOG[patch.primaryProvider]) {
          result[roleId].primaryProvider = patch.primaryProvider;
        }
        if (typeof patch.primaryModel === "string" && patch.primaryModel.trim()) {
          result[roleId].primaryModel = patch.primaryModel.trim();
        }
        if (Array.isArray(patch.fallbackChain) && patch.fallbackChain.length > 0) {
          result[roleId].fallbackChain = patch.fallbackChain.filter((p): p is AiProviderId => Boolean(PROVIDER_CATALOG[p]));
        }
        if (typeof patch.enabled === "boolean") {
          result[roleId].enabled = patch.enabled;
        }
      }
    }
  } catch {
    /* fallback to defaults safely */
  }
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
      const validModels = PROVIDER_CATALOG[patch.primaryProvider].models.map((m) => m.id);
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
      availableModels: meta.models,
    };
  });
}

export function getParallelAiWorkerSlots(): Array<{ provider: AiProviderId; model: string }> {
  const slots: Array<{ provider: AiProviderId; model: string }> = [];
  const pushIfReady = (provider: AiProviderId, model: string) => {
    if (!getEnvKeyForProvider(provider)) return;
    if (isProviderCoolingDown(provider).cooling) return;
    slots.push({ provider, model });
  };

  pushIfReady("gemini", "gemini-4-hydrogen");
  pushIfReady("openai", "gpt-5-mini");
  pushIfReady("claude", "claude-sonnet-5-5");
  pushIfReady("deepseek", "deepseek-chat");
  pushIfReady("grok", "grok-4-fast");

  if (getEnvKeyForProvider("openrouter") && !isProviderCoolingDown("openrouter").cooling) {
    for (const m of [
      "deepseek/deepseek-v4.1-flash",
      "google/gemini-4-hydrogen",
      "openai/gpt-5",
      "anthropic/claude-opus-5",
      "qwen/qwen4-35b",
      "meta-llama/llama-4-maverick",
      "mistralai/mistral-large-instruct",
      "x-ai/grok-4.1-fast",
    ]) {
      slots.push({ provider: "openrouter", model: m });
    }
  }

  if (slots.length === 0) {
    slots.push({
      provider: "local_heuristic",
      model: PROVIDER_CATALOG.local_heuristic.models[0].id,
    });
  }
  return slots;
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

async function callSingleProviderJson<T>(
  provider: AiProviderId,
  model: string,
  systemPrompt: string,
  userPrompt: string,
  timeoutMs = 9000
): Promise<T | null> {
  if (provider === "local_heuristic") return null;
  const apiKey = getEnvKeyForProvider(provider);
  if (!apiKey) return null;
  const cd = isProviderCoolingDown(provider);
  if (cd.cooling) return null;

  try {
    if (provider === "gemini") {
      if (isGeminiQuotaCoolingDown("general")) return null;
      const ai = new GoogleGenAI({
        apiKey,
        httpOptions: { headers: { "User-Agent": "aistudio-build" } },
      });
      const res = await ai.models.generateContent({
        model: model || "gemini-4-hydrogen",
        contents: `${systemPrompt}\n\n${userPrompt}`,
        config: {
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          responseMimeType: "application/json",
        },
      });
      const text = (res.text || "").trim();
      const jsonStr = text.match(/\{[\s\S]*\}/)?.[0] || text;
      return JSON.parse(jsonStr) as T;
    }

    if (provider === "claude") {
      const resp = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        signal: AbortSignal.timeout(timeoutMs),
        headers: {
          "Content-Type": "application/json",
          "x-api-key": apiKey,
          "anthropic-version": "2023-06-01",
        },
        body: JSON.stringify({
          model: model || "claude-sonnet-5-5",
          max_tokens: 700,
          system: `${systemPrompt} Sadece gecerli JSON dondur.`,
          messages: [{ role: "user", content: userPrompt }],
        }),
      });
      if (resp.status === 429 || resp.status === 401 || resp.status === 403) {
        tripProviderCooldown("claude", `HTTP ${resp.status}`, resp.status === 429 ? 300 : 900);
        return null;
      }
      if (!resp.ok) return null;
      const data = (await resp.json()) as any;
      const rawText = String(data?.content?.[0]?.text || "");
      const m = rawText.match(/\{[\s\S]*\}/);
      return m ? (JSON.parse(m[0]) as T) : null;
    }

    const endpointMap: Record<"openai" | "openrouter" | "deepseek" | "grok", string> = {
      openai: "https://api.openai.com/v1/chat/completions",
      openrouter: "https://openrouter.ai/api/v1/chat/completions",
      deepseek: "https://api.deepseek.com/chat/completions",
      grok: "https://api.x.ai/v1/chat/completions",
    };

    const endpoint = endpointMap[provider];
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    };
    if (provider === "openrouter") {
      headers["HTTP-Referer"] = process.env.APP_URL || "https://core-stream-engine.local";
      headers["X-Title"] = "Core Stream Engine";
    }

    const candidateModels =
      provider === "openai"
        ? Array.from(new Set([model, "gpt-5", "gpt-5-mini"]))
        : provider === "openrouter"
        ? Array.from(new Set([model, "openai/gpt-5", "openrouter/auto"]))
        : [model];

    for (const candidateModel of candidateModels) {
      for (const useJsonFormat of [true, false]) {
        const bodyPayload: Record<string, any> = {
          model: candidateModel,
          messages: [
            { role: "system", content: `${systemPrompt} Sadece geçerli JSON döndür.` },
            { role: "user", content: userPrompt },
          ],
        };
        if (useJsonFormat) {
          bodyPayload.response_format = { type: "json_object" };
        }

        const resp = await fetch(endpoint, {
          method: "POST",
          signal: AbortSignal.timeout(timeoutMs),
          headers,
          body: JSON.stringify(bodyPayload),
        });

        if (resp.status === 429 || resp.status === 401 || resp.status === 403) {
          tripProviderCooldown(provider, `HTTP ${resp.status}`, resp.status === 429 ? 300 : 900);
          return null;
        }
        if (resp.ok) {
          const payload = (await resp.json()) as any;
          const content = String(payload?.choices?.[0]?.message?.content || "");
          const m = content.match(/\{[\s\S]*\}/);
          if (m) return JSON.parse(m[0]) as T;
          break;
        }
        // Only retry without response_format or next fallback model on HTTP 400/404/422
        if (resp.status !== 400 && resp.status !== 404 && resp.status !== 422) {
          return null;
        }
      }
    }
    return null;
  } catch (err: any) {
    if (provider === "gemini" && isQuotaOrRateLimitError(err)) {
      tripGeminiCooldown("general", err);
    } else if (/429|quota|rate/i.test(String(err?.message || ""))) {
      tripProviderCooldown(provider, err?.message || "rate limit", 180);
    }
    return null;
  }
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

  const orderedProviders: Array<{ provider: AiProviderId; model: string }> = [
    ...(preferredOverride && preferredOverride.provider !== "local_heuristic" ? [preferredOverride] : []),
    { provider: roleCfg.primaryProvider, model: roleCfg.primaryModel },
    ...roleCfg.fallbackChain
      .filter((p) => p !== roleCfg.primaryProvider)
      .map((p) => ({
        provider: p,
        model:
          p === "openrouter" && roleCfg.fallbackOpenRouterModel
            ? roleCfg.fallbackOpenRouterModel
            : PROVIDER_CATALOG[p].models[0].id,
      })),
  ];

  const skill = getRoleSkillSpec(roleId);
  const governedSystemPrompt = skill.loaded
    ? `[AJAN SKILL DOSYASI: ${skill.fileName}]\n${skill.rules}\n\n[GÖREV TALİMATI]\n${systemPrompt}`
    : systemPrompt;

  for (const step of orderedProviders) {
    if (step.provider === "local_heuristic") break;
    if (!getEnvKeyForProvider(step.provider)) continue;
    const out = await callSingleProviderJson<T>(step.provider, step.model, governedSystemPrompt, userPrompt);
    if (out) {
      recordAiRoleExecution(roleId, step.provider, step.model, "neutral");
      return { data: out, provider: step.provider, model: step.model };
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

  // Hard rule gate: never admit archive.org, GitHub non-media pages, YouTube watch, or SetPlay HTML embeds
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
      reason: "Doğrudan oynatılabilir akış olarak yerel AI kuralı ile doğrulandı",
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
Tip ipucu: ${candidate.type || "auto"}
Cozunurluk: ${candidate.resolution || "Bilinmiyor"} | Bitrate: ${candidate.bitrateKbps ?? "N/A"} kbps

JSON: {"approved": boolean, "reason": string, "title": string, "category": string, "type": "live_tv|movie|series|news|radio", "quality": string, "country": string, "audio_lang": "dublaj|altyazili|yerli|orijinal", "platform_brand": string|null, "confidence": number}`,
    heuristicRun,
    candidate.preferredProvider
  );

  const d = res.data;
  const fallback = heuristicRun();
  const validType = (["live_tv", "movie", "series", "news", "radio"].includes(String(d.type || ""))
    ? d.type
    : fallback.type) as StreamPreAdmitVerdict["type"];

  const approved = d.approved !== false;
  const finalTitle = String(d.title || fallback.title).slice(0, 140);
  const finalCategory = String(d.category || fallback.category).slice(0, 60);
  const rawLang = String(d.audio_lang || "").toLowerCase();
  const audioLang: VodAudioLang =
    rawLang === "dublaj" || rawLang === "altyazili" || rawLang === "yerli" || rawLang === "orijinal"
      ? (rawLang as VodAudioLang)
      : fallback.audioLang;
  const platformBrand =
    (typeof d.platform_brand === "string" && d.platform_brand.trim() ? d.platform_brand.trim() : null) ||
    fallback.platformBrand;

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
    if (isBlockedMediaDomainOrUrl(j.url) || /\/(login|register|signup|privacy|terms|contact|about|tag\/|author\/|wp-login)/i.test(j.url)) {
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
