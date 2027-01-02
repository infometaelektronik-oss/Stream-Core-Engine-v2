/**
 * Shared NVIDIA NIM Server-Side Client
 * Single AI provider powering Core Stream Engine via https://integrate.api.nvidia.com/v1
 *
 * Strictly enforces a sliding-window rate limiter safe for NVIDIA NIM's free tier
 * (40 requests/minute -> capped at 38 RPM with 1.5s minimum spacing to avoid 429 bans).
 * Secrets are read strictly from server-side process.env (NVIDIA_API_KEY / NVIDIA_NIM_API_KEY).
 */

export const NVIDIA_BASE_URL = "https://integrate.api.nvidia.com/v1";
export const NVIDIA_RPM_LIMIT = 40;
export const NVIDIA_SAFE_RPM = 38;
export const NVIDIA_PRIMARY_MODEL = "nvidia/nemotron-3.5-lightning-30b-a3b";

export interface NvidiaModelEntry {
  id: string;
  label: string;
}

export const CURATED_NVIDIA_MODELS: NvidiaModelEntry[] = [
  { id: "nvidia/nemotron-3-ultra-550b-a55b", label: "NVIDIA · Nemotron 3 Ultra 550B" },
  { id: "nvidia/nemotron-3.5-super-vl-120b-a12b", label: "NVIDIA · Nemotron 3.5 Super VL 120B" },
  { id: "nvidia/nemotron-3.5-lightning-30b-a3b", label: "NVIDIA · Nemotron 3.5 Lightning 30B" },
  { id: "nvidia/nemotron-3.5-decision-8b", label: "NVIDIA · Nemotron 3.5 Decision 8B" },
  { id: "nvidia/nemotron-3.5-bolt-e4b", label: "NVIDIA · Nemotron 3.5 Bolt E4B" },
  { id: "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning", label: "NVIDIA · Nemotron 3 Nano Omni 30B" },
  { id: "moonshotai/kimi-k3.1-pro", label: "NVIDIA · Kimi K3.1 Pro" },
  { id: "qwen/qwen4-35b-a3b", label: "NVIDIA · Qwen 4 35B" },
  { id: "minimaxai/minimax-m3.1-flash", label: "NVIDIA · MiniMax M3.1 Flash" },
  { id: "z-ai/glm-5.3-flash", label: "NVIDIA · GLM 5.3 Flash" },
  { id: "google/gemma-3-12b-it", label: "NVIDIA · Gemma 3 12B IT" },
  { id: "google/gemma-3-4b-it", label: "NVIDIA · Gemma 3 4B IT" },
  { id: "perplexity-ai/pplx-decider-v1.3", label: "NVIDIA · Perplexity Decider v1.3" },
  { id: "stepfun-ai/step-5-preview", label: "NVIDIA · Step 5 Preview" },
  { id: "thinkingmachines/inkling-2-small", label: "NVIDIA · Inkling 2 Small" },
  { id: "thinkingmachines/inkling-2-mini", label: "NVIDIA · Inkling 2 Mini" },
];

const NON_CHAT_NVIDIA_MODEL_RE =
  /(embed|rerank|bge-|e5-|clip|whisper|asr|tts|parakeet|riva|parse|ocr|deplot|neva|paligemma|kosmos|sdxl|stable-diffusion|flux|guard|safety|shield|reward|retriever|nv-rerank|arctic-embed|vila|fuyu|vision-only|gliner|pangu|boltz|evo2|protein|dna|molmim|diffdock|cosmos|canary|fastpitch|tacotron|starcoder|synthetic-video-detector|ising-calibration)/i;

let nvidiaModelsCache: { atMs: number; models: NvidiaModelEntry[] } | null = null;
let nvidiaRefreshPromise: Promise<void> | null = null;
let cooldownUntilMs = 0;
let lastErrorReason: string | null = null;

// Sliding window timestamps for 40 RPM protection
const requestTimestamps: number[] = [];
let lastDispatchMs = 0;

export function getNvidiaApiKey(): string | null {
  const k = process.env.NVIDIA_API_KEY?.trim() || process.env.NVIDIA_NIM_API_KEY?.trim() || "";
  return k.length > 0 ? k : null;
}

export function isNvidiaConfigured(): boolean {
  return Boolean(getNvidiaApiKey());
}

export function isNvidiaCoolingDown(): { cooling: boolean; remainingSec: number; lastError: string | null } {
  if (cooldownUntilMs <= 0) return { cooling: false, remainingSec: 0, lastError: lastErrorReason };
  const rem = Math.ceil((cooldownUntilMs - Date.now()) / 1000);
  if (rem <= 0) {
    cooldownUntilMs = 0;
    return { cooling: false, remainingSec: 0, lastError: null };
  }
  return { cooling: true, remainingSec: rem, lastError: lastErrorReason };
}

export function tripNvidiaCooldown(reason: string, cooldownSec = 90): void {
  lastErrorReason = reason.slice(0, 220);
  cooldownUntilMs = Math.max(cooldownUntilMs, Date.now() + cooldownSec * 1000);
}

export function getNvidiaRateBudget(): {
  limitPerMin: number;
  safeLimitPerMin: number;
  usedLastMin: number;
  remainingThisMin: number;
} {
  const cutoff = Date.now() - 60_000;
  while (requestTimestamps.length > 0 && requestTimestamps[0] < cutoff) {
    requestTimestamps.shift();
  }
  const usedLastMin = requestTimestamps.length;
  return {
    limitPerMin: NVIDIA_RPM_LIMIT,
    safeLimitPerMin: NVIDIA_SAFE_RPM,
    usedLastMin,
    remainingThisMin: Math.max(0, NVIDIA_SAFE_RPM - usedLastMin),
  };
}

async function acquireNvidiaRateSlot(maxWaitMs = 4000): Promise<boolean> {
  const start = Date.now();
  while (Date.now() - start <= maxWaitMs) {
    const now = Date.now();
    const cutoff = now - 60_000;
    while (requestTimestamps.length > 0 && requestTimestamps[0] < cutoff) {
      requestTimestamps.shift();
    }
    const minSpacingOk = now - lastDispatchMs >= 1500;
    if (requestTimestamps.length < NVIDIA_SAFE_RPM && minSpacingOk) {
      requestTimestamps.push(now);
      lastDispatchMs = now;
      return true;
    }
    const waitForSpacing = Math.max(0, 1500 - (now - lastDispatchMs));
    const waitForWindow =
      requestTimestamps.length >= NVIDIA_SAFE_RPM
        ? Math.max(50, requestTimestamps[0] + 60_000 - now + 50)
        : 0;
    const sleepMs = Math.min(Math.max(waitForSpacing, waitForWindow, 100), 1500);
    if (Date.now() + sleepMs - start > maxWaitMs) {
      return false;
    }
    await new Promise((r) => setTimeout(r, sleepMs));
  }
  return false;
}

function formatNvidiaModelLabel(modelId: string): string {
  const short = modelId.includes("/") ? modelId.split("/").slice(1).join("/") : modelId;
  return `NVIDIA · ${short}`;
}

export function getActiveNvidiaModels(): NvidiaModelEntry[] {
  const merged = new Map<string, NvidiaModelEntry>();
  if (nvidiaModelsCache?.models?.length) {
    for (const m of nvidiaModelsCache.models) merged.set(m.id, m);
  }
  for (const m of CURATED_NVIDIA_MODELS) {
    if (!merged.has(m.id)) merged.set(m.id, m);
  }
  return Array.from(merged.values());
}

export function refreshNvidiaModelsInBackground(): void {
  const key = getNvidiaApiKey();
  if (!key || nvidiaRefreshPromise) return;
  if (nvidiaModelsCache && Date.now() - nvidiaModelsCache.atMs < 15 * 60_000) return;

  nvidiaRefreshPromise = (async () => {
    try {
      const resp = await fetch(`${NVIDIA_BASE_URL}/models`, {
        method: "GET",
        signal: AbortSignal.timeout(8000),
        headers: {
          Authorization: `Bearer ${key}`,
          Accept: "application/json",
        },
      });
      if (!resp.ok) return;
      const payload = (await resp.json()) as { data?: Array<{ id?: string }> };
      const rawList = Array.isArray(payload?.data) ? payload.data : [];
      const chatModels = rawList
        .map((item) => String(item?.id || "").trim())
        .filter((id) => id.length > 2 && !NON_CHAT_NVIDIA_MODEL_RE.test(id))
        .map((id) => ({ id, label: formatNvidiaModelLabel(id) }));

      if (chatModels.length > 0) {
        nvidiaModelsCache = { atMs: Date.now(), models: chatModels };
      }
    } catch {
      /* keep curated fallback list */
    } finally {
      nvidiaRefreshPromise = null;
    }
  })();
}

function extractJsonBlock(text: string): string | null {
  const cleaned = text.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
  const objMatch = cleaned.match(/\{[\s\S]*\}/);
  const arrMatch = cleaned.match(/\[[\s\S]*\]/);
  if (objMatch && arrMatch) {
    return (objMatch.index ?? 0) <= (arrMatch.index ?? 0) ? objMatch[0] : arrMatch[0];
  }
  return objMatch?.[0] || arrMatch?.[0] || null;
}

export async function nvidiaNimChatText(opts: {
  model?: string;
  systemPrompt?: string;
  userPrompt: string;
  timeoutMs?: number;
  jsonMode?: boolean;
  maxTokens?: number;
  fallbackModels?: string[];
  maxRateWaitMs?: number;
}): Promise<{ text: string; model: string } | null> {
  const apiKey = getNvidiaApiKey();
  if (!apiKey) return null;
  if (isNvidiaCoolingDown().cooling) return null;

  refreshNvidiaModelsInBackground();

  const candidateModels = Array.from(
    new Set([
      opts.model || NVIDIA_PRIMARY_MODEL,
      ...(opts.fallbackModels || []),
      ...getActiveNvidiaModels()
        .map((m) => m.id)
        .slice(0, 4),
    ])
  ).slice(0, 4);

  const timeoutMs = opts.timeoutMs ?? 12_000;
  const maxRateWaitMs = opts.maxRateWaitMs ?? 3500;

  for (const candidateModel of candidateModels) {
    const modes = opts.jsonMode ? [true, false] : [false];
    for (const useJsonFormat of modes) {
      const hasSlot = await acquireNvidiaRateSlot(maxRateWaitMs);
      if (!hasSlot) {
        return null;
      }

      const messages: Array<{ role: "system" | "user"; content: string }> = [];
      if (opts.systemPrompt) {
        messages.push({ role: "system", content: opts.systemPrompt });
      }
      messages.push({ role: "user", content: opts.userPrompt });

      const bodyPayload: Record<string, unknown> = {
        model: candidateModel,
        messages,
        max_tokens: opts.maxTokens ?? 1600,
      };
      if (useJsonFormat) {
        bodyPayload.response_format = { type: "json_object" };
      }

      try {
        const resp = await fetch(`${NVIDIA_BASE_URL}/chat/completions`, {
          method: "POST",
          signal: AbortSignal.timeout(timeoutMs),
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify(bodyPayload),
        });

        if (resp.status === 429) {
          tripNvidiaCooldown("NVIDIA NIM HTTP 429 (40/dk hız sınırı)", 65);
          return null;
        }
        if (resp.status === 401) {
          tripNvidiaCooldown("NVIDIA NIM HTTP 401 (API anahtarını kontrol edin)", 600);
          return null;
        }
        if (resp.status === 403) {
          lastErrorReason = `NVIDIA NIM HTTP 403 (${candidateModel})`;
          const isLastCandidate = candidateModel === candidateModels[candidateModels.length - 1];
          if (isLastCandidate) {
            tripNvidiaCooldown("NVIDIA NIM HTTP 403 (API anahtarını kontrol edin)", 300);
            return null;
          }
          break;
        }
        if (resp.ok) {
          const payload = (await resp.json()) as {
            choices?: Array<{ message?: { content?: string } }>;
          };
          const raw = String(payload?.choices?.[0]?.message?.content || "")
            .replace(/<think>[\s\S]*?<\/think>/gi, "")
            .trim();
          if (raw) {
            lastErrorReason = null;
            return { text: raw, model: candidateModel };
          }
          break;
        }
        if (resp.status !== 400 && resp.status !== 404 && resp.status !== 422) {
          lastErrorReason = `NVIDIA NIM HTTP ${resp.status}`;
          return null;
        }
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err || "NVIDIA NIM bağlantı hatası");
        if (/429|rate|quota/i.test(msg)) {
          tripNvidiaCooldown(msg, 65);
          return null;
        }
        lastErrorReason = msg.slice(0, 180);
      }
    }
  }

  return null;
}

export async function nvidiaNimChatJson<T>(opts: {
  model?: string;
  systemPrompt: string;
  userPrompt: string;
  timeoutMs?: number;
  maxTokens?: number;
  fallbackModels?: string[];
  maxRateWaitMs?: number;
}): Promise<{ data: T; model: string } | null> {
  const res = await nvidiaNimChatText({
    ...opts,
    systemPrompt: `${opts.systemPrompt}\nSadece geçerli JSON döndür; açıklama veya markdown ekleme.`,
    jsonMode: true,
  });
  if (!res) return null;
  const jsonStr = extractJsonBlock(res.text);
  if (!jsonStr) return null;
  try {
    return { data: JSON.parse(jsonStr) as T, model: res.model };
  } catch {
    return null;
  }
}

export function getNvidiaNimStatus(): {
  configured: boolean;
  model: string;
  mode: "nvidia_nim" | "heuristic";
  coolingDown: boolean;
  cooldownRemainingSec: number;
  rateBudget: ReturnType<typeof getNvidiaRateBudget>;
  activeModelCount: number;
  lastError: string | null;
} {
  const configured = isNvidiaConfigured();
  const cd = isNvidiaCoolingDown();
  if (configured) refreshNvidiaModelsInBackground();
  return {
    configured,
    model: NVIDIA_PRIMARY_MODEL,
    mode: configured ? "nvidia_nim" : "heuristic",
    coolingDown: cd.cooling,
    cooldownRemainingSec: cd.remainingSec,
    rateBudget: getNvidiaRateBudget(),
    activeModelCount: getActiveNvidiaModels().length,
    lastError: cd.lastError,
  };
}

export interface NvidiaSmokeCheckResult {
  checkedAt: string;
  keyConfigured: boolean;
  overallStatus: "pass" | "missing_key" | "auth_failed" | "rate_limited" | "degraded" | "unreachable";
  summary: string;
  rateBudget: ReturnType<typeof getNvidiaRateBudget>;
  checks: {
    modelsEndpoint: { status: "pass" | "fail" | "skipped"; httpStatus?: number; modelCount: number; chatModelCount: number };
    jsonChat: { status: "pass" | "fail" | "not_applicable" | "skipped"; model?: string; latencyMs?: number; detail?: string };
  };
  sampleModels: string[];
}

/**
 * Read-only hosted NVIDIA NIM smoke check adapted from NVIDIA/skills (nim-smoke-check).
 * Never mutates env/deployment, never logs or returns secrets, and respects the 40 RPM limit.
 */
export async function runNvidiaNimSmokeCheck(options?: { runChatProbe?: boolean }): Promise<NvidiaSmokeCheckResult> {
  const checkedAt = new Date().toISOString();
  const key = getNvidiaApiKey();
  const budgetBefore = getNvidiaRateBudget();

  if (!key) {
    return {
      checkedAt,
      keyConfigured: false,
      overallStatus: "missing_key",
      summary: "NVIDIA_API_KEY ortam değişkeninde henüz bulunamadı. Settings > Secrets bölümünden ekleyin.",
      rateBudget: budgetBefore,
      checks: {
        modelsEndpoint: { status: "skipped", modelCount: 0, chatModelCount: 0 },
        jsonChat: { status: "skipped", detail: "API anahtarı eksik olduğu için atlandı." },
      },
      sampleModels: [],
    };
  }

  let httpStatus = 0;
  let allIds: string[] = [];
  let chatIds: string[] = [];
  try {
    const resp = await fetch(`${NVIDIA_BASE_URL}/models`, {
      headers: { Authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(10_000),
    });
    httpStatus = resp.status;
    if (resp.status === 401 || resp.status === 403) {
      tripNvidiaCooldown(`NVIDIA NIM HTTP ${resp.status} (API anahtarını kontrol edin)`, 600);
      return {
        checkedAt,
        keyConfigured: true,
        overallStatus: "auth_failed",
        summary: `NVIDIA NIM anahtarı reddedildi (HTTP ${resp.status}). Anahtarı kontrol edin.`,
        rateBudget: getNvidiaRateBudget(),
        checks: {
          modelsEndpoint: { status: "fail", httpStatus, modelCount: 0, chatModelCount: 0 },
          jsonChat: { status: "skipped", detail: "Yetkilendirme başarısız." },
        },
        sampleModels: [],
      };
    }
    if (resp.status === 429) {
      tripNvidiaCooldown("NVIDIA NIM HTTP 429 (40/dk hız sınırı)", 65);
      return {
        checkedAt,
        keyConfigured: true,
        overallStatus: "rate_limited",
        summary: "NVIDIA NIM dakikada 40 istek sınırına ulaştı (HTTP 429). Kısa süre sonra tekrar deneyin.",
        rateBudget: getNvidiaRateBudget(),
        checks: {
          modelsEndpoint: { status: "fail", httpStatus, modelCount: 0, chatModelCount: 0 },
          jsonChat: { status: "skipped", detail: "Hız sınırı beklemesinde." },
        },
        sampleModels: [],
      };
    }
    if (!resp.ok) {
      return {
        checkedAt,
        keyConfigured: true,
        overallStatus: "degraded",
        summary: `NVIDIA NIM /v1/models beklenmeyen yanıt verdi (HTTP ${resp.status}).`,
        rateBudget: getNvidiaRateBudget(),
        checks: {
          modelsEndpoint: { status: "fail", httpStatus, modelCount: 0, chatModelCount: 0 },
          jsonChat: { status: "skipped" },
        },
        sampleModels: [],
      };
    }
    const payload = (await resp.json()) as { data?: Array<{ id?: string }> };
    allIds = (payload?.data || [])
      .map((m) => String(m?.id || "").trim())
      .filter(Boolean)
      .sort();
    chatIds = allIds.filter((id) => !NON_CHAT_NVIDIA_MODEL_RE.test(id));
    if (chatIds.length > 0) {
      nvidiaModelsCache = {
        atMs: Date.now(),
        models: chatIds.map((id) => ({ id, label: formatNvidiaModelLabel(id) })),
      };
    }
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err || "Bağlantı hatası");
    return {
      checkedAt,
      keyConfigured: true,
      overallStatus: "unreachable",
      summary: `NVIDIA NIM sunucusuna ulaşılamadı: ${msg.slice(0, 120)}`,
      rateBudget: getNvidiaRateBudget(),
      checks: {
        modelsEndpoint: { status: "fail", modelCount: 0, chatModelCount: 0 },
        jsonChat: { status: "skipped" },
      },
      sampleModels: [],
    };
  }

  let jsonChatCheck: NvidiaSmokeCheckResult["checks"]["jsonChat"] = {
    status: "skipped",
    detail: "İsteğe bağlı sohbet testi çalıştırılmadı.",
  };

  if (options?.runChatProbe !== false) {
    const preferredOrder = [
      NVIDIA_PRIMARY_MODEL,
      "google/gemma-3-12b-it",
      "nvidia/nemotron-3.5-bolt-e4b",
      "minimaxai/minimax-m3.1-flash",
      "z-ai/glm-5.3-flash",
      "qwen/qwen4-35b-a3b",
    ];
    const probeModel =
      preferredOrder.find((id) => chatIds.includes(id)) || chatIds[0] || NVIDIA_PRIMARY_MODEL;
    const t0 = Date.now();
    const fallbackProbeModels = preferredOrder
      .filter((id) => id !== probeModel && chatIds.includes(id))
      .slice(0, 3);
    const res = await nvidiaNimChatJson<{ ok?: boolean }>({
      model: probeModel,
      systemPrompt: "Yalnızca JSON döndür.",
      userPrompt: '{"ping":true} için sadece {"ok":true} döndür.',
      maxTokens: 128,
      timeoutMs: 12_000,
      maxRateWaitMs: 2500,
      fallbackModels: fallbackProbeModels,
    });
    const latencyMs = Date.now() - t0;
    if (res && res.data && typeof res.data === "object") {
      jsonChatCheck = { status: "pass", model: res.model, latencyMs, detail: "JSON yanıt doğrulandı." };
    } else if (isNvidiaCoolingDown().cooling) {
      jsonChatCheck = { status: "fail", model: probeModel, latencyMs, detail: isNvidiaCoolingDown().lastError || "Soğutma aktif." };
    } else {
      jsonChatCheck = { status: "not_applicable", model: probeModel, latencyMs, detail: "Model JSON testinde yanıt vermedi." };
    }
  }

  const overallStatus: NvidiaSmokeCheckResult["overallStatus"] =
    jsonChatCheck.status === "pass" || jsonChatCheck.status === "skipped" ? "pass" : "degraded";

  return {
    checkedAt,
    keyConfigured: true,
    overallStatus,
    summary:
      overallStatus === "pass"
        ? `NVIDIA NIM aktif: ${chatIds.length} sohbet modeli doğrulandı${jsonChatCheck.status === "pass" ? ` (${jsonChatCheck.latencyMs} ms)` : ""}.`
        : `NVIDIA NIM /v1/models erişildi (${chatIds.length} model), ancak sohbet testi uyarı verdi.`,
    rateBudget: getNvidiaRateBudget(),
    checks: {
      modelsEndpoint: { status: "pass", httpStatus, modelCount: allIds.length, chatModelCount: chatIds.length },
      jsonChat: jsonChatCheck,
    },
    sampleModels: chatIds.slice(0, 12),
  };
}

