import React, { useState } from "react";
import {
  BrainCircuit,
  Sparkles,
  Zap,
  ShieldCheck,
  Loader2,
  Play,
  Terminal,
  CheckCircle2,
  Cpu,
  Search,
  Save,
  CheckCheck,
} from "lucide-react";
import { api, type OverviewResponse, type ResourcesResponse } from "../lib/api-client";

interface AiRoleEntry {
  roleId: string;
  label: string;
  description: string;
  primaryProvider: string;
  primaryModel: string;
  fallbackChain: string[];
  enabled: boolean;
}

interface ProviderAvailabilityEntry {
  provider: string;
  label: string;
  envVarName: string;
  configured: boolean;
  coolingDown: boolean;
  cooldownRemainingSec: number;
  lastError: string | null;
  availableModels: Array<{ id: string; label: string }>;
}

interface AiStatusInfo {
  provider: string;
  model: string;
  thinkingLevel: string;
  configured: boolean;
  message?: string;
  capabilities?: string[];
  quotaStatus?: {
    generalCoolingDown: boolean;
    groundingCoolingDown: boolean;
    generalRemainingSec: number;
    groundingRemainingSec: number;
    lastErrorReason: string | null;
    lastQuotaHitAt: string | null;
  };
}

export function AiProcessesTab({
  overview,
  resources,
  aiStatus,
  generatingAiQueries,
  onGenerateAiQueries,
  onOpenTriAgent,
  onOpenReportDrawer,
  onRefresh,
  showToast,
}: {
  overview: OverviewResponse | null;
  resources: ResourcesResponse | null;
  aiStatus: AiStatusInfo | null;
  generatingAiQueries: boolean;
  onGenerateAiQueries: (focus?: "all" | "live_tv" | "movies" | "series") => void;
  onOpenTriAgent: () => void;
  onOpenReportDrawer?: () => void;
  onRefresh: () => void;
  showToast: (msg: string, type?: "ok" | "err") => void;
}) {
  const [aiFocus, setAiFocus] = useState<"all" | "live_tv" | "movies" | "series">("all");
  const [resolvingAlgo, setResolvingAlgo] = useState(false);
  const [resolvingGemini, setResolvingGemini] = useState(false);
  const [processingPending, setProcessingPending] = useState(false);
  const [drainingProgress, setDrainingProgress] = useState<string | null>(null);
  const stopDrainRef = React.useRef(false);
  const [savingRoles, setSavingRoles] = useState(false);
  const [roles, setRoles] = useState<AiRoleEntry[]>([]);
  const [providers, setProviders] = useState<ProviderAvailabilityEntry[]>([]);
  const [roleStats, setRoleStats] = useState<
    Record<
      string,
      {
        roleId: string;
        calls: number;
        approved: number;
        rejected: number;
        lastRunAt: string | null;
        lastProvider: string | null;
        lastModel: string | null;
        lastSummary: string | null;
      }
    >
  >({});

  React.useEffect(() => {
    api
      .getAiRoles(true)
      .then((res) => {
        setRoles(res.roles || []);
        setProviders(res.providers || []);
        setRoleStats(res.roleStats || {});
      })
      .catch(() => {});
  }, [overview?.lastChecked]);

  const handleRoleChange = (roleId: string, patch: Partial<AiRoleEntry>) => {
    setRoles((prev) =>
      prev.map((r) => {
        if (r.roleId !== roleId) return r;
        const next = { ...r, ...patch };
        if (patch.primaryProvider) {
          const prov = providers.find((p) => p.provider === patch.primaryProvider);
          if (prov && prov.availableModels.length > 0) {
            const validIds = prov.availableModels.map((m) => m.id);
            if (!validIds.includes(next.primaryModel)) {
              next.primaryModel = prov.availableModels[0].id;
            }
          }
        }
        return next;
      })
    );
  };

  const handleSaveRoles = async () => {
    setSavingRoles(true);
    try {
      const payload: Record<string, { primaryProvider: string; primaryModel: string; enabled: boolean }> = {};
      for (const r of roles) {
        payload[r.roleId] = {
          primaryProvider: r.primaryProvider,
          primaryModel: r.primaryModel,
          enabled: r.enabled,
        };
      }
      const res = await api.saveAiRoles(payload);
      setRoles(res.roles || []);
      setProviders(res.providers || []);
      if (res.roleStats) setRoleStats(res.roleStats);
      showToast("6 Görevli Çoklu Yapay Zeka atamaları kaydedildi.", "ok");
    } catch (err: any) {
      showToast(err?.message || "Rol atamaları kaydedilemedi", "err");
    } finally {
      setSavingRoles(false);
    }
  };

  const handleProcessPendingNow = async (drainAll = false) => {
    stopDrainRef.current = false;
    setProcessingPending(true);
    setDrainingProgress(drainAll ? "Paralel AI ajanları kuyruğu sıfırlıyor..." : null);
    let totalChecked = 0;
    let totalActivated = 0;
    let totalDead = 0;
    let remaining = Number(overview?.streams?.pending || 0);
    const usedProviders = new Set<string>();

    try {
      const maxLoops = drainAll ? 25 : 1;
      for (let i = 0; i < maxLoops; i++) {
        if (stopDrainRef.current) break;
        const res = await api.processPendingWithAi(drainAll ? 150 : 60, { drainAll });
        const s = res.summary;
        totalChecked += s.checked;
        totalActivated += s.activated;
        totalDead += s.markedDead;
        remaining = res.remainingPending;
        for (const p of res.providersUsed || s.providersUsed || []) usedProviders.add(p);

        setDrainingProgress(
          `Tarandı: ${totalChecked} · Aktif: ${totalActivated} · Temizlenen: ${totalDead} · Kalan: ${remaining} · Erteleme: 0`
        );
        if (!drainAll || remaining === 0 || s.checked === 0) break;
      }

      const provNote = usedProviders.size > 0 ? ` [${Array.from(usedProviders).join(", ")}]` : "";
      showToast(
        `Paralel AI Doğrulama${provNote}: ${totalChecked} tarandı → ${totalActivated} aktif edildi, ${totalDead} temizlendi (kalan bekleyen: ${remaining}, erteleme: 0).`,
        "ok"
      );
      onRefresh();
    } catch (err: any) {
      showToast(err?.message || "Bekleyen doğrulama çalıştırılamadı", "err");
    } finally {
      setProcessingPending(false);
      setDrainingProgress(null);
    }
  };

  const aiQueries = (resources?.queries || []).filter((q) => q.engine === "gemini_ai");
  const aiLogs = (overview?.logs || []).filter((l) => {
    const ph = (l.phase || "").toLowerCase();
    const msg = (l.message || "").toLowerCase();
    return (
      ph === "ai" ||
      ph === "ai_agent" ||
      ph === "consortium_audit" ||
      ph === "pending_verify" ||
      ph === "forum_crawler" ||
      ph === "tvbro_agent" ||
      msg.includes("nvidia") ||
      msg.includes("nim") ||
      msg.includes("konsorsiyum") ||
      msg.includes("ai ")
    );
  });

  const handleAlgoResolve = async () => {
    setResolvingAlgo(true);
    try {
      const res = await api.autoResolveUnknownChannels(500);
      showToast(`Algoritmik Çözücü: ${res.resolvedCount || 0} bilinmeyen akış tanındı ve güncellendi.`, "ok");
      onRefresh();
    } catch (err: any) {
      showToast(err.message || "Algoritmik çözümleme başarısız", "err");
    } finally {
      setResolvingAlgo(false);
    }
  };

  const handleGeminiResolveUnknowns = async () => {
    setResolvingGemini(true);
    try {
      const res = await api.aiResolveUnknowns(25);
      showToast(`NVIDIA NIM: ${res.resolvedCount ?? res.count ?? 0} belirsiz kanal analiz edildi.`, "ok");
      onRefresh();
    } catch (err: any) {
      showToast(err.message || "AI çözümleme tamamlanamadı", "err");
    } finally {
      setResolvingGemini(false);
    }
  };

  const consortiumAgents = [
    {
      name: "Nemotron 3 Ultra 550B",
      model: "nvidia/nemotron-3-ultra-550b-a55b",
      badgeClass: "border-blue-400/30 bg-blue-500/10 text-blue-300",
      subAgents: [
        "Keşif Hedefi & URL Doğrulama Alt Ajanı",
        "1→Son Bölüm Tam Seri Takip Alt Ajanı",
        "M3U & Playlist Uyumluluk Alt Ajanı",
      ],
    },
    {
      name: "Kimi K3.1 Pro (NIM)",
      model: "moonshotai/kimi-k3.1-pro",
      badgeClass: "border-violet-400/30 bg-violet-500/10 text-violet-300",
      subAgents: [
        "Yeşilçam (1950–1989) vs Güncel (1990+) Alt Ajanı",
        "Ulusal Yayıncı Gruplama (ATV/Show/Star/NOW) Alt Ajanı",
        "Ölü Yayın 3x Tekrar & Kalıcı Tasfiye Alt Ajanı",
      ],
    },
    {
      name: "Qwen 4 35B (NIM)",
      model: "qwen/qwen4-35b-a3b",
      badgeClass: "border-emerald-400/30 bg-emerald-500/10 text-emerald-300",
      subAgents: [
        "Canlı TV AI Tekilleştirme (Maks 3 Ayna) Alt Ajanı",
        "Yıl, Kalite & 1080p Yükseltme Alt Ajanı",
        "WhatsApp & Geniş Özet Raporu Alt Ajanı",
      ],
    },
  ];

  return (
    <div className="space-y-6">
      {/* AI Engine Status Header Banner */}
      <section className="glass-panel rounded-2xl p-6 relative overflow-hidden">
        <div className="pointer-events-none absolute -top-20 -right-16 w-56 h-56 rounded-full bg-white/[0.04] blur-3xl" />
        <div className="relative z-10 flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-start sm:items-center gap-4 min-w-0">
            <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-blue-600/30 via-indigo-600/30 to-violet-600/30 border border-indigo-400/35 flex items-center justify-center text-indigo-300 shrink-0 glow-indigo">
              <BrainCircuit className="w-6 h-6" />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-base font-bold text-white">Yapay Zeka Süreçleri ve Otonom Bakım Ajanı</h2>
                <span className="text-[11px] font-mono px-2.5 py-0.5 rounded-full bg-indigo-500/20 text-indigo-200 border border-indigo-400/30">
                  {aiStatus?.model || "NVIDIA NIM"} · 40/dk Limit
                </span>
                {aiStatus?.configured ? (
                  aiStatus?.quotaStatus?.generalCoolingDown || aiStatus?.quotaStatus?.groundingCoolingDown ? (
                    <span className="text-[11px] font-mono px-2.5 py-0.5 rounded-full bg-amber-500/15 text-amber-300 border border-amber-500/30 font-semibold">
                      ● Hız Sınırı Soğutma ({Math.ceil(Math.max(aiStatus.quotaStatus.generalRemainingSec, aiStatus.quotaStatus.groundingRemainingSec) / 60)} dk · Yerel Motor Aktif)
                    </span>
                  ) : (
                    <span className="text-[11px] font-mono px-2.5 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 font-semibold">
                      ● NVIDIA NIM Çevrimiçi (40 İstek/dk)
                    </span>
                  )
                ) : (
                  <span className="text-[11px] font-mono px-2.5 py-0.5 rounded-full bg-amber-500/15 text-amber-300 border border-amber-500/30 font-semibold">
                    ● NVIDIA_API_KEY Bekleniyor (Yerel Yedek Aktif)
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-300 mt-1.5 leading-relaxed max-w-3xl">
                {aiStatus?.message ||
                  "Tüm yapay zeka rolleri yalnızca NVIDIA NIM modelleriyle (Nemotron 3 Ultra 550B, Kimi K3.1 Pro, Qwen 4 35B ve tüm aktif NIM modelleri) çalışır; 40 istek/dakika sınırı otomatik korunur."}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {onOpenReportDrawer && (
              <button
                type="button"
                onClick={onOpenReportDrawer}
                className="px-4 py-2.5 rounded-xl border border-indigo-400/35 bg-indigo-950/50 hover:bg-indigo-900/60 text-indigo-200 text-xs font-bold inline-flex items-center gap-2 transition-all whitespace-nowrap"
              >
                <ShieldCheck className="w-4 h-4 text-emerald-400" />
                <span>Geniş Özet Raporu</span>
              </button>
            )}
            <button
              type="button"
              onClick={onOpenTriAgent}
              className="px-4 py-2.5 rounded-xl bg-gradient-to-r from-blue-600 via-indigo-600 to-violet-600 hover:from-blue-500 hover:to-violet-500 text-white text-xs font-bold inline-flex items-center gap-2 shadow-lg shadow-indigo-950/60 transition-all active:scale-[0.98] whitespace-nowrap"
            >
              <BrainCircuit className="w-4 h-4" />
              <span>3 Yapay Zeka Konsorsiyumu</span>
            </button>
          </div>
        </div>
      </section>

      {/* Zero-Wait Parallel Pending Queue Drain Bar */}
      <section className="glass-panel rounded-2xl p-5 flex flex-wrap items-center justify-between gap-4 border border-white/12">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <CheckCheck className="w-4 h-4 text-emerald-400" />
            <h3 className="text-sm font-bold text-white">Paralel Çoklu AI Doğrulama &amp; Sıfır Erteleme Kapısı</h3>
            <span className="text-[11px] font-mono px-2.5 py-0.5 rounded-full bg-amber-500/15 text-amber-300 border border-amber-500/30 tabular-nums">
              Bekleyen: {Number(overview?.streams?.pending || 0).toLocaleString("tr-TR")}
            </span>
            <span className="text-[11px] font-mono px-2.5 py-0.5 rounded-full bg-blue-500/15 text-blue-300 border border-blue-400/30 tabular-nums">
              Kuyruk: {Number(overview?.engine?.queuedJobs || 0).toLocaleString("tr-TR")}
            </span>
          </div>
          <p className="text-xs text-slate-300 max-w-3xl">
            {drainingProgress
              ? drainingProgress
              : "Tüm aktif NVIDIA NIM modelleri 40 istek/dakika limitine uyarak bekleyen yayınları doğrular; hız sınırı dolarsa yerel kural motoru kuyruğu kesintisiz eritir."}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {processingPending && (
            <button
              type="button"
              onClick={() => {
                stopDrainRef.current = true;
              }}
              className="px-3 py-2.5 rounded-xl bg-rose-500/20 hover:bg-rose-500/30 text-rose-200 border border-rose-500/30 text-xs font-bold whitespace-nowrap"
            >
              Durdur
            </button>
          )}
          <button
            type="button"
            disabled={processingPending}
            onClick={() => void handleProcessPendingNow(true)}
            className="px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold inline-flex items-center gap-2 transition-all disabled:opacity-50 whitespace-nowrap"
          >
            {processingPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Zap className="w-4 h-4" />}
            <span>Bekleyenleri Tüm AI ile Sıfırla</span>
          </button>
        </div>
      </section>

      {/* 12-Role NVIDIA NIM Assignment Matrix */}
      <section className="glass-panel rounded-2xl p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-bold text-white flex items-center gap-2">
              <BrainCircuit className="w-4 h-4 text-indigo-400" />
              <span>12 Görevli NVIDIA NIM Model Atama Matrisi</span>
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              Sistemde yalnızca NVIDIA NIM aktiftir (40 istek/dk korumalı). Katalog denetimi, aktif koruma, kuyruk triyajı, bekleyen onayı, forum süzgeci, TV-Bro tarayıcı, film-dizi sınıflandırma, keşif planlama, ölü yayın teşhisi, EPG eşleme, M3U paket cerrahisi ve kalite kalkanı için dilediğiniz NVIDIA NIM modelini atayabilirsiniz.
            </p>
          </div>
          <button
            type="button"
            disabled={savingRoles || roles.length === 0}
            onClick={handleSaveRoles}
            className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold inline-flex items-center gap-2 transition-all disabled:opacity-50"
          >
            {savingRoles ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
            <span>Rol Atamalarını Kaydet</span>
          </button>
        </div>

        {/* Provider Server-Side Status Strip */}
        {providers.length > 0 && (
          <div className="flex flex-wrap gap-2">
            {providers.map((p) => (
              <span
                key={p.provider}
                className={`text-[10px] font-mono px-2.5 py-1 rounded-full border ${
                  p.coolingDown
                    ? "bg-amber-500/10 text-amber-300 border-amber-500/25"
                    : p.configured
                    ? "bg-emerald-500/10 text-emerald-300 border-emerald-500/25"
                    : "bg-slate-800/80 text-slate-400 border-white/10"
                }`}
              >
                {p.label}:{" "}
                {p.coolingDown
                  ? `Soğutma (${Math.ceil(p.cooldownRemainingSec / 60)}dk)`
                  : p.configured
                  ? `Aktif${typeof (p as any).remainingThisMin === "number" ? ` · Kalan ${(p as any).remainingThisMin}/${(p as any).rateLimitPerMin || 40}/dk` : ""}`
                  : `${p.envVarName} bekleniyor`}
              </span>
            ))}
          </div>
        )}

        <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-4">
          {roles.map((role) => {
            const selectedProviderMeta = providers.find((p) => p.provider === role.primaryProvider);
            const models = selectedProviderMeta?.availableModels || [];
            const stat = roleStats[role.roleId];
            return (
              <div
                key={role.roleId}
                className="rounded-xl border border-white/12 bg-black/55 backdrop-blur-md p-3.5 space-y-2.5"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-xs font-bold text-white truncate">{role.label}</div>
                    <p className="text-[11px] text-slate-400 mt-0.5 leading-snug">{role.description}</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleRoleChange(role.roleId, { enabled: !role.enabled })}
                    className={`text-[10px] font-mono px-2 py-0.5 rounded border shrink-0 ${
                      role.enabled
                        ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/30"
                        : "bg-slate-800 text-slate-400 border-white/10"
                    }`}
                  >
                    {role.enabled ? "Açık" : "Pasif"}
                  </button>
                </div>

                <div className="grid grid-cols-2 gap-2 pt-1">
                  <select
                    aria-label={`${role.label} Sağlayıcı`}
                    value={role.primaryProvider}
                    onChange={(e) => handleRoleChange(role.roleId, { primaryProvider: e.target.value })}
                    className="rounded-lg border border-white/15 bg-black/70 px-2 py-1.5 text-[11px] text-slate-200 outline-none focus:border-blue-400"
                  >
                    {providers.map((p) => (
                      <option key={p.provider} value={p.provider}>
                        {p.label}
                      </option>
                    ))}
                  </select>
                  <select
                    aria-label={`${role.label} Model`}
                    value={role.primaryModel}
                    onChange={(e) => handleRoleChange(role.roleId, { primaryModel: e.target.value })}
                    className="rounded-lg border border-white/15 bg-black/70 px-2 py-1.5 text-[11px] text-slate-200 outline-none focus:border-blue-400"
                  >
                    {models.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="pt-1.5 border-t border-white/5 text-[11px] font-mono space-y-0.5">
                  <div className="flex items-center justify-between gap-2 text-slate-300 tabular-nums">
                    <span>
                      İşlem: <strong className="text-white">{stat?.calls || 0}</strong>
                      {(stat?.approved || 0) > 0 || (stat?.rejected || 0) > 0
                        ? ` · ${stat?.approved || 0} onay / ${stat?.rejected || 0} ret`
                        : ""}
                    </span>
                    <span className="text-slate-400 shrink-0">
                      {stat?.lastRunAt ? new Date(stat.lastRunAt).toLocaleTimeString("tr-TR") : "Beklemede"}
                    </span>
                  </div>
                  <div className="text-[10px] text-indigo-300/90 truncate">
                    {stat?.lastModel
                      ? `Çalışan: ${stat.lastProvider}:${stat.lastModel}${stat.lastSummary ? ` · ${stat.lastSummary}` : ""}`
                      : `Yedek: ${role.fallbackChain.join(" → ")}`}
                  </div>
                  {(role as any).skillFile && (
                    <div className="text-[10px] text-emerald-300/80 truncate">
                      Skill: {(role as any).skillFile} {(role as any).skillLoaded ? "✓" : ""}
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* 3 Master AIs & 9 Sub-Agents Architecture */}
      <div className="grid gap-4 md:grid-cols-3">
        {consortiumAgents.map((agent) => (
          <section key={agent.model} className="glass-card rounded-2xl p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="font-bold text-sm text-white truncate">{agent.name}</div>
              <span className={`text-[10px] font-mono px-2 py-0.5 rounded-full border ${agent.badgeClass}`}>
                {agent.model}
              </span>
            </div>
            <div className="space-y-1.5">
              {agent.subAgents.map((sub, i) => (
                <div
                  key={i}
                  className="px-2.5 py-1.5 rounded-xl bg-black/55 border border-white/10 text-[11px] text-slate-300 flex items-center gap-2"
                >
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                  <span className="truncate">{sub}</span>
                </div>
              ))}
            </div>
          </section>
        ))}
      </div>

      {/* 4 Pipeline Stages Grid */}
      <div className="grid gap-5 md:grid-cols-2">
        {/* Stage 1: Discovery Query Generation */}
        <section className="glass-card rounded-2xl p-5 flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between gap-2 mb-3">
              <div className="flex items-center gap-2.5">
                <div className="p-2 rounded-xl bg-blue-500/15 border border-blue-400/30 text-blue-300">
                  <Search className="w-4 h-4" />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-white">1. Otonom Keşif Sorgusu Üretimi</h3>
                  <span className="text-[11px] font-mono text-blue-300/90 tabular-nums">
                    Havuzda {aiQueries.length} adet NVIDIA NIM sorgusu
                  </span>
                </div>
              </div>
              <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-blue-500/15 text-blue-300 border border-blue-400/25">
                Aşama 1
              </span>
            </div>
            <p className="text-xs text-slate-300 leading-relaxed mb-4">
              Canlı TV, sinema ve yerli diziler için yeni açık CDN ve yayıncı portal hedefleri üretir ve otomatik olarak{" "}
              <code className="font-mono text-indigo-300">discovery_queries</code> tablosuna ekler.
            </p>

            {aiQueries.length > 0 && (
              <div className="mb-4 rounded-xl bg-black/55 border border-white/12 p-3 space-y-1.5 max-h-28 overflow-auto">
                {aiQueries.slice(0, 4).map((q) => (
                  <div key={q.id} className="flex items-center justify-between gap-2 text-[11px] font-mono">
                    <span className="text-slate-300 truncate">{q.query}</span>
                    <span className="text-blue-300 shrink-0 tabular-nums">{q.hit_count || 0} isabet</span>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-white/10">
            <select
              aria-label="AI Keşif Odağı"
              value={aiFocus}
              onChange={(e) => setAiFocus(e.target.value as any)}
              className="rounded-xl border border-white/15 bg-black/65 px-3 py-2 text-xs text-slate-200 outline-none focus:border-indigo-400"
            >
              <option value="all">Karma Keşif (Tümü)</option>
              <option value="live_tv">Canlı TV</option>
              <option value="movies">Sinema Filmleri</option>
              <option value="series">Yerli Diziler</option>
            </select>
            <button
              type="button"
              onClick={() => onGenerateAiQueries(aiFocus)}
              disabled={generatingAiQueries}
              className="flex-1 px-3.5 py-2 rounded-xl bg-blue-600/90 hover:bg-blue-500 text-white text-xs font-bold inline-flex items-center justify-center gap-2 transition-all disabled:opacity-50 whitespace-nowrap"
            >
              {generatingAiQueries ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
              <span>AI Sorgu Üret</span>
            </button>
          </div>
        </section>

        {/* Stage 2: Unknown Channel & Stream Naming */}
        <section className="glass-card rounded-2xl p-5 flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between gap-2 mb-3">
              <div className="flex items-center gap-2.5">
                <div className="p-2 rounded-xl bg-violet-500/15 border border-violet-400/30 text-violet-300">
                  <Sparkles className="w-4 h-4" />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-white">2. Bilinmeyen Kanal &amp; Başlık Çözümleme</h3>
                  <span className="text-[11px] font-mono text-violet-300/90">Regex + CDN + NVIDIA NIM</span>
                </div>
              </div>
              <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-violet-500/15 text-violet-300 border border-violet-400/25">
                Aşama 2
              </span>
            </div>
            <p className="text-xs text-slate-300 leading-relaxed mb-4">
              Başlığı belirsiz, sayısal veya ham URL olarak yakalanan akışları önce hızlı CDN örüntü eşleştiricisiyle, ardından NVIDIA NIM ile anlamlı kanal/film adına ve kategorisine dönüştürür.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-indigo-400/10">
            <button
              type="button"
              onClick={handleAlgoResolve}
              disabled={resolvingAlgo}
              className="flex-1 px-3 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 border border-indigo-400/25 text-slate-200 text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-all disabled:opacity-50 whitespace-nowrap"
            >
              {resolvingAlgo ? <Loader2 className="w-3.5 h-3.5 animate-spin text-amber-400" /> : <Zap className="w-3.5 h-3.5 text-amber-400" />}
              <span>Hızlı İsimlendir</span>
            </button>
            <button
              type="button"
              onClick={handleGeminiResolveUnknowns}
              disabled={resolvingGemini}
              className="flex-1 px-3 py-2 rounded-xl bg-violet-600/90 hover:bg-violet-500 text-white text-xs font-bold inline-flex items-center justify-center gap-1.5 transition-all disabled:opacity-50 whitespace-nowrap"
            >
              {resolvingGemini ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <BrainCircuit className="w-3.5 h-3.5" />}
              <span>NVIDIA NIM ile Çöz (25)</span>
            </button>
          </div>
        </section>

        {/* Stage 3: Autonomous Maintenance Agent */}
        <section className="glass-card rounded-2xl p-5 flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between gap-2 mb-3">
              <div className="flex items-center gap-2.5">
                <div className="p-2 rounded-xl bg-amber-500/15 border border-amber-400/30 text-amber-300">
                  <Cpu className="w-4 h-4" />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-white">3. Otonom Bakım &amp; Onarım Ajanı</h3>
                  <span className="text-[11px] font-mono text-amber-300/90">Arka Plan Zamanlayıcısı</span>
                </div>
              </div>
              <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/25">
                Otomatik Döngü
              </span>
            </div>
            <p className="text-xs text-slate-300 leading-relaxed mb-3">
              Her periyodik bakım döngüsünde arka planda 4 kontrolü otomatik gerçekleştirir:
            </p>
            <ul className="space-y-1.5 text-xs text-slate-300">
              <li className="flex items-center gap-2">
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                <span>Karantinaya düşen Türk kanalları için alternatif yayın taraması</span>
              </li>
              <li className="flex items-center gap-2">
                <CheckCircle2 className="w-3.5 h-3.5 text-blue-400 shrink-0" />
                <span>Dizilerde eksik bölüm numaralarını tespit edip kazıma kuyruğuna ekleme</span>
              </li>
              <li className="flex items-center gap-2">
                <CheckCircle2 className="w-3.5 h-3.5 text-violet-400 shrink-0" />
                <span>Sürekli 403/timeout veren domainleri geçici soğumaya (cooldown) alma</span>
              </li>
            </ul>
          </div>

          <div className="mt-4 pt-2.5 border-t border-indigo-400/10 flex items-center justify-between text-[11px] font-mono text-slate-400">
            <span>Karantina havuzu:</span>
            <span className="text-amber-300 font-bold tabular-nums">
              {Number(overview?.streams?.quarantined || 0).toLocaleString("tr-TR")} akış izleniyor
            </span>
          </div>
        </section>

        {/* Stage 4: Tri-AI Consortium */}
        <section className="glass-card rounded-2xl p-5 flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between gap-2 mb-3">
              <div className="flex items-center gap-2.5">
                <div className="p-2 rounded-xl bg-emerald-500/15 border border-emerald-400/30 text-emerald-300">
                  <ShieldCheck className="w-4 h-4" />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-white">4. Üçlü Yapay Zeka Konsorsiyumu</h3>
                  <span className="text-[11px] font-mono text-emerald-300/90">Çoklu Model Konsensüsü</span>
                </div>
              </div>
              <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-indigo-500/15 text-indigo-300 border border-indigo-400/25">
                İnteraktif
              </span>
            </div>
            <p className="text-xs text-slate-300 leading-relaxed mb-4">
              Şüpheli, başlığı bozuk veya kalitesi belirsiz yayınlarda NVIDIA NIM üzerindeki Nemotron 3 Ultra 550B, Kimi K3.1 Pro ve Qwen 4 35B modellerini çapraz doğrulayarak ortak karar skoru üretir ve sonucu veritabanına işler.
            </p>
          </div>

          <div className="pt-2 border-t border-indigo-400/10">
            <button
              type="button"
              onClick={onOpenTriAgent}
              className="w-full px-4 py-2 rounded-xl bg-indigo-600/25 hover:bg-indigo-600/40 text-indigo-200 border border-indigo-400/30 text-xs font-bold inline-flex items-center justify-center gap-2 transition-all"
            >
              <Play className="w-3.5 h-3.5 fill-current" />
              <span>Konsorsiyum Panelini Aç</span>
            </button>
          </div>
        </section>
      </div>

      {/* Live AI Logs Table */}
      <section className="glass-panel rounded-2xl p-6">
        <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
          <div className="flex items-center gap-2">
            <Terminal className="w-4 h-4 text-indigo-400" />
            <h3 className="text-sm font-bold text-white">Yapay Zeka İşlem Günlükleri</h3>
            <span className="text-[11px] font-mono px-2 py-0.5 rounded-full bg-indigo-500/15 text-indigo-300 border border-indigo-400/25 tabular-nums">
              {aiLogs.length} Kayıt
            </span>
          </div>
          <span className="text-[11px] font-mono text-slate-400">
            Son 50 sistem günlüğü içindeki AI olayları
          </span>
        </div>

        <div className="max-h-80 overflow-auto rounded-xl bg-black/65 backdrop-blur-md border border-white/12 p-3 font-mono text-xs space-y-2">
          {aiLogs.map((l) => (
            <div
              key={l.id}
              className="flex items-start gap-3 border-b border-white/5 pb-2 last:border-0 px-2 py-1 rounded-lg hover:bg-white/[0.02]"
            >
              <span className="text-slate-500 whitespace-nowrap text-[11px]">
                {l.created_at ? new Date(l.created_at).toLocaleTimeString("tr-TR") : "--:--"}
              </span>
              <span
                className={`font-bold uppercase tracking-wider text-[10px] px-2 py-0.5 rounded-md border shrink-0 ${
                  l.level === "error"
                    ? "bg-rose-500/15 text-rose-300 border-rose-500/30"
                    : l.level === "warn"
                    ? "bg-amber-500/15 text-amber-300 border-amber-500/30"
                    : "bg-indigo-500/20 text-indigo-300 border-indigo-400/30"
                }`}
              >
                [{l.phase}]
              </span>
              <span className="text-slate-200 break-words leading-relaxed">{l.message}</span>
            </div>
          ))}

          {!aiLogs.length && (
            <div className="py-8 text-center text-slate-400 space-y-2">
              <p className="text-xs">Son sistem günlüklerinde henüz doğrudan AI olayı kaydedilmemiş.</p>
              <p className="text-[11px] text-slate-500">
                Yukarıdaki &quot;AI Sorgu Üret&quot; veya &quot;NVIDIA NIM ile Çöz&quot; butonlarından birini çalıştırdığınızda canlı AI adımları burada listelenir.
              </p>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
