// AI-assisted dead/suspicious stream classification using Gemini 4 Hydrogen
import { GoogleGenAI, ThinkingLevel, Type } from "@google/genai";
import {
  formatFriendlyGeminiError,
  isGeminiQuotaCoolingDown,
  isQuotaOrRateLimitError,
  tripGeminiCooldown,
} from "./gemini-quota.server";

export type DeadClassification = "kesin_olu" | "supheli" | "saglam";

export interface DeadProbeCandidate {
  id: string;
  title: string;
  streamUrl: string;
  httpStatus: number;
  isVideo: boolean;
  failureCount: number;
  errorReason: string;
  domain: string;
}

export interface DeadClassificationResult {
  classification: DeadClassification;
  reason: string;
  usedAi: boolean;
}

const GEMINI_MODEL = "gemini-4-hydrogen";

const GEMINI_TIMEOUT_MS = 30000;
const AI_BATCH_SIZE = 8;
const MAX_AI_ITEMS_PER_CYCLE = 16;

function deterministicClassify(
  item: DeadProbeCandidate,
  domainFailCounts: Map<string, number>
): DeadClassificationResult {
  const lowerUrl = (item.streamUrl || "").toLowerCase();
  const domainHits = domainFailCounts.get(item.domain) || 1;

  // Trap/HTML or explicitly dead status codes or dead domain clusters -> kesin_olu
  if (
    lowerUrl.includes("youtube.com/watch") ||
    lowerUrl.includes("youtu.be/") ||
    lowerUrl.includes("setplay.sbs/player") ||
    lowerUrl.includes("test-streams.mux.dev") ||
    item.httpStatus === 404 ||
    item.httpStatus === 410 ||
    item.httpStatus === 451 ||
    (item.httpStatus >= 200 && item.httpStatus < 400 && !item.isVideo) ||
    (item.httpStatus === 500 && domainHits >= 2) ||
    (item.httpStatus === 0 && item.failureCount >= 2) ||
    (item.httpStatus === 403 && item.failureCount >= 2)
  ) {
    return {
      classification: "kesin_olu",
      reason: item.errorReason || `HTTP ${item.httpStatus} / geçersiz akış`,
      usedAi: false,
    };
  }

  // Single 403 / 429 / 5xx / timeout -> supheli (will auto-delete after consecutive threshold)
  return {
    classification: "supheli",
    reason: item.errorReason || `Geçici erişim hatası (HTTP ${item.httpStatus})`,
    usedAi: false,
  };
}

function isUnambiguousDead(item: DeadProbeCandidate): boolean {
  const lowerUrl = (item.streamUrl || "").toLowerCase();
  return (
    lowerUrl.includes("youtube.com/watch") ||
    lowerUrl.includes("youtu.be/") ||
    lowerUrl.includes("setplay.sbs/player") ||
    lowerUrl.includes("test-streams.mux.dev") ||
    item.httpStatus === 404 ||
    item.httpStatus === 410 ||
    item.httpStatus === 451
  );
}

async function classifyBatchWithRetry(
  ai: GoogleGenAI,
  batch: DeadProbeCandidate[],
  domainFailCounts: Map<string, number>,
  attempt = 0
): Promise<Array<{ id: string; classification: string; reason: string }>> {
  const payload = batch.map((c) => ({
    id: c.id,
    title: (c.title || "").slice(0, 60),
    url: (c.streamUrl || "").slice(0, 140),
    domain: c.domain,
    domainFails: domainFailCounts.get(c.domain) || 1,
    httpStatus: c.httpStatus,
    isVideo: c.isVideo,
    fails: c.failureCount,
    err: (c.errorReason || "").slice(0, 80),
  }));

  const prompt = `Aşağıdaki başarısız yayın problarını sınıflandır:
- "kesin_olu": kalıcı ölü link, sahte/HTML akış, ölü domain kümesi (domainFails>=2) veya tekrarlı hata.
- "supheli": tek seferlik 403/429/timeout olma ihtimali.
- "saglam": yalnızca geçici format uyarısı olup çalışan gerçek akış.
Veriler: ${JSON.stringify(payload)}`;

  try {
    const response = await ai.models.generateContent({
      model: GEMINI_MODEL,
      contents: prompt,
      config: {
        systemInstruction:
          "Core StreamEngine ölü yayın uzmanısın. Her öğe için id, classification (kesin_olu | supheli | saglam) ve 4-8 kelimelik net Türkçe reason döndür.",
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        responseMimeType: "application/json",
        responseSchema: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              id: { type: Type.STRING },
              classification: { type: Type.STRING },
              reason: { type: Type.STRING },
            },
            required: ["id", "classification", "reason"],
          },
        },
      },
    });

    const rawJson = (response.text ?? "").trim();
    if (!rawJson) return [];
    return JSON.parse(rawJson) as Array<{ id: string; classification: string; reason: string }>;
  } catch (err: any) {
    // NEVER retry 429/RESOURCE_EXHAUSTED — trip cooldown immediately and fall back to deterministic rules
    if (isQuotaOrRateLimitError(err)) {
      tripGeminiCooldown("general", err);
      throw err;
    }

    const msg = String(err?.message || "");
    const transient = /504|DEADLINE_EXCEEDED|503|timeout|ECONNRESET/i.test(msg);
    if (transient && attempt === 0) {
      await new Promise((r) => setTimeout(r, 800));
      if (batch.length > 4) {
        const mid = Math.ceil(batch.length / 2);
        const [left, right] = await Promise.all([
          classifyBatchWithRetry(ai, batch.slice(0, mid), domainFailCounts, 1),
          classifyBatchWithRetry(ai, batch.slice(mid), domainFailCounts, 1),
        ]);
        return [...left, ...right];
      }
      return classifyBatchWithRetry(ai, batch, domainFailCounts, 1);
    }
    throw err;
  }
}

/**
 * Classifies failed/suspicious streams using Gemini 4 Hydrogen by analyzing HTTP status codes,
 * repeating domain error patterns, invalid formats, and failure clusters.
 */
export async function classifyDeadStreamsWithAi(
  candidates: DeadProbeCandidate[]
): Promise<Map<string, DeadClassificationResult>> {
  const results = new Map<string, DeadClassificationResult>();
  if (!candidates.length) return results;

  const domainFailCounts = new Map<string, number>();
  for (const c of candidates) {
    domainFailCounts.set(c.domain, (domainFailCounts.get(c.domain) || 0) + 1);
  }

  // Classify unambiguous 404/410/451/trap URLs immediately so AI only inspects ambiguous/cluster failures
  const aiCandidates: DeadProbeCandidate[] = [];
  for (const c of candidates) {
    if (isUnambiguousDead(c)) {
      results.set(c.id, deterministicClassify(c, domainFailCounts));
    } else {
      aiCandidates.push(c);
    }
  }

  const apiKey = process.env.GEMINI_API_KEY?.trim();
  const targetSlice = aiCandidates.slice(0, MAX_AI_ITEMS_PER_CYCLE);

  if (targetSlice.length > 0 && (!apiKey || isGeminiQuotaCoolingDown("general"))) {
    try {
      const { runRoleStructuredTask } = await import("./ai-router.server");
      for (let i = 0; i < targetSlice.length; i += AI_BATCH_SIZE) {
        const batch = targetSlice.slice(i, i + AI_BATCH_SIZE);
        const payload = batch.map((c) => ({
          id: c.id,
          title: (c.title || "").slice(0, 60),
          url: (c.streamUrl || "").slice(0, 140),
          domain: c.domain,
          domainFails: domainFailCounts.get(c.domain) || 1,
          httpStatus: c.httpStatus,
          isVideo: c.isVideo,
          fails: c.failureCount,
          err: (c.errorReason || "").slice(0, 80),
        }));
        const out = await runRoleStructuredTask<{
          results?: Array<{ id: string; classification: string; reason: string }>;
        }>(
          "dead_stream_doctor",
          "Verilen başarısız yayın problarını kesin_olu, supheli veya saglam olarak sınıflandır.",
          `Veriler: ${JSON.stringify(payload)}\nJSON: {"results": [{"id": string, "classification": "kesin_olu"|"supheli"|"saglam", "reason": string}]}`,
          () => ({
            results: batch.map((item) => {
              const det = deterministicClassify(item, domainFailCounts);
              return { id: item.id, classification: det.classification, reason: det.reason };
            }),
          })
        );
        for (const row of out.data?.results || []) {
          if (!row?.id) continue;
          const normClass: DeadClassification =
            row.classification === "kesin_olu" ||
            row.classification === "supheli" ||
            row.classification === "saglam"
              ? row.classification
              : "supheli";
          results.set(row.id, {
            classification: normClass,
            reason: row.reason || `${out.model} hata analizi`,
            usedAi: out.provider !== "local_heuristic",
          });
        }
      }
    } catch {
      /* fall through to deterministic */
    }
  } else if (apiKey && targetSlice.length > 0 && !isGeminiQuotaCoolingDown("general")) {
    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: {
        timeout: GEMINI_TIMEOUT_MS,
        headers: {
          "User-Agent": "aistudio-build",
        },
      },
    });

    for (let i = 0; i < targetSlice.length; i += AI_BATCH_SIZE) {
      if (isGeminiQuotaCoolingDown("general")) break;
      const batch = targetSlice.slice(i, i + AI_BATCH_SIZE);
      try {
        const parsed = await classifyBatchWithRetry(ai, batch, domainFailCounts);
        for (const row of parsed) {
          if (!row?.id) continue;
          const normClass: DeadClassification =
            row.classification === "kesin_olu" ||
            row.classification === "supheli" ||
            row.classification === "saglam"
              ? row.classification
              : "supheli";
          results.set(row.id, {
            classification: normClass,
            reason: row.reason || "AI hata paterni analizi",
            usedAi: true,
          });
        }
      } catch (err: any) {
        if (isQuotaOrRateLimitError(err)) {
          tripGeminiCooldown("general", err);
          break;
        }
        console.info("[AI DeadStream Classifier] Deterministik yedek sınıflandırma kullanıldı:", formatFriendlyGeminiError(err));
      }
    }
  }

  for (const c of candidates) {
    if (!results.has(c.id)) {
      results.set(c.id, deterministicClassify(c, domainFailCounts));
    }
  }

  return results;
}
