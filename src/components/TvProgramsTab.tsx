import React, { useEffect, useMemo, useState } from "react";
import {
  Tv,
  Laugh,
  Trophy,
  MessageSquare,
  Play,
  RefreshCw,
  Search,
  Loader2,
  ImagePlus,
  LayoutGrid,
  List,
  Sparkles,
  Copy,
  Check,
} from "lucide-react";
import { api, type StreamItem } from "../lib/api-client";
import { StreamPoster } from "./StreamPoster";

interface Props {
  onPreview: (stream: StreamItem) => void;
  onRefreshOverview?: () => void;
  showToast: (msg: string, type?: "ok" | "err") => void;
}

function getProgramShowKey(stream: StreamItem): string {
  const raw = (stream.title || "").trim();
  const cleaned = raw
    .replace(/^(?:program[iıİI]?|dizi(?:si)?)\s*[iıİI]zle\s*[–\-—:]\s*/gi, "")
    .replace(/^\d{1,2}\s+(?:ocak|şubat|subat|mart|nisan|mayıs|mayis|haziran|temmuz|ağustos|agustos|eylül|eylul|ekim|kasım|kasim|aralık|aralik)\s+(?:19\d\d|20\d\d)\s+/gi, "")
    .replace(/\s*\(?\s*engelsiz(?:\s+[iıİI]zle)?\s*\)?/gi, "")
    .replace(/\b(?:yeni\s+b[oö]l[uü]m|t[uü]m\s+b[oö]l[uü]m|program[iıİI]?)\s+[iıİI]zle\b/gi, "")
    .replace(/\b\d+\.\s*Sezon\s*\d+\.\s*B[oö]l[uü]m.*$/i, "")
    .replace(/\b\d+\.\s*B[oö]l[uü]m.*$/i, "")
    .replace(/\bS\d+\s*E\d+.*$/i, "")
    .replace(/\s+\d{3,7}$/g, "")
    .replace(/\b(?:Full HD|1080p|720p|[iıİI]zle|Tek Parça|Son Bölüm|Cem Y[ıi]lmaz)\b/gi, "")
    .replace(/[–\-:|]+\s*$/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned || raw;
}

function getProgramCategoryLabel(stream: StreamItem): string {
  if (stream.iptv_group) return stream.iptv_group.replace(/^TV Programları\s*[|›-]\s*/i, "");
  return stream.category || "TV Programları";
}

export function TvProgramsTab({ onPreview, onRefreshOverview, showToast }: Props) {
  const [streams, setStreams] = useState<StreamItem[]>([]);
  const [total, setTotal] = useState(0);
  const [comedyCount, setComedyCount] = useState(0);
  const [realityCount, setRealityCount] = useState(0);
  const [daytimeCount, setDaytimeCount] = useState(0);

  const [subFilter, setSubFilter] = useState<"all" | "comedy" | "reality" | "daytime">("all");
  const [q, setQ] = useState("");
  const [viewMode, setViewMode] = useState<"grouped" | "table">("grouped");
  const [selectedSeasons, setSelectedSeasons] = useState<Record<string, number>>({});
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const [loading, setLoading] = useState(true);
  const [resolvingPosters, setResolvingPosters] = useState(false);
  const [scanningPrograms, setScanningPrograms] = useState(false);

  const loadPrograms = async (forceRefresh = false) => {
    if (streams.length === 0) setLoading(true);
    try {
      const res = await api.listTvPrograms({
        subFilter,
        q: q || undefined,
        limit: 1500,
        offset: 0,
        forceRefresh,
      });
      setStreams(res.streams || []);
      setTotal(res.total || 0);
      setComedyCount(res.comedyCount || 0);
      setRealityCount(res.realityCount || 0);
      setDaytimeCount(res.daytimeCount || 0);
    } catch (err: any) {
      showToast(err.message || "TV programları yüklenemedi", "err");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!q.trim()) {
      void loadPrograms();
      return;
    }
    const timer = setTimeout(() => {
      void loadPrograms();
    }, 140);
    return () => clearTimeout(timer);
  }, [subFilter, q]);

  const handleResolvePosters = async () => {
    setResolvingPosters(true);
    try {
      const res = await api.resolveVodPosters(150);
      showToast(
        `Afişler güncellendi: ${res.checked} program kontrol edildi, ${res.resolved} özgün poster eşlendi.`,
        "ok"
      );
      await loadPrograms(true);
      onRefreshOverview?.();
    } catch (err: any) {
      showToast(err.message || "Poster çözümleme sırasında hata oluştu", "err");
    } finally {
      setResolvingPosters(false);
    }
  };

  const handleScanPrograms = async () => {
    setScanningPrograms(true);
    try {
      const res = await api.runTurkishMediaCrawler(2);
      const workerRes = await api.runVodWorker(12).catch(() => null);
      showToast(
        `TV & Komedi taraması tamamlandı: ${res.result?.itemsDiscovered || 0} yeni program bağlantısı keşfedildi, ${
          (res.result?.streamsAdded || 0) + (workerRes?.result?.streamsFound || 0)
        } yayın doğrulandı.`,
        "ok"
      );
      await loadPrograms(true);
      onRefreshOverview?.();
    } catch (err: any) {
      showToast(err.message || "Program taraması başlatılamadı", "err");
    } finally {
      setScanningPrograms(false);
    }
  };

  const handleCopyUrl = async (item: StreamItem) => {
    try {
      await navigator.clipboard.writeText(item.stream_url);
      setCopiedId(item.id);
      setTimeout(() => setCopiedId((prev) => (prev === item.id ? null : prev)), 1500);
    } catch {}
  };

  const groupedShows = useMemo(() => {
    const map = new Map<
      string,
      {
        key: string;
        name: string;
        broadcaster: string | null;
        categoryLabel: string;
        poster: string | null;
        seasons: Map<number, StreamItem[]>;
        totalEpisodes: number;
      }
    >();

    for (const item of streams) {
      const showName = getProgramShowKey(item);
      const key = showName.toLowerCase();
      if (!map.has(key)) {
        map.set(key, {
          key,
          name: showName,
          broadcaster: item.broadcaster || null,
          categoryLabel: getProgramCategoryLabel(item),
          poster: item.poster_image_url || null,
          seasons: new Map<number, StreamItem[]>(),
          totalEpisodes: 0,
        });
      }
      const grp = map.get(key)!;
      if (!grp.poster && item.poster_image_url) grp.poster = item.poster_image_url;
      if (!grp.broadcaster && item.broadcaster) grp.broadcaster = item.broadcaster;
      const seasonNum = item.season_number && item.season_number > 0 ? item.season_number : 1;
      if (!grp.seasons.has(seasonNum)) grp.seasons.set(seasonNum, []);
      const existingEps = grp.seasons.get(seasonNum)!;
      const epNum = item.episode_number ?? null;
      const isDuplicateEp = epNum !== null && existingEps.some((e) => e.episode_number === epNum);
      if (!isDuplicateEp) {
        existingEps.push(item);
        grp.totalEpisodes += 1;
      }
    }

    for (const grp of map.values()) {
      for (const eps of grp.seasons.values()) {
        eps.sort((a, b) => {
          const ea = a.episode_number ?? 9999;
          const eb = b.episode_number ?? 9999;
          if (ea !== eb) return ea - eb;
          return a.title.localeCompare(b.title, "tr");
        });
      }
    }

    return Array.from(map.values()).sort((a, b) => b.totalEpisodes - a.totalEpisodes || a.name.localeCompare(b.name, "tr"));
  }, [streams]);

  return (
    <div className="space-y-6">
      {/* KPI Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="p-4 rounded-2xl glass-card">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Toplam TV Programı</span>
            <div className="w-7 h-7 rounded-lg bg-amber-500/15 border border-amber-400/25 flex items-center justify-center text-amber-300">
              <Tv className="w-3.5 h-3.5" />
            </div>
          </div>
          <div className="text-2xl font-black text-white mt-2 font-mono tabular-nums">
            {total.toLocaleString("tr-TR")}
          </div>
          <div className="text-[11px] text-amber-300/85 mt-1 font-mono">
            Dizilerden Tam İzole Havuz
          </div>
        </div>

        <button
          type="button"
          onClick={() => setSubFilter("comedy")}
          className="p-4 rounded-2xl glass-card text-left hover:border-emerald-400/35 transition-colors"
        >
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Komedi TV Programları</span>
            <div className="w-7 h-7 rounded-lg bg-emerald-500/15 border border-emerald-400/25 flex items-center justify-center text-emerald-300">
              <Laugh className="w-3.5 h-3.5" />
            </div>
          </div>
          <div className="text-2xl font-black text-white mt-2 font-mono tabular-nums">
            {comedyCount.toLocaleString("tr-TR")}
          </div>
          <div className="text-[11px] text-emerald-300/85 mt-1 font-mono">
            Güldür Güldür · ÇGHB · Tolgshow
          </div>
        </button>

        <button
          type="button"
          onClick={() => setSubFilter("reality")}
          className="p-4 rounded-2xl glass-card text-left hover:border-indigo-400/35 transition-colors"
        >
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Yarışma &amp; Reality</span>
            <div className="w-7 h-7 rounded-lg bg-indigo-500/15 border border-indigo-400/25 flex items-center justify-center text-indigo-300">
              <Trophy className="w-3.5 h-3.5" />
            </div>
          </div>
          <div className="text-2xl font-black text-white mt-2 font-mono tabular-nums">
            {realityCount.toLocaleString("tr-TR")}
          </div>
          <div className="text-[11px] text-indigo-300/85 mt-1 font-mono">
            Survivor · MasterChef · O Ses
          </div>
        </button>

        <button
          type="button"
          onClick={() => setSubFilter("daytime")}
          className="p-4 rounded-2xl glass-card text-left hover:border-blue-400/35 transition-colors"
        >
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Gündüz &amp; Talk Show</span>
            <div className="w-7 h-7 rounded-lg bg-blue-500/15 border border-blue-400/25 flex items-center justify-center text-blue-300">
              <MessageSquare className="w-3.5 h-3.5" />
            </div>
          </div>
          <div className="text-2xl font-black text-white mt-2 font-mono tabular-nums">
            {daytimeCount.toLocaleString("tr-TR")}
          </div>
          <div className="text-[11px] text-blue-300/85 mt-1 font-mono">
            Müge Anlı · Esra Erol · Zuhal Topal
          </div>
        </button>
      </div>

      {/* Header & Controls */}
      <div className="p-4 rounded-2xl glass-panel flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-amber-500/25 to-emerald-500/20 border border-amber-400/35 flex items-center justify-center text-amber-300 shrink-0">
            <Laugh className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <h3 className="text-sm font-bold text-white">TV &amp; Komedi Programları Arşivi</h3>
            <p className="text-xs text-slate-400">
              Güldür Güldür Show, Çok Güzel Hareketler, yarışmalar ve gündüz kuşağı programları dizilerden tamamen ayrı olarak Program → Sezon → Bölüm yapısında tutulur.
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
            onClick={handleScanPrograms}
            disabled={scanningPrograms}
            className="px-3.5 py-2 rounded-xl bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-white text-xs font-bold inline-flex items-center gap-1.5 transition-all disabled:opacity-50 whitespace-nowrap"
          >
            {scanningPrograms ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
            <span>{scanningPrograms ? "Programlar Taranıyor…" : "Programları Tara"}</span>
          </button>

          <button
            type="button"
            onClick={() => void loadPrograms(true)}
            disabled={loading}
            className="p-2 rounded-xl border border-white/10 bg-slate-900/75 hover:bg-slate-800 text-slate-300 hover:text-white transition-colors"
            title="Listeyi Yenile"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin text-amber-400" : ""}`} />
          </button>
        </div>
      </div>

      {/* Sub-Filter Tabs & Search */}
      <div className="p-3 rounded-2xl glass-panel flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap rounded-xl bg-black/60 p-0.5 border border-white/12 text-xs gap-1 max-w-full">
          <button
            type="button"
            onClick={() => setSubFilter("all")}
            className={`px-3 py-1.5 rounded-lg font-medium transition-colors whitespace-nowrap ${
              subFilter === "all" ? "bg-indigo-600/80 text-white font-bold" : "text-slate-400 hover:text-white"
            }`}
          >
            Tümü ({total})
          </button>
          <button
            type="button"
            onClick={() => setSubFilter("comedy")}
            className={`px-3 py-1.5 rounded-lg font-medium transition-colors whitespace-nowrap inline-flex items-center gap-1.5 ${
              subFilter === "comedy" ? "bg-emerald-600/85 text-white font-bold" : "text-slate-400 hover:text-white"
            }`}
          >
            <Laugh className="w-3.5 h-3.5" />
            <span>Komedi TV Programları ({comedyCount})</span>
          </button>
          <button
            type="button"
            onClick={() => setSubFilter("reality")}
            className={`px-3 py-1.5 rounded-lg font-medium transition-colors whitespace-nowrap inline-flex items-center gap-1.5 ${
              subFilter === "reality" ? "bg-indigo-600/80 text-white font-bold" : "text-slate-400 hover:text-white"
            }`}
          >
            <Trophy className="w-3.5 h-3.5" />
            <span>Yarışma &amp; Reality ({realityCount})</span>
          </button>
          <button
            type="button"
            onClick={() => setSubFilter("daytime")}
            className={`px-3 py-1.5 rounded-lg font-medium transition-colors whitespace-nowrap inline-flex items-center gap-1.5 ${
              subFilter === "daytime" ? "bg-blue-600/80 text-white font-bold" : "text-slate-400 hover:text-white"
            }`}
          >
            <MessageSquare className="w-3.5 h-3.5" />
            <span>Gündüz &amp; Talk Show ({daytimeCount})</span>
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2 min-w-0 max-w-full">
          <div className="relative flex-1 min-w-[160px] sm:flex-initial">
            <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              placeholder="Program veya kanal ara…"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              className="rounded-xl border border-white/15 bg-black/65 pl-8 pr-3 py-1.5 text-xs text-slate-100 placeholder-slate-500 outline-none focus:border-amber-400 w-full sm:w-64"
            />
          </div>

          <div className="inline-flex rounded-xl bg-black/60 p-0.5 border border-white/12 text-xs shrink-0">
            <button
              type="button"
              onClick={() => setViewMode("grouped")}
              className={`px-2.5 py-1.5 rounded-lg font-medium transition-colors inline-flex items-center gap-1 whitespace-nowrap ${
                viewMode === "grouped" ? "bg-white/10 text-white font-semibold" : "text-slate-400 hover:text-white"
              }`}
            >
              <LayoutGrid className="w-3.5 h-3.5" />
              <span>Program Grupları</span>
            </button>
            <button
              type="button"
              onClick={() => setViewMode("table")}
              className={`px-2.5 py-1.5 rounded-lg font-medium transition-colors inline-flex items-center gap-1 whitespace-nowrap ${
                viewMode === "table" ? "bg-white/10 text-white font-semibold" : "text-slate-400 hover:text-white"
              }`}
            >
              <List className="w-3.5 h-3.5" />
              <span>Düz Liste</span>
            </button>
          </div>
        </div>
      </div>

      {/* Main Content */}
      {loading ? (
        <div className="py-20 text-center text-slate-400 text-xs flex flex-col items-center justify-center gap-3">
          <Loader2 className="w-8 h-8 animate-spin text-amber-400" />
          <span>TV ve komedi programları yükleniyor…</span>
        </div>
      ) : streams.length === 0 ? (
        <div className="py-20 text-center text-slate-400 text-xs flex flex-col items-center justify-center gap-3 rounded-2xl border border-white/10 bg-black/55 p-8">
          <Tv className="w-10 h-10 text-slate-600" />
          <span className="text-sm font-semibold text-slate-200">Bu Kategoride Program Bulunamadı</span>
          <p className="max-w-md text-slate-400 leading-relaxed">
            &quot;Programları Tara&quot; butonunu kullanarak Show TV, Kanal D ve TV8 üzerinden güncel komedi ve yarışma programlarını kuyruğa ekleyebilirsiniz.
          </p>
        </div>
      ) : viewMode === "grouped" ? (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {groupedShows.map((grp) => {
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
                    <StreamPoster src={grp.poster} alt={grp.name} variant="program" />
                  </div>
                  <div className="min-w-0 flex-1 space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <h4 className="text-sm font-bold text-white truncate" title={grp.name}>
                          {grp.name}
                        </h4>
                        <p className="text-xs text-slate-400 mt-0.5 truncate">
                          {[grp.categoryLabel, grp.broadcaster || "Ulusal TV", `${seasonNums.length} Sezon`, `${grp.totalEpisodes} Bölüm`].join(" · ")}
                        </p>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-1">
                      {seasonNums.map((sNum) => (
                        <button
                          key={sNum}
                          type="button"
                          onClick={() => setSelectedSeasons((prev) => ({ ...prev, [grp.key]: sNum }))}
                          className={`px-2 py-0.5 rounded-md text-[11px] font-mono transition-colors whitespace-nowrap shrink-0 ${
                            activeSeason === sNum
                              ? "bg-amber-500 text-slate-950 font-bold"
                              : "bg-slate-900/80 text-slate-400 hover:text-white border border-white/10"
                          }`}
                        >
                          {sNum}. Sezon
                        </button>
                      ))}
                    </div>

                    <div className="flex flex-wrap gap-1.5 max-h-36 overflow-y-auto pr-1">
                      {seasonEpisodes.map((ep, idx) => (
                        <button
                          key={ep.id}
                          type="button"
                          onClick={() => onPreview(ep)}
                          className="px-2.5 py-1 rounded-lg bg-slate-900/90 hover:bg-amber-500 text-slate-200 hover:text-slate-950 border border-white/10 text-[11px] font-mono transition-colors inline-flex items-center gap-1 whitespace-nowrap tabular-nums"
                          title={ep.title}
                        >
                          <Play className="w-2.5 h-2.5 fill-current" />
                          <span>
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
      ) : (
        <div className="rounded-2xl border border-white/12 overflow-hidden bg-black/55">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs border-collapse">
              <thead>
                <tr className="border-b border-white/10 text-slate-400 font-mono text-[11px] uppercase bg-black/70">
                  <th className="py-3 px-4">Program &amp; Afiş</th>
                  <th className="py-3 px-3">Kategori</th>
                  <th className="py-3 px-3">Kanal</th>
                  <th className="py-3 px-3">Sezon / Bölüm</th>
                  <th className="py-3 px-3">Kalite</th>
                  <th className="py-3 px-4 text-right">İşlem</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/5">
                {streams.map((s) => (
                  <tr key={s.id} className="hover:bg-white/[0.03] transition-colors">
                    <td className="py-3 px-4 max-w-md">
                      <div className="flex items-center gap-3">
                        <div className="w-8 h-11 rounded overflow-hidden border border-white/10 shrink-0 bg-slate-950">
                          <StreamPoster src={s.poster_image_url} alt={s.title} variant="program" />
                        </div>
                        <div className="min-w-0">
                          <div className="font-semibold text-white truncate" title={s.title}>
                            {s.title}
                          </div>
                          <div className="text-[11px] font-mono text-slate-500 truncate max-w-xs">
                            {s.iptv_group || s.category || "TV Programları"}
                          </div>
                        </div>
                      </div>
                    </td>
                    <td className="py-3 px-3 whitespace-nowrap text-emerald-300 font-medium">
                      {getProgramCategoryLabel(s)}
                    </td>
                    <td className="py-3 px-3 whitespace-nowrap text-slate-300">
                      {s.broadcaster || s.source || "Ulusal TV"}
                    </td>
                    <td className="py-3 px-3 font-mono text-slate-300 whitespace-nowrap tabular-nums">
                      {s.episode_number ? `${s.season_number ? `S${s.season_number} ` : ""}B${s.episode_number}` : "-"}
                    </td>
                    <td className="py-3 px-3 font-mono text-blue-300 whitespace-nowrap">
                      {s.quality_tier || s.resolution || "HD"}
                    </td>
                    <td className="py-3 px-4 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => void handleCopyUrl(s)}
                          className="p-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-slate-400 hover:text-white border border-white/10"
                          title="Akış Bağlantısını Kopyala"
                        >
                          {copiedId === s.id ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                        </button>
                        <button
                          type="button"
                          onClick={() => onPreview(s)}
                          className="px-3 py-1.5 rounded-lg bg-amber-500/20 hover:bg-amber-500 text-amber-300 hover:text-slate-950 font-bold inline-flex items-center gap-1.5 transition-all text-xs whitespace-nowrap shrink-0"
                        >
                          <Play className="w-3.5 h-3.5 fill-current" />
                          <span>İzle</span>
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
