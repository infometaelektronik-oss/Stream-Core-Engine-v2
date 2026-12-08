"use client";

import React, { useEffect, useRef, useState } from "react";
import { RefreshCw, ExternalLink, ShieldAlert, CheckCircle2, Radio } from "lucide-react";

interface BrowserViewProps {
  currentUrl: string;
  userAgent: "tv" | "desktop" | "mobile";
  onStreamDetected: (stream: any) => void;
  onUrlChange?: (newUrl: string) => void;
  reloadTrigger?: number;
}

export function BrowserView({
  currentUrl,
  userAgent,
  onStreamDetected,
  reloadTrigger = 0,
}: BrowserViewProps) {
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [proxyMode, setProxyMode] = useState<"proxy" | "direct">("proxy");

  // Reset loading banner cleanly whenever target URL, UA mode, or reloadTrigger changes
  useEffect(() => {
    if (!currentUrl) return;
    setIsLoading(true);
    const fallbackTimer = setTimeout(() => {
      setIsLoading(false);
    }, 4000);
    return () => clearTimeout(fallbackTimer);
  }, [currentUrl, userAgent, proxyMode, reloadTrigger]);

  // Listen to postMessages from injected /capture.js inside proxied iframe
  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      if (!event.data) return;
      if (event.data.type === "TVBRO_STREAM_CAPTURED") {
        onStreamDetected(event.data.stream);
      } else if (event.data.type === "TVBRO_PAGE_READY") {
        setIsLoading(false);
      }
    };
    window.addEventListener("message", handleMessage);
    return () => window.removeEventListener("message", handleMessage);
  }, [onStreamDetected]);

  const encodedUrl = encodeURIComponent(currentUrl);
  const iframeSrc =
    proxyMode === "proxy"
      ? `/api/browse/proxy?url=${encodedUrl}&ua=${userAgent}&r=${reloadTrigger}`
      : currentUrl;

  return (
    <div className="relative flex flex-col w-full h-full bg-black/75 backdrop-blur-xl rounded-xl overflow-hidden border border-white/12 shadow-2xl">
      {/* Mini Status Bar */}
      <div className="flex items-center justify-between px-3 py-1.5 bg-black/60 backdrop-blur-md border-b border-white/10 text-xs">
        <div className="flex items-center gap-2 text-slate-400 truncate max-w-[68%]">
          {isLoading ? (
            <RefreshCw className="w-3.5 h-3.5 text-cyan-400 animate-spin shrink-0" />
          ) : (
            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
          )}
          <span className="truncate font-mono text-[11px] text-slate-300">
            {currentUrl || "Hazır"}
          </span>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-black/65 text-[10px] font-semibold text-slate-300 border border-white/12">
            <Radio className="w-3 h-3 text-cyan-400" />
            {userAgent.toUpperCase()} Modu
          </span>

          <button
            type="button"
            onClick={() => setProxyMode((p) => (p === "proxy" ? "direct" : "proxy"))}
            className={`px-2 py-0.5 rounded text-[11px] font-medium border transition-colors ${
              proxyMode === "proxy"
                ? "bg-cyan-500/15 border-cyan-500/40 text-cyan-300"
                : "bg-slate-800 border-slate-700 text-slate-300 hover:bg-slate-700"
            }`}
            title="Proxy veya Doğrudan Bağlantı Modunu Değiştir"
          >
            {proxyMode === "proxy" ? "🛡️ Proxy + Sniffer" : "🌐 Doğrudan"}
          </button>

          {currentUrl && (
            <a
              href={currentUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="p-1 text-slate-400 hover:text-white rounded hover:bg-slate-800 transition-colors"
              title="Yeni sekmede aç"
            >
              <ExternalLink className="w-3.5 h-3.5" />
            </a>
          )}
        </div>
      </div>

      {/* Main Browser Content */}
      <div className="relative flex-1 w-full bg-black">
        {currentUrl ? (
          <iframe
            ref={iframeRef}
            key={`${proxyMode}-${userAgent}-${currentUrl}-${reloadTrigger}`}
            src={iframeSrc}
            onLoad={() => setIsLoading(false)}
            onError={() => setIsLoading(false)}
            className="w-full h-full border-0 bg-white"
            sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-presentation"
            allow="autoplay; encrypted-media; fullscreen; picture-in-picture"
          />
        ) : (
          <div className="flex flex-col items-center justify-center h-full text-slate-500 gap-3 p-8 text-center">
            <ShieldAlert className="w-12 h-12 text-slate-600" />
            <div className="text-sm font-medium text-slate-300">
              TV-Bro Web Tarayıcısı Hazır
            </div>
            <p className="text-xs max-w-md text-slate-500">
              Yukarıdaki adres çubuğuna bir URL girin veya hazır portallardan birini seçin.
              Yakalanan akışlar anında Ana Konsol veritabanına kaydedilir.
            </p>
          </div>
        )}

        {isLoading && currentUrl && (
          <div className="absolute inset-0 bg-black/70 backdrop-blur-[1px] flex items-center justify-center pointer-events-none">
            <div className="flex items-center gap-3 px-4 py-2.5 rounded-xl bg-black/80 backdrop-blur-xl border border-white/15 shadow-lg">
              <RefreshCw className="w-4 h-4 text-cyan-400 animate-spin" />
              <span className="text-xs font-medium text-slate-200">
                {userAgent === "desktop" ? "Masaüstü" : userAgent === "mobile" ? "Mobil" : "TV"} modunda sayfa ve medya tarayıcısı yükleniyor...
              </span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
