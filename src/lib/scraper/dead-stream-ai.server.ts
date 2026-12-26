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
  type?: string;
  qualityTier?: string;
  resolution?: string;
  hasRefreshableToken?: boolean;
}

export interface DeadClassificationResult {
  classification: DeadClassification;
  reason: string;
  usedAi: boolean;
}

const AI_BATCH_SIZE = 8;
const MAX_AI_ITEMS_PER_CYCLE = 16;

function isProtectedHighResVod(item: DeadProbeCandidate): boolean {
  const t = (item.type || "").toLowerCase();
  if (t && t !== "movie" && t !== "series") return false;
  const marker = `${item.qualityTier || ""} ${item.resolution || ""} ${item.title || ""} ${item.streamUrl || ""}`;
  return /\b(1080p?|fhd|full\s*hd|4k|uhd|2160p?)\b/i.test(marker);
}

function isRefreshableSignedUrl(item: DeadProbeCandidate): boolean {
  const lowerUrl = (item.streamUrl || "").toLowerCase();
  return (
    Boolean(item.hasRefreshableToken) ||
    lowerUrl.includes("fastplay.mom") ||
    lowerUrl.includes("hotstream.club") ||
    /[?&]verify=/i.test(lowerUrl)
  );
}

function deterministicClassify(
  item: DeadProbeCandidate,
  domainFailCounts: Map<string, number>
): DeadClassificationResult {
  const lowerUrl = (item.streamUrl || "").toLowerCase();
  const domainHits = domainFailCounts.get(item.domain) || 1;
  const protectedVod = isProtectedHighResVod(item);
  const refreshable = isRefreshableSignedUrl(item);

  // Always block known non-playable embeds / mux demo URLs
  if (
    lowerUrl.includes("youtube.com/watch") ||
    lowerUrl.includes("youtu.be/") ||
    lowerUrl.includes("setplay.sbs/player") ||
    lowerUrl.includes("test-streams.mux.dev")
  ) {
    return {
      classification: "kesin_olu",
      reason: item.errorReason || `Oynatılamayan embed / test bağlantısı`,
      usedAi: false,
    };
  }

  // Working Link & 1080p/FHD Protection Shield:
  // Never mark refreshable signed-token manifests (e.g., fastplay.mom ?verify=) dead on 404/token expiry.
  if (refreshable && (item.httpStatus === 404 || item.httpStatus === 403 || item.httpStatus === 0 || item.httpStatus >= 500)) {
    return {
      classification: "supheli",
      reason: "İmzalı token yenilenmeli (1080p/VOD koruması aktif)",
      usedAi: false,
    };
  }

  // Never mark 1080p/FHD/4K movies & series kesin_olu before 4 consecutive failures on temporary errors
  if (
    protectedVod &&
    item.failureCount < 4 &&
    (item.httpStatus === 0 || item.httpStatus === 403 || item.httpStatus === 408 || item.httpStatus === 429 || item.httpStatus >= 500)
  ) {
    return {
      classification: "supheli",
      reason: "1080p/FHD film koruması: geçici hata tekrar denenecek",
      usedAi: false,
    };
  }

  if (
    item.httpStatus === 404 ||
    item.httpStatus === 410 ||
    item.httpStatus === 451 ||
    (item.httpStatus >= 200 && item.httpStatus < 400 && !item.isVideo) ||
    (item.httpStatus === 500 && domainHits >= 2 && item.failureCount >= 2 && !protectedVod) ||
    (item.httpStatus === 0 && item.failureCount >= (protectedVod ? 4 : 3)) ||
    (item.httpStatus === 403 && item.failureCount >= (protectedVod ? 4 : 3))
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
  if (
    lowerUrl.includes("youtube.com/watch") ||
    lowerUrl.includes("youtu.be/") ||
    lowerUrl.includes("setplay.sbs/player") ||
    lowerUrl.includes("test-streams.mux.dev")
  ) {
    return true;
  }
  if (isRefreshableSignedUrl(item)) return false;
  return item.httpStatus === 404 || item.httpStatus === 410 || item.httpStatus === 451;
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
          type: c.type || "unknown",
          quality: c.qualityTier || c.resolution || "unknown",
          refreshableToken: isRefreshableSignedUrl(c),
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
          "Core StreamEngine ölü yayın uzmanısın. ZORUNLU TALİMAT: Çalışan linkler ve özellikle 1080p/FHD/4K izlenebilir film ve diziler ASLA tek veya geçici hatayla karantinaya atılamaz. Geçici 403/429/5xx/timeout, tek seferlik bağlantı hatası veya imzalı token yenilenebilir URL (fastplay.mom / ?verify= / refreshableToken=true) olan 1080p/FHD filmlere ASLA kesin_olu verme; 'supheli' veya 'saglam' döndür. Yalnızca kalıcı ölü/oynatılamayan embed/404-410 linklere kesin_olu ver.",
          `Veriler: ${JSON.stringify(payload)}\nJSON: {"results": [{"id": string, "classification": "kesin_olu"|"supheli"|"saglam", "reason": string}]}`,
          () => ({
            results: batch.map((item) => {
              const det = deterministicClassify(item, domainFailCounts);
              return { id: item.id, classification: det.classification, reason: det.reason };
            }),
          })
        );
        const byId = new Map(batch.map((b) => [b.id, b]));
        for (const row of out.data?.results || []) {
          if (!row?.id) continue;
          let normClass: DeadClassification =
            row.classification === "kesin_olu" ||
            row.classification === "supheli" ||
            row.classification === "saglam"
              ? row.classification
              : "supheli";
          const cand = byId.get(row.id);
          // Hard override: never let AI mark refreshable token or single-fail 1080p VOD kesin_olu
          if (
            cand &&
            normClass === "kesin_olu" &&
            (isRefreshableSignedUrl(cand) || (isProtectedHighResVod(cand) && cand.failureCount < 4))
          ) {
            normClass = "supheli";
          }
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
