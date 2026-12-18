import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import {defineConfig} from 'vite';

export default defineConfig(() => {
  const hmrDisabled = process.env.DISABLE_HMR !== 'false';
  return {
    plugins: [react(), tailwindcss()],
    optimizeDeps: {
      include: ["react", "react-dom", "lucide-react", "hls.js", "clsx", "tailwind-merge"],
    },
    resolve: {
      alias: {
        'next/server': path.resolve(import.meta.dirname, './src/utils/next-shim.ts'),
        '@': path.resolve(import.meta.dirname, './src'),
      },
    },
    build: {
      rollupOptions: {
        output: {
          manualChunks(id: string) {
            if (id.includes("node_modules/react/") || id.includes("node_modules/react-dom/")) {
              return "vendor-react";
            }
            if (id.includes("node_modules/hls.js/")) {
              return "vendor-hls";
            }
            if (id.includes("node_modules/firebase/") || id.includes("node_modules/@firebase/")) {
              return "vendor-firebase";
            }
            if (id.includes("node_modules/lucide-react/")) {
              return "vendor-icons";
            }
            return undefined;
          },
        },
      },
    },
    server: {
      // HMR is disabled in AI Studio to prevent WebSocket port 24678 conflicts and DB file-watch churn.
      hmr: !hmrDisabled,
      ws: hmrDisabled ? (false as const) : undefined,
      watch: hmrDisabled ? null : {},
    },
  };
});
