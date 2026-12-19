import React, { lazy, type ComponentType } from "react";

function isChunkLoadError(err: unknown): boolean {
  const msg = String((err as any)?.message || err || "").toLowerCase();
  return (
    msg.includes("dynamically imported module") ||
    msg.includes("loading chunk") ||
    msg.includes("chunkloaderror") ||
    msg.includes("failed to fetch") ||
    msg.includes("rate exceeded")
  );
}

/**
 * Wraps React.lazy with automatic exponential-backoff retries so transient
 * server restarts, 429 rate-limit blips, or network hiccups never crash the app.
 */
export function lazyWithRetry<T extends ComponentType<any>>(
  loader: () => Promise<{ default: T }>,
  retries = 3
): React.LazyExoticComponent<T> {
  return lazy<T>(async () => {
    let lastErr: unknown;
    const delays = [1500, 3500, 6000];
    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        return await loader();
      } catch (err) {
        lastErr = err;
        if (attempt < retries && isChunkLoadError(err)) {
          const waitMs = delays[Math.min(attempt, delays.length - 1)];
          await new Promise((resolve) => setTimeout(resolve, waitMs));
          continue;
        }
        break;
      }
    }

    if (isChunkLoadError(lastErr)) {
      const FallbackModule = (() => (
        <div className="p-6 rounded-2xl border border-amber-500/30 bg-black/75 backdrop-blur-xl text-slate-200 max-w-md mx-auto my-8 text-center shadow-xl">
          <p className="text-sm font-semibold text-amber-300 mb-1">Modül Geçici Olarak Yüklenemedi</p>
          <p className="text-xs text-slate-400 mb-4">
            Sunucu kısa süreli güncellendi veya istek yoğunluğu oluştu. Sayfayı yenileyerek devam edebilirsiniz.
          </p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-xs font-bold text-white transition-colors"
          >
            Sayfayı Yenile
          </button>
        </div>
      )) as unknown as T;
      return { default: FallbackModule };
    }

    throw lastErr;
  });
}
