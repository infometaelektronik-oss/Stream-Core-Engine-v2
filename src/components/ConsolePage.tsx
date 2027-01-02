import React, { Suspense, useEffect, useState } from "react";
import {
  Activity,
  Boxes,
  Globe2,
  Loader2,
  LogOut,
  Play,
  RefreshCw,
  Radio,
  Rss,
  Shield,
  Trash2,
  Waves,
  Webhook,
  Search,
  CheckCircle2,
  Database,
  ChevronRight,
  Sparkles,
  AlertCircle,
  Zap,
  Gauge,
  Film,
  Download,
  BrainCircuit,
  ShieldAlert,
  ArrowUpDown,
  Github,
  FileCode2,
  RotateCcw,
  ChevronDown,
  SlidersHorizontal,
  Bell,
  Menu,
  X,
  Clapperboard,
  Clock,
  FileBarChart2,
  MessageCircle,
  Tv,
  ShieldCheck,
  Cloud,
  Star,
  Newspaper,
  Layers,
  Terminal,
} from "lucide-react";
import { api, type OverviewResponse, type ResourcesResponse, type StreamItem } from "../lib/api-client";
import { isClientRateLimited } from "../lib/client-cache-queue";
import { PoolStatusDonut, SparklineSvg, TelemetryAreaChart } from "./OverviewCharts";
import { useFirebase } from "./FirebaseProvider";
import type { UserPlaylistPresetDoc } from "../lib/firebase";
import { lazyWithRetry } from "../lib/lazy-with-retry";
import { CrawlJobsModal } from "./CrawlJobsModal";
import { TgNexoraApiCard } from "./TgNexoraApiCard";

const HlsPlayerModal = lazyWithRetry(() => import("./HlsPlayerModal").then((m) => ({ default: m.HlsPlayerModal })));
const VodTab = lazyWithRetry(() => import("./VodTab").then((m) => ({ default: m.VodTab })));
const NewsTab = lazyWithRetry(() => import("./NewsTab").then((m) => ({ default: m.NewsTab })));
const ForeignSeriesTab = lazyWithRetry(() => import("./ForeignSeriesTab").then((m) => ({ default: m.ForeignSeriesTab })));
const TvProgramsTab = lazyWithRetry(() => import("./TvProgramsTab").then((m) => ({ default: m.TvProgramsTab })));
const TurkishCinemaTab = lazyWithRetry(() => import("./TurkishCinemaTab").then((m) => ({ default: m.TurkishCinemaTab })));
const ForeignChannelsTab = lazyWithRetry(() => import("./ForeignChannelsTab").then((m) => ({ default: m.ForeignChannelsTab })));
const M3uExportModal = lazyWithRetry(() => import("./M3uExportModal").then((m) => ({ default: m.M3uExportModal })));
const TriAgentModal = lazyWithRetry(() => import("./TriAgentModal").then((m) => ({ default: m.TriAgentModal })));
const GithubSyncModal = lazyWithRetry(() => import("./GithubSyncModal").then((m) => ({ default: m.GithubSyncModal })));
const CoreEngineModal = lazyWithRetry(() => import("./CoreEngineModal").then((m) => ({ default: m.CoreEngineModal })));
const AiProcessesTab = lazyWithRetry(() => import("./AiProcessesTab").then((m) => ({ default: m.AiProcessesTab })));
const ConsortiumReportDrawer = lazyWithRetry(() =>
  import("./ConsortiumReportDrawer").then((m) => ({ default: m.ConsortiumReportDrawer }))
);
const FirebaseCloudCard = lazyWithRetry(() =>
  import("./FirebaseCloudCard").then((m) => ({ default: m.FirebaseCloudCard }))
);
const AutonomousVodCard = lazyWithRetry(() =>
  import("./AutonomousVodCard").then((m) => ({ default: m.AutonomousVodCard }))
);
const TvBroEnginePanel = lazyWithRetry(() =>
  import("./TvBroEnginePanel").then((m) => ({ default: m.TvBroEnginePanel }))
);
const QuarantineTab = lazyWithRetry(() =>
  import("./QuarantineTab").then((m) => ({ default: m.QuarantineTab }))
);

interface Props {
  onNavigate: (route: string) => void;
  onLogout: () => void;
}

const TABS = [
  { id: "overview", label: "Genel Bakış", icon: Activity },
  { id: "streams", label: "Canlı TV & Akışlar", icon: Waves },
  { id: "foreign_channels", label: "Yabancı Kanallar", icon: Globe2 },
  { id: "news", label: "Haberler", icon: Newspaper },
  { id: "vod", label: "Film & Dizi", icon: Film },
  { id: "foreign_series", label: "Platform & Yabancı", icon: Layers },
  { id: "tv_programs", label: "TV & Komedi", icon: Tv },
  { id: "turkish_cinema", label: "Türk Sineması", icon: Clapperboard },
  { id: "quarantine", label: "Karantina & Pasif", icon: ShieldAlert },
  { id: "tvbro", label: "TV-Bro & Forumlar", icon: Tv },
  { id: "ai_engine", label: "Yapay Zeka Süreçleri", icon: BrainCircuit },
  { id: "discovery", label: "Otonom Keşif", icon: Globe2 },
  { id: "network", label: "Proxy & Kazıma", icon: Shield },
  { id: "integrations", label: "Bildirim & EPG", icon: Webhook },
] as const;

type TabId = (typeof TABS)[number]["id"];

const inputCls =
  "rounded-xl border border-white/15 bg-black/55 backdrop-blur-md px-3.5 py-2.5 text-sm text-slate-100 placeholder-slate-500 outline-none focus:border-blue-400/60 focus:ring-1 focus:ring-white/20 transition-all";
const btnCls =
  "inline-flex items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-blue-600 via-indigo-600 to-violet-600 hover:from-blue-500 hover:to-violet-500 text-white font-bold px-4 py-2.5 text-sm transition-all shadow-lg shadow-indigo-950/60 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap";
const ghostCls =
  "inline-flex items-center justify-center gap-2 rounded-xl border border-indigo-400/20 bg-slate-900/65 hover:bg-indigo-950/50 hover:border-indigo-400/40 text-slate-200 px-3.5 py-2 text-sm transition-all active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap";

function Card({
  title,
  children,
  right,
  badge,
}: {
  title?: string;
  children: React.ReactNode;
  right?: React.ReactNode;
  badge?: string;
}) {
  return (
    <section className="glass-panel rounded-2xl p-6 relative overflow-hidden group">
      <div className="pointer-events-none absolute -top-16 -right-16 w-40 h-40 bg-white/[0.03] rounded-full blur-3xl group-hover:bg-white/[0.06] transition-all" />
      {title && (
        <header className="mb-5 flex flex-wrap items-center justify-between gap-3 relative z-10">
          <div className="flex items-center gap-2.5">
            <h2 className="text-xs font-bold uppercase tracking-wider text-slate-200 font-mono flex items-center gap-2">
              <span className="w-1.5 h-1.5 rounded-full bg-blue-400" />
              <span>{title}</span>
            </h2>
            {badge && (
              <span className="text-[10px] font-mono px-2.5 py-0.5 rounded-full bg-indigo-500/15 text-indigo-300 border border-indigo-400/30 font-semibold">
                {badge}
              </span>
            )}
          </div>
          {right}
        </header>
      )}
      <div className="relative z-10">{children}</div>
    </section>
  );
}

export function ConsolePage({ onNavigate, onLogout }: Props) {
  const { user: cloudUser, loginWithGoogle } = useFirebase();
  const [cloudConnecting, setCloudConnecting] = useState(false);
  const [tab, setTab] = useState<TabId>("overview");
  const [overview, setOverview] = useState<OverviewResponse | null>(null);
  const [resources, setResources] = useState<ResourcesResponse | null>(null);
  const [loadingOverview, setLoadingOverview] = useState(true);
  const [runningTask, setRunningTask] = useState<string | null>(null);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [toastType, setToastType] = useState<"ok" | "err">("ok");
  const [previewStream, setPreviewStream] = useState<StreamItem | null>(null);

  const [isM3uModalOpen, setIsM3uModalOpen] = useState(false);
  const [isTriAgentModalOpen, setIsTriAgentModalOpen] = useState(false);
  const [isReportDrawerOpen, setIsReportDrawerOpen] = useState(false);
  const [isGithubModalOpen, setIsGithubModalOpen] = useState(false);
  const [isCoreEngineModalOpen, setIsCoreEngineModalOpen] = useState(false);
  const [isJobsModalOpen, setIsJobsModalOpen] = useState(false);
  const [triAgentTargetStream, setTriAgentTargetStream] = useState<StreamItem | null>(null);
  const [isToolsMenuOpen, setIsToolsMenuOpen] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [globalSearch, setGlobalSearch] = useState("");
  const [masterProgress, setMasterProgress] = useState<string | null>(null);
  const [quarantineInitialStatus, setQuarantineInitialStatus] = useState<"quarantined" | "inactive" | "all">("quarantined");
  const [streamsPreset, setStreamsPreset] = useState<{
    filterMode?: "all" | "tr" | "livetv" | "m3u";
    tier?: string;
    status?: string;
    q?: string;
    nonce: number;
  }>({ nonce: 0 });
  const [aiStatus, setAiStatus] = useState<{
    provider: string;
    model: string;
    thinkingLevel: string;
    configured: boolean;
    message?: string;
    capabilities?: string[];
  } | null>(null);
  const [generatingAiQueries, setGeneratingAiQueries] = useState(false);

  const handleRunMasterPipeline = async () => {
    setRunningTask("master_pipeline");
    try {
      setMasterProgress("1/4: Otonom Keşif...");
      showToast("Otonom AI Çekirdeği devrede: Keşif & Kazıma başlatıldı...", "ok");
      await api.runEngine("discover").catch(() => {});
      await api.runEngine("media_crawler").catch(() => {});

      setMasterProgress("2/4: Kuyruklar İşleniyor...");
      await api.runEngine("worker").catch(() => {});
      await api.runEngine("vod_worker").catch(() => {});

      setMasterProgress("3/4: Sağlık Taraması...");
      await api.runEngine("health").catch(() => {});

      setMasterProgress("4/4: EPG Senkronu...");
      await api.runEngine("epg").catch(() => {});

      showToast("Otonom AI Pipeline tamamlandı! Tüm akışlar, filmler ve diziler güncellendi.", "ok");
      loadData();
    } catch (err: any) {
      showToast(err.message || "Pipeline sırasında hata oluştu", "err");
    } finally {
      setRunningTask(null);
      setMasterProgress(null);
    }
  };

  const showToast = (msg: string, type: "ok" | "err" = "ok") => {
    setToastMessage(msg);
    setToastType(type);
    setTimeout(() => setToastMessage(null), 4000);
  };

  const loadData = async (forceRefresh = false) => {
    try {
      setLoadingOverview(true);
      const [o, r, ai] = await Promise.all([
        api.getOverview(forceRefresh),
        api.getResources(forceRefresh),
        api.getAiStatus().catch(() => null),
      ]);
      setOverview(o);
      setResources(r);
      if (ai) setAiStatus(ai);
    } catch (err: any) {
      showToast(err.message, "err");
    } finally {
      setLoadingOverview(false);
    }
  };

  const handleGenerateAiQueries = async (focus: "all" | "live_tv" | "movies" | "series" = "all") => {
    setGeneratingAiQueries(true);
    try {
      const res = await api.aiGenerateQueries({ focus, count: 5 });
      showToast(
        `NVIDIA NIM: ${res.inserted || res.queries?.length || 0} yeni keşif sorgusu oluşturuldu ve havuza eklendi`,
        "ok"
      );
      await loadData();
    } catch (err: any) {
      showToast(err.message || "AI sorgu üretimi tamamlanamadı", "err");
    } finally {
      setGeneratingAiQueries(false);
    }
  };

  useEffect(() => {
    loadData();
    const interval = setInterval(() => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      if (isClientRateLimited()) return;
      api.getOverview(true).then(setOverview).catch(() => {});
    }, 120000);
    return () => clearInterval(interval);
  }, []);

  const handleRunTask = async (task: "discover" | "worker" | "health" | "epg" | "media_crawler" | "vod_worker") => {
    setRunningTask(task);
    try {
      const res = await api.runEngine(task);
      const msg =
        task === "health"
          ? res.message ||
            res.result?.message ||
            `Sağlık Taraması tamamlandı (${res.result?.checked || 0} kontrol, ${res.result?.restored || 0} onarıldı, Skor: %${res.result?.healthScore ?? 100})`
          : task === "media_crawler"
          ? `Yerli dizi & film kazıma görevi tamamlandı (${res.result?.itemsDiscovered || 0} içerik bulundu, ${res.result?.streamsAdded || 0} yeni akış eklendi)`
          : task === "vod_worker"
          ? `Film ve Dizi kuyruğu işlendi (${res.result?.processedCount || res.result?.processed || 0} içerik ayrıştırıldı, ${res.result?.activeStreams || res.result?.streamsFound || 0} aktif stream doğrulandı)`
          : res.message || `${task} görevi başarıyla tamamlandı`;
      showToast(msg, "ok");
      await loadData(true);
    } catch (err: any) {
      showToast(err.message || `${task} görevi sırasında hata oluştu`, "err");
    } finally {
      setRunningTask(null);
    }
  };

  const handleRunStandaloneMediaCrawlerPy = async () => {
    setRunningTask("media_crawler_py");
    try {
      const res = await api.runMediaCrawlerPy({ pages: 1, enqueue: true });
      showToast(
        res.message || `media_crawler.py tamamlandı (${res.count || 0} içerik, ${res.enqueued || 0} kuyruğa alındı)`,
        "ok"
      );
      await loadData(true);
    } catch (err: any) {
      showToast(err.message || "Bağımsız media_crawler.py çalıştırılamadı", "err");
    } finally {
      setRunningTask(null);
    }
  };

  const handleGlobalSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = globalSearch.trim();
    setStreamsPreset({
      filterMode: "all",
      tier: "",
      status: "",
      q: trimmed,
      nonce: Date.now(),
    });
    setTab("streams");
  };

  const activeTabMeta = TABS.find((t) => t.id === tab) || TABS[0];
  const queuedJobsCount = overview?.engine?.queuedJobs || 0;

  const renderSidebarBody = (onSelectTab?: () => void) => (
    <div className="flex flex-col h-full justify-between p-4">
      <div className="space-y-6">
        {/* Brand */}
        <div
          onClick={() => {
            onNavigate("/");
            onSelectTab?.();
          }}
          className="flex items-center gap-3 px-2 py-1.5 cursor-pointer group"
        >
          <img
            src="/assets/logo-sm.webp"
            alt="Core Stream Engine Logo"
            referrerPolicy="no-referrer"
            className="h-11 w-11 rounded-xl object-cover border border-blue-400/40 shadow-lg shadow-blue-950/70 shrink-0"
          />
          <div className="min-w-0">
            <div className="text-sm font-extrabold tracking-tight text-white leading-tight truncate">
              Core Stream Engine
            </div>
            <div className="text-[10px] font-mono tracking-widest text-indigo-300/80 uppercase mt-0.5">
              VOD &amp; IPTV OS
            </div>
          </div>
        </div>

        {/* Navigation Links */}
        <nav className="space-y-1">
          {TABS.map(({ id, label, icon: Icon }) => {
            const isActive = tab === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => {
                  setTab(id);
                  onSelectTab?.();
                }}
                className={`w-full flex items-center gap-3 rounded-xl px-3.5 py-2.5 text-xs font-semibold transition-all whitespace-nowrap ${
                  isActive
                    ? "bg-gradient-to-r from-blue-600 via-indigo-600 to-violet-600 text-white shadow-lg shadow-indigo-950/70"
                    : "text-slate-400 hover:text-white hover:bg-indigo-500/10"
                }`}
              >
                <Icon className={`h-4 w-4 shrink-0 ${isActive ? "text-white" : id === "quarantine" ? "text-amber-400" : "text-slate-400"}`} />
                <span className="truncate flex-1 text-left">{label}</span>
                {id === "quarantine" && Number(overview?.streams?.quarantined || 0) > 0 && (
                  <span
                    className={`px-1.5 py-0.5 rounded-full text-[10px] font-mono font-bold leading-none ${
                      isActive
                        ? "bg-white/25 text-white"
                        : "bg-amber-500/20 text-amber-300 border border-amber-400/35"
                    }`}
                  >
                    {Number(overview?.streams?.quarantined || 0)}
                  </span>
                )}
              </button>
            );
          })}
        </nav>
      </div>

      {/* Bottom Quick-Action Panel (Motor Controls Only) */}
      <div className="mt-6 rounded-2xl border border-white/12 bg-black/55 backdrop-blur-xl p-3.5 space-y-2.5">
        <div className="flex items-center justify-between text-[11px] font-mono text-indigo-200/90">
          <span className="font-semibold">Otonom Motor</span>
          <span className="text-emerald-400 flex items-center gap-1">
            <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
            Hazır
          </span>
        </div>

        <button
          type="button"
          onClick={handleRunMasterPipeline}
          disabled={runningTask !== null}
          className="w-full rounded-xl bg-gradient-to-r from-blue-600 via-indigo-600 to-violet-600 hover:from-blue-500 hover:to-violet-500 text-white font-bold px-3 py-2.5 text-xs inline-flex items-center justify-center gap-2 shadow-lg shadow-indigo-950/70 transition-all active:scale-[0.98] disabled:opacity-50 whitespace-nowrap"
          title="Tek Tıkla Tam Otonom Döngü: AI Keşif, Medya Kazıma, VOD Kuyrukları, Sağlık Taraması ve EPG"
        >
          {runningTask === "master_pipeline" ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin shrink-0" />
          ) : (
            <Zap className="h-3.5 w-3.5 shrink-0 fill-current" />
          )}
          <span className="truncate">
            {runningTask === "master_pipeline" ? masterProgress || "İşleniyor..." : "Otonom AI Çekirdeği"}
          </span>
        </button>

        <div className="grid grid-cols-2 gap-1.5">
          <button
            type="button"
            onClick={() => {
              setTab("tvbro");
              onSelectTab?.();
            }}
            className="rounded-xl border border-indigo-400/20 bg-slate-900/70 hover:bg-indigo-950/60 text-slate-200 px-2.5 py-2 text-[11px] font-semibold inline-flex items-center justify-center gap-1 transition-colors whitespace-nowrap"
            title="Motor İçi Otonom TV-Bro & Forum Tarayıcısı"
          >
            <Tv className="h-3.5 w-3.5 text-blue-400 shrink-0" />
            <span>TV-Bro</span>
          </button>
          <button
            type="button"
            onClick={() => setIsM3uModalOpen(true)}
            className="rounded-xl border border-indigo-400/20 bg-slate-900/70 hover:bg-indigo-950/60 text-slate-200 px-2.5 py-2 text-[11px] font-semibold inline-flex items-center justify-center gap-1 transition-colors whitespace-nowrap"
            title="M3U / IPTV İndir"
          >
            <Download className="h-3.5 w-3.5 text-violet-400 shrink-0" />
            <span>M3U Al</span>
          </button>
        </div>

        <button
          type="button"
          onClick={() => {
            onNavigate("/landing");
            onSelectTab?.();
          }}
          className="w-full rounded-xl border border-white/10 bg-white/5 hover:bg-white/10 text-slate-300 hover:text-white px-3 py-1.5 text-[11px] font-medium transition-colors text-center"
        >
          ← Giriş Ana Sayfası
        </button>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen bg-transparent text-slate-100 flex selection:bg-indigo-500/30 selection:text-indigo-200 antialiased">
      {/* Toast Notification */}
      {toastMessage && (
        <div
          className={`fixed bottom-6 right-6 z-50 px-4 py-3 rounded-xl border shadow-2xl flex items-center gap-2.5 text-xs font-semibold backdrop-blur-xl transition-all ${
            toastType === "ok"
              ? "bg-black/85 border-white/20 text-slate-100"
              : "bg-black/85 border-rose-500/45 text-rose-200"
          }`}
        >
          <span
            className={`w-2 h-2 rounded-full shrink-0 ${
              toastType === "ok" ? "bg-emerald-400" : "bg-rose-400"
            }`}
          />
          <span>{toastMessage}</span>
        </div>
      )}

      {/* Desktop Fixed Vertical Sidebar */}
      <aside className="hidden lg:flex lg:w-64 lg:flex-col lg:fixed lg:inset-y-0 z-30 border-r border-white/12 bg-black/62 backdrop-blur-2xl">
        {renderSidebarBody()}
      </aside>

      {/* Mobile Drawer Sidebar */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-black/75 backdrop-blur-sm"
            onClick={() => setMobileMenuOpen(false)}
          />
          <aside className="relative w-72 max-w-[85vw] bg-black/85 backdrop-blur-2xl border-r border-white/15 h-full z-10 overflow-y-auto">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(false)}
              className="absolute top-4 right-4 p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-white/10"
              aria-label="Menüyü Kapat"
            >
              <X className="w-4 h-4" />
            </button>
            {renderSidebarBody(() => setMobileMenuOpen(false))}
          </aside>
        </div>
      )}

      {/* Right Main Column */}
      <div className="flex-1 flex flex-col min-w-0 lg:pl-64">
        {/* Top Header Bar */}
        <header className="sticky top-0 z-20 border-b border-white/12 bg-black/58 backdrop-blur-2xl">
          <div className="mx-auto flex max-w-7xl items-center justify-between gap-3 px-4 sm:px-6 py-3.5">
            {/* Left: Mobile drawer toggle + Active section title */}
            <div className="flex items-center gap-3 min-w-0">
              <button
                type="button"
                onClick={() => setMobileMenuOpen(true)}
                className="lg:hidden p-2 rounded-xl border border-indigo-400/20 bg-slate-900/70 text-slate-200 hover:bg-indigo-950/50"
                aria-label="Menüyü Aç"
              >
                <Menu className="w-4 h-4" />
              </button>
              <div className="min-w-0">
                <h1 className="text-base sm:text-lg font-extrabold text-white tracking-tight truncate">
                  {activeTabMeta.label}
                </h1>
                <p className="text-[11px] font-mono text-slate-400 hidden sm:block">
                  Core Stream Engine · {overview ? `${overview.streams.total.toLocaleString("tr-TR")} Kayıt` : "Bağlanıyor..."}
                </p>
              </div>
            </div>

            {/* Center/Right: Global Search + Actions */}
            <div className="flex items-center gap-2 sm:gap-2.5 shrink-0">
              <form onSubmit={handleGlobalSearchSubmit} className="relative hidden md:block">
                <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  value={globalSearch}
                  onChange={(e) => setGlobalSearch(e.target.value)}
                  placeholder="Akış, kanal veya URL ara…"
                  className="w-56 xl:w-72 rounded-xl border border-white/15 bg-black/55 backdrop-blur-md pl-8 pr-3 py-2 text-xs text-slate-100 placeholder-slate-500 outline-none focus:border-blue-400/60 focus:ring-1 focus:ring-white/20 transition-all"
                />
              </form>

              <button
                type="button"
                onClick={() => setIsReportDrawerOpen(true)}
                className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-400/30 bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-200 px-3 py-2 text-xs font-bold transition-all whitespace-nowrap"
                title="3 AI Konsorsiyumu & 9 Alt Ajan Geniş Özet Raporunu Aç"
              >
                <FileBarChart2 className="h-3.5 w-3.5 text-emerald-400" />
                <span className="hidden sm:inline">Geniş Özet Raporu</span>
              </button>

              <button
                type="button"
                onClick={() => setIsM3uModalOpen(true)}
                className="hidden sm:inline-flex items-center gap-1.5 rounded-xl border border-indigo-400/25 bg-indigo-950/40 hover:bg-indigo-900/60 text-indigo-200 px-3 py-2 text-xs font-semibold transition-all whitespace-nowrap"
                title="Özelleştirilmiş M3U / M3U8 Dosyası İndir"
              >
                <Download className="h-3.5 w-3.5 text-blue-400" />
                <span>M3U İndir</span>
              </button>

              {/* System Tasks & Tools Dropdown */}
              <div className="relative">
                <button
                  type="button"
                  onClick={() => setIsToolsMenuOpen(!isToolsMenuOpen)}
                  className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-semibold transition-all whitespace-nowrap ${
                    isToolsMenuOpen
                      ? "bg-indigo-950/70 text-white border-indigo-400/50"
                      : "bg-slate-900/75 hover:bg-indigo-950/40 text-slate-200 border-indigo-400/20"
                  }`}
                  title="Sistem Görevleri ve Motor Araçları"
                >
                  <SlidersHorizontal className="h-3.5 w-3.5 text-indigo-400" />
                  <span className="hidden sm:inline">Sistem Görevleri</span>
                  <ChevronDown className={`h-3 w-3 transition-transform ${isToolsMenuOpen ? "rotate-180" : ""}`} />
                </button>

                {isToolsMenuOpen && (
                  <div
                    className="absolute right-0 top-full mt-2 w-72 rounded-2xl glass-panel border border-white/15 bg-black/88 backdrop-blur-2xl shadow-2xl p-2 z-40"
                    onMouseLeave={() => setIsToolsMenuOpen(false)}
                  >
                    <div className="px-3 py-2 text-[10px] font-mono uppercase tracking-wider text-slate-400 border-b border-white/5 flex items-center justify-between">
                      <span>Motor Tetikleyicileri</span>
                      <span className="text-blue-400 font-semibold">Manuel</span>
                    </div>

                    <div className="p-1 space-y-0.5">
                      <button
                        type="button"
                        disabled={runningTask !== null}
                        onClick={() => {
                          handleRunTask("discover");
                          setIsToolsMenuOpen(false);
                        }}
                        className="w-full flex items-center gap-2 px-3 py-2 rounded-lg hover:bg-indigo-500/10 text-slate-200 text-xs transition-colors disabled:opacity-40"
                      >
                        <Play className="h-3.5 w-3.5 text-blue-400" />
                        <span>Keşif Motoru (Discover)</span>
                      </button>

                      <button
                        type="button"
                        disabled={runningTask !== null}
                        onClick={() => {
                          handleRunTask("worker");
                          setIsToolsMenuOpen(false);
                        }}
                        className="w-full flex items-center gap-2 px-3 py-2 rounded-lg hover:bg-indigo-500/10 text-slate-200 text-xs transition-colors disabled:opacity-40"
                      >
                        <Boxes className="h-3.5 w-3.5 text-indigo-400" />
                        <span>Kuyruk İşleme (Worker)</span>
                      </button>

                      <button
                        type="button"
                        disabled={runningTask !== null}
                        onClick={() => {
                          handleRunTask("vod_worker");
                          setIsToolsMenuOpen(false);
                        }}
                        className="w-full flex items-center gap-2 px-3 py-2 rounded-lg hover:bg-indigo-500/10 text-slate-200 text-xs transition-colors disabled:opacity-40"
                      >
                        <Film className="h-3.5 w-3.5 text-violet-400" />
                        <span>Film &amp; Dizi Kuyruğu (VOD)</span>
                      </button>

                      <button
                        type="button"
                        disabled={runningTask !== null}
                        onClick={() => {
                          handleRunTask("health");
                          setIsToolsMenuOpen(false);
                        }}
                        className="w-full flex items-center gap-2 px-3 py-2 rounded-lg hover:bg-indigo-500/10 text-slate-200 text-xs transition-colors disabled:opacity-40"
                      >
                        <Activity className="h-3.5 w-3.5 text-emerald-400" />
                        <span>Sağlık Taraması (Health Check)</span>
                      </button>

                      <button
                        type="button"
                        disabled={runningTask !== null}
                        onClick={() => {
                          handleRunTask("media_crawler");
                          setIsToolsMenuOpen(false);
                        }}
                        className="w-full flex items-center gap-2 px-3 py-2 rounded-lg hover:bg-indigo-500/10 text-slate-200 text-xs transition-colors disabled:opacity-40"
                      >
                        <Sparkles className="h-3.5 w-3.5 text-amber-400" />
                        <span>Medya Kazıma (Otomatik Tarayıcı)</span>
                      </button>

                      <button
                        type="button"
                        disabled={runningTask !== null}
                        onClick={() => {
                          handleRunStandaloneMediaCrawlerPy();
                          setIsToolsMenuOpen(false);
                        }}
                        className="w-full flex items-center gap-2 px-3 py-2 rounded-lg hover:bg-indigo-500/10 text-emerald-200 text-xs transition-colors disabled:opacity-40"
                      >
                        <Terminal className="h-3.5 w-3.5 text-emerald-400" />
                        <span>media_crawler.py (Bağımsız)</span>
                      </button>

                      <button
                        type="button"
                        disabled={runningTask !== null}
                        onClick={() => {
                          handleRunTask("epg");
                          setIsToolsMenuOpen(false);
                        }}
                        className="w-full flex items-center gap-2 px-3 py-2 rounded-lg hover:bg-indigo-500/10 text-slate-200 text-xs transition-colors disabled:opacity-40"
                      >
                        <Rss className="h-3.5 w-3.5 text-pink-400" />
                        <span>EPG Senkronu</span>
                      </button>
                    </div>

                    <div className="mt-1 pt-1 border-t border-white/5 p-1 space-y-0.5">
                      <button
                        type="button"
                        onClick={() => {
                          setTriAgentTargetStream(null);
                          setIsTriAgentModalOpen(true);
                          setIsToolsMenuOpen(false);
                        }}
                        className="w-full flex items-center gap-2 px-3 py-2 rounded-lg hover:bg-indigo-500/10 text-indigo-200 text-xs transition-colors"
                      >
                        <BrainCircuit className="h-3.5 w-3.5 text-indigo-400" />
                        <span>3 Yapay Zeka Konsorsiyumu</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setIsCoreEngineModalOpen(true);
                          setIsToolsMenuOpen(false);
                        }}
                        className="w-full flex items-center gap-2 px-3 py-2 rounded-lg hover:bg-indigo-500/10 text-slate-200 text-xs transition-colors"
                      >
                        <FileCode2 className="h-3.5 w-3.5 text-blue-400" />
                        <span>CossTMEngine &amp; .py Modülleri</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setIsGithubModalOpen(true);
                          setIsToolsMenuOpen(false);
                        }}
                        className="w-full flex items-center gap-2 px-3 py-2 rounded-lg hover:bg-indigo-500/10 text-slate-200 text-xs transition-colors"
                      >
                        <Github className="h-3.5 w-3.5 text-slate-300" />
                        <span>GitHub Senkronu</span>
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {/* Queue & Notification Bell */}
              <button
                type="button"
                onClick={() => setIsJobsModalOpen(true)}
                className="relative p-2 rounded-xl border border-indigo-400/20 bg-slate-900/75 hover:bg-indigo-950/50 text-slate-300 hover:text-white transition-colors"
                title="Kuyruk İşleri & Bildirimler"
              >
                <Bell className="h-4 w-4" />
                {queuedJobsCount > 0 && (
                  <span className="absolute -top-1 -right-1 min-w-[18px] h-[18px] px-1 rounded-full bg-gradient-to-r from-blue-500 to-violet-500 text-[9px] font-mono font-bold text-white flex items-center justify-center tabular-nums shadow">
                    {queuedJobsCount > 99 ? "99+" : queuedJobsCount}
                  </span>
                )}
              </button>

              {/* Cloud Auth Status */}
              {cloudUser ? (
                <button
                  type="button"
                  onClick={() => setTab("integrations")}
                  className="hidden sm:inline-flex items-center gap-1.5 rounded-xl border border-emerald-400/30 bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-200 px-2.5 py-2 text-xs font-semibold transition-all whitespace-nowrap"
                  title={`Firebase Bulut Bağlı: ${cloudUser.email || cloudUser.displayName}`}
                >
                  <Cloud className="h-3.5 w-3.5 text-emerald-400" />
                  <span className="max-w-[90px] truncate">{cloudUser.displayName || "Bulut"}</span>
                </button>
              ) : (
                <button
                  type="button"
                  disabled={cloudConnecting}
                  onClick={async () => {
                    setCloudConnecting(true);
                    try {
                      const u = await loginWithGoogle();
                      showToast(`Google ile bulut bağlandı: ${u.displayName || u.email}`, "ok");
                    } catch (err: unknown) {
                      showToast(err instanceof Error ? err.message : "Google girişi tamamlanamadı", "err");
                    } finally {
                      setCloudConnecting(false);
                    }
                  }}
                  className="hidden sm:inline-flex items-center gap-1.5 rounded-xl border border-blue-400/30 bg-blue-500/15 hover:bg-blue-500/25 text-blue-200 px-2.5 py-2 text-xs font-semibold transition-all whitespace-nowrap disabled:opacity-50"
                  title="Favori ve M3U önayarlarını Firebase buluta kaydetmek için Google ile bağlan"
                >
                  <Cloud className="h-3.5 w-3.5 text-blue-400" />
                  <span>{cloudConnecting ? "Bağlanıyor…" : "Google Bağlan"}</span>
                </button>
              )}

              {/* Refresh */}
              <button
                type="button"
                className="p-2 rounded-xl border border-indigo-400/20 bg-slate-900/75 hover:bg-indigo-950/50 text-slate-300 hover:text-white transition-colors"
                disabled={loadingOverview}
                onClick={() => loadData(true)}
                title="Verileri Yenile"
              >
                <RefreshCw className={`h-4 w-4 ${loadingOverview ? "animate-spin text-blue-400" : ""}`} />
              </button>

              {/* Logout */}
              <button
                type="button"
                className="p-2 rounded-xl bg-rose-950/40 hover:bg-rose-900/60 border border-rose-500/25 text-rose-300 transition-colors"
                title="Çıkış Yap"
                onClick={() => {
                  localStorage.removeItem("cse_admin_session");
                  onLogout();
                  onNavigate("/auth");
                }}
              >
                <LogOut className="h-4 w-4" />
              </button>
            </div>
          </div>
        </header>

        {/* Main Workspace Content */}
        <main className="mx-auto max-w-7xl flex-1 w-full min-w-0 space-y-6 px-4 sm:px-6 py-6">
          <Suspense
            fallback={
              <div className="py-16 flex items-center justify-center gap-2 text-xs font-mono text-indigo-300">
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>Bölüm yükleniyor…</span>
              </div>
            }
          >
            {tab === "overview" && (
              <OverviewTab
                overview={overview}
                onPreview={(stream) => setPreviewStream(stream)}
                onOpenTab={(nextTab) => setTab(nextTab)}
                onOpenReportDrawer={() => setIsReportDrawerOpen(true)}
                onRefresh={() => loadData(true)}
                showToast={showToast}
                onOpenStreamsWithPreset={(preset) => {
                  if (preset.status === "quarantined") {
                    setQuarantineInitialStatus("quarantined");
                    setTab("quarantine");
                    return;
                  }
                  if (preset.status === "dead" || preset.status === "inactive") {
                    setQuarantineInitialStatus("inactive");
                    setTab("quarantine");
                    return;
                  }
                  setStreamsPreset({ ...preset, nonce: Date.now() });
                  setTab("streams");
                }}
                onKpiAction={(kind) => {
                  if (kind === "total") {
                    setStreamsPreset({ filterMode: "all", tier: "", status: "", nonce: Date.now() });
                    setTab("streams");
                  } else if (kind === "active") {
                    setStreamsPreset({ filterMode: "all", tier: "", status: "active", nonce: Date.now() });
                    setTab("streams");
                  } else if (kind === "queued") {
                    setIsJobsModalOpen(true);
                  } else if (kind === "fhd") {
                    setStreamsPreset({ filterMode: "all", tier: "1080P", status: "active", nonce: Date.now() });
                    setTab("streams");
                  }
                }}
              />
            )}

            {tab === "streams" && (
              <StreamsTab
                initialPreset={streamsPreset}
                onPreview={(stream) => setPreviewStream(stream)}
                showToast={showToast}
                onOpenTriAgent={(stream) => {
                  setTriAgentTargetStream(stream);
                  setIsTriAgentModalOpen(true);
                }}
              />
            )}

            {tab === "foreign_channels" && (
              <ForeignChannelsTab
                onPreview={(stream) => setPreviewStream(stream)}
                showToast={showToast}
              />
            )}

            {tab === "news" && (
              <NewsTab
                onPreview={(stream) => setPreviewStream(stream)}
                onRefreshOverview={() => loadData(true)}
                showToast={showToast}
              />
            )}

            {tab === "vod" && (
              <VodTab
                onPreview={(stream) => setPreviewStream(stream)}
                showToast={showToast}
                onOpenM3u={() => setIsM3uModalOpen(true)}
              />
            )}

            {tab === "foreign_series" && (
              <ForeignSeriesTab
                onPreview={(stream) => setPreviewStream(stream)}
                onRefreshOverview={() => loadData(true)}
                showToast={showToast}
              />
            )}

            {tab === "tv_programs" && (
              <TvProgramsTab
                onPreview={(stream) => setPreviewStream(stream)}
                onRefreshOverview={() => loadData(true)}
                showToast={showToast}
              />
            )}

            {tab === "turkish_cinema" && (
              <TurkishCinemaTab
                onPreview={(stream) => setPreviewStream(stream)}
                showToast={showToast}
              />
            )}

            {tab === "quarantine" && (
              <QuarantineTab
                initialStatus={quarantineInitialStatus}
                onPreview={(stream) => setPreviewStream(stream)}
                onOpenTriAgent={(stream) => {
                  setTriAgentTargetStream(stream);
                  setIsTriAgentModalOpen(true);
                }}
                onChanged={() => loadData(true)}
                showToast={showToast}
              />
            )}

            {tab === "tvbro" && (
              <TvBroEnginePanel
                onPlayStream={(stream) => setPreviewStream(stream)}
                onOpenFullscreenBrowse={() => onNavigate("/browse")}
                onRefreshOverview={() => loadData(true)}
                showToast={showToast}
              />
            )}

            {tab === "ai_engine" && (
              <AiProcessesTab
                overview={overview}
                resources={resources}
                aiStatus={aiStatus}
                generatingAiQueries={generatingAiQueries}
                onGenerateAiQueries={handleGenerateAiQueries}
                onOpenTriAgent={() => {
                  setTriAgentTargetStream(null);
                  setIsTriAgentModalOpen(true);
                }}
                onOpenReportDrawer={() => setIsReportDrawerOpen(true)}
                onRefresh={() => loadData(true)}
                showToast={showToast}
              />
            )}

            {tab === "discovery" && (
              <DiscoveryTab
                resources={resources}
                aiStatus={aiStatus}
                generatingAiQueries={generatingAiQueries}
                onGenerateAiQueries={handleGenerateAiQueries}
                onRefresh={() => loadData(true)}
                showToast={showToast}
              />
            )}

            {tab === "network" && (
              <NetworkTab
                resources={resources}
                onRefresh={loadData}
                showToast={showToast}
              />
            )}

            {tab === "integrations" && (
              <IntegrationsTab
                overview={overview}
                resources={resources}
                onRefresh={loadData}
                onPreview={(stream) => setPreviewStream(stream)}
                onApplyPreset={(preset: UserPlaylistPresetDoc) => {
                  if (preset.filterType === "yesilcam" || preset.filterType === "turk_sinema") {
                    setTab("turkish_cinema");
                    return;
                  }
                  if (preset.filterType === "movie" || preset.filterType === "series") {
                    setTab("vod");
                    return;
                  }
                  const mappedMode =
                    preset.filterType === "live_tv"
                      ? "livetv"
                      : "all";
                  setStreamsPreset({
                    filterMode: mappedMode,
                    tier: preset.qualityFilter === "all" ? "" : preset.qualityFilter,
                    status: "active",
                    q: preset.broadcasterFilter || "",
                    nonce: Date.now(),
                  });
                  setTab("streams");
                }}
                showToast={showToast}
              />
            )}
          </Suspense>
        </main>
      </div>

      {/* Lazy Modals & Right-Side Report Drawer */}
      <Suspense fallback={null}>
        {previewStream && (
          <HlsPlayerModal
            stream={previewStream}
            onClose={() => setPreviewStream(null)}
            onQuarantined={() => {
              showToast("Yayın karantinaya alındı", "ok");
              loadData();
            }}
          />
        )}

        {isM3uModalOpen && (
          <M3uExportModal
            onClose={() => setIsM3uModalOpen(false)}
            showToast={showToast}
          />
        )}

        {isJobsModalOpen && (
          <CrawlJobsModal
            onClose={() => setIsJobsModalOpen(false)}
            onWorked={loadData}
            showToast={showToast}
          />
        )}

        {isTriAgentModalOpen && (
          <TriAgentModal
            initialStream={triAgentTargetStream || undefined}
            onClose={() => {
              setIsTriAgentModalOpen(false);
              setTriAgentTargetStream(null);
            }}
            showToast={showToast}
            onStreamResolved={() => {
              loadData();
            }}
          />
        )}

        {isGithubModalOpen && (
          <GithubSyncModal
            onClose={() => setIsGithubModalOpen(false)}
            showToast={showToast}
          />
        )}

        {isCoreEngineModalOpen && (
          <CoreEngineModal
            onClose={() => setIsCoreEngineModalOpen(false)}
            showToast={showToast}
          />
        )}

        {isReportDrawerOpen && (
          <ConsortiumReportDrawer
            open={isReportDrawerOpen}
            onClose={() => setIsReportDrawerOpen(false)}
            onAuditCompleted={() => loadData(true)}
            showToast={showToast}
          />
        )}
      </Suspense>
    </div>
  );
}

// ----------------------------------------------------
// Tab 1: Overview Component
// ----------------------------------------------------

function OverviewTab({
  overview,
  onPreview,
  onOpenTab,
  onOpenReportDrawer,
  onRefresh,
  showToast,
  onOpenStreamsWithPreset,
  onKpiAction,
}: {
  overview: OverviewResponse | null;
  onPreview: (stream: StreamItem) => void;
  onOpenTab: (tab: TabId) => void;
  onOpenReportDrawer: () => void;
  onRefresh: () => void;
  showToast: (msg: string, type?: "ok" | "err") => void;
  onOpenStreamsWithPreset: (preset: { filterMode?: "all" | "tr" | "livetv" | "m3u"; tier?: string; status?: string }) => void;
  onKpiAction: (kind: "total" | "active" | "queued" | "fhd") => void;
}) {
  const [recentStreams, setRecentStreams] = useState<StreamItem[]>([]);
  const [loadingRecent, setLoadingRecent] = useState(false);
  const [logFilter, setLogFilter] = useState<"all" | "worker" | "health" | "ai" | "error">("all");

  useEffect(() => {
    let active = true;
    setLoadingRecent(true);
    api
      .listStreams({ limit: 8 })
      .then((list) => {
        if (active) setRecentStreams(list || []);
      })
      .catch(() => {})
      .finally(() => {
        if (active) setLoadingRecent(false);
      });
    return () => {
      active = false;
    };
  }, []);

  if (!overview) {
    return (
      <Card>
        <div className="text-sm text-slate-400 py-10 text-center flex items-center justify-center gap-2">
          <Loader2 className="w-4 h-4 animate-spin text-blue-400" />
          Veriler yükleniyor…
        </div>
      </Card>
    );
  }

  const streamStats: any = overview.streams || {};
  const engineStats: any = overview.engine || {};
  const total = Number(streamStats.total || 0);
  const activeCount = Number(streamStats.active || 0);
  const pendingCount = Number(streamStats.pending || 0);
  const quarantinedCount = Number(streamStats.quarantined || 0);
  const deadCount = Number(streamStats.dead || 0);
  const fhdCount = Number(streamStats.fhd || 0);
  const hdCount = Number(streamStats.hd || 0);
  const sdCount = Number(streamStats.sd || 0);
  const queuedJobs = Number(engineStats.queuedJobs || 0);
  const runningJobs = Number(engineStats.runningJobs || 0);
  const doneJobs = Number(engineStats.doneJobs || 0);
  const sourceReliability: Array<{
    domain: string;
    source_name?: string;
    score: number;
    success_count: number;
    ban_count: number;
  }> = Array.isArray(engineStats.sourceReliability) ? engineStats.sourceReliability : [];

  const metrics = [...(overview.metrics || [])].reverse();
  const requestsSeries = metrics.map((m) => Number(m.requests || 0));
  const successSeries = metrics.map((m) => Number(m.success || 0));
  const foundSeries = metrics.map((m) => Number(m.found || 0));
  const speedSeries = metrics.map((m) => Math.max(10, 2000 - Number(m.avg_ms || 400)));

  const activePct = total > 0 ? Math.round((activeCount / total) * 100) : 0;

  const kpis: Array<{
    kind: "total" | "active" | "queued" | "fhd";
    label: string;
    value: string;
    sub: string;
    icon: any;
    sparkColor: "blue" | "violet" | "amber" | "emerald";
    sparkValues: number[];
    iconBox: string;
    accentText: string;
  }> = [
    {
      kind: "total",
      label: "Toplam Katalog",
      value: total.toLocaleString("tr-TR"),
      sub: `${activeCount.toLocaleString("tr-TR")} Aktif · ${pendingCount.toLocaleString("tr-TR")} Bekleyen`,
      icon: Waves,
      sparkColor: "blue",
      sparkValues: requestsSeries,
      iconBox: "bg-blue-500/20 text-blue-300 border-blue-400/30",
      accentText: "text-blue-300",
    },
    {
      kind: "active",
      label: "Aktif Yayınlar",
      value: activeCount.toLocaleString("tr-TR"),
      sub: `%${activePct} doğrulanmış canlı oran`,
      icon: Activity,
      sparkColor: "violet",
      sparkValues: successSeries,
      iconBox: "bg-violet-500/20 text-violet-300 border-violet-400/30",
      accentText: "text-violet-300",
    },
    {
      kind: "queued",
      label: "Kuyruk & Bekleyenler",
      value: queuedJobs.toLocaleString("tr-TR"),
      sub: `${runningJobs.toLocaleString("tr-TR")} çalışıyor · ${doneJobs.toLocaleString("tr-TR")} bitti`,
      icon: Boxes,
      sparkColor: "amber",
      sparkValues: foundSeries,
      iconBox: "bg-amber-500/20 text-amber-300 border-amber-400/30",
      accentText: "text-amber-300",
    },
    {
      kind: "fhd",
      label: "Full HD 1080p+",
      value: fhdCount.toLocaleString("tr-TR"),
      sub: "Yüksek bitrate saf HLS/MP4",
      icon: Sparkles,
      sparkColor: "emerald",
      sparkValues: speedSeries,
      iconBox: "bg-emerald-500/20 text-emerald-300 border-emerald-400/30",
      accentText: "text-emerald-300",
    },
  ];

  const filteredLogs = (overview.logs || []).filter((l) => {
    if (logFilter === "all") return true;
    const ph = (l.phase || "").toLowerCase();
    if (logFilter === "worker") return ph.includes("worker") || ph.includes("discover") || ph.includes("vod");
    if (logFilter === "health") return ph.includes("health") || ph.includes("probe") || ph.includes("quarantine");
    if (logFilter === "ai") {
      return (
        ph === "ai" ||
        ph === "ai_agent" ||
        ph === "pending_verify" ||
        ph === "forum_crawler" ||
        ph === "tvbro_agent" ||
        ph === "consortium_audit" ||
        (l.message || "").toLowerCase().includes("nvidia") || (l.message || "").toLowerCase().includes("nim")
      );
    }
    if (logFilter === "error") return l.level === "error" || l.level === "warn";
    return true;
  });

  const renderStatusPill = (st: string, reason?: string | null) => {
    if (st === "active") {
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 text-[10px] font-semibold">
          Aktif
        </span>
      );
    }
    if (st === "pending") {
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-violet-500/15 text-violet-300 border border-violet-400/30 text-[10px] font-semibold">
          Bekleyen
        </span>
      );
    }
    if (st === "quarantined") {
      return (
        <span
          title={reason || "Karantinada"}
          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-300 border border-amber-400/30 text-[10px] font-semibold"
        >
          Karantina
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-slate-700/40 text-slate-300 border border-slate-500/30 text-[10px] font-semibold">
        {st === "dead" ? "Ölü" : "Pasif"}
      </span>
    );
  };

  return (
    <div className="space-y-6">
      {/* Row 1: 4 Summary KPI Cards with Sparklines */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        {kpis.map((k) => {
          const Icon = k.icon;
          return (
            <button
              key={k.kind}
              type="button"
              onClick={() => onKpiAction(k.kind)}
              className="glass-card rounded-2xl p-5 text-left flex flex-col justify-between group focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-2.5 min-w-0">
                  <div className={`w-9 h-9 rounded-xl border flex items-center justify-center shrink-0 ${k.iconBox}`}>
                    <Icon className="w-4 h-4" />
                  </div>
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-slate-300 truncate">{k.label}</div>
                    <div className={`text-[11px] font-mono mt-0.5 truncate ${k.accentText}`}>{k.sub}</div>
                  </div>
                </div>
                <ChevronRight className="w-4 h-4 text-slate-500 group-hover:text-indigo-300 shrink-0 transition-colors" />
              </div>

              <div className="mt-4 flex items-end justify-between gap-3">
                <div className="font-mono text-2xl sm:text-3xl font-black text-white tabular-nums tracking-tight">
                  {k.value}
                </div>
                <div className="w-28 shrink-0">
                  <SparklineSvg values={k.sparkValues} color={k.sparkColor} idSuffix={k.kind} />
                </div>
              </div>
            </button>
          );
        })}
      </div>

      {/* Row 1B: Film & Dizi (VOD) Breakdown + AI Transparency Card */}
      <div className="grid gap-4 lg:grid-cols-12">
        <section className="lg:col-span-7 min-w-0 glass-panel rounded-2xl p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-8 h-8 rounded-xl bg-indigo-500/20 border border-indigo-400/30 text-indigo-300 flex items-center justify-center shrink-0">
                <Film className="w-4 h-4" />
              </div>
              <div className="min-w-0">
                <h2 className="text-sm font-bold text-white">Film &amp; Dizi (VOD) ve Türk Sineması Dağılımı</h2>
                <p className="text-[11px] text-slate-400">
                  Canlı TV kanallarından ayrı olarak veritabanındaki VOD havuzunun gerçek dökümü
                </p>
              </div>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => onOpenTab("vod")}
                className="px-2.5 py-1 rounded-lg bg-indigo-500/15 hover:bg-indigo-500/25 text-indigo-200 border border-indigo-400/25 text-[11px] font-semibold transition-colors"
              >
                Film &amp; Diziye Git
              </button>
              <button
                type="button"
                onClick={() => onOpenTab("turkish_cinema")}
                className="px-2.5 py-1 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 text-amber-200 border border-amber-400/25 text-[11px] font-semibold transition-colors"
              >
                Türk Sineması
              </button>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs">
            <button
              type="button"
              onClick={() => onOpenTab("vod")}
              className="p-3 rounded-xl bg-black/50 backdrop-blur-md border border-white/10 hover:border-blue-400/35 text-left transition-colors"
            >
              <div className="text-[10px] font-mono text-slate-400 flex items-center gap-1">
                <Film className="w-3 h-3 text-blue-400" />
                <span>Tüm Sinema Filmleri</span>
              </div>
              <div className="text-lg font-black text-white font-mono tabular-nums mt-1">
                {Number(streamStats.vodMovies || 0).toLocaleString("tr-TR")}
              </div>
              {(() => {
                const trCount = Number(streamStats.vodYesilcam || 0) + Number(streamStats.vodTurkSinema || 0);
                const worldCount = Math.max(0, Number(streamStats.vodMovies || 0) - trCount);
                return (
                  <div className="text-[10px] font-mono text-blue-300/80 mt-0.5 tabular-nums">
                    {worldCount.toLocaleString("tr-TR")} Dünya · {trCount.toLocaleString("tr-TR")} Türk
                  </div>
                );
              })()}
            </button>

            <button
              type="button"
              onClick={() => onOpenTab("vod")}
              className="p-3 rounded-xl bg-black/50 backdrop-blur-md border border-white/10 hover:border-violet-400/35 text-left transition-colors"
            >
              <div className="text-[10px] font-mono text-slate-400 flex items-center gap-1">
                <Tv className="w-3 h-3 text-violet-400" />
                <span>Yerli Diziler (1→Son)</span>
              </div>
              <div className="text-lg font-black text-white font-mono tabular-nums mt-1">
                {Number(streamStats.vodSeries || 0).toLocaleString("tr-TR")}
              </div>
            </button>

            <button
              type="button"
              onClick={() => onOpenTab("foreign_series")}
              className="p-3 rounded-xl bg-black/50 backdrop-blur-md border border-white/10 hover:border-fuchsia-400/35 text-left transition-colors"
            >
              <div className="text-[10px] font-mono text-fuchsia-300 flex items-center gap-1">
                <Layers className="w-3 h-3 text-fuchsia-400" />
                <span>Platform &amp; Yabancı Dizi</span>
              </div>
              <div className="text-lg font-black text-fuchsia-200 font-mono tabular-nums mt-1">
                {Number(streamStats.vodForeignSeries || 0).toLocaleString("tr-TR")}
              </div>
            </button>

            <button
              type="button"
              onClick={() => onOpenTab("tv_programs")}
              className="p-3 rounded-xl bg-black/50 backdrop-blur-md border border-white/10 hover:border-amber-400/35 text-left transition-colors"
            >
              <div className="text-[10px] font-mono text-amber-300 flex items-center gap-1">
                <Tv className="w-3 h-3 text-amber-400" />
                <span>TV &amp; Komedi Programları</span>
              </div>
              <div className="text-lg font-black text-amber-200 font-mono tabular-nums mt-1">
                {Number(streamStats.programCount || 0).toLocaleString("tr-TR")}
              </div>
            </button>

            <button
              type="button"
              onClick={() => onOpenTab("news")}
              className="p-3 rounded-xl bg-black/50 backdrop-blur-md border border-white/10 hover:border-cyan-400/35 text-left transition-colors"
            >
              <div className="text-[10px] font-mono text-cyan-300 flex items-center gap-1">
                <Newspaper className="w-3 h-3 text-cyan-400" />
                <span>Haberler &amp; Bülten</span>
              </div>
              <div className="text-lg font-black text-cyan-200 font-mono tabular-nums mt-1">
                {Number(streamStats.newsCount || 0).toLocaleString("tr-TR")}
              </div>
            </button>

            <button
              type="button"
              onClick={() => onOpenTab("turkish_cinema")}
              className="p-3 rounded-xl bg-black/50 backdrop-blur-md border border-white/10 hover:border-amber-400/35 text-left transition-colors"
            >
              <div className="text-[10px] font-mono text-amber-300">Yeşilçam (1950–1990)</div>
              <div className="text-lg font-black text-amber-200 font-mono tabular-nums mt-1">
                {Number(streamStats.vodYesilcam || 0).toLocaleString("tr-TR")}
              </div>
            </button>

            <button
              type="button"
              onClick={() => onOpenTab("turkish_cinema")}
              className="p-3 rounded-xl bg-black/50 backdrop-blur-md border border-white/10 hover:border-indigo-400/35 text-left transition-colors"
            >
              <div className="text-[10px] font-mono text-indigo-300">Güncel Türk Sinema (1991–2026)</div>
              <div className="text-lg font-black text-indigo-200 font-mono tabular-nums mt-1">
                {Number(streamStats.vodTurkSinema || 0).toLocaleString("tr-TR")}
              </div>
            </button>

            <button
              type="button"
              onClick={() => onOpenTab("vod")}
              className="p-3 rounded-xl bg-black/50 backdrop-blur-md border border-white/10 hover:border-emerald-400/35 text-left transition-colors"
            >
              <div className="text-[10px] font-mono text-emerald-300">Türkçe Dublaj / Altyazılı</div>
              <div className="text-sm font-black text-emerald-200 font-mono tabular-nums mt-1.5">
                {Number(streamStats.vodDublaj || 0).toLocaleString("tr-TR")} / {Number(streamStats.vodAltyazili || 0).toLocaleString("tr-TR")}
              </div>
            </button>

            <button
              type="button"
              onClick={() => onOpenStreamsWithPreset({ filterMode: "all", status: "quarantined" })}
              className="p-3 rounded-xl bg-black/50 backdrop-blur-md border border-white/10 hover:border-rose-400/35 text-left transition-colors"
            >
              <div className="text-[10px] font-mono text-rose-300">Karantina / Hariç</div>
              <div className="text-lg font-black text-rose-200 font-mono tabular-nums mt-1">
                {Number(streamStats.excludedCount ?? quarantinedCount + deadCount).toLocaleString("tr-TR")}
              </div>
            </button>
          </div>
        </section>

        {/* AI Ne Tarıyor / Neleri Hariç Tutuyor? Transparency Card */}
        <section className="lg:col-span-5 min-w-0 glass-panel rounded-2xl p-5 flex flex-col justify-between space-y-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-2.5">
              <div className="flex items-center gap-2 min-w-0">
                <BrainCircuit className="w-4 h-4 text-indigo-400 shrink-0" />
                <h2 className="text-sm font-bold text-white">AI Ne Tarıyor / Neleri Hariç Tutuyor?</h2>
              </div>
              <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                {Number(engineStats.activeSkillsCount || 6)} Skill Aktif
              </span>
            </div>

            <p className="text-xs text-slate-300 leading-relaxed">
              Toplam <strong className="text-white">{total.toLocaleString("tr-TR")}</strong> veritabanı kaydının{" "}
              <strong className="text-emerald-300">{activeCount.toLocaleString("tr-TR")}</strong> tanesi doğrulanmış aktif yayındır (
              <span className="font-mono text-blue-300">
                {Number(streamStats.liveTvActive || 0).toLocaleString("tr-TR")} Canlı TV
              </span>
              {" + "}
              <span className="font-mono text-violet-300">
                {Number((streamStats.vodMovies || 0) + (streamStats.vodSeries || 0)).toLocaleString("tr-TR")} Film/Dizi
              </span>
              ). Kalan{" "}
              <strong className="text-amber-300">
                {(total - activeCount).toLocaleString("tr-TR")}
              </strong>{" "}
              kayıt bekleme, karantina veya pasif/arızalı eleme katmanındadır.
            </p>

            <div className="mt-3 grid grid-cols-3 gap-2 text-[11px] font-mono">
              <div className="p-2 rounded-lg bg-black/55 border border-white/10">
                <div className="text-slate-400 text-[10px]">Archive.org</div>
                <div className="text-amber-300 font-bold">
                  {Number(streamStats.breakdownNote?.archiveCount || 0).toLocaleString("tr-TR")} hariç
                </div>
              </div>
              <div className="p-2 rounded-lg bg-black/55 border border-white/10">
                <div className="text-slate-400 text-[10px]">GitHub/IPTV</div>
                <div className="text-slate-300 font-bold">
                  {Number(streamStats.breakdownNote?.githubIptvCount || 0).toLocaleString("tr-TR")} filtrelendi
                </div>
              </div>
              <div className="p-2 rounded-lg bg-black/55 border border-white/10">
                <div className="text-slate-400 text-[10px]">Embed/Ses</div>
                <div className="text-rose-300 font-bold">
                  {Number(streamStats.breakdownNote?.embedAudioCount || 0).toLocaleString("tr-TR")} elendi
                </div>
              </div>
            </div>
          </div>

          <div className="pt-2.5 border-t border-white/5 flex flex-wrap items-center justify-between gap-2">
            <span className="text-[11px] text-slate-400">
              3x başarısız yayınlar kalıcı silinir, mükerrer canlılar max 3 aynaya düşürülür.
            </span>
            <button
              type="button"
              onClick={onOpenReportDrawer}
              className="px-3 py-1.5 rounded-xl bg-indigo-600/25 hover:bg-indigo-600/40 text-indigo-200 border border-indigo-400/30 text-xs font-bold inline-flex items-center gap-1.5 transition-colors"
            >
              <FileBarChart2 className="w-3.5 h-3.5" />
              <span>Geniş Özet Raporu</span>
            </button>
          </div>
        </section>
      </div>

      {/* Row 1C: Live Multi-AI Execution & TV-Bro Playwright Connection Proof */}
      <div className="grid gap-4 lg:grid-cols-12">
        <section className="lg:col-span-7 min-w-0 glass-panel rounded-2xl p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2.5 min-w-0">
              <BrainCircuit className="w-4 h-4 text-indigo-400 shrink-0" />
              <div className="min-w-0">
                <h2 className="text-sm font-bold text-white">Canlı 6 Rollü Yapay Zeka Çalışma Kanıtı</h2>
                <p className="text-[11px] text-slate-400">
                  Her rolün fiilen çalıştırdığı işlem sayısı, son saat ve kullandığı model
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => onOpenTab("ai_engine")}
              className="px-3 py-1.5 rounded-lg bg-indigo-500/20 hover:bg-indigo-500/30 text-indigo-200 border border-indigo-400/30 text-xs font-semibold whitespace-nowrap shrink-0"
            >
              Yapay Zeka Paneline Git
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs font-mono text-slate-300 tabular-nums border-b border-white/5 pb-2.5">
            <span>
              Toplam AI Kararı: <strong className="text-white">{Number(overview.aiProof?.totalCalls || 0).toLocaleString("tr-TR")}</strong>
            </span>
            <span aria-hidden="true">·</span>
            <span>
              Onay / Ret:{" "}
              <strong className="text-emerald-300">{Number(overview.aiProof?.totalApproved || 0).toLocaleString("tr-TR")}</strong>
              {" / "}
              <strong className="text-rose-300">{Number(overview.aiProof?.totalRejected || 0).toLocaleString("tr-TR")}</strong>
            </span>
            <span aria-hidden="true">·</span>
            <span className="min-w-0 break-words">
              Son Çalışma:{" "}
              <strong className="text-blue-300 break-all">
                {overview.aiProof?.lastRunAt
                  ? `${new Date(overview.aiProof.lastRunAt).toLocaleTimeString("tr-TR")} (${overview.aiProof.lastProvider}:${overview.aiProof.lastModel})`
                  : "İlk döngü bekleniyor"}
              </strong>
            </span>
          </div>

          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3 text-[11px]">
            {(overview.aiProof?.roles || []).map((role) => (
              <div
                key={role.roleId}
                className="min-w-0 rounded-xl border border-white/12 bg-black/55 backdrop-blur-md px-3 py-2 space-y-1"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-white truncate">{role.label}</span>
                  <span className="font-mono text-[10px] text-emerald-300 shrink-0 tabular-nums">
                    {role.calls} işlem
                  </span>
                </div>
                <div className="font-mono text-[10px] text-slate-400 truncate">
                  {role.lastModel
                    ? `${role.lastProvider}:${role.lastModel} · ${role.lastRunAt ? new Date(role.lastRunAt).toLocaleTimeString("tr-TR") : ""}`
                    : `Atalı: ${role.primaryProvider}:${role.primaryModel}`}
                </div>
              </div>
            ))}
          </div>
        </section>

        <section className="lg:col-span-5 min-w-0 glass-panel rounded-2xl p-5 flex flex-col justify-between space-y-3">
          <div className="space-y-2.5 min-w-0">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2.5 min-w-0">
                <Tv className="w-4 h-4 text-blue-400 shrink-0" />
                <div className="min-w-0">
                  <h2 className="text-sm font-bold text-white">TV-Bro Playwright Bağlantı Kanıtı</h2>
                  <p className="text-[11px] text-slate-400">Motor içi Chromium ajan durumu ve son ziyaretler</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => onOpenTab("tvbro")}
                className="px-3 py-1.5 rounded-lg bg-blue-500/20 hover:bg-blue-500/30 text-blue-200 border border-blue-400/30 text-xs font-semibold whitespace-nowrap shrink-0"
              >
                TV-Bro Panelini Aç
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-2.5 text-xs font-mono text-slate-300 tabular-nums border-b border-white/5 pb-2.5">
              <span className={`${overview.tvBroProof?.playwrightReady ? "text-emerald-300 font-semibold" : "text-amber-300 font-semibold"} break-all`}>
                {overview.tvBroProof?.playwrightReady
                  ? `Playwright Bağlı (${overview.tvBroProof.chromiumBinary || "chromium"})`
                  : "Chromium Bekleniyor"}
              </span>
              <span aria-hidden="true">·</span>
              <span>
                Hedefler: <strong className="text-white">{overview.tvBroProof?.activeTargetsCount || 0}</strong>
              </span>
              <span aria-hidden="true">·</span>
              <span>
                Yakalanan: <strong className="text-blue-300">{overview.tvBroProof?.capturedStreamsCount || 0} akış</strong>
              </span>
            </div>

            {overview.tvBroProof?.heartbeat ? (
              <div className="text-[11px] font-mono text-slate-300 bg-black/55 border border-white/12 rounded-xl px-3 py-2 space-y-1">
                <div>
                  Son Tur: <strong className="text-white">{new Date(overview.tvBroProof.heartbeat.ranAt).toLocaleTimeString("tr-TR")}</strong>
                  {" · "}Hedef: <strong className="text-blue-300">{overview.tvBroProof.heartbeat.targetsVisited}</strong> (+{overview.tvBroProof.heartbeat.subpagesVisited} alt sayfa)
                  {" · "}Eklenen: <strong className="text-emerald-300">{overview.tvBroProof.heartbeat.verifiedAdmitted}</strong>
                </div>
              </div>
            ) : (
              <div className="text-[11px] text-slate-300 bg-black/55 border border-white/12 rounded-xl px-3 py-2">
                Playwright ajanı motora bağlı. İlk zamanlayıcı turu bekleniyor veya TV-Bro sekmesinden hemen test edilebilir.
              </div>
            )}

            <div className="space-y-1 max-h-24 overflow-auto font-mono text-[10px] text-slate-400">
              {(overview.tvBroProof?.recentLogs || []).slice(0, 3).map((lg) => (
                <div key={lg.id} className="truncate">
                  [{new Date(lg.created_at).toLocaleTimeString("tr-TR")}] {lg.message}
                </div>
              ))}
            </div>
          </div>
        </section>
      </div>

      {/* 7/24 Full Autonomous Film & Series Daemon Status Card */}
      <AutonomousVodCard
        compact={true}
        onRefreshConsole={onRefresh}
        onOpenDiscoveryTab={() => onOpenTab("discovery")}
        showToast={showToast}
      />

      {/* Row 2: 8-Col Area Chart + 4-Col Donut Chart */}
      <div className="grid gap-6 lg:grid-cols-12">
        <div className="lg:col-span-8 min-w-0">
          <TelemetryAreaChart metrics={overview.metrics || []} />
        </div>
        <div className="lg:col-span-4 min-w-0">
          <PoolStatusDonut
            total={total}
            active={activeCount}
            pending={pendingCount}
            quarantined={quarantinedCount}
            dead={deadCount}
            onSelectStatus={(statusKey) =>
              onOpenStreamsWithPreset({ filterMode: "all", tier: "", status: statusKey })
            }
          />
        </div>
      </div>

      {/* Row 3: 7-Col Recent Streams Table + 5-Col Quality & Source Reliability */}
      <div className="grid gap-6 lg:grid-cols-12">
        <section className="lg:col-span-7 min-w-0 glass-panel rounded-2xl p-6">
          <div className="flex items-center justify-between gap-3 mb-4">
            <div>
              <h2 className="text-sm font-bold text-white">Son Taranan &amp; Güncellenen Yayınlar</h2>
              <p className="text-xs text-slate-400 mt-0.5">Katalogdaki en güncel kanallar ve oynatma durumları</p>
            </div>
            <button
              type="button"
              onClick={() => onOpenStreamsWithPreset({ filterMode: "all", tier: "", status: "" })}
              className="px-3 py-1.5 rounded-xl border border-indigo-400/25 bg-indigo-500/10 hover:bg-indigo-500/20 text-indigo-200 text-xs font-semibold transition-colors whitespace-nowrap"
            >
              Tümünü Gör
            </button>
          </div>

          <div className="overflow-x-auto rounded-xl border border-white/12 bg-black/50 backdrop-blur-md">
            <table className="w-full text-xs text-left">
              <thead className="text-[11px] font-mono uppercase text-slate-400 border-b border-white/10 bg-black/65">
                <tr>
                  <th className="py-2.5 px-3.5">Yayın / Kanal</th>
                  <th className="py-2.5 px-2.5">Tür</th>
                  <th className="py-2.5 px-2.5">Kalite</th>
                  <th className="py-2.5 px-2.5">Durum</th>
                  <th className="py-2.5 px-3 text-right">İzle</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/5">
                {recentStreams.map((s) => (
                  <tr key={s.id} className="hover:bg-white/[0.04] transition-colors">
                    <td className="py-2.5 px-3.5 max-w-[14rem] truncate font-semibold text-slate-100" title={s.title}>
                      {s.title}
                    </td>
                    <td className="py-2.5 px-2.5 whitespace-nowrap font-mono text-[11px] text-slate-400">
                      {(s.channel_type || s.type) === "movie"
                        ? "Film"
                        : (s.channel_type || s.type) === "series"
                        ? "Dizi"
                        : (s.channel_type || s.type) === "news"
                        ? "Haber"
                        : "Canlı TV"}
                    </td>
                    <td className="py-2.5 px-2.5 whitespace-nowrap">
                      <span className="px-2 py-0.5 rounded bg-blue-500/15 text-blue-300 border border-blue-400/25 font-mono text-[10px]">
                        {s.quality_tier || s.resolution || "HD"}
                      </span>
                    </td>
                    <td className="py-2.5 px-2.5 whitespace-nowrap">
                      {renderStatusPill(s.status, s.quarantine_reason)}
                    </td>
                    <td className="py-2.5 px-3 text-right whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => onPreview(s)}
                        className="p-1.5 rounded-lg bg-indigo-500/20 hover:bg-indigo-500 text-indigo-300 hover:text-white transition-colors"
                        title="Oynat"
                      >
                        <Play className="w-3 h-3 fill-current" />
                      </button>
                    </td>
                  </tr>
                ))}
                {!loadingRecent && recentStreams.length === 0 && (
                  <tr>
                    <td colSpan={5} className="py-8 text-center text-slate-500 text-xs">
                      Henüz akış kaydı bulunamadı.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>

        {/* 5-Col Quality & Source Reliability Progress Card */}
        <section className="lg:col-span-5 min-w-0 glass-panel rounded-2xl p-6 flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between gap-2 mb-4">
              <div>
                <h2 className="text-sm font-bold text-white">Kalite &amp; Kaynak Güvenilirliği</h2>
                <p className="text-xs text-slate-400 mt-0.5">Aktif akış profilleri ve alan adı skorları</p>
              </div>
              <span className="text-[10px] font-mono px-2.5 py-1 rounded-full bg-indigo-500/15 text-indigo-300 border border-indigo-400/25">
                {engineStats.journalMode ? `SQLite ${String(engineStats.journalMode).toUpperCase()}` : "SQLite WAL"}
              </span>
            </div>

            {/* Quality Bars */}
            <div className="space-y-3 font-mono text-xs mb-5">
              {[
                { k: "1080p Full HD", v: fhdCount, bar: "from-blue-500 to-cyan-400" },
                { k: "720p HD", v: hdCount, bar: "from-indigo-500 to-violet-400" },
                { k: "480p / SD", v: sdCount, bar: "from-amber-500 to-orange-400" },
              ].map(({ k, v, bar }) => {
                const pct = Math.min(100, Math.round((v / Math.max(1, activeCount)) * 100));
                return (
                  <div key={k} className="space-y-1">
                    <div className="flex justify-between text-slate-200">
                      <span className="font-sans font-semibold text-xs">{k}</span>
                      <span className="text-slate-300 font-bold tabular-nums">
                        {v.toLocaleString("tr-TR")} ({pct}%)
                      </span>
                    </div>
                    <div className="h-2 rounded-full bg-black/65 border border-white/10 overflow-hidden">
                      <div className={`h-full rounded-full bg-gradient-to-r ${bar}`} style={{ width: `${pct}%` }} />
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Top Reliable Sources */}
            <div className="pt-3 border-t border-white/10 space-y-2.5">
              <div className="text-[11px] font-mono uppercase tracking-wider text-slate-400">
                Öncelikli Kaynak Skorları
              </div>
              {sourceReliability.slice(0, 4).map((src) => {
                const scorePct = Math.max(5, Math.min(100, Math.round(Number(src.score || 0))));
                return (
                  <div key={src.domain} className="space-y-1">
                    <div className="flex items-center justify-between text-xs">
                      <span className="text-slate-200 font-medium truncate max-w-[14rem]">
                        {src.source_name || src.domain}
                      </span>
                      <span className="font-mono text-[11px] text-blue-300 tabular-nums">
                        {scorePct}p · {Number(src.success_count || 0)} baş
                      </span>
                    </div>
                    <div className="h-1.5 rounded-full bg-black/65 overflow-hidden">
                      <div
                        className="h-full rounded-full bg-gradient-to-r from-indigo-500 to-blue-400"
                        style={{ width: `${scorePct}%` }}
                      />
                    </div>
                  </div>
                );
              })}
              {sourceReliability.length === 0 && (
                <div className="text-xs text-slate-500">Kaynak güvenilirlik skoru tarama sonrasında oluşur.</div>
              )}
            </div>
          </div>

          <div className="mt-4 pt-3 border-t border-white/10 flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono text-slate-400">
            <span className="flex items-center gap-1.5">
              <Database className="w-3.5 h-3.5 text-blue-400" />
              <span>data/streams.db</span>
            </span>
            <span className="text-emerald-400 font-semibold tabular-nums">
              ● Sağlık Skoru: %{Number(engineStats.healthScore ?? 100)}
              {engineStats.lastHealthCheckAt
                ? ` · ${new Date(engineStats.lastHealthCheckAt).toLocaleTimeString("tr-TR")}`
                : ""}
            </span>
          </div>
        </section>
      </div>

      {/* Row 4: Live System Logs */}
      <Card
        title="Canlı Sistem Kayıtları"
        badge={`${filteredLogs.length} Kayıt`}
        right={
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex rounded-xl bg-black/60 p-0.5 border border-white/12 text-[11px]">
              {(
                [
                  ["all", "Tümü"],
                  ["worker", "İşçiler"],
                  ["health", "Doğrulama"],
                  ["ai", "Yapay Zeka"],
                  ["error", "Hatalar"],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setLogFilter(key)}
                  className={`px-2.5 py-1 rounded-lg font-medium transition-colors ${
                    logFilter === key
                      ? "bg-indigo-600/80 text-white"
                      : "text-slate-400 hover:text-white"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
            <span className="text-[11px] font-mono text-blue-300 font-semibold flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-full bg-emerald-400 animate-pulse" />
              <span>{new Date(overview.lastChecked).toLocaleTimeString("tr-TR")}</span>
            </span>
          </div>
        }
      >
        <div className="max-h-80 overflow-auto rounded-xl bg-black/65 backdrop-blur-md border border-white/12 p-3.5 font-mono text-xs space-y-2">
          {filteredLogs.map((l) => (
            <div
              key={l.id}
              className="flex items-start gap-3 border-b border-white/5 pb-2 last:border-0 hover:bg-white/[0.02] p-1 rounded-lg transition-colors"
            >
              <span className="text-slate-500 whitespace-nowrap text-[11px]">
                {l.created_at ? new Date(l.created_at).toLocaleTimeString("tr-TR") : "--:--"}
              </span>
              <span
                className={`font-bold uppercase tracking-wider text-[10px] px-2 py-0.5 rounded-md border shrink-0 ${
                  l.level === "error"
                    ? "bg-rose-500/15 text-rose-300 border-rose-500/35"
                    : l.level === "warn"
                    ? "bg-amber-500/15 text-amber-300 border-amber-500/35"
                    : l.level === "ok"
                    ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/35"
                    : "bg-indigo-500/15 text-indigo-300 border-indigo-400/25"
                }`}
              >
                [{l.phase}]
              </span>
              <span className="text-slate-200 break-words leading-relaxed">{l.message}</span>
            </div>
          ))}
          {!filteredLogs.length && (
            <div className="text-slate-500 py-6 text-center font-mono">Seçili filtre için kayıt yok.</div>
          )}
        </div>
      </Card>
    </div>
  );
}

// ----------------------------------------------------
// Tab 2: Streams Component
// ----------------------------------------------------

function StreamsTab({
  initialPreset,
  onPreview,
  showToast,
  onOpenTriAgent,
}: {
  initialPreset?: {
    filterMode?: "all" | "tr" | "livetv" | "m3u";
    tier?: string;
    status?: string;
    q?: string;
    nonce: number;
  };
  onPreview: (stream: StreamItem) => void;
  showToast: (msg: string, type?: "ok" | "err") => void;
  onOpenTriAgent?: (stream: StreamItem) => void;
}) {
  const { user: cloudUser, isStreamFavorited, toggleFavoriteStream } = useFirebase();
  const [q, setQ] = useState(initialPreset?.q || "");
  const [tier, setTier] = useState(initialPreset?.tier || "");
  const [status, setStatus] = useState(initialPreset?.status || "");
  const [filterMode, setFilterMode] = useState<"all" | "tr" | "livetv" | "m3u">(
    initialPreset?.filterMode || "all"
  );
  const [streams, setStreams] = useState<StreamItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [resolvingId, setResolvingId] = useState<string | null>(null);
  const [resolvingBatch, setResolvingBatch] = useState(false);
  const [seedingTurkish, setSeedingTurkish] = useState(false);
  const [autoResolving, setAutoResolving] = useState(false);
  const [sortBy, setSortBy] = useState<"priority" | "title_asc" | "title_desc" | "response" | "category">("priority");
  const [groupBackups, setGroupBackups] = useState(true);
  const [hideShorts, setHideShorts] = useState(true);
  const [expandedBackupsId, setExpandedBackupsId] = useState<string | null>(null);

  useEffect(() => {
    if (!initialPreset?.nonce) return;
    if (initialPreset.filterMode !== undefined) setFilterMode(initialPreset.filterMode);
    if (initialPreset.tier !== undefined) setTier(initialPreset.tier);
    if (initialPreset.status !== undefined) setStatus(initialPreset.status);
    if (initialPreset.q !== undefined) setQ(initialPreset.q);
  }, [initialPreset?.nonce]);

  const fetchStreams = async (append = false) => {
    const offset = append ? streams.length : 0;
    if (append) setLoadingMore(true);
    else setLoading(true);

    try {
      const data = await api.listStreams({
        q: q || undefined,
        tier: tier || undefined,
        status: status || undefined,
        onlyTurkish: filterMode === "tr",
        onlyLiveTv: true,
        onlyM3u: filterMode === "m3u",
        groupBackups,
        excludeShorts: hideShorts,
        excludeForeign: true,
        limit: 150,
        offset,
      });
      setHasMore(data.length === 150);
      if (append) {
        setStreams((prev) => {
          const seen = new Set(prev.map((item) => item.id));
          const merged = [...prev];
          for (const item of data) {
            if (!seen.has(item.id)) {
              seen.add(item.id);
              merged.push(item);
            }
          }
          return merged;
        });
      } else {
        setStreams(data);
      }
    } catch (err: any) {
      showToast(err.message, "err");
    } finally {
      setLoading(false);
      setLoadingMore(false);
    }
  };

  useEffect(() => {
    const timer = setTimeout(() => {
      fetchStreams(false);
    }, 200);
    return () => clearTimeout(timer);
  }, [q, tier, status, filterMode, groupBackups, hideShorts]);

  const handleUpdate = async (id: string, patch: { priority?: number; status?: string; remove?: boolean }) => {
    try {
      await api.updateStream({ id, ...patch });
      showToast(patch.remove ? "Akış silindi" : "Akış güncellendi", "ok");
      fetchStreams(false);
    } catch (err: any) {
      showToast(err.message, "err");
    }
  };

  const handleAiResolve = async (id: string) => {
    setResolvingId(id);
    try {
      const res = await api.aiResolveStream(id);
      showToast(`Yapay zeka çözdü: "${res.channel.title}" (${res.channel.category})`, "ok");
      fetchStreams(false);
    } catch (err: any) {
      showToast(`Yapay zeka hatası: ${err.message}`, "err");
    } finally {
      setResolvingId(null);
    }
  };

  const handleBatchResolve = async () => {
    setResolvingBatch(true);
    try {
      const res = await api.aiResolveUnknowns(25);
      showToast(`${res.resolvedCount} bilinmeyen akış NVIDIA NIM ile başarıyla çözümlendi!`, "ok");
      fetchStreams(false);
    } catch (err: any) {
      showToast(`AI toplu çözümleme hatası: ${err.message}`, "err");
    } finally {
      setResolvingBatch(false);
    }
  };

  const handleAutoResolve = async () => {
    setAutoResolving(true);
    try {
      const res = await api.autoResolveUnknownChannels(300);
      showToast(`Algoritmik Çözücü: ${res.resolvedCount} bilinmeyen akış tanındı ve güncellendi!`, "ok");
      fetchStreams(false);
    } catch (err: any) {
      showToast(`Otomatik çözümleme hatası: ${err.message}`, "err");
    } finally {
      setAutoResolving(false);
    }
  };

  const handleSeedTurkish = async () => {
    setSeedingTurkish(true);
    try {
      const res = await api.seedTurkishChannels();
      showToast(`${res.seededCount} Türk kanalı yüklendi ve en yüksek önceliğe alındı!`, "ok");
      setFilterMode("tr");
      fetchStreams(false);
    } catch (err: any) {
      showToast(`Türk kanalları yükleme hatası: ${err.message}`, "err");
    } finally {
      setSeedingTurkish(false);
    }
  };

  const isTopluIptv = (s: StreamItem) => {
    const src = (s.source || "").toLowerCase();
    const title = (s.title || "").toLowerCase();
    const url = (s.stream_url || "").toLowerCase();
    return src.includes("m3u") || src.includes("iptv") || src.includes("toplu") || title.includes("m3u") || title.includes("iptv") || url.includes(".m3u");
  };

  const sortedStreams = [...streams].sort((a, b) => {
    if (sortBy === "title_asc") return (a.title || "").localeCompare(b.title || "", "tr");
    if (sortBy === "title_desc") return (b.title || "").localeCompare(a.title || "", "tr");
    if (sortBy === "response") return (a.response_ms || 9999) - (b.response_ms || 9999);
    if (sortBy === "category") return (a.category || "").localeCompare(b.category || "", "tr");
    return (b.priority || 0) - (a.priority || 0);
  });

  return (
    <div className="space-y-4">
      {/* AI & Turkish Channel Quick Action Bar */}
      <div className="glass-card rounded-2xl p-4 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="p-2.5 rounded-xl bg-indigo-500/20 text-indigo-300 border border-indigo-400/30">
            <Sparkles className="w-5 h-5" />
          </div>
          <div>
            <div className="text-sm font-bold text-white flex flex-wrap items-center gap-2">
              <span>Yapay Zeka Destekli İçerik ve İsim Tanıma</span>
              <span className="text-[10px] px-2 py-0.5 rounded-md bg-indigo-500/20 text-indigo-300 border border-indigo-400/30 font-mono">
                NVIDIA NIM (3 Model · 40/dk)
              </span>
            </div>
            <p className="text-xs text-slate-400 mt-0.5">
              Bilinmeyen veya başlıksız akışları regex, CDN analizi ve 3 AI ajan konsorsiyumu ile çözümler.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            onClick={handleAutoResolve}
            disabled={autoResolving}
            className="px-3.5 py-2 rounded-xl bg-violet-600/90 hover:bg-violet-500 text-white text-xs font-semibold inline-flex items-center gap-2 transition-all shadow-md shadow-violet-950/50 disabled:opacity-50"
            title="Regex, CDN ve URL örüntülerini kullanarak bilinmeyen kanalları anında isimlendirir"
          >
            {autoResolving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Zap className="w-4 h-4 text-amber-300" />}
            <span>{autoResolving ? "İsimlendiriliyor…" : "Bilinmeyenleri Otomatik İsimlendir"}</span>
          </button>
          <button
            onClick={handleBatchResolve}
            disabled={resolvingBatch}
            className="px-3.5 py-2 rounded-xl bg-blue-600/90 hover:bg-blue-500 text-white text-xs font-semibold inline-flex items-center gap-2 transition-all shadow-md shadow-blue-950/50 disabled:opacity-50"
          >
            {resolvingBatch ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
            <span>{resolvingBatch ? "AI Çözümlüyor…" : "Bilinmeyenleri AI ile Çöz"}</span>
          </button>
          <button
            onClick={handleSeedTurkish}
            disabled={seedingTurkish}
            className="px-3.5 py-2 rounded-xl bg-rose-600/90 hover:bg-rose-500 text-white text-xs font-semibold inline-flex items-center gap-2 transition-all shadow-md shadow-rose-950/40 disabled:opacity-50"
          >
            {seedingTurkish ? <Loader2 className="w-4 h-4 animate-spin" /> : <span className="text-base leading-none">🇹🇷</span>}
            <span>{seedingTurkish ? "Yükleniyor…" : "Türk Kanallarını Önceliklendir"}</span>
          </button>
        </div>
      </div>

      <Card
        title="Akış havuzu"
        badge={`${sortedStreams.length.toLocaleString("tr-TR")} ${groupBackups ? "Kanal (Yedekli)" : "Görüntülenen"}`}
        right={
          <div className="flex flex-wrap items-center gap-2">
            {/* Quick Filter Buttons */}
            <div className="inline-flex rounded-xl bg-black/60 p-0.5 border border-white/12 text-xs flex-wrap">
              <button
                className={`px-3 py-1 rounded-lg transition-colors font-medium ${
                  filterMode === "all"
                    ? "bg-indigo-600/80 text-white font-semibold"
                    : "text-slate-400 hover:text-white"
                }`}
                onClick={() => setFilterMode("all")}
              >
                Tümü
              </button>
              <button
                className={`px-3 py-1 rounded-lg transition-colors font-medium flex items-center gap-1 ${
                  filterMode === "tr"
                    ? "bg-rose-500/20 text-rose-300 font-semibold"
                    : "text-slate-400 hover:text-white"
                }`}
                onClick={() => setFilterMode("tr")}
              >
                <span>🇹🇷</span> Türk Kanalları
              </button>
              <button
                className={`px-3 py-1 rounded-lg transition-colors font-medium flex items-center gap-1 ${
                  filterMode === "livetv"
                    ? "bg-blue-500/20 text-blue-300 font-semibold"
                    : "text-slate-400 hover:text-white"
                }`}
                onClick={() => setFilterMode("livetv")}
              >
                Canlı TV
              </button>
              <button
                className={`px-3 py-1 rounded-lg transition-colors font-medium flex items-center gap-1 ${
                  filterMode === "m3u"
                    ? "bg-amber-500/20 text-amber-300 font-semibold"
                    : "text-slate-400 hover:text-white"
                }`}
                onClick={() => setFilterMode("m3u")}
              >
                Toplu M3U / IPTV
              </button>
            </div>

            <div className="relative">
              <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                className={inputCls + " w-36 sm:w-44 pl-8 py-1.5 text-xs"}
                placeholder="Ara…"
                value={q}
                onChange={(e) => setQ(e.target.value)}
              />
            </div>

            <div className="flex items-center gap-1">
              <ArrowUpDown className="w-3.5 h-3.5 text-slate-400 shrink-0" />
              <select
                className={inputCls + " w-32 py-1.5 text-xs"}
                value={sortBy}
                onChange={(e: any) => setSortBy(e.target.value)}
                title="Sıralama Ölçütü"
              >
                <option value="priority">Öncelik (En Yüksek)</option>
                <option value="title_asc">İsim (A → Z)</option>
                <option value="title_desc">İsim (Z → A)</option>
                <option value="response">En Hızlı Yanıt</option>
                <option value="category">Kategoriye Göre</option>
              </select>
            </div>

            <select
              aria-label="Durum filtresi"
              className={inputCls + " w-36 py-1.5 text-xs"}
              value={status}
              onChange={(e) => setStatus(e.target.value)}
            >
              <option value="">Tüm Durumlar</option>
              <option value="active">Aktif</option>
              <option value="pending">Bekleyen (Pending)</option>
              <option value="quarantined">Karantina</option>
              <option value="inactive">Pasif</option>
              <option value="dead">Ölü</option>
            </select>

            <select
              aria-label="Kalite filtresi"
              className={inputCls + " w-24 py-1.5 text-xs"}
              value={tier}
              onChange={(e) => setTier(e.target.value)}
            >
              <option value="">Kalite</option>
              <option value="1080P">1080p</option>
              <option value="720P">720p</option>
              <option value="480P">480p</option>
              <option value="AUDIO">Ses</option>
            </select>

            <button
              type="button"
              onClick={() => {
                setExpandedBackupsId(null);
                setGroupBackups((v) => !v);
              }}
              className={`px-2.5 py-1.5 rounded-xl border text-xs font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap ${
                groupBackups
                  ? "bg-emerald-500/15 text-emerald-300 border-emerald-400/35"
                  : "bg-black/60 text-slate-400 border-white/12 hover:text-white"
              }`}
              title="Aynı kanalın tekrarlarını silmeden yedek kaynak olarak birleştirir"
            >
              <Layers className="w-3.5 h-3.5" />
              <span>{groupBackups ? "Yedekli: Açık" : "Tüm Kopyalar"}</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setExpandedBackupsId(null);
                setHideShorts((v) => !v);
              }}
              className={`px-2.5 py-1.5 rounded-xl border text-xs font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap ${
                hideShorts
                  ? "bg-blue-500/15 text-blue-300 border-blue-400/35"
                  : "bg-black/60 text-slate-400 border-white/12 hover:text-white"
              }`}
              title="Kısa videoları, dikey videoları, fragman ve sosyal medya kliplerini gizler"
            >
              <Shield className="w-3.5 h-3.5" />
              <span>{hideShorts ? "Kısa/Dikey: Gizli" : "Kısa/Dikey: Açık"}</span>
            </button>
          </div>
        }
      >
        <div className="overflow-x-auto rounded-xl border border-white/12">
          <table className="w-full text-xs">
            <thead className="text-left uppercase font-mono text-slate-400 bg-black/65 border-b border-white/10">
              <tr>
                <th className="py-3 px-4">Başlık / Kanal</th>
                <th className="py-3 px-3">Tür</th>
                <th className="py-3 px-3">Kategori</th>
                <th className="py-3 px-3">Kalite</th>
                <th className="py-3 px-3">Bitrate</th>
                <th className="py-3 px-3">Yanıt</th>
                <th className="py-3 px-3">Durum</th>
                <th className="py-3 px-3">Kaynak</th>
                <th className="py-3 px-4 text-right">İşlemler</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/5 bg-black/50 backdrop-blur-md">
              {sortedStreams.map((s) => {
                const topluIptv = isTopluIptv(s);
                const isTr = s.geo_country === "TR" || (s.category && s.category.includes("Ulusal"));
                const backupCount = s.backup_count || 0;
                const backups = s.backups || [];
                const isExpanded = expandedBackupsId === s.id;
                return (
                  <React.Fragment key={s.id}>
                  <tr className="hover:bg-white/[0.04] transition-colors">
                    <td className="py-2.5 px-4 font-medium text-white max-w-sm truncate">
                      <div className="flex items-center gap-2">
                        <button
                          onClick={() => onPreview(s)}
                          className="p-1.5 rounded-lg bg-blue-500/20 text-blue-300 hover:bg-blue-500 hover:text-white transition-colors shrink-0"
                          title="Canlı Oynatıcıyı Başlat"
                        >
                          <Play className="w-3 h-3 fill-current" />
                        </button>
                        <div className="flex items-center gap-1.5 min-w-0">
                          {isTr && (
                            <span className="shrink-0 px-1.5 py-0.5 rounded bg-rose-500/15 text-rose-300 border border-rose-500/30 text-[10px] font-bold">
                              TR
                            </span>
                          )}
                          {topluIptv && (
                            <span className="shrink-0 px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30 text-[10px] font-medium">
                              M3U
                            </span>
                          )}
                          <span className="truncate" title={s.title}>{s.title}</span>
                          {backupCount > 0 && (
                            <button
                              type="button"
                              onClick={() => setExpandedBackupsId(isExpanded ? null : s.id)}
                              className={`shrink-0 px-1.5 py-0.5 rounded text-[10px] font-mono font-bold border transition-colors ${
                                isExpanded
                                  ? "bg-emerald-500/25 text-emerald-200 border-emerald-400/50"
                                  : "bg-emerald-500/12 text-emerald-300 border-emerald-500/30 hover:bg-emerald-500/20"
                              }`}
                              title="Yedek yayın kaynaklarını göster / gizle"
                            >
                              +{backupCount} Yedek
                            </button>
                          )}
                        </div>
                      </div>
                    </td>
                    <td className="py-2.5 px-3">
                      <span className="px-2 py-0.5 rounded text-[10px] font-mono uppercase bg-slate-800/80 text-slate-300 border border-white/5">
                        {(s.channel_type || s.type) === "movie" ? "Film" : (s.channel_type || s.type) === "series" ? "Dizi" : (s.channel_type || s.type) === "radio" ? "Radyo" : "Canlı TV"}
                      </span>
                    </td>
                    <td className="py-2.5 px-3 text-slate-400 whitespace-nowrap">{s.category || "Genel"}</td>
                    <td className="py-2.5 px-3 whitespace-nowrap">
                      <span className="rounded bg-blue-500/15 px-2 py-0.5 font-mono text-[11px] text-blue-300 border border-blue-400/25">
                        {s.quality_tier || s.resolution || "-"}
                      </span>
                    </td>
                    <td className="py-2.5 px-3 font-mono text-slate-400 tabular-nums whitespace-nowrap">
                      {s.bitrate_kbps ? `${s.bitrate_kbps} kbps` : "-"}
                    </td>
                    <td className="py-2.5 px-3 font-mono text-slate-400 tabular-nums whitespace-nowrap">
                      {s.response_ms ? `${s.response_ms} ms` : "-"}
                    </td>
                    <td className="py-2.5 px-3 whitespace-nowrap">
                      {s.status === "quarantined" ? (
                        <span
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-300 border border-amber-500/30 text-[10px] font-bold"
                          title={s.quarantine_reason || "Karantinada"}
                        >
                          <ShieldAlert className="w-3 h-3 text-amber-400" />
                          <span>Karantina</span>
                        </span>
                      ) : s.status === "pending" ? (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-violet-500/15 text-violet-300 border border-violet-400/30 text-[10px] font-bold">
                          <Clock className="w-3 h-3 text-violet-300" />
                          <span>Bekleyen</span>
                        </span>
                      ) : s.status === "active" ? (
                        <span className="inline-flex items-center px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 text-[10px] font-bold">
                          Aktif
                        </span>
                      ) : (
                        <span className="inline-flex items-center px-2 py-0.5 rounded-full bg-rose-500/15 text-rose-300 border border-rose-500/30 text-[10px] font-bold">
                          {s.status === "dead" ? "Ölü" : "Pasif"}
                        </span>
                      )}
                    </td>
                    <td className="py-2.5 px-3 max-w-[8rem] truncate text-slate-400 font-mono text-[11px]">
                      {s.source || "-"}
                    </td>
                    <td className="py-2.5 px-4 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={async () => {
                            if (!cloudUser) {
                              showToast("Favorilere eklemek için sağ üstten Google ile bağlanın.", "err");
                              return;
                            }
                            try {
                              const action = await toggleFavoriteStream(s);
                              showToast(
                                action === "added" ? `"${s.title}" bulut favorilere eklendi` : `"${s.title}" favorilerden çıkarıldı`,
                                "ok"
                              );
                            } catch (e: unknown) {
                              showToast(e instanceof Error ? e.message : "Favori güncellenemedi", "err");
                            }
                          }}
                          className={`p-1 rounded transition-colors ${
                            isStreamFavorited(s.id)
                              ? "text-amber-300 bg-amber-500/15 border border-amber-400/30"
                              : "text-slate-400 hover:text-amber-300 hover:bg-amber-500/10"
                          }`}
                          title={isStreamFavorited(s.id) ? "Bulut Favorilerden Çıkar" : "Bulut Favorilere Ekle"}
                        >
                          <Star className={`h-3.5 w-3.5 ${isStreamFavorited(s.id) ? "fill-amber-300" : ""}`} />
                        </button>
                        {s.status === "quarantined" && (
                          <button
                            className="px-2 py-1 rounded bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-300 border border-emerald-500/30 text-[11px] inline-flex items-center gap-1 transition-colors"
                            onClick={async () => {
                              try {
                                await api.restoreQuarantineStream(s.id);
                                showToast("Akış karantinadan çıkarıldı ve aktif edildi", "ok");
                                fetchStreams(false);
                              } catch (e: any) {
                                showToast(e.message, "err");
                              }
                            }}
                            title="Karantinadan Çıkar ve Yeniden Doğrula"
                          >
                            <RotateCcw className="w-3 h-3 text-emerald-400" />
                            <span>Kurtar</span>
                          </button>
                        )}
                        <button
                          className="px-2 py-1 rounded bg-violet-500/15 hover:bg-violet-500/25 text-violet-300 border border-violet-500/30 text-[11px] inline-flex items-center gap-1 transition-colors"
                          onClick={() => onOpenTriAgent?.(s)}
                          title="NVIDIA NIM 3 Model Konsorsiyumu ile İncele"
                        >
                          <BrainCircuit className="w-3 h-3 text-violet-400" />
                          <span>3 AI</span>
                        </button>
                        <button
                          className="px-2 py-1 rounded bg-indigo-500/15 hover:bg-indigo-500/25 text-indigo-300 border border-indigo-500/30 text-[11px] inline-flex items-center gap-1 transition-colors"
                          onClick={() => handleAiResolve(s.id)}
                          disabled={resolvingId === s.id}
                          title="NVIDIA NIM ile İçerik / Kanal Adını Analiz Et ve Güncelle"
                        >
                          {resolvingId === s.id ? (
                            <Loader2 className="w-3 h-3 animate-spin text-indigo-400" />
                          ) : (
                            <Sparkles className="w-3 h-3 text-indigo-400" />
                          )}
                          <span>AI Çöz</span>
                        </button>
                        <button
                          className="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 text-[11px] transition-colors"
                          onClick={() =>
                            handleUpdate(s.id, {
                              status: s.status === "active" ? "inactive" : "active",
                            })
                          }
                        >
                          {s.status === "active" ? "Durdur" : "Aç"}
                        </button>
                        <button
                          className="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 text-[11px] transition-colors"
                          onClick={() => handleUpdate(s.id, { priority: (s.priority || 0) + 10 })}
                          title="Önceliği Artır"
                        >
                          Öne al
                        </button>
                        <button
                          className="p-1 rounded text-rose-400 hover:bg-rose-500/10 transition-colors"
                          onClick={() => handleUpdate(s.id, { remove: true })}
                          title="Akışı Sil"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                  {isExpanded && backups.length > 0 && (
                    <tr className="bg-emerald-950/15">
                      <td colSpan={9} className="px-6 py-3">
                        <div className="space-y-1.5">
                          <div className="text-[11px] font-mono text-emerald-300 flex items-center gap-2 mb-2">
                            <Layers className="w-3.5 h-3.5" />
                            <span>
                              {s.title} — {backupCount} Yedek Kaynak
                              {backupCount > backups.length ? ` (ilk ${backups.length} en kaliteli kaynak listeleniyor)` : ""}
                            </span>
                          </div>
                          <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                            {backups.map((b, idx) => (
                              <div
                                key={b.id}
                                className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-black/55 border border-white/10 text-[11px]"
                              >
                                <div className="min-w-0 flex items-center gap-2">
                                  <span className="shrink-0 px-1.5 py-0.5 rounded bg-white/10 text-slate-300 font-mono text-[10px]">
                                    Yedek {idx + 1}
                                  </span>
                                  {b.geo_country && (
                                    <span className="shrink-0 px-1.5 py-0.5 rounded bg-rose-500/15 text-rose-300 border border-rose-500/25 font-mono text-[10px]">
                                      {b.geo_country}
                                    </span>
                                  )}
                                  <span className="truncate text-slate-200 font-medium" title={b.title}>
                                    {b.quality_tier || b.resolution || "Oto"}
                                  </span>
                                  <span className="font-mono text-slate-400 tabular-nums shrink-0">
                                    {b.response_ms ? `${b.response_ms} ms` : "-"}
                                  </span>
                                  <span className="truncate text-slate-500 font-mono text-[10px]" title={b.stream_url}>
                                    {(() => {
                                      try {
                                        return new URL(b.stream_url).hostname;
                                      } catch {
                                        return b.source || "-";
                                      }
                                    })()}
                                  </span>
                                </div>
                                <div className="flex items-center gap-1.5 shrink-0">
                                  <button
                                    type="button"
                                    onClick={() => onPreview(b)}
                                    className="px-2 py-1 rounded bg-blue-500/20 hover:bg-blue-500 text-blue-300 hover:text-white transition-colors inline-flex items-center gap-1"
                                    title="Bu yedeği oynat"
                                  >
                                    <Play className="w-2.5 h-2.5 fill-current" />
                                    <span>Oynat</span>
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      handleUpdate(b.id, {
                                        priority: Math.max((s.priority || 0) + 5, (b.priority || 0) + 10),
                                      })
                                    }
                                    className="px-2 py-1 rounded bg-emerald-500/15 hover:bg-emerald-500/30 text-emerald-300 border border-emerald-500/30 transition-colors"
                                    title="Bu yedeği ana yayın yap"
                                  >
                                    Ana Yap
                                  </button>
                                </div>
                              </div>
                            ))}
                          </div>
                        </div>
                      </td>
                    </tr>
                  )}
                  </React.Fragment>
                );
              })}
            </tbody>
          </table>

          {loading && (
            <div className="py-8 text-center text-slate-400 flex items-center justify-center gap-2">
              <Loader2 className="w-4 h-4 animate-spin text-blue-400" />
              Akışlar taranıyor…
            </div>
          )}

          {!loading && !streams.length && (
            <p className="py-8 text-center text-slate-400 text-xs">
              Arama kriterine uygun akış bulunamadı.
            </p>
          )}
        </div>

        {!loading && hasMore && (
          <div className="mt-4 flex justify-center">
            <button
              type="button"
              onClick={() => fetchStreams(true)}
              disabled={loadingMore}
              className={ghostCls + " text-xs"}
            >
              {loadingMore ? <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-400" /> : <RefreshCw className="w-3.5 h-3.5 text-blue-400" />}
              <span>Daha Fazla Yükle ({streams.length.toLocaleString("tr-TR")}+)</span>
            </button>
          </div>
        )}
      </Card>
    </div>
  );
}

// ----------------------------------------------------
// Tab 3: Discovery Component
// ----------------------------------------------------

function DiscoveryTab({
  resources,
  aiStatus,
  generatingAiQueries,
  onGenerateAiQueries,
  onRefresh,
  showToast,
}: {
  resources: ResourcesResponse | null;
  aiStatus: {
    provider: string;
    model: string;
    thinkingLevel: string;
    configured: boolean;
    message?: string;
    capabilities?: string[];
  } | null;
  generatingAiQueries: boolean;
  onGenerateAiQueries: (focus: "all" | "live_tv" | "movies" | "series") => void;
  onRefresh: () => void;
  showToast: (msg: string, type?: "ok" | "err") => void;
}) {
  const [engine, setEngine] = useState<string>("gemini_ai");
  const [query, setQuery] = useState("");
  const [adding, setAdding] = useState(false);
  const [aiFocus, setAiFocus] = useState<"all" | "live_tv" | "movies" | "series">("all");

  const [crawlerPages, setCrawlerPages] = useState<number>(3);
  const [runningCrawler, setRunningCrawler] = useState<boolean>(false);
  const [crawlerResult, setCrawlerResult] = useState<{
    pagesScanned: number;
    itemsDiscovered: number;
    streamsAdded: number;
    logs: string[];
  } | null>(null);

  const [pyPages, setPyPages] = useState<number>(1);
  const [runningPyCrawler, setRunningPyCrawler] = useState<boolean>(false);
  const [pyStatus, setPyStatus] = useState<Awaited<ReturnType<typeof api.getMediaCrawlerPyStatus>> | null>(null);
  const [pyRunResult, setPyRunResult] = useState<Awaited<ReturnType<typeof api.runMediaCrawlerPy>> | null>(null);

  useEffect(() => {
    api.getMediaCrawlerPyStatus().then(setPyStatus).catch(() => {});
  }, []);

  const handleRunCrawler = async () => {
    setRunningCrawler(true);
    setCrawlerResult(null);
    try {
      const res = await api.runTurkishMediaCrawler(crawlerPages);
      setCrawlerResult(res.result);
      showToast(
        `Yerli kazıma tamamlandı: ${res.result?.itemsDiscovered || 0} içerik bulundu, ${res.result?.streamsAdded || 0} yeni akış eklendi`,
        "ok"
      );
      onRefresh();
    } catch (err: any) {
      showToast(err.message || "Kazıma sırasında hata oluştu", "err");
    } finally {
      setRunningCrawler(false);
    }
  };

  const handleRunStandalonePy = async () => {
    setRunningPyCrawler(true);
    setPyRunResult(null);
    try {
      const res = await api.runMediaCrawlerPy({ pages: pyPages, enqueue: true });
      setPyRunResult(res);
      showToast(
        res.message || `media_crawler.py tamamlandı (${res.count} içerik, ${res.enqueued} kuyruğa eklendi)`,
        "ok"
      );
      api.getMediaCrawlerPyStatus(true).then(setPyStatus).catch(() => {});
      onRefresh();
    } catch (err: any) {
      showToast(err.message || "Bağımsız media_crawler.py çalıştırılamadı", "err");
    } finally {
      setRunningPyCrawler(false);
    }
  };

  const handleAdd = async () => {
    if (!query) return;
    setAdding(true);
    try {
      await api.addQuery({ engine, query });
      setQuery("");
      showToast("Keşif sorgusu başarıyla eklendi", "ok");
      onRefresh();
    } catch (err: any) {
      showToast(err.message, "err");
    } finally {
      setAdding(false);
    }
  };

  const handleDelete = async (id: string) => {
    try {
      await api.toggleResource({ table: "discovery_queries", id, remove: true });
      showToast("Sorgu silindi", "ok");
      onRefresh();
    } catch (err: any) {
      showToast(err.message, "err");
    }
  };

  const queries = resources?.queries || [];

  return (
    <div className="space-y-6">
      <AutonomousVodCard
        compact={false}
        onRefreshConsole={onRefresh}
        showToast={showToast}
      />

      <Card
        title="NVIDIA NIM Otonom Keşif Üreticisi"
        badge={aiStatus?.configured ? "NVIDIA NIM Aktif · 40/dk" : "NVIDIA_API_KEY Gerekli"}
      >
        <p className="text-xs text-slate-300 leading-relaxed mb-4">
          Doğrudan Türk yayıncı portalları, DDizi, DiziPal ve açık CDN akışları için{" "}
          <span className="font-mono text-indigo-300">NVIDIA NIM</span> ile otonom keşif sorguları üretir (40 istek/dakika korumalı).
        </p>
        <div className="flex flex-wrap items-center gap-2.5">
          <select
            aria-label="AI Keşif Odağı"
            value={aiFocus}
            onChange={(e) => setAiFocus(e.target.value as any)}
            className={inputCls + " w-48"}
          >
            <option value="all">Karma Keşif (Tümü)</option>
            <option value="live_tv">Canlı TV (Ulusal &amp; Haber)</option>
            <option value="movies">Sinema Filmleri (Full HD)</option>
            <option value="series">Yerli Diziler (DDizi / DiziPal)</option>
          </select>
          <button
            type="button"
            disabled={generatingAiQueries}
            onClick={() => onGenerateAiQueries(aiFocus)}
            className={btnCls}
          >
            {generatingAiQueries ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <BrainCircuit className="h-4 w-4" />
            )}
            <span>AI ile Keşif Sorgusu Üret (NVIDIA NIM)</span>
          </button>
        </div>
      </Card>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card
          title="Yerli Dizi & Film Kazıma Motoru"
          badge="DDizi · DiziPal · FilmMakinesi"
        >
          <p className="text-xs text-slate-400 leading-relaxed mb-4">
            DDizi (<code className="font-mono text-slate-300">ddizi.tel</code>), DiziPal, FilmMakinesi, FullHDFilmizlesene, Yeşilçam TV, Show TV, TRT 1, ATV, Kanal D, Star, NOW ve TV8 arşivlerini tarar.
          </p>

          <div className="flex flex-wrap items-center gap-3">
            <div className="flex items-center gap-2">
              <span className="text-xs font-medium text-slate-300">Sayfa:</span>
              <input
                type="number"
                min={1}
                max={15}
                value={crawlerPages}
                onChange={(e) => setCrawlerPages(Math.max(1, Math.min(15, Number(e.target.value) || 3)))}
                className={inputCls + " w-20 text-center"}
              />
            </div>
            <button
              className={btnCls}
              disabled={runningCrawler}
              onClick={handleRunCrawler}
            >
              {runningCrawler ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Yerli Siteler Taranıyor...
                </>
              ) : (
                <>
                  <Play className="h-4 w-4" />
                  Yerli Dizi &amp; Film Kazımayı Başlat
                </>
              )}
            </button>
          </div>

          {crawlerResult && (
            <div className="mt-4 p-4 rounded-xl border border-white/15 bg-black/60 backdrop-blur-md text-xs text-slate-200 space-y-2 font-mono">
              <div className="flex items-center gap-2 text-blue-300 font-bold font-sans">
                <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                <span>
                  {crawlerResult.pagesScanned} sayfa tarandı, {crawlerResult.itemsDiscovered} içerik kuyruğa alındı, {crawlerResult.streamsAdded} yeni akış eklendi.
                </span>
              </div>
              {crawlerResult.logs && crawlerResult.logs.length > 0 && (
                <div className="mt-2 pt-2 border-t border-white/10 space-y-1 text-[11px] text-slate-400">
                  {crawlerResult.logs.slice(-5).map((log, i) => (
                    <div key={i} className="truncate">• {log}</div>
                  ))}
                </div>
              )}
            </div>
          )}
        </Card>

        <Card
          title="Bağımsız media_crawler.py Modülü"
          badge={pyStatus?.exists ? `${pyStatus.archiveCount || 0} Arşiv` : "Python Modülü"}
        >
          <p className="text-xs text-slate-400 leading-relaxed mb-4">
            Kök dizindeki <code className="font-mono text-emerald-300">/media_crawler.py</code> dosyasını ayrı süreç olarak çalıştırır, çıktıyı <code className="font-mono text-slate-300">yerli_arsiv.txt</code> dosyasına yazar ve linkleri VOD kuyruğuna ekler.
          </p>

          <div className="flex flex-wrap items-center gap-3">
            <div className="flex items-center gap-2">
              <span className="text-xs font-medium text-slate-300">Sayfa:</span>
              <input
                type="number"
                min={1}
                max={8}
                value={pyPages}
                onChange={(e) => setPyPages(Math.max(1, Math.min(8, Number(e.target.value) || 1)))}
                className={inputCls + " w-20 text-center"}
              />
            </div>
            <button
              type="button"
              className={btnCls}
              disabled={runningPyCrawler}
              onClick={handleRunStandalonePy}
            >
              {runningPyCrawler ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  media_crawler.py Çalışıyor...
                </>
              ) : (
                <>
                  <Terminal className="h-4 w-4" />
                  Bağımsız media_crawler.py Çalıştır
                </>
              )}
            </button>
          </div>

          {(pyRunResult || (pyStatus?.archivePreview?.length || 0) > 0) && (
            <div className="mt-4 p-3.5 rounded-xl border border-white/15 bg-black/60 backdrop-blur-md text-xs text-slate-200 space-y-2 font-mono">
              {pyRunResult && (
                <div className="flex items-center gap-2 text-emerald-300 font-bold font-sans">
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  <span>{pyRunResult.message}</span>
                </div>
              )}
              <div className="space-y-1 max-h-36 overflow-auto text-[11px] text-slate-300">
                {(pyRunResult?.items || pyStatus?.archivePreview || []).slice(0, 6).map((item, idx) => (
                  <div key={`${item.link}-${idx}`} className="flex items-center justify-between gap-2 truncate border-b border-white/5 pb-1 last:border-0">
                    <span className="truncate">[{item.platform}] {item.title}</span>
                    <span className="text-slate-500 shrink-0">{item.type}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </Card>
      </div>

      <Card
        title="Otonom Keşif Kanalları & Portal Sorguları"
        badge={`${queries.length} Aktif Sorgu`}
      >
        <div className="mb-6 flex flex-wrap sm:flex-nowrap items-center gap-2.5">
          <select
            aria-label="Keşif Motoru Seçimi"
            className={inputCls + " w-64 shrink-0"}
            value={engine}
            onChange={(e) => setEngine(e.target.value)}
          >
            <option value="gemini_ai">NVIDIA NIM Otonom</option>
            <option value="ddizi">DDizi (ddizi.tel)</option>
            <option value="dizipal">DiziPal (dizipal1595.com)</option>
            <option value="official_tr">Resmi TR Yayıncılar</option>
            <option value="vod_portals">VOD &amp; Sinema Portalları</option>
            <option value="cdn_scanner">CDN &amp; M3U8 Tarayıcı</option>
            <option value="iptv_org">IPTV-Org Açık Havuz</option>
          </select>
          <input
            className={inputCls + " flex-1 min-w-[14rem]"}
            placeholder="Örn: https://www.ddizi.tel/yeni-bolumler veya yerli 1080p hls akışları"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && handleAdd()}
          />
          <button
            className={btnCls + " shrink-0"}
            disabled={!query || adding}
            onClick={handleAdd}
          >
            {adding ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
            Ekle
          </button>
        </div>

        <div className="max-h-[30rem] space-y-2 overflow-auto pr-1">
          {queries.map((q) => (
            <div
              key={q.id}
              className="flex items-center justify-between gap-3 rounded-xl border border-white/10 bg-black/55 backdrop-blur-md px-4 py-3 text-xs hover:border-white/25 transition-colors"
            >
              <div className="flex items-center gap-3 min-w-0">
                <span className="rounded-lg bg-indigo-500/15 px-2.5 py-1 font-mono text-[11px] text-indigo-300 border border-indigo-400/25 uppercase shrink-0">
                  {q.engine}
                </span>
                <span className="font-mono text-slate-200 truncate">{q.query}</span>
              </div>
              <div className="flex items-center gap-3 shrink-0">
                <span className="font-mono text-slate-400 tabular-nums">
                  {q.hit_count || 0} isabet
                </span>
                <button
                  className="p-1 rounded text-rose-400 hover:bg-rose-500/10 transition-colors"
                  onClick={() => handleDelete(q.id)}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          ))}
        </div>
      </Card>
    </div>
  );
}



// ----------------------------------------------------
// Tab 5: Network / Proxy Component
// ----------------------------------------------------

function NetworkTab({
  resources,
  onRefresh,
  showToast,
}: {
  resources: ResourcesResponse | null;
  onRefresh: () => void;
  showToast: (msg: string, type?: "ok" | "err") => void;
}) {
  const [label, setLabel] = useState("");
  const [template, setTemplate] = useState("");
  const [country, setCountry] = useState("");
  const [adding, setAdding] = useState(false);

  const [testUrl, setTestUrl] = useState("https://tv-trt1.medya.trt.com.tr/master_720.m3u8");
  const [selectedProxyId, setSelectedProxyId] = useState<string>("custom");
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{
    ok: boolean;
    success: boolean;
    status: number;
    statusText: string;
    latencyMs: number;
    corsAllowed: boolean;
    corsHeader: string;
    contentType: string;
    targetUrl?: string;
    resolvedUrl?: string;
    preview?: string;
    message: string;
  } | null>(null);

  const presetTemplates = [
    { label: "CORSProxy.io", tpl: "https://corsproxy.io/?url={url}", c: "" },
    { label: "AllOrigins", tpl: "https://api.allorigins.win/raw?url={url}", c: "" },
    { label: "ThingProxy", tpl: "https://thingproxy.freeboard.io/fetch/{url}", c: "" },
    { label: "Yerel Tünel", tpl: "/api/public/v1/cors-proxy?url={url}", c: "TR" },
  ];

  const handleApplyPreset = (preset: { label: string; tpl: string; c: string }) => {
    setLabel(preset.label);
    setTemplate(preset.tpl);
    setCountry(preset.c);
    showToast(`${preset.label} şablonu forma aktarıldı`, "ok");
  };

  const handleAdd = async () => {
    if (!label || !template) return;
    setAdding(true);
    try {
      await api.addProxy({ label, template, country: country || undefined });
      setLabel("");
      setTemplate("");
      setCountry("");
      showToast("Proxy sunucusu başarıyla eklendi ve kazıma havuzuna kaydedildi", "ok");
      onRefresh();
    } catch (err: any) {
      showToast(err.message, "err");
    } finally {
      setAdding(false);
    }
  };

  const handleDelete = async (id: string) => {
    try {
      await api.toggleResource({ table: "proxies", id, remove: true });
      showToast("Proxy sunucusu silindi", "ok");
      onRefresh();
    } catch (err: any) {
      showToast(err.message, "err");
    }
  };

  const handleRunTest = async (overrideId?: string, overrideTemplate?: string) => {
    const targetProxyId = overrideId || selectedProxyId;
    const targetTemplate = overrideTemplate || (targetProxyId === "custom" ? template : undefined);

    if (targetProxyId === "custom" && !targetTemplate) {
      showToast("Lütfen test edilecek bir proxy şablonu girin veya havuzdan bir proxy seçin", "err");
      return;
    }

    setTesting(true);
    setTestResult(null);

    try {
      const res = await api.testProxy({
        id: targetProxyId !== "custom" ? targetProxyId : undefined,
        template: targetTemplate,
        testUrl,
        country: country || undefined,
      });
      setTestResult(res);
      if (res.success) {
        showToast(`Proxy testi başarılı (${res.latencyMs} ms)`, "ok");
      } else {
        showToast(res.message || "Proxy yanıt vermedi", "err");
      }
      if (targetProxyId !== "custom") {
        onRefresh();
      }
    } catch (err: any) {
      showToast(err.message || "Test sırasında hata oluştu", "err");
    } finally {
      setTesting(false);
    }
  };

  const activeSkills = resources?.scrapingSkills ?? [
    { id: "adaptive_recon", name: "Adaptive Recon (Çoklu Motor)", status: "active" as const, detail: "Türk ulusal kanalları, DDizi ve DiziPal uyarlanabilir keşif taraması", metric: "Aktif" },
    { id: "playwright_stealth", name: "Playwright Stealth (Headless)", status: "active" as const, detail: "JS korumalı oynatıcı ve gizli HLS/MP4 yakalama katmanı", metric: "Aktif" },
    { id: "cookie_vault", name: "Platform Çerez Kasası", status: "active" as const, detail: "Domain bazlı oturum çerezlerini otomatik enjekte eder", metric: "Hazır" },
    { id: "cors_tunnel", name: "Evrensel CORS Bypass Tüneli", status: "active" as const, detail: "/api/public/v1/cors-proxy üzerinden tarayıcı & VLC tünelleme", metric: "Aktif" },
    { id: "nvidia_nim", name: "NVIDIA NIM (40 İstek/dk)", status: "active" as const, detail: "Tüm yapay zeka rolleri yalnızca NVIDIA NIM üzerinden yürütülür", metric: "Aktif" },
    { id: "smart_cooldown", name: "Akıllı Domain Soğuma & Proxy", status: "active" as const, detail: "403/429 veren hostlara otomatik backoff uygular", metric: "Hazır" },
  ];

  return (
    <div className="space-y-6">
      <div className="glass-panel rounded-2xl p-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="h-10 w-10 rounded-xl bg-blue-500/15 border border-blue-400/30 flex items-center justify-center text-blue-300">
              <Shield className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-sm font-bold text-white tracking-tight">
                Proxy Ayarları &amp; Alternatif Kazıma Katmanı
              </h2>
              <p className="text-xs text-slate-400 mt-0.5">
                Motorun yerleşik kazıma yeteneklerini (skills) ve harici proxy havuzunu tek yerden yönetin.
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2 font-mono text-xs">
            <span className="px-3 py-1 rounded-xl bg-emerald-500/15 border border-emerald-400/30 text-emerald-300 font-semibold">
              {activeSkills.length} Aktif Kazıma Yeteneği
            </span>
            <span className="px-3 py-1 rounded-xl bg-indigo-500/15 border border-indigo-400/25 text-blue-300">
              {resources?.proxies?.length || 0} Harici Proxy
            </span>
            <span className="px-3 py-1 rounded-xl bg-black/60 border border-white/12 text-slate-300">
              Otonom Rotasyon Açık
            </span>
          </div>
        </div>
      </div>

      {/* Active Built-in Scraping Skills Grid */}
      <Card title="Aktif Kazıma Yetenekleri (Scraping Skills)" badge={`${activeSkills.length} Modül Aktif`}>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {activeSkills.map((sk) => (
            <div
              key={sk.id}
              className="p-3.5 rounded-xl border border-white/12 bg-black/55 backdrop-blur-md space-y-2 hover:border-emerald-400/40 transition-colors"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0" />
                  <span className="text-xs font-bold text-white truncate">{sk.name}</span>
                </div>
                <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 shrink-0">
                  {sk.metric}
                </span>
              </div>
              <p className="text-[11px] text-slate-400 leading-relaxed">{sk.detail}</p>
            </div>
          ))}
        </div>
      </Card>

      <div className="grid gap-6 lg:grid-cols-2">
        <div className="space-y-6">
          <Card title="Alternatif Proxy Sunucusu Ekle" badge="Proxy Havuzu">
            <p className="mb-4 text-xs text-slate-400 leading-relaxed">
              Kazıma işlemlerinde hedef sunucunun IP engeline veya CORS filtresine takılmamak için alternatif HTTP/SOCKS veya web proxy şablonu tanımlayın.
            </p>

            <div className="mb-4">
              <label className="text-[11px] font-mono text-slate-400 uppercase tracking-wider block mb-2">
                Hızlı Şablon Seçimi:
              </label>
              <div className="flex flex-wrap gap-1.5">
                {presetTemplates.map((p) => (
                  <button
                    key={p.label}
                    type="button"
                    onClick={() => handleApplyPreset(p)}
                    className="px-2.5 py-1 rounded-lg text-xs font-mono bg-white/5 hover:bg-indigo-500/15 text-slate-300 hover:text-white border border-white/5 transition-colors inline-flex items-center gap-1"
                  >
                    <Zap className="w-3 h-3 text-amber-400" />
                    {p.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-3">
              <div>
                <label className="text-xs font-medium text-slate-300 mb-1 block">Etiket / Sunucu Adı</label>
                <input
                  className={inputCls + " w-full"}
                  placeholder="Örn. Webshare TR Residential Gateway"
                  value={label}
                  onChange={(e) => setLabel(e.target.value)}
                />
              </div>

              <div>
                <label className="text-xs font-medium text-slate-300 mb-1 block">
                  Proxy URL Şablonu <span className="text-[11px] text-slate-500 font-mono">({" {url} "} veya {" {rawUrl} "})</span>
                </label>
                <input
                  className={inputCls + " w-full font-mono text-xs"}
                  placeholder="https://proxy-provider/?token=...&url={url}"
                  value={template}
                  onChange={(e) => setTemplate(e.target.value)}
                />
              </div>

              <div>
                <label className="text-xs font-medium text-slate-300 mb-1 block">
                  Hedef Ülke Kodu (Opsiyonel)
                </label>
                <input
                  className={inputCls + " w-full uppercase"}
                  placeholder="TR, DE, US, FR..."
                  maxLength={2}
                  value={country}
                  onChange={(e) => setCountry(e.target.value.toUpperCase())}
                />
              </div>

              <div className="flex items-center gap-2 pt-2">
                <button
                  className={btnCls + " flex-1"}
                  disabled={!label || !template || adding}
                  onClick={handleAdd}
                >
                  {adding ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                  Proxy Sunucusunu Kaydet
                </button>
                <button
                  type="button"
                  className={ghostCls}
                  disabled={!template || testing}
                  onClick={() => handleRunTest("custom", template)}
                  title="Formdaki şablonu kaydetmeden hemen test et"
                >
                  {testing ? <Loader2 className="h-4 w-4 animate-spin text-blue-400" /> : <Play className="h-4 w-4" />}
                  Hemen Dene
                </button>
              </div>
            </div>
          </Card>

          <Card title="Challenge & Kimlik Katmanı">
            <p className="text-xs text-slate-400 leading-relaxed mb-4">
              Cloudflare Turnstile, reCAPTCHA ve bot engelleri kazıma motoru tarafından tespit edildiğinde proxy rotasyonu ve tarayıcı başlıkları dinamik olarak güncellenir.
            </p>

            <div
              className={`p-3 rounded-xl border flex items-center gap-2.5 text-xs ${
                resources?.captchaReady
                  ? "bg-emerald-500/10 border-emerald-500/25 text-emerald-300"
                  : "bg-black/55 border-white/12 text-slate-300"
              }`}
            >
              <Shield className="h-4 w-4 text-blue-400 shrink-0" />
              <span>
                {resources?.captchaReady
                  ? "Çözücü modülü aktif"
                  : "Engel tespit ve akıllı User-Agent / Referer taklit motoru devrede"}
              </span>
            </div>
          </Card>
        </div>

        <div className="space-y-6">
          <Card title="Canlı Proxy Test Laboratuvarı" badge="CORS & Latency">
            <p className="mb-4 text-xs text-slate-400 leading-relaxed">
              Eklediğiniz proxy sunucusunun hedef HLS yayınına veya web sitesine erişip erişemediğini, gecikme süresini (latency) ve CORS başlıklarını canlı olarak teşhis edin.
            </p>

            <div className="space-y-3.5">
              <div>
                <label className="text-xs font-medium text-slate-300 mb-1 block">Test Edilecek Hedef Yayın URL&apos;si</label>
                <input
                  className={inputCls + " w-full font-mono text-xs"}
                  placeholder="https://tv-trt1.medya.trt.com.tr/master_720.m3u8"
                  value={testUrl}
                  onChange={(e) => setTestUrl(e.target.value)}
                />
                <div className="flex items-center gap-1.5 mt-2">
                  <span className="text-[11px] text-slate-500 font-mono">Örnek:</span>
                  <button
                    type="button"
                    onClick={() => setTestUrl("https://tv-trt1.medya.trt.com.tr/master_720.m3u8")}
                    className="text-[11px] font-mono px-2 py-0.5 rounded bg-white/5 hover:bg-white/10 text-slate-300 transition-colors"
                  >
                    TRT 1 HLS
                  </button>
                  <button
                    type="button"
                    onClick={() => setTestUrl("https://ciner.daioncdn.net/showtv/showtv.m3u8?app=showtv_web")}
                    className="text-[11px] font-mono px-2 py-0.5 rounded bg-white/5 hover:bg-white/10 text-slate-300 transition-colors"
                  >
                    Show TV HLS
                  </button>
                  <button
                    type="button"
                    onClick={() => setTestUrl("https://rnttwmjcin.turknet.ercdn.net/lcpmvefbyo/atv/atv_720p.m3u8")}
                    className="text-[11px] font-mono px-2 py-0.5 rounded bg-white/5 hover:bg-white/10 text-slate-300 transition-colors"
                  >
                    ATV HLS
                  </button>
                </div>
              </div>

              <div>
                <label className="text-xs font-medium text-slate-300 mb-1 block">Kullanılacak Proxy Sunucusu</label>
                <select
                  className={inputCls + " w-full"}
                  value={selectedProxyId}
                  onChange={(e) => setSelectedProxyId(e.target.value)}
                >
                  <option value="custom">Formdaki Güncel Şablonu Kullan</option>
                  {(resources?.proxies ?? []).map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label} {p.country ? `(${p.country})` : ""} — {p.template.slice(0, 40)}...
                    </option>
                  ))}
                </select>
              </div>

              <button
                className={btnCls + " w-full"}
                disabled={testing}
                onClick={() => handleRunTest()}
              >
                {testing ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    Proxy Bağlantısı ve CORS Test Ediliyor...
                  </>
                ) : (
                  <>
                    <Gauge className="h-4 w-4" />
                    Bağlantıyı ve CORS&apos;u Test Et
                  </>
                )}
              </button>
            </div>

            {testResult && (
              <div
                className={`mt-5 rounded-xl border p-4 transition-all ${
                  testResult.success
                    ? "border-emerald-500/40 bg-emerald-500/10"
                    : "border-rose-500/40 bg-rose-500/10"
                }`}
              >
                <div className="flex items-center justify-between gap-2 mb-2">
                  <div className="flex items-center gap-2">
                    {testResult.success ? (
                      <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                    ) : (
                      <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
                    )}
                    <span className="text-xs font-bold text-white">
                      {testResult.success ? "Bağlantı Başarılı" : "Bağlantı Başarısız"}
                    </span>
                  </div>
                  <span
                    className={`font-mono text-xs px-2 py-0.5 rounded-full border ${
                      testResult.latencyMs < 300
                        ? "bg-emerald-500/20 text-emerald-300 border-emerald-500/30"
                        : testResult.latencyMs < 800
                        ? "bg-amber-500/20 text-amber-300 border-amber-500/30"
                        : "bg-rose-500/20 text-rose-300 border-rose-500/30"
                    }`}
                  >
                    {testResult.latencyMs} ms
                  </span>
                </div>

                <p className="text-xs text-slate-300 mb-3">{testResult.message}</p>

                <div className="grid grid-cols-2 gap-2 text-[11px] font-mono border-t border-white/10 pt-2 mb-2">
                  <div>
                    <span className="text-slate-400 block">HTTP Durumu:</span>
                    <span className="font-bold text-white">
                      {testResult.status} {testResult.statusText}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-400 block">CORS İzni:</span>
                    <span className={testResult.corsAllowed ? "text-emerald-400 font-bold" : "text-amber-400"}>
                      {testResult.corsAllowed ? "Açık / İzin Verildi" : "Kısıtlı"}
                    </span>
                  </div>
                </div>

                {testResult.preview && (
                  <div className="mt-2 pt-2 border-t border-white/5">
                    <span className="text-[10px] uppercase font-mono text-slate-400 block mb-1">
                      Alınan HLS / Veri Önizlemesi:
                    </span>
                    <pre className="text-[11px] font-mono text-slate-300 bg-black/40 p-2 rounded border border-white/5 overflow-x-auto max-h-24">
                      {testResult.preview}
                    </pre>
                  </div>
                )}
              </div>
            )}
          </Card>
        </div>
      </div>

      <Card title="Kayıtlı Proxy Havuzu ve İstatistikler" badge={`${resources?.proxies?.length || 0} Sunucu`}>
        <div className="space-y-2.5">
          {(resources?.proxies ?? []).map((p) => (
            <div
              key={p.id}
              className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/12 bg-black/55 backdrop-blur-md p-3.5 text-xs hover:border-white/25 transition-all"
            >
              <div className="flex items-center gap-3 min-w-0">
                <div className="h-8 w-8 rounded-lg bg-blue-500/15 border border-blue-400/25 flex items-center justify-center shrink-0">
                  <Globe2 className="h-4 w-4 text-blue-400" />
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="font-bold text-white truncate">{p.label}</span>
                    {p.country && (
                      <span className="px-1.5 py-0.5 rounded text-[10px] font-mono bg-indigo-500/15 text-indigo-300 border border-indigo-400/30">
                        {p.country}
                      </span>
                    )}
                  </div>
                  <code className="font-mono text-[11px] text-slate-400 block truncate max-w-lg mt-0.5">
                    {p.template}
                  </code>
                </div>
              </div>

              <div className="flex items-center gap-3 shrink-0">
                <div className="flex items-center gap-2 font-mono text-[11px]">
                  <span className="text-emerald-400 bg-emerald-500/10 px-2 py-0.5 rounded border border-emerald-500/20">
                    {p.success_count} baş
                  </span>
                  <span className="text-rose-400 bg-rose-500/10 px-2 py-0.5 rounded border border-rose-500/20">
                    {p.ban_count} ban
                  </span>
                </div>

                <button
                  type="button"
                  className="px-2.5 py-1.5 rounded-lg bg-white/5 hover:bg-indigo-500/20 text-slate-300 hover:text-white transition-colors font-semibold text-xs inline-flex items-center gap-1"
                  onClick={() => handleRunTest(p.id, p.template)}
                  title="Bu proxy'yi test et"
                >
                  <Play className="w-3 h-3 text-blue-400" />
                  Test Et
                </button>

                <button
                  className="p-1.5 rounded-lg text-rose-400 hover:bg-rose-500/10 transition-colors"
                  onClick={() => handleDelete(p.id)}
                  title="Proxy'yi Sil"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          ))}

          {!resources?.proxies?.length && (
            <div className="py-8 text-center text-xs text-slate-500">
              Henüz proxy sunucusu eklenmedi. Havuz boşken motor doğrudan bağlantı kurar; yukarıdaki form veya hızlı şablonlarla proxy ekleyebilirsiniz.
            </div>
          )}
        </div>
      </Card>
    </div>
  );
}

// ----------------------------------------------------
// Tab 6: Integrations / Webhooks & EPG Component
// ----------------------------------------------------

function IntegrationsTab({
  overview,
  resources,
  onRefresh,
  onPreview,
  onApplyPreset,
  showToast,
}: {
  overview: OverviewResponse | null;
  resources: ResourcesResponse | null;
  onRefresh: () => void;
  onPreview: (stream: StreamItem) => void;
  onApplyPreset: (preset: UserPlaylistPresetDoc) => void;
  showToast: (msg: string, type?: "ok" | "err") => void;
}) {
  const [w, setW] = useState({ name: "", kind: "whatsapp", url: "", chatId: "" });
  const [epgUrl, setEpgUrl] = useState("");
  const [addingHook, setAddingHook] = useState(false);
  const [addingEpg, setAddingEpg] = useState(false);
  const [testingHook, setTestingHook] = useState(false);
  const [sendingWhatsapp, setSendingWhatsapp] = useState(false);

  const handleAddHook = async () => {
    if (!w.name || !w.url) return;
    if (w.kind !== "telegram" && !/^https?:\/\//i.test(w.url.trim())) {
      showToast("Geçerli bir http:// veya https:// webhook / WhatsApp gateway linki girin.", "err");
      return;
    }
    setAddingHook(true);
    try {
      await api.addWebhook({
        name: w.name.trim(),
        kind: w.kind,
        url: w.url.trim(),
        chatId: w.chatId.trim() || undefined,
      });
      setW({ name: "", kind: w.kind, url: "", chatId: "" });
      showToast("Bildirim kanalı eklendi", "ok");
      onRefresh();
    } catch (err: any) {
      showToast(err.message, "err");
    } finally {
      setAddingHook(false);
    }
  };

  const handleTestHook = async () => {
    setTestingHook(true);
    try {
      await api.testWebhooks();
      showToast("Test bildirimi gönderildi", "ok");
    } catch (err: any) {
      showToast(err.message, "err");
    } finally {
      setTestingHook(false);
    }
  };

  const handleSendWhatsappSummary = async () => {
    setSendingWhatsapp(true);
    try {
      const res = await api.sendConsortiumWhatsapp();
      showToast(
        res.message || `WhatsApp özet raporu gönderildi (${res.sent} kanal).`,
        res.sent > 0 ? "ok" : "err"
      );
    } catch (err: any) {
      showToast(err.message, "err");
    } finally {
      setSendingWhatsapp(false);
    }
  };

  const handleAddEpg = async () => {
    if (!epgUrl) return;
    setAddingEpg(true);
    try {
      await api.addEpgSource({ url: epgUrl });
      setEpgUrl("");
      showToast("EPG kaynağı eklendi", "ok");
      onRefresh();
    } catch (err: any) {
      showToast(err.message, "err");
    } finally {
      setAddingEpg(false);
    }
  };

  const handleDeleteHook = async (id: string) => {
    try {
      await api.toggleResource({ table: "webhooks", id, remove: true });
      showToast("Bildirim kanalı silindi", "ok");
      onRefresh();
    } catch (err: any) {
      showToast(err.message, "err");
    }
  };

  const handleDeleteEpg = async (id: string) => {
    try {
      await api.toggleResource({ table: "epg_sources", id, remove: true });
      showToast("EPG kaynağı silindi", "ok");
      onRefresh();
    } catch (err: any) {
      showToast(err.message, "err");
    }
  };

  return (
    <div className="space-y-6">
      <TgNexoraApiCard
        resources={resources}
        onRefresh={onRefresh}
        showToast={showToast}
      />

      <FirebaseCloudCard
        overview={overview}
        onPreview={onPreview}
        onApplyPreset={onApplyPreset}
        showToast={showToast}
      />

      <div className="grid gap-6 lg:grid-cols-2">
      <Card
        title="Anlık Bildirimler (WhatsApp & Webhooks)"
        right={
          <div className="flex flex-wrap items-center gap-2">
            <button
              className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-500/30 bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-300 px-3 py-1 text-xs font-bold transition-colors disabled:opacity-50"
              disabled={sendingWhatsapp}
              onClick={handleSendWhatsappSummary}
              title="3 AI Konsorsiyumu özet raporunu kayıtlı WhatsApp kanalına gönder"
            >
              {sendingWhatsapp ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <MessageCircle className="h-3.5 w-3.5" />}
              <span>WhatsApp&apos;a Özet Gönder</span>
            </button>
            <button
              className={ghostCls + " py-1 text-xs"}
              disabled={testingHook}
              onClick={handleTestHook}
            >
              {testingHook ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
              Test Bildirimi
            </button>
          </div>
        }
      >
        <div className="space-y-3">
          <input
            className={inputCls + " w-full"}
            placeholder="Kanal Adı (örn. WhatsApp Yönetici Hattı)"
            value={w.name}
            onChange={(e) => setW({ ...w, name: e.target.value })}
          />
          <select
            aria-label="Bildirim Türü"
            className={inputCls + " w-full"}
            value={w.kind}
            onChange={(e) => setW({ ...w, kind: e.target.value })}
          >
            <option value="whatsapp">WhatsApp Bildirim Kanalı</option>
            <option value="discord">Discord Webhook</option>
            <option value="telegram">Telegram Bot</option>
            <option value="generic">Özel HTTP Webhook</option>
          </select>
          <input
            className={inputCls + " w-full font-mono text-xs"}
            placeholder={
              w.kind === "whatsapp"
                ? "https://api.callmebot.com/whatsapp.php?phone=905...&text={text}&apikey=..."
                : w.kind === "telegram"
                ? "Telegram Bot Token"
                : "https://discord.com/api/webhooks/..."
            }
            value={w.url}
            onChange={(e) => setW({ ...w, url: e.target.value })}
          />
          {w.kind === "whatsapp" && (
            <p className="text-[11px] text-emerald-300/85 bg-emerald-500/10 border border-emerald-500/20 rounded-xl px-3 py-2 leading-relaxed">
              WhatsApp linki (CallMeBot veya özel gateway URL) girin. URL içinde <code className="font-mono">{"{text}"}</code> veya <code className="font-mono">{"{message}"}</code> varsa GET ile, yoksa JSON POST olarak otomatik rapor atılır.
            </p>
          )}
          {w.kind === "telegram" && (
            <input
              className={inputCls + " w-full"}
              placeholder="Telegram Sohbet ID"
              value={w.chatId}
              onChange={(e) => setW({ ...w, chatId: e.target.value })}
            />
          )}
          <button
            className={btnCls + " w-full"}
            disabled={!w.name || !w.url || addingHook}
            onClick={handleAddHook}
          >
            {addingHook ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
            Bildirim Kanalı Ekle
          </button>
        </div>

        <div className="mt-6 space-y-2">
          <h4 className="text-xs uppercase font-mono text-slate-400 mb-2">Kayıtlı Kanallar</h4>
          {(resources?.webhooks ?? []).map((h) => (
            <div
              key={h.id}
              className="flex items-center justify-between gap-3 rounded-xl border border-white/12 bg-black/55 backdrop-blur-md px-3.5 py-2.5 text-xs"
            >
              <div className="flex items-center gap-2.5 min-w-0">
                {h.kind === "whatsapp" ? (
                  <MessageCircle className="h-4 w-4 text-emerald-400 shrink-0" />
                ) : (
                  <Radio className="h-4 w-4 text-blue-400 shrink-0" />
                )}
                <span className="font-semibold text-white truncate">
                  {h.name} <span className="font-normal text-slate-400">· {h.kind}</span>
                </span>
              </div>
              <div className="flex items-center gap-3 shrink-0">
                <span className="font-mono text-slate-400 text-[11px]">
                  Durum: {h.last_status ?? "-"}
                </span>
                <button
                  className="p-1 rounded text-rose-400 hover:bg-rose-500/10 transition-colors"
                  onClick={() => handleDeleteHook(h.id)}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          ))}
          {!resources?.webhooks?.length && (
            <p className="text-xs text-slate-500 py-3 text-center">Kayıtlı bildirim kanalı yok.</p>
          )}
        </div>
      </Card>

      <Card title="EPG Kaynakları (XMLTV)">
        <p className="text-xs text-slate-400 mb-4 leading-relaxed">
          XMLTV formatındaki rehber URL adreslerini ekleyin. Motor otomatik olarak programları indirir ve akış isimleriyle eşler.
        </p>

        <div className="flex gap-2">
          <input
            className={inputCls + " flex-1"}
            placeholder="https://epg.example.com/xmltv.xml"
            value={epgUrl}
            onChange={(e) => setEpgUrl(e.target.value)}
          />
          <button
            className={btnCls}
            disabled={!epgUrl || addingEpg}
            onClick={handleAddEpg}
          >
            {addingEpg ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
            Ekle
          </button>
        </div>

        <div className="mt-6 space-y-2">
          <h4 className="text-xs uppercase font-mono text-slate-400 mb-2">Kayıtlı EPG Kaynakları</h4>
          {(resources?.epg ?? []).map((s) => (
            <div
              key={s.id}
              className="flex items-center justify-between gap-3 rounded-xl border border-white/12 bg-black/55 backdrop-blur-md px-3.5 py-2.5 text-xs"
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <Rss className="h-4 w-4 text-violet-400 shrink-0" />
                <span className="font-mono text-slate-200 truncate">{s.url}</span>
              </div>
              <div className="flex items-center gap-3 shrink-0">
                <span className="font-mono text-slate-400 text-[11px] tabular-nums">
                  {s.program_count} program
                </span>
                <button
                  className="p-1 rounded text-rose-400 hover:bg-rose-500/10 transition-colors"
                  onClick={() => handleDeleteEpg(s.id)}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          ))}
          {!resources?.epg?.length && (
            <p className="text-xs text-slate-500 py-3 text-center">
              Kaynak yok. XMLTV adresi ekleyince program rehberi otomatik eşlenir.
            </p>
          )}
        </div>
      </Card>
    </div>
    </div>
  );
}
