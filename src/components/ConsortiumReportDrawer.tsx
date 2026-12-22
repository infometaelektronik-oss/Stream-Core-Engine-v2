import React, { useEffect, useState } from "react";
import {
  X,
  BrainCircuit,
  ShieldCheck,
  RefreshCw,
  Wrench,
  MessageCircle,
  CheckCircle2,
  AlertTriangle,
  Info,
  Loader2,
  Sparkles,
  Bot,
} from "lucide-react";
import { api } from "../lib/api-client";

interface SubAgentReport {
  id: string;
  name: string;
  role: string;
  status: "active" | "completed" | "warning";
  finding: string;
  metric: string;
}

interface MasterAgentAudit {
  id: string;
  name: string;
  modelId: string;
  role: string;
  status: string;
  apiConfigured: boolean;
  score: number;
  summary: string;
  subAgents: SubAgentReport[];
}

interface ConsortiumSystemReport {
  generatedAt: string;
  healthScore: number;
  repairExecuted: boolean;
  diagnostics: {
    totalStreams: number;
    activeStreams: number;
    liveTvActive: number;
    newsCount?: number;
    vodMovies: number;
    vodSeries: number;
    vodForeignSeries?: number;
    vodYesilcam: number;
    vodTurkSinema: number;
    vodFhd: number;
    quarantinedStreams: number;
    deadStreams: number;
    archiveOrgActive: number;
    githubIptvActive: number;
    staleDiscoveryQueries: number;
    activeDiscoveryQueries: number;
    queuedJobs: number;
    runningJobs: number;
    doneJobs: number;
    failedJobs: number;
    missingMetadataVod: number;
    duplicateLiveExcessEstimate: number;
  };
  repairSummary?: {
    deactivatedQueries: number;
    insertedQueries: number;
    deduplicatedLiveRemoved: number;
    purgedDeadStreams: number;
    quarantinedForeignArchive: number;
    backfilledMetadataRows: number;
  };
  masterAgents: MasterAgentAudit[];
  findings: Array<{ severity: "ok" | "warn" | "info"; title: string; detail: string }>;
  summaryText: string;
}

interface Props {
  open: boolean;
  onClose: () => void;
  onAuditCompleted?: () => void;
  showToast: (msg: string, type?: "ok" | "err") => void;
}

export function ConsortiumReportDrawer({ open, onClose, onAuditCompleted, showToast }: Props) {
  const [report, setReport] = useState<ConsortiumSystemReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [auditing, setAuditing] = useState(false);
  const [sendingWhatsapp, setSendingWhatsapp] = useState(false);

  const loadReport = async (forceRefresh = false) => {
    setLoading(true);
    try {
      const res = await api.getConsortiumReport(forceRefresh);
      if (res?.report) setReport(res.report);
    } catch (err: any) {
      showToast(err.message || "Geniş özet raporu yüklenemedi", "err");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (open) {
      void loadReport(true);
    }
  }, [open]);

  if (!open) return null;

  const handleAuditAndRepair = async () => {
    setAuditing(true);
    try {
      const res = await api.runConsortiumAudit(true);
      if (res?.report) setReport(res.report);
      showToast(
        "3 AI Konsorsiyumu & 9 Alt Ajan sistem denetimi ve onarımı başarıyla tamamlandı.",
        "ok"
      );
      onAuditCompleted?.();
    } catch (err: any) {
      showToast(err.message || "Sistem denetimi sırasında hata oluştu", "err");
    } finally {
      setAuditing(false);
    }
  };

  const handleSendWhatsapp = async () => {
    setSendingWhatsapp(true);
    try {
      const res = await api.sendConsortiumWhatsapp();
      showToast(
        res.message || `WhatsApp bildirimi gönderildi (${res.sent} kanal).`,
        res.sent > 0 ? "ok" : "err"
      );
    } catch (err: any) {
      showToast(err.message || "WhatsApp bildirimi gönderilemedi", "err");
    } finally {
      setSendingWhatsapp(false);
    }
  };

  const d = report?.diagnostics;
  const score = report?.healthScore ?? 0;

  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      <div
        className="fixed inset-0 bg-black/75 backdrop-blur-sm"
        onClick={onClose}
      />

      <aside className="relative z-10 w-full max-w-2xl h-full bg-black/82 backdrop-blur-2xl border-l border-white/15 shadow-2xl flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-6 py-4 border-b border-white/10 bg-black/60 backdrop-blur-xl flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-blue-600/30 via-indigo-600/30 to-violet-600/30 border border-indigo-400/35 flex items-center justify-center text-indigo-300 shrink-0">
              <BrainCircuit className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="text-sm sm:text-base font-extrabold text-white truncate">
                  Geniş Özet Raporu
                </h2>
                <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-indigo-500/20 text-indigo-200 border border-indigo-400/30">
                  3 AI + 9 Alt Ajan
                </span>
              </div>
              <p className="text-[11px] font-mono text-slate-400 truncate mt-0.5">
                NVIDIA NIM: Nemotron 3 Ultra 550B · Kimi K3.1 Pro · Qwen 4 35B
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Rapor Penceresini Kapat"
            className="p-2 rounded-xl border border-white/10 bg-slate-900/70 text-slate-300 hover:text-white hover:bg-white/10 transition-colors shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Action Toolbar */}
        <div className="px-6 py-3 border-b border-white/10 bg-black/55 backdrop-blur-md flex flex-wrap items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2">
            <span
              className={`px-2.5 py-1 rounded-lg font-mono text-xs font-bold border ${
                score >= 90
                  ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/30"
                  : score >= 75
                  ? "bg-amber-500/15 text-amber-300 border-amber-500/30"
                  : "bg-rose-500/15 text-rose-300 border-rose-500/30"
              }`}
            >
              Sistem Sağlığı: %{score}
            </span>
            {report?.generatedAt && (
              <span className="text-[11px] font-mono text-slate-500">
                {new Date(report.generatedAt).toLocaleTimeString("tr-TR")}
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => loadReport(true)}
              disabled={loading || auditing}
              className="px-3 py-1.5 rounded-xl border border-indigo-400/20 bg-slate-900/80 hover:bg-indigo-950/60 text-slate-200 text-xs font-semibold inline-flex items-center gap-1.5 transition-colors disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin text-blue-400" : "text-blue-400"}`} />
              <span>Yenile</span>
            </button>

            <button
              type="button"
              onClick={handleSendWhatsapp}
              disabled={sendingWhatsapp}
              className="px-3 py-1.5 rounded-xl border border-emerald-500/30 bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-300 text-xs font-bold inline-flex items-center gap-1.5 transition-colors disabled:opacity-50"
              title="Kayıtlı WhatsApp kanalına geniş özet raporu gönder"
            >
              {sendingWhatsapp ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <MessageCircle className="w-3.5 h-3.5" />
              )}
              <span>WhatsApp&apos;a Gönder</span>
            </button>

            <button
              type="button"
              onClick={handleAuditAndRepair}
              disabled={auditing}
              className="px-3.5 py-1.5 rounded-xl bg-gradient-to-r from-blue-600 via-indigo-600 to-violet-600 hover:from-blue-500 hover:to-violet-500 text-white text-xs font-bold inline-flex items-center gap-1.5 shadow-lg shadow-indigo-950/60 transition-all disabled:opacity-50"
            >
              {auditing ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Wrench className="w-3.5 h-3.5" />
              )}
              <span>{auditing ? "Denetleniyor…" : "Sistemi Denetle & Onar"}</span>
            </button>
          </div>
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 overflow-y-auto p-6 space-y-5">
          {loading && !report ? (
            <div className="py-16 flex flex-col items-center justify-center gap-3 text-slate-400 text-xs">
              <Loader2 className="w-7 h-7 animate-spin text-indigo-400" />
              <span>3 AI Konsorsiyumu &amp; 9 Alt Ajan sistem raporu hazırlanıyor…</span>
            </div>
          ) : report && d ? (
            <>
              {/* Repair Execution Banner */}
              {report.repairSummary && (
                <div className="p-4 rounded-2xl border border-emerald-500/35 bg-emerald-500/10 space-y-2">
                  <div className="flex items-center gap-2 text-xs font-bold text-emerald-300">
                    <Sparkles className="w-4 h-4 shrink-0" />
                    <span>Otonom Onarım Tamamlandı</span>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-[11px] font-mono text-slate-200">
                    <div className="p-2 rounded-lg bg-black/30 border border-white/5">
                      Tekrarlı Canlı Silinen:{" "}
                      <span className="text-emerald-300 font-bold">{report.repairSummary.deduplicatedLiveRemoved}</span>
                    </div>
                    <div className="p-2 rounded-lg bg-black/30 border border-white/5">
                      Ölü Akış Tasfiyesi:{" "}
                      <span className="text-emerald-300 font-bold">{report.repairSummary.purgedDeadStreams}</span>
                    </div>
                    <div className="p-2 rounded-lg bg-black/30 border border-white/5">
                      Kapatılan Eski Sorgu:{" "}
                      <span className="text-emerald-300 font-bold">{report.repairSummary.deactivatedQueries}</span>
                    </div>
                    <div className="p-2 rounded-lg bg-black/30 border border-white/5">
                      Yabancı Arşiv Karantina:{" "}
                      <span className="text-amber-300 font-bold">{report.repairSummary.quarantinedForeignArchive}</span>
                    </div>
                    <div className="p-2 rounded-lg bg-black/30 border border-white/5">
                      Metaveri Güncellenen:{" "}
                      <span className="text-blue-300 font-bold">{report.repairSummary.backfilledMetadataRows}</span>
                    </div>
                    <div className="p-2 rounded-lg bg-black/30 border border-white/5">
                      Yeni AI Keşif Hedefi:{" "}
                      <span className="text-indigo-300 font-bold">{report.repairSummary.insertedQueries}</span>
                    </div>
                  </div>
                </div>
              )}

              {/* DB Breakdown Metrics */}
              <div className="rounded-2xl border border-white/12 bg-black/55 backdrop-blur-xl p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-bold uppercase tracking-wider font-mono text-slate-200">
                    Katalog &amp; Veritabanı Dağılımı
                  </h3>
                  <span className="text-[11px] font-mono text-indigo-300">
                    Toplam {d.totalStreams.toLocaleString("tr-TR")} Kayıt
                  </span>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs">
                  <div className="p-2.5 rounded-xl bg-black/55 border border-white/10">
                    <div className="text-[10px] text-slate-400 font-mono">Aktif Yayın</div>
                    <div className="text-base font-black text-emerald-300 font-mono tabular-nums mt-0.5">
                      {d.activeStreams.toLocaleString("tr-TR")}
                    </div>
                  </div>
                  <div className="p-2.5 rounded-xl bg-black/55 border border-white/10">
                    <div className="text-[10px] text-slate-400 font-mono">Canlı TV (Saf)</div>
                    <div className="text-base font-black text-blue-300 font-mono tabular-nums mt-0.5">
                      {d.liveTvActive.toLocaleString("tr-TR")}
                    </div>
                  </div>
                  <div className="p-2.5 rounded-xl bg-black/55 border border-white/10">
                    <div className="text-[10px] text-slate-400 font-mono">Haberler &amp; Bülten</div>
                    <div className="text-base font-black text-sky-300 font-mono tabular-nums mt-0.5">
                      {(d.newsCount ?? 0).toLocaleString("tr-TR")}
                    </div>
                  </div>
                  <div className="p-2.5 rounded-xl bg-black/55 border border-white/10">
                    <div className="text-[10px] text-slate-400 font-mono">Filmler (VOD)</div>
                    <div className="text-base font-black text-indigo-300 font-mono tabular-nums mt-0.5">
                      {d.vodMovies.toLocaleString("tr-TR")}
                    </div>
                  </div>
                  <div className="p-2.5 rounded-xl bg-black/55 border border-white/10">
                    <div className="text-[10px] text-slate-400 font-mono">Dizi Bölümleri</div>
                    <div className="text-base font-black text-violet-300 font-mono tabular-nums mt-0.5">
                      {d.vodSeries.toLocaleString("tr-TR")}
                    </div>
                  </div>
                  <div className="p-2.5 rounded-xl bg-black/55 border border-white/10">
                    <div className="text-[10px] text-slate-400 font-mono">Yabancı / Platform</div>
                    <div className="text-base font-black text-fuchsia-300 font-mono tabular-nums mt-0.5">
                      {(d.vodForeignSeries ?? 0).toLocaleString("tr-TR")}
                    </div>
                  </div>
                  <div className="p-2.5 rounded-xl bg-black/55 border border-white/10">
                    <div className="text-[10px] text-slate-400 font-mono">Yeşilçam (50-89)</div>
                    <div className="text-base font-black text-amber-300 font-mono tabular-nums mt-0.5">
                      {d.vodYesilcam.toLocaleString("tr-TR")}
                    </div>
                  </div>
                  <div className="p-2.5 rounded-xl bg-black/55 border border-white/10">
                    <div className="text-[10px] text-slate-400 font-mono">Güncel Türk Sinema</div>
                    <div className="text-base font-black text-cyan-300 font-mono tabular-nums mt-0.5">
                      {d.vodTurkSinema.toLocaleString("tr-TR")}
                    </div>
                  </div>
                  <div className="p-2.5 rounded-xl bg-black/55 border border-white/10">
                    <div className="text-[10px] text-slate-400 font-mono">Karantina / Ölü</div>
                    <div className="text-base font-black text-rose-300 font-mono tabular-nums mt-0.5">
                      {(d.quarantinedStreams + d.deadStreams).toLocaleString("tr-TR")}
                    </div>
                  </div>
                  <div className="p-2.5 rounded-xl bg-black/55 border border-white/10">
                    <div className="text-[10px] text-slate-400 font-mono">Kuyruk (Bekleyen)</div>
                    <div className="text-base font-black text-slate-200 font-mono tabular-nums mt-0.5">
                      {d.queuedJobs.toLocaleString("tr-TR")}
                    </div>
                  </div>
                </div>
              </div>

              {/* System Findings */}
              <div className="space-y-2">
                <h3 className="text-xs font-bold uppercase tracking-wider font-mono text-slate-300">
                  Konsorsiyum Denetim Bulguları
                </h3>
                {report.findings.map((f, idx) => (
                  <div
                    key={idx}
                    className={`p-3.5 rounded-xl border text-xs flex items-start gap-3 ${
                      f.severity === "ok"
                        ? "border-emerald-500/25 bg-emerald-500/5"
                        : f.severity === "warn"
                        ? "border-amber-500/30 bg-amber-500/10"
                        : "border-indigo-400/25 bg-indigo-500/5"
                    }`}
                  >
                    {f.severity === "ok" ? (
                      <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                    ) : f.severity === "warn" ? (
                      <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                    ) : (
                      <Info className="w-4 h-4 text-blue-400 shrink-0 mt-0.5" />
                    )}
                    <div className="min-w-0">
                      <div className="font-bold text-white">{f.title}</div>
                      <div className="text-slate-300 mt-0.5 leading-relaxed">{f.detail}</div>
                    </div>
                  </div>
                ))}
              </div>

              {/* 3 Master AIs + 9 Sub-Agents */}
              <div className="space-y-4">
                <h3 className="text-xs font-bold uppercase tracking-wider font-mono text-slate-300">
                  3 Ana Yapay Zeka &amp; 9 Alt Ajan Raporu
                </h3>

                {report.masterAgents.map((agent) => (
                  <div
                    key={agent.id}
                    className="rounded-2xl border border-white/12 bg-black/55 backdrop-blur-xl p-4 space-y-3"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <div className="w-8 h-8 rounded-xl bg-indigo-500/20 border border-indigo-400/30 text-indigo-300 flex items-center justify-center shrink-0">
                          <Bot className="w-4 h-4" />
                        </div>
                        <div className="min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="text-sm font-bold text-white">{agent.name}</span>
                            <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-slate-800 text-slate-300 border border-white/10">
                              {agent.modelId}
                            </span>
                          </div>
                          <div className="text-[11px] text-slate-400 truncate">{agent.role}</div>
                        </div>
                      </div>

                      <span className="px-2.5 py-1 rounded-lg bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 font-mono text-xs font-bold">
                        Skor: %{agent.score}
                      </span>
                    </div>

                    <p className="text-xs text-slate-300 leading-relaxed">{agent.summary}</p>

                    <div className="grid grid-cols-1 gap-2 pt-2 border-t border-white/5">
                      {agent.subAgents.map((sub) => (
                        <div
                          key={sub.id}
                          className="p-2.5 rounded-xl bg-black/55 border border-white/10 flex items-start justify-between gap-3 text-xs"
                        >
                          <div className="min-w-0">
                            <div className="font-semibold text-slate-100 flex items-center gap-1.5">
                              <ShieldCheck
                                className={`w-3.5 h-3.5 shrink-0 ${
                                  sub.status === "warning" ? "text-amber-400" : "text-emerald-400"
                                }`}
                              />
                              <span>{sub.name}</span>
                            </div>
                            <div className="text-[11px] text-slate-400 mt-0.5">{sub.finding}</div>
                          </div>
                          <span
                            className={`shrink-0 px-2 py-0.5 rounded-md font-mono text-[10px] font-bold border ${
                              sub.status === "warning"
                                ? "bg-amber-500/15 text-amber-300 border-amber-500/30"
                                : "bg-blue-500/15 text-blue-300 border-blue-400/25"
                            }`}
                          >
                            {sub.metric}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </>
          ) : null}
        </div>
      </aside>
    </div>
  );
}
