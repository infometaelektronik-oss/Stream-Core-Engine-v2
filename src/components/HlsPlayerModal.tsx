'use client';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import Hls from 'hls.js';
import {
  X,
  AlertTriangle,
  RefreshCw,
  ShieldBan,
  Zap,
  CheckCircle2,
  Loader2,
  SlidersHorizontal,
} from 'lucide-react';
import { api, StreamItem } from '@/lib/api-client';

const OPEN_CORS_CDN_HOSTS = [
  'medya.trt.com.tr',
  'video.twimg.com',
  'test-streams.mux.dev',
  'vjs.zencdn.net',
  'commondatastorage.googleapis.com',
  'devstreaming-cdn.apple.com',
  'beyaztv-live.daioncdn.net',
  'kanal7-live.daioncdn.net',
  'halktv-live.daioncdn.net',
];

function isHtmlOrUnsupportedTrap(url: string): string | null {
  const lower = (url || '').toLowerCase();
  if (!lower || (!lower.startsWith('http://') && !lower.startsWith('https://'))) {
    return 'Geçersiz akış adresi.';
  }
  if (lower.includes('archive.org') || lower.includes('tears_of_steel')) {
    return 'Archive.org ve deneme akışları politika gereği engellenmiştir.';
  }
  if (lower.includes('youtube.com/watch') || lower.includes('youtu.be/')) {
    return 'YouTube izleme bağlantıları dahili akış oynatıcısında desteklenmiyor. Lütfen doğrudan HLS/MP4 akışı seçin.';
  }
  if (lower.includes('setplay.sbs/player')) {
    return 'Bu kayıt doğrudan video değil, SPG korumalı bir HTML oynatıcı sayfasıdır. Karantinaya alıp TV-Bro ile saf M3U8 yakalayabilirsiniz.';
  }
  const hasMediaExt = /\.(m3u8|mp4|webm|mkv|mpd|ts|aac|mp3)(\?|$)/i.test(lower);
  if (!hasMediaExt && (lower.includes('/bolum') || lower.includes('/dizi/'))) {
    return 'Bu bağlantı bir web sayfasıdır, doğrudan medya akışı (.m3u8 / .mp4) değildir.';
  }
  return null;
}

interface PlaybackRoute {
  label: string;
  url: string;
}

function buildPlaybackRoutes(stream: any): PlaybackRoute[] {
  const rawUrl: string = stream?.stream_url || '';
  if (!rawUrl) return [];

  const referer = stream?.referer || stream?.source_website || '';
  const refParam = referer ? `&referer=${encodeURIComponent(referer)}` : '';
  const hasDbId =
    stream?.id &&
    !String(stream.id).startsWith('direct-') &&
    !String(stream.id).startsWith('manual-');

  const isOpenCdn = OPEN_CORS_CDN_HOSTS.some((h) => rawUrl.toLowerCase().includes(h));
  const routes: PlaybackRoute[] = [];

  if (isOpenCdn) {
    routes.push({ label: 'Doğrudan CDN', url: rawUrl });
  }
  if (hasDbId) {
    routes.push({
      label: 'Akıllı Akış Proxy',
      url: `/api/public/v1/stream/${encodeURIComponent(stream.id)}`,
    });
  }
  routes.push({
    label: 'CORS Proxy',
    url: `/api/public/v1/cors-proxy?url=${encodeURIComponent(rawUrl)}${refParam}`,
  });
  if (!isOpenCdn) {
    routes.push({ label: 'Doğrudan Bağlantı', url: rawUrl });
  }

  return routes;
}

export const HlsPlayerModal: React.FC<{
  stream: StreamItem | any;
  onClose: () => void;
  onQuarantined?: (id: string) => void;
}> = ({ stream, onClose, onQuarantined }) => {
  const videoRef = useRef<HTMLVideoElement>(null);
  const hlsRef = useRef<Hls | null>(null);

  const routes = useMemo(() => buildPlaybackRoutes(stream), [stream]);
  const trapReason = useMemo(
    () => isHtmlOrUnsupportedTrap(stream?.stream_url || ''),
    [stream]
  );

  const [routeIdx, setRouteIdx] = useState(0);
  const [retryNonce, setRetryNonce] = useState(0);
  const [status, setStatus] = useState<'loading' | 'playing' | 'error'>('loading');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [latencyMs, setLatencyMs] = useState<number | null>(null);
  const [levels, setLevels] = useState<Array<{ index: number; height: number; bitrate: number }>>([]);
  const [selectedLevel, setSelectedLevel] = useState<number>(-1);
  const [activeHeight, setActiveHeight] = useState<number>(0);
  const [quarantining, setQuarantining] = useState(false);

  const destroyHls = (instance?: Hls | null) => {
    const target = instance ?? hlsRef.current;
    if (!target) return;
    if (hlsRef.current === target) {
      hlsRef.current = null;
    }
    try {
      target.destroy();
    } catch {}
  };

  useEffect(() => {
    setRouteIdx(0);
    setRetryNonce(0);
    setLevels([]);
    setSelectedLevel(-1);
    setActiveHeight(0);
  }, [stream?.id, stream?.stream_url]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !stream) return;

    if (trapReason) {
      setStatus('error');
      setErrorMsg(trapReason);
      return;
    }

    const currentRoute = routes[routeIdx];
    if (!currentRoute) {
      setStatus('error');
      setErrorMsg('Tüm yayın rotaları denendi ancak medya akışı başlatılamadı.');
      return;
    }

    const startTime = performance.now();
    setStatus('loading');
    setErrorMsg(null);
    setLevels([]);
    setSelectedLevel(-1);
    setActiveHeight(0);

    destroyHls();

    const rawLower = (stream.stream_url || '').toLowerCase();
    const isDirectFile = /\.(mp4|webm|mkv)(\?|$)/i.test(rawLower);
    const isHls =
      !isDirectFile &&
      (stream.type === 'hls' ||
        stream.stream_type === 'hls' ||
        rawLower.includes('.m3u8') ||
        /\/manifests\/[^?\s]+\/master\.txt(\?|$)/i.test(rawLower));

    const advanceOrFail = (reason: string) => {
      destroyHls();
      setLevels([]);
      if (routeIdx + 1 < routes.length) {
        setRouteIdx((prev) => prev + 1);
      } else {
        setStatus('error');
        setErrorMsg(reason);
      }
    };

    const stallTimer = setTimeout(() => {
      if (video.readyState < 2) {
        advanceOrFail('Yayın kaynağı yanıt vermedi (3.5sn zaman aşımı).');
      }
    }, 3500);

    if (isHls && Hls.isSupported()) {
      let destroyed = false;
      const hls = new Hls({
        enableWorker: true,
        lowLatencyMode: false,
        startFragPrefetch: true,
        capLevelToPlayerSize: false,
        startLevel: -1,
        maxBufferLength: 12,
        maxMaxBufferLength: 24,
        abrEwmaDefaultEstimate: 15_000_000,
        abrBandWidthFactor: 0.95,
        abrBandWidthUpFactor: 0.85,
        manifestLoadingTimeOut: 4500,
        manifestLoadingMaxRetry: 1,
        fragLoadingTimeOut: 6000,
        fragLoadingMaxRetry: 1,
      });
      hlsRef.current = hls;

      hls.loadSource(currentRoute.url);
      hls.attachMedia(video);

      hls.on(Hls.Events.MANIFEST_PARSED, (_ev, data) => {
        if (destroyed || hlsRef.current !== hls) return;
        clearTimeout(stallTimer);
        setLatencyMs(Math.round(performance.now() - startTime));
        setStatus('playing');
        if (data?.levels?.length) {
          const mapped = data.levels.map((l, idx) => ({
            index: idx,
            height: l.height || 0,
            bitrate: l.bitrate || 0,
          }));
          // Sort highest resolution first for the dropdown while keeping original HLS index
          setLevels([...mapped].sort((a, b) => (b.height - a.height) || (b.bitrate - a.bitrate)));

          // Force highest available Full HD / HD level immediately so playback never starts blurry at 270p/360p
          const best = mapped.reduce((acc, cur) =>
            cur.height > acc.height || (cur.height === acc.height && cur.bitrate > acc.bitrate) ? cur : acc
          , mapped[0]);
          if (best) {
            try {
              hls.startLevel = best.index;
              hls.currentLevel = best.index;
              setSelectedLevel(best.index);
              setActiveHeight(best.height);
            } catch {}
          }
        }
        video.play().catch(() => {});
      });

      hls.on(Hls.Events.LEVEL_SWITCHED, (_ev, data) => {
        if (destroyed || hlsRef.current !== hls) return;
        const lvl = hls.levels?.[data.level];
        if (lvl?.height) {
          setActiveHeight(lvl.height);
        }
      });

      hls.on(Hls.Events.ERROR, (_ev, data) => {
        if (destroyed || hlsRef.current !== hls) return;
        if (data.fatal) {
          destroyed = true;
          clearTimeout(stallTimer);
          destroyHls(hls);
          advanceOrFail(
            `HLS Akış Hatası (${data.details || 'manifest/network'}).`
          );
        }
      });

      return () => {
        destroyed = true;
        clearTimeout(stallTimer);
        destroyHls(hls);
      };
    }

    const onCanPlay = () => {
      clearTimeout(stallTimer);
      setLatencyMs(Math.round(performance.now() - startTime));
      if (video.videoHeight) setActiveHeight(video.videoHeight);
      setStatus('playing');
      video.play().catch(() => {});
    };

    const onError = () => {
      clearTimeout(stallTimer);
      advanceOrFail('Video dosyası tarayıcıda çözümlenemedi.');
    };

    video.addEventListener('canplay', onCanPlay);
    video.addEventListener('error', onError);
    video.src = currentRoute.url;
    video.load();

    return () => {
      clearTimeout(stallTimer);
      video.removeEventListener('canplay', onCanPlay);
      video.removeEventListener('error', onError);
      video.removeAttribute('src');
    };
  }, [stream, routes, routeIdx, retryNonce, trapReason]);

  const handleQualityChange = (levelIndex: number) => {
    setSelectedLevel(levelIndex);
    const hls = hlsRef.current as (Hls & { media?: HTMLMediaElement | null }) | null;
    if (!hls || status !== 'playing' || !hls.levels?.length) {
      return;
    }
    try {
      // Setting nextLevel switches cleanly without crashing if media/buffer is mid-transition
      if (hls.media && videoRef.current) {
        hls.currentLevel = levelIndex;
      } else {
        hls.nextLevel = levelIndex;
      }
      if (levelIndex >= 0 && hls.levels[levelIndex]?.height) {
        setActiveHeight(hls.levels[levelIndex].height);
      }
    } catch {
      try {
        hls.nextLevel = levelIndex;
      } catch {}
    }
  };

  const handleQuarantine = async () => {
    if (!stream?.id) return;
    setQuarantining(true);
    try {
      await api.quarantineStream(
        stream.id,
        errorMsg || 'Oynatıcıda çalıştırılamadı'
      );
      if (onQuarantined) onQuarantined(stream.id);
      onClose();
    } catch {
      setQuarantining(false);
    }
  };

  if (!stream) return null;

  const activeRoute = routes[routeIdx];

  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/90 backdrop-blur-sm p-4">
      <div className="relative w-full max-w-5xl bg-black/82 backdrop-blur-2xl rounded-2xl overflow-hidden shadow-2xl border border-white/15 flex flex-col">
        {/* Top Bar */}
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 bg-black/65 backdrop-blur-xl border-b border-white/10">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="px-2 py-0.5 bg-cyan-500/20 text-cyan-300 border border-cyan-500/30 text-[11px] font-bold rounded uppercase shrink-0">
              {activeHeight > 0
                ? `${activeHeight}p${activeHeight >= 1080 ? ' FHD' : activeHeight >= 720 ? ' HD' : ''}`
                : (stream.quality_tier || stream.type || 'STREAM').toString()}
            </span>
            <h3 className="text-sm font-semibold text-slate-100 truncate max-w-md">
              {stream.title}
            </h3>

            {status === 'playing' && activeRoute && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 text-[11px] font-mono">
                <CheckCircle2 className="w-3 h-3" />
                {activeRoute.label}
                {latencyMs !== null ? ` • ${latencyMs}ms` : ''}
              </span>
            )}
            {status === 'loading' && activeRoute && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30 text-[11px] font-mono">
                <Loader2 className="w-3 h-3 animate-spin" />
                {activeRoute.label} bağlanıyor...
              </span>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {levels.length > 1 && status === 'playing' && (
              <div className="flex items-center gap-1 bg-black/65 border border-white/15 rounded-lg px-2 py-1 text-[11px] text-slate-200">
                <SlidersHorizontal className="w-3 h-3 text-cyan-400" />
                <select
                  value={selectedLevel}
                  onChange={(e) => handleQualityChange(Number(e.target.value))}
                  disabled={status !== 'playing'}
                  className="bg-transparent focus:outline-none text-xs disabled:opacity-50"
                >
                  <option value={-1} className="bg-black">
                    Oto (Full HD)
                  </option>
                  {levels.map((lvl) => (
                    <option
                      key={lvl.index}
                      value={lvl.index}
                      className="bg-black"
                    >
                      {lvl.height ? `${lvl.height}p${lvl.height >= 1080 ? ' FHD' : ''}` : `Katman ${lvl.index + 1}`}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <button
              type="button"
              onClick={() => {
                setRouteIdx(0);
                setRetryNonce((n) => n + 1);
              }}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 border border-slate-700 transition"
              title="Akışı Yeniden Başlat"
            >
              <RefreshCw className="w-3.5 h-3.5 text-cyan-400" />
              Yenile
            </button>

            <button
              type="button"
              onClick={onClose}
              aria-label="Kapat"
              className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Video Container */}
        <div className="relative aspect-video bg-black flex items-center justify-center">
          <video
            ref={videoRef}
            className="w-full h-full outline-none"
            controls
            playsInline
            autoPlay
          />

          {status === 'loading' && (
            <div className="absolute inset-0 flex flex-col items-center justify-center bg-black/65 pointer-events-none gap-2">
              <Zap className="w-7 h-7 text-cyan-400 animate-pulse" />
              <span className="text-xs font-medium text-slate-200">
                Düşük gecikmeli akış başlatılıyor ({activeRoute?.label || 'CDN'})...
              </span>
            </div>
          )}

          {status === 'error' && (
            <div className="absolute inset-0 flex flex-col items-center justify-center bg-black/85 backdrop-blur-xl p-6 text-center gap-3">
              <AlertTriangle className="w-10 h-10 text-amber-400" />
              <div className="text-sm font-bold text-white">
                Yayın Oynatılamadı
              </div>
              <p className="text-xs text-slate-300 max-w-md leading-relaxed">
                {errorMsg || 'Akış kaynağı şu anda yanıt vermiyor.'}
              </p>
              <div className="text-[11px] font-mono text-slate-500 max-w-lg truncate">
                {stream.stream_url}
              </div>

              <div className="flex flex-wrap items-center justify-center gap-2 mt-2">
                {!trapReason && (
                  <button
                    type="button"
                    onClick={() => {
                      setRouteIdx(0);
                      setRetryNonce((n) => n + 1);
                    }}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-cyan-600 hover:bg-cyan-500 text-white text-xs font-semibold transition"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    Tekrar Dene
                  </button>
                )}

                {stream.id &&
                  !String(stream.id).startsWith('direct-') &&
                  !String(stream.id).startsWith('manual-') && (
                    <button
                      type="button"
                      onClick={handleQuarantine}
                      disabled={quarantining}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-rose-600/90 hover:bg-rose-500 text-white text-xs font-semibold transition disabled:opacity-50"
                    >
                      <ShieldBan className="w-3.5 h-3.5" />
                      {quarantining ? 'Karantinaya Alınıyor...' : 'Karantinaya Al'}
                    </button>
                  )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default HlsPlayerModal;
