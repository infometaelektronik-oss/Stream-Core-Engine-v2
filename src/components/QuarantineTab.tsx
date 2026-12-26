import React, { useCallback, useEffect, useState } from "react";
import {
  ShieldAlert,
  Film,
  Tv,
  Newspaper,
  Radio,
  Waves,
  Search,
  RefreshCw,
  RotateCcw,
  Play,
  BrainCircuit,
  Loader2,
  PauseCircle,
  ExternalLink,
  AlertTriangle,
} from "lucide-react";
import { api, type StreamItem } from "../lib/api-client";

interface BucketCounts {
  total: number;
  live_tv: number;
  movie: number;
  series: number;
  news: number;
  program: number;
  radio: number;
  other: number;
}

interface QuarantineResponse {
  ok: boolean;
  total: number;
  limit: number;
  offset: number;
  byStatus: {
    quarantined: BucketCounts;
    inactive: BucketCounts;
    dead: BucketCounts;
    all: BucketCounts;
  };
  movieSummary?: {
    duplicateBackups: number;
    realMissing: number;
  };
  topReasons: Array<{ reason: string; count: number }>;
  items: StreamItem[];
}

interface Props {
  initialStatus?: "quarantined" | "inactive" | "all";
  onPreview: (stream: StreamItem) => void;
  onOpenTriAgent?: (stream: StreamItem) => void;
  onChanged?: () => void;
  showToast: (msg: string, type?: "ok" | "err") => void;
}

const TYPE_META: Record<
  string,
  { label: string; cls: string; icon: React.ComponentType<{ className?: string }> }
> = {
  live_tv: { label: "Canlı TV", cls: "bg-blue-500/15 text-blue-300 border-blue-400/30", icon: Waves },
  movie: { label: "Film", cls: "bg-violet-500/15 text-violet-300 border-violet-400/30", icon: Film },
  series: { label: "Dizi", cls: "bg-fuchsia-500/15 text-fuchsia-300 border-fuchsia-400/30", icon: Tv },
  news: { label: "Haber", cls: "bg-sky-500/15 text-sky-300 border-sky-400/30", icon: Newspaper },
  program: { label: "Program", cls: "bg-amber-500/15 text-amber-300 border-amber-400/30", icon: Tv },
  radio: { label: "Radyo", cls: "bg-emerald-500/15 text-emerald-300 border-emerald-400/30", icon: Radio },
};

function formatDateTr(iso?: string | null): string {
  if (!iso) return "-";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "-";
  return d.toLocaleString("tr-TR", {
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function QuarantineTab({
  initialStatus = "quarantined",
  onPreview,
  onOpenTriAgent,
  onChanged,
  showToast,
}: Props) {
  const [status, setStatus] = useState<"quarantined" | "inactive" | "all">(initialStatus);
  const [typeFilter, setTypeFilter] = useState<string>("all");
  const [reasonFilter, setReasonFilter] = useState<string>("");
  const [hideDuplicates, setHideDuplicates] = useState<boolean>(true);
  const [searchText, setSearchText] = useState<string>("");
  const [debouncedQ, setDebouncedQ] = useState<string>("");
  const [limit, setLimit] = useState<number>(120);
  const [loading, setLoading] = useState<boolean>(true);
  const [actionId, setActionId] = useState<string | null>(null);
  const [data, setData] = useState<QuarantineResponse | null>(null);

  useEffect(() => {
    setStatus(initialStatus);
  }, [initialStatus]);

  useEffect(() => {
    const t = setTimeout(() => setDebouncedQ(searchText.trim()), 280);
    return () => clearTimeout(t);
  }, [searchText]);

  const loadList = useCallback(
    async (forceRefresh = false) => {
      setLoading(true);
      try {
        const res = await api.getQuarantineList(
          {
            status,
            type: typeFilter,
            reason: reasonFilter || undefined,
            q: debouncedQ || undefined,
            hideDuplicates,
            limit,
          },
          forceRefresh
        );
        setData(res as QuarantineResponse);
      } catch (err: any) {
        showToast(err?.message || "Karantina kayıtları yüklenemedi", "err");
      } finally {
        setLoading(false);
      }
    },
    [status, typeFilter, reasonFilter, debouncedQ, hideDuplicates, limit, showToast]
  );

  useEffect(() => {
    loadList(false);
  }, [loadList]);

  const handleRestore = async (item: StreamItem) => {
    setActionId(item.id);
    try {
      await api.restoreQuarantineStream(item.id);
      showToast(`"${item.title}" kurtarıldı ve aktif edildi`, "ok");
      await loadList(true);
      onChanged?.();
    } catch (err: any) {
      showToast(err?.message || "Kurtarma başarısız", "err");
    } finally {
      setActionId(null);
    }
  };

  const handleDeactivate = async (item: StreamItem) => {
    setActionId(item.id);
    try {
      await api.updateStream({ id: item.id, status: "inactive" });
      showToast(`"${item.title}" pasife alındı (silinmedi)`, "ok");
      await loadList(true);
      onChanged?.();
    } catch (err: any) {
      showToast(err?.message || "Durum güncellenemedi", "err");
    } finally {
      setActionId(null);
    }
  };

  const qBucket = data?.byStatus?.quarantined;
  const iBucket = data?.byStatus?.inactive;
  const allBucket = data?.byStatus?.all;
  const activeBucket = status === "quarantined" ? qBucket : status === "inactive" ? iBucket : allBucket;
  const items = data?.items || [];
  const totalFiltered = data?.total || 0;

  return (
    <div className="space-y-5">
      {/* Header Banner */}
      <div className="glass-panel rounded-2xl p-5 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-start gap-3.5 min-w-0">
          <div className="p-2.5 rounded-xl bg-amber-500/15 border border-amber-400/30 text-amber-300 shrink-0">
            <ShieldAlert className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <h2 className="text-lg font-extrabold text-white tracking-tight">
              Karantina &amp; Pasif Yayınlar
            </h2>
            <p className="text-xs text-slate-400 mt-0.5 leading-relaxed">
              Karantinaya alınan veya pasife düşen tüm film, dizi, canlı TV, haber ve radyo kayıtları gerekçesiyle birlikte burada tutulur — hiçbir kayıt silinmez.
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={() => loadList(true)}
          disabled={loading}
          className="px-3.5 py-2 rounded-xl border border-white/15 bg-black/55 hover:bg-white/10 text-xs font-semibold text-slate-200 inline-flex items-center gap-2 transition disabled:opacity-50"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin text-amber-300" : ""}`} />
          <span>Yenile</span>
        </button>
      </div>

      {/* Primary Status Tabs */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <button
          type="button"
          onClick={() => {
            setStatus("quarantined");
            setReasonFilter("");
          }}
          className={`rounded-2xl p-4 border text-left transition-all ${
            status === "quarantined"
              ? "bg-amber-500/15 border-amber-400/45 shadow-lg shadow-amber-950/30"
              : "bg-black/45 border-white/10 hover:border-amber-400/30"
          }`}
        >
          <div className="text-[11px] font-mono text-amber-300">Karantinada (Aktif İzleme)</div>
          <div className="text-2xl font-black text-white tabular-nums mt-1">
            {(qBucket?.total ?? 0).toLocaleString("tr-TR")}
          </div>
          <div className="text-[11px] text-slate-400 mt-1">
            {(qBucket?.live_tv ?? 0)} Canlı · {(qBucket?.movie ?? 0)} Film · {(qBucket?.series ?? 0)} Dizi
          </div>
        </button>

        <button
          type="button"
          onClick={() => {
            setStatus("inactive");
            setReasonFilter("");
          }}
          className={`rounded-2xl p-4 border text-left transition-all ${
            status === "inactive"
              ? "bg-rose-500/15 border-rose-400/45 shadow-lg shadow-rose-950/30"
              : "bg-black/45 border-white/10 hover:border-rose-400/30"
          }`}
        >
          <div className="text-[11px] font-mono text-rose-300">Pasif / Yedek Arşiv</div>
          <div className="text-2xl font-black text-white tabular-nums mt-1">
            {(iBucket?.total ?? 0).toLocaleString("tr-TR")}
          </div>
          <div className="text-[11px] text-slate-400 mt-1">
            {(iBucket?.live_tv ?? 0).toLocaleString("tr-TR")} Canlı · {(data?.movieSummary?.realMissing ?? (iBucket?.movie ?? 0))} gerçek kayıp film ({data?.movieSummary?.duplicateBackups ?? 0} mükerrer yedek)
          </div>
        </button>

        <button
          type="button"
          onClick={() => {
            setStatus("all");
            setReasonFilter("");
          }}
          className={`rounded-2xl p-4 border text-left transition-all ${
            status === "all"
              ? "bg-indigo-500/15 border-indigo-400/45 shadow-lg shadow-indigo-950/30"
              : "bg-black/45 border-white/10 hover:border-indigo-400/30"
          }`}
        >
          <div className="text-[11px] font-mono text-indigo-300">Toplam Karantina + Pasif</div>
          <div className="text-2xl font-black text-white tabular-nums mt-1">
            {(allBucket?.total ?? 0).toLocaleString("tr-TR")}
          </div>
          <div className="text-[11px] text-slate-400 mt-1">
            Tüm türler ve geçmiş sebepler bir arada
          </div>
        </button>
      </div>

      {/* Filters Bar: Type Chips + Search + Reason Dropdown */}
      <div className="glass-panel rounded-2xl p-4 space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          {[
            { id: "all", label: "Tümü", count: activeBucket?.total ?? 0 },
            { id: "live_tv", label: "Canlı TV", count: activeBucket?.live_tv ?? 0 },
            { id: "movie", label: "Filmler", count: activeBucket?.movie ?? 0 },
            { id: "series", label: "Diziler", count: activeBucket?.series ?? 0 },
            { id: "news", label: "Haberler", count: activeBucket?.news ?? 0 },
            {
              id: "program_radio",
              label: "Program / Radyo",
              count: (activeBucket?.program ?? 0) + (activeBucket?.radio ?? 0),
            },
          ].map((chip) => (
            <button
              key={chip.id}
              type="button"
              onClick={() => {
                setTypeFilter(chip.id);
                setLimit(120);
              }}
              className={`px-3 py-1.5 rounded-xl text-xs font-semibold border transition-colors inline-flex items-center gap-1.5 ${
                typeFilter === chip.id
                  ? "bg-amber-500/20 text-amber-200 border-amber-400/40"
                  : "bg-black/50 text-slate-300 border-white/10 hover:text-white hover:border-white/25"
              }`}
            >
              <span>{chip.label}</span>
              <span className="text-[10px] font-mono opacity-80">
                {chip.count.toLocaleString("tr-TR")}
              </span>
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <div className="relative flex-1 min-w-[200px]">
            <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={searchText}
              onChange={(e) => setSearchText(e.target.value)}
              placeholder="Kanal, film, dizi, URL veya sebep ara…"
              className="w-full rounded-xl border border-white/15 bg-black/55 pl-9 pr-3 py-2 text-xs text-slate-100 placeholder-slate-500 outline-none focus:border-amber-400/50"
            />
          </div>

          <select
            aria-label="Karantina sebebi filtresi"
            value={reasonFilter}
            onChange={(e) => setReasonFilter(e.target.value)}
            className="rounded-xl border border-white/15 bg-black/55 px-3 py-2 text-xs text-slate-100 outline-none focus:border-amber-400/50 max-w-full sm:max-w-[360px]"
          >
            <option value="">Tüm Sebepler</option>
            {(data?.topReasons || []).map((r) => (
              <option key={r.reason} value={r.reason}>
                ({r.count}) {r.reason === "__none__" ? "Sebep belirtilmemiş" : r.reason.slice(0, 72)}
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={() => setHideDuplicates((prev) => !prev)}
            className={`px-3 py-2 rounded-xl border text-xs font-semibold transition whitespace-nowrap ${
              hideDuplicates
                ? "bg-emerald-500/15 text-emerald-200 border-emerald-400/40"
                : "bg-black/50 text-slate-300 border-white/15 hover:text-white"
            }`}
          >
            {hideDuplicates ? "Mükerrer Yedekler Gizli" : "Mükerrer Yedekler Görünür"}
          </button>

          {(typeFilter !== "all" || reasonFilter || searchText || !hideDuplicates) && (
            <button
              type="button"
              onClick={() => {
                setTypeFilter("all");
                setReasonFilter("");
                setSearchText("");
                setHideDuplicates(true);
              }}
              className="px-3 py-2 rounded-xl border border-white/15 bg-black/50 text-xs text-slate-300 hover:text-white hover:border-white/30 transition"
            >
              Filtreleri Temizle
            </button>
          )}
        </div>
      </div>

      {/* Results Table */}
      <div className="glass-panel rounded-2xl overflow-hidden">
        <div className="px-5 py-3 border-b border-white/10 flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="font-semibold text-white">
            Gösterilen: {items.length.toLocaleString("tr-TR")} / {totalFiltered.toLocaleString("tr-TR")} kayıt
          </span>
          <span className="text-[11px] text-slate-400 font-mono">
            En son karantinaya alınan veya güncellenen kayıtlar üstte
          </span>
        </div>

        {loading && items.length === 0 ? (
          <div className="py-16 flex items-center justify-center gap-2 text-xs text-slate-400">
            <Loader2 className="w-4 h-4 animate-spin text-amber-400" />
            <span>Karantina listesi yükleniyor…</span>
          </div>
        ) : items.length === 0 ? (
          <div className="py-16 text-center text-xs text-slate-400 space-y-2">
            <AlertTriangle className="w-7 h-7 text-amber-500/50 mx-auto" />
            <div>Bu filtreye uyan karantina veya pasif kayıt bulunamadı.</div>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="text-left uppercase font-mono text-[10px] text-slate-400 bg-black/65 border-b border-white/10">
                <tr>
                  <th className="py-3 px-4">Başlık / Akış</th>
                  <th className="py-3 px-3">Tür</th>
                  <th className="py-3 px-3">Durum</th>
                  <th className="py-3 px-3 min-w-[260px]">Sebep</th>
                  <th className="py-3 px-3">Hata</th>
                  <th className="py-3 px-3">Son Kontrol</th>
                  <th className="py-3 px-4 text-right">İşlemler</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/8">
                {items.map((item) => {
                  const meta = TYPE_META[item.type] || {
                    label: item.type || "Diğer",
                    cls: "bg-slate-500/15 text-slate-300 border-slate-500/30",
                    icon: Waves,
                  };
                  const TypeIcon = meta.icon;
                  const isBusy = actionId === item.id;
                  return (
                    <tr key={item.id} className="hover:bg-white/[0.03] transition-colors align-top">
                      <td className="py-3 px-4 max-w-[280px]">
                        <div className="font-semibold text-slate-100 leading-snug break-words">
                          {item.title}
                        </div>
                        <div className="flex items-center gap-1.5 mt-1 text-[10px] font-mono text-slate-500">
                          <span className="truncate max-w-[210px]" title={item.stream_url}>
                            {item.source || item.stream_url}
                          </span>
                          <a
                            href={item.stream_url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-slate-500 hover:text-indigo-300 shrink-0"
                            title="URL'yi yeni sekmede aç"
                          >
                            <ExternalLink className="w-3 h-3" />
                          </a>
                        </div>
                      </td>

                      <td className="py-3 px-3 whitespace-nowrap">
                        <span
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-lg border text-[10px] font-semibold ${meta.cls}`}
                        >
                          <TypeIcon className="w-3 h-3" />
                          <span>{meta.label}</span>
                        </span>
                      </td>

                      <td className="py-3 px-3 whitespace-nowrap">
                        <div className="flex flex-col items-start gap-1">
                          {item.status === "quarantined" ? (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-amber-500/15 text-amber-300 border border-amber-400/35 text-[10px] font-bold">
                              Karantina
                            </span>
                          ) : (
                            <span className="inline-flex items-center px-2 py-0.5 rounded-lg bg-rose-500/15 text-rose-300 border border-rose-400/30 text-[10px] font-bold">
                              {item.status === "dead" ? "Ölü" : "Pasif"}
                            </span>
                          )}
                          {item.has_active_copy && (
                            <span className="inline-flex items-center px-2 py-0.5 rounded-lg bg-emerald-500/15 text-emerald-300 border border-emerald-400/35 text-[10px] font-semibold">
                              Aktif Kopyası Var
                            </span>
                          )}
                        </div>
                      </td>

                      <td className="py-3 px-3 text-[11px] leading-relaxed text-amber-100/90 max-w-[360px]">
                        {item.quarantine_reason ? (
                          item.quarantine_reason
                        ) : (
                          <span className="text-slate-500 italic">Sebep kaydedilmemiş</span>
                        )}
                      </td>

                      <td className="py-3 px-3 font-mono tabular-nums text-slate-300 whitespace-nowrap">
                        {Number(item.failure_count || 0)}×
                      </td>

                      <td className="py-3 px-3 font-mono text-[11px] text-slate-400 whitespace-nowrap">
                        {formatDateTr(item.quarantined_at || item.last_checked_at || item.updated_at)}
                      </td>

                      <td className="py-3 px-4 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => onPreview(item)}
                            className="px-2 py-1 rounded-lg bg-blue-500/15 hover:bg-blue-500/25 text-blue-300 border border-blue-400/30 text-[11px] inline-flex items-center gap-1 transition"
                            title="Yayını oynatıcında test et"
                          >
                            <Play className="w-3 h-3" />
                            <span>Test</span>
                          </button>

                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => handleRestore(item)}
                            className="px-2 py-1 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-300 border border-emerald-400/35 text-[11px] inline-flex items-center gap-1 transition disabled:opacity-50"
                            title="Aktif kataloğa geri al"
                          >
                            {isBusy ? (
                              <Loader2 className="w-3 h-3 animate-spin" />
                            ) : (
                              <RotateCcw className="w-3 h-3" />
                            )}
                            <span>Kurtar</span>
                          </button>

                          {item.status === "quarantined" && (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => handleDeactivate(item)}
                              className="px-2 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 border border-white/10 text-[11px] inline-flex items-center gap-1 transition disabled:opacity-50"
                              title="Silmeden pasife al"
                            >
                              <PauseCircle className="w-3 h-3" />
                              <span>Pasife Al</span>
                            </button>
                          )}

                          {onOpenTriAgent && (
                            <button
                              type="button"
                              onClick={() => onOpenTriAgent(item)}
                              className="px-2 py-1 rounded-lg bg-violet-500/15 hover:bg-violet-500/25 text-violet-300 border border-violet-400/30 text-[11px] inline-flex items-center gap-1 transition"
                              title="3 AI Konsorsiyumu ile incele"
                            >
                              <BrainCircuit className="w-3 h-3" />
                              <span>3 AI</span>
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {items.length < totalFiltered && (
          <div className="px-5 py-3 border-t border-white/10 flex justify-center bg-black/30">
            <button
              type="button"
              disabled={loading}
              onClick={() => setLimit((prev) => Math.min(prev + 120, 400))}
              className="px-4 py-2 rounded-xl bg-white/5 hover:bg-white/10 border border-white/15 text-xs font-semibold text-slate-200 transition disabled:opacity-50"
            >
              Daha Fazla Göster ({(totalFiltered - items.length).toLocaleString("tr-TR")} kayıt daha)
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
