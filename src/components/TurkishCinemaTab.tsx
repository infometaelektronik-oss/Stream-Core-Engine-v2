import React, { useEffect, useMemo, useState } from "react";
import {
  Clapperboard,
  Film,
  Sparkles,
  Loader2,
  Search,
  Play,
  CheckCircle2,
  ShieldAlert,
  LayoutGrid,
  List,
  Layers,
  RefreshCw,
  ImagePlus,
  Calendar,
} from "lucide-react";
import { api, type StreamItem } from "../lib/api-client";
import { StreamPoster } from "./StreamPoster";

interface Props {
  onPreview: (stream: StreamItem) => void;
  showToast: (msg: string, type?: "ok" | "err") => void;
}

const KNOWN_FRANCHISES: Array<{ match: RegExp; name: string }> = [
  { match: /\bsiccin\b/i, name: "Siccin Serisi" },
  { match: /\brecep\s+[iıİI]vedik\b/i, name: "Recep İvedik Serisi" },
  { match: /\bkolpa[cç]ino\b/i, name: "Kolpaçino Serisi" },
  { match: /\b[cç]akallarla\s+dans\b/i, name: "Çakallarla Dans Serisi" },
  { match: /\bdabbe\b/i, name: "Dabbe Serisi" },
  { match: /\borganize\s+[iıİI][sş]ler\b/i, name: "Organize İşler Serisi" },
  { match: /\bvizontele\b/i, name: "Vizontele Serisi" },
  { match: /\bkutsal\s+damacana\b/i, name: "Kutsal Damacana Serisi" },
  { match: /\beyvah\s+eyvah\b/i, name: "Eyvah Eyvah Serisi" },
  { match: /\bd[üu][ğg][üu]n\s+dernek\b/i, name: "Düğün Dernek Serisi" },
  { match: /\bhababam\s+s[ıi]n[ıi]f[ıi]\b/i, name: "Hababam Sınıfı Serisi" },
  { match: /\bg\.?o\.?r\.?a\b|\ba\.?r\.?o\.?g\b|\barif\s*v\s*216\b/i, name: "G.O.R.A. / A.R.O.G. Evreni" },
  { match: /\bölümlü\s+dünya\b|\bolumlu\s+dunya\b/i, name: "Ölümlü Dünya Serisi" },
  { match: /\bdeliha\b/i, name: "Deliha Serisi" },
  { match: /\bmucize\b/i, name: "Mucize Serisi" },
  { match: /\bda[ğg]\b/i, name: "Dağ Serisi" },
];

function getMovieDedupKey(s: StreamItem): string {
  const norm = (s.title || "")
    .toLowerCase()
    .replace(/\(\s*(?:19|20)\d{2}\s*\)/g, "")
    .replace(/\b(?:full hd|1080p|720p|türkçe dublaj|türkçe altyazılı|izle|tek parça)\b/gi, "")
    .replace(/[^a-z0-9çğıöşü]+/g, "");
  return `${norm}_${s.release_year || ""}`;
}

function getMovieFranchiseName(title: string): string | null {
  for (const f of KNOWN_FRANCHISES) {
    if (f.match.test(title)) return f.name;
  }
  return null;
}

export function TurkishCinemaTab({ onPreview, showToast }: Props) {
  const [subTab, setSubTab] = useState<"yesilcam" | "turk_sinema">("turk_sinema");
  const [streams, setStreams] = useState<StreamItem[]>([]);
  const [totalCount, setTotalCount] = useState<number>(0);
  const [loadingMore, setLoadingMore] = useState(false);
  const [overview, setOverview] = useState<any | null>(null);
  const [loading, setLoading] = useState(true);
  const [qualityFilter, setQualityFilter] = useState<string>("all");
  const [yearFilter, setYearFilter] = useState<string>("all");
  const [sortOrder, setSortOrder] = useState<"quality" | "year_desc" | "year_asc">("year_desc");
  const [q, setQ] = useState("");
  const [viewMode, setViewMode] = useState<"grouped" | "grid" | "table">("grouped");
  const [runningScan, setRunningScan] = useState(false);
  const [resolvingPosters, setResolvingPosters] = useState(false);
  const [autoSwitched, setAutoSwitched] = useState(false);

  const eraYears = useMemo(() => {
    const years: number[] = [];
    if (subTab === "turk_sinema") {
      for (let y = 2026; y >= 1991; y--) years.push(y);
    } else {
      for (let y = 1990; y >= 1950; y--) years.push(y);
    }
    return years;
  }, [subTab]);

  const loadCinemaData = async (forceRefresh = false, overrideSubTab?: "yesilcam" | "turk_sinema") => {
    const activeTab = overrideSubTab || subTab;
    if (streams.length === 0) setLoading(true);
    const parsedYear = yearFilter !== "all" ? parseInt(yearFilter, 10) : undefined;
    try {
      const [ovData, strData] = await Promise.all([
        api.getVodOverview(forceRefresh),
        api.listVodStreams({
          type: "movie",
          cinemaGroup: activeTab,
          quality: qualityFilter !== "all" ? qualityFilter : undefined,
          releaseYear: parsedYear && Number.isFinite(parsedYear) ? parsedYear : undefined,
          sort: sortOrder,
          q: q || undefined,
          limit: 1500,
          offset: 0,
          forceRefresh,
        }),
      ]);
      setOverview(ovData);
      if (
        !autoSwitched &&
        !overrideSubTab &&
        activeTab === "yesilcam" &&
        (ovData?.totalYesilcam ?? 0) === 0 &&
        (ovData?.totalTurkSinema ?? 0) > 0
      ) {
        setAutoSwitched(true);
        setSubTab("turk_sinema");
        const nextStr = await api.listVodStreams({
          type: "movie",
          cinemaGroup: "turk_sinema",
          quality: qualityFilter !== "all" ? qualityFilter : undefined,
          sort: sortOrder,
          q: q || undefined,
          limit: 1500,
          offset: 0,
          forceRefresh,
        });
        const nextLoaded = nextStr.streams || [];
        setStreams(nextLoaded);
        setTotalCount(nextStr.total ?? nextLoaded.length);
        return;
      }
      const loaded = strData.streams || [];
      setStreams(loaded);
      setTotalCount(strData.total ?? loaded.length);
    } catch (err: any) {
      showToast(err.message, "err");
    } finally {
      setLoading(false);
    }
  };

  const handleScanTurkishCinema = async () => {
    setRunningScan(true);
    try {
      const crawlRes = await api.runTurkishMediaCrawler(3);
      const workerRes = await api.runVodWorker(16).catch(() => null);
      showToast(
        `Türk Sineması & Yeşilçam tarandı: ${crawlRes.result?.itemsDiscovered || 0} içerik keşfedildi, ${
          (crawlRes.result?.streamsAdded || 0) + (workerRes?.result?.streamsFound || 0)
        } akış eklendi.`,
        "ok"
      );
      await loadCinemaData(true);
    } catch (err: any) {
      showToast(err.message || "Türk Sineması taraması başlatılamadı", "err");
    } finally {
      setRunningScan(false);
    }
  };

  const handleResolvePosters = async () => {
    setResolvingPosters(true);
    try {
      const res = await api.resolveVodPosters(150);
      showToast(
        `Afişler güncellendi: ${res.checked} film kontrol edildi, ${res.resolved} özgün poster eşlendi.`,
        "ok"
      );
      await loadCinemaData(true);
    } catch (err: any) {
      showToast(err.message || "Poster çözümleme hatası", "err");
    } finally {
      setResolvingPosters(false);
    }
  };

  const handleLoadMore = async () => {
    if (loadingMore || streams.length >= totalCount) return;
    setLoadingMore(true);
    const parsedYear = yearFilter !== "all" ? parseInt(yearFilter, 10) : undefined;
    try {
      const res = await api.listVodStreams({
        type: "movie",
        cinemaGroup: subTab,
        quality: qualityFilter !== "all" ? qualityFilter : undefined,
        releaseYear: parsedYear && Number.isFinite(parsedYear) ? parsedYear : undefined,
        sort: sortOrder,
        q: q || undefined,
        limit: 1500,
        offset: streams.length,
      });
      const next = res.streams || [];
      setStreams((prev) => {
        const seen = new Set(prev.map((item) => item.id));
        const merged = [...prev];
        for (const item of next) {
          if (!seen.has(item.id)) {
            seen.add(item.id);
            merged.push(item);
          }
        }
        return merged;
      });
      if (typeof res.total === "number") setTotalCount(res.total);
    } catch (err: any) {
      showToast(err.message, "err");
    } finally {
      setLoadingMore(false);
    }
  };

  useEffect(() => {
    if (!q.trim()) {
      void loadCinemaData();
      return;
    }
    const timer = setTimeout(() => {
      void loadCinemaData();
    }, 140);
    return () => clearTimeout(timer);
  }, [subTab, qualityFilter, yearFilter, sortOrder, q]);

  const { dedupedMovies, franchiseGroups, standaloneMovies } = useMemo(() => {
    const seen = new Set<string>();
    const deduped: StreamItem[] = [];
    for (const s of streams) {
      const k = getMovieDedupKey(s);
      if (!seen.has(k)) {
        seen.add(k);
        deduped.push(s);
      }
    }

    const franchiseMap = new Map<
      string,
      { key: string; name: string; poster: string | null; items: StreamItem[] }
    >();
    const standalone: StreamItem[] = [];

    for (const s of deduped) {
      const franchise = getMovieFranchiseName(s.title);
      if (franchise) {
        const key = franchise.toLowerCase();
        if (!franchiseMap.has(key)) {
          franchiseMap.set(key, {
            key,
            name: franchise,
            poster: s.poster_image_url || null,
            items: [],
          });
        }
        const g = franchiseMap.get(key)!;
        if (!g.poster && s.poster_image_url) g.poster = s.poster_image_url;
        g.items.push(s);
      } else {
        standalone.push(s);
      }
    }

    const multiFranchises: Array<{ key: string; name: string; poster: string | null; items: StreamItem[] }> = [];
    for (const g of franchiseMap.values()) {
      if (g.items.length >= 2) {
        g.items.sort((a, b) => (a.release_year || 9999) - (b.release_year || 9999) || a.title.localeCompare(b.title, "tr"));
        multiFranchises.push(g);
      } else {
        standalone.push(...g.items);
      }
    }
    multiFranchises.sort((a, b) => b.items.length - a.items.length || a.name.localeCompare(b.name, "tr"));

    return {
      dedupedMovies: deduped,
      franchiseGroups: multiFranchises,
      standaloneMovies: standalone,
    };
  }, [streams]);

  const availableQuickYears = useMemo(() => {
    const counts = new Map<number, number>();
    for (const s of dedupedMovies) {
      if (s.release_year) {
        counts.set(s.release_year, (counts.get(s.release_year) || 0) + 1);
      }
    }
    return Array.from(counts.keys()).sort((a, b) => b - a);
  }, [dedupedMovies]);

  return (
    <div className="space-y-6">
      {/* Top Turkish Cinema KPI Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="p-4 rounded-2xl glass-card">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Toplam Türk Sineması</span>
            <div className="w-7 h-7 rounded-lg bg-blue-500/15 border border-blue-400/25 flex items-center justify-center text-blue-300">
              <Clapperboard className="w-3.5 h-3.5" />
            </div>
          </div>
          <div className="text-2xl font-black text-white mt-2 font-mono tabular-nums">
            {(overview?.totalTurkishCinema ?? dedupedMovies.length).toLocaleString("tr-TR")}
          </div>
          <div className="text-[11px] text-blue-300/85 mt-1 font-mono">
            Doğrulanmış Yerli Arşiv
          </div>
        </div>

        <div className="p-4 rounded-2xl glass-card">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Yeşilçam Filmleri</span>
            <div className="w-7 h-7 rounded-lg bg-amber-500/15 border border-amber-400/25 flex items-center justify-center text-amber-300">
              <Film className="w-3.5 h-3.5" />
            </div>
          </div>
          <div className="text-2xl font-black text-white mt-2 font-mono tabular-nums">
            {(overview?.totalYesilcam ?? (subTab === "yesilcam" ? dedupedMovies.length : 0)).toLocaleString("tr-TR")}
          </div>
          <div className="text-[11px] text-amber-300/85 mt-1 font-mono">
            1950–1990 Klasik Arşiv
          </div>
        </div>

        <div className="p-4 rounded-2xl glass-card">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Türk Sinema Filmleri</span>
            <div className="w-7 h-7 rounded-lg bg-indigo-500/15 border border-indigo-400/25 flex items-center justify-center text-indigo-300">
              <Film className="w-3.5 h-3.5" />
            </div>
          </div>
          <div className="text-2xl font-black text-white mt-2 font-mono tabular-nums">
            {(overview?.totalTurkSinema ?? (subTab === "turk_sinema" ? dedupedMovies.length : 0)).toLocaleString("tr-TR")}
          </div>
          <div className="text-[11px] text-indigo-300/85 mt-1 font-mono">
            1991–2026 Güncel Yerli Sinema
          </div>
        </div>

        <div className="p-4 rounded-2xl glass-card">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Full HD (1080p)</span>
            <div className="w-7 h-7 rounded-lg bg-violet-500/15 border border-violet-400/25 flex items-center justify-center text-violet-300">
              <Sparkles className="w-3.5 h-3.5" />
            </div>
          </div>
          <div className="text-2xl font-black text-white mt-2 font-mono tabular-nums">
            {(overview?.totalTurkishCinemaFhd ?? dedupedMovies.filter((s) => s.quality_tier === "1080P" || s.quality_tier === "FHD").length).toLocaleString("tr-TR")}
          </div>
          <div className="text-[11px] text-violet-300/85 mt-1 font-mono">
            Restore Edilmiş MP4/HLS Akış
          </div>
        </div>
      </div>

      {/* Banner */}
      <div className="p-4 rounded-2xl glass-panel flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-amber-500/25 to-indigo-500/20 border border-amber-400/35 flex items-center justify-center text-amber-300 shrink-0">
            <Clapperboard className="w-5 h-5" />
          </div>
          <div>
            <h3 className="text-sm font-bold text-white flex items-center gap-2">
              <span>Türk Sineması Arşivi</span>
              <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-300 border border-amber-500/30 font-semibold">
                {subTab === "yesilcam" ? "Yeşilçam (1950–1990)" : "Güncel Türk Sineması (1991–2026)"}
              </span>
            </h3>
            <p className="text-xs text-slate-400">
              Yeşilçam klasikleri (1950–1990) ile güncel Türk sinema filmlerini (1991–2026) yıl yıl ayrıştırılmış ve film serileri gruplanmış olarak izleyin.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleScanTurkishCinema}
            disabled={runningScan}
            className="px-3.5 py-2 rounded-xl bg-gradient-to-r from-amber-500 to-orange-500 hover:from-amber-400 hover:to-orange-400 text-slate-950 font-bold text-xs inline-flex items-center gap-2 transition-all disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            {runningScan ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
            <span>{runningScan ? "Arşiv Taranıyor…" : "Yeşilçam & Türk Sineması Tara"}</span>
          </button>

          <button
            type="button"
            onClick={handleResolvePosters}
            disabled={resolvingPosters}
            className="px-3.5 py-2 rounded-xl border border-indigo-400/30 bg-indigo-500/15 hover:bg-indigo-500/25 text-indigo-200 text-xs font-bold inline-flex items-center gap-1.5 transition-all disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            {resolvingPosters ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ImagePlus className="w-3.5 h-3.5" />}
            <span>{resolvingPosters ? "Afişler Çözülüyor…" : "Posterleri Çöz"}</span>
          </button>

          <button
            onClick={() => loadCinemaData(true)}
            className="px-3.5 py-2 rounded-xl bg-slate-900/75 hover:bg-indigo-950/60 text-slate-200 border border-indigo-400/25 text-xs font-semibold inline-flex items-center gap-2 transition-all active:scale-[0.98] whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin text-blue-400" : ""}`} />
            <span>Yenile</span>
          </button>
        </div>
      </div>

      {/* Sub-Tabs + Search + Quality + Year-by-Year Filter + View Switcher */}
      <div className="space-y-2.5 p-3 rounded-2xl glass-panel">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex rounded-xl bg-black/60 p-0.5 border border-white/12 text-xs">
              <button
                type="button"
                onClick={() => {
                  setSubTab("yesilcam");
                  setYearFilter("all");
                }}
                className={`px-3.5 py-1.5 rounded-lg font-medium transition-colors flex items-center gap-1.5 ${
                  subTab === "yesilcam" ? "bg-amber-500/20 text-amber-300 font-bold border border-amber-500/30" : "text-slate-400 hover:text-white"
                }`}
              >
                <Film className="w-3.5 h-3.5 text-amber-400" />
                <span>Yeşilçam Filmleri ({overview?.totalYesilcam ?? (subTab === "yesilcam" ? dedupedMovies.length : 0)})</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setSubTab("turk_sinema");
                  setYearFilter("all");
                }}
                className={`px-3.5 py-1.5 rounded-lg font-medium transition-colors flex items-center gap-1.5 ${
                  subTab === "turk_sinema" ? "bg-indigo-600/80 text-white font-bold border border-indigo-400/35" : "text-slate-400 hover:text-white"
                }`}
              >
                <Clapperboard className="w-3.5 h-3.5 text-blue-300" />
                <span>Türk Sinema Filmleri ({overview?.totalTurkSinema ?? (subTab === "turk_sinema" ? dedupedMovies.length : 0)})</span>
              </button>
            </div>

            <select
              aria-label="Yıl filtresi"
              value={yearFilter}
              onChange={(e) => setYearFilter(e.target.value)}
              className="rounded-xl border border-white/15 bg-black/65 backdrop-blur-md px-3 py-1.5 text-xs text-slate-200 outline-none font-mono focus:border-amber-400/60"
            >
              <option value="all">{subTab === "yesilcam" ? "Tüm Yıllar (1950–1990)" : "Tüm Yıllar (1991–2026)"}</option>
              {eraYears.map((yr) => (
                <option key={yr} value={String(yr)}>
                  {yr}
                </option>
              ))}
            </select>

            <select
              aria-label="Kalite filtresi"
              value={qualityFilter}
              onChange={(e) => setQualityFilter(e.target.value)}
              className="rounded-xl border border-white/15 bg-black/65 backdrop-blur-md px-3 py-1.5 text-xs text-slate-200 outline-none font-mono focus:border-emerald-500/50"
            >
              <option value="all">Tüm Kaliteler</option>
              <option value="1080P">1080P Full HD</option>
              <option value="720P">720P HD</option>
              <option value="480P">480P SD</option>
            </select>

            <select
              aria-label="Yıl sıralaması"
              value={sortOrder}
              onChange={(e) => setSortOrder(e.target.value as any)}
              className="rounded-xl border border-white/15 bg-black/65 backdrop-blur-md px-3 py-1.5 text-xs text-slate-200 outline-none font-mono focus:border-indigo-400/50"
            >
              <option value="year_desc">Yıl: Yeni → Eski</option>
              <option value="year_asc">Yıl: Eski → Yeni</option>
              <option value="quality">Kalite Öncelikli</option>
            </select>
          </div>

          <div className="flex items-center gap-2">
            <div className="relative">
              <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                placeholder="Film veya seri ara (ör. Siccin)…"
                value={q}
                onChange={(e) => setQ(e.target.value)}
                className="rounded-xl border border-white/15 bg-black/65 backdrop-blur-md pl-8 pr-3 py-1.5 text-xs text-slate-100 placeholder-slate-500 outline-none focus:border-emerald-500/50 w-52 sm:w-64"
              />
            </div>

            <div className="inline-flex rounded-xl bg-black/60 p-0.5 border border-white/12 text-xs">
              <button
                type="button"
                onClick={() => setViewMode("grouped")}
                className={`px-2.5 py-1 rounded-lg font-medium transition-colors inline-flex items-center gap-1 whitespace-nowrap ${
                  viewMode === "grouped" ? "bg-indigo-600/80 text-white font-bold" : "text-slate-400 hover:text-white"
                }`}
                title="Film Serileri & Grupları"
              >
                <Layers className="w-3.5 h-3.5" />
                <span>Seriler</span>
              </button>
              <button
                type="button"
                onClick={() => setViewMode("grid")}
                className={`p-1.5 rounded-lg transition-colors ${
                  viewMode === "grid" ? "bg-white/10 text-white" : "text-slate-400 hover:text-white"
                }`}
                title="Afiş Izgara Görünümü"
              >
                <LayoutGrid className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setViewMode("table")}
                className={`p-1.5 rounded-lg transition-colors ${
                  viewMode === "table" ? "bg-white/10 text-white" : "text-slate-400 hover:text-white"
                }`}
                title="Liste Tablo Görünümü"
              >
                <List className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        </div>

        {/* Year-by-Year Quick Pills */}
        {(availableQuickYears.length > 0 || yearFilter !== "all") && (
          <div className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-white/5 text-[11px]">
            <span className="font-mono text-slate-400 mr-1 inline-flex items-center gap-1">
              <Calendar className="w-3 h-3 text-amber-400" />
              Yıl Seçimi:
            </span>
            <button
              type="button"
              onClick={() => setYearFilter("all")}
              className={`px-2 py-0.5 rounded-md font-mono font-semibold border transition-colors ${
                yearFilter === "all"
                  ? "bg-amber-500 text-slate-950 border-amber-400"
                  : "bg-slate-900/80 text-slate-400 hover:text-white border-white/10"
              }`}
            >
              Tümü
            </button>
            {(yearFilter !== "all" && !availableQuickYears.includes(Number(yearFilter))
              ? [Number(yearFilter), ...availableQuickYears]
              : availableQuickYears
            )
              .slice(0, 22)
              .map((yr) => (
                <button
                  key={yr}
                  type="button"
                  onClick={() => setYearFilter(String(yr))}
                  className={`px-2 py-0.5 rounded-md font-mono transition-colors tabular-nums border ${
                    yearFilter === String(yr)
                      ? "bg-indigo-600 text-white font-bold border-indigo-400"
                      : "bg-slate-900/70 text-slate-400 hover:text-white border-white/10"
                  }`}
                >
                  {yr}
                </button>
              ))}
          </div>
        )}
      </div>

      {/* Content Area */}
      {loading ? (
        <div className="py-24 text-center text-slate-500 text-xs flex flex-col items-center justify-center gap-3">
          <Loader2 className="w-8 h-8 animate-spin text-amber-400" />
          <span className="font-medium text-slate-300">Türk Sineması arşivi yükleniyor…</span>
        </div>
      ) : dedupedMovies.length === 0 ? (
        <div className="py-20 text-center text-slate-500 text-xs flex flex-col items-center justify-center gap-3 rounded-2xl border border-white/10 bg-black/55 backdrop-blur-md p-8">
          <Clapperboard className="w-12 h-12 text-slate-600 mb-1" />
          <span className="text-sm font-semibold text-slate-300">Bu Kriterde Film Bulunamadı</span>
          <p className="text-slate-400 max-w-sm text-xs leading-relaxed">
            Yıl veya kalite filtresini temizleyip tekrar deneyebilirsiniz.
          </p>
        </div>
      ) : viewMode === "grouped" ? (
        <div className="space-y-6">
          {franchiseGroups.length > 0 && (
            <div className="space-y-3">
              <div className="flex items-center justify-between text-xs text-slate-400 px-1">
                <span className="font-semibold text-slate-200">
                  Film Serileri ({franchiseGroups.length} Seri)
                </span>
              </div>
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                {franchiseGroups.map((grp) => (
                  <div key={grp.key} className="rounded-2xl glass-card p-4 space-y-3">
                    <div className="flex items-start gap-3.5">
                      <div className="w-16 h-24 rounded-xl overflow-hidden border border-white/10 shrink-0 bg-black/75">
                        <StreamPoster src={grp.poster} alt={grp.name} variant="movie" />
                      </div>
                      <div className="min-w-0 flex-1 space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <h4 className="text-sm font-bold text-white truncate" title={grp.name}>
                            {grp.name}
                          </h4>
                          <span className="text-[11px] font-mono text-amber-300 tabular-nums shrink-0">
                            {grp.items.length} Film
                          </span>
                        </div>
                        <div className="flex flex-wrap gap-1.5 max-h-36 overflow-y-auto pr-1">
                          {grp.items.map((item) => (
                            <button
                              key={item.id}
                              type="button"
                              onClick={() => onPreview(item)}
                              className="px-2.5 py-1 rounded-lg bg-slate-900/90 hover:bg-amber-500 text-slate-200 hover:text-slate-950 border border-white/10 text-[11px] font-mono transition-colors inline-flex items-center gap-1 whitespace-nowrap"
                              title={item.title}
                            >
                              <Play className="w-2.5 h-2.5 fill-current" />
                              <span>
                                {item.title}
                                {item.release_year ? ` (${item.release_year})` : ""}
                              </span>
                            </button>
                          ))}
                        </div>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {standaloneMovies.length > 0 && (
            <div className="space-y-3">
              <div className="flex items-center justify-between text-xs text-slate-400 px-1">
                <span className="font-semibold text-slate-200">
                  {yearFilter !== "all" ? `${yearFilter} Yılı Filmleri` : "Tekil Filmler"} · {standaloneMovies.length} Film
                </span>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-4">
                {standaloneMovies.map((s) => (
                  <div
                    key={s.id}
                    onClick={() => onPreview(s)}
                    className="group relative rounded-2xl overflow-hidden bg-black/60 backdrop-blur-md border border-white/10 hover:border-amber-500/40 transition-all duration-300 hover:shadow-xl hover:shadow-amber-950/25 cursor-pointer flex flex-col"
                  >
                    <div className="relative aspect-[2/3] w-full overflow-hidden bg-black/75">
                      <StreamPoster
                        src={s.poster_image_url}
                        alt={s.title}
                        variant="movie"
                        className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500 ease-out"
                      />
                      <div className="absolute inset-0 bg-gradient-to-t from-black via-black/30 to-transparent opacity-80 group-hover:opacity-60 transition-opacity" />
                      <div className="absolute top-2 left-2 right-2 flex items-center justify-between gap-1">
                        <span className="px-2 py-0.5 rounded-md text-[10px] font-mono font-bold bg-black/75 backdrop-blur border border-white/10 text-emerald-400">
                          {s.resolution && s.resolution !== "unknown" && s.resolution !== "auto"
                            ? s.resolution.toUpperCase()
                            : s.quality_tier || "HD"}
                        </span>
                        {s.release_year && (
                          <span className="px-1.5 py-0.5 rounded-md text-[10px] font-mono font-bold bg-slate-950/85 text-amber-200 border border-amber-400/30">
                            {s.release_year}
                          </span>
                        )}
                      </div>
                    </div>
                    <div className="p-3 flex-1 flex flex-col justify-between">
                      <div>
                        <h4 className="text-xs font-bold text-white line-clamp-1 group-hover:text-amber-300 transition-colors" title={s.title}>
                          {s.title}
                        </h4>
                        <p className="text-[11px] text-slate-400 line-clamp-1 mt-0.5">
                          {[
                            s.category || (subTab === "yesilcam" ? "Yeşilçam Klasiği" : "Türk Sineması"),
                            "Yerli",
                            s.release_year || null,
                          ]
                            .filter(Boolean)
                            .join(" · ")}
                        </p>
                      </div>
                      <div className="mt-2.5 pt-2 border-t border-white/5 flex items-center justify-between text-[10px] font-mono text-slate-500">
                        <span className="truncate max-w-[90px]">{s.source || "Yerli Sinema"}</span>
                        <span className="text-amber-400/90 font-medium group-hover:underline">Hemen İzle</span>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      ) : viewMode === "grid" ? (
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-4">
          {dedupedMovies.map((s) => (
            <div
              key={s.id}
              onClick={() => onPreview(s)}
              className="group relative rounded-2xl overflow-hidden bg-black/60 backdrop-blur-md border border-white/10 hover:border-amber-500/40 transition-all duration-300 hover:shadow-xl hover:shadow-amber-950/25 cursor-pointer flex flex-col"
            >
              <div className="relative aspect-[2/3] w-full overflow-hidden bg-black/75">
                <StreamPoster
                  src={s.poster_image_url}
                  alt={s.title}
                  variant="movie"
                  className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500 ease-out"
                />
                <div className="absolute inset-0 bg-gradient-to-t from-black via-black/30 to-transparent opacity-80 group-hover:opacity-60 transition-opacity" />

                <div className="absolute top-2 left-2 right-2 flex items-center justify-between gap-1">
                  <div className="flex items-center gap-1.5">
                    <span className="px-2 py-0.5 rounded-md text-[10px] font-mono font-bold bg-black/75 backdrop-blur border border-white/10 text-emerald-400">
                      {s.resolution && s.resolution !== "unknown" && s.resolution !== "auto"
                        ? s.resolution.toUpperCase()
                        : s.quality_tier || "HD"}
                    </span>
                    <span
                      className={`px-1.5 py-0.5 rounded-md text-[9px] font-mono font-bold border ${
                        subTab === "yesilcam"
                          ? "bg-amber-500/20 text-amber-300 border-amber-500/30"
                          : "bg-indigo-500/20 text-indigo-300 border-indigo-400/30"
                      }`}
                    >
                      {subTab === "yesilcam" ? "YEŞİLÇAM" : "GÜNCEL"}
                    </span>
                  </div>
                  {s.release_year && (
                    <span className="px-1.5 py-0.5 rounded-md text-[10px] font-mono font-bold bg-slate-950/85 text-amber-200 border border-amber-400/30">
                      {s.release_year}
                    </span>
                  )}
                </div>

                <div className="absolute inset-0 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity duration-300 pointer-events-none">
                  <div className="w-12 h-12 rounded-full bg-amber-400 text-slate-950 flex items-center justify-center shadow-lg shadow-amber-500/50 scale-75 group-hover:scale-100 transition-transform duration-300">
                    <Play className="w-5 h-5 fill-current ml-0.5" />
                  </div>
                </div>
              </div>

              <div className="p-3 flex-1 flex flex-col justify-between">
                <div>
                  <h4 className="text-xs font-bold text-white line-clamp-1 group-hover:text-amber-300 transition-colors" title={s.title}>
                    {s.title}
                  </h4>
                  <p className="text-[11px] text-slate-400 line-clamp-1 mt-0.5">
                    {[
                      s.category || (subTab === "yesilcam" ? "Yeşilçam Klasiği" : "Türk Sineması"),
                      "Yerli",
                      s.release_year || null,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </p>
                </div>

                <div className="mt-2.5 pt-2 border-t border-white/5 flex items-center justify-between text-[10px] font-mono text-slate-500">
                  <span className="truncate max-w-[90px]">{s.source || "Yerli Sinema Motoru"}</span>
                  <span className="text-amber-400/90 font-medium group-hover:underline">Hemen İzle</span>
                </div>
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="rounded-2xl border border-white/12 overflow-hidden bg-black/55 backdrop-blur-md shadow-md">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs border-collapse">
              <thead>
                <tr className="border-b border-white/10 text-slate-400 font-mono text-[11px] uppercase tracking-wider bg-black/70">
                  <th className="py-3 px-4">Başlık &amp; Afiş</th>
                  <th className="py-3 px-3">Dönem</th>
                  <th className="py-3 px-3">Yıl</th>
                  <th className="py-3 px-3">Kategori</th>
                  <th className="py-3 px-3">Kalite</th>
                  <th className="py-3 px-3">Kaynak</th>
                  <th className="py-3 px-3">Durum</th>
                  <th className="py-3 px-4 text-right">Oynat</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/5">
                {dedupedMovies.map((s) => (
                  <tr key={s.id} className="hover:bg-white/[0.03] transition-colors">
                    <td className="py-3 px-4">
                      <div className="flex items-center gap-3 max-w-md">
                        <div className="w-8 h-12 rounded-md overflow-hidden bg-slate-950 shrink-0 border border-white/10">
                          <StreamPoster src={s.poster_image_url} alt={s.title} variant="movie" />
                        </div>
                        <div className="min-w-0">
                          <div className="font-semibold text-slate-100 truncate" title={s.title}>
                            {s.title}
                          </div>
                          <div className="text-slate-500 font-mono text-[11px] truncate max-w-sm">
                            {s.stream_url}
                          </div>
                        </div>
                      </div>
                    </td>
                    <td className="py-3 px-3 whitespace-nowrap">
                      <span
                        className={`px-2 py-0.5 rounded text-[10px] font-mono font-bold border ${
                          subTab === "yesilcam"
                            ? "bg-amber-500/10 text-amber-300 border-amber-500/20"
                            : "bg-indigo-500/10 text-indigo-300 border-indigo-400/25"
                        }`}
                      >
                        {subTab === "yesilcam" ? "YEŞİLÇAM" : "TÜRK SİNEMASI"}
                      </span>
                    </td>
                    <td className="py-3 px-3 font-mono text-amber-300 whitespace-nowrap">
                      {s.release_year || "-"}
                    </td>
                    <td className="py-3 px-3 text-slate-300 font-medium whitespace-nowrap">
                      {s.category || "Sinema"}
                    </td>
                    <td className="py-3 px-3 font-mono text-emerald-400 whitespace-nowrap">
                      {s.resolution && s.resolution !== "unknown" && s.resolution !== "auto"
                        ? s.resolution.toUpperCase()
                        : s.quality_tier || "HD"}
                    </td>
                    <td className="py-3 px-3 font-mono text-slate-400 whitespace-nowrap">
                      {s.source || "Yerli Sinema Motoru"}
                    </td>
                    <td className="py-3 px-3 whitespace-nowrap">
                      {s.status === "active" ? (
                        <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-400">
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          <span>Aktif</span>
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-400">
                          <ShieldAlert className="w-3.5 h-3.5" />
                          <span>Karantina</span>
                        </span>
                      )}
                    </td>
                    <td className="py-3 px-4 text-right whitespace-nowrap">
                      <button
                        onClick={() => onPreview(s)}
                        className="px-3 py-1.5 rounded-lg bg-amber-500/20 hover:bg-amber-400 hover:text-slate-950 text-amber-300 font-bold inline-flex items-center gap-1.5 transition-all text-xs"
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
            className="px-5 py-2.5 rounded-xl bg-slate-900/90 hover:bg-slate-800 text-slate-200 border border-white/10 text-xs font-semibold inline-flex items-center gap-2 transition-all disabled:opacity-50"
          >
            {loadingMore ? <Loader2 className="w-3.5 h-3.5 animate-spin text-amber-400" /> : <RefreshCw className="w-3.5 h-3.5 text-amber-400" />}
            <span>
              Daha Fazla Yükle ({streams.length.toLocaleString("tr-TR")} / {totalCount.toLocaleString("tr-TR")})
            </span>
          </button>
        </div>
      )}
    </div>
  );
}
