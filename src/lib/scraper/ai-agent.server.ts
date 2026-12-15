// Standalone AI Maintenance Agent (1.10).
// Decoupled from scraper UI and workers; communicates strictly via DB & queue APIs.
import { GoogleGenAI, Type, ThinkingLevel } from "@google/genai";
import {
  getRawDb,
  enqueueCrawlJobs,
  quarantineStream,
  recordDomainOutcome,
  extractDomainHost,
  autoDeleteDeadStream,
  isCorruptionError,
  ensureHealthyDbOrRecover,
} from "../db";
import { deduplicateLiveChannelsInDb } from "./channel-resolver";
import {
  isGeminiQuotaCoolingDown,
  isQuotaOrRateLimitError,
  tripGeminiCooldown,
} from "./gemini-quota.server";
import { runRoleStructuredTask } from "./ai-router.server";
import { isBlockedMediaDomainOrUrl } from "../url-blocklist";

export interface AiAgentSummary {
  skipped: boolean;
  reason?: string;
  replacementEnqueued: number;
  episodeGapsEnqueued: number;
  domainsPenalized: number;
  mismatchesQuarantined: number;
}

const MAX_TOTAL_ENQUEUE = 50;
const MAX_QUARANTINE = 20;
const MODEL_NAME = "gemini-4-hydrogen";

function createAiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: { "User-Agent": "aistudio-build" },
    },
  });
}

function logDecision(level: "info" | "ok" | "warn", message: string, meta?: Record<string, unknown>) {
  try {
    const db = getRawDb();
    db.prepare(
      `INSERT INTO scraper_logs (level, phase, message, meta, created_at)
       VALUES (?, 'ai_agent', ?, ?, ?)`
    ).run(level, message, JSON.stringify(meta || {}), new Date().toISOString());
  } catch {
    /* keep agent non-fatal */
  }
}

/**
 * Detects missing episode gaps inside multi-episode Turkish series in the DB
 * and builds candidate probe URLs based on the series' observed URL template.
 */
function findSeriesEpisodeGapJobs(limit = 15): Array<{ url: string; referer: string; depth: number; idPrefix: string }> {
  const db = getRawDb();
  const rows = db
    .prepare(
      `SELECT title, source_website, stream_url
       FROM autonomous_streams
       WHERE type = 'series'
         AND status = 'active'
         AND source_website LIKE 'http%'
       ORDER BY updated_at DESC
       LIMIT 350`
    )
    .all() as Array<{ title: string; source_website: string; stream_url: string }>;

  const groups = new Map<
    string,
    Array<{ ep: number; url: string; title: string }>
  >();

  for (const r of rows) {
    const m =
      r.title.match(/^(.*?)\s+(\d{1,3})\.?\s*B[oö]l[uü]m/i) ||
      r.source_website.match(/^(.*?)\/.*?(\d{1,3})-bolum/i);
    if (!m) continue;
    const seriesKey = m[1].toLowerCase().replace(/[^a-z0-9ğüşıöç]+/g, "");
    const ep = parseInt(m[2], 10);
    if (!seriesKey || !Number.isFinite(ep) || ep < 1 || ep > 500) continue;
    const arr = groups.get(seriesKey) || [];
    arr.push({ ep, url: r.source_website, title: r.title });
    groups.set(seriesKey, arr);
  }

  const jobs: Array<{ url: string; referer: string; depth: number; idPrefix: string }> = [];
  for (const [, entries] of groups) {
    if (jobs.length >= limit) break;

    const existingEps = new Set(entries.map((e) => e.ep));
    const maxEp = Math.max(...existingEps);
    const templateEntry = entries.find((e) => new RegExp(`(?:-|/)${e.ep}(?:-bolum|/|$)`, "i").test(e.url));
    if (!templateEntry) continue;

    // Always scan starting from Episode 1 up to maxEp + 2 so early episodes are never skipped
    for (let ep = 1; ep <= Math.min(maxEp + 2, 120); ep++) {
      if (existingEps.has(ep) || jobs.length >= limit) continue;
      const candidateUrl = templateEntry.url.replace(
        new RegExp(`(-|/)${templateEntry.ep}(-bolum|/|$)`, "i"),
        `$1${ep}$2`
      );
      if (candidateUrl !== templateEntry.url && /^https?:\/\//i.test(candidateUrl)) {
        jobs.push({
          url: candidateUrl,
          referer: templateEntry.url,
          depth: 1,
          idPrefix: "ai_ep_gap",
        });
      }
    }
  }

  return jobs;
}

/**
 * Penalizes domains showing chronic ban/timeout/dead ratios in source_reliability.
 */
function penalizeChronicFailingDomains(): number {
  const db = getRawDb();
  const rows = db
    .prepare(
      `SELECT domain, score, success_count, ban_count, timeout_count, dead_count, cooldown_until
       FROM source_reliability
       WHERE score < 35
         AND (ban_count >= 5 OR timeout_count >= 10)
         AND (cooldown_until IS NULL OR cooldown_until < ?)
       LIMIT 10`
    )
    .all(new Date().toISOString()) as Array<{
    domain: string;
    score: number;
    success_count: number;
    ban_count: number;
    timeout_count: number;
    dead_count: number;
  }>;

  let penalized = 0;
  for (const row of rows) {
    if (/(fastplay|setplay|hotstream|hdfilmcehennemi|hdonlineizle|infilmizle|ddizi|trdiziizle|puhutv|showtv|kanald|trt)/i.test(row.domain)) {
      continue;
    }
    recordDomainOutcome(row.domain, row.ban_count >= row.timeout_count ? "ban" : "timeout", {
      retryAfterSec: 1800,
    });
    penalized++;
    logDecision(
      "warn",
      `AI Ajan domain puanını düşürdü ve 30dk soğutmaya aldı: ${row.domain} (skor: ${row.score}, ban: ${row.ban_count}, timeout: ${row.timeout_count})`,
      { domain: row.domain, score: row.score }
    );
  }
  return penalized;
}

export async function runAiMaintenanceAgent(): Promise<AiAgentSummary> {
  const summary: AiAgentSummary = {
    skipped: false,
    replacementEnqueued: 0,
    episodeGapsEnqueued: 0,
    domainsPenalized: 0,
    mismatchesQuarantined: 0,
  };

  let remainingEnqueueBudget = MAX_TOTAL_ENQUEUE;
  let remainingQuarantineBudget = MAX_QUARANTINE;

  try {
    // Task 1: Penalize chronically failing/banned domains in DB
    summary.domainsPenalized = penalizeChronicFailingDomains();

    // Task 1b: Safe non-destructive deduplication (marks excess verified mirrors inactive without deleting user catalog)
    try {
      const dedup = deduplicateLiveChannelsInDb(5);
      if (dedup.removed > 0) {
        logDecision("ok", `AI Ajan Canlı TV yedek aynalarını düzenledi: ${dedup.removed} fazla ayna pasif yedek yapıldı.`, {
          removed: dedup.removed,
        });
      }
    } catch {}

    // Task 2: Find missing episode gaps from Episode 1 -> Latest for Turkish series
    const gapJobs = findSeriesEpisodeGapJobs(Math.min(30, remainingEnqueueBudget));
    if (gapJobs.length > 0) {
      const added = enqueueCrawlJobs(gapJobs);
      summary.episodeGapsEnqueued = added;
      remainingEnqueueBudget = Math.max(0, remainingEnqueueBudget - added);
      if (added > 0) {
        logDecision("ok", `AI Ajan 1. bölümden son bölüme eksik dizi bölümlerini tespit etti (${added} bölüm kuyruğa eklendi).`, {
          count: added,
        });
      }
    }

    // Task 3: Suggest replacement crawl pages for recently dead / quarantined TR streams (Gemini when available)
    const ai = !isGeminiQuotaCoolingDown("general") ? createAiClient() : null;
    if (ai && remainingEnqueueBudget > 0) {
      const deadTr = getRawDb()
        .prepare(
          `SELECT id, title, type, category, source_website, quarantine_reason
           FROM autonomous_streams
           WHERE geo_country = 'TR'
             AND status = 'quarantined'
           ORDER BY updated_at DESC
           LIMIT 8`
        )
        .all() as Array<{ id: string; title: string; type: string; category: string; source_website: string | null }>;

      if (deadTr.length > 0) {
        try {
          const response = await ai.models.generateContent({
            model: MODEL_NAME,
            contents: `Aşağıdaki Türkçe canlı TV / dizi / film yayınları şu an karantinada veya çevrimdışı.
Sadece resmi yayıncı veya güvenilir Türkçe portal (trt1.com.tr, showtv.com.tr, kanald.com.tr, atv.com.tr, star.tv, ddizi.tel, trdiziizle.tv, puhutv.com, hdfilmcehennemi.land, fullhdfilmizlesene.now) için en fazla 10 yeni tarama sayfası URL'si öner. Sadece tam HTTP/HTTPS URL ver, uydurma CDN linki verme, archive.org kullanma.
Kayıtlar:
${deadTr.map((d) => `- [${d.type}] ${d.title} (eski kaynak: ${d.source_website || "yok"})`).join("\n")}`,
            config: {
              thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
              responseMimeType: "application/json",
              responseSchema: {
                type: Type.OBJECT,
                properties: {
                  candidates: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        title: { type: Type.STRING },
                        pageUrl: { type: Type.STRING },
                      },
                      required: ["title", "pageUrl"],
                    },
                  },
                },
                required: ["candidates"],
              },
            },
          });

          const parsed = JSON.parse(response.text || "{}");
          const list = Array.isArray(parsed?.candidates) ? parsed.candidates : [];
          const validJobs = list
            .filter(
              (c: any) =>
                typeof c?.pageUrl === "string" &&
                /^https?:\/\//i.test(c.pageUrl) &&
                !isBlockedMediaDomainOrUrl(c.pageUrl)
            )
            .slice(0, Math.min(10, remainingEnqueueBudget))
            .map((c: any) => ({
              url: c.pageUrl.trim(),
              referer: `https://${extractDomainHost(c.pageUrl)}/`,
              depth: 1,
              idPrefix: "ai_rep",
            }));

          if (validJobs.length > 0) {
            const added = enqueueCrawlJobs(validJobs);
            summary.replacementEnqueued = added;
            remainingEnqueueBudget = Math.max(0, remainingEnqueueBudget - added);
            if (added > 0) {
              logDecision("ok", `AI Ajan karantinadaki TR içerikler için ${added} yedek kaynak sayfası kuyruğa aldı.`, {
                added,
              });
            }
          }
        } catch (err: any) {
          if (isQuotaOrRateLimitError(err)) {
            tripGeminiCooldown("general", err);
          }
        }
      }
    }

    // Task 4: Detect title/category/URL mismatches in recently added active streams using assigned `active_guard` AI model
    if (remainingQuarantineBudget > 0) {
      const recentActive = getRawDb()
        .prepare(
          `SELECT id, title, type, category, stream_url, source_website
           FROM autonomous_streams
           WHERE status = 'active'
           ORDER BY created_at DESC
           LIMIT 15`
        )
        .all() as Array<{
        id: string;
        title: string;
        type: string;
        category: string | null;
        stream_url: string;
        source_website: string | null;
      }>;

      if (recentActive.length > 0) {
        const guardResult = await runRoleStructuredTask<{
          audit?: Array<{ id: string; mismatch: boolean; reason: string }>;
        }>(
          "active_guard",
          "Sen Aktif Yayınlar Koruma Ajanısın. Verilen akış kayıtlarında yalnızca açıkça tutarsız/saçma eşleşmeleri (örneğin başlık 'TRT 1' iken URL bambaşka oyun/müzik/archive.org olması veya fragman/kısa video olması) işaretle. Emin değilsen mismatch=false döndür.",
          `Kayıtlar:
${recentActive.map((r) => `- id=${r.id} | type=${r.type} | cat=${r.category || ""} | title="${r.title}" | url=${r.stream_url}`).join("\n")}
JSON: {"audit": [{"id": string, "mismatch": boolean, "reason": string}]}`,
          () => ({
            audit: recentActive
              .filter(
                (r) =>
                  isBlockedMediaDomainOrUrl(r.stream_url, null, r.category, r.id) ||
                  /\b(fragman|trailer|teaser|sample|promo)\b/i.test(`${r.title} ${r.stream_url}`)
              )
              .map((r) => ({
                id: r.id,
                mismatch: true,
                reason: "Engellenmiş kaynak veya fragman/kısa kesit eşleşmesi",
              })),
          })
        );

        const auditList = Array.isArray(guardResult.data?.audit) ? guardResult.data.audit : [];
        const validIdSet = new Set(recentActive.map((r) => r.id));

        for (const item of auditList) {
          if (remainingQuarantineBudget <= 0) break;
          if (!item?.mismatch || typeof item.id !== "string" || !validIdSet.has(item.id)) continue;
          const reason = String(item.reason || "AI tutarsızlık tespiti").slice(0, 180);
          quarantineStream(item.id, `[AI Ajan:${guardResult.model}] ${reason}`);
          summary.mismatchesQuarantined++;
          remainingQuarantineBudget--;
          logDecision("warn", `AI Ajan (${guardResult.provider}:${guardResult.model}) tutarsız akışı karantinaya aldı [${item.id}]: ${reason}`, {
            id: item.id,
            reason,
            model: guardResult.model,
          });
        }
      }
    }

    // Task 5: Run `catalog_audit` AI role on active VOD/catalog records missing metadata or needing taxonomy check
    try {
      const missingMetaRows = getRawDb()
        .prepare(
          `SELECT id, title, type, category, stream_url, release_year, broadcaster
           FROM autonomous_streams
           WHERE status = 'active'
             AND type IN ('movie', 'series')
             AND (release_year IS NULL OR broadcaster IS NULL OR category IS NULL OR category = 'Diğer')
           ORDER BY updated_at DESC
           LIMIT 12`
        )
        .all() as Array<{
        id: string;
        title: string;
        type: string;
        category: string | null;
        stream_url: string;
        release_year: number | null;
        broadcaster: string | null;
      }>;

      if (missingMetaRows.length > 0) {
        const auditRes = await runRoleStructuredTask<{
          updates?: Array<{ id: string; releaseYear?: number | null; broadcaster?: string | null; category?: string | null }>;
        }>(
          "catalog_audit",
          "Sen Toplam Katalog Denetim Ajanısın. Verilen aktif film/dizi kayıtlarında eksik yıl, yayıncı veya kategori bilgisini başlıktan ve URL'den çıkar. Yeşilçam (1950-1989) ve Güncel Türk Sineması (1990-2026) ayrımını koru. Emin olmadığın alanları null bırak.",
          `Kayıtlar:
${missingMetaRows.map((r) => `- id=${r.id} | type=${r.type} | cat=${r.category || ""} | year=${r.release_year || ""} | bc=${r.broadcaster || ""} | title="${r.title}" | url=${r.stream_url}`).join("\n")}
JSON: {"updates": [{"id": string, "releaseYear": number|null, "broadcaster": string|null, "category": string|null}]}`,
          () => ({
            updates: missingMetaRows.map((r) => {
              const yrMatch = r.title.match(/\b(19[5-9]\d|20[0-2]\d)\b/);
              const yr = r.release_year || (yrMatch ? parseInt(yrMatch[1], 10) : null);
              const lower = `${r.title} ${r.stream_url}`.toLowerCase();
              const bc =
                r.broadcaster ||
                (/kanald|duhnet/i.test(lower)
                  ? "Kanal D"
                  : /showtv/i.test(lower)
                  ? "Show TV"
                  : /atv/i.test(lower)
                  ? "ATV"
                  : /trt/i.test(lower)
                  ? "TRT 1"
                  : /puhutv/i.test(lower)
                  ? "PuhuTV"
                  : /ddizi/i.test(lower)
                  ? "DDizi"
                  : null);
              return { id: r.id, releaseYear: yr, broadcaster: bc, category: r.category || (r.type === "movie" ? "Sinema" : "Dizi") };
            }),
          })
        );

        const updates = Array.isArray(auditRes.data?.updates) ? auditRes.data.updates : [];
        const validSet = new Set(missingMetaRows.map((m) => m.id));
        const stmt = getRawDb().prepare(
          `UPDATE autonomous_streams
           SET release_year = COALESCE(release_year, ?),
               broadcaster = COALESCE(broadcaster, ?),
               category = CASE WHEN category IS NULL OR category = 'Diğer' THEN COALESCE(?, category) ELSE category END,
               updated_at = ?
           WHERE id = ?`
        );
        const nowIso = new Date().toISOString();
        for (const u of updates) {
          if (!u?.id || !validSet.has(u.id)) continue;
          const cleanYr = typeof u.releaseYear === "number" && u.releaseYear >= 1950 && u.releaseYear <= 2030 ? u.releaseYear : null;
          const cleanBc = typeof u.broadcaster === "string" && u.broadcaster.trim() ? u.broadcaster.trim().slice(0, 60) : null;
          const cleanCat = typeof u.category === "string" && u.category.trim() ? u.category.trim().slice(0, 80) : null;
          if (cleanYr || cleanBc || cleanCat) {
            stmt.run(cleanYr, cleanBc, cleanCat, nowIso, u.id);
          }
        }
      }
    } catch {
      /* keep catalog_audit non-fatal */
    }

    // Task 6: Run `quality_shield` AI role on recently added active streams lacking quality_tier or bitrate verification
    try {
      const qualityCheckRows = getRawDb()
        .prepare(
          `SELECT id, title, stream_url, quality_tier, referer_url
           FROM autonomous_streams
           WHERE status = 'active'
             AND (quality_tier IS NULL OR quality_tier = '' OR quality_tier = 'Bilinmiyor')
           ORDER BY updated_at DESC
           LIMIT 10`
        )
        .all() as Array<{
        id: string;
        title: string;
        stream_url: string;
        quality_tier: string | null;
        referer_url: string | null;
      }>;

      if (qualityCheckRows.length > 0) {
        const shieldRes = await runRoleStructuredTask<{
          audits?: Array<{ id: string; qualityTier?: string | null; needsReferer?: boolean }>;
        }>(
          "quality_shield",
          "Verilen aktif akış URL'lerinden tahmini kalite sınıfını (4K, 1080p, 720p, 480p) ve yayıncı Referer gereksinimini denetle.",
          `Akışlar:\n${qualityCheckRows.map((r) => `- id=${r.id} | title="${r.title}" | url=${r.stream_url} | ref=${r.referer_url || ""}`).join("\n")}\nJSON: {"audits": [{"id": string, "qualityTier": string|null, "needsReferer": boolean}]}`,
          () => ({
            audits: qualityCheckRows.map((r) => {
              const lower = r.stream_url.toLowerCase();
              const qualityTier = /2160|4k|uhd/.test(lower)
                ? "4K"
                : /1080|fhd/.test(lower)
                ? "1080p"
                : /720|\bhd\b/.test(lower)
                ? "720p"
                : /480|360|\bsd\b/.test(lower)
                ? "480p"
                : "720p";
              return { id: r.id, qualityTier, needsReferer: /hotstream|fastplay|setplay/i.test(lower) };
            }),
          })
        );
        const validSet = new Set(qualityCheckRows.map((r) => r.id));
        const qStmt = getRawDb().prepare(
          `UPDATE autonomous_streams
           SET quality_tier = COALESCE(NULLIF(quality_tier, ''), ?), updated_at = ?
           WHERE id = ?`
        );
        const nowIso = new Date().toISOString();
        for (const a of shieldRes.data?.audits || []) {
          if (!a?.id || !validSet.has(a.id) || !a.qualityTier) continue;
          qStmt.run(String(a.qualityTier).slice(0, 20), nowIso, a.id);
        }
      }
    } catch {
      /* keep quality_shield non-fatal */
    }

    logDecision(
      "info",
      `AI Bakım Ajanı turu tamamlandı: ${summary.replacementEnqueued} yedek, ${summary.episodeGapsEnqueued} eksik bölüm kuyruğa alındı; ${summary.domainsPenalized} domain soğutuldu; ${summary.mismatchesQuarantined} tutarsız kayıt karantinaya alındı.`,
      { ...summary }
    );
  } catch (err: any) {
    if (isCorruptionError(err)) {
      try {
        const heal = ensureHealthyDbOrRecover(err);
        logDecision("warn", `[DB Self-Heal] AI Ajan veritabanı bozulmasını onardı (${heal.method}).`);
        return summary;
      } catch {}
    }
    logDecision("warn", `AI Ajan turu hatası: ${err?.message || "bilinmeyen"}`);
  }

  return summary;
}
