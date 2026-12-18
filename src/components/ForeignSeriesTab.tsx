import React, { useEffect, useMemo, useState } from "react";
import {
  Tv,
  Sparkles,
  Play,
  RefreshCw,
  Search,
  Loader2,
  KeyRound,
  LayoutGrid,
  List,
  Layers,
  Globe2,
  X,
  CheckCircle2,
  Trash2,
  ImagePlus,
  Film,
} from "lucide-react";
import { api, type StreamItem } from "../lib/api-client";
import { StreamPoster } from "./StreamPoster";

interface Props {
  onPreview: (stream: StreamItem) => void;
  onRefreshOverview?: () => void;
  showToast: (msg: string, type?: "ok" | "err") => void;
}

const YABANCI_PLATFORMS = ["Netflix", "Disney+", "Prime Video", "Max / HBO", "Apple TV+"];
const YERLI_PLATFORMS = ["TOD / beIN", "D-Smart Go", "Turkcell TV+", "BluTV", "Gain", "Exxen", "PuhuTV", "Tabii"];
const ULUSAL_CHANNELS = ["TRT 1", "ATV", "Kanal D", "Show TV", "Star TV", "NOW", "TV8"];
const ALL_PLATFORMS = ["all", ...YABANCI_PLATFORMS, ...YERLI_PLATFORMS];

function formatAudioLabel(lang?: string | null): string {
  if (lang === "dublaj") return "Türkçe Dublaj";
  if (lang === "altyazili") return "Türkçe Altyazılı";
  if (lang === "yerli") return "Yerli";
  if (lang === "orijinal") return "Orijinal Dil";
  return "Çoklu Dil";
}

function getForeignAudioBadgeMeta(lang?: string | null): { label: string; cls: string } {
  if (lang === "dublaj") {
    return { label: "Türkçe Dublaj", cls: "bg-emerald-500/15 text-emerald-300 border-emerald-400/35" };
  }
  if (lang === "altyazili") {
    return { label: "Türkçe Altyazılı", cls: "bg-blue-500/15 text-blue-300 border-blue-400/35" };
  }
  if (lang === "yerli") {
    return { label: "Yerli Yapım", cls: "bg-slate-500/20 text-slate-300 border-slate-400/25" };
  }
  return { label: "⚠ Orijinal Dil", cls: "bg-amber-500/15 text-amber-300 border-amber-400/35" };
}

function getSeriesBaseKey(title: string): string {
  return (
    (title || "")
      .replace(/^(?:program[iıİI]?|dizi(?:si)?|film)\s*[iıİI]zle\s*[–\-—:]\s*/gi, "")
      .replace(/\s*\(?\s*engelsiz(?:\s+[iıİI]zle)?\s*\)?/gi, "")
      .replace(/\bJasmine\s*\(\s*2025\s*\)\s*(?:HBO\s*Max\s*)?Dizisi\b/gi, "Jasmine")
      .replace(/\b\d+\.?\s*Sezon\b.*$/i, "")
      .replace(/\b\d+\.?\s*B[oö]l[uü]m.*$/i, "")
      .replace(/\bS\d+\s*E\d+.*$/i, "")
      .replace(/\(\s*(?:19|20)\d{2}\s*\)\s*$/g, "")
      .replace(/\s*[–\-:|]\s*(?:Dizi|Film|Series|Full HD|HD)\s*$/i, "")
      .replace(/\b(?:Full HD|1080p|720p|Türkçe Dublaj|Türkçe Altyazılı|[iıİI]zle|Tek Parça)\b/gi, "")
      .replace(/[–\-:|]+\s*$/g, "")
      .replace(/\s+/g, " ")
      .trim() || title
  );
}

export function ForeignSeriesTab({ onPreview, onRefreshOverview, showToast }: Props) {
  const [streams, setStreams] = useState<StreamItem[]>([]);
  const [totalCount, setTotalCount] = useState(0);
  const [overview, setOverview] = useState<any | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);

  const [platformScope, setPlatformScope] = useState<"all" | "yabanci_platforms" | "yerli_platforms" | "ulusal_tv">("all");
  const [contentType, setContentType] = useState<"all" | "series" | "movie">("all");
  const [platformBrand, setPlatformBrand] = useState<string>("all");
  const [audioLang, setAudioLang] = useState<"all" | "dublaj" | "altyazili" | "orijinal">("all");
  const [sortOrder, setSortOrder] = useState<"episode_asc" | "quality" | "latest">("episode_asc");
  const [q, setQ] = useState("");
  const [viewMode, setViewMode] = useState<"grouped" | "grid" | "table">("grouped");
  const [selectedSeasons, setSelectedSeasons] = useState<Record<string, number>>({});

  const [runningPlatformScan, setRunningPlatformScan] = useState(false);
  const [runningWorker, setRunningWorker] = useState(false);
  const [resolvingPosters, setResolvingPosters] = useState(false);

  const [cookieModalOpen, setCookieModalOpen] = useState(false);
  const [cookieInput, setCookieInput] = useState("");
  const [cookieSummary, setCookieSummary] = useState<{
    totalCookies: number;
    domains: Array<{ domain: string; cookieCount: number; cookieNames: string[]; updatedAt: string }>;
  }>({ totalCookies: 0, domains: [] });
  const [savingCookies, setSavingCookies] = useState(false);

  const visiblePlatforms = useMemo(() => {
    if (platformScope === "yabanci_platforms") return ["all", ...YABANCI_PLATFORMS];
    if (platformScope === "yerli_platforms") return ["all", ...YERLI_PLATFORMS];
    if (platformScope === "ulusal_tv") return ["all", ...ULUSAL_CHANNELS];
    return ALL_PLATFORMS;
  }, [platformScope]);

  const loadCookieSummary = async () => {
    try {
      const res = await api.getVodCookies();
      setCookieSummary({ totalCookies: res.totalCookies || 0, domains: res.domains || [] });
    } catch {}
  };

  const loadData = async (forceRefresh = false) => {
    setLoading(true);
    const isUlusal = platformScope === "ulusal_tv";
    try {
      const [ov, strData] = await Promise.all([
        api.getVodOverview(forceRefresh),
        api.listVodStreams({
          type: contentType !== "all" ? contentType : isUlusal ? "series" : undefined,
          seriesScope: isUlusal ? "turkish" : "platform_and_foreign",
          platformGroup: platformScope !== "all" ? platformScope : undefined,
          platformBrand: !isUlusal && platformBrand !== "all" ? platformBrand : undefined,
          broadcaster: isUlusal && platformBrand !== "all" ? platformBrand : undefined,
          audioLang: audioLang !== "all" ? audioLang : undefined,
          sort: sortOrder,
          q: q || undefined,
          limit: 2500,
          offset: 0,
          forceRefresh,
        }),
      ]);
      setOverview(ov);
      const loaded = strData.streams || [];
      setStreams(loaded);
      setTotalCount(strData.total ?? loaded.length);
    } catch (err: any) {
      showToast(err.message || "Platform & yabancı içerikler yüklenemedi", "err");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadCookieSummary();
  }, []);

  useEffect(() => {
    void loadData();
  }, [platformScope, contentType, platformBrand, audioLang, sortOrder]);

  useEffect(() => {
    const timer = setTimeout(() => {
      void loadData();
    }, q ? 140 : 0);
    return () => clearTimeout(timer);
  }, [q]);

  const handleLoadMore = async () => {
    if (loadingMore || streams.length >= totalCount) return;
    setLoadingMore(true);
    const isUlusal = platformScope === "ulusal_tv";
    try {
      const res = await api.listVodStreams({
        type: contentType !== "all" ? contentType : isUlusal ? "series" : undefined,
        seriesScope: isUlusal ? "turkish" : "platform_and_foreign",
        platformGroup: platformScope !== "all" ? platformScope : undefined,
        platformBrand: !isUlusal && platformBrand !== "all" ? platformBrand : undefined,
        broadcaster: isUlusal && platformBrand !== "all" ? platformBrand : undefined,
        audioLang: audioLang !== "all" ? audioLang : undefined,
        sort: sortOrder,
        q: q || undefined,
        limit: 2500,
        offset: streams.length,
      });
      const next = res.streams || [];
      setStreams((prev) => {
        const seen = new Set(prev.map((x) => x.id));
        return [...prev, ...next.filter((x) => !seen.has(x.id))];
      });
      if (typeof res.total === "number") setTotalCount(res.total);
    } catch (err: any) {
      showToast(err.message, "err");
    } finally {
      setLoadingMore(false);
    }
  };

  const handleScanPlatforms = async () => {
    setRunningPlatformScan(true);
    try {
      const res = await api.runEngine("core_engine", { maxPages: 2 });
      showToast(res.message || "Platform ve yabancı dizi taraması tamamlandı.", "ok");
      await loadData(true);
      onRefreshOverview?.();
    } catch (err: any) {
      showToast(err.message || "Platform taraması başlatılamadı", "err");
    } finally {
      setRunningPlatformScan(false);
    }
  };

  const handleRunWorker = async () => {
    setRunningWorker(true);
    try {
      const res = await api.runVodWorker(18);
      showToast(
        `Kuyruk işlendi (${res.result?.processed || 0} sayfa tarandı, ${res.result?.streamsFound || 0} yeni bölüm doğrulandı).`,
        "ok"
      );
      await loadData(true);
      onRefreshOverview?.();
    } catch (err: any) {
      showToast(err.message || "VOD işçisi çalıştırılamadı", "err");
    } finally {
      setRunningWorker(false);
    }
  };

  const handleResolvePosters = async () => {
    setResolvingPosters(true);
    try {
      const res = await api.resolveVodPosters(150);
      showToast(
        `Afişler güncellendi: ${res.checked} içerik kontrol edildi, ${res.resolved} özgün poster eşlendi.`,
        "ok"
      );
      await loadData(true);
      onRefreshOverview?.();
    } catch (err: any) {
      showToast(err.message || "Poster çözümleme hatası", "err");
    } finally {
      setResolvingPosters(false);
    }
  };

  const handleImportCookies = async () => {
    if (!cookieInput.trim()) return;
    setSavingCookies(true);
    try {
      const res = await api.importVodCookies(cookieInput);
      setCookieSummary({ totalCookies: res.totalCookies || 0, domains: res.domains || [] });
      setCookieInput("");
      showToast(`${res.importedCount} oturum çerezi güvenli kasaya kaydedildi`, "ok");
    } catch (err: any) {
      showToast(err.message, "err");
    } finally {
      setSavingCookies(false);
    }
  };

  const handleDeleteCookies = async (domain?: string) => {
    try {
      const res = await api.deleteVodCookies(domain);
      setCookieSummary({ totalCookies: res.totalCookies || 0, domains: res.domains || [] });
      showToast(domain ? `${domain} çerezleri silindi` : "Tüm çerezler temizlendi", "ok");
    } catch (err: any) {
      showToast(err.message, "err");
    }
  };

  const groupedSeries = useMemo(() => {
    const map = new Map<
      string,
      {
        key: string;
        name: string;
        platform: string | null;
        originScope: string | null;
        poster: string | null;
        isMovieOnly: boolean;
        seasons: Map<number, StreamItem[]>;
        episodes: StreamItem[];
      }
    >();
    for (const ep of streams) {
      const base = getSeriesBaseKey(ep.title);
      const key = `${base.toLowerCase()}__${ep.type}`;
      if (!map.has(key)) {
        map.set(key, {
          key,
          name: base,
          platform: ep.platform_brand || ep.broadcaster || null,
          originScope: ep.origin_scope || null,
          poster: ep.poster_image_url || null,
          isMovieOnly: ep.type === "movie",
          seasons: new Map<number, StreamItem[]>(),
          episodes: [],
        });
      }
      const grp = map.get(key)!;
      if (!grp.poster && ep.poster_image_url) grp.poster = ep.poster_image_url;
      if (!grp.platform && (ep.platform_brand || ep.broadcaster)) grp.platform = ep.platform_brand || ep.broadcaster || null;
      if (ep.type !== "movie") grp.isMovieOnly = false;
      const sNum = ep.season_number && ep.season_number > 0 ? ep.season_number : 1;
      if (!grp.seasons.has(sNum)) grp.seasons.set(sNum, []);
      const sEps = grp.seasons.get(sNum)!;
      const dupMovie = ep.type === "movie" && grp.episodes.length >= 1;
      const dupSeriesEp =
        ep.type !== "movie" && ep.episode_number != null && sEps.some((e) => e.episode_number === ep.episode_number);
      if (!dupMovie && !dupSeriesEp) {
        sEps.push(ep);
        grp.episodes.push(ep);
      }
    }
    for (const grp of map.values()) {
      for (const eps of grp.seasons.values()) {
        eps.sort((a, b) => {
          const eDiff = (a.episode_number || 9999) - (b.episode_number || 9999);
          if (eDiff !== 0) return eDiff;
          return a.title.localeCompare(b.title, "tr");
        });
      }
      grp.episodes.sort((a, b) => {
        const sDiff = (a.season_number || 1) - (b.season_number || 1);
        if (sDiff !== 0) return sDiff;
        const eDiff = (a.episode_number || 9999) - (b.episode_number || 9999);
        if (eDiff !== 0) return eDiff;
        return a.title.localeCompare(b.title, "tr");
      });
    }
    return Array.from(map.values()).sort((a, b) => b.episodes.length - a.episodes.length);
  }, [streams]);

  const dedupedFlatStreams = useMemo(() => {
    const out: StreamItem[] = [];
    for (const grp of groupedSeries) {
      out.push(...grp.episodes);
    }
    return out;
  }, [groupedSeries]);

  const dublajCount = useMemo(() => streams.filter((s) => s.audio_lang === "dublaj").length, [streams]);
  const altyaziliCount = useMemo(() => streams.filter((s) => s.audio_lang === "altyazili").length, [streams]);

  return (
    <div className="space-y-6">
      {/* KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="p-4 rounded-2xl glass-card">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Yabancı &amp; Platform Bölüm</span>
            <div className="w-7 h-7 rounded-lg bg-indigo-500/15 border border-indigo-400/25 flex items-center justify-center text-indigo-300">
              <Globe2 className="w-3.5 h-3.5" />
            </div>
          </div>
          <div className="text-2xl font-black text-white mt-2 font-mono tabular-nums">
            {(overview?.totalForeignSeries ?? totalCount).toLocaleString("tr-TR")}
          </div>
          <div className="text-[11px] text-indigo-300/85 mt-1 font-mono">
            Ulusal Dizilerden Ayrı Havuz
          </div>
        </div>

        <div className="p-4 rounded-2xl glass-card">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Yerli / Yabancı Platform</span>
            <div className="w-7 h-7 rounded-lg bg-violet-500/15 border border-violet-400/25 flex items-center justify-center text-violet-300">
              <Layers className="w-3.5 h-3.5" />
            </div>
          </div>
          <div className="text-2xl font-black text-white mt-2 font-mono tabular-nums">
            {(overview?.totalYerliPlatforms ?? 0).toLocaleString("tr-TR")} / {(overview?.totalYabanciPlatforms ?? 0).toLocaleString("tr-TR")}
          </div>
          <div className="text-[11px] text-violet-300/85 mt-1 font-mono">
            Yerli (TOD · TV+ · D-Smart · Gain) · Yabancı
          </div>
        </div>

        <div className="p-4 rounded-2xl glass-card">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Türkçe Dublaj</span>
            <div className="w-7 h-7 rounded-lg bg-emerald-500/15 border border-emerald-400/25 flex items-center justify-center text-emerald-300">
              <Tv className="w-3.5 h-3.5" />
            </div>
          </div>
          <div className="text-2xl font-black text-white mt-2 font-mono tabular-nums">
            {dublajCount.toLocaleString("tr-TR")}
          </div>
          <div className="text-[11px] text-emerald-300/85 mt-1 font-mono">
            Seslendirmeli Bölüm
          </div>
        </div>

        <div className="p-4 rounded-2xl glass-card">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Türkçe Altyazılı</span>
            <div className="w-7 h-7 rounded-lg bg-blue-500/15 border border-blue-400/25 flex items-center justify-center text-blue-300">
              <Sparkles className="w-3.5 h-3.5" />
            </div>
          </div>
          <div className="text-2xl font-black text-white mt-2 font-mono tabular-nums">
            {altyaziliCount.toLocaleString("tr-TR")}
          </div>
          <div className="text-[11px] text-blue-300/85 mt-1 font-mono">
            Orijinal Ses + TR Altyazı
          </div>
        </div>
      </div>

      {/* Control Banner */}
      <div className="p-4 rounded-2xl glass-panel flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-indigo-500/25 to-violet-500/20 border border-indigo-400/35 flex items-center justify-center text-indigo-300 shrink-0">
            <Globe2 className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <h3 className="text-sm font-bold text-white">Dijital Platformlar (Yerli &amp; Yabancı) &amp; Yabancı Diziler</h3>
            <p className="text-xs text-slate-400">
              Yerli (TOD, D-Smart Go, Turkcell TV+, BluTV, Gain, Exxen, PuhuTV, Tabii) ve Yabancı (Netflix, Disney+, Prime Video, Max, Apple TV+) film ve dizileri ayrı kategorize edilir.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleResolvePosters}
            disabled={resolvingPosters}
            className="px-3.5 py-2 rounded-xl border border-amber-400/30 bg-amber-500/15 hover:bg-amber-500/25 text-amber-200 text-xs font-bold inline-flex items-center gap-1.5 transition-all disabled:opacity-50 whitespace-nowrap"
          >
            {resolvingPosters ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ImagePlus className="w-3.5 h-3.5" />}
            <span>{resolvingPosters ? "Afişler Çözülüyor…" : "Posterleri Çöz"}</span>
          </button>

          <button
            type="button"
            onClick={handleScanPlatforms}
            disabled={runningPlatformScan}
            className="px-3.5 py-2 rounded-xl bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-500 hover:to-indigo-500 text-white text-xs font-bold inline-flex items-center gap-1.5 transition-all disabled:opacity-50 whitespace-nowrap"
          >
            {runningPlatformScan ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
            <span>{runningPlatformScan ? "Platformlar Taranıyor…" : "CossTMEngine Platform Tara"}</span>
          </button>

          <button
            type="button"
            onClick={handleRunWorker}
            disabled={runningWorker}
            className="px-3.5 py-2 rounded-xl border border-indigo-400/30 bg-indigo-500/15 hover:bg-indigo-500/25 text-indigo-200 text-xs font-bold inline-flex items-center gap-1.5 transition-all disabled:opacity-50 whitespace-nowrap"
          >
            {runningWorker ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5 fill-current" />}
            <span>Kuyruğu İşle</span>
          </button>

          <button
            type="button"
            onClick={() => {
              void loadCookieSummary();
              setCookieModalOpen(true);
            }}
            className="px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 border border-white/10 text-xs font-semibold inline-flex items-center gap-1.5 transition-all whitespace-nowrap"
          >
            <KeyRound className="w-3.5 h-3.5 text-amber-400" />
            <span>Çerez Kasası ({cookieSummary.totalCookies})</span>
          </button>
        </div>
      </div>

      {/* Filters & View Switcher */}
      <div className="p-3 rounded-2xl glass-panel space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2 min-w-0 max-w-full">
            {/* Yerli vs Yabanci Platform Ayrımı */}
            <div className="flex flex-wrap rounded-xl bg-black/60 p-0.5 border border-white/12 text-xs gap-0.5">
              <button
                type="button"
                onClick={() => {
                  setPlatformScope("all");
                  setPlatformBrand("all");
                }}
                className={`px-3 py-1.5 rounded-lg font-medium transition-colors whitespace-nowrap ${
                  platformScope === "all" ? "bg-indigo-600/80 text-white font-bold" : "text-slate-400 hover:text-white"
                }`}
              >
                Tümü
              </button>
              <button
                type="button"
                onClick={() => {
                  setPlatformScope("yabanci_platforms");
                  setPlatformBrand("all");
                }}
                className={`px-3 py-1.5 rounded-lg font-medium transition-colors whitespace-nowrap ${
                  platformScope === "yabanci_platforms" ? "bg-violet-600/80 text-white font-bold" : "text-slate-400 hover:text-white"
                }`}
              >
                Yabancı Platformlar
              </button>
              <button
                type="button"
                onClick={() => {
                  setPlatformScope("yerli_platforms");
                  setPlatformBrand("all");
                }}
                className={`px-3 py-1.5 rounded-lg font-medium transition-colors whitespace-nowrap ${
                  platformScope === "yerli_platforms" ? "bg-emerald-600/80 text-white font-bold" : "text-slate-400 hover:text-white"
                }`}
              >
                Yerli Platformlar
              </button>
              <button
                type="button"
                onClick={() => {
                  setPlatformScope("ulusal_tv");
                  setPlatformBrand("all");
                }}
                className={`px-3 py-1.5 rounded-lg font-medium transition-colors whitespace-nowrap ${
                  platformScope === "ulusal_tv" ? "bg-amber-600/80 text-white font-bold" : "text-slate-400 hover:text-white"
                }`}
              >
                Ulusal Kanallar
              </button>
            </div>

            {/* Movie vs Series Content Filter */}
            <div className="flex flex-wrap rounded-xl bg-black/60 p-0.5 border border-white/12 text-xs gap-0.5">
              <button
                type="button"
                onClick={() => setContentType("all")}
                className={`px-2.5 py-1.5 rounded-lg font-medium transition-colors whitespace-nowrap shrink-0 ${
                  contentType === "all" ? "bg-white/15 text-white font-bold" : "text-slate-400 hover:text-white"
                }`}
              >
                Dizi &amp; Film
              </button>
              <button
                type="button"
                onClick={() => setContentType("series")}
                className={`px-2.5 py-1.5 rounded-lg font-medium transition-colors whitespace-nowrap shrink-0 inline-flex items-center gap-1 ${
                  contentType === "series" ? "bg-white/15 text-white font-bold" : "text-slate-400 hover:text-white"
                }`}
              >
                <Tv className="w-3 h-3" />
                <span>Diziler</span>
              </button>
              <button
                type="button"
                onClick={() => setContentType("movie")}
                className={`px-2.5 py-1.5 rounded-lg font-medium transition-colors whitespace-nowrap shrink-0 inline-flex items-center gap-1 ${
                  contentType === "movie" ? "bg-white/15 text-white font-bold" : "text-slate-400 hover:text-white"
                }`}
              >
                <Film className="w-3 h-3" />
                <span>Filmler</span>
              </button>
            </div>

            <select
              aria-label="Dil ve Dublaj Filtresi"
              value={audioLang}
              onChange={(e) => setAudioLang(e.target.value as any)}
              className="rounded-xl border border-white/15 bg-black/65 px-3 py-1.5 text-xs text-slate-200 outline-none font-mono focus:border-emerald-400"
            >
              <option value="all">Tüm Diller (Dublaj + Altyazılı)</option>
              <option value="dublaj">Türkçe Dublaj</option>
              <option value="altyazili">Türkçe Altyazılı</option>
              <option value="orijinal">Orijinal Dil</option>
            </select>

            <select
              aria-label="Sıralama"
              value={sortOrder}
              onChange={(e) => setSortOrder(e.target.value as any)}
              className="rounded-xl border border-white/15 bg-black/65 px-3 py-1.5 text-xs text-slate-200 outline-none font-mono focus:border-indigo-400"
            >
              <option value="episode_asc">Bölüm Sırası (1 → Son)</option>
              <option value="quality">Kalite (1080p Öncelikli)</option>
              <option value="latest">En Son Eklenen</option>
            </select>
          </div>

          <div className="flex flex-wrap items-center gap-2 min-w-0 max-w-full">
            <div className="relative flex-1 min-w-[160px] sm:flex-initial">
              <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                placeholder="Dizi veya platform ara…"
                value={q}
                onChange={(e) => setQ(e.target.value)}
                className="rounded-xl border border-white/15 bg-black/65 pl-8 pr-3 py-1.5 text-xs text-slate-100 placeholder-slate-500 outline-none focus:border-indigo-400 w-full sm:w-64"
              />
            </div>

            <div className="inline-flex rounded-xl bg-black/60 p-0.5 border border-white/12 text-xs shrink-0">
              <button
                type="button"
                onClick={() => setViewMode("grouped")}
                className={`px-2.5 py-1 rounded-lg font-medium transition-colors whitespace-nowrap ${
                  viewMode === "grouped" ? "bg-indigo-600/80 text-white font-bold" : "text-slate-400 hover:text-white"
                }`}
              >
                Dizi Grupları
              </button>
              <button
                type="button"
                onClick={() => setViewMode("grid")}
                className={`p-1.5 rounded-lg transition-colors ${
                  viewMode === "grid" ? "bg-white/10 text-white" : "text-slate-400 hover:text-white"
                }`}
                title="Afiş Izgarası"
              >
                <LayoutGrid className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setViewMode("table")}
                className={`p-1.5 rounded-lg transition-colors ${
                  viewMode === "table" ? "bg-white/10 text-white" : "text-slate-400 hover:text-white"
                }`}
                title="Bölüm Listesi"
              >
                <List className="w-3.5 h-3.5" />
              </button>
            </div>

            <button
              type="button"
              onClick={() => void loadData(true)}
              className="p-1.5 rounded-xl border border-white/10 bg-slate-950 hover:bg-slate-800 text-slate-400 hover:text-white transition-colors"
              title="Yenile"
            >
              <RefreshCw className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* Platform Filter Strip */}
        <div className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-white/5 text-[11px]">
          <span className="font-mono text-slate-400 mr-1">
            {platformScope === "yerli_platforms"
              ? "Yerli Platform:"
              : platformScope === "yabanci_platforms"
              ? "Yabancı Platform:"
              : platformScope === "ulusal_tv"
              ? "Ulusal Kanal:"
              : "Platform:"}
          </span>
          {visiblePlatforms.map((plat) => {
            const active = platformBrand === plat;
            return (
              <button
                key={plat}
                type="button"
                onClick={() => setPlatformBrand(plat)}
                className={`px-2.5 py-1 rounded-lg font-mono font-semibold transition-colors border whitespace-nowrap shrink-0 ${
                  active
                    ? "bg-indigo-600/80 text-white border-indigo-400/50"
                    : "bg-[#050814]/70 text-slate-400 hover:text-white border-white/10"
                }`}
              >
                {plat === "all" ? "Tümü" : plat}
              </button>
            );
          })}
        </div>
      </div>

      {/* Content */}
      {loading && streams.length === 0 ? (
        <div className="py-20 text-center text-slate-400 text-xs flex flex-col items-center justify-center gap-3">
          <Loader2 className="w-8 h-8 animate-spin text-indigo-400" />
          <span>Yabancı diziler ve platform yayınları yükleniyor…</span>
        </div>
      ) : streams.length === 0 ? (
        <div className="py-20 text-center text-slate-400 text-xs flex flex-col items-center justify-center gap-3 rounded-2xl border border-white/10 bg-black/55 p-8">
          <Globe2 className="w-10 h-10 text-slate-600" />
          <span className="text-sm font-semibold text-slate-200">Bu Platformda Henüz Dizi Bölümü Yok</span>
          <p className="max-w-md text-slate-400 leading-relaxed">
            &quot;CossTMEngine Platform Tara&quot; veya &quot;Kuyruğu İşle&quot; düğmelerini kullanarak açık platform aynalarından bölümleri çekebilirsiniz.
          </p>
          <button
            type="button"
            onClick={handleScanPlatforms}
            disabled={runningPlatformScan}
            className="mt-1 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold inline-flex items-center gap-1.5"
          >
            <Sparkles className="w-3.5 h-3.5" />
            <span>Platformları Şimdi Tara</span>
          </button>
        </div>
      ) : viewMode === "grouped" ? (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {groupedSeries.map((grp) => {
            const seasonNums = Array.from(grp.seasons.keys()).sort((a, b) => a - b);
            const activeSeason =
              selectedSeasons[grp.key] && grp.seasons.has(selectedSeasons[grp.key])
                ? selectedSeasons[grp.key]
                : seasonNums[0];
            const seasonEpisodes = grp.seasons.get(activeSeason) || grp.episodes;

            return (
              <div key={grp.key} className="rounded-2xl glass-card p-4 space-y-3">
                <div className="flex items-start gap-3.5">
                  <div className="w-16 h-24 rounded-xl overflow-hidden border border-white/10 shrink-0 bg-black/75">
                    <StreamPoster src={grp.poster} alt={grp.name} variant={grp.isMovieOnly ? "movie" : "series"} />
                  </div>
                  <div className="min-w-0 flex-1 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <h4 className="text-sm font-bold text-white truncate" title={grp.name}>
                        {grp.name}
                      </h4>
                      <span className="text-[11px] font-mono text-indigo-300 tabular-nums shrink-0">
                        {grp.isMovieOnly ? "Film" : `${seasonNums.length} Sezon · ${grp.episodes.length} Bölüm`}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5 text-xs text-slate-400">
                      <span className="truncate font-medium text-slate-300">
                        {grp.platform || "Dijital Platform"}
                      </span>
                      {grp.originScope && (
                        <span className="px-1.5 py-0.5 rounded bg-white/5 border border-white/10 text-[10px] font-mono text-slate-300">
                          {grp.originScope === "yerli" ? "Yerli" : "Yabancı"}
                        </span>
                      )}
                      {(() => {
                        const badge = getForeignAudioBadgeMeta(grp.episodes[0]?.audio_lang);
                        return (
                          <span className={`px-2 py-0.5 rounded text-[10px] font-mono font-semibold border ${badge.cls}`}>
                            {badge.label}
                          </span>
                        );
                      })()}
                    </div>

                    {!grp.isMovieOnly && seasonNums.length > 0 && (
                      <div className="flex flex-wrap items-center gap-1">
                        {seasonNums.map((sNum) => (
                          <button
                            key={sNum}
                            type="button"
                            onClick={() => setSelectedSeasons((prev) => ({ ...prev, [grp.key]: sNum }))}
                            className={`px-2 py-0.5 rounded-md text-[11px] font-mono transition-colors whitespace-nowrap shrink-0 ${
                              activeSeason === sNum
                                ? "bg-indigo-500 text-white font-bold"
                                : "bg-slate-900/80 text-slate-400 hover:text-white border border-white/10"
                            }`}
                          >
                            {sNum}. Sezon
                          </button>
                        ))}
                      </div>
                    )}

                    <div className="flex flex-wrap gap-1.5 max-h-32 overflow-y-auto pr-1">
                      {seasonEpisodes.map((ep, idx) => (
                        <button
                          key={ep.id}
                          type="button"
                          onClick={() => onPreview(ep)}
                          className="px-2.5 py-1 rounded-lg bg-slate-900/90 hover:bg-indigo-600 text-slate-200 hover:text-white border border-white/10 text-[11px] font-mono transition-colors inline-flex items-center gap-1 whitespace-nowrap tabular-nums"
                          title={`${ep.title} · ${formatAudioLabel(ep.audio_lang)}`}
                        >
                          <Play className="w-2.5 h-2.5 fill-current" />
                          <span>
                            {grp.isMovieOnly
                              ? `İzle (${ep.quality_tier || ep.resolution || "HD"})`
                              : `${ep.episode_number ? `${ep.episode_number}. Bölüm` : `Bölüm ${idx + 1}`}`}
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      ) : viewMode === "grid" ? (
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-4">
          {dedupedFlatStreams.map((s) => (
            <div
              key={s.id}
              onClick={() => onPreview(s)}
              className="group relative rounded-2xl overflow-hidden bg-black/60 border border-white/10 hover:border-indigo-400/50 transition-all cursor-pointer flex flex-col"
            >
              <div className="relative aspect-[2/3] w-full overflow-hidden bg-black/75">
                <StreamPoster
                  src={s.poster_image_url}
                  alt={s.title}
                  variant={s.type === "movie" ? "movie" : "series"}
                  className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500"
                />
                <div className="absolute inset-0 bg-gradient-to-t from-black via-black/30 to-transparent opacity-80" />
                <div className="absolute top-2 left-2 right-2 flex items-center justify-between text-[10px] font-mono">
                  <span className="px-1.5 py-0.5 rounded bg-black/80 text-emerald-400 font-bold">
                    {s.quality_tier || s.resolution || "HD"}
                  </span>
                  {s.episode_number && (
                    <span className="px-1.5 py-0.5 rounded bg-black/80 text-indigo-300 font-bold">
                      {s.season_number ? `S${s.season_number}·` : ""}B{s.episode_number}
                    </span>
                  )}
                </div>
              </div>
              <div className="p-3 flex-1 flex flex-col justify-between">
                <div>
                  <h4 className="text-xs font-bold text-white line-clamp-1" title={s.title}>
                    {s.title}
                  </h4>
                  <div className="flex items-center justify-between gap-1 mt-1">
                    <span className="text-[11px] text-slate-400 line-clamp-1">
                      {s.platform_brand || s.broadcaster || "Platform"}
                    </span>
                    {(() => {
                      const badge = getForeignAudioBadgeMeta(s.audio_lang);
                      return (
                        <span className={`px-1.5 py-0.5 rounded text-[9px] font-mono font-semibold border shrink-0 ${badge.cls}`}>
                          {badge.label}
                        </span>
                      );
                    })()}
                  </div>
                </div>
                <div className="mt-2 pt-2 border-t border-white/5 flex items-center justify-between text-[10px] font-mono text-slate-500">
                  <span className="truncate max-w-[90px]">{s.source || "VOD"}</span>
                  <span className="text-indigo-400 font-medium">İzle</span>
                </div>
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="rounded-2xl border border-white/12 overflow-hidden bg-black/55">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs border-collapse">
              <thead>
                <tr className="border-b border-white/10 text-slate-400 font-mono text-[11px] uppercase bg-black/70">
                  <th className="py-3 px-4">Dizi / Bölüm</th>
                  <th className="py-3 px-3">Platform</th>
                  <th className="py-3 px-3">Ses / Dil</th>
                  <th className="py-3 px-3">Bölüm</th>
                  <th className="py-3 px-3">Kalite</th>
                  <th className="py-3 px-4 text-right">Oynat</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/5">
                {streams.map((s) => (
                  <tr key={s.id} className="hover:bg-white/[0.03] transition-colors">
                    <td className="py-3 px-4 max-w-md">
                      <div className="font-semibold text-white truncate" title={s.title}>
                        {s.title}
                      </div>
                      <div className="text-[11px] font-mono text-slate-500 truncate max-w-sm">
                        {s.stream_url}
                      </div>
                    </td>
                    <td className="py-3 px-3 whitespace-nowrap text-indigo-300 font-medium">
                      {s.platform_brand || s.broadcaster || s.source || "Platform"}
                    </td>
                    <td className="py-3 px-3 whitespace-nowrap text-emerald-300">
                      {formatAudioLabel(s.audio_lang)}
                    </td>
                    <td className="py-3 px-3 font-mono text-slate-300 whitespace-nowrap tabular-nums">
                      {s.episode_number ? `${s.season_number ? `S${s.season_number} ` : ""}B${s.episode_number}` : "-"}
                    </td>
                    <td className="py-3 px-3 font-mono text-blue-300 whitespace-nowrap">
                      {s.quality_tier || s.resolution || "HD"}
                    </td>
                    <td className="py-3 px-4 text-right whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => onPreview(s)}
                        className="px-3 py-1.5 rounded-lg bg-indigo-500/20 hover:bg-indigo-500 text-indigo-300 hover:text-white font-bold inline-flex items-center gap-1.5 transition-all text-xs"
                      >
                        <Play className="w-3.5 h-3.5 fill-current" />
                        <span>İzle</span>
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {!loading && totalCount > streams.length && (
        <div className="flex justify-center pt-2">
          <button
            type="button"
            onClick={handleLoadMore}
            disabled={loadingMore}
            className="px-5 py-2.5 rounded-xl bg-slate-900/90 hover:bg-slate-800 text-slate-200 border border-white/10 text-xs font-semibold inline-flex items-center gap-2 disabled:opacity-50"
          >
            {loadingMore ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
            <span>
              Daha Fazla Yükle ({streams.length.toLocaleString("tr-TR")} / {totalCount.toLocaleString("tr-TR")})
            </span>
          </button>
        </div>
      )}

      {cookieModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-4">
          <div className="w-full max-w-2xl rounded-2xl bg-black/85 backdrop-blur-2xl border border-white/15 shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
            <div className="flex items-center justify-between px-5 py-4 border-b border-white/10">
              <div className="flex items-center gap-2.5">
                <KeyRound className="w-4 h-4 text-amber-400" />
                <h3 className="text-sm font-bold text-white">Platform Çerez Kasası (Netflix, TOD, D-Smart, TV+)</h3>
              </div>
              <button
                type="button"
                onClick={() => setCookieModalOpen(false)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-4 overflow-y-auto">
              <p className="text-xs text-slate-400 leading-relaxed">
                Ücretli platform hesap çerezlerinizi (Netscape veya Cookie-Editor JSON) yapıştırın. TV-Bro ve kazıma motoru bu oturumları otomatik kullanır.
              </p>
              <textarea
                value={cookieInput}
                onChange={(e) => setCookieInput(e.target.value)}
                rows={5}
                placeholder="# Netscape veya JSON çerez dizisini yapıştırın..."
                className="w-full rounded-xl border border-white/15 bg-black/65 p-3 text-xs font-mono text-slate-200 placeholder-slate-500 outline-none focus:border-amber-400/50"
              />
              <div className="flex items-center justify-between">
                <span className="text-xs font-mono text-slate-400">
                  {cookieSummary.domains.length} alan adı · {cookieSummary.totalCookies} çerez
                </span>
                <div className="flex items-center gap-2">
                  {cookieSummary.totalCookies > 0 && (
                    <button
                      type="button"
                      onClick={() => handleDeleteCookies("all")}
                      className="px-3 py-2 rounded-xl border border-rose-500/30 bg-rose-500/10 text-rose-300 text-xs font-medium"
                    >
                      Temizle
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={handleImportCookies}
                    disabled={savingCookies || !cookieInput.trim()}
                    className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-slate-950 font-bold text-xs inline-flex items-center gap-1.5 disabled:opacity-50"
                  >
                    {savingCookies ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CheckCircle2 className="w-3.5 h-3.5" />}
                    <span>Kasaya Kaydet</span>
                  </button>
                </div>
              </div>
              {cookieSummary.domains.length > 0 && (
                <div className="rounded-xl border border-white/10 overflow-hidden bg-black/55">
                  <table className="w-full text-left text-xs">
                    <tbody>
                      {cookieSummary.domains.map((d) => (
                        <tr key={d.domain} className="border-b border-white/5 last:border-0">
                          <td className="py-2 px-3 font-mono text-slate-200">{d.domain}</td>
                          <td className="py-2 px-3 font-mono text-emerald-400">{d.cookieCount}</td>
                          <td className="py-2 px-3 text-right">
                            <button
                              type="button"
                              onClick={() => handleDeleteCookies(d.domain)}
                              className="text-rose-400 hover:text-rose-300 p-1"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
