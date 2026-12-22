import React, { useState } from "react";
import {
  X,
  Sparkles,
  Bot,
  BrainCircuit,
  CheckCircle2,
  Loader2,
  RefreshCw,
  Gauge,
  ArrowRight,
  ShieldCheck,
  Zap,
} from "lucide-react";
import { api, type StreamItem } from "../lib/api-client";

interface Props {
  stream?: StreamItem | null;
  initialStream?: StreamItem | null;
  onClose: () => void;
  onSuccess?: () => void;
  onStreamResolved?: () => void;
  showToast: (msg: string, type?: "ok" | "err") => void;
}

export function TriAgentModal({
  stream: propStream,
  initialStream,
  onClose,
  onSuccess,
  onStreamResolved,
  showToast,
}: Props) {
  const stream = propStream || initialStream;
  const [analyzing, setAnalyzing] = useState(false);
  const [batchAnalyzing, setBatchAnalyzing] = useState(false);
  const [batchCount, setBatchCount] = useState(15);
  const [batchResults, setBatchResults] = useState<any[]>([]);
  const [consensusData, setConsensusData] = useState<any | null>(null);

  const notifyResolved = () => {
    if (onSuccess) onSuccess();
    if (onStreamResolved) onStreamResolved();
  };

  const runAnalysis = async () => {
    if (!stream) return;
    setAnalyzing(true);
    try {
      const res = await api.triResolveStream({
        id: stream.id,
        stream_url: stream.stream_url,
        title: stream.title,
        source: stream.source || undefined,
        apply: true,
      });
      setConsensusData(res.consensus);
      showToast(`✨ 3 Yapay Zeka Konsensüsü sağlandı: "${res.consensus.finalTitle}"`, "ok");
      notifyResolved();
    } catch (err: any) {
      showToast(err.message, "err");
    } finally {
      setAnalyzing(false);
    }
  };

  const runBatchConsensus = async () => {
    setBatchAnalyzing(true);
    try {
      const res = await api.triResolveBatch(batchCount);
      setBatchResults(res.result?.results || []);
      showToast(`✨ ${res.result?.updated || 0} akış 3 Yapay Zeka Konsensüsü ile başarıyla yeniden düzenlendi!`, "ok");
      notifyResolved();
    } catch (err: any) {
      showToast(err.message, "err");
    } finally {
      setBatchAnalyzing(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/85 backdrop-blur-md">
      <div className="relative w-full max-w-4xl glass-panel rounded-2xl overflow-hidden shadow-2xl border border-white/15 bg-black/78 backdrop-blur-2xl flex flex-col max-h-[85vh]">
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-white/10 bg-black/60 backdrop-blur-xl shrink-0">
          <div className="flex items-center gap-3">
            <div className="p-2.5 rounded-xl bg-indigo-500/10 border border-indigo-500/20 text-indigo-400">
              <BrainCircuit className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base font-bold text-white flex items-center gap-2">
                <span>3 Yapay Zeka Ajan Konsorsiyumu</span>
                <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-gradient-to-r from-blue-500/20 via-emerald-500/20 to-purple-500/20 text-indigo-300 border border-indigo-500/30">
                  NVIDIA NIM: Nemotron 3 Ultra 550B + Kimi K3.1 Pro + Qwen 4 35B
                </span>
              </h2>
              <p className="text-xs text-slate-400 mt-0.5">
                3 Ana Yapay Zeka ve toplam 9 uzman alt ajan ortak konsensüs oylamasıyla akışları ayrıştırır.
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

        {/* Modal Body */}
        <div className="p-6 space-y-6 overflow-y-auto flex-1">
          {/* Active 3 Agents + 9 Sub-Agents Row */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            {/* Agent 1 */}
            <div className="p-3.5 rounded-xl bg-black/55 border border-white/12 space-y-2">
              <div className="flex items-center gap-3">
                <div className="h-8 w-8 rounded-lg bg-blue-500/20 text-blue-400 border border-blue-500/30 flex items-center justify-center font-bold text-xs shrink-0">
                  NU
                </div>
                <div className="min-w-0">
                  <div className="text-xs font-bold text-white truncate">Nemotron 3 Ultra 550B</div>
                  <div className="text-[11px] text-blue-400 font-mono">CDN &amp; Akış Analizi</div>
                </div>
              </div>
              <div className="text-[10px] text-slate-400 font-mono space-y-0.5 border-t border-white/5 pt-2">
                <div>• CDN &amp; HLS Manifest Alt Ajanı</div>
                <div>• Search &amp; URL Context Alt Ajanı</div>
                <div>• 1→Son Bölüm İzleme Alt Ajanı</div>
              </div>
            </div>

            {/* Agent 2 */}
            <div className="p-3.5 rounded-xl bg-black/55 border border-white/12 space-y-2">
              <div className="flex items-center gap-3">
                <div className="h-8 w-8 rounded-lg bg-purple-500/20 text-purple-400 border border-purple-500/30 flex items-center justify-center font-bold text-xs shrink-0">
                  R1
                </div>
                <div className="min-w-0">
                  <div className="text-xs font-bold text-white truncate">Kimi K3.1 Pro (NIM)</div>
                  <div className="text-[11px] text-purple-400 font-mono">RTÜK, Sinema &amp; Ölü Koruması</div>
                </div>
              </div>
              <div className="text-[10px] text-slate-400 font-mono space-y-0.5 border-t border-white/5 pt-2">
                <div>• Yayıncı Grubu Denetim Alt Ajanı</div>
                <div>• Yeşilçam vs Güncel Sinema Alt Ajanı</div>
                <div>• 3x Ölü Yayın Tasfiye Alt Ajanı</div>
              </div>
            </div>

            {/* Agent 3 */}
            <div className="p-3.5 rounded-xl bg-black/55 border border-white/12 space-y-2">
              <div className="flex items-center gap-3">
                <div className="h-8 w-8 rounded-lg bg-emerald-500/20 text-emerald-400 border border-emerald-500/30 flex items-center justify-center font-bold text-xs shrink-0">
                  L3
                </div>
                <div className="min-w-0">
                  <div className="text-xs font-bold text-white truncate">Qwen 4 35B (NIM)</div>
                  <div className="text-[11px] text-emerald-400 font-mono">Taksonomi &amp; Tekilleştirme</div>
                </div>
              </div>
              <div className="text-[10px] text-slate-400 font-mono space-y-0.5 border-t border-white/5 pt-2">
                <div>• Taksonomi &amp; İsim Temizleme Alt Ajanı</div>
                <div>• Tekrar &amp; Ayna Birleştirme Alt Ajanı</div>
                <div>• Yayın Yılı &amp; Yayıncı Alt Ajanı</div>
              </div>
            </div>
          </div>

          {/* Single Stream Target Box (if opened from stream) */}
          {stream && (
            <div className="p-4 rounded-xl bg-black/55 border border-white/10 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
                <div>
                  <span className="text-slate-400">İncelenen Akış:</span>
                  <div className="font-bold text-slate-100 text-sm mt-0.5">{stream.title}</div>
                  <div className="text-slate-500 font-mono text-[11px] truncate max-w-md mt-0.5">
                    {stream.stream_url}
                  </div>
                </div>

                <button
                  onClick={runAnalysis}
                  disabled={analyzing}
                  className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold inline-flex items-center gap-2 transition-all shadow-md shadow-indigo-500/20 disabled:opacity-50"
                >
                  {analyzing ? <Loader2 className="w-4 h-4 animate-spin" /> : <Zap className="w-4 h-4" />}
                  <span>{analyzing ? "3 Ajan Analiz Ediyor…" : "Konsorsiyumu Çalıştır"}</span>
                </button>
              </div>

              {/* Consensus Result Cards */}
              {consensusData && (
                <div className="mt-4 pt-4 border-t border-white/10 space-y-4">
                  {/* Consensus Header */}
                  <div className="p-3.5 rounded-xl bg-emerald-500/10 border border-emerald-500/20 flex flex-wrap items-center justify-between gap-3 text-xs">
                    <div className="flex items-center gap-2.5">
                      <CheckCircle2 className="w-5 h-5 text-emerald-400 shrink-0" />
                      <div>
                        <div className="font-bold text-white text-sm">
                          {consensusData.finalTitle}
                        </div>
                        <div className="text-emerald-400/90 text-[11px] font-mono mt-0.5">
                          {consensusData.finalCategory} · {consensusData.finalQuality} · {consensusData.finalCountry}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-2">
                      <span className="text-[11px] text-slate-400 font-mono">Konsensüs Skoru:</span>
                      <span className="px-2.5 py-1 rounded-lg bg-emerald-500/20 text-emerald-300 font-bold font-mono text-xs border border-emerald-500/30">
                        %{consensusData.consensusScore}
                      </span>
                    </div>
                  </div>

                  {/* 3 Agents Detailed Reasoning + Sub-Agents Output */}
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
                    {consensusData.agents?.map((agent: any, i: number) => (
                      <div
                        key={i}
                        className="p-3 rounded-xl bg-black/40 border border-white/5 space-y-2"
                      >
                        <div className="font-bold text-slate-200 flex items-center justify-between">
                          <span>{agent.agentName}</span>
                          <span className="text-[10px] font-mono text-emerald-400">
                            %{Math.round((agent.confidence || 0.95) * 100)}
                          </span>
                        </div>
                        <div className="text-indigo-300 font-semibold">{agent.title}</div>
                        <div className="text-[11px] text-slate-400 leading-relaxed">
                          {agent.reasoning}
                        </div>
                        {Array.isArray(agent.subAgents) && agent.subAgents.length > 0 && (
                          <div className="pt-2 border-t border-white/5 space-y-1">
                            {agent.subAgents.map((sub: any) => (
                              <div key={sub.id} className="text-[10px] text-slate-400 flex items-center justify-between gap-2">
                                <span className="truncate">{sub.name}</span>
                                <span className="font-mono text-emerald-400 shrink-0">{sub.metric}</span>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Batch Restructuring Section */}
          <div className="p-4 rounded-xl bg-black/55 border border-white/10 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-xs font-bold text-slate-200 uppercase font-mono tracking-wider">
                  Toplu Akış Düzenleme ve Ayrıştırma Motoru
                </h3>
                <p className="text-xs text-slate-400 mt-0.5">
                  Veritabanında ismi bozuk, bilinmeyen veya elenmiş yayınları 3 yapay zekanın ortak kararıyla otomatik olarak onarın ve isimlendirin.
                </p>
              </div>

              <div className="flex items-center gap-2">
                <select
                  value={batchCount}
                  onChange={(e) => setBatchCount(Number(e.target.value))}
                  className="rounded-lg border border-white/15 bg-black/65 text-slate-200 text-xs px-2.5 py-1.5 outline-none font-mono"
                >
                  <option value={10}>10 Akış</option>
                  <option value={20}>20 Akış</option>
                  <option value={35}>35 Akış</option>
                  <option value={50}>50 Akış</option>
                </select>

                <button
                  onClick={runBatchConsensus}
                  disabled={batchAnalyzing}
                  className="px-4 py-2 rounded-xl bg-purple-600 hover:bg-purple-500 text-white text-xs font-bold inline-flex items-center gap-2 transition-all shadow-md shadow-purple-500/20 disabled:opacity-50"
                >
                  {batchAnalyzing ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
                  <span>{batchAnalyzing ? "Ajanlar Çalışıyor…" : "Toplu Konsensüsü Başlat"}</span>
                </button>
              </div>
            </div>

            {/* Batch Results Preview */}
            {batchResults.length > 0 && (
              <div className="mt-3 rounded-xl bg-black/50 border border-white/5 p-3 space-y-2 max-h-48 overflow-y-auto text-xs font-mono">
                {batchResults.map((r, i) => (
                  <div key={i} className="flex items-center justify-between gap-3 border-b border-white/5 pb-1.5 last:border-0">
                    <div className="flex items-center gap-2 truncate">
                      <span className="text-slate-500 line-through truncate max-w-[10rem]">{r.oldTitle}</span>
                      <ArrowRight className="w-3 h-3 text-emerald-400 shrink-0" />
                      <span className="text-emerald-300 font-bold truncate">{r.newTitle}</span>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <span className="text-slate-400 text-[11px]">{r.category}</span>
                      <span className="px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-400 text-[10px]">
                        %{r.score}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
