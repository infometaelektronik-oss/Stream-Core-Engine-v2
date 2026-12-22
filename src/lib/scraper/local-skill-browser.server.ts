// 100% Local Autonomous Skill-Based Scraping Engine (Zero external APIs, Zero BrowserAct servers, Zero human pause).
// Implements the open-source control-flow ideas adapted for our own server + local Playwright Chromium + SQLite:
// - Page-state classification (`ready`, `js_shell`, `rate_limited`, `blocked_challenge`, `empty`, `not_found`)
// - Per-domain Skill Forge registry (remembers best working local strategy + success/block telemetry)
// - Fully autonomous escalation (`http_static` -> `playwright_dom` / `playwright_network` -> cooldown + auto-requeue)
// - Strict movie/series filtering (no music/shorts/trailers), 1 record per episode, cross-source merge keys

import { canonicalizeMediaUrl, isStrictMovieOrSeriesItem } from "./adaptive-recon.server";
import { cleanTitle } from "./regex.server";
import { getRawDb } from "../db";

export type LocalStrategy = "http_static" | "playwright_dom" | "playwright_network";

export type LocalPageState =
  | "ready"
  | "js_shell"
  | "rate_limited"
  | "blocked_challenge"
  | "empty"
  | "not_found";

export type AutonomousActionKind =
  | "accept"
  | "switch_strategy"
  | "cooldown_and_requeue"
  | "skip_permanent";

export interface AutonomousDecision {
  action: AutonomousActionKind;
  nextStrategy: LocalStrategy | null;
  cooldownSec: number;
  reason: string;
}

export interface SiteSkillProfile {
  domain: string;
  preferredStrategy: LocalStrategy;
  strategyStats: Record<LocalStrategy, { ok: number; fail: number; blocked: number; avgMs: number }>;
  lastState: LocalPageState | null;
  cooldownUntilMs: number;
  updatedAt: string;
}

export interface LocalMediaItem {
  title: string;
  type: "movie" | "series";
  url: string;
  streamUrl?: string | null;
  posterUrl?: string | null;
  seasonNumber?: number | null;
  episodeNumber?: number | null;
  source?: string | null;
  canonicalKey: string;
}

export interface SkillStoreAdapter {
  loadAll(): Record<string, SiteSkillProfile>;
  saveAll(data: Record<string, SiteSkillProfile>): void;
}

const DEFAULT_STRATEGIES: LocalStrategy[] = ["http_static", "playwright_dom", "playwright_network"];
const SKILL_STORE_KEY = "local_site_skills_v1";
const MAX_STORED_DOMAINS = 300;
const FLUSH_DEBOUNCE_MS = 5000;

let memorySkills: Record<string, SiteSkillProfile> | null = null;
let lastLoadedAt = 0;
let flushTimer: ReturnType<typeof setTimeout> | null = null;

function defaultStore(): SkillStoreAdapter {
  return {
    loadAll() {
      try {
        const row = getRawDb()
          .prepare("SELECT value FROM engine_settings WHERE key = ?")
          .get(SKILL_STORE_KEY) as { value?: string } | undefined;
        if (!row?.value) return {};
        const parsed = JSON.parse(row.value);
        return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
      } catch {
        return {};
      }
    },
    saveAll(data: Record<string, SiteSkillProfile>) {
      try {
        getRawDb()
          .prepare("INSERT OR REPLACE INTO engine_settings (key, value, updated_at) VALUES (?, ?, ?)")
          .run(SKILL_STORE_KEY, JSON.stringify(data), new Date().toISOString());
      } catch {
        // Never crash worker loop on telemetry flush failures
      }
    },
  };
}

let activeStore: SkillStoreAdapter | null = null;

export function configureLocalSkillStore(store: SkillStoreAdapter | null): void {
  activeStore = store;
  memorySkills = null;
  lastLoadedAt = 0;
  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
}

function getSkillsMap(): Record<string, SiteSkillProfile> {
  const now = Date.now();
  if (!memorySkills || now - lastLoadedAt > 60_000) {
    const store = activeStore ?? defaultStore();
    memorySkills = store.loadAll();
    lastLoadedAt = now;
  }
  return memorySkills;
}

function scheduleFlush(): void {
  if (activeStore) {
    if (memorySkills) activeStore.saveAll(memorySkills);
    return;
  }
  if (flushTimer) return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    if (!memorySkills) return;
    // Keep table bounded to the most recently updated domains
    const entries = Object.entries(memorySkills);
    if (entries.length > MAX_STORED_DOMAINS) {
      entries.sort((a, b) => Date.parse(b[1].updatedAt || "0") - Date.parse(a[1].updatedAt || "0"));
      memorySkills = Object.fromEntries(entries.slice(0, MAX_STORED_DOMAINS));
    }
    (activeStore ?? defaultStore()).saveAll(memorySkills);
  }, FLUSH_DEBOUNCE_MS);
  if (typeof flushTimer.unref === "function") flushTimer.unref();
}

export function normalizeSkillDomain(rawUrlOrDomain: string): string {
  const raw = (rawUrlOrDomain || "").trim().toLowerCase();
  if (!raw) return "";
  try {
    const u = raw.includes("://") ? new URL(raw) : new URL(`https://${raw}`);
    return u.hostname.replace(/^www\./, "");
  } catch {
    return raw.replace(/^www\./, "").split("/")[0] || "";
  }
}

function emptyStats(): SiteSkillProfile["strategyStats"] {
  return {
    http_static: { ok: 0, fail: 0, blocked: 0, avgMs: 0 },
    playwright_dom: { ok: 0, fail: 0, blocked: 0, avgMs: 0 },
    playwright_network: { ok: 0, fail: 0, blocked: 0, avgMs: 0 },
  };
}

/**
 * Classify a fetched page response into a deterministic state so the crawler can pick
 * the next local strategy or cool down/requeue automatically without human intervention.
 */
export function classifyLocalPageState(status: number, html: string | null | undefined): LocalPageState {
  if (status === 404 || status === 410) return "not_found";
  if (status === 429 || status === 503) return "rate_limited";

  const trimmed = (html || "").trim();
  if (status === 403) return "blocked_challenge";
  if (!trimmed) return "empty";

  if (trimmed.length < 40_000) {
    if (
      /(cf-chl|challenge-platform|just a moment|attention required|checking your browser|ddos-guard|cf-turnstile|g-recaptcha|h-captcha|verify you are human|bot verification|access denied)/i.test(
        trimmed
      )
    ) {
      return "blocked_challenge";
    }
  }

  if (trimmed.length < 180) return "empty";

  // Detect SPA / dynamic player shells with almost no readable text yet valid script tags
  if (trimmed.length < 12_000 && /<script[\s>]/i.test(trimmed)) {
    const textOnly = trimmed
      .replace(/<(?:script|style)[\s\S]*?<\/(?:script|style)>/gi, " ")
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (textOnly.length < 80 || /id=["'](?:root|app|__next|__nuxt)["']/i.test(trimmed)) {
      return "js_shell";
    }
  }

  return "ready";
}

function strategyScore(s: { ok: number; fail: number; blocked: number; avgMs: number }): number {
  const total = s.ok + s.fail + s.blocked;
  if (total === 0) return 0;
  const successRate = s.ok / total;
  const speedBonus = s.avgMs > 0 ? Math.max(0, 1 - s.avgMs / 15_000) * 0.15 : 0;
  return successRate - (s.blocked / total) * 0.35 + speedBonus;
}

/** Return the learned local strategy plan for a domain (never hits external APIs). */
export function getSiteSkillPlan(
  urlOrDomain: string,
  nowMs = Date.now()
): {
  domain: string;
  preferredStrategy: LocalStrategy;
  orderedStrategies: LocalStrategy[];
  inCooldown: boolean;
  cooldownRemainingSec: number;
  skipStaticFirst: boolean;
} {
  const domain = normalizeSkillDomain(urlOrDomain);
  const profile = domain ? getSkillsMap()[domain] : undefined;

  if (!profile) {
    return {
      domain,
      preferredStrategy: "http_static",
      orderedStrategies: [...DEFAULT_STRATEGIES],
      inCooldown: false,
      cooldownRemainingSec: 0,
      skipStaticFirst: false,
    };
  }

  const ordered = [...DEFAULT_STRATEGIES].sort((a, b) => {
    const diff = strategyScore(profile.strategyStats[b]) - strategyScore(profile.strategyStats[a]);
    if (Math.abs(diff) > 0.05) return diff;
    if (a === profile.preferredStrategy) return -1;
    if (b === profile.preferredStrategy) return 1;
    return DEFAULT_STRATEGIES.indexOf(a) - DEFAULT_STRATEGIES.indexOf(b);
  });

  const cooldownRemainingSec =
    profile.cooldownUntilMs > nowMs ? Math.ceil((profile.cooldownUntilMs - nowMs) / 1000) : 0;
  const httpStats = profile.strategyStats.http_static;
  const httpTotal = httpStats.ok + httpStats.fail + httpStats.blocked;
  const skipStaticFirst =
    (profile.preferredStrategy === "playwright_network" || profile.preferredStrategy === "playwright_dom") &&
    httpTotal >= 3 &&
    httpStats.ok / httpTotal < 0.2;

  return {
    domain,
    preferredStrategy: ordered[0] || "http_static",
    orderedStrategies: ordered,
    inCooldown: cooldownRemainingSec > 0,
    cooldownRemainingSec,
    skipStaticFirst,
  };
}

/** Update the local Skill Forge registry after each fetch/extraction attempt. */
export function recordSiteSkillOutcome(input: {
  urlOrDomain: string;
  strategy: LocalStrategy;
  state: LocalPageState;
  ms?: number;
  nowMs?: number;
}): SiteSkillProfile | null {
  const domain = normalizeSkillDomain(input.urlOrDomain);
  if (!domain) return null;

  const nowMs = input.nowMs ?? Date.now();
  const map = getSkillsMap();
  const profile: SiteSkillProfile = map[domain] ?? {
    domain,
    preferredStrategy: "http_static",
    strategyStats: emptyStats(),
    lastState: null,
    cooldownUntilMs: 0,
    updatedAt: new Date(nowMs).toISOString(),
  };

  if (!profile.strategyStats[input.strategy]) {
    profile.strategyStats = { ...emptyStats(), ...profile.strategyStats };
  }
  const bucket = profile.strategyStats[input.strategy];
  const ms = Math.max(0, Math.round(input.ms ?? 0));

  if (input.state === "ready") {
    bucket.ok += 1;
    bucket.avgMs = bucket.avgMs > 0 ? Math.round(bucket.avgMs * 0.7 + ms * 0.3) : ms;
    profile.cooldownUntilMs = 0;
  } else if (input.state === "blocked_challenge" || input.state === "rate_limited") {
    bucket.blocked += 1;
    const penaltySec = input.state === "rate_limited" ? 180 : 300;
    const escalatedSec = Math.min(1800, penaltySec * Math.min(4, Math.max(1, Math.floor(bucket.blocked / 2))));
    profile.cooldownUntilMs = Math.max(profile.cooldownUntilMs, nowMs + escalatedSec * 1000);
  } else if (input.state === "js_shell" || input.state === "empty") {
    bucket.fail += 1;
  }

  profile.lastState = input.state;
  profile.updatedAt = new Date(nowMs).toISOString();

  // Recompute preferred strategy from rolling telemetry
  let best: LocalStrategy = profile.preferredStrategy;
  let bestScore = -Infinity;
  for (const s of DEFAULT_STRATEGIES) {
    const sc = strategyScore(profile.strategyStats[s]);
    if (profile.strategyStats[s].ok > 0 && sc > bestScore) {
      bestScore = sc;
      best = s;
    }
  }
  profile.preferredStrategy = best;

  map[domain] = profile;
  scheduleFlush();
  return profile;
}

/**
 * Fully autonomous next-step decision (NEVER pauses for a human operator).
 * Switches local strategies first; if exhausted or blocked/rate-limited, cools down and requeues automatically.
 */
export function decideNextAutonomousAction(input: {
  state: LocalPageState;
  currentStrategy: LocalStrategy;
  triedStrategies: LocalStrategy[];
  orderedStrategies?: LocalStrategy[];
  attempts?: number;
}): AutonomousDecision {
  if (input.state === "ready") {
    return {
      action: "accept",
      nextStrategy: null,
      cooldownSec: 0,
      reason: "Sayfa hazır",
    };
  }

  if (input.state === "not_found") {
    return {
      action: "skip_permanent",
      nextStrategy: null,
      cooldownSec: 0,
      reason: "Kalıcı 404/410 yanıtı",
    };
  }

  if (input.state === "rate_limited") {
    const cooldownSec = Math.min(900, 120 * Math.max(1, (input.attempts ?? 0) + 1));
    return {
      action: "cooldown_and_requeue",
      nextStrategy: null,
      cooldownSec,
      reason: "Hız sınırı (429/503) — otomatik bekleme ve yeniden sıraya alma",
    };
  }

  const tried = new Set<LocalStrategy>([...input.triedStrategies, input.currentStrategy]);
  const order = input.orderedStrategies?.length ? input.orderedStrategies : DEFAULT_STRATEGIES;
  const next = order.find((s) => !tried.has(s)) ?? null;

  if (next && (input.state === "js_shell" || input.state === "empty" || input.state === "blocked_challenge")) {
    return {
      action: "switch_strategy",
      nextStrategy: next,
      cooldownSec: 0,
      reason: `Yerel yöntem değiştirildi: ${input.currentStrategy} -> ${next} (${input.state})`,
    };
  }

  const cooldownSec = input.state === "blocked_challenge" ? 300 : 120;
  return {
    action: "cooldown_and_requeue",
    nextStrategy: null,
    cooldownSec,
    reason:
      input.state === "blocked_challenge"
        ? "Bot koruması/CAPTCHA aşılamadı — insan beklemeden soğutmaya alındı ve sonraki işe geçildi"
        : "Boş/eksik içerik — otomatik yeniden sıraya alındı",
  };
}

export function extractEpisodeNumbers(
  text: string,
  url?: string
): { seasonNumber: number | null; episodeNumber: number | null } {
  const sample = `${text || ""} ${url || ""}`;
  let seasonNumber: number | null = null;
  let episodeNumber: number | null = null;

  const sxe = sample.match(/\bS(\d{1,2})\s*[-_. ]?\s*E(\d{1,4})\b/i);
  if (sxe) {
    seasonNumber = parseInt(sxe[1], 10);
    episodeNumber = parseInt(sxe[2], 10);
  } else {
    const trSeason =
      sample.match(/\b(\d{1,2})\s*\.?\s*sezon\b/i) ||
      sample.match(/\bsezon[\s_-]*(\d{1,2})\b/i) ||
      sample.match(/[?&](?:sezon|season|activeseasonnumber)=(\d{1,2})\b/i);
    const trEp =
      sample.match(/\b(\d{1,4})\s*\.?\s*b[oö]l[uü]m\b/i) ||
      sample.match(/\b(?:bolum|episode|ep)[\s_/-]*(\d{1,4})\b/i) ||
      sample.match(/\/bolum\/(\d{1,4})(?:\/|$|-)/i);
    if (trSeason) seasonNumber = parseInt(trSeason[1], 10);
    if (trEp) episodeNumber = parseInt(trEp[1], 10);
  }

  if (seasonNumber !== null && (!Number.isFinite(seasonNumber) || seasonNumber < 1 || seasonNumber > 99)) {
    seasonNumber = null;
  }
  if (episodeNumber !== null && (!Number.isFinite(episodeNumber) || episodeNumber < 1 || episodeNumber > 9999)) {
    episodeNumber = null;
  }
  if (seasonNumber === null && episodeNumber !== null) {
    seasonNumber = 1;
  }
  return { seasonNumber, episodeNumber };
}

/**
 * Strip episode/season/part/quality suffixes before cleanTitle() to build a deterministic
 * cross-source merge key so identical movies or single series episodes collapse into one record.
 */
export function computeCanonicalMediaKey(input: {
  title: string;
  type: "movie" | "series" | "news" | "program";
  seasonNumber?: number | null;
  episodeNumber?: number | null;
}): string | null {
  if (input.type !== "movie" && input.type !== "series") return null;
  const preStripped = (input.title || "")
    .replace(/\bS\d{1,2}\s*[-_. ]?\s*E\d{1,4}\b/gi, " ")
    .replace(/\b\d{1,2}\s*\.?\s*sezon\b/gi, " ")
    .replace(/\b\d{1,4}\s*\.?\s*b[oö]l[uü]m\b/gi, " ")
    .replace(/\b(?:sezon|season|bolum|bölüm|episode|ep)\s*\.?\s*\d{1,4}\b/gi, " ")
    .replace(/\b(?:part|k[ıi]s[ıi]m|par[çc]a)\s*\.?\s*\d{1,2}\b/gi, " ");
  let base = cleanTitle(preStripped)
    .toLowerCase()
    .replace(/\b(?:1080p|720p|480p|4k|uhd|fhd|hd|full\s*hd|t[üu]rk[çc]e|dublaj|altyaz[ıi]l[ıi]|tek\s*par[çc]a|izle)\b/gi, " ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

  if (input.type === "series" && input.episodeNumber !== null && input.episodeNumber !== undefined) {
    const trailingEpRe = new RegExp(`\\s+${input.episodeNumber}$`);
    if (trailingEpRe.test(base)) {
      base = base.replace(trailingEpRe, "").trim();
    }
  }

  if (!base || base.length < 2) return null;
  if (input.type === "movie") {
    return `movie:${base}`;
  }
  const season = input.seasonNumber ?? null;
  const episode = input.episodeNumber ?? null;
  if (season !== null && episode !== null) {
    return `series:${base}:s${String(season).padStart(2, "0")}e${String(episode).padStart(3, "0")}`;
  }
  return `series:${base}`;
}

function parsePositiveInt(raw: unknown): number | null {
  if (typeof raw === "number" && Number.isInteger(raw) && raw > 0) return raw;
  if (typeof raw === "string" && /^\d+$/.test(raw.trim())) {
    const n = parseInt(raw.trim(), 10);
    return n > 0 ? n : null;
  }
  return null;
}

/**
 * Normalize discovered media records locally:
 * - Strictly excludes music, short films, and trailers (`isStrictMovieOrSeriesItem`).
 * - Keeps 1 record per episode (`title`, `seasonNumber`, `episodeNumber`, `url`).
 * - Merges identical movies or episodes coming from multiple sources via `canonicalKey`.
 */
export function normalizeLocalMediaItems(
  rawItems: Array<Record<string, unknown>>,
  fallbackBaseUrl: string,
  sourceName = "Yerel Tarayıcı"
): LocalMediaItem[] {
  const byKey = new Map<string, LocalMediaItem>();
  for (const r of rawItems) {
    const rawTitle = String(r.title ?? r.name ?? "").trim();
    const rawPageUrl = String(r.url ?? r.link ?? r.href ?? r.page_url ?? r.stream_url ?? r.streamUrl ?? "").trim();
    const rawStreamUrl = String(r.stream_url ?? r.streamUrl ?? r.video_url ?? r.m3u8 ?? "").trim();
    const rawPosterUrl = String(r.poster ?? r.poster_url ?? r.posterUrl ?? r.image ?? "").trim();
    const rawType = String(r.type ?? r.media_type ?? "").trim().toLowerCase();
    const rawSchema = typeof r.schemaType === "string" ? r.schemaType : null;
    const rawDuration = typeof r.durationSeconds === "number" ? r.durationSeconds : null;

    const canonUrl = canonicalizeMediaUrl(rawPageUrl, fallbackBaseUrl);
    if (!rawTitle || !canonUrl) continue;

    if (!isStrictMovieOrSeriesItem(rawTitle, canonUrl, { schemaType: rawSchema, durationSeconds: rawDuration })) {
      continue;
    }

    const explicitSeason = parsePositiveInt(r.season_number ?? r.seasonNumber ?? r.season);
    const explicitEpisode = parsePositiveInt(r.episode_number ?? r.episodeNumber ?? r.episode);
    const extracted = extractEpisodeNumbers(rawTitle, canonUrl);
    const seasonNumber = explicitSeason ?? extracted.seasonNumber;
    const episodeNumber = explicitEpisode ?? extracted.episodeNumber;

    const isSeries =
      rawType === "series" ||
      rawType === "tvseries" ||
      rawType === "episode" ||
      rawType === "show" ||
      rawType === "dizi" ||
      episodeNumber !== null ||
      /\/(?:dizi|diziler|bolum)\//i.test(canonUrl);

    const mediaType: "movie" | "series" = isSeries ? "series" : "movie";
    const canonStreamUrl = rawStreamUrl ? canonicalizeMediaUrl(rawStreamUrl, fallbackBaseUrl) : null;
    const canonPosterUrl = rawPosterUrl ? canonicalizeMediaUrl(rawPosterUrl, fallbackBaseUrl) : null;

    const canonicalKey =
      computeCanonicalMediaKey({
        title: rawTitle,
        type: mediaType,
        seasonNumber,
        episodeNumber,
      }) || `${mediaType}:${canonUrl}`;

    const candidate: LocalMediaItem = {
      title: rawTitle.replace(/\s+/g, " ").trim(),
      type: mediaType,
      url: canonUrl,
      streamUrl: canonStreamUrl,
      posterUrl: canonPosterUrl,
      seasonNumber,
      episodeNumber,
      source: typeof r.source === "string" && r.source.trim() ? r.source.trim() : sourceName,
      canonicalKey,
    };

    const existing = byKey.get(canonicalKey);
    if (!existing) {
      byKey.set(canonicalKey, candidate);
    } else {
      byKey.set(canonicalKey, {
        ...existing,
        streamUrl: existing.streamUrl || candidate.streamUrl,
        posterUrl: existing.posterUrl || candidate.posterUrl,
        seasonNumber: existing.seasonNumber ?? candidate.seasonNumber,
        episodeNumber: existing.episodeNumber ?? candidate.episodeNumber,
      });
    }
  }

  return Array.from(byKey.values());
}

/** Snapshot of learned site skills for diagnostics/logging. */
export function getLocalSkillSummary(): {
  domainCount: number;
  playwrightPreferredCount: number;
  coolingCount: number;
} {
  const now = Date.now();
  const profiles = Object.values(getSkillsMap());
  return {
    domainCount: profiles.length,
    playwrightPreferredCount: profiles.filter(
      (p) => p.preferredStrategy === "playwright_dom" || p.preferredStrategy === "playwright_network"
    ).length,
    coolingCount: profiles.filter((p) => p.cooldownUntilMs > now).length,
  };
}
