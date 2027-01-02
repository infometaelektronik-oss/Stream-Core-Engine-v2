import React, { useState, useEffect } from "react";
import {
  X,
  GitBranch,
  Github,
  UploadCloud,
  Download,
  CheckCircle2,
  AlertTriangle,
  Loader2,
  Copy,
  ExternalLink,
  Terminal,
  ShieldCheck,
  FileCode2,
} from "lucide-react";
import { api } from "../lib/api-client";

interface Props {
  onClose: () => void;
  showToast: (msg: string, type?: "ok" | "err") => void;
}

interface GitStatusData {
  ok: boolean;
  repo: string;
  remoteUrl: string;
  branch: string;
  lastCommit: string;
  hasUncommittedChanges: boolean;
  uncommittedStatus: string;
  exportBundleUrl: string;
  exportZipUrl: string;
}

export function GithubSyncModal({ onClose, showToast }: Props) {
  const [loading, setLoading] = useState(true);
  const [status, setStatus] = useState<GitStatusData | null>(null);
  const [token, setToken] = useState("");
  const [pushing, setPushing] = useState(false);
  const [pushResult, setPushResult] = useState<{ ok: boolean; message?: string; output?: string; error?: string } | null>(null);
  const [copiedCmd, setCopiedCmd] = useState(false);

  useEffect(() => {
    loadStatus();
  }, []);

  const loadStatus = async () => {
    try {
      setLoading(true);
      const res = await api.getGithubStatus();
      setStatus(res);
    } catch (err: any) {
      showToast(err.message, "err");
    } finally {
      setLoading(false);
    }
  };

  const handlePush = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token.trim()) {
      showToast("Lütfen GitHub Personal Access Token (PAT) girin", "err");
      return;
    }

    try {
      setPushing(true);
      setPushResult(null);
      const res = await api.pushToGithub(token.trim());
      setPushResult(res);
      showToast("Kodlar GitHub'a başarıyla yüklendi!", "ok");
      loadStatus();
    } catch (err: any) {
      setPushResult({ ok: false, error: err.message });
      showToast(err.message, "err");
    } finally {
      setPushing(false);
    }
  };

  const copyManualCommand = () => {
    const cmd = `git push https://${token || "<GITHUB_TOKEN>"}@github.com/infometaelektronik-oss/Stream-Core-Engine-v2.git main`;
    navigator.clipboard.writeText(cmd);
    setCopiedCmd(true);
    setTimeout(() => setCopiedCmd(false), 2500);
    showToast("Terminal komutu panoya kopyalandı", "ok");
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-md animate-in fade-in duration-200">
      <div className="relative w-full max-w-2xl rounded-2xl border border-white/15 bg-black/78 backdrop-blur-2xl p-6 shadow-2xl flex flex-col max-h-[90vh]">
        {/* Header */}
        <div className="flex items-center justify-between pb-4 border-b border-white/10">
          <div className="flex items-center gap-3">
            <div className="p-2.5 rounded-xl bg-black/65 border border-white/10 text-white shadow-inner">
              <Github className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-base font-bold text-white flex items-center gap-2">
                GitHub Senkronizasyonu & Geri Yükleme
                <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 font-semibold">
                  Stream-Core-Engine-v2
                </span>
              </h2>
              <p className="text-xs text-slate-400">
                Çekirdek Akış Motoru (core streamENGİNE.py) ve tüm güncel sistem kodlarını yönetin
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

        {/* Scrollable Content */}
        <div className="flex-1 overflow-y-auto py-5 space-y-5 pr-1">
          {/* Active Changes Summary Card */}
          <div className="rounded-xl border border-white/12 bg-black/55 p-4">
            <div className="flex items-start gap-3">
              <ShieldCheck className="h-5 w-5 text-emerald-400 shrink-0 mt-0.5" />
              <div className="space-y-1.5 text-xs text-slate-300">
                <p className="font-semibold text-emerald-300">
                  Yeni Çekilen Dosyalar ve Güncellemeler Yerleştirildi:
                </p>
                <ul className="list-disc list-inside space-y-1 text-slate-400 font-mono text-[11px]">
                  <li>
                    <span className="text-white font-bold">core streamENGİNE.py</span> &rarr; Kök dizine ve <code className="text-emerald-400">src/lib/core_stream_engine.py</code> konumuna yerleştirildi.
                  </li>
                  <li>
                    <span className="text-white font-bold">4 Kademeli VOD Filtresi</span> &rarr; Fragman, özet ve kesitler elendi; canlı TV kanalları ayrıştırıldı.
                  </li>
                  <li>
                    <span className="text-white font-bold">HLS WebVTT Senkronizasyonu</span> &rarr; Altyazı eşleme ve yedek kanal yönlendirme devrede.
                  </li>
                  <li>
                    <span className="text-white font-bold">Bilinmeyen Kanal Çözücü</span> &rarr; 6.018 kanalın isim karmaşası temizlendi.
                  </li>
                </ul>
              </div>
            </div>
          </div>

          {/* Repo Info Card */}
          <div className="rounded-xl border border-white/10 bg-black/55 p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="text-slate-400 flex items-center gap-1.5">
                <GitBranch className="h-3.5 w-3.5 text-indigo-400" />
                Hedef Depo & Dal:
              </span>
              <a
                href={status?.remoteUrl || "https://github.com/infometaelektronik-oss/Stream-Core-Engine-v2"}
                target="_blank"
                rel="noreferrer"
                className="font-mono text-indigo-400 hover:underline flex items-center gap-1 font-semibold"
              >
                infometaelektronik-oss/Stream-Core-Engine-v2:main
                <ExternalLink className="h-3 w-3" />
              </a>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 text-xs border-t border-white/5 pt-2.5">
              <span className="text-slate-400">Son Commit:</span>
              <span className="font-mono text-slate-300 text-[11px] bg-black/65 px-2 py-0.5 rounded border border-white/10">
                {loading ? "Yükleniyor..." : status?.lastCommit || "main"}
              </span>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 text-xs border-t border-white/5 pt-2.5">
              <span className="text-slate-400">Çalışma Ağacı:</span>
              <span className="font-mono text-emerald-400 text-[11px] flex items-center gap-1 font-semibold">
                <CheckCircle2 className="h-3 w-3" />
                {status?.uncommittedStatus || "Temiz (Hazır)"}
              </span>
            </div>
          </div>

          {/* Quick Direct Download Options */}
          <div className="rounded-xl border border-white/10 bg-black/55 p-4 space-y-3">
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-300 flex items-center gap-2">
              <Download className="h-3.5 w-3.5 text-blue-400" />
              Doğrudan Arşiv İndirme (GitHub Alternatifi)
            </h3>
            <p className="text-xs text-slate-400">
              Kodları bilgisayarınıza hemen indirmek veya manuel olarak yüklemek isterseniz hazır paketleri kullanabilirsiniz:
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1">
              <a
                href="/core-stream-engine-latest.zip"
                download="core-stream-engine-latest.zip"
                className="flex items-center justify-center gap-2 rounded-xl border border-blue-500/30 bg-blue-950/30 hover:bg-blue-900/50 text-blue-300 px-3.5 py-2.5 text-xs font-semibold transition-all shadow-sm"
              >
                <FileCode2 className="h-4 w-4 text-blue-400" />
                Güncel Kodları Zip İndir (.zip)
              </a>
              <a
                href="/core-stream-engine.bundle"
                download="core-stream-engine.bundle"
                className="flex items-center justify-center gap-2 rounded-xl border border-purple-500/30 bg-purple-950/30 hover:bg-purple-900/50 text-purple-300 px-3.5 py-2.5 text-xs font-semibold transition-all shadow-sm"
              >
                <GitBranch className="h-4 w-4 text-purple-400" />
                Git Bundle İndir (.bundle)
              </a>
            </div>
          </div>

          {/* Interactive GitHub Push Form */}
          <form onSubmit={handlePush} className="rounded-xl border border-white/12 bg-black/55 p-4 space-y-3">
            <h3 className="text-xs font-bold uppercase tracking-wider text-white flex items-center gap-2">
              <UploadCloud className="h-3.5 w-3.5 text-emerald-400" />
              GitHub'a Otomatik Geri Yükle (Git Push)
            </h3>
            <p className="text-xs text-slate-400">
              GitHub deponuza doğrudan yazabilmemiz için <code>repo</code> veya <code>Contents: Write</code> yetkili GitHub Personal Access Token (PAT) girin:
            </p>

            <div className="space-y-1.5">
              <label className="text-[11px] font-mono text-slate-400 block">
                GitHub Personal Access Token (PAT):
              </label>
              <div className="relative">
                <input
                  type="password"
                  placeholder="ghp_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"
                  value={token}
                  onChange={(e) => setToken(e.target.value)}
                  className="w-full rounded-xl border border-white/15 bg-black/65 px-3.5 py-2.5 font-mono text-xs text-white placeholder-slate-500 focus:border-emerald-500 focus:outline-none focus:ring-1 focus:ring-emerald-500"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
              <button
                type="button"
                onClick={copyManualCommand}
                className="inline-flex items-center gap-1.5 text-xs text-slate-400 hover:text-white transition-colors font-mono"
              >
                <Terminal className="h-3.5 w-3.5 text-amber-400" />
                {copiedCmd ? "Kopyalandı!" : "Manuel terminal komutunu kopyala"}
                <Copy className="h-3 w-3" />
              </button>

              <button
                type="submit"
                disabled={pushing || !token.trim()}
                className="inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-emerald-500 to-teal-500 hover:from-emerald-400 hover:to-teal-400 disabled:opacity-50 text-slate-950 font-bold px-4 py-2 text-xs transition-all shadow-md shadow-emerald-500/20"
              >
                {pushing ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    GitHub'a Yükleniyor...
                  </>
                ) : (
                  <>
                    <UploadCloud className="h-3.5 w-3.5" />
                    GitHub'a Şimdi Yükle (Push)
                  </>
                )}
              </button>
            </div>

            {/* Push Output Result Banner */}
            {pushResult && (
              <div
                className={`mt-3 rounded-xl p-3 text-xs font-mono border ${
                  pushResult.ok
                    ? "bg-emerald-950/40 border-emerald-500/30 text-emerald-300"
                    : "bg-red-950/40 border-red-500/30 text-red-300"
                }`}
              >
                <div className="flex items-center gap-2 font-bold mb-1">
                  {pushResult.ok ? (
                    <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                  ) : (
                    <AlertTriangle className="h-4 w-4 text-red-400" />
                  )}
                  {pushResult.ok ? "Başarıyla Tamamlandı" : "Push Başarısız Oldu"}
                </div>
                <p className="text-[11px] opacity-90">{pushResult.message || pushResult.error}</p>
                {pushResult.output && (
                  <pre className="mt-2 p-2 rounded bg-black/50 text-[10px] overflow-x-auto text-slate-300">
                    {pushResult.output}
                  </pre>
                )}
              </div>
            )}
          </form>
        </div>

        {/* Footer */}
        <div className="pt-4 border-t border-white/10 flex items-center justify-end">
          <button
            onClick={onClose}
            className="rounded-xl border border-white/10 bg-slate-900/80 hover:bg-slate-800 text-slate-300 px-4 py-2 text-xs font-semibold transition-colors"
          >
            Kapat
          </button>
        </div>
      </div>
    </div>
  );
}
