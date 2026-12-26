import React, { useEffect, useMemo, useState } from "react";
import {
  Film,
  Tv,
  Sparkles,
  Loader2,
  Search,
  Play,
  CheckCircle2,
  Trash2,
  FileDown,
  Layers,
  ShieldAlert,
  LayoutGrid,
  List,
  RefreshCw,
  KeyRound,
  X,
  ImagePlus,
} from "lucide-react";
import { api, type StreamItem } from "../lib/api-client";
import { StreamPoster } from "./StreamPoster";

interface Props {
  onPreview: (stream: StreamItem) => void;
  onOpenTriAgent?: (stream?: StreamItem) => void;
  onOpenM3uModal?: () => void;
  onOpenM3u?: () => void;
  showToast: (msg: string, type?: "ok" | "err") => void;
}

const DIGITAL_PLATFORM_BRANDS = new Set([
  "Ulusal TV",
  "Netflix",
  "TOD / beIN",
  "D-Smart Go",
  "Turkcell TV+",
  "Disney+",
  "Prime Video",
  "Max / HBO",
  "Gain",
  "BluTV",
  "Exxen",
  "Apple TV+",
  "PuhuTV",
  "Tabii",
]);

function getSeriesGroupKey(title: string): string {
  return (
    (title || "")
      .replace(/^(?:program[iıİI]?|dizi(?:si)?|film)\s*[iıİI]zle\s*[–\-—:]\s*/gi, "")
      .replace(/\s*\(?\s*engelsiz(?:\s+[iıİI]zle)?\s*\)?/gi, "")
      .replace(/\b(?:yeni\s+b[oö]l[uü]m|t[uü]m\s+b[oö]l[uü]m|program[iıİI]?)\s+[iıİI]zle\b/gi, "")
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

function getMovieDedupKey(s: StreamItem): string {
  const norm = (s.title || "")
    .toLowerCase()
    .replace(/\(\s*(?:19|20)\d{2}\s*\)/g, "")
    .replace(/\b(?:full hd|1080p|720p|türkçe dublaj|türkçe altyazılı|izle|tek parça)\b/gi, "")
    .replace(/[^a-z0-9çğıöşü]+/g, "");
  return `${norm}_${s.audio_lang || ""}`;
}

function getVodAudioBadgeMeta(lang?: string | null): { label: string; cls: string } {
  if (lang === "dublaj") {
    return { label: "Türkçe Dublaj", cls: "bg-emerald-500/15 text-emerald-300 border-emerald-400/30" };
  }
  if (lang === "altyazili") {
    return { label: "Türkçe Altyazılı", cls: "bg-blue-500/15 text-blue-300 border-blue-400/30" };
  }
  if (lang === "yerli") {
    return { label: "Yerli Yapım", cls: "bg-slate-500/20 text-slate-300 border-slate-400/25" };
  }
  return { label: "⚠ Orijinal Dil", cls: "bg-amber-500/15 text-amber-300 border-amber-400/35" };
}

export function VodTab({ onPreview, onOpenM3uModal, onOpenM3u, showToast }: Props) {
  const openM3u = onOpenM3uModal || onOpenM3u || (() => {});
  const [streams, setStreams] = useState<StreamItem[]>([]);
  const [totalCount, setTotalCount] = useState<number>(0);
  const [loadingMore, setLoadingMore] = useState(false);
  const [overview, setOverview] = useState<any | null>(null);
  const [loading, setLoading] = useState(true);
  const [typeFilter, setTypeFilter] = useState<"all" | "movie" | "series">("all");
  const [platformFilter, setPlatformFilter] = useState<string>("all");
  const [broadcasterFilter, setBroadcasterFilter] = useState<string>("all");
  const [genreFilter, setGenreFilter] = useState<string>("all");
  const [audioLangFilter, setAudioLangFilter] = useState<"all" | "dublaj" | "altyazili" | "yerli" | "orijinal">("all");
  const [sortOrder, setSortOrder] = useState<"quality" | "year_desc" | "year_asc" | "episode_asc" | "latest">("quality");
  const [q, setQ] = useState("");
  const [viewMode, setViewMode] = useState<"grouped" | "grid" | "table">("grouped");
  const [selectedSeasons, setSelectedSeasons] = useState<Record<string, number>>({});
  const [runningVodWorker, setRunningVodWorker] = useState(false);
  const [runningCrawler, setRunningCrawler] = useState(false);
  const [purgingShorts, setPurgingShorts] = useState(false);
  const [upgradingHd, setUpgradingHd] = useState(false);
  const [resolvingPosters, setResolvingPosters] = useState(false);
  const [cookieModalOpen, setCookieModalOpen] = useState(false);
  const [cookieInput, setCookieInput] = useState("");
  const [cookieSummary, setCookieSummary] = useState<{
    totalCookies: number;
    domains: Array<{ domain: string; cookieCount: number; cookieNames: string[]; updatedAt: string }>;
  }>({ totalCookies: 0, domains: [] });
  const [savingCookies, setSavingCookies] = useState(false);

  const loadCookieSummary = async () => {
    try {
      const res = await api.getVodCookies();
      setCookieSummary({ totalCookies: res.totalCookies || 0, domains: res.domains || [] });
    } catch {}
  };

  const isDigitalPlatform = DIGITAL_PLATFORM_BRANDS.has(platformFilter);
  const isUlusalSelected = platformFilter === "Ulusal TV" || broadcasterFilter !== "all";

  const loadVodData = async (forceRefresh = false) => {
    setLoading(true);
    try {
      const [ovData, strData] = await Promise.all([
        api.getVodOverview(forceRefresh),
        api.listVodStreams({
          type: typeFilter !== "all" ? typeFilter : undefined,
          seriesScope:
            typeFilter === "movie"
              ? undefined
              : platformFilter === "Ulusal TV" || broadcasterFilter !== "all" || (typeFilter === "series" && !isDigitalPlatform)
              ? "turkish"
              : undefined,
          platformGroup: typeFilter === "movie" ? undefined : platformFilter === "Ulusal TV" ? "ulusal_tv" : undefined,
          platform:
            platformFilter !== "all" && !isDigitalPlatform
              ? platformFilter
              : undefined,
          platformBrand:
            isDigitalPlatform && platformFilter !== "Ulusal TV"
              ? platformFilter
              : undefined,
          broadcaster: typeFilter === "movie" ? undefined : broadcasterFilter !== "all" ? broadcasterFilter : undefined,
          genre: typeFilter === "series" ? undefined : genreFilter !== "all" ? genreFilter : undefined,
          audioLang: audioLangFilter !== "all" ? audioLangFilter : undefined,
          sort: sortOrder,
          cinemaGroup: isDigitalPlatform || (isUlusalSelected && typeFilter !== "movie") ? undefined : "non_turkish",
          q: q || undefined,
          limit: 2500,
          offset: 0,
          forceRefresh,
        }),
      ]);
      setOverview(ovData);
      const loaded = strData.streams || [];
      setStreams(loaded);
      setTotalCount(strData.total ?? loaded.length);
    } catch (err: any) {
      showToast(err.message, "err");
    } finally {
      setLoading(false);
    }
  };

  const handleLoadMore = async () => {
    if (loadingMore || streams.length >= totalCount) return;
    setLoadingMore(true);
    try {
      const res = await api.listVodStreams({
        type: typeFilter !== "all" ? typeFilter : undefined,
        seriesScope:
          typeFilter === "movie"
            ? undefined
            : platformFilter === "Ulusal TV" || broadcasterFilter !== "all" || (typeFilter === "series" && !isDigitalPlatform)
            ? "turkish"
            : undefined,
        platformGroup: typeFilter === "movie" ? undefined : platformFilter === "Ulusal TV" ? "ulusal_tv" : undefined,
        platform: platformFilter !== "all" && !isDigitalPlatform ? platformFilter : undefined,
        platformBrand: isDigitalPlatform && platformFilter !== "Ulusal TV" ? platformFilter : undefined,
        broadcaster: typeFilter === "movie" ? undefined : broadcasterFilter !== "all" ? broadcasterFilter : undefined,
        genre: typeFilter === "series" ? undefined : genreFilter !== "all" ? genreFilter : undefined,
        audioLang: audioLangFilter !== "all" ? audioLangFilter : undefined,
        sort: sortOrder,
        cinemaGroup: isDigitalPlatform || (isUlusalSelected && typeFilter !== "movie") ? undefined : "non_turkish",
        q: q || undefined,
        limit: 2500,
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
    loadCookieSummary();
  }, []);

  useEffect(() => {
    void loadVodData();
  }, [typeFilter, platformFilter, broadcasterFilter, genreFilter, audioLangFilter, sortOrder]);

  useEffect(() => {
    const timer = setTimeout(() => {
      void loadVodData();
    }, q ? 140 : 0);
    return () => clearTimeout(timer);
  }, [q]);

  const handleRunVodWorker = async () => {
    setRunningVodWorker(true);
    try {
      const res = await api.runVodWorker(15);
      showToast(
        `Film & Dizi kuyruğu işlendi (${res.result?.processed || 0} sayfa tarandı, ${res.result?.streamsFound || 0} yeni yayın eklendi)`,
        "ok"
      );
      loadVodData();
    } catch (err: any) {
      showToast(err.message, "err");
    } finally {
      setRunningVodWorker(false);
    }
  };

  const handleRunCrawler = async () => {
    setRunningCrawler(true);
    try {
      const res = await api.runTurkishMediaCrawler(3);
      showToast(
        `Yerli dizi & film taraması tamamlandı (${res.result?.itemsDiscovered || 0} içerik kuyruğa alındı, ${res.result?.streamsAdded || 0} yeni akış eklendi)`,
        "ok"
      );
      loadVodData(true);
    } catch (err: any) {
      showToast(err.message, "err");
    } finally {
      setRunningCrawler(false);
    }
  };

  const handlePurgeShorts = async () => {
    setPurgingShorts(true);
    try {
      const res = await api.purgeVodShorts();
      showToast(
        `Filtre uygulandı: ${res.purgedStreams || 0} fragman/kısa video ve ${res.purgedJobs || 0} iş kuyruktan temizlendi!`,
        "ok"
      );
      loadVodData();
    } catch (err: any) {
      showToast(err.message, "err");
    } finally {
      setPurgingShorts(false);
    }
  };

  const handleUpgradeFullHd = async () => {
    setUpgradingHd(true);
    try {
      const res = await api.upgradeVodHd(25);
      const r = res.result;
      showToast(
        `Full HD (1080p) analizi tamamlandı: ${r.audited} içerik tarandı, ${r.upgradedToFullHd} içerik 1080p'ye yükseltildi, ${r.removedAudioOrDead} bozuk/ses parçası temizlendi.`,
        "ok"
      );
      loadVodData(true);
    } catch (err: any) {
      showToast(err.message, "err");
    } finally {
      setUpgradingHd(false);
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
      await loadVodData(true);
    } catch (err: any) {
      showToast(err.message || "Poster çözümleme sırasında hata oluştu", "err");
    } finally {
      setResolvingPosters(false);
    }
  };

  const { movieItems, groupedSeriesItems, dedupedGridItems } = useMemo(() => {
    const movies: StreamItem[] = [];
    const seenMovies = new Set<string>();
    const seriesMap = new Map<
      string,
      {
        key: string;
        name: string;
        broadcaster: string | null;
        platform: string | null;
        audioLang: string | null;
        poster: string | null;
        seasons: Map<number, StreamItem[]>;
        totalEpisodes: number;
      }
    >();

    for (const s of streams) {
      if (s.type === "movie") {
        const mKey = getMovieDedupKey(s);
        if (!seenMovies.has(mKey)) {
          seenMovies.add(mKey);
          movies.push(s);
        }
        continue;
      }
      const base = getSeriesGroupKey(s.title);
      const key = base.toLowerCase();
      if (!seriesMap.has(key)) {
        seriesMap.set(key, {
          key,
          name: base,
          broadcaster: s.broadcaster || null,
          platform: s.platform_brand || null,
          audioLang: s.audio_lang || null,
          poster: s.poster_image_url || null,
          seasons: new Map<number, StreamItem[]>(),
          totalEpisodes: 0,
        });
      }
      const grp = seriesMap.get(key)!;
      if (!grp.poster && s.poster_image_url) grp.poster = s.poster_image_url;
      if (!grp.broadcaster && s.broadcaster) grp.broadcaster = s.broadcaster;
      if (!grp.platform && s.platform_brand) grp.platform = s.platform_brand;
      if (!grp.audioLang && s.audio_lang) grp.audioLang = s.audio_lang;
      const sNum = s.season_number && s.season_number > 0 ? s.season_number : 1;
      if (!grp.seasons.has(sNum)) grp.seasons.set(sNum, []);
      const seasonList = grp.seasons.get(sNum)!;
      const epNum = s.episode_number ?? null;
      const dupEp = epNum !== null && seasonList.some((x) => x.episode_number === epNum);
      if (!dupEp) {
        seasonList.push(s);
        grp.totalEpisodes += 1;
      }
    }

    const flatGrid: StreamItem[] = [...movies];
    for (const grp of seriesMap.values()) {
      for (const eps of grp.seasons.values()) {
        eps.sort((a, b) => (a.episode_number || 9999) - (b.episode_number || 9999) || a.title.localeCompare(b.title, "tr"));
        flatGrid.push(...eps);
      }
    }

    return {
      movieItems: movies,
      groupedSeriesItems: Array.from(seriesMap.values()).sort((a, b) => b.totalEpisodes - a.totalEpisodes),
      dedupedGridItems: flatGrid,
    };
  }, [streams]);

  const handleDelete = async (id: string) => {
    try {
      await api.updateStream({ id, remove: true });
      showToast("Yayın arşivden silindi", "ok");
      loadVodData();
    } catch (err: any) {
      showToast(err.message, "err");
    }
  };

  const handleImportCookies = async () => {
    if (!cookieInput.trim()) return;
    setSavingCookies(true);
    try {
      const res = await api.importVodCookies(cookieInput);
      setCookieSummary({ totalCookies: res.totalCookies || 0, domains: res.domains || [] });
      setCookieInput("");
      showToast(`${res.importedCount} oturum çerezi güvenli şekilde kasaya eklendi`, "ok");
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

  return (
    <div className="space-y-6">
      {/* Top VOD KPI Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="p-4 rounded-2xl glass-card">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Toplam VOD Havuzu</span>
            <div className="w-7 h-7 rounded-lg bg-blue-500/15 border border-blue-400/25 flex items-center justify-center text-blue-300">
              <Film className="w-3.5 h-3.5" />
            </div>
          </div>
          <div className="text-2xl font-black text-white mt-2 font-mono tabular-nums">
            {(overview?.totalNonTurkishVodStreams ?? streams.length).toLocaleString("tr-TR")}
          </div>
          <div className="text-[11px] text-blue-300/85 mt-1 font-mono flex items-center gap-1">
            <span>Doğrulanmış Dünya Sineması &amp; Dizi</span>
          </div>
        </div>

        <div className="p-4 rounded-2xl glass-card">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Dünya Sineması</span>
            <div className="w-7 h-7 rounded-lg bg-indigo-500/15 border border-indigo-400/25 flex items-center justify-center text-indigo-300">
              <Layers className="w-3.5 h-3.5" />
            </div>
          </div>
          <div className="text-2xl font-black text-white mt-2 font-mono tabular-nums">
            {(overview?.totalNonTurkishMovies ?? streams.filter((s) => s.type === "movie").length).toLocaleString("tr-TR")}
          </div>
          <div className="text-[11px] text-indigo-300/85 mt-1 font-mono">
            {overview?.totalTurkishCinema
              ? `+${Number(overview.totalTurkishCinema).toLocaleString("tr-TR")} Türk Sineması ayrı · Toplam ${Number(overview.totalMovies || 0).toLocaleString("tr-TR")}`
              : "Saf HLS / Doğrudan MP4"}
          </div>
        </div>

        <div className="p-4 rounded-2xl glass-card">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Ulusal Diziler &amp; Bölümler</span>
            <div className="w-7 h-7 rounded-lg bg-violet-500/15 border border-violet-400/25 flex items-center justify-center text-violet-300">
              <Tv className="w-3.5 h-3.5" />
            </div>
          </div>
          <div className="text-2xl font-black text-white mt-2 font-mono tabular-nums">
            {(overview?.totalTurkishSeries ?? overview?.totalSeries ?? streams.filter((s) => s.type === "series").length).toLocaleString("tr-TR")}
          </div>
          <div className="text-[11px] text-violet-300/85 mt-1 font-mono">TRT 1, ATV, Show, Kanal D, Star, NOW, TV8</div>
        </div>

        <div className="p-4 rounded-2xl glass-card">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Otonom Kuyruk</span>
            <div className="w-7 h-7 rounded-lg bg-amber-500/15 border border-amber-400/25 flex items-center justify-center text-amber-300">
              <Sparkles className="w-3.5 h-3.5" />
            </div>
          </div>
          <div className="text-2xl font-black text-white mt-2 font-mono tabular-nums">
            {overview?.queuedVodJobs?.toLocaleString("tr-TR") || 0}
          </div>
          <div className="text-[11px] text-amber-300/85 mt-1 font-mono">İşlenmeyi Bekleyen İş</div>
        </div>
      </div>

      {/* Control Banner: Pipeline Triggers & Export */}
      <div className="p-4 rounded-2xl glass-panel flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-blue-500/25 to-violet-500/20 border border-indigo-400/35 flex items-center justify-center text-blue-300 shrink-0">
            <Film className="w-5 h-5" />
          </div>
          <div>
            <h3 className="text-sm font-bold text-white flex items-center gap-2">
              <span>VOD Stüdyosu &amp; Sinema Arşivi</span>
              <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-indigo-500/20 text-indigo-300 border border-indigo-400/30 font-semibold">
                Saf HLS / Doğrudan MP4
              </span>
            </h3>
            <p className="text-xs text-slate-400">
              Canlı TV kanallarından bağımsız film ve dizi içeriklerini otonom yönetin.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={handleRunCrawler}
            disabled={runningCrawler}
            className="px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 border border-white/10 text-xs font-semibold inline-flex items-center gap-2 transition-all active:scale-[0.98] disabled:opacity-50"
            title="Yerli platformlardan (DDizi, DiziPal, Show TV, Kanal D) yeni içerik keşfet"
          >
            {runningCrawler ? <Loader2 className="w-3.5 h-3.5 animate-spin text-emerald-400" /> : <Sparkles className="w-3.5 h-3.5 text-emerald-400" />}
            <span>Yeni İçerik Tara</span>
          </button>

          <button
            onClick={handleRunVodWorker}
            disabled={runningVodWorker}
            className="px-3.5 py-2 rounded-xl bg-gradient-to-r from-blue-600 to-violet-600 hover:from-blue-500 hover:to-violet-500 text-white font-bold text-xs inline-flex items-center gap-2 transition-all active:scale-[0.98] disabled:opacity-50 shadow-md shadow-indigo-950/60"
            title="Kuyruktaki işleri çözüp veritabanına saf akış olarak aktar"
          >
            {runningVodWorker ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5 fill-current" />}
            <span>Kuyruğu İşle</span>
          </button>

          <button
            onClick={openM3u}
            className="px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 border border-white/10 text-xs font-semibold inline-flex items-center gap-1.5 transition-all active:scale-[0.98]"
            title="Tivimate ve VLC için VOD M3U listesi al"
          >
            <FileDown className="w-3.5 h-3.5 text-cyan-400" />
            <span>VOD M3U</span>
          </button>

          <button
            onClick={handleUpgradeFullHd}
            disabled={upgradingHd}
            className="px-3.5 py-2 rounded-xl bg-cyan-500/15 hover:bg-cyan-500/25 text-cyan-300 border border-cyan-500/30 text-xs font-bold inline-flex items-center gap-1.5 transition-all active:scale-[0.98] disabled:opacity-50 whitespace-nowrap shrink-0"
            title="Düşük çözünürlüklü ve HTML sarmalı VOD yayınlarını gerçek 1080p Full HD kaynaklara yükselt"
          >
            {upgradingHd ? <Loader2 className="w-3.5 h-3.5 animate-spin text-cyan-400" /> : <Sparkles className="w-3.5 h-3.5 text-cyan-400" />}
            <span>Full HD (1080p) Yükselt</span>
          </button>

          <button
            type="button"
            onClick={handleResolvePosters}
            disabled={resolvingPosters}
            className="px-3.5 py-2 rounded-xl border border-amber-400/30 bg-amber-500/15 hover:bg-amber-500/25 text-amber-200 text-xs font-bold inline-flex items-center gap-1.5 transition-all disabled:opacity-50 whitespace-nowrap shrink-0"
            title="Eksik veya bozuk dizi/film afişlerini özgün kaynaklardan çözümle"
          >
            {resolvingPosters ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ImagePlus className="w-3.5 h-3.5" />}
            <span>{resolvingPosters ? "Afişler Çözülüyor…" : "Posterleri Çöz"}</span>
          </button>

          <button
            onClick={() => {
              loadCookieSummary();
              setCookieModalOpen(true);
            }}
            className="px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 border border-white/10 text-xs font-semibold inline-flex items-center gap-1.5 transition-all active:scale-[0.98] whitespace-nowrap shrink-0"
            title="Netscape veya Cookie-Editor JSON oturum çerezlerini yönet"
          >
            <KeyRound className="w-3.5 h-3.5 text-amber-400" />
            <span>Çerez Kasası ({cookieSummary.totalCookies})</span>
          </button>

          <button
            onClick={handlePurgeShorts}
            disabled={purgingShorts}
            className="px-3 py-2 rounded-xl bg-rose-500/10 hover:bg-rose-500/20 text-rose-300 border border-rose-500/20 text-xs font-medium inline-flex items-center gap-1.5 transition-all active:scale-[0.98]"
            title="Fragman ve kısa kesitleri ayıkla"
          >
            {purgingShorts ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ShieldAlert className="w-3.5 h-3.5 text-rose-400" />}
            <span>Fragman Temizle</span>
          </button>
        </div>
      </div>

      {/* Filter, View Switcher & Search Bar */}
      <div className="space-y-2.5 p-3 rounded-2xl glass-panel">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            {/* Type filters */}
            <div className="flex flex-wrap rounded-xl bg-black/60 p-0.5 border border-white/12 text-xs gap-0.5">
              <button
                onClick={() => setTypeFilter("all")}
                className={`px-3 py-1.5 rounded-lg font-medium transition-colors ${
                  typeFilter === "all" ? "bg-indigo-600/80 text-white font-bold" : "text-slate-400 hover:text-white"
                }`}
              >
                Tüm İçerik
              </button>
              <button
                onClick={() => {
                  setTypeFilter("movie");
                  if (broadcasterFilter !== "all") setBroadcasterFilter("all");
                  if (platformFilter === "Ulusal TV") setPlatformFilter("all");
                }}
                className={`px-3 py-1.5 rounded-lg font-medium transition-colors flex items-center gap-1.5 ${
                  typeFilter === "movie" ? "bg-blue-600/80 text-white font-bold" : "text-slate-400 hover:text-white"
                }`}
              >
                <Film className="w-3 h-3 text-blue-300" />
                Filmler ({overview?.totalNonTurkishMovies ?? streams.filter((s) => s.type === "movie").length})
              </button>
              <button
                onClick={() => {
                  setTypeFilter("series");
                  if (genreFilter !== "all") setGenreFilter("all");
                }}
                className={`px-3 py-1.5 rounded-lg font-medium transition-colors flex items-center gap-1.5 ${
                  typeFilter === "series" ? "bg-violet-600/80 text-white font-bold" : "text-slate-400 hover:text-white"
                }`}
              >
                <Tv className="w-3 h-3 text-violet-300" />
                Ulusal Diziler ({overview?.totalTurkishSeries ?? overview?.totalSeries ?? streams.filter((s) => s.type === "series").length})
              </button>
            </div>

            {/* Platform selector */}
            <select
              aria-label="Platform filtresi"
              value={platformFilter}
              onChange={(e) => setPlatformFilter(e.target.value)}
              className="rounded-xl border border-white/15 bg-black/65 backdrop-blur-md px-3 py-1.5 text-xs text-slate-200 outline-none font-mono focus:border-emerald-500/50"
            >
              <option value="all">Tüm Platformlar</option>
              <option value="Ulusal TV">Ulusal TV (Tüm Kanallar)</option>
              <option value="Netflix">Netflix</option>
              <option value="TOD / beIN">TOD / beIN</option>
              <option value="D-Smart Go">D-Smart Go</option>
              <option value="Turkcell TV+">Turkcell TV+</option>
              <option value="Disney+">Disney+</option>
              <option value="Prime Video">Prime Video</option>
              <option value="Max / HBO">Max / HBO</option>
              <option value="Gain">Gain</option>
              <option value="BluTV">BluTV</option>
              <option value="Exxen">Exxen</option>
              <option value="Apple TV+">Apple TV+</option>
              <option value="PuhuTV">PuhuTV</option>
              <option value="Tabii">Tabii</option>
              <option value="TrDiziIzle">TrDiziIzle</option>
              <option value="DDizi">DDizi (Saf HLS)</option>
              <option value="FullHDFilmizlesene">FullHDFilmizlesene</option>
              <option value="InFilmizle">InFilmizle</option>
              <option value="FilmMakinesi">FilmMakinesi</option>
              <option value="HD Film Cehennemi">HD Film Cehennemi</option>
              <option value="Forum & Bot Kaynağı">IPTV Forum &amp; Bot Kaynakları</option>
              <option value="Show TV">Show TV (1080P CDN)</option>
              <option value="Kanal D">Kanal D Dizi</option>
              <option value="Star TV">Star TV Dizi</option>
              <option value="NOW">NOW TV Dizi</option>
              <option value="TV8">TV8 Dizi</option>
              <option value="TRT 1">TRT 1</option>
              <option value="TV-Bro">TV-Bro Web Motoru</option>
            </select>

            {/* Audio Language selector */}
            <select
              aria-label="Dil ve Dublaj filtresi"
              value={audioLangFilter}
              onChange={(e) => setAudioLangFilter(e.target.value as any)}
              className="rounded-xl border border-white/15 bg-black/65 backdrop-blur-md px-3 py-1.5 text-xs text-slate-200 outline-none font-mono focus:border-emerald-500/50"
            >
              <option value="all">Tüm Diller</option>
              <option value="dublaj">Türkçe Dublaj</option>
              <option value="altyazili">Türkçe Altyazılı</option>
              <option value="yerli">Yerli Yapım</option>
              <option value="orijinal">Orijinal Dil</option>
            </select>

            {/* Sort selector */}
            <select
              aria-label="Sıralama ölçütü"
              value={sortOrder}
              onChange={(e) => setSortOrder(e.target.value as any)}
              className="rounded-xl border border-white/15 bg-black/65 backdrop-blur-md px-3 py-1.5 text-xs text-slate-200 outline-none font-mono focus:border-indigo-400/60"
            >
              <option value="quality">Kalite (FHD Öncelikli)</option>
              <option value="year_desc">Yayın Yılı (Yeni → Eski)</option>
              <option value="year_asc">Yayın Yılı (Eski → Yeni)</option>
              <option value="episode_asc">Bölüm Sırası (1 → Son)</option>
              <option value="latest">En Son Güncellenen</option>
            </select>
          </div>

          <div className="flex flex-wrap items-center gap-2 min-w-0 max-w-full">
            {/* Search */}
            <div className="relative flex-1 min-w-[160px] sm:flex-initial">
              <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                placeholder="Film veya dizi adı ara…"
                value={q}
                onChange={(e) => setQ(e.target.value)}
                className="rounded-xl border border-white/15 bg-black/65 backdrop-blur-md pl-8 pr-3 py-1.5 text-xs text-slate-100 placeholder-slate-500 outline-none focus:border-emerald-500/50 w-full sm:w-64"
              />
            </div>

            {/* View Mode Toggle: Grouped vs Grid vs Table */}
            <div className="inline-flex rounded-xl bg-black/60 p-0.5 border border-white/12 text-xs">
              <button
                type="button"
                onClick={() => setViewMode("grouped")}
                className={`px-2.5 py-1 rounded-lg font-medium transition-colors whitespace-nowrap shrink-0 ${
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

            <button
              onClick={() => loadVodData(true)}
              className="p-1.5 rounded-xl border border-white/10 bg-slate-950 hover:bg-slate-800 text-slate-400 hover:text-white transition-colors"
              title="Listeyi Yenile"
            >
              <RefreshCw className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* Context-Aware Secondary Filter Bar: Ulusal Kanal strictly for Ulusal Diziler, Film Kategorisi for Filmler */}
        {typeFilter === "series" ? (
          <div className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-white/5 text-[11px]">
            <span className="font-mono text-slate-400 mr-1">Ulusal Kanal:</span>
            {["all", "TRT 1", "ATV", "Kanal D", "Show TV", "Star TV", "NOW", "TV8"].map((bc) => {
              const active = broadcasterFilter === bc;
              return (
                <button
                  key={bc}
                  type="button"
                  onClick={() => setBroadcasterFilter(bc)}
                  className={`px-2.5 py-1 rounded-lg font-mono font-semibold transition-colors border ${
                    active
                      ? "bg-indigo-600/80 text-white border-indigo-400/50"
                      : "bg-[#050814]/70 text-slate-400 hover:text-white border-white/10"
                  }`}
                >
                  {bc === "all" ? "Tümü" : bc}
                </button>
              );
            })}
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-white/5 text-[11px]">
            <span className="font-mono text-slate-400 mr-1">Film Kategorisi:</span>
            <button
              type="button"
              onClick={() => setGenreFilter("all")}
              className={`px-2.5 py-1 rounded-lg font-mono font-semibold transition-colors border ${
                genreFilter === "all"
                  ? "bg-blue-600/80 text-white border-blue-400/50"
                  : "bg-[#050814]/70 text-slate-400 hover:text-white border-white/10"
              }`}
            >
              Tümü
            </button>
            {(
              (Array.isArray(overview?.movieGenres) && overview.movieGenres.length > 0
                ? (overview.movieGenres as Array<{ name: string; count: number }>)
                : [
                    "Aksiyon",
                    "Bilim Kurgu",
                    "Dram",
                    "Komedi",
                    "Korku",
                    "Gerilim",
                    "Macera",
                    "Animasyon",
                    "Fantastik",
                    "Romantik",
                    "Suç",
                    "Gizem",
                    "Aile",
                    "Savaş",
                    "Tarih",
                    "Biyografi",
                    "Belgesel",
                  ].map((name) => ({ name, count: 0 })))
            ).map((g) => {
              const active = genreFilter === g.name;
              return (
                <button
                  key={g.name}
                  type="button"
                  onClick={() => {
                    setGenreFilter(g.name);
                    if (typeFilter !== "movie") setTypeFilter("movie");
                    if (broadcasterFilter !== "all") setBroadcasterFilter("all");
                    if (platformFilter === "Ulusal TV") setPlatformFilter("all");
                  }}
                  className={`px-2.5 py-1 rounded-lg font-mono font-semibold transition-colors border ${
                    active
                      ? "bg-blue-600/80 text-white border-blue-400/50"
                      : "bg-[#050814]/70 text-slate-400 hover:text-white border-white/10"
                  }`}
                >
                  {g.name}
                  {g.count > 0 ? ` (${g.count})` : ""}
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Main Content Area: Grid Mode vs Table Mode */}
      {loading && streams.length === 0 ? (
        <div className="py-24 text-center text-slate-500 text-xs flex flex-col items-center justify-center gap-3">
          <Loader2 className="w-8 h-8 animate-spin text-emerald-400" />
          <span className="font-medium text-slate-300">Film ve dizi arşivi yükleniyor…</span>
        </div>
      ) : streams.length === 0 ? (
        <div className="py-20 text-center text-slate-500 text-xs flex flex-col items-center justify-center gap-3 rounded-2xl border border-white/10 bg-black/55 backdrop-blur-md p-8">
          <Film className="w-12 h-12 text-slate-600 mb-1" />
          <span className="text-sm font-semibold text-slate-300">Bu Kriterde Film veya Dizi Bulunamadı</span>
          <p className="text-slate-400 max-w-sm text-xs leading-relaxed">
            Filtreleri temizleyebilir veya "Kuyruğu İşle" butonuna basarak arşivi genişletebilirsiniz.
          </p>
          <div className="mt-2 flex flex-wrap items-center justify-center gap-2">
            {(typeFilter !== "all" || platformFilter !== "all" || broadcasterFilter !== "all" || genreFilter !== "all" || audioLangFilter !== "all" || q.trim()) && (
              <button
                onClick={() => {
                  setTypeFilter("all");
                  setPlatformFilter("all");
                  setBroadcasterFilter("all");
                  setGenreFilter("all");
                  setAudioLangFilter("all");
                  setQ("");
                }}
                className="px-4 py-2 rounded-xl bg-white/10 hover:bg-white/15 text-slate-100 border border-white/15 text-xs font-semibold"
              >
                Filtreleri Temizle
              </button>
            )}
            <button
              onClick={handleRunVodWorker}
              className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-slate-950 text-xs font-bold shadow-md shadow-emerald-950/50"
            >
              Kuyruğu Şimdi İşle
            </button>
          </div>
        </div>
      ) : viewMode === "grouped" ? (
        <div className="space-y-6">
          {movieItems.length > 0 && (
            <div className="space-y-3">
              <div className="flex items-center justify-between text-xs text-slate-400 px-1">
                <span className="font-semibold text-slate-200">
                  {(() => {
                    const rawMovieCount = streams.filter((s) => s.type === "movie").length;
                    return rawMovieCount > movieItems.length
                      ? `Sinema Filmleri · ${movieItems.length} Benzersiz Film (${rawMovieCount} kayıt, ${rawMovieCount - movieItems.length} kopya birleştirildi)`
                      : `Sinema Filmleri · ${movieItems.length} Film`;
                  })()}
                </span>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-4">
                {movieItems.map((s) => (
                  <div
                    key={s.id}
                    onClick={() => onPreview(s)}
                    className="group relative rounded-2xl overflow-hidden bg-black/60 border border-white/10 hover:border-emerald-500/40 transition-all cursor-pointer flex flex-col"
                  >
                    <div className="relative aspect-[2/3] w-full overflow-hidden bg-black/75">
                      <StreamPoster
                        src={s.poster_image_url}
                        alt={s.title}
                        variant="movie"
                        className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500 ease-out"
                      />
                      <div className="absolute inset-0 bg-gradient-to-t from-black via-black/30 to-transparent opacity-80 group-hover:opacity-60 transition-opacity" />
                      <div className="absolute top-2 left-2 right-2 flex items-center justify-between text-[10px] font-mono">
                        <span className="px-1.5 py-0.5 rounded bg-black/80 text-emerald-400 font-bold">
                          {s.resolution && s.resolution !== "unknown" && s.resolution !== "auto"
                            ? s.resolution.toUpperCase()
                            : s.quality_tier || "HD"}
                        </span>
                        {s.release_year && (
                          <span className="px-1.5 py-0.5 rounded bg-black/80 text-amber-300 font-bold">
                            {s.release_year}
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
                            {s.genres ? s.genres.split(",")[0].trim() : s.platform_brand || s.category || "Sinema"}
                          </span>
                          {(() => {
                            const badge = getVodAudioBadgeMeta(s.audio_lang);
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
                        <span className="text-emerald-400 font-medium">İzle</span>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {groupedSeriesItems.length > 0 && (
            <div className="space-y-3">
              <div className="flex items-center justify-between text-xs text-slate-400 px-1">
                <span className="font-semibold text-slate-200">
                  Diziler (Sezon &amp; Bölüm Grupları) · {groupedSeriesItems.length} Dizi
                </span>
              </div>
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                {groupedSeriesItems.map((grp) => {
                  const seasonNums = Array.from(grp.seasons.keys()).sort((a, b) => a - b);
                  const activeSeason =
                    selectedSeasons[grp.key] && grp.seasons.has(selectedSeasons[grp.key])
                      ? selectedSeasons[grp.key]
                      : seasonNums[0];
                  const seasonEpisodes = grp.seasons.get(activeSeason) || [];
                  return (
                    <div key={grp.key} className="rounded-2xl glass-card p-4 space-y-3">
                      <div className="flex items-start gap-3.5">
                        <div className="w-16 h-24 rounded-xl overflow-hidden border border-white/10 shrink-0 bg-black/75">
                          <StreamPoster src={grp.poster} alt={grp.name} variant="series" />
                        </div>
                        <div className="min-w-0 flex-1 space-y-2">
                          <div className="flex items-center justify-between gap-2">
                            <h4 className="text-sm font-bold text-white truncate" title={grp.name}>
                              {grp.name}
                            </h4>
                            <span className="text-[11px] font-mono text-indigo-300 tabular-nums shrink-0">
                              {seasonNums.length} Sezon · {grp.totalEpisodes} Bölüm
                            </span>
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5 text-xs text-slate-400">
                            <span className="truncate">{grp.broadcaster || grp.platform || "Dizi Arşivi"}</span>
                            {(() => {
                              const badge = getVodAudioBadgeMeta(grp.audioLang);
                              return (
                                <span className={`px-1.5 py-0.5 rounded text-[10px] font-mono font-semibold border ${badge.cls}`}>
                                  {badge.label}
                                </span>
                              );
                            })()}
                          </div>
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
                          <div className="flex flex-wrap gap-1.5 max-h-32 overflow-y-auto pr-1">
                            {seasonEpisodes.map((ep, idx) => (
                              <button
                                key={ep.id}
                                type="button"
                                onClick={() => onPreview(ep)}
                                className="px-2.5 py-1 rounded-lg bg-slate-900/90 hover:bg-indigo-600 text-slate-200 hover:text-white border border-white/10 text-[11px] font-mono transition-colors inline-flex items-center gap-1 whitespace-nowrap tabular-nums"
                                title={ep.title}
                              >
                                <Play className="w-2.5 h-2.5 fill-current" />
                                <span>
                                  {seasonNums.length > 1 ? `S${activeSeason} ` : ""}
                                  {ep.episode_number ? `${ep.episode_number}. Bölüm` : `Bölüm ${idx + 1}`}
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
            </div>
          )}
        </div>
      ) : viewMode === "grid" ? (
        /* Modern Netflix/Apple TV Style Poster Grid */
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-4">
          {dedupedGridItems.map((s) => {
            const isQuarantined = s.status === "quarantined";

            return (
              <div
                key={s.id}
                onClick={() => onPreview(s)}
                className="group relative rounded-2xl overflow-hidden bg-black/60 backdrop-blur-md border border-white/10 hover:border-emerald-500/40 transition-all duration-300 hover:shadow-xl hover:shadow-emerald-950/30 cursor-pointer flex flex-col"
              >
                {/* Poster Frame */}
                <div className="relative aspect-[2/3] w-full overflow-hidden bg-black/75">
                  <StreamPoster
                    src={s.poster_image_url}
                    alt={s.title}
                    variant={s.type === "movie" ? "movie" : "series"}
                    className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500 ease-out"
                  />
                  <div className="absolute inset-0 bg-gradient-to-t from-black via-black/30 to-transparent opacity-80 group-hover:opacity-60 transition-opacity" />

                  {/* Top Quality & Year Badges */}
                  <div className="absolute top-2 left-2 right-2 flex items-center justify-between gap-1">
                    <div className="flex items-center gap-1.5">
                      <span className="px-2 py-0.5 rounded-md text-[10px] font-mono font-bold bg-black/75 backdrop-blur border border-white/10 text-emerald-400">
                        {s.resolution && s.resolution !== "unknown" && s.resolution !== "auto"
                          ? s.resolution.toUpperCase()
                          : s.quality_tier || "HD"}
                        {s.bitrate_kbps ? ` • ${(s.bitrate_kbps / 1000).toFixed(1)}M` : ""}
                      </span>
                      {s.type === "movie" ? (
                        <span className="px-1.5 py-0.5 rounded-md text-[9px] font-mono font-bold bg-emerald-500/20 text-emerald-300 border border-emerald-500/30">
                          FİLM
                        </span>
                      ) : (
                        <span className="px-1.5 py-0.5 rounded-md text-[9px] font-mono font-bold bg-blue-500/20 text-blue-300 border border-blue-500/30">
                          DİZİ
                        </span>
                      )}
                    </div>
                    {s.release_year && (
                      <span className="px-1.5 py-0.5 rounded-md text-[10px] font-mono font-bold bg-slate-950/85 text-amber-300 border border-amber-400/30">
                        {s.release_year}
                      </span>
                    )}
                  </div>

                  {/* Quarantined Warning Flag */}
                  {isQuarantined && (
                    <div className="absolute bottom-2 right-2">
                      <span className="p-1 rounded-md bg-red-500/20 text-red-300 border border-red-500/40 flex items-center" title={s.quarantine_reason || "Karantinada"}>
                        <ShieldAlert className="w-3.5 h-3.5" />
                      </span>
                    </div>
                  )}

                  {/* Center Glowing Play Overlay */}
                  <div className="absolute inset-0 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity duration-300 pointer-events-none">
                    <div className="w-12 h-12 rounded-full bg-emerald-500 text-slate-950 flex items-center justify-center shadow-lg shadow-emerald-500/50 scale-75 group-hover:scale-100 transition-transform duration-300">
                      <Play className="w-5 h-5 fill-current ml-0.5" />
                    </div>
                  </div>
                </div>

                {/* Card Content & Metadata */}
                <div className="p-3 flex-1 flex flex-col justify-between">
                  <div>
                    <h4 className="text-xs font-bold text-white line-clamp-1 group-hover:text-emerald-300 transition-colors" title={s.title}>
                      {s.title}
                    </h4>
                    <div className="flex items-center justify-between gap-1.5 mt-1">
                      <p className="text-[11px] text-slate-400 line-clamp-1">
                        {[
                          s.broadcaster || s.platform_brand || s.category || "Sinema",
                          s.audio_lang === "dublaj"
                            ? "Türkçe Dublaj"
                            : s.audio_lang === "altyazili"
                            ? "Altyazılı"
                            : s.audio_lang === "yerli"
                            ? "Yerli"
                            : null,
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </p>
                      {s.episode_number ? (
                        <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-violet-500/15 text-violet-300 border border-violet-400/25 shrink-0">
                          {s.season_number ? `S${s.season_number}·` : ""}B{s.episode_number}
                        </span>
                      ) : null}
                    </div>
                  </div>

                  <div className="mt-2.5 pt-2 border-t border-white/5 flex items-center justify-between text-[10px] font-mono text-slate-500">
                    <span className="truncate max-w-[90px]">{s.source || "Direct HLS"}</span>
                    <span className="text-emerald-400/90 font-medium group-hover:underline">Hemen İzle</span>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        /* Detailed Table Mode */
        <div className="rounded-2xl border border-white/12 overflow-hidden bg-black/55 backdrop-blur-md shadow-md">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs border-collapse">
              <thead>
                <tr className="border-b border-white/10 text-slate-400 font-mono text-[11px] uppercase tracking-wider bg-black/70">
                  <th className="py-3 px-4">Başlık &amp; Afiş</th>
                  <th className="py-3 px-3">Tür</th>
                  <th className="py-3 px-3">Yıl / Yayıncı</th>
                  <th className="py-3 px-3">Kategori</th>
                  <th className="py-3 px-3">Kalite</th>
                  <th className="py-3 px-3">Kaynak</th>
                  <th className="py-3 px-3">Durum</th>
                  <th className="py-3 px-4 text-right">Oynat</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/5">
                {streams.map((s) => (
                  <tr key={s.id} className="hover:bg-white/[0.03] transition-colors">
                    <td className="py-3 px-4">
                      <div className="flex items-center gap-3 max-w-md">
                        <div className="w-8 h-12 rounded-md overflow-hidden bg-slate-950 shrink-0 border border-white/10">
                          <StreamPoster
                            src={s.poster_image_url}
                            alt={s.title}
                            variant={s.type === "movie" ? "movie" : "series"}
                          />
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
                      <span className={`px-2 py-0.5 rounded text-[10px] font-mono font-bold border ${s.type === "movie" ? "bg-emerald-500/10 text-emerald-400 border-emerald-500/20" : "bg-blue-500/10 text-blue-400 border-blue-500/20"}`}>
                        {s.type === "movie" ? "FİLM" : "DİZİ"}
                      </span>
                    </td>
                    <td className="py-3 px-3 whitespace-nowrap font-mono text-[11px]">
                      <div className="flex items-center gap-1.5">
                        {s.release_year && <span className="text-amber-300 font-bold">{s.release_year}</span>}
                        {s.broadcaster && (
                          <span className="px-1.5 py-0.5 rounded bg-indigo-500/15 text-indigo-300 border border-indigo-400/25">
                            {s.broadcaster}
                          </span>
                        )}
                        {!s.release_year && !s.broadcaster && <span className="text-slate-500">-</span>}
                      </div>
                    </td>
                    <td className="py-3 px-3 text-slate-300 font-medium whitespace-nowrap">
                      {[
                        s.category || "Genel",
                        s.audio_lang === "dublaj"
                          ? "Dublaj"
                          : s.audio_lang === "altyazili"
                          ? "Altyazılı"
                          : s.audio_lang === "yerli"
                          ? "Yerli"
                          : null,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </td>
                    <td className="py-3 px-3 font-mono text-emerald-400 whitespace-nowrap">
                      {s.resolution && s.resolution !== "unknown" && s.resolution !== "auto"
                        ? s.resolution.toUpperCase()
                        : s.quality_tier || "HD"}
                      {s.bitrate_kbps ? ` (${s.bitrate_kbps} kbps)` : ""}
                    </td>
                    <td className="py-3 px-3 font-mono text-slate-400 whitespace-nowrap">
                      {s.source || "Direct HLS"}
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
                        className="px-3 py-1.5 rounded-lg bg-emerald-500/20 hover:bg-emerald-500 hover:text-slate-950 text-emerald-400 font-bold inline-flex items-center gap-1.5 transition-all text-xs"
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
            {loadingMore ? <Loader2 className="w-3.5 h-3.5 animate-spin text-emerald-400" /> : <RefreshCw className="w-3.5 h-3.5 text-emerald-400" />}
            <span>
              Daha Fazla Yükle ({streams.length.toLocaleString("tr-TR")} / {totalCount.toLocaleString("tr-TR")})
            </span>
          </button>
        </div>
      )}

      {cookieModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-4">
          <div className="w-full max-w-2xl rounded-2xl bg-black/82 backdrop-blur-2xl border border-white/15 shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
            <div className="flex items-center justify-between px-5 py-4 border-b border-white/10 bg-black/60">
              <div className="flex items-center gap-2.5">
                <KeyRound className="w-4 h-4 text-amber-400" />
                <h3 className="text-sm font-bold text-white">Platform Çerez Kasası (Netscape &amp; JSON)</h3>
              </div>
              <button
                type="button"
                onClick={() => setCookieModalOpen(false)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition-colors"
                aria-label="Kapat"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4 overflow-y-auto">
              <p className="text-xs text-slate-400 leading-relaxed">
                Netscape HTTP Cookie File veya Cookie-Editor JSON verisini yapıştırın. Kaydedilen oturum çerezleri sunucu tarafında saklanır ve hem HTTP kazıyıcıda hem Playwright tarayıcı motorunda ilgili alan adlarına otomatik eklenir.
              </p>

              <textarea
                value={cookieInput}
                onChange={(e) => setCookieInput(e.target.value)}
                rows={6}
                placeholder="# Netscape HTTP Cookie File veya Cookie-Editor JSON dizisini buraya yapıştırın..."
                className="w-full rounded-xl border border-white/15 bg-black/65 p-3 text-xs font-mono text-slate-200 placeholder-slate-500 outline-none focus:border-amber-400/50"
              />

              <div className="flex items-center justify-between gap-3">
                <span className="text-xs font-mono tabular-nums text-slate-400">
                  Kayıtlı: {cookieSummary.domains.length} alan adı · {cookieSummary.totalCookies} çerez
                </span>
                <div className="flex items-center gap-2">
                  {cookieSummary.totalCookies > 0 && (
                    <button
                      type="button"
                      onClick={() => handleDeleteCookies("all")}
                      className="px-3 py-2 rounded-xl border border-rose-500/30 bg-rose-500/10 hover:bg-rose-500/20 text-rose-300 text-xs font-medium transition-colors"
                    >
                      Tümünü Temizle
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={handleImportCookies}
                    disabled={savingCookies || !cookieInput.trim()}
                    className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-slate-950 font-bold text-xs inline-flex items-center gap-1.5 transition-colors disabled:opacity-50"
                  >
                    {savingCookies ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CheckCircle2 className="w-3.5 h-3.5" />}
                    <span>Kasaya Kaydet</span>
                  </button>
                </div>
              </div>

              {cookieSummary.domains.length > 0 && (
                <div className="rounded-xl border border-white/12 overflow-hidden bg-black/55">
                  <table className="w-full text-left text-xs border-collapse">
                    <thead>
                      <tr className="border-b border-white/10 text-slate-400 font-mono text-[11px] bg-black/70">
                        <th className="py-2 px-3">Alan Adı</th>
                        <th className="py-2 px-3">Adet</th>
                        <th className="py-2 px-3">Anahtarlar (Maskelenmiş)</th>
                        <th className="py-2 px-3 text-right">İşlem</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-white/5">
                      {cookieSummary.domains.map((d) => (
                        <tr key={d.domain} className="hover:bg-white/[0.02]">
                          <td className="py-2 px-3 font-mono text-slate-200">{d.domain}</td>
                          <td className="py-2 px-3 font-mono tabular-nums text-emerald-400">{d.cookieCount}</td>
                          <td className="py-2 px-3 text-slate-400 truncate max-w-[240px]">
                            {d.cookieNames.join(", ")}
                          </td>
                          <td className="py-2 px-3 text-right">
                            <button
                              type="button"
                              onClick={() => handleDeleteCookies(d.domain)}
                              className="text-rose-400 hover:text-rose-300 p-1 rounded"
                              title={`${d.domain} çerezlerini sil`}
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
