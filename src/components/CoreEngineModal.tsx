import React, { useState, useEffect } from "react";
import {
  X,
  FileCode2,
  Play,
  CheckCircle2,
  Copy,
  Download,
  ShieldCheck,
  Loader2,
  Terminal,
  ExternalLink,
  Layers,
  Sparkles,
} from "lucide-react";
import { api } from "../lib/api-client";

interface Props {
  onClose: () => void;
  showToast: (msg: string, type?: "ok" | "err") => void;
}

interface CoreEngineData {
  ok: boolean;
  filename: string;
  sha256: string;
  sizeBytes: number;
  lineCount: number;
  locations: Array<{ name: string; path: string; exists: boolean }>;
  platforms: Array<{ name: string; url: string; category: string; activeCount: number }>;
  code: string;
  downloadUrl: string;
}

export function CoreEngineModal({ onClose, showToast }: Props) {
  const [loading, setLoading] = useState(true);
  const [data, setData] = useState<CoreEngineData | null>(null);
  const [copiedCode, setCopiedCode] = useState(false);
  const [copiedHash, setCopiedHash] = useState(false);
  const [running, setRunning] = useState(false);
  const [runningPyMc, setRunningPyMc] = useState(false);
  const [runLogs, setRunLogs] = useState<string[] | null>(null);
  const [pyStatus, setPyStatus] = useState<any | null>(null);
  const [viewCodeTab, setViewCodeTab] = useState<"platforms" | "media_crawler_py" | "code" | "locations">("platforms");

  useEffect(() => {
    loadSource();
  }, []);

  const loadSource = async (forceRefresh = false) => {
    try {
      setLoading(true);
      const [res, py] = await Promise.all([
        api.getCoreEngineSource(forceRefresh),
        api.getMediaCrawlerPyStatus(forceRefresh).catch(() => null),
      ]);
      setData(res);
      if (py) setPyStatus(py);
    } catch (err: any) {
      showToast(err.message, "err");
    } finally {
      setLoading(false);
    }
  };

  const copyCode = () => {
    if (!data?.code) return;
    navigator.clipboard.writeText(data.code);
    setCopiedCode(true);
    setTimeout(() => setCopiedCode(false), 2500);
    showToast("Kaynak kod panoya kopyalandı", "ok");
  };

  const copyHash = () => {
    if (!data?.sha256) return;
    navigator.clipboard.writeText(data.sha256);
    setCopiedHash(true);
    setTimeout(() => setCopiedHash(false), 2500);
    showToast("SHA256 parmak izi kopyalandı", "ok");
  };

  const handleRunEngine = async () => {
    try {
      setRunning(true);
      setRunLogs(["CossTMEngine (D-Smart Go, Digiturk/TOD, Turkcell TV+, Netflix, Gain, BluTV) başlatılıyor..."]);
      const res = await api.runTask("core_engine", { maxPages: 2 });
      setRunLogs([
        res.message || "CossTMEngine taraması tamamlandı.",
        `Taranan sayfa: ${res.result?.pagesScanned ?? 0} · Keşfedilen: ${res.result?.itemsDiscovered ?? 0} · Eklenen akış: ${res.result?.streamsAdded ?? 0}`,
      ]);
      await loadSource(true);
      showToast(res.message || "CossTMEngine taraması tamamlandı!", "ok");
    } catch (err: any) {
      setRunLogs((prev) => [...(prev || []), `Hata: ${err.message}`]);
      showToast(err.message, "err");
    } finally {
      setRunning(false);
    }
  };

  const handleRunMediaCrawlerPy = async () => {
    try {
      setRunningPyMc(true);
      setRunLogs(["Bağımsız media_crawler.py modülü başlatılıyor..."]);
      const res = await api.runMediaCrawlerPy({ pages: 1, enqueue: true });
      setRunLogs([
        res.message,
        ...(res.items || []).slice(0, 10).map((it) => `[${it.platform}] ${it.title} (${it.audio_lang}) -> ${it.link}`),
      ]);
      await loadSource(true);
      showToast(res.message, "ok");
    } catch (err: any) {
      setRunLogs((prev) => [...(prev || []), `Hata: ${err.message}`]);
      showToast(err.message || "media_crawler.py çalıştırılamadı", "err");
    } finally {
      setRunningPyMc(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-md animate-in fade-in duration-200">
      <div className="relative w-full max-w-3xl rounded-2xl border border-white/15 bg-black/78 backdrop-blur-2xl p-6 shadow-2xl flex flex-col max-h-[90vh]">
        {/* Header */}
        <div className="flex items-center justify-between pb-4 border-b border-white/10">
          <div className="flex items-center gap-3">
            <div className="p-2.5 rounded-xl bg-black/65 border border-emerald-500/20 text-emerald-400 shadow-inner">
              <FileCode2 className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-base font-bold text-white flex items-center gap-2">
                CossTMEngine &amp; Bağımsız media_crawler.py
                <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 font-semibold flex items-center gap-1">
                  <ShieldCheck className="h-3 w-3" />
                  D-Smart / Digiturk / TOD / TV+
                </span>
              </h2>
              <p className="text-xs text-slate-400">
                <code className="text-emerald-400 font-mono">core_stream_engine.py</code> + bağımsız <code className="text-blue-400 font-mono">media_crawler.py</code> modülü
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-white/5 transition-colors"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Verification Status Card */}
        <div className="mt-4 rounded-xl border border-white/12 bg-black/55 p-4">
          <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
            <div className="flex items-center gap-2">
              <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0" />
              <span className="font-semibold text-emerald-300">
                Açık Ayna + TV-Bro + Çerez Kasası Platform Motoru Aktif
              </span>
            </div>
            <div className="flex items-center gap-2 font-mono text-[11px] text-slate-400">
              <span>{data?.sizeBytes || 0} bayt</span>
              <span>•</span>
              <span>{data?.lineCount || 0} satır</span>
            </div>
          </div>

          <div className="mt-2.5 flex items-center justify-between gap-2 border-t border-emerald-500/20 pt-2 text-[11px] font-mono text-slate-400">
            <span className="truncate">
              SHA256: <code className="text-slate-300">{data?.sha256 || "..."}</code>
            </span>
            <button
              onClick={copyHash}
              className="hover:text-white text-emerald-400 shrink-0 flex items-center gap-1 transition-colors"
            >
              <Copy className="h-3 w-3" />
              {copiedHash ? "Kopyalandı" : "Kopyala"}
            </button>
          </div>
        </div>

        {/* Navigation Tabs */}
        <div className="flex flex-wrap items-center gap-2 mt-4 border-b border-white/5 pb-2 text-xs">
          <button
            onClick={() => setViewCodeTab("platforms")}
            className={`px-3 py-1.5 rounded-lg font-medium transition-colors flex items-center gap-1.5 ${
              viewCodeTab === "platforms"
                ? "bg-slate-800 text-white font-semibold"
                : "text-slate-400 hover:text-slate-200"
            }`}
          >
            <Sparkles className="h-3.5 w-3.5 text-amber-400" />
            Platformlar ({data?.platforms.length || 6})
          </button>
          <button
            onClick={() => setViewCodeTab("media_crawler_py")}
            className={`px-3 py-1.5 rounded-lg font-medium transition-colors flex items-center gap-1.5 ${
              viewCodeTab === "media_crawler_py"
                ? "bg-slate-800 text-white font-semibold"
                : "text-slate-400 hover:text-slate-200"
            }`}
          >
            <Play className="h-3.5 w-3.5 text-blue-400" />
            media_crawler.py ({pyStatus?.archiveCount || 0})
          </button>
          <button
            onClick={() => setViewCodeTab("code")}
            className={`px-3 py-1.5 rounded-lg font-medium transition-colors flex items-center gap-1.5 ${
              viewCodeTab === "code"
                ? "bg-slate-800 text-white font-semibold"
                : "text-slate-400 hover:text-slate-200"
            }`}
          >
            <Terminal className="h-3.5 w-3.5 text-emerald-400" />
            Kaynak Kod (.py)
          </button>
          <button
            onClick={() => setViewCodeTab("locations")}
            className={`px-3 py-1.5 rounded-lg font-medium transition-colors flex items-center gap-1.5 ${
              viewCodeTab === "locations"
                ? "bg-slate-800 text-white font-semibold"
                : "text-slate-400 hover:text-slate-200"
            }`}
          >
            <Layers className="h-3.5 w-3.5 text-indigo-400" />
            Modül Konumları
          </button>
        </div>

        {/* Tab Content Body */}
        <div className="flex-1 overflow-y-auto py-3 space-y-4 pr-1">
          {loading && !data ? (
            <div className="py-12 flex items-center justify-center gap-2 text-xs text-slate-400">
              <Loader2 className="w-4 h-4 animate-spin text-emerald-400" />
              <span>Motor verileri yükleniyor…</span>
            </div>
          ) : null}

          {viewCodeTab === "platforms" && (
            <div className="space-y-2">
              <p className="text-xs text-slate-400">
                D-Smart Go, Digiturk / beIN / TOD, Turkcell TV+, Netflix, Gain ve BluTV platformları için anlık aktif veritabanı yayın sayıları:
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1">
                {(data?.platforms || []).map((p) => (
                  <div
                    key={p.name}
                    className="flex flex-col justify-between p-3 rounded-xl border border-white/10 bg-black/55 hover:border-white/20 transition-colors"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <span className="text-xs font-bold text-white">{p.name}</span>
                        <div className="text-[11px] text-slate-400 mt-0.5">{p.category}</div>
                      </div>
                      <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-slate-800 text-slate-300 border border-white/5 tabular-nums">
                        {p.activeCount > 0 ? `${p.activeCount} Aktif Yayın` : "Hazır / 0"}
                      </span>
                    </div>
                    <div className="mt-2.5 pt-2 border-t border-white/5 flex items-center justify-between text-[11px] font-mono">
                      <a
                        href={p.url}
                        target="_blank"
                        rel="noreferrer"
                        className="text-indigo-400 hover:underline flex items-center gap-1 truncate max-w-[200px]"
                      >
                        {p.url}
                        <ExternalLink className="h-2.5 w-2.5 shrink-0" />
                      </a>
                      <span className="text-emerald-400 text-[10px]">Aktif Hedef</span>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {viewCodeTab === "media_crawler_py" && (
            <div className="space-y-3">
              <div className="p-3.5 rounded-xl border border-blue-500/25 bg-blue-500/10 flex flex-wrap items-center justify-between gap-3">
                <div className="text-xs space-y-1">
                  <div className="font-bold text-white">Bağımsız media_crawler.py Modülü</div>
                  <div className="text-slate-300 font-mono text-[11px]">
                    {pyStatus?.exists ? `Hazır (${pyStatus.lineCount} satır)` : "Bulunamadı"} · Arşiv: {pyStatus?.archiveFile || "yerli_arsiv.txt"} ({pyStatus?.archiveCount || 0} kayıt)
                  </div>
                </div>
                <button
                  type="button"
                  onClick={handleRunMediaCrawlerPy}
                  disabled={runningPyMc}
                  className="px-3.5 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-bold inline-flex items-center gap-1.5 disabled:opacity-50"
                >
                  {runningPyMc ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5 fill-current" />}
                  <span>media_crawler.py Bağımsız Çalıştır</span>
                </button>
              </div>
              {pyStatus?.archivePreview?.length > 0 && (
                <div className="rounded-xl border border-white/10 bg-black/60 p-3 space-y-1.5 max-h-60 overflow-y-auto font-mono text-[11px]">
                  {pyStatus.archivePreview.slice(0, 20).map((it: any, idx: number) => (
                    <div key={idx} className="flex items-center justify-between gap-2 border-b border-white/5 pb-1 last:border-0">
                      <span className="text-slate-200 truncate">[{it.platform}] {it.title}</span>
                      <a href={it.link} target="_blank" rel="noreferrer" className="text-blue-400 hover:underline shrink-0">
                        Aç
                      </a>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {viewCodeTab === "code" && (
            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs text-slate-400 pb-1">
                <span>Dosya: <code className="text-white font-mono">src/lib/core_stream_engine.py</code></span>
                <button
                  onClick={copyCode}
                  className="flex items-center gap-1 text-slate-300 hover:text-white transition-colors font-mono"
                >
                  <Copy className="h-3 w-3" />
                  {copiedCode ? "Kopyalandı" : "Tüm Kodu Kopyala"}
                </button>
              </div>
              <div className="rounded-xl border border-white/10 bg-black/70 p-4 font-mono text-xs text-slate-300 overflow-x-auto max-h-[380px] leading-relaxed selection:bg-emerald-500/30">
                <pre>{data?.code || "Kod yükleniyor..."}</pre>
              </div>
            </div>
          )}

          {viewCodeTab === "locations" && (
            <div className="space-y-2">
              <p className="text-xs text-slate-400">
                Aktif Python motor dosyalarının sistemdeki modül konumları:
              </p>
              <div className="space-y-2 pt-1">
                {(data?.locations || []).map((loc) => (
                  <div
                    key={loc.path}
                    className="flex items-center justify-between p-3 rounded-xl border border-white/10 bg-black/55 font-mono text-xs"
                  >
                    <div className="flex items-center gap-2">
                      <FileCode2 className="h-4 w-4 text-emerald-400 shrink-0" />
                      <span className="text-white font-bold">{loc.name}</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <code className="text-[11px] text-slate-400 bg-black/70 px-2 py-0.5 rounded border border-white/10">
                        {loc.path}
                      </code>
                      <span className="text-[10px] text-emerald-400 font-bold px-1.5 py-0.5 bg-emerald-500/10 rounded">
                        {loc.exists ? "Mevcut" : "Eksik"}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Live Run Logs Console */}
          {runLogs && (
            <div className="rounded-xl border border-white/10 bg-black/90 p-3 font-mono text-xs space-y-1">
              <div className="flex items-center justify-between text-slate-400 border-b border-white/10 pb-1.5 mb-1.5">
                <span className="flex items-center gap-1.5 text-emerald-400 font-bold">
                  <Terminal className="h-3.5 w-3.5" />
                  Tarama Çıktısı (Live Console Log)
                </span>
                <button
                  onClick={() => setRunLogs(null)}
                  className="text-[10px] text-slate-500 hover:text-slate-300"
                >
                  Temizle
                </button>
              </div>
              <div className="max-h-36 overflow-y-auto space-y-1 text-slate-300 text-[11px]">
                {runLogs.map((log, idx) => (
                  <div key={idx} className="leading-snug">
                    {log}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Footer Actions */}
        <div className="pt-4 border-t border-white/10 flex flex-wrap items-center justify-between gap-3">
          <a
            href="/download/core-stream-engine.py"
            download="core_stream_engine.py"
            className="inline-flex items-center gap-2 rounded-xl border border-white/10 bg-slate-900 hover:bg-slate-800 text-slate-200 px-3.5 py-2 text-xs font-semibold transition-colors"
          >
            <Download className="h-3.5 w-3.5 text-blue-400" />
            Dosyayı İndir (.py)
          </a>

          <div className="flex items-center gap-2">
            <button
              onClick={handleRunEngine}
              disabled={running}
              className="inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-emerald-500 to-teal-500 hover:from-emerald-400 hover:to-teal-400 disabled:opacity-50 text-slate-950 font-bold px-4 py-2 text-xs transition-all shadow-md shadow-emerald-500/20"
            >
              {running ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  Platformlar Taranıyor...
                </>
              ) : (
                <>
                  <Play className="h-3.5 w-3.5 fill-current" />
                  CossTMEngine Çalıştır
                </>
              )}
            </button>
            <button
              onClick={onClose}
              className="rounded-xl border border-white/10 bg-slate-900/80 hover:bg-slate-800 text-slate-300 px-4 py-2 text-xs font-semibold transition-colors"
            >
              Kapat
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
