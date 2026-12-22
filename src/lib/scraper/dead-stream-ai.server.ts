// AI-assisted dead/suspicious stream classification using NVIDIA NIM exclusively
import {
  isNvidiaConfigured,
  isNvidiaCoolingDown,
} from "./nvidia-nim.server";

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

const AI_BATCH_SIZE = 8;
const MAX_AI_ITEMS_PER_CYCLE = 16;

function deterministicClassify(
  item: DeadProbeCandidate,
  domainFailCounts: Map<string, number>
): DeadClassificationResult {
  const lowerUrl = (item.streamUrl || "").toLowerCase();
  const domainHits = domainFailCounts.get(item.domain) || 1;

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

/**
 * Classifies failed/suspicious streams using NVIDIA NIM (dead_stream_doctor role)
 * and falls back cleanly to deterministic HTTP rules if the key is missing or rate-limited.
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

  const aiCandidates: DeadProbeCandidate[] = [];
  for (const c of candidates) {
    if (isUnambiguousDead(c)) {
      results.set(c.id, deterministicClassify(c, domainFailCounts));
    } else {
      aiCandidates.push(c);
    }
  }

  const targetSlice = aiCandidates.slice(0, MAX_AI_ITEMS_PER_CYCLE);
  if (targetSlice.length > 0 && isNvidiaConfigured() && !isNvidiaCoolingDown().cooling) {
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
          "Core StreamEngine ölü yayın uzmanısın. Verilen başarısız yayın problarını kesin_olu, supheli veya saglam olarak sınıflandır.",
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
            usedAi: out.provider === "nvidia",
          });
        }
      }
    } catch {
      /* fallback below */
    }
  }

  for (const c of candidates) {
    if (!results.has(c.id)) {
      results.set(c.id, deterministicClassify(c, domainFailCounts));
    }
  }

  return results;
}
