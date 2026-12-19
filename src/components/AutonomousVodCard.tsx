import React, { useCallback, useEffect, useState } from "react";
import {
  Activity,
  Bot,
  Check,
  Clock,
  Copy,
  Film,
  Loader2,
  Pause,
  Play,
  RefreshCw,
  Server,
  Sliders,
  Zap,
} from "lucide-react";
import { api } from "../lib/api-client";
import { isClientRateLimited } from "../lib/client-cache-queue";

interface AutonomousStatusResponse {
  ok: boolean;
  daemonRunning: boolean;
  startedAt: string | null;
  activeTasks: string[];
  cycleRunning: boolean;
  config: {
    enabled: boolean;
    profile: "balanced" | "intensive" | "ultra";
    vodWorkerIntervalSec: number;
    vodCrawlerIntervalMin: number;
    crawlerMaxPages: number;
    workerBatchSize: number;
    verifyPendingAfterCrawl: boolean;
    updatedAt: string;
  };
  heartbeat: {
    cyclesCompleted: number;
    totalPagesScanned: number;
    totalItemsDiscovered: number;
    totalStreamsAdded: number;
    totalErrors: number;
    lastCycleStartedAt: string | null;
    lastCycleFinishedAt: string | null;
    lastCycleSource: string | null;
    lastCycleSummary: string;
    lastError: string | null;
  };
  vodOverview?: {
    totalMovies: number;
    totalSeries: number;
    queuedVodJobs: number;
    runningVodJobs: number;
  };
  hooks?: {
    autonomous24x7Url: string;
    vodOnlyUrl: string;
    discoverUrl: string;
    workerUrl: string;
  };
}

interface Props {
  compact?: boolean;
  onRefreshConsole?: () => void;
  onOpenDiscoveryTab?: () => void;
  showToast: (msg: string, type?: "ok" | "err") => void;
}

const PROFILE_META: Record<
  "balanced" | "intensive" | "ultra",
  { label: string; desc: string }
> = {
  balanced: { label: "Dengeli", desc: "25 dk keşif · 90 sn işleyici" },
  intensive: { label: "Yoğun 7/24", desc: "12 dk keşif · 40 sn işleyici" },
  ultra: { label: "Ultra Turbo", desc: "5 dk keşif · 20 sn işleyici" },
};

export function AutonomousVodCard({
  compact = false,
  onRefreshConsole,
  onOpenDiscoveryTab,
  showToast,
}: Props) {
  const [status, setStatus] = useState<AutonomousStatusResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [runningNow, setRunningNow] = useState(false);
  const [showCronSetup, setShowCronSetup] = useState(!compact);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const fetchStatus = useCallback(async (force = false) => {
    try {
      const res = await api.getAutonomousStatus(force);
      setStatus(res);
    } catch {
      // ignore initial transient
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchStatus(false);
    const id = setInterval(() => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      if (isClientRateLimited()) return;
      void fetchStatus(true);
    }, 120000);
    return () => clearInterval(id);
  }, [fetchStatus]);

  const handleToggleEnabled = async () => {
    if (!status) return;
    setSaving(true);
    try {
      const nextEnabled = !status.config.enabled;
      const res = await api.updateAutonomousConfig({ enabled: nextEnabled });
      setStatus((prev) => (prev ? { ...prev, ...res.status, config: res.config } : prev));
      showToast(
        nextEnabled
          ? "7/24 Tam Otonom Film & Dizi çekimi etkinleştirildi!"
          : "7/24 Otonom Film & Dizi arka plan döngüsü duraklatıldı.",
        "ok"
      );
    } catch (err: unknown) {
      showToast(err instanceof Error ? err.message : "Ayar güncellenemedi", "err");
    } finally {
      setSaving(false);
    }
  };

  const handleSelectProfile = async (profile: "balanced" | "intensive" | "ultra") => {
    setSaving(true);
    try {
      const res = await api.updateAutonomousConfig({ profile, enabled: true });
      setStatus((prev) => (prev ? { ...prev, ...res.status, config: res.config } : prev));
      showToast(`Otonom profil "${PROFILE_META[profile].label}" olarak kaydedildi.`, "ok");
    } catch (err: unknown) {
      showToast(err instanceof Error ? err.message : "Profil değiştirilemedi", "err");
    } finally {
      setSaving(false);
    }
  };

  const handleRunNow = async () => {
    setRunningNow(true);
    try {
      showToast("7/24 Tam Otonom Film & Dizi turu başlatıldı (15+ portal taranıyor)...", "ok");
      const res = await api.runAutonomousCycleNow();
      setStatus((prev) => (prev ? { ...prev, ...res.status } : prev));
      const r = res.result || {};
      showToast(
        `Tur tamamlandı: ${r.pagesScanned || 0} sayfa, ${r.itemsDiscovered || 0} içerik, ${r.streamsAdded || 0} yeni akış eklendi!`,
        "ok"
      );
      onRefreshConsole?.();
    } catch (err: unknown) {
      showToast(err instanceof Error ? err.message : "Tur tamamlanamadı", "err");
    } finally {
      setRunningNow(false);
    }
  };

  const copyText = async (key: string, val: string) => {
    try {
      await navigator.clipboard.writeText(val);
      setCopiedKey(key);
      showToast("Pano'ya kopyalandı", "ok");
      setTimeout(() => setCopiedKey(null), 2000);
    } catch {
      showToast("Kopyalama başarısız", "err");
    }
  };

  const enabled = status?.config?.enabled ?? true;
  const profile = status?.config?.profile ?? "intensive";
  const hb = status?.heartbeat;
  const vodOv = status?.vodOverview;
  const autonomousHookUrl = status?.hooks?.autonomous24x7Url || "";

  const githubActionYaml = `name: Core Stream Engine 7/24 Film ve Dizi Otonom Cekici
on:
  schedule:
    - cron: "*/10 * * * *"
  workflow_dispatch:
jobs:
  trigger-vod-crawler:
    runs-on: ubuntu-latest
    steps:
      - name: Tam Otonom Film & Dizi Turunu Tetikle
        run: |
          curl -fsSL -X POST "${autonomousHookUrl || "https://SENIN-UYGULAMA-URL/api/public/hooks/engine-autonomous?token=CRON_TOKEN"}"`;

  return (
    <section className="glass-panel rounded-2xl p-5 sm:p-6 relative overflow-hidden border border-white/12">
      <div className="pointer-events-none absolute -top-20 -left-20 w-56 h-56 bg-white/[0.03] rounded-full blur-3xl" />

      <div className="relative z-10 flex flex-wrap items-start justify-between gap-4">
        <div className="flex items-start gap-3 min-w-0">
          <div
            className={`w-10 h-10 rounded-xl border flex items-center justify-center shrink-0 ${
              enabled
                ? "bg-emerald-500/20 border-emerald-400/35 text-emerald-300"
                : "bg-slate-800/80 border-slate-600/40 text-slate-400"
            }`}
          >
            <Bot className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-sm font-bold text-white tracking-tight">
                7/24 Tam Otonom Film &amp; Dizi Çekim Modülü
              </h2>
              <span
                className={`inline-flex items-center gap-1.5 text-[10px] font-mono px-2.5 py-0.5 rounded-full border font-bold ${
                  enabled
                    ? "bg-emerald-500/15 text-emerald-300 border-emerald-400/30"
                    : "bg-slate-800 text-slate-400 border-slate-600/30"
                }`}
              >
                <span className={`w-1.5 h-1.5 rounded-full ${enabled ? "bg-emerald-400 animate-pulse" : "bg-slate-500"}`} />
                {enabled ? "7/24 ARKA PLAN AKTİF" : "DURAKLATILDI"}
              </span>
              {(runningNow || status?.cycleRunning) && (
                <span className="inline-flex items-center gap-1 text-[10px] font-mono px-2 py-0.5 rounded-full bg-blue-500/20 text-blue-300 border border-blue-400/30">
                  <Loader2 className="w-3 h-3 animate-spin" />
                  <span>Şu An Taranıyor…</span>
                </span>
              )}
            </div>
            <p className="text-xs text-slate-300 mt-1 leading-relaxed">
              Tarayıcı kapalıyken veya konsola girilmediğinde bile sunucu içindeki zamanlayıcı ve harici cron kancası 15+ film/dizi portalını sürekli tarayıp çalışan 1080p/720p akışları otomatik ekler.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            disabled={saving || loading}
            onClick={handleToggleEnabled}
            className={`inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-bold border transition-all disabled:opacity-50 ${
              enabled
                ? "bg-amber-500/15 hover:bg-amber-500/25 text-amber-200 border-amber-400/30"
                : "bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-200 border-emerald-400/35"
            }`}
          >
            {enabled ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
            <span>{enabled ? "Duraklat" : "7/24 Başlat"}</span>
          </button>

          <button
            type="button"
            disabled={runningNow}
            onClick={handleRunNow}
            className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-blue-600 via-indigo-600 to-violet-600 hover:from-blue-500 hover:to-violet-500 px-3.5 py-2 text-xs font-bold text-white shadow-lg shadow-indigo-950/60 transition-all disabled:opacity-50"
          >
            {runningNow ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Zap className="w-3.5 h-3.5 text-amber-300" />}
            <span>{runningNow ? "Taranıyor…" : "Şimdi Tam Tur Çalıştır"}</span>
          </button>

          {compact && onOpenDiscoveryTab ? (
            <button
              type="button"
              onClick={onOpenDiscoveryTab}
              className="inline-flex items-center gap-1.5 rounded-xl border border-indigo-400/25 bg-slate-900/70 hover:bg-indigo-950/60 px-3 py-2 text-xs font-semibold text-indigo-200 transition-colors"
            >
              <Sliders className="w-3.5 h-3.5" />
              <span>7/24 Cron &amp; Ayarlar</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => fetchStatus(true)}
              className="p-2 rounded-xl border border-indigo-400/20 bg-slate-900/70 hover:bg-indigo-950/50 text-slate-300"
              title="Durumu Yenile"
            >
              <RefreshCw className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Live Metrics & Speed Profile Row */}
      <div className="relative z-10 mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-5 text-xs">
        <div className="rounded-xl border border-white/10 bg-black/55 backdrop-blur-md p-3">
          <div className="text-[10px] font-mono text-slate-400 flex items-center gap-1">
            <Activity className="w-3 h-3 text-emerald-400" />
            <span>Tamamlanan Tur</span>
          </div>
          <div className="text-lg font-black text-white font-mono tabular-nums mt-0.5">
            {(hb?.cyclesCompleted ?? 0).toLocaleString("tr-TR")}
          </div>
          <div className="text-[10px] text-slate-500 font-mono truncate">
            {hb?.lastCycleSource ? `Son kaynak: ${hb.lastCycleSource}` : "Bekleniyor"}
          </div>
        </div>

        <div className="rounded-xl border border-white/10 bg-black/55 backdrop-blur-md p-3">
          <div className="text-[10px] font-mono text-slate-400 flex items-center gap-1">
            <Film className="w-3 h-3 text-blue-400" />
            <span>Bulunan İçerik</span>
          </div>
          <div className="text-lg font-black text-blue-200 font-mono tabular-nums mt-0.5">
            {(hb?.totalItemsDiscovered ?? 0).toLocaleString("tr-TR")}
          </div>
          <div className="text-[10px] text-slate-500 font-mono">
            {(hb?.totalPagesScanned ?? 0).toLocaleString("tr-TR")} sayfa tarandı
          </div>
        </div>

        <div className="rounded-xl border border-white/10 bg-black/55 backdrop-blur-md p-3">
          <div className="text-[10px] font-mono text-slate-400 flex items-center gap-1">
            <Zap className="w-3 h-3 text-amber-400" />
            <span>Eklenen Akış</span>
          </div>
          <div className="text-lg font-black text-emerald-300 font-mono tabular-nums mt-0.5">
            {(hb?.totalStreamsAdded ?? 0).toLocaleString("tr-TR")}
          </div>
          <div className="text-[10px] text-slate-500 font-mono">
            Kuyruk: {(vodOv?.queuedVodJobs ?? 0).toLocaleString("tr-TR")} iş
          </div>
        </div>

        <div className="rounded-xl border border-white/10 bg-black/55 backdrop-blur-md p-3 sm:col-span-2">
          <div className="text-[10px] font-mono text-slate-400 flex items-center justify-between gap-2 mb-1.5">
            <span className="flex items-center gap-1">
              <Clock className="w-3 h-3 text-violet-400" />
              <span>Otonom Tarama Yoğunluğu</span>
            </span>
            <span className="text-indigo-300">
              {status?.config ? `${status.config.vodCrawlerIntervalMin} dk / ${status.config.vodWorkerIntervalSec} sn` : ""}
            </span>
          </div>
          <div className="grid grid-cols-3 gap-1.5">
            {(["balanced", "intensive", "ultra"] as const).map((pKey) => (
              <button
                key={pKey}
                type="button"
                disabled={saving}
                onClick={() => handleSelectProfile(pKey)}
                className={`px-2 py-1.5 rounded-lg text-[11px] font-semibold border transition-all text-center ${
                  profile === pKey
                    ? "bg-indigo-600/80 text-white border-indigo-400/50 shadow"
                    : "bg-slate-900/70 text-slate-300 border-white/10 hover:border-indigo-400/30"
                }`}
                title={PROFILE_META[pKey].desc}
              >
                {PROFILE_META[pKey].label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Last Cycle Summary Bar */}
      {hb?.lastCycleSummary && (
        <div className="relative z-10 mt-3 rounded-xl border border-white/10 bg-black/55 px-3.5 py-2 text-[11px] text-slate-300 flex flex-wrap items-center justify-between gap-2 font-mono">
          <span className="truncate">{hb.lastCycleSummary}</span>
          {hb.lastCycleFinishedAt && (
            <span className="text-slate-400 shrink-0">
              {new Date(hb.lastCycleFinishedAt).toLocaleString("tr-TR")}
            </span>
          )}
        </div>
      )}

      {/* External Cloud Cron / Serverless 24/7 Setup (Full view or toggleable) */}
      {(!compact || showCronSetup) && autonomousHookUrl && (
        <div className="relative z-10 mt-4 rounded-xl border border-white/12 bg-black/60 backdrop-blur-md p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Server className="w-4 h-4 text-blue-400 shrink-0" />
              <div>
                <h3 className="text-xs font-bold text-white">
                  Siteye veya Geliştirme Ortamına Girmeden 7/24 Bulut Tetikleme (External Cron)
                </h3>
                <p className="text-[11px] text-slate-400">
                  Paylaşılan Cloud Run uygulamanız uzun süre ziyaret edilmediğinde uykuya geçerse, aşağıdaki URL&apos;yi ücretsiz bir cron servisine (cron-job.org, Google Cloud Scheduler veya GitHub Actions) ekleyerek sunucu uykudayken bile her 10 dakikada bir film ve dizi çekimini sürdürebilirsiniz.
                </p>
              </div>
            </div>
          </div>

          <div className="space-y-2">
            <div className="text-[10px] font-mono uppercase text-slate-400">
              Tam Otonom Film &amp; Dizi Webhook URL (GET / POST)
            </div>
            <div className="flex items-center gap-2">
              <input
                readOnly
                value={autonomousHookUrl}
                className="flex-1 rounded-xl border border-white/15 bg-black/75 px-3 py-2 text-[11px] font-mono text-emerald-300 outline-none"
              />
              <button
                type="button"
                onClick={() => copyText("hook", autonomousHookUrl)}
                className="inline-flex items-center gap-1.5 rounded-xl border border-indigo-400/25 bg-indigo-500/15 hover:bg-indigo-500/25 px-3 py-2 text-xs font-semibold text-indigo-200 transition-colors shrink-0"
              >
                {copiedKey === "hook" ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                <span>Kopyala</span>
              </button>
            </div>
          </div>

          {!compact && (
            <div className="space-y-1.5 pt-2 border-t border-white/5">
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-mono uppercase text-slate-400">
                  Ücretsiz GitHub Actions (.github/workflows/autonomous-vod.yml) Şablonu
                </span>
                <button
                  type="button"
                  onClick={() => copyText("yaml", githubActionYaml)}
                  className="inline-flex items-center gap-1 text-[11px] text-blue-300 hover:text-blue-200 font-semibold"
                >
                  {copiedKey === "yaml" ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                  <span>YAML Kopyala</span>
                </button>
              </div>
              <pre className="rounded-xl border border-white/10 bg-black/50 p-3 text-[10px] font-mono text-slate-300 overflow-x-auto leading-relaxed">
                {githubActionYaml}
              </pre>
            </div>
          )}
        </div>
      )}

      {compact && (
        <div className="relative z-10 mt-2.5 flex justify-end">
          <button
            type="button"
            onClick={() => setShowCronSetup((v) => !v)}
            className="text-[11px] text-indigo-300 hover:text-indigo-200 font-semibold transition-colors"
          >
            {showCronSetup ? "Harici Cron URL'yi Gizle ▲" : "Site Kapalıyken 7/24 Çalıştırma Webhook URL'sini Göster ▼"}
          </button>
        </div>
      )}
    </section>
  );
}
