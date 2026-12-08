import React, { useEffect, useState } from "react";
import { X, Download, Copy, Check, FileDown, ShieldCheck, Globe, Tv, Sparkles, Loader2 } from "lucide-react";

interface Props {
  onClose: () => void;
  showToast: (msg: string, type?: "ok" | "err") => void;
}

export function M3uExportModal({ onClose, showToast }: Props) {
  const [filterType, setFilterType] = useState<"all" | "live_tv" | "movie" | "series">("all");
  const [onlyTurkish, setOnlyTurkish] = useState(false);
  const [quality, setQuality] = useState<string>("all");
  const [proxied, setProxied] = useState(true);
  const [copied, setCopied] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [previewLines, setPreviewLines] = useState<string[]>([]);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [totalStreams, setTotalStreams] = useState<number>(0);

  // Build target export URL (doğrudan açık — VLC & IPTV oynatıcılar anahtarsız çalışır)
  const queryParams = new URLSearchParams();
  queryParams.set("unlimited", "true");
  if (filterType !== "all") queryParams.set("type", filterType);
  if (onlyTurkish) queryParams.set("country", "TR");
  if (quality !== "all") queryParams.set("quality", quality);
  if (proxied) queryParams.set("proxied", "1");

  const targetFilename =
    filterType === "movie"
      ? "filmler-arsivi.m3u"
      : filterType === "series"
      ? "diziler-arsivi.m3u"
      : onlyTurkish
      ? "turk-kanallari-master.m3u"
      : "core-stream-engine-master-all.m3u";

  const exportUrl =
    typeof window !== "undefined"
      ? `${window.location.origin}/api/public/v1/playlist.m3u?${queryParams.toString()}`
      : `/api/public/v1/playlist.m3u?${queryParams.toString()}`;

  const downloadUrl = `${exportUrl}&download=1&filename=${encodeURIComponent(targetFilename)}`;

  useEffect(() => {
    setLoadingPreview(true);
    fetch(exportUrl)
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.text();
      })
      .then((text) => {
        if (!text.trimStart().startsWith("#EXTM3U")) {
          throw new Error("Geçersiz M3U içeriği");
        }
        const lines = text.split("\n");
        const countMatch = text.match(/#EXT-X-STREAM-COUNT:(\d+)/);
        if (countMatch) setTotalStreams(parseInt(countMatch[1], 10));
        setPreviewLines(lines.slice(0, 35));
      })
      .catch(() => {
        setPreviewLines(["#EXTM3U", "# Hata: Önizleme yüklenemedi."]);
      })
      .finally(() => setLoadingPreview(false));
  }, [filterType, onlyTurkish, quality, proxied]);

  const handleCopy = () => {
    navigator.clipboard.writeText(exportUrl);
    setCopied(true);
    showToast("M3U bağlantısı panoya kopyalandı!", "ok");
    setTimeout(() => setCopied(false), 2000);
  };

  const handleDownload = async () => {
    setDownloading(true);
    try {
      const res = await fetch(downloadUrl);
      if (!res.ok) {
        throw new Error(`Sunucu yanıt hatası (${res.status})`);
      }
      const text = await res.text();
      if (!text.trimStart().startsWith("#EXTM3U")) {
        throw new Error("Alınan yanıt geçerli bir #EXTM3U çalma listesi değil.");
      }

      const blob = new Blob([text], { type: "audio/x-mpegurl;charset=utf-8" });
      const blobUrl = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = blobUrl;
      a.download = targetFilename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(blobUrl), 2500);
      showToast(`${targetFilename} gerçek .m3u dosyası olarak indirildi (VLC hazır)!`, "ok");
    } catch (err: any) {
      showToast(err?.message || "M3U dosyası indirilemedi", "err");
    } finally {
      setDownloading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/85 backdrop-blur-md">
      <div className="relative w-full max-w-3xl glass-panel rounded-2xl overflow-hidden shadow-2xl border border-white/15 bg-black/78 backdrop-blur-2xl">
        {/* Modal Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-white/10 bg-black/60 backdrop-blur-xl">
          <div className="flex items-center gap-3">
            <div className="p-2.5 rounded-xl bg-emerald-500/10 border border-emerald-500/20 text-emerald-400">
              <FileDown className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base font-bold text-white flex items-center gap-2">
                <span>M3U Çalma Listesi İndirme ve Dışa Aktarma</span>
                <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 font-bold">
                  Sınırsız / VLC &amp; IPTV Hazır
                </span>
              </h2>
              <p className="text-xs text-slate-400 mt-0.5">
                VLC Player, Smart TV, TiviMate ve IPTV cihazları için doğrudan #EXTM3U formatında (.m3u) dosya indirin.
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

        {/* Modal Content */}
        <div className="p-6 space-y-5 max-h-[75vh] overflow-y-auto">
          {/* Options Grid */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
            {/* Filter 1: Type */}
            <div className="space-y-1.5">
              <label className="font-semibold text-slate-300 flex items-center gap-1.5">
                <Tv className="w-3.5 h-3.5 text-emerald-400" />
                İçerik Kapsamı
              </label>
              <select
                className="w-full rounded-xl border border-white/15 bg-black/65 px-3.5 py-2.5 text-slate-100 outline-none focus:border-emerald-500"
                value={filterType}
                onChange={(e) => setFilterType(e.target.value as any)}
              >
                <option value="all">Tümü (Canlı Kanallar + Filmler + Diziler - Sınırsız)</option>
                <option value="live_tv">Yalnızca Canlı TV Kanalları</option>
                <option value="movie">Yalnızca Sinema Filmleri (VOD)</option>
                <option value="series">Yalnızca Diziler (VOD)</option>
              </select>
            </div>

            {/* Filter 2: Quality */}
            <div className="space-y-1.5">
              <label className="font-semibold text-slate-300 flex items-center gap-1.5">
                <Sparkles className="w-3.5 h-3.5 text-amber-400" />
                Çözünürlük & Kalite
              </label>
              <select
                className="w-full rounded-xl border border-white/15 bg-black/65 px-3.5 py-2.5 text-slate-100 outline-none focus:border-emerald-500"
                value={quality}
                onChange={(e) => setQuality(e.target.value)}
              >
                <option value="all">Tüm Kaliteler (FHD, HD, SD)</option>
                <option value="1080P">Sadece 1080P Full HD</option>
                <option value="720P">Sadece 720P HD</option>
                <option value="480P">Sadece 480P SD</option>
              </select>
            </div>

            {/* Filter 3: Country */}
            <div className="space-y-1.5">
              <label className="font-semibold text-slate-300 flex items-center gap-1.5">
                <Globe className="w-3.5 h-3.5 text-indigo-400" />
                Bölge Seçimi
              </label>
              <div className="flex items-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setOnlyTurkish(!onlyTurkish)}
                  className={`flex-1 py-2 px-3 rounded-xl border text-xs font-semibold flex items-center justify-center gap-2 transition-all ${
                    onlyTurkish
                      ? "bg-red-500/20 text-red-300 border-red-500/40"
                      : "bg-slate-900 border-white/10 text-slate-400 hover:text-white"
                  }`}
                >
                  <span>🇹🇷</span>
                  <span>{onlyTurkish ? "Yalnızca Türk Kanalları Aktif" : "Tüm Dünya (Global)"}</span>
                </button>
              </div>
            </div>

            {/* Filter 4: Proxy Tunnel */}
            <div className="space-y-1.5">
              <label className="font-semibold text-slate-300 flex items-center gap-1.5">
                <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
                CORS & Tünel Koruması
              </label>
              <div className="flex items-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setProxied(!proxied)}
                  className={`flex-1 py-2 px-3 rounded-xl border text-xs font-semibold flex items-center justify-center gap-2 transition-all ${
                    proxied
                      ? "bg-emerald-500/20 text-emerald-300 border-emerald-500/40"
                      : "bg-slate-900 border-white/10 text-slate-400 hover:text-white"
                  }`}
                >
                  <ShieldCheck className="w-3.5 h-3.5" />
                  <span>{proxied ? "CSE Akıllı CORS Tüneli (Önerilen)" : "Doğrudan CDN Linkleri"}</span>
                </button>
              </div>
            </div>
          </div>

          {/* IPTV Device Compatibility Guide */}
          <div className="p-3.5 rounded-xl bg-black/55 border border-white/12 text-xs space-y-2">
            <div className="font-semibold text-emerald-400 flex items-center gap-1.5">
              <ShieldCheck className="w-4 h-4" />
              <span>IPTV & Oynatıcı Kurulum Rehberi (TiviMate, VLC, Smart IPTV)</span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-[11px] text-slate-300">
              <div className="p-2.5 rounded-lg bg-black/40 border border-white/5 space-y-1">
                <span className="font-bold text-white block">TiviMate & IPTV Smarters</span>
                <p className="text-slate-400 leading-tight">
                  Çalma Listesi Ekle &gt; M3U Çalma Listesi &gt; Yukarıdaki M3U Linkini yapıştırın. Tüm Türk kanalları ve VOD içerikler tünel üzerinden engelsiz yüklenir.
                </p>
              </div>
              <div className="p-2.5 rounded-lg bg-black/40 border border-white/5 space-y-1">
                <span className="font-bold text-white block">VLC Media Player</span>
                <p className="text-slate-400 leading-tight">
                  Medya &gt; Ağ Akışı Aç (Ctrl+N) &gt; M3U URL'sini yapıştırın veya ".m3u İndir" butonuna basarak dosyayı doğrudan VLC ile açın.
                </p>
              </div>
              <div className="p-2.5 rounded-lg bg-black/40 border border-white/5 space-y-1">
                <span className="font-bold text-white block">Smart TV / Kodi / Diğer</span>
                <p className="text-slate-400 leading-tight">
                  CSE Tüneli tüm segmentleri mutlak HTTPS linkleriyle sunar. Karma içerik (Mixed Content) ve CORS engeline takılmadan çalışır.
                </p>
              </div>
            </div>
          </div>

          {/* Live Preview Box */}
          <div className="space-y-2">
            <div className="flex items-center justify-between text-xs">
              <span className="font-bold text-slate-300 flex items-center gap-2">
                <span>Canlı M3U Dosya Önizlemesi</span>
                {totalStreams > 0 && (
                  <span className="text-[11px] font-mono text-emerald-400 bg-emerald-500/10 px-2 py-0.5 rounded-md border border-emerald-500/20">
                    {totalStreams.toLocaleString("tr-TR")} Yayın Hazır
                  </span>
                )}
              </span>
              <span className="text-slate-500 font-mono text-[11px]">İlk 35 satır gösteriliyor</span>
            </div>

            <div className="rounded-xl bg-black/80 border border-white/10 p-4 font-mono text-[11px] text-emerald-400 max-h-48 overflow-y-auto space-y-1">
              {loadingPreview ? (
                <div className="text-slate-500 py-4 text-center">M3U dosyası oluşturuluyor…</div>
              ) : (
                previewLines.map((line, idx) => (
                  <div key={idx} className="truncate">
                    <span className="text-slate-600 select-none mr-2 w-5 inline-block text-right">
                      {idx + 1}
                    </span>
                    <span
                      className={
                        line.startsWith("#EXTINF")
                          ? "text-teal-300"
                          : line.startsWith("#")
                          ? "text-amber-400"
                          : "text-slate-300"
                      }
                    >
                      {line}
                    </span>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>

        {/* Modal Footer */}
        <div className="flex flex-wrap items-center justify-between gap-3 px-6 py-4 border-t border-white/10 bg-black/65 backdrop-blur-xl">
          <div className="text-xs text-slate-400 font-mono truncate max-w-xs">
            {exportUrl}
          </div>

          <div className="flex items-center gap-2.5">
            <button
              onClick={handleCopy}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 border border-white/10 transition-all active:scale-[0.98]"
            >
              {copied ? <Check className="w-4 h-4 text-emerald-400" /> : <Copy className="w-4 h-4" />}
              <span>{copied ? "Kopyalandı!" : "M3U Linkini Kopyala"}</span>
            </button>

            <button
              onClick={handleDownload}
              disabled={downloading}
              className="inline-flex items-center gap-2 px-5 py-2 text-xs font-bold rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 transition-all shadow-md shadow-emerald-500/20 active:scale-[0.98] disabled:opacity-60"
            >
              {downloading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}
              <span>{downloading ? "İndiriliyor..." : "M3U Dosyası İndir (.m3u)"}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
