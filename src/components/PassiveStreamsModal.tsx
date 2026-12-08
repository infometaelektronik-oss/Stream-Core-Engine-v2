import React, { useEffect, useState } from "react";
import {
  X,
  AlertTriangle,
  RotateCcw,
  Trash2,
  Search,
  Loader2,
  CheckCircle2,
  Sparkles,
  ExternalLink,
  ShieldAlert,
  Play,
  Activity,
} from "lucide-react";
import { api, type StreamItem } from "../lib/api-client";

interface Props {
  onClose: () => void;
  onPreview?: (stream: StreamItem) => void;
  onStreamsUpdated?: () => void;
  showToast: (msg: string, type?: "ok" | "err") => void;
}

export function PassiveStreamsModal({ onClose, onPreview, onStreamsUpdated, showToast }: Props) {
  const [streams, setStreams] = useState<any[]>([]);
  const [counts, setCounts] = useState<{ total: number; hardFailed: number; disabled: number }>({
    total: 0,
    hardFailed: 0,
    disabled: 0,
  });
  const [loading, setLoading] = useState(true);
  const [q, setQ] = useState("");
  const [actionLoading, setActionLoading] = useState<string | null>(null);

  const fetchPassiveStreams = async () => {
    setLoading(true);
    try {
      const data = await api.getPassiveStreams({ q: q || undefined, limit: 150 });
      setStreams(data.streams || []);
      if (data.counts) setCounts(data.counts);
    } catch (err: any) {
      showToast(err.message, "err");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchPassiveStreams();
  }, [q]);

  const handleRevive = async (id?: string, all = false) => {
    setActionLoading(all ? "all" : id || "single");
    try {
      const res = await api.revivePassiveStream({ id, all });
      showToast(all ? `Tüm elenen yayınlar (${res.revivedCount || 0}) aktif edildi!` : "Yayın aktif edildi ve hata sayacı sıfırlandı!", "ok");
      fetchPassiveStreams();
      onStreamsUpdated?.();
    } catch (err: any) {
      showToast(err.message, "err");
    } finally {
      setActionLoading(null);
    }
  };

  const handlePurge = async (id?: string, allHardFailed = false) => {
    setActionLoading(allHardFailed ? "purge_all" : id || "single");
    try {
      const res = await api.purgePassiveStreams({ id, allHardFailed });
      showToast(allHardFailed ? `Tüm kalıcı hatalı yayınlar (${res.purgedCount || 0}) veritabanından silindi!` : "Yayın silindi", "ok");
      fetchPassiveStreams();
      onStreamsUpdated?.();
    } catch (err: any) {
      showToast(err.message, "err");
    } finally {
      setActionLoading(null);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/85 backdrop-blur-md">
      <div className="relative w-full max-w-5xl glass-panel rounded-2xl overflow-hidden shadow-2xl border border-white/15 bg-black/78 backdrop-blur-2xl flex flex-col max-h-[85vh]">
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-white/10 bg-black/60 backdrop-blur-xl shrink-0">
          <div className="flex items-center gap-3">
            <div className="p-2.5 rounded-xl bg-amber-500/10 border border-amber-500/20 text-amber-400">
              <ShieldAlert className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base font-bold text-white flex items-center gap-2">
                <span>Elenen & Pasif Yayınlar Tanı Laboratuvarı</span>
                <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-300 border border-amber-500/30">
                  {counts.total} Elenen Kayıt
                </span>
              </h2>
              <p className="text-xs text-slate-400 mt-0.5">
                Sağlık taramasında veya kazıma sürecinde hata alan, geçici olarak elenmiş veya pasife alınmış yayınları inceleyin ve canlandırın.
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            aria-label="Kapat"
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Toolbar & KPI Stats */}
        <div className="p-4 border-b border-white/10 bg-black/50 flex flex-wrap items-center justify-between gap-3 shrink-0">
          <div className="flex flex-wrap items-center gap-3 text-xs">
            <div className="px-3 py-1.5 rounded-xl bg-red-500/10 border border-red-500/20 text-red-300 font-mono flex items-center gap-1.5">
              <AlertTriangle className="w-3.5 h-3.5 text-red-400" />
              <span>3+ Hata Alan (Kritik): {counts.hardFailed}</span>
            </div>
            <div className="px-3 py-1.5 rounded-xl bg-black/60 border border-white/12 text-slate-300 font-mono">
              Manuel Pasif: {counts.disabled}
            </div>
          </div>

          <div className="flex items-center gap-2">
            <div className="relative">
              <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                placeholder="Elenen akışlarda ara…"
                value={q}
                onChange={(e) => setQ(e.target.value)}
                className="rounded-xl border border-white/15 bg-black/65 pl-8 pr-3 py-1.5 text-xs text-slate-100 placeholder-slate-500 outline-none focus:border-amber-500 w-48"
              />
            </div>

            <button
              onClick={() => handleRevive(undefined, true)}
              disabled={actionLoading !== null || counts.total === 0}
              className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-slate-950 text-xs font-bold inline-flex items-center gap-1.5 transition-all disabled:opacity-50"
            >
              {actionLoading === "all" ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <RotateCcw className="w-3.5 h-3.5" />
              )}
              <span>Tümünü Canlandır</span>
            </button>

            <button
              onClick={() => handlePurge(undefined, true)}
              disabled={actionLoading !== null || counts.hardFailed === 0}
              className="px-3 py-1.5 rounded-xl bg-red-500/20 hover:bg-red-500/30 text-red-300 border border-red-500/30 text-xs font-semibold inline-flex items-center gap-1.5 transition-all disabled:opacity-50"
            >
              {actionLoading === "purge_all" ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Trash2 className="w-3.5 h-3.5" />
              )}
              <span>Kalıcı Hatalıları Sil</span>
            </button>
          </div>
        </div>

        {/* Table Content */}
        <div className="flex-1 overflow-auto p-4">
          {loading ? (
            <div className="py-16 text-center text-slate-500 text-xs flex flex-col items-center gap-2">
              <Loader2 className="w-6 h-6 animate-spin text-amber-400" />
              <span>Elenen akışlar taranıyor…</span>
            </div>
          ) : streams.length === 0 ? (
            <div className="py-16 text-center text-slate-500 text-xs flex flex-col items-center gap-2">
              <CheckCircle2 className="w-8 h-8 text-emerald-400 mb-1" />
              <span className="font-semibold text-slate-200">Hiçbir Elenen Yayın Bulunmadı!</span>
              <span className="text-slate-400">Tüm akışlar otonom motor tarafından aktif durumda tutuluyor.</span>
            </div>
          ) : (
            <table className="w-full text-left text-xs border-collapse">
              <thead>
                <tr className="border-b border-white/10 text-slate-400 font-mono text-[11px] uppercase tracking-wider">
                  <th className="py-2.5 px-3">Yayın Adı</th>
                  <th className="py-2.5 px-3">Kategori</th>
                  <th className="py-2.5 px-3">Hata Sayısı</th>
                  <th className="py-2.5 px-3">Durum</th>
                  <th className="py-2.5 px-3">Kaynak</th>
                  <th className="py-2.5 px-3">Son Kontrol</th>
                  <th className="py-2.5 px-3 text-right">Eylemler</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/5">
                {streams.map((s) => (
                  <tr key={s.id} className="hover:bg-white/[0.02] transition-colors">
                    <td className="py-2.5 px-3">
                      <div className="flex items-center gap-2 max-w-xs">
                        <button
                          onClick={() => onPreview?.(s)}
                          className="p-1 rounded bg-slate-800 text-slate-300 hover:text-emerald-400 hover:bg-slate-700 transition-colors shrink-0"
                          title="Canlı Tünelle Önizle"
                        >
                          <Play className="w-3 h-3 fill-current" />
                        </button>
                        <div className="truncate font-medium text-slate-200" title={s.title}>
                          {s.title || "İsimsiz Akış"}
                        </div>
                      </div>
                    </td>
                    <td className="py-2.5 px-3 text-slate-400 whitespace-nowrap">
                      {s.category || "Diğer"}
                    </td>
                    <td className="py-2.5 px-3 whitespace-nowrap">
                      <span
                        className={`px-2 py-0.5 rounded font-mono text-[11px] font-bold ${
                          s.failure_count >= 3
                            ? "bg-red-500/20 text-red-400 border border-red-500/30"
                            : "bg-amber-500/20 text-amber-300 border border-amber-500/30"
                        }`}
                      >
                        {s.failure_count} Hata
                      </span>
                    </td>
                    <td className="py-2.5 px-3 whitespace-nowrap">
                      <span className="text-[11px] text-red-400 font-medium">
                        {s.status === "inactive" ? "Pasif" : "Elenmiş"}
                      </span>
                    </td>
                    <td className="py-2.5 px-3 text-slate-400 font-mono text-[11px] max-w-[8rem] truncate">
                      {s.source || "-"}
                    </td>
                    <td className="py-2.5 px-3 text-slate-500 font-mono text-[11px] whitespace-nowrap">
                      {s.last_checked_at ? new Date(s.last_checked_at).toLocaleTimeString("tr-TR") : "-"}
                    </td>
                    <td className="py-2.5 px-3 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          onClick={() => handleRevive(s.id)}
                          disabled={actionLoading === s.id}
                          className="px-2.5 py-1 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-300 border border-emerald-500/30 text-[11px] font-semibold inline-flex items-center gap-1 transition-colors"
                          title="Yayını aktif havuza geri döndür"
                        >
                          {actionLoading === s.id ? (
                            <Loader2 className="w-3 h-3 animate-spin" />
                          ) : (
                            <RotateCcw className="w-3 h-3" />
                          )}
                          <span>Canlandır</span>
                        </button>
                        <button
                          onClick={() => handlePurge(s.id)}
                          className="p-1 rounded-lg bg-slate-800 hover:bg-red-950/40 text-slate-400 hover:text-red-400 border border-white/5 transition-colors"
                          title="Kalıcı Olarak Sil"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  );
}
