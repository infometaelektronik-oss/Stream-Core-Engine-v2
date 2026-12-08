import React, { useEffect, useState } from "react";
import {
  X,
  Activity,
  RefreshCw,
  Loader2,
  Play,
  CheckCircle2,
  Clock,
  AlertCircle,
  ExternalLink,
} from "lucide-react";
import { api } from "../lib/api-client";

interface Props {
  onClose: () => void;
  onWorked?: () => void;
  showToast: (msg: string, type?: "ok" | "err") => void;
}

export function CrawlJobsModal({ onClose, onWorked, showToast }: Props) {
  const [loading, setLoading] = useState(true);
  const [runningWorker, setRunningWorker] = useState(false);
  const [statusFilter, setStatusFilter] = useState<string>("queued");
  const [counts, setCounts] = useState<Record<string, number>>({
    queued: 0,
    running: 0,
    done: 0,
    failed: 0,
    skipped: 0,
  });
  const [jobs, setJobs] = useState<any[]>([]);

  const loadJobs = async (status = statusFilter) => {
    setLoading(true);
    try {
      const data = await api.getJobs({ status, limit: 150 });
      setCounts(data.counts || {});
      setJobs(data.jobs || []);
    } catch (err: any) {
      showToast(err.message, "err");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadJobs(statusFilter);
  }, [statusFilter]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  const handleRunWorkerNow = async () => {
    setRunningWorker(true);
    try {
      const res = await api.runTask("worker");
      showToast(
        `Kuyruk işlendi: ${res?.result?.pages || 0} sayfa tarandı, ${res?.result?.inserted || 0} yeni akış eklendi.`,
        "ok"
      );
      await loadJobs(statusFilter);
      if (onWorked) onWorked();
    } catch (err: any) {
      showToast(err.message, "err");
    } finally {
      setRunningWorker(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/85 backdrop-blur-md">
      <div className="relative w-full max-w-4xl rounded-2xl overflow-hidden shadow-2xl border border-white/15 bg-black/78 backdrop-blur-2xl flex flex-col max-h-[85vh]">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 px-6 py-4 border-b border-white/10 bg-black/60 backdrop-blur-xl shrink-0">
          <div className="flex items-center gap-3">
            <div className="p-2.5 rounded-xl bg-amber-500/10 border border-amber-500/20 text-amber-400">
              <Activity className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base font-bold text-white flex items-center gap-2">
                <span>Kuyrukta İşlenen Yayınlar &amp; İşçiler</span>
                <span className="text-[11px] font-mono px-2 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30">
                  {counts.queued || 0} Bekleyen
                </span>
              </h2>
              <p className="text-xs text-slate-400 mt-0.5">
                Keşif ve tarama kuyruğundaki URL&apos;ler, çalışma durumları ve işçi hataları
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleRunWorkerNow}
              disabled={runningWorker}
              className="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold inline-flex items-center gap-1.5 transition disabled:opacity-50"
            >
              {runningWorker ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Play className="w-3.5 h-3.5 fill-current" />
              )}
              Kuyruğu Şimdi İşle
            </button>
            <button
              type="button"
              onClick={() => loadJobs(statusFilter)}
              className="p-2 rounded-lg text-slate-300 hover:bg-white/10 border border-white/10 transition"
              title="Yenile"
            >
              <RefreshCw className={`w-4 h-4 ${loading ? "animate-spin" : ""}`} />
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Kapat"
              className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 transition"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Filter Tabs */}
        <div className="flex flex-wrap items-center gap-2 px-6 py-3 border-b border-white/10 bg-black/50 text-xs">
          {[
            { id: "queued", label: `Kuyrukta (${counts.queued || 0})` },
            { id: "running", label: `İşleniyor (${counts.running || 0})` },
            { id: "done", label: `Tamamlanan (${counts.done || 0})` },
            { id: "failed", label: `Hatalı (${counts.failed || 0})` },
            { id: "all", label: "Tümü" },
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setStatusFilter(tab.id)}
              className={`px-3 py-1.5 rounded-lg font-semibold transition border ${
                statusFilter === tab.id
                  ? "bg-amber-500/20 text-amber-300 border-amber-500/40"
                  : "bg-slate-900 text-slate-400 border-white/5 hover:text-white"
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {/* Job List */}
        <div className="flex-1 overflow-y-auto p-4 space-y-2">
          {loading ? (
            <div className="flex items-center justify-center py-12 text-slate-400 text-xs gap-2">
              <Loader2 className="w-4 h-4 animate-spin text-amber-400" />
              Kuyruk kayıtları yükleniyor...
            </div>
          ) : jobs.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-12 text-slate-500 text-xs gap-2">
              <CheckCircle2 className="w-8 h-8 text-emerald-500/50" />
              <span>Bu filtrede iş kaydı bulunmuyor.</span>
            </div>
          ) : (
            jobs.map((job) => (
              <div
                key={job.id}
                className="flex flex-wrap items-center justify-between gap-3 p-3 rounded-xl bg-black/55 border border-white/10 text-xs"
              >
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex items-center gap-2">
                    {job.status === "done" ? (
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                    ) : job.status === "failed" ? (
                      <AlertCircle className="w-3.5 h-3.5 text-rose-400 shrink-0" />
                    ) : (
                      <Clock className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                    )}
                    <span className="font-mono text-slate-200 truncate">
                      {job.url}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-500 pl-5">
                    <span>Derinlik: {job.depth}</span>
                    <span>Deneme: {job.attempts}</span>
                    {job.error && (
                      <span className="text-rose-400">{job.error}</span>
                    )}
                  </div>
                </div>
                <a
                  href={job.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 transition shrink-0"
                  title="Hedefi aç"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                </a>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
