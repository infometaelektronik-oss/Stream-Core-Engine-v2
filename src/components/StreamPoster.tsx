import React, { useState, useEffect, useRef } from "react";
import { Film, Tv } from "lucide-react";
import { isClientRateLimited } from "../lib/client-cache-queue";

interface StreamPosterProps {
  src?: string | null;
  alt: string;
  className?: string;
  variant?: "movie" | "series" | "program";
}

const failedPosterUrls = new Set<string>();
const MAX_ACTIVE_PROXY_POSTERS = 1;
const PROXY_SPACING_MS = 250;
let activeProxyPosters = 0;
const waitingProxyResolvers: Array<() => void> = [];

function acquireProxySlot(): Promise<void> {
  if (activeProxyPosters < MAX_ACTIVE_PROXY_POSTERS) {
    activeProxyPosters += 1;
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    waitingProxyResolvers.push(() => {
      activeProxyPosters += 1;
      resolve();
    });
  });
}

function releaseProxySlot(): void {
  activeProxyPosters = Math.max(0, activeProxyPosters - 1);
  const next = waitingProxyResolvers.shift();
  if (next) {
    setTimeout(next, PROXY_SPACING_MS);
  }
}

function isPlaceholderPoster(url?: string | null): boolean {
  const u = (url || "").trim().toLowerCase();
  if (!u || !u.startsWith("http")) return true;
  return (
    (u.includes("upload.wikimedia.org") && u.includes("kanal_d")) ||
    u.endsWith(".svg") ||
    u.includes(".svg?") ||
    u.includes("image.kanald.com.tr") ||
    u.includes("images.unsplash.com")
  );
}

export function StreamPoster({ src, alt, className = "w-full h-full object-cover", variant = "movie" }: StreamPosterProps) {
  const cleanSrc = src && !isPlaceholderPoster(src) && !failedPosterUrls.has(src) ? src : "";
  const [stage, setStage] = useState<"direct" | "waiting_proxy" | "proxy" | "fallback">(cleanSrc ? "direct" : "fallback");
  const slotHeldRef = useRef(false);

  const releaseOnce = () => {
    if (slotHeldRef.current) {
      slotHeldRef.current = false;
      releaseProxySlot();
    }
  };

  useEffect(() => {
    releaseOnce();
    setStage(cleanSrc ? "direct" : "fallback");
  }, [cleanSrc]);

  useEffect(() => {
    if (stage !== "waiting_proxy") return;
    if (isClientRateLimited() || !cleanSrc) {
      setStage("fallback");
      return;
    }
    let cancelled = false;
    void acquireProxySlot().then(() => {
      if (cancelled) {
        releaseProxySlot();
        return;
      }
      slotHeldRef.current = true;
      setStage("proxy");
    });
    return () => {
      cancelled = true;
    };
  }, [stage, cleanSrc]);

  useEffect(() => {
    return () => {
      releaseOnce();
    };
  }, []);

  if (stage === "fallback" || !cleanSrc) {
    return (
      <div className="w-full h-full flex flex-col items-center justify-center bg-gradient-to-br from-[#161a24] to-[#0f131b] text-slate-600 select-none p-2 text-center">
        {variant === "program" ? (
          <Tv className="w-7 h-7 text-slate-600/80 mb-1" />
        ) : (
          <Film className="w-7 h-7 text-slate-600/80 mb-1" />
        )}
        <span className="text-[10px] font-medium text-slate-500 line-clamp-2 leading-tight px-1">{alt}</span>
      </div>
    );
  }

  if (stage === "waiting_proxy") {
    return <div className="w-full h-full bg-[#131722] animate-pulse" aria-label={alt} />;
  }

  const effectiveSrc =
    stage === "direct" ? cleanSrc : `/api/console/poster?url=${encodeURIComponent(cleanSrc)}`;

  return (
    <img
      src={effectiveSrc}
      alt={alt}
      referrerPolicy="no-referrer"
      loading="lazy"
      className={className}
      onLoad={() => {
        if (stage === "proxy") releaseOnce();
      }}
      onError={() => {
        if (stage === "direct") {
          if (isClientRateLimited()) {
            setStage("fallback");
          } else {
            setStage("waiting_proxy");
          }
        } else {
          releaseOnce();
          if (src) failedPosterUrls.add(src);
          setStage("fallback");
        }
      }}
    />
  );
}
