"use client";

import React, { useState, useEffect, useCallback } from "react";
import {
  Globe,
  Tv,
  Monitor,
  Smartphone,
  RotateCw,
  ArrowLeft,
  ArrowRight,
  Search,
  Radio,
  Play,
  Download,
  Trash2,
  Cpu,
  Terminal,
  Sparkles,
  CheckCircle2,
  Database,
  Film,
  Clapperboard,
} from "lucide-react";
import { BrowserView } from "@/components/BrowserView";
import { HlsPlayerModal } from "@/components/HlsPlayerModal";
import {
  cachedJsonFetch,
  browserRequestQueue,
  invalidateApiCache,
} from "@/lib/client-cache-queue";

interface CapturedStream {
  id: string;
  url: string;
  type: "hls" | "dash" | "mp4" | "other";
  title?: string;
  category?: string;
  persistedType?: "live_tv" | "movie" | "series";
  referer?: string;
  cookies?: string;
  userAgent?: string;
  timestamp: string;
  dbSynced?: boolean;
}

const PRESET_URLS = [
  {
    name: "DDizi (Yerli Dizi)",
    url: "https://www.ddizi.tel/",
    targetType: "series" as const,
  },
  {
    name: "HDFilmCehennemi",
    url: "https://www.hdfilmcehennemi.land/",
    targetType: "movie" as const,
  },
  {
    name: "DiziPal 1595",
    url: "https://dizipal1595.com/",
    targetType: "series" as const,
  },
  {
    name: "TRT İzle Canlı",
    url: "https://www.trtizle.com/canli/tv/trt-1",
    targetType: "live_tv" as const,
  },
  {
    name: "Show TV",
    url: "https://www.showtv.com.tr/canli-yayin",
    targetType: "live_tv" as const,
  },
];

export default function BrowsePage() {
  const [urlInput, setUrlInput] = useState("https://www.ddizi.tel/");
  const [currentUrl, setCurrentUrl] = useState("https://www.ddizi.tel/");
  const [history, setHistory] = useState<string[]>(["https://www.ddizi.tel/"]);
  const [historyIndex, setHistoryIndex] = useState(0);
  const [userAgent, setUserAgent] = useState<"tv" | "desktop" | "mobile">("tv");
  const [targetType, setTargetType] = useState<"auto" | "live_tv" | "movie" | "series">("auto");
  const [reloadTrigger, setReloadTrigger] = useState(0);

  const [streams, setStreams] = useState<CapturedStream[]>([]);
  const [selectedStream, setSelectedStream] = useState<CapturedStream | null>(null);
  const [isPlaywrightScanning, setIsPlaywrightScanning] = useState(false);
  const [scanMessage, setScanMessage] = useState<string | null>(null);

  const fetchCapturedStreams = useCallback(async (forceRefresh = false) => {
    try {
      const data = await cachedJsonFetch<{ streams?: CapturedStream[] }>("/api/browse/capture", {
        ttlMs: 10000,
        staleTtlMs: 30000,
        priority: "high",
        forceRefresh,
      });
      setStreams(data.streams || []);
    } catch {}
  }, []);

  useEffect(() => {
    fetchCapturedStreams();
    // Prewarm top portals in background with low priority so switching presets feels instantaneous
    const warmupUrls = [
      "/api/browse/proxy?url=" + encodeURIComponent("https://www.hdfilmcehennemi.land/film/") + "&ua=tv",
      "/api/browse/proxy?url=" + encodeURIComponent("https://www.showtv.com.tr/canli-yayin") + "&ua=tv",
    ];
    for (const u of warmupUrls) {
      void browserRequestQueue.enqueue(() => fetch(u).catch(() => null), {
        key: `warm:${u}`,
        priority: "low",
      });
    }
  }, [fetchCapturedStreams]);

  const handleStreamDetected = useCallback(
    async (streamData: any) => {
      try {
        const res = await browserRequestQueue.enqueue(
          () =>
            fetch("/api/browse/capture", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                url: streamData.url,
                type: streamData.streamType,
                title: streamData.title,
                referer: streamData.referer,
                cookies: streamData.cookies,
                userAgent: streamData.userAgent,
                targetType,
              }),
            }),
          { key: `capture:${streamData.url}`, priority: "high" }
        );
        if (res.ok) {
          const data = await res.json();
          invalidateApiCache(["/api/browse/capture", "/api/console/overview", "/api/console/streams", "/api/console/vod"]);
          if (data.stream) {
            setStreams((prev) => {
              const filtered = prev.filter((s) => s.url !== data.stream.url);
              return [data.stream, ...filtered];
            });
          }
        }
      } catch {}
    },
    [targetType]
  );

  const navigateTo = (url: string, explicitTarget?: "auto" | "live_tv" | "movie" | "series") => {
    let cleanUrl = url.trim();
    if (!cleanUrl) return;
    if (!cleanUrl.startsWith("http://") && !cleanUrl.startsWith("https://")) {
      const looksLikeDomain =
        !/\s/.test(cleanUrl) &&
        (/^[a-z0-9-]+(\.[a-z0-9-]+)+([/:?#].*)?$/i.test(cleanUrl) ||
          /^(localhost|127\.0\.0\.1)(:\d+)?([/:?#].*)?$/i.test(cleanUrl));
      cleanUrl = looksLikeDomain
        ? "https://" + cleanUrl
        : "https://www.bing.com/search?q=" + encodeURIComponent(cleanUrl) + "&setlang=tr";
    }

    if (explicitTarget) {
      setTargetType(explicitTarget);
    }

    const lower = cleanUrl.toLowerCase();
    if (
      lower.includes(".m3u8") ||
      lower.includes(".mp4") ||
      lower.includes(".mpd")
    ) {
      handleStreamDetected({
        url: cleanUrl,
        title: cleanUrl.split("/").pop() || "Doğrudan Medya Akışı",
        referer: cleanUrl,
        userAgent: navigator.userAgent,
      });
      setSelectedStream({
        id: "direct-" + Date.now(),
        url: cleanUrl,
        type: lower.includes(".mp4") ? "mp4" : lower.includes(".mpd") ? "dash" : "hls",
        title: "Doğrudan Medya Testi",
        timestamp: new Date().toISOString(),
        dbSynced: true,
      });
    }

    setUrlInput(cleanUrl);
    setCurrentUrl(cleanUrl);
    setHistory((prev) => [...prev.slice(0, historyIndex + 1), cleanUrl]);
    setHistoryIndex((prev) => prev + 1);
  };

  const handlePlaywrightDeepScan = async () => {
    if (!currentUrl || isPlaywrightScanning) return;
    setIsPlaywrightScanning(true);
    setScanMessage("TV-Bro Çift Modlu Motor (HTTP İnsan + Chrome F12 CDP) akışı analiz ediyor...");
    try {
      const res = await fetch("/api/browse/playwright", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          url: currentUrl,
          timeoutMs: 15000,
          ua: userAgent,
          targetType,
          mode: "auto",
        }),
      });
      const data = await res.json();
      if (res.ok && data.streams) {
        const modeLabel =
          data.engineMode === "http_human"
            ? "HTTP İnsan Motoru"
            : data.engineMode === "cdp_playwright"
            ? `Chrome F12 CDP (${data.cdpEventsCaptured || 0} ağ olayı)`
            : `Hibrit Motor (HTTP + F12 CDP ${data.cdpEventsCaptured || 0} olay)`;
        if (data.streams.length > 0) {
          setStreams((prev) => {
            const existingUrls = new Set(data.streams.map((s: any) => s.url));
            return [...data.streams, ...prev.filter((s) => !existingUrls.has(s.url))];
          });
          setScanMessage(
            `${modeLabel}: ${data.streams.length} akış yakalandı (${data.dbSyncedCount ?? data.streams.length} kayıt Konsol DB'ye işlendi).`
          );
        } else {
          setScanMessage(
            `${modeLabel}: Gizli M3U8/MP4 tetiklenemedi. Sayfa içi oynat butonuna tıklamayı deneyin.`
          );
        }
      } else {
        setScanMessage(data.error || "Derin tarama tamamlanamadı.");
      }
    } catch (err: any) {
      setScanMessage(`Hata: ${err.message}`);
    } finally {
      setIsPlaywrightScanning(false);
    }
  };

  const handleClearStreams = async () => {
    await fetch("/api/browse/capture", { method: "DELETE" });
    invalidateApiCache(["/api/browse/capture"]);
    setStreams([]);
  };

  const handleExportM3U = () => {
    if (streams.length === 0) return;
    let m3u = "#EXTM3U\n";
    streams.forEach((s, idx) => {
      m3u += `#EXTINF:-1 group-title="${s.category || "TV-Bro"}",${s.title || "Akış " + (idx + 1)}\n`;
      if (s.referer) {
        m3u += `#EXTVLCOPT:http-referrer=${s.referer}\n`;
      }
      m3u += `${s.url}\n`;
    });
    const blob = new Blob([m3u], { type: "audio/x-mpegurl" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `tv-bro-streams-${new Date().toISOString().slice(0, 10)}.m3u`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="flex flex-col h-screen bg-transparent text-slate-100 overflow-hidden select-none">
      {/* Top Browser Navigation Toolbar */}
      <header className="flex flex-col border-b border-white/10 bg-black/65 backdrop-blur-xl px-3 py-2 gap-2 shrink-0">
        <div className="flex items-center justify-between gap-2 flex-wrap xl:flex-nowrap">
          <div className="flex items-center gap-2 shrink-0">
            <div className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-gradient-to-r from-cyan-500/20 to-blue-600/20 border border-cyan-500/30">
              <Tv className="w-4 h-4 text-cyan-400" />
              <span className="font-bold text-xs tracking-wide text-white">TV-BRO</span>
              <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-cyan-500/20 text-cyan-300">
                v2
              </span>
            </div>

            <a
              href="/console"
              className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-slate-800/80 hover:bg-slate-700 text-xs font-medium text-slate-300 border border-slate-700 transition-colors whitespace-nowrap"
            >
              <Terminal className="w-3.5 h-3.5 text-emerald-400" />
              Ana Konsol
            </a>
          </div>

          <div className="flex items-center gap-1.5 bg-black/60 border border-white/12 rounded-lg p-1 text-xs">
            <button
              type="button"
              onClick={() => navigateTo(history[Math.max(0, historyIndex - 1)])}
              disabled={historyIndex <= 0}
              className="p-1.5 rounded hover:bg-slate-800 disabled:opacity-30 text-slate-300"
              title="Geri"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => navigateTo(history[Math.min(history.length - 1, historyIndex + 1)])}
              disabled={historyIndex >= history.length - 1}
              className="p-1.5 rounded hover:bg-slate-800 disabled:opacity-30 text-slate-300"
              title="İleri"
            >
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setReloadTrigger((p) => p + 1)}
              className="p-1.5 rounded hover:bg-slate-800 text-slate-300"
              title="Yenile"
            >
              <RotateCw className="w-3.5 h-3.5" />
            </button>
          </div>

          {/* URL Bar */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              navigateTo(urlInput);
            }}
            className="flex-1 min-w-[200px] flex items-center bg-black/65 border border-white/15 rounded-xl px-2.5 py-1.5 focus-within:border-cyan-500/70 transition-colors"
          >
            <Globe className="w-4 h-4 text-slate-500 mr-2 shrink-0" />
            <input
              type="text"
              value={urlInput}
              onChange={(e) => setUrlInput(e.target.value)}
              placeholder="Web sitesi adresi veya doğrudan .m3u8 / .mp4 akış linki girin..."
              className="w-full bg-transparent text-xs font-mono text-slate-200 focus:outline-none placeholder:text-slate-600"
            />
            <button
              type="submit"
              className="ml-2 px-3 py-1 rounded-lg bg-cyan-600 hover:bg-cyan-500 text-white text-xs font-semibold flex items-center gap-1 transition-colors shrink-0"
            >
              <Search className="w-3 h-3" />
              Git
            </button>
          </form>

          {/* Content Target Selector (Sync to Ana Konsol Category) */}
          <div className="flex items-center gap-0.5 bg-black/60 border border-white/12 rounded-lg p-1 text-xs shrink-0">
            <span className="px-1.5 text-[11px] font-semibold text-slate-400">Tür:</span>
            <button
              type="button"
              onClick={() => setTargetType("auto")}
              className={`px-2 py-1 rounded text-[11px] font-medium transition-colors whitespace-nowrap ${
                targetType === "auto" ? "bg-cyan-500/20 text-cyan-300" : "text-slate-400 hover:text-slate-200"
              }`}
            >
              Oto
            </button>
            <button
              type="button"
              onClick={() => setTargetType("live_tv")}
              className={`flex items-center gap-1 px-2 py-1 rounded text-[11px] font-medium transition-colors whitespace-nowrap ${
                targetType === "live_tv" ? "bg-emerald-500/20 text-emerald-300" : "text-slate-400 hover:text-slate-200"
              }`}
            >
              <Radio className="w-3 h-3" />
              Canlı TV
            </button>
            <button
              type="button"
              onClick={() => setTargetType("movie")}
              className={`flex items-center gap-1 px-2 py-1 rounded text-[11px] font-medium transition-colors whitespace-nowrap ${
                targetType === "movie" ? "bg-amber-500/20 text-amber-300" : "text-slate-400 hover:text-slate-200"
              }`}
            >
              <Film className="w-3 h-3" />
              Film
            </button>
            <button
              type="button"
              onClick={() => setTargetType("series")}
              className={`flex items-center gap-1 px-2 py-1 rounded text-[11px] font-medium transition-colors whitespace-nowrap ${
                targetType === "series" ? "bg-purple-500/20 text-purple-300" : "text-slate-400 hover:text-slate-200"
              }`}
            >
              <Clapperboard className="w-3 h-3" />
              Dizi
            </button>
          </div>

          {/* User Agent Switcher */}
          <div className="flex items-center gap-0.5 bg-black/60 border border-white/12 rounded-lg p-1 text-xs shrink-0">
            <button
              type="button"
              onClick={() => setUserAgent("tv")}
              className={`flex items-center gap-1 px-2 py-1 rounded text-[11px] font-medium transition-colors whitespace-nowrap ${
                userAgent === "tv" ? "bg-cyan-500/20 text-cyan-300" : "text-slate-400 hover:text-slate-200"
              }`}
            >
              <Tv className="w-3 h-3" />
              TV
            </button>
            <button
              type="button"
              onClick={() => setUserAgent("desktop")}
              className={`flex items-center gap-1 px-2 py-1 rounded text-[11px] font-medium transition-colors whitespace-nowrap ${
                userAgent === "desktop" ? "bg-cyan-500/20 text-cyan-300" : "text-slate-400 hover:text-slate-200"
              }`}
            >
              <Monitor className="w-3 h-3" />
              Masaüstü
            </button>
            <button
              type="button"
              onClick={() => setUserAgent("mobile")}
              className={`flex items-center gap-1 px-2 py-1 rounded text-[11px] font-medium transition-colors whitespace-nowrap ${
                userAgent === "mobile" ? "bg-cyan-500/20 text-cyan-300" : "text-slate-400 hover:text-slate-200"
              }`}
            >
              <Smartphone className="w-3 h-3" />
              Mobil
            </button>
          </div>

          {/* Playwright Deep Extraction Trigger */}
          <button
            type="button"
            onClick={handlePlaywrightDeepScan}
            disabled={isPlaywrightScanning}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-gradient-to-r from-indigo-600 to-purple-600 hover:from-indigo-500 hover:to-purple-500 text-white text-xs font-semibold shadow-lg shadow-indigo-500/20 disabled:opacity-50 transition-all whitespace-nowrap shrink-0"
          >
            <Cpu className={`w-3.5 h-3.5 ${isPlaywrightScanning ? "animate-spin" : ""}`} />
            {isPlaywrightScanning ? "Taranıyor..." : "Playwright Deep"}
          </button>
        </div>

        {/* Presets & Quick Status */}
        <div className="flex items-center justify-between gap-4 overflow-x-auto pb-0.5">
          <div className="flex items-center gap-1.5">
            <span className="text-[11px] font-semibold text-slate-500 mr-1 shrink-0">Hızlı Portallar:</span>
            {PRESET_URLS.map((preset) => (
              <button
                type="button"
                key={preset.url}
                onClick={() => navigateTo(preset.url, preset.targetType)}
                className={`px-2.5 py-1 rounded-md text-[11px] font-medium border transition-colors shrink-0 ${
                  currentUrl === preset.url
                    ? "bg-cyan-500/15 border-cyan-500/40 text-cyan-300"
                    : "bg-slate-900 border-slate-800 text-slate-400 hover:text-slate-200 hover:border-slate-700"
                }`}
              >
                {preset.name}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <span className="inline-flex items-center gap-1 text-[11px] text-emerald-400 font-medium bg-emerald-500/10 border border-emerald-500/20 px-2.5 py-0.5 rounded-md">
              <Database className="w-3 h-3" />
              Ana Konsol DB Oto-Senkron Aktif
            </span>
            {scanMessage && (
              <div className="flex items-center gap-1.5 text-[11px] text-amber-300 font-medium bg-amber-500/10 border border-amber-500/20 px-2.5 py-0.5 rounded-md">
                <Sparkles className="w-3 h-3" />
                {scanMessage}
              </div>
            )}
          </div>
        </div>
      </header>

      {/* Main Split Workspace */}
      <main className="flex-1 flex gap-3 p-3 overflow-hidden">
        <div className="flex-1 min-w-0 h-full">
          <BrowserView
            currentUrl={currentUrl}
            userAgent={userAgent}
            onStreamDetected={handleStreamDetected}
            reloadTrigger={reloadTrigger}
          />
        </div>

        {/* Right Side: Captured Streams Sniffer Drawer */}
        <aside className="w-80 md:w-96 flex flex-col bg-black/65 backdrop-blur-xl rounded-xl border border-white/12 shadow-2xl overflow-hidden shrink-0">
          <div className="flex items-center justify-between px-4 py-3 bg-black/55 backdrop-blur-md border-b border-white/10">
            <div className="flex items-center gap-2">
              <div className="relative flex h-2.5 w-2.5">
                <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75"></span>
                <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-emerald-500"></span>
              </div>
              <h2 className="text-xs font-bold uppercase tracking-wider text-slate-200">
                Akış Yakalayıcı
              </h2>
              <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-400 text-[10px] font-mono font-bold">
                {streams.length}
              </span>
            </div>

            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={handleExportM3U}
                disabled={streams.length === 0}
                className="flex items-center gap-1 px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-[11px] text-slate-200 border border-slate-700 transition-colors"
                title="M3U Çalma Listesi İndir"
              >
                <Download className="w-3 h-3 text-cyan-400" />
                M3U
              </button>
              <button
                type="button"
                onClick={handleClearStreams}
                disabled={streams.length === 0}
                className="p-1.5 rounded bg-slate-800 hover:bg-rose-500/20 hover:text-rose-400 disabled:opacity-40 text-slate-400 border border-slate-700 transition-colors"
                title="Listeyi Temizle"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          <div className="flex-1 overflow-y-auto p-3 space-y-2.5">
            {streams.length === 0 ? (
              <div className="flex flex-col items-center justify-center h-full text-center px-4 py-12 text-slate-500 gap-2">
                <Radio className="w-8 h-8 text-slate-700 mb-1" />
                <p className="text-xs font-medium text-slate-400">Henüz video akışı yakalanmadı</p>
                <p className="text-[11px] leading-relaxed text-slate-600">
                  Bir portalı açıp videoyu oynatın veya yukarıdan &quot;Playwright Deep&quot; taramasını tetikleyin. Yakalanan akışlar doğrudan Ana Konsol veritabanına yazılır.
                </p>
              </div>
            ) : (
              streams.map((stream) => (
                <div
                  key={stream.id || stream.url}
                  className="group bg-black/55 border border-white/12 hover:border-cyan-500/40 rounded-xl p-3 transition-all flex flex-col gap-2"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 mb-1 flex-wrap">
                        <span
                          className={`px-1.5 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider ${
                            stream.type === "hls"
                              ? "bg-emerald-500/20 text-emerald-300 border border-emerald-500/30"
                              : stream.type === "dash"
                              ? "bg-amber-500/20 text-amber-300 border border-amber-500/30"
                              : stream.type === "mp4"
                              ? "bg-blue-500/20 text-blue-300 border border-blue-500/30"
                              : "bg-slate-800 text-slate-400"
                          }`}
                        >
                          {stream.type.toUpperCase()}
                        </span>
                        {stream.category && (
                          <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-cyan-500/15 text-cyan-300 border border-cyan-500/30">
                            {stream.category}
                          </span>
                        )}
                        <span className="inline-flex items-center gap-0.5 text-[10px] text-emerald-400 font-medium">
                          <CheckCircle2 className="w-2.5 h-2.5" />
                          Konsol DB
                        </span>
                      </div>
                      <h3 className="text-xs font-semibold text-slate-200 truncate">
                        {stream.title || "Bilinmeyen Akış"}
                      </h3>
                    </div>

                    <button
                      type="button"
                      onClick={() => setSelectedStream(stream)}
                      className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-cyan-600 hover:bg-cyan-500 text-white text-[11px] font-semibold shrink-0 shadow transition-colors"
                    >
                      <Play className="w-3 h-3 fill-current" />
                      Oynat
                    </button>
                  </div>

                  <div className="bg-black/65 border border-white/10 rounded p-1.5 text-[10px] font-mono text-slate-400 break-all line-clamp-2">
                    {stream.url}
                  </div>
                </div>
              ))
            )}
          </div>
        </aside>
      </main>

      {selectedStream && (
        <HlsPlayerModal
          stream={{
            id: selectedStream.id,
            title: selectedStream.title || "TV-Bro Medya Oynatıcı",
            stream_url: selectedStream.url,
            stream_type: selectedStream.type,
            category: selectedStream.category || "TV-Bro Web Motoru",
            quality_tier: "1080P",
          }}
          onClose={() => setSelectedStream(null)}
        />
      )}
    </div>
  );
}
