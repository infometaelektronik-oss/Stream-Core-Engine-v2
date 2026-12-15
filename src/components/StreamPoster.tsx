import React, { useState, useEffect } from "react";
import { Film, Tv } from "lucide-react";

interface StreamPosterProps {
  src?: string | null;
  alt: string;
  className?: string;
  variant?: "movie" | "series" | "program";
}

function isPlaceholderPoster(url?: string | null): boolean {
  const u = (url || "").trim().toLowerCase();
  if (!u || !u.startsWith("http")) return true;
  return (
    u.includes("upload.wikimedia.org") && u.includes("kanal_d") ||
    u.endsWith(".svg") ||
    u.includes(".svg?") ||
    u.includes("image.kanald.com.tr") ||
    u.includes("images.unsplash.com")
  );
}

export function StreamPoster({ src, alt, className = "w-full h-full object-cover", variant = "movie" }: StreamPosterProps) {
  const cleanSrc = src && !isPlaceholderPoster(src) ? src : "";
  const [stage, setStage] = useState<"direct" | "proxy" | "fallback">(cleanSrc ? "direct" : "fallback");

  useEffect(() => {
    setStage(cleanSrc ? "direct" : "fallback");
  }, [cleanSrc]);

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

  const effectiveSrc =
    stage === "direct" ? cleanSrc : `/api/console/poster?url=${encodeURIComponent(cleanSrc)}`;

  return (
    <img
      src={effectiveSrc}
      alt={alt}
      referrerPolicy="no-referrer"
      loading="lazy"
      className={className}
      onError={() => {
        if (stage === "direct") setStage("proxy");
        else setStage("fallback");
      }}
    />
  );
}
