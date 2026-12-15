import React, { useEffect, useState } from "react";
import {
  Newspaper,
  Radio,
  Play,
  RefreshCw,
  Search,
  Loader2,
  Bot,
  CheckCircle2,
  LayoutGrid,
  List,
} from "lucide-react";
import { api, type StreamItem } from "../lib/api-client";

interface Props {
  onPreview: (stream: StreamItem) => void;
  onRefreshOverview?: () => void;
  showToast: (msg: string, type?: "ok" | "err") => void;
}

export function NewsTab({ onPreview, onRefreshOverview, showToast }: Props) {
  const [streams, setStreams] = useState<StreamItem[]>([]);
  const [total, setTotal] = useState(0);
  const [liveCount, setLiveCount] = useState(0);
  const [programCount, setProgramCount] = useState(0);
  const [subFilter, setSubFilter] = useState<"all" | "live" | "programs">("all");
  const [q, setQ] = useState("");
  const [viewMode, setViewMode] = useState<"list" | "grid">("list");
  const [loading, setLoading] = useState(true);
  const [crawling, setCrawling] = useState(false);

  const loadNews = async (forceRefresh = false) => {
    setLoading(true);
    try {
      const res = await api.listNewsStreams({
        subFilter,
        q: q || undefined,
        limit: 250,
        offset: 0,
        forceRefresh,
      });
      setStreams(res.streams || []);
      setTotal(res.total || 0);
      setLiveCount(res.liveCount || 0);
      setProgramCount(res.programCount || 0);
    } catch (err: any) {
      showToast(err.message || "Haber akışları yüklenemedi", "err");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    const timer = setTimeout(() => {
      void loadNews();
    }, 180);
    return () => clearTimeout(timer);
  }, [subFilter, q]);

  const handleRunNewsBot = async () => {
    setCrawling(true);
    try {
      const res = await api.runNewsBot();
      showToast(
        `Haber Botu tamamlandı: ${res.pagesScanned} portal tarandı, ${res.streamsAdded} yeni haber akışı eklendi.`,
        "ok"
      );
      await loadNews(true);
      onRefreshOverview?.();
    } catch (err: any) {
      showToast(err.message || "Haber botu çalışırken hata oluştu", "err");
    } finally {
      setCrawling(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Top KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="p-4 rounded-2xl glass-card">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Toplam Haber Akışı</span>
            <div className="w-7 h-7 rounded-lg bg-blue-500/15 border border-blue-400/25 flex items-center justify-center text-blue-300">
              <Newspaper className="w-3.5 h-3.5" />
            </div>
          </div>
          <div className="text-2xl font-black text-white mt-2 font-mono tabular-nums">
            {total.toLocaleString("tr-TR")}
          </div>
          <div className="text-[11px] text-blue-300/85 mt-1 font-mono">
            Film &amp; Dizilerden Tam İzole
          </div>
        </div>

        <div className="p-4 rounded-2xl glass-card">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Canlı Haber Kanalları</span>
            <div className="w-7 h-7 rounded-lg bg-emerald-500/15 border border-emerald-400/25 flex items-center justify-center text-emerald-300">
              <Radio className="w-3.5 h-3.5" />
            </div>
          </div>
          <div className="text-2xl font-black text-white mt-2 font-mono tabular-nums">
            {liveCount.toLocaleString("tr-TR")}
          </div>
          <div className="text-[11px] text-emerald-300/85 mt-1 font-mono">
            TRT Haber, CNN Türk, NTV, Habertürk
          </div>
        </div>

        <div className="p-4 rounded-2xl glass-card">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Haber Programları &amp; Bültenler</span>
            <div className="w-7 h-7 rounded-lg bg-amber-500/15 border border-amber-400/25 flex items-center justify-center text-amber-300">
              <Bot className="w-3.5 h-3.5" />
            </div>
          </div>
          <div className="text-2xl font-black text-white mt-2 font-mono tabular-nums">
            {programCount.toLocaleString("tr-TR")}
          </div>
          <div className="text-[11px] text-amber-300/85 mt-1 font-mono">
            ATV Hafta Sonu, Ana Haber, Bülten Botu
          </div>
        </div>
      </div>

      {/* Header & Bot Trigger Banner */}
      <div className="p-4 rounded-2xl glass-panel flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-blue-500/25 to-emerald-500/20 border border-blue-400/35 flex items-center justify-center text-blue-300 shrink-0">
            <Newspaper className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <h3 className="text-sm font-bold text-white">
              Haber Merkezi &amp; Bülten Botu
            </h3>
            <p className="text-xs text-slate-400 truncate">
              Canlı haber ağları ile ATV Hafta Sonu, Ana Haber ve TRT Haber programları burada toplanır; film ve dizilere karışmaz.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleRunNewsBot}
            disabled={crawling}
            className="px-3.5 py-2 rounded-xl bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-500 hover:to-indigo-500 text-white text-xs font-bold inline-flex items-center gap-2 transition-all disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            {crawling ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Bot className="w-3.5 h-3.5" />}
            <span>{crawling ? "Haber Botu Tarıyor…" : "Haber Botunu Başlat"}</span>
          </button>

          <button
            type="button"
            onClick={() => void loadNews(true)}
            disabled={loading}
            className="p-2 rounded-xl border border-white/10 bg-slate-900/75 hover:bg-slate-800 text-slate-300 hover:text-white transition-colors shrink-0"
            title="Haber Listesini Yenile"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin text-blue-400" : ""}`} />
          </button>
        </div>
      </div>

      {/* Filters Bar */}
      <div className="p-3 rounded-2xl glass-panel flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap rounded-xl bg-black/60 p-0.5 border border-white/12 text-xs gap-0.5 max-w-full">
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
            onClick={() => setSubFilter("live")}
            className={`px-3 py-1.5 rounded-lg font-medium transition-colors whitespace-nowrap ${
              subFilter === "live" ? "bg-emerald-600/80 text-white font-bold" : "text-slate-400 hover:text-white"
            }`}
          >
            Canlı Haber Kanalları ({liveCount})
          </button>
          <button
            type="button"
            onClick={() => setSubFilter("programs")}
            className={`px-3 py-1.5 rounded-lg font-medium transition-colors whitespace-nowrap ${
              subFilter === "programs" ? "bg-amber-600/80 text-white font-bold" : "text-slate-400 hover:text-white"
            }`}
          >
            Haber Programları ({programCount})
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2 min-w-0 max-w-full">
          <div className="relative flex-1 min-w-[160px] sm:flex-initial">
            <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              placeholder="Kanal veya bülten ara…"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              className="rounded-xl border border-white/15 bg-black/65 pl-8 pr-3 py-1.5 text-xs text-slate-100 placeholder-slate-500 outline-none focus:border-blue-400/60 w-full sm:w-64"
            />
          </div>

          <div className="inline-flex rounded-xl bg-black/60 p-0.5 border border-white/12 text-xs">
            <button
              type="button"
              onClick={() => setViewMode("list")}
              className={`p-1.5 rounded-lg transition-colors ${
                viewMode === "list" ? "bg-white/10 text-white" : "text-slate-400 hover:text-white"
              }`}
              title="Liste Görünümü"
            >
              <List className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setViewMode("grid")}
              className={`p-1.5 rounded-lg transition-colors ${
                viewMode === "grid" ? "bg-white/10 text-white" : "text-slate-400 hover:text-white"
              }`}
              title="Kart Görünümü"
            >
              <LayoutGrid className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </div>

      {/* Main Content */}
      {loading ? (
        <div className="py-20 text-center text-slate-400 text-xs flex flex-col items-center justify-center gap-3">
          <Loader2 className="w-7 h-7 animate-spin text-blue-400" />
          <span>Haber akışları yükleniyor…</span>
        </div>
      ) : streams.length === 0 ? (
        <div className="py-20 text-center text-slate-400 text-xs flex flex-col items-center justify-center gap-3 rounded-2xl border border-white/10 bg-black/55 p-8">
          <Newspaper className="w-10 h-10 text-slate-600" />
          <span className="text-sm font-semibold text-slate-200">Bu Kriterde Haber Yayını Bulunamadı</span>
          <p className="max-w-md text-slate-400 leading-relaxed">
            &quot;Haber Botunu Başlat&quot; düğmesine basarak ATV, TRT Haber, Show TV, Kanal D, NOW ve NTV bülten akışlarını toplayabilirsiniz.
          </p>
          <button
            type="button"
            onClick={handleRunNewsBot}
            disabled={crawling}
            className="mt-1 px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-bold inline-flex items-center gap-1.5"
          >
            <Bot className="w-3.5 h-3.5" />
            <span>Haber Botunu Çalıştır</span>
          </button>
        </div>
      ) : viewMode === "grid" ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {streams.map((s) => {
            const isProgram = s.type === "news";
            return (
              <div
                key={s.id}
                onClick={() => onPreview(s)}
                className="p-4 rounded-2xl glass-card hover:border-blue-400/40 transition-all cursor-pointer flex flex-col justify-between gap-3"
              >
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2 text-[11px] font-mono text-slate-400">
                    <span className={isProgram ? "text-amber-300 font-semibold" : "text-emerald-300 font-semibold"}>
                      {isProgram ? "Program / Bülten" : "Canlı Haber TV"}
                    </span>
                    <span className="tabular-nums text-blue-300">
                      {s.quality_tier || s.resolution || "HD"}
                    </span>
                  </div>
                  <h4 className="text-sm font-bold text-white line-clamp-2">{s.title}</h4>
                  <p className="text-xs text-slate-400 truncate">
                    {[s.broadcaster, s.category, s.source].filter(Boolean).join(" · ")}
                  </p>
                </div>
                <div className="pt-2.5 border-t border-white/10 flex items-center justify-between text-xs">
                  <span className="font-mono text-[11px] text-slate-500 truncate max-w-[190px]">
                    {s.stream_url}
                  </span>
                  <span className="inline-flex items-center gap-1 text-blue-300 font-semibold whitespace-nowrap shrink-0">
                    <Play className="w-3 h-3 fill-current" />
                    İzle
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="rounded-2xl border border-white/12 overflow-hidden bg-black/55 backdrop-blur-md">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs border-collapse">
              <thead>
                <tr className="border-b border-white/10 text-slate-400 font-mono text-[11px] uppercase tracking-wider bg-black/70">
                  <th className="py-3 px-4">Haber Başlığı / Kanal</th>
                  <th className="py-3 px-3">Tür &amp; Yayıncı</th>
                  <th className="py-3 px-3">Kalite</th>
                  <th className="py-3 px-3">Kaynak</th>
                  <th className="py-3 px-3">Durum</th>
                  <th className="py-3 px-4 text-right">Oynat</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/5">
                {streams.map((s) => {
                  const isProgram = s.type === "news";
                  return (
                    <tr key={s.id} className="hover:bg-white/[0.03] transition-colors">
                      <td className="py-3 px-4 max-w-md">
                        <div className="font-semibold text-white truncate" title={s.title}>
                          {s.title}
                        </div>
                        <div className="text-[11px] font-mono text-slate-500 truncate max-w-sm">
                          {s.stream_url}
                        </div>
                      </td>
                      <td className="py-3 px-3 whitespace-nowrap text-slate-300">
                        <span className={isProgram ? "text-amber-300 font-semibold" : "text-emerald-300 font-semibold"}>
                          {isProgram ? "Program" : "Canlı TV"}
                        </span>
                        {s.broadcaster ? ` · ${s.broadcaster}` : s.category ? ` · ${s.category}` : ""}
                      </td>
                      <td className="py-3 px-3 font-mono text-blue-300 whitespace-nowrap">
                        {s.quality_tier || s.resolution || "HD"}
                      </td>
                      <td className="py-3 px-3 font-mono text-slate-400 whitespace-nowrap">
                        {s.source || "Haber Botu"}
                      </td>
                      <td className="py-3 px-3 whitespace-nowrap">
                        <span className="inline-flex items-center gap-1 text-emerald-400 font-medium">
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          <span>Aktif</span>
                        </span>
                      </td>
                      <td className="py-3 px-4 text-right whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => onPreview(s)}
                          className="px-3 py-1.5 rounded-lg bg-blue-500/20 hover:bg-blue-500 hover:text-white text-blue-300 font-bold inline-flex items-center gap-1.5 transition-all text-xs"
                        >
                          <Play className="w-3.5 h-3.5 fill-current" />
                          <span>İzle</span>
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
