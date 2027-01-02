import express from "express";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getRawDb, getJournalMode, closeRawDb } from "./src/lib/db";
import {
  handleCors,
  handlePlaylistM3u,
  handleEpgXml,
  handleStreamsList,
  handleStreamProxy,
  handleUniversalCorsProxy,
  handleVerifiedFeed,
  handleVerifiedFeedChunks,
  handleSyncManifest,
  handleSyncDelta,
  handleHookDiscover,
  handleHookWorker,
  handleHookHealth,
  handleHookEpg,
  handleHookVod,
  handleHookAutonomous,
  handleConsoleClaimAdmin,
  handleConsoleOverview,
  handleConsoleStreams,
  handleConsoleForeignChannels,
  handleConsoleDiscoverForeignChannels,
  handleConsoleUpdateStream,
  handleConsoleQuarantineStream,
  handleConsoleRestoreQuarantineStream,
  handleConsoleDeleteStream,
  handleConsoleRunEngine,
   handleConsoleResources,
  handleConsoleAddProxy,
  handleConsoleTestProxy,
  handleConsoleCreateClient,
  handleConsoleAddWebhook,
  handleConsoleTestWebhook,
  handleConsoleAddEpg,
  handleConsoleAddQuery,
  handleConsoleToggleResource,
  handleBackupStatus,
  handleConsoleAiResolveStream,
  handleConsoleAiResolveBatch,
  handleConsoleSeedTurkish,
  handleConsoleAutoResolveUnknowns,
  handleConsoleVodWorker,
  handleConsoleVodOverview,
  handleConsoleVodStreams,
  handleConsoleVodClassifyGenres,
  handleConsoleTriResolveStream,
  handleConsoleTriResolveBatch,
  handleConsolePassiveStreams,
  handleConsoleQuarantineList,
  handleConsoleRevivePassiveStream,
  handleConsolePurgePassiveStreams,
  handleConsoleCreateMasterKey,
  handleConsolePurgeShortsAndTrailers,
  handleConsoleVodUpgradeHd,
  handleConsoleVodCookiesGet,
  handleConsoleVodCookiesImport,
  handleConsoleVodCookiesDelete,
  handleConsoleGithubStatus,
  handleConsoleGithubPush,
  handleDownloadSourceZip,
  handleDownloadGitBundle,
  handleConsoleCoreEngineSource,
  handleConsoleJobs,
  handleConsoleAiStatus,
  handleConsoleAiNimSmokeCheck,
  handleConsoleAiGenerateQueries,
  handleConsoleConsortiumReport,
  handleConsoleConsortiumAudit,
  handleConsoleConsortiumWhatsapp,
  handleConsoleAutonomousStatus,
  handleConsoleAutonomousConfig,
  handleConsoleAutonomousRunNow,
  handleConsoleAiRolesGet,
  handleConsoleAiRolesSave,
  handleConsoleAiProcessPending,
  handleConsolePoolSitesList,
  handleConsolePoolSitesAdd,
  handleConsolePoolSitesToggle,
  handleConsoleForumCrawl,
  handleConsoleTvBroRunAgent,
  handleConsoleTvBroStatus,
  handleConsoleNewsList,
  handleConsoleNewsCrawl,
  handleConsoleMediaCrawlerPyStatus,
  handleConsoleMediaCrawlerPyRun,
  handleConsoleTvPrograms,
  handleConsolePosterProxy,
  handleConsoleVodResolvePosters,
  handleConsoleJustWatch,
  handleConsoleJustWatchSync,
  handleConsoleCinemeta,
  handleConsoleCinemetaSync,
  handleConsoleAutonomousEngineStatus,
  handleConsoleAutonomousEngineSources,
  handleConsoleAutonomousEngineRun,
  handleConsoleAutonomousEngineValidate,
  handleConsoleMasterEngineStatus,
  handleConsoleMasterEngineSources,
  handleConsoleMasterEngineRun,
  handleConsoleMasterEngineMonitor,
  handleConsoleMasterEngineDrmAnalyze,
} from "./src/lib/server-api";
import { adaptRoute } from "./src/lib/next-route-adapter";
import { startAutonomousScheduler } from "./src/lib/scraper/scheduler.server";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function startServer() {
  const app = express();
  app.set("trust proxy", true);
  const PORT = process.env.PORT ? parseInt(process.env.PORT, 10) : 3000;

  app.use(express.json({ limit: "10mb" }));
  app.use(express.urlencoded({ extended: true }));
  app.use(handleCors);

  // Strip accidental /console prefix appended by IPTV players (e.g. TG Nexona TV)
  app.use((req, res, next) => {
    const rawUrl = req.url || "";
    const strippedMatch = rawUrl.match(/^\/console(\/(?:api|playlist(?:\.m3u)?|epg(?:\.xml)?|verified-feed|streams)(?:[/?#].*)?)$/i);
    if (strippedMatch) {
      req.url = strippedMatch[1];
      next();
      return;
    }
    if (req.method === "GET" && (req.path === "/console" || req.path === "/console/")) {
      const qsIndex = rawUrl.indexOf("?");
      const qs = qsIndex >= 0 ? rawUrl.slice(qsIndex) : "";
      res.redirect(302, `/${qs}`);
      return;
    }
    next();
  });

  // ------------------------------------------------------------------
  // 1. Public IPTV & API v1 Routes (+ Aliases for external players)
  // ------------------------------------------------------------------
  app.get("/api/public/v1/playlist.m3u", handlePlaylistM3u);
  app.get("/api/public/v1/playlist", handlePlaylistM3u);
  app.get("/api/playlist.m3u", handlePlaylistM3u);
  app.get("/api/playlist/m3u", handlePlaylistM3u);
  app.get("/playlist.m3u", handlePlaylistM3u);

  app.get("/api/public/v1/epg.xml", handleEpgXml);
  app.get("/api/public/v1/epg", handleEpgXml);
  app.get("/api/epg.xml", handleEpgXml);
  app.get("/epg.xml", handleEpgXml);

  app.get("/api/public/v1/streams", handleStreamsList);
  app.get("/api/streams", handleStreamsList);

  app.get("/api/public/v1/stream/:id", handleStreamProxy);
  app.options("/api/public/v1/stream/:id", handleStreamProxy);
  app.get("/api/proxy/stream/:id", handleStreamProxy);
  app.options("/api/proxy/stream/:id", handleStreamProxy);

  app.get("/api/public/v1/cors-proxy", handleUniversalCorsProxy);
  app.options("/api/public/v1/cors-proxy", handleUniversalCorsProxy);
  app.get("/api/cors-proxy", handleUniversalCorsProxy);
  app.options("/api/cors-proxy", handleUniversalCorsProxy);

  // Verified & Chunked Consumer API (For Receiver Applications)
  app.get("/api/public/v1/verified-feed", handleVerifiedFeed);
  app.get("/api/public/v1/verified-feed.m3u", handleVerifiedFeed);
  app.get("/api/public/v1/verified-feed/chunks", handleVerifiedFeedChunks);
  app.get("/api/public/v1/sync/manifest", handleSyncManifest);
  app.get("/api/public/v1/sync", handleSyncDelta);

  // ------------------------------------------------------------------
  // 1b. TV-Bro Autonomous Browser Sniffer & Proxy Routes (Lazy-loaded)
  // ------------------------------------------------------------------
  const lazyBrowse = (loader: () => Promise<(req: any) => Promise<Response>>) =>
    async (req: express.Request, res: express.Response, next: express.NextFunction) => {
      try {
        const handler = await loader();
        await adaptRoute(handler)(req, res);
      } catch (err) {
        next(err);
      }
    };

  app.get("/api/browse/proxy", lazyBrowse(() => import("./src/app/api/browse/proxy/route").then((m) => m.GET)));
  app.post("/api/browse/proxy", lazyBrowse(() => import("./src/app/api/browse/proxy/route").then((m) => m.POST)));
  app.post("/api/browse/playwright", lazyBrowse(() => import("./src/app/api/browse/playwright/route").then((m) => m.POST)));
  app.post("/api/browse/capture", lazyBrowse(() => import("./src/app/api/browse/capture/route").then((m) => m.POST)));
  app.get("/api/browse/capture", lazyBrowse(() => import("./src/app/api/browse/capture/route").then((m) => m.GET)));
  app.delete("/api/browse/capture", lazyBrowse(() => import("./src/app/api/browse/capture/route").then((m) => m.DELETE)));
  app.get("/api/browse/captured-streams", lazyBrowse(() => import("./src/app/api/browse/capture/route").then((m) => m.GET)));
  app.delete("/api/browse/captured-streams", lazyBrowse(() => import("./src/app/api/browse/capture/route").then((m) => m.DELETE)));

  // ------------------------------------------------------------------
  // 2. Scheduled Cron Hooks
  // ------------------------------------------------------------------
  app.get("/api/public/hooks/engine-discover", handleHookDiscover);
  app.post("/api/public/hooks/engine-discover", handleHookDiscover);

  app.get("/api/public/hooks/engine-worker", handleHookWorker);
  app.post("/api/public/hooks/engine-worker", handleHookWorker);

  app.get("/api/public/hooks/engine-health", handleHookHealth);
  app.post("/api/public/hooks/engine-health", handleHookHealth);

  app.get("/api/public/hooks/engine-epg", handleHookEpg);
  app.post("/api/public/hooks/engine-epg", handleHookEpg);

  app.get("/api/public/hooks/engine-vod", handleHookVod);
  app.post("/api/public/hooks/engine-vod", handleHookVod);

  app.get("/api/public/hooks/engine-autonomous", handleHookAutonomous);
  app.post("/api/public/hooks/engine-autonomous", handleHookAutonomous);

  // ------------------------------------------------------------------
  // 3. Admin Console Endpoints
  // ------------------------------------------------------------------
  app.post("/api/console/claim-admin", handleConsoleClaimAdmin);
  app.get("/api/console/claim-admin", handleConsoleClaimAdmin);
  app.get("/api/console/overview", handleConsoleOverview);
  app.get("/api/console/streams", handleConsoleStreams);
  app.get("/api/console/foreign-channels", handleConsoleForeignChannels);
  app.post("/api/console/foreign-channels/discover", handleConsoleDiscoverForeignChannels);
  app.post("/api/console/streams/update", handleConsoleUpdateStream);
  app.post("/api/console/streams/quarantine", handleConsoleQuarantineStream);
  app.post("/api/console/streams/restore-quarantine", handleConsoleRestoreQuarantineStream);
  app.post("/api/console/streams/delete", handleConsoleDeleteStream);
  app.post("/api/console/run-engine", handleConsoleRunEngine);
  app.get("/api/console/resources", handleConsoleResources);
  app.post("/api/console/proxy/add", handleConsoleAddProxy);
  app.post("/api/console/proxy/test", handleConsoleTestProxy);
  app.post("/api/console/client/create", handleConsoleCreateClient);
  app.post("/api/console/webhook/add", handleConsoleAddWebhook);
  app.post("/api/console/webhook/test", handleConsoleTestWebhook);
  app.post("/api/console/epg/add", handleConsoleAddEpg);
  app.post("/api/console/query/add", handleConsoleAddQuery);
  app.post("/api/console/resource/toggle", handleConsoleToggleResource);
  app.get("/api/console/backup-status", handleBackupStatus);
  app.post("/api/console/ai/resolve-stream", handleConsoleAiResolveStream);
  app.post("/api/console/ai/resolve-unknowns", handleConsoleAiResolveBatch);
  app.post("/api/console/seed-turkish", handleConsoleSeedTurkish);
  app.post("/api/console/channels/auto-resolve-unknowns", handleConsoleAutoResolveUnknowns);
  app.post("/api/console/vod/worker", handleConsoleVodWorker);
  app.get("/api/console/vod/overview", handleConsoleVodOverview);
  app.get("/api/console/vod/streams", handleConsoleVodStreams);
  app.post("/api/console/vod/purge-shorts", handleConsolePurgeShortsAndTrailers);
  app.post("/api/console/vod/upgrade-hd", handleConsoleVodUpgradeHd);
  app.post("/api/console/vod/classify-genres", handleConsoleVodClassifyGenres);
  app.get("/api/console/vod/cookies", handleConsoleVodCookiesGet);
  app.post("/api/console/vod/cookies", handleConsoleVodCookiesImport);
  app.delete("/api/console/vod/cookies", handleConsoleVodCookiesDelete);
  app.post("/api/console/ai/tri-resolve-stream", handleConsoleTriResolveStream);
  app.post("/api/console/ai/tri-resolve-batch", handleConsoleTriResolveBatch);
  app.get("/api/console/passive-streams", handleConsolePassiveStreams);
  app.get("/api/console/quarantine", handleConsoleQuarantineList);
  app.post("/api/console/passive-streams/revive", handleConsoleRevivePassiveStream);
  app.post("/api/console/passive-streams/purge", handleConsolePurgePassiveStreams);
  app.post("/api/console/master-key/create", handleConsoleCreateMasterKey);
  app.get("/api/console/github/status", handleConsoleGithubStatus);
  app.post("/api/console/github/push", handleConsoleGithubPush);
  app.get("/api/console/core-engine/source", handleConsoleCoreEngineSource);
  app.get("/api/console/jobs", handleConsoleJobs);
  app.get("/api/console/ai/status", handleConsoleAiStatus);
  app.get("/api/console/ai/nim-smoke-check", handleConsoleAiNimSmokeCheck);
  app.post("/api/console/ai/generate-queries", handleConsoleAiGenerateQueries);
  app.get("/api/console/ai/consortium-report", handleConsoleConsortiumReport);
  app.post("/api/console/ai/consortium-audit", handleConsoleConsortiumAudit);
  app.post("/api/console/ai/consortium-whatsapp", handleConsoleConsortiumWhatsapp);
  app.get("/api/console/autonomous/status", handleConsoleAutonomousStatus);
  app.post("/api/console/autonomous/config", handleConsoleAutonomousConfig);
  app.post("/api/console/autonomous/run-now", handleConsoleAutonomousRunNow);
  app.get("/api/console/ai/roles", handleConsoleAiRolesGet);
  app.post("/api/console/ai/roles", handleConsoleAiRolesSave);
  app.post("/api/console/ai/process-pending", handleConsoleAiProcessPending);
  app.get("/api/console/pool-sites", handleConsolePoolSitesList);
  app.post("/api/console/pool-sites", handleConsolePoolSitesAdd);
  app.post("/api/console/pool-sites/toggle", handleConsolePoolSitesToggle);
  app.post("/api/console/forum/crawl", handleConsoleForumCrawl);
  app.post("/api/console/tvbro/run-agent", handleConsoleTvBroRunAgent);
  app.get("/api/console/tvbro/status", handleConsoleTvBroStatus);
  app.get("/api/console/news", handleConsoleNewsList);
  app.post("/api/console/news/crawl", handleConsoleNewsCrawl);
  app.get("/api/console/media-crawler-py/status", handleConsoleMediaCrawlerPyStatus);
  app.post("/api/console/media-crawler-py/run", handleConsoleMediaCrawlerPyRun);
  app.get("/api/console/tv-programs", handleConsoleTvPrograms);
  app.get("/api/console/poster", handleConsolePosterProxy);
  app.post("/api/console/vod/resolve-posters", handleConsoleVodResolvePosters);
  app.get("/api/console/justwatch", handleConsoleJustWatch);
  app.post("/api/console/justwatch/sync", handleConsoleJustWatchSync);
  app.get("/api/console/cinemeta", handleConsoleCinemeta);
  app.post("/api/console/cinemeta/sync", handleConsoleCinemetaSync);
  app.get("/api/console/autonomous-engine/status", handleConsoleAutonomousEngineStatus);
  app.get("/api/console/autonomous-engine/sources", handleConsoleAutonomousEngineSources);
  app.post("/api/console/autonomous-engine/run", handleConsoleAutonomousEngineRun);
  app.post("/api/console/autonomous-engine/validate", handleConsoleAutonomousEngineValidate);
  app.get("/api/console/master-engine/status", handleConsoleMasterEngineStatus);
  app.get("/api/console/master-engine/sources", handleConsoleMasterEngineSources);
  app.post("/api/console/master-engine/run", handleConsoleMasterEngineRun);
  app.post("/api/console/master-engine/monitor", handleConsoleMasterEngineMonitor);
  app.post("/api/console/master-engine/drm/analyze", handleConsoleMasterEngineDrmAnalyze);
  app.get("/download/core-stream-engine.py", (_req, res) => {
    res.download(path.resolve(__dirname, "src/lib/core_stream_engine.py"), "core streamENGİNE.py");
  });
  app.get("/core-stream-engine-latest.zip", handleDownloadSourceZip);
  app.get("/core-stream-engine.bundle", handleDownloadGitBundle);

  // Never let unmatched /api/* routes fall through to SPA HTML
  app.use("/api", (_req, res) => {
    res.status(404).json({ ok: false, error: "API endpoint bulunamadı" });
  });

  // ------------------------------------------------------------------
  // 4. Built dist/ Bundle (Fast, Low-Request) vs Vite Dev Middleware
  // ------------------------------------------------------------------
  const isProd = process.env.NODE_ENV === "production";
  const hmrDisabled = process.env.DISABLE_HMR !== "false";
  const distPath = path.resolve(__dirname, "dist");
  const distIndex = path.join(distPath, "index.html");

  const serveBuiltDist = isProd || (hmrDisabled && process.env.FORCE_VITE_DEV !== "1" && fs.existsSync(distIndex));

  if (!serveBuiltDist) {
    app.use("/assets", express.static(path.resolve(__dirname, "public/assets"), { maxAge: "7d" }));
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: !hmrDisabled,
        ws: hmrDisabled ? (false as const) : undefined,
        watch: hmrDisabled ? null : {},
      },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    console.log(`[Core Stream Engine] Serving pre-built dist bundle (low-request mode, prod=${isProd}).`);
    app.use(
      express.static(distPath, {
        index: false,
        setHeaders(res, filePath) {
          const norm = filePath.replace(/\\/g, "/");
          if (/\/assets\/[^/]+-[A-Za-z0-9_-]{8,}\.(js|css)$/.test(norm)) {
            res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
          } else if (/\.(webp|png|jpg|jpeg|svg|ico|woff2?)$/i.test(norm)) {
            res.setHeader("Cache-Control", "public, max-age=604800");
          } else if (norm.endsWith(".html")) {
            res.setHeader("Cache-Control", "no-cache");
          }
        },
      })
    );
    app.get("*", (_req, res) => {
      res.setHeader("Cache-Control", "no-cache");
      res.sendFile(distIndex);
    });
  }

  let scheduler: ReturnType<typeof startAutonomousScheduler> | null = null;
  let shuttingDown = false;

  const httpServer = app.listen(PORT, "0.0.0.0", () => {
    console.log(`[Core Stream Engine] Server listening on http://0.0.0.0:${PORT}`);
    setTimeout(() => {
      if (shuttingDown) return;
      try {
        // Initialize local SQLite database and verify tables after port is bound
        console.log("[Core Stream Engine] Initializing local database...");
        getRawDb();
        console.log(`[Core Stream Engine] Local database ready (SQLite journal_mode=${getJournalMode()}).`);
      } catch (err) {
        console.error("[Core Stream Engine] Database initialization error:", err);
      }
      if (shuttingDown) return;
      try {
        // 1.1: Start persistent autonomous scheduler (worker drain, VOD, pending verify, health, discovery, AI agent, EPG, DB backups)
        scheduler = startAutonomousScheduler();
      } catch (err) {
        console.error("[Core Stream Engine] Autonomous scheduler start error:", err);
      }
    }, 250).unref();
  });

  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[Core Stream Engine] Received ${signal}, draining active jobs for graceful shutdown...`);
    if (scheduler) {
      await scheduler.stop(2500);
    }
    closeRawDb();
    httpServer.close(() => {
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 1500).unref();
  };

  process.once("SIGINT", () => {
    void shutdown("SIGINT");
  });
  process.once("SIGTERM", () => {
    void shutdown("SIGTERM");
  });
  process.on("unhandledRejection", (reason) => {
    console.error("[Core Stream Engine] Unhandled Rejection (isolated):", reason);
  });
  process.on("uncaughtException", (err) => {
    console.error("[Core Stream Engine] Uncaught Exception (isolated):", err);
  });
}

startServer().catch((err) => {
  console.error("[Fatal Startup Error]:", err);
  process.exit(1);
});
