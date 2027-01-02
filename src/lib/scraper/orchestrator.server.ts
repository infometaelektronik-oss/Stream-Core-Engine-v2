// Core engine: discover -> enqueue -> parallel workers -> deep extract -> validate -> classify -> store -> feed.
import {
  dbAdmin as supabaseAdmin,
  getRawDb,
  enqueueCrawlJobs,
  computeDynamicBatchSize,
  scheduleJobRetryOrDead,
  normalizeFailoverGroup,
  quarantineStream,
  extractVodMetadata,
} from "@/lib/db";
import { pushToChoicely, deactivateOnChoicely } from "./choicely.server";
import {
  discoverFromPortal,
  DIRECT_PORTAL_SEEDS,
  SEED_PLAYLISTS,
  fetchIptvOrgIndex,
} from "./discovery.server";
import { smartFetch, pooled, telemetry } from "./fetch.server";
import { classifyContent, smartHeuristicResolve, discoverTurkishUrlsWithGeminiGrounding } from "./nlp.server";
import { classifyDeadStreamsWithAi, type DeadProbeCandidate } from "./dead-stream-ai.server";
import { isNvidiaCoolingDown } from "./nvidia-nim.server";
import { normKey } from "./epg.server";
import { notify } from "./webhooks.server";
import {
  cleanTitle,
  deepExtract,
  extractIframes,
  extractScripts,
  guessType,
  isShortOrTrailer,
  META_DESC_RE,
  OG_IMAGE_RE,
  TITLE_RE,
} from "./regex.server";
import { validateStream, inferResolutionFromUrl, tierFromBitrateKbps } from "./validate.server";
import { parseM3uExtended } from "./m3u-parser";
import {
  aiTriageCrawlJobs,
  aiVerifyStreamPreAdmit,
  getParallelAiWorkerSlots,
} from "./ai-router.server";
import { isBlockedMediaDomainOrUrl, isNonPlayableEmbedUrl } from "@/lib/url-blocklist";

type LogRow = {
  level: "info" | "ok" | "warn" | "error";
  phase: string;
  message: string;
  meta?: Record<string, string | number | boolean | null>;
};

function parseCustomHeaders(raw: unknown): Record<string, string> | undefined {
  if (!raw) return undefined;
  if (typeof raw === "object" && !Array.isArray(raw)) {
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      if (typeof v === "string" && v.trim()) out[k] = v;
    }
    return Object.keys(out).length ? out : undefined;
  }
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw);
      return parseCustomHeaders(parsed);
    } catch {
      return undefined;
    }
  }
  return undefined;
}

async function log(rows: LogRow[]) {
  if (!rows.length) return;
  const now = new Date().toISOString();
  await supabaseAdmin.from("scraper_logs").insert(
    rows.map((r) => ({ ...r, meta: (r.meta ?? {}) as never, created_at: now }))
  );
}

const CONCURRENCY = 6; // worker runtime allows 6 outbound connections per invocation

export type DiscoverySummary = {
  queries: number;
  enqueued: number;
  pages: number;
  candidates: number;
  validated: number;
  inserted: number;
  updated: number;
  pushed: number;
  logs: LogRow[];
};

/** Phase A — find candidate pages and push them into the shared job queue. */
export async function runDiscovery(opts: { manual?: boolean } = {}): Promise<DiscoverySummary> {
  const summary: DiscoverySummary = {
    queries: 0,
    enqueued: 0,
    pages: 0,
    candidates: 0,
    validated: 0,
    inserted: 0,
    updated: 0,
    pushed: 0,
    logs: [],
  };
  const buffer: LogRow[] = [];
  const push = (r: LogRow) => {
    buffer.push(r);
    summary.logs.push(r);
  };

  push({ level: "info", phase: "discover", message: `Keşif turu başladı${opts.manual ? " (manuel)" : ""}` });

  const { data: queries } = await supabaseAdmin
    .from("discovery_queries")
    .select("*")
    .eq("active", true)
    .order("last_run_at", { ascending: true, nullsFirst: true })
    .limit(12);

  const list: any[] = (queries as any[]) ?? [];
  summary.queries = list.length;
  let groundingBudget = 2;

  await pooled(list, CONCURRENCY, async (q: any) => {
    let hits: string[] = [];
    const engine = (q.engine || "gemini_ai").toLowerCase();
    const rawQuery = String(q.query || "");
    let via = engine;

    // Auto-deactivate legacy dorks, iptv-org, github, or archive.org queries (fixes inflated CinemaZenger hit counters)
    if (
      engine === "iptv_org" ||
      engine === "duckduckgo" ||
      engine === "github" ||
      /(inurl:|"index of"|filetype:|site:github|archive\.org|iptv-org)/i.test(rawQuery)
    ) {
      await supabaseAdmin
        .from("discovery_queries")
        .update({ active: false, last_run_at: new Date().toISOString() })
        .eq("id", q.id);
      push({
        level: "warn",
        phase: "discover",
        message: `Eski/geçersiz keşif sorgusu kapatıldı (${engine}): "${rawQuery.slice(0, 60)}"`,
      });
      return;
    }

    try {
      if (
        engine === "ddizi" ||
        engine === "dizipal" ||
        engine === "official_tr" ||
        engine === "vod_portals" ||
        engine === "cdn_scanner" ||
        engine === "world_live"
      ) {
        hits = await discoverFromPortal(engine, rawQuery);
      } else {
        via = "gemini_ai";
        const canUseGrounding = !isNvidiaCoolingDown().cooling && groundingBudget > 0;
        if (canUseGrounding) {
          groundingBudget -= 1;
        }
        const grounded = canUseGrounding
          ? await discoverTurkishUrlsWithGeminiGrounding(rawQuery, "all")
          : [];
        const set = new Set<string>(grounded.map((g) => g.url));
        if (/^https?:\/\//i.test(rawQuery)) {
          set.add(rawQuery.trim());
        }
        // Fallback to direct Turkish portal crawlers when Grounding returned nothing or is cooling down
        if (set.size === 0) {
          via = "direct_portal_fallback";
          const portalHits = await discoverFromPortal("vod_portals", rawQuery);
          for (const u of portalHits) set.add(u);
          for (const seedUrl of [
            ...DIRECT_PORTAL_SEEDS.ddizi.slice(0, 1),
            ...DIRECT_PORTAL_SEEDS.dizipal.slice(0, 1),
            ...DIRECT_PORTAL_SEEDS.official_tr.slice(0, 2),
          ]) {
            set.add(seedUrl);
          }
        }
        hits = Array.from(set);
      }
    } catch {
      /* ignore */
    }

    // Filter out blocked domains before enqueueing
    const cleanHits = hits.filter(
      (h) => /^https?:\/\//i.test(h) && !/(archive\.org|github\.com|githubusercontent\.com|iptv-org)/i.test(h)
    );

    // Enqueue per-query so `hit_count` reflects ACTUAL newly queued unique targets, never inflated duplicates
    const newlyQueuedForQuery = cleanHits.length
      ? enqueueCrawlJobs(cleanHits.slice(0, 40).map((url) => ({ url, depth: 0, idPrefix: "disc" })))
      : 0;
    summary.enqueued += newlyQueuedForQuery;

    push({
      level: newlyQueuedForQuery > 0 ? "ok" : "info",
      phase: "discover",
      message: `${via}: "${rawQuery.slice(0, 50)}" → ${cleanHits.length} aday, ${newlyQueuedForQuery} yeni görev kuyruğa alındı`,
    });

    await supabaseAdmin
      .from("discovery_queries")
      .update({
        last_run_at: new Date().toISOString(),
        hit_count: (q.hit_count ?? 0) + newlyQueuedForQuery,
      })
      .eq("id", q.id);
  });

  // Always check direct Turkish TV & Series portals (excluding archive/github/iptv-org)
  const directSeeds = [...DIRECT_PORTAL_SEEDS.ddizi, ...DIRECT_PORTAL_SEEDS.dizipal, ...DIRECT_PORTAL_SEEDS.official_tr.slice(0, 4)];
  if (directSeeds.length) {
    summary.enqueued += enqueueCrawlJobs(directSeeds.map((url) => ({ url, depth: 0, idPrefix: "disc" })));
  }

  push({ level: "ok", phase: "discover", message: `Toplam ${summary.enqueued} yeni görev kuyruğa alındı` });
  await log(buffer);

  // Immediately process an initial batch so manual runs show results right away
  const worked = await runWorker({ batch: computeDynamicBatchSize("worker", CONCURRENCY) });
  summary.pages = worked.pages;
  summary.candidates = worked.candidates;
  summary.validated = worked.validated;
  summary.inserted = worked.inserted;
  summary.updated = worked.updated;
  summary.pushed = worked.pushed;
  summary.logs.push(...worked.logs);
  return summary;
}

export type WorkerSummary = {
  pages: number;
  candidates: number;
  validated: number;
  inserted: number;
  updated: number;
  pushed: number;
  logs: LogRow[];
};

/** Phase B — claim jobs from the queue and process them in parallel. */
export async function runWorker(opts: { batch?: number } = {}): Promise<WorkerSummary> {
  telemetry.reset();
  const s: WorkerSummary = { pages: 0, candidates: 0, validated: 0, inserted: 0, updated: 0, pushed: 0, logs: [] };
  const buffer: LogRow[] = [];
  const push = (r: LogRow) => {
    buffer.push(r);
    s.logs.push(r);
  };

  // 1.2: Scale batch size dynamically based on queue depth while staying within concurrency & per-domain fairness bounds
  const requestedBatch = opts.batch ?? computeDynamicBatchSize("worker", CONCURRENCY);
  const perDomainCap = Math.max(2, Math.min(Math.ceil(requestedBatch / 3), 5));

  const { data: jobs } = await supabaseAdmin.rpc("claim_jobs", {
    _n: requestedBatch,
    _perDomainCap: perDomainCap,
    _excludeVodPortals: true,
  });
  const jobsList: any[] = (jobs as any[]) ?? [];
  if (!jobsList.length) {
    return s;
  }

  // Zero-wait queue triage: drop blocked/junk URLs before HTTP fetches and prioritize high-yield media pages
  const triage = await aiTriageCrawlJobs(
    jobsList.map((j: any) => ({ id: String(j.id), url: String(j.url || ""), depth: Number(j.depth || 0) }))
  );
  const dropSet = new Set(triage.dropIds);
  const prioritySet = new Set(triage.priorityIds);
  if (dropSet.size > 0) {
    const nowDead = new Date().toISOString();
    const deadStmt = getRawDb().prepare(
      "UPDATE crawl_jobs SET status = 'dead', error = 'AI Triyaj: Engellenen veya medya dışı URL', locked_at = NULL, finished_at = ? WHERE id = ?"
    );
    for (const dropId of dropSet) {
      deadStmt.run(nowDead, dropId);
    }
  }
  const activeJobsList = jobsList
    .filter((j: any) => !dropSet.has(String(j.id)))
    .sort((a: any, b: any) => Number(prioritySet.has(String(b.id))) - Number(prioritySet.has(String(a.id))));
  if (!activeJobsList.length) {
    return s;
  }

  await pooled(activeJobsList, CONCURRENCY, async (job: any) => {
    try {
      if (isBlockedMediaDomainOrUrl(job.url)) {
        getRawDb()
          .prepare("UPDATE crawl_jobs SET status = 'dead', error = 'Engellenmiş alan adı/URL', locked_at = NULL, finished_at = ? WHERE id = ?")
          .run(new Date().toISOString(), job.id);
        return;
      }
      const res = await smartFetch(job.url, {
        timeoutMs: 12000,
        referer: job.referer ?? undefined,
        attempts: 3,
      });
      if (!res.text) {
        // 1.3: Exponential backoff retry for transient failures; immediate dead for 404/410
        const retryState = scheduleJobRetryOrDead({
          id: job.id,
          httpStatus: res.status,
          error: `HTTP ${res.status}${res.blocked ? " (engellendi)" : ""}`,
          errorKind: res.errorKind,
          retryAfterSec: res.retryAfterSec,
        });
        push({
          level: "warn",
          phase: "fetch",
          message: `${job.url.slice(0, 65)} → ${res.status}${res.blocked ? " (engellendi)" : ""} [${retryState.finalStatus === "dead" ? "dead" : `yeniden deneme #${retryState.attempts}`}]`,
        });
        return;
      }
      s.pages += 1;

      const isPlaylist = (/\.m3u8?($|[?#])/i.test(job.url) || /#EXTM3U/i.test(res.text)) && /#EXTINF/i.test(res.text);
      const parsedM3u = isPlaylist ? parseM3uExtended(res.text, job.url) : null;

      type CandidateItem = {
        url: string;
        title?: string;
        category?: string;
        logo?: string | null;
        headers?: Record<string, string>;
        qualityTier?: string;
        resolution?: string | null;
        bitrateKbps?: number | null;
      };

      const candidateMap = new Map<string, CandidateItem>();

      if (parsedM3u && parsedM3u.items.length) {
        for (const it of parsedM3u.items) {
          candidateMap.set(it.streamUrl, {
            url: it.streamUrl,
            title: it.title,
            category: it.category,
            logo: it.logo,
            headers: it.customHeaders,
            qualityTier: it.qualityTier,
            resolution: it.resolution,
            bitrateKbps: it.bitrateKbps,
          });
        }
      } else {
        const extractedUrls = deepExtract(res.text, job.url);
        for (const u of extractedUrls) {
          candidateMap.set(u, { url: u });
        }
      }

      // One level deeper: iframes + external player scripts
      if (!isPlaylist && job.depth < 2) {
        const deeper = [
          ...extractIframes(res.text, job.url).slice(0, 3),
          ...extractScripts(res.text, job.url)
            .filter((u) => /player|embed|stream|hls|config|app|main/i.test(u))
            .slice(0, 4),
        ];
        await pooled(deeper, 4, async (u) => {
          const r2 = await smartFetch(u, { timeoutMs: 9000, referer: job.url, attempts: 2 });
          if (r2.text) {
            deepExtract(r2.text, u).forEach((x) => {
              if (!candidateMap.has(x)) candidateMap.set(x, { url: x });
            });
          }
        });
      }

      const offset = Number(job.url.match(/#offset=(\d+)/)?.[1] ?? 0);
      const allItems = Array.from(candidateMap.values());
      const CHUNK = 40;

      if (isPlaylist && offset === 0 && allItems.length > CHUNK) {
        const base = job.url.split("#")[0];
        const chunks: Array<{ url: string; depth: number; referer?: string | null; idPrefix: string }> = [];
        for (let o = CHUNK; o < Math.min(allItems.length, CHUNK * 25); o += CHUNK) {
          chunks.push({ url: `${base}#offset=${o}`, depth: job.depth, referer: job.referer, idPrefix: "chunk" });
        }
        const addedChunks = enqueueCrawlJobs(chunks);
        if (addedChunks > 0) {
          push({
            level: "info",
            phase: "extract",
            message: `Playlist ${allItems.length} akış → ${addedChunks} parçaya bölündü`,
          });
        }
      }

      // Kendini büyüten tarama: sayfadaki playlist/oynatıcı linklerini kuyruğa ekle
      if (!isPlaylist && job.depth < 2) {
        const links = new Set<string>();
        const hrefRe = /href=["']([^"'#]+)["']/gi;
        let hm: RegExpExecArray | null;
        while ((hm = hrefRe.exec(res.text)) && links.size < 15) {
          try {
            const u = new URL(hm[1], job.url);
            if (!/^https?:$/.test(u.protocol)) continue;
            if (/\.m3u8?($|\?)/i.test(u.pathname) && !candidateMap.has(u.href)) links.add(u.href);
            else if (
              u.host === new URL(job.url).host &&
              /(canli|live|izle|watch|player|embed|iptv|playlist|kanal|channel)/i.test(u.pathname)
            ) {
              links.add(u.href);
            }
          } catch {
            /* ignore */
          }
        }
        const arr = Array.from(links).filter((u) => u !== job.url);
        if (arr.length) {
          const addedLinks = enqueueCrawlJobs(
            arr.map((url) => ({ url, depth: job.depth + 1, referer: job.url, idPrefix: "link" }))
          );
          if (addedLinks > 0) {
            push({ level: "info", phase: "extract", message: `${addedLinks} yeni bağlantı takibe alındı` });
          }
        }
      }

      const rawSlice = allItems.slice(offset, offset + (isPlaylist ? CHUNK : 15));
      // Collapse multi-resolution MP4 siblings (e.g. _1920x1080.mp4 / _1280x720.mp4 / _426x240.mp4) to highest res only
      const collapsedItems: CandidateItem[] = [];
      if (!isPlaylist) {
        const resGroupBest = new Map<string, { item: CandidateItem; height: number }>();
        for (const it of rawSlice) {
          const m = it.url.match(/^(https?:\/\/[^?#]+?)_(\d{3,4})x(\d{3,4})\.mp4(\?[^#]*)?$/i);
          if (m) {
            const baseKey = m[1];
            const h = Number(m[3] || 0);
            const prev = resGroupBest.get(baseKey);
            if (!prev || h > prev.height) {
              resGroupBest.set(baseKey, { item: it, height: h });
            }
          } else {
            collapsedItems.push(it);
          }
        }
        for (const entry of resGroupBest.values()) {
          collapsedItems.push(entry.item);
        }
      }
      const uniqueItems = isPlaylist ? rawSlice : collapsedItems;
      s.candidates += uniqueItems.length;

      const htmlTitle = res.text.match(TITLE_RE)?.[1] ?? "";
      const desc = res.text.match(META_DESC_RE)?.[1] ?? "";
      const poster = res.text.match(OG_IMAGE_RE)?.[1] ?? null;
      const host = (() => {
        try {
          return new URL(job.url).host;
        } catch {
          return "unknown";
        }
      })();

      if (uniqueItems.length) {
        push({ level: "info", phase: "extract", message: `${host} → ${uniqueItems.length} aday akış işleniyor` });
      }

      await pooled(uniqueItems, 3, async (item) => {
        const stream = item.url;
        if (isBlockedMediaDomainOrUrl(stream, host, item.category) || isNonPlayableEmbedUrl(stream)) {
          return;
        }
        const v = await validateStream(stream, item.headers?.Referer || job.url, undefined, item.headers);
        const isPlayableMedia = v.ok && (v.isVideo || v.qualityTier === "AUDIO");

        // Zero-wait rule: never admit unverified/broken candidates into pending queue
        if (!isPlayableMedia || v.isShortClip) return;
        s.validated += 1;

        const rawTitle =
          item.title && !/^(bilinmeyen|unknown|untitled|stream|live)$/i.test(item.title)
            ? item.title
            : cleanTitle(htmlTitle);

        const heuristic = smartHeuristicResolve({
          title: rawTitle,
          stream_url: stream,
          source: host,
          source_website: job.url,
        });

        let finalTitle = heuristic.title || rawTitle || "Canlı Yayın";
        let category = item.category && item.category !== "Diğer" ? item.category : heuristic.category;
        const isLivePlaylistSource =
          isPlaylist ||
          /\.m3u(\?|#|$)/i.test(job.url) ||
          /iptv-org|open-tv-atlas|nexonic-iptv/i.test(job.url);
        let type: "live_tv" | "movie" | "series" | "radio" | "news" = isLivePlaylistSource
          ? heuristic.type === "radio"
            ? "radio"
            : "live_tv"
          : (heuristic.type || guessType(`${finalTitle} ${stream}`)) as
              | "live_tv"
              | "movie"
              | "series"
              | "radio"
              | "news";

        if (!finalTitle || /^(bilinmeyen|unknown|untitled|stream|live|canli yayin)$/i.test(finalTitle)) {
          const ai = await classifyContent({
            title: finalTitle,
            description: desc,
            sourceUrl: job.url,
            streamUrl: stream,
          });
          if (ai?.title) finalTitle = ai.title;
          if (ai?.category) category = ai.category;
          if (ai?.type) type = ai.type;
        }

        if (isShortOrTrailer(finalTitle, stream)) {
          push({
            level: "warn",
            phase: "extract",
            message: `[Filtre] Kısa video / fragman elendi: ${finalTitle}`,
          });
          return;
        }

        // Route playlist batches -> playlist_surgeon, movies/series -> vod_classifier, live web -> queue_worker
        const preAdmitRole = isPlaylist
          ? "playlist_surgeon"
          : type === "movie" || type === "series"
          ? "vod_classifier"
          : "queue_worker";
        const aiVerdict = await aiVerifyStreamPreAdmit(preAdmitRole, {
          url: stream,
          title: finalTitle,
          category,
          source: host,
          type,
          referer: job.url,
          bitrateKbps: v.bitrateKbps ?? item.bitrateKbps ?? null,
          resolution: v.resolution,
        });
        if (!aiVerdict.approved) {
          push({
            level: "warn",
            phase: "extract",
            message: `[AI Kapı Reddi - ${aiVerdict.usedModel}] ${finalTitle}: ${aiVerdict.reason}`,
          });
          return;
        }
        finalTitle = aiVerdict.title || finalTitle;
        category = aiVerdict.category || category;
        type = aiVerdict.type || type;

        const isTurkish =
          heuristic.isTurkish ||
          heuristic.geo_country === "TR" ||
          /trt|atv|show\s*tv|star\s*tv|kanal\s*d|tv8|now\s*tv|habertürk|sözcü|ntv|a\s*haber/i.test(finalTitle);
        const geoCountry = isTurkish ? "TR" : v.geoCountry || heuristic.geo_country || null;
        const resolvedQualityTier =
          v.qualityTier !== "unknown"
            ? v.qualityTier
            : item.qualityTier && item.qualityTier !== "unknown"
            ? item.qualityTier
            : tierFromBitrateKbps(v.bitrateKbps || item.bitrateKbps).qualityTier;
        const resolvedResolution =
          v.resolution !== "unknown" && v.resolution !== "auto"
            ? v.resolution
            : item.resolution || tierFromBitrateKbps(v.bitrateKbps || item.bitrateKbps).resolution || "auto";

        const priority = isTurkish
          ? 100
          : resolvedQualityTier === "FHD"
          ? 30
          : resolvedQualityTier === "HD"
          ? 20
          : 10;

        const customHeaders = {
          ...v.customHeaders,
          ...(item.headers || {}),
        };
        const failoverGroup = normalizeFailoverGroup(finalTitle, type);
        const nowIso = new Date().toISOString();
        const vodMeta =
          type === "movie" || type === "series" || type === "news"
            ? extractVodMetadata(finalTitle, stream, category, host, job.url, v.variants)
            : {
                releaseYear: null,
                broadcaster: null,
                seasonNumber: null,
                episodeNumber: null,
                audioLang: aiVerdict.audioLang || "orijinal",
                platformBrand: aiVerdict.platformBrand || null,
              };

        const row = {
          title: finalTitle,
          normalized_title: normKey(finalTitle),
          type,
          category: v.geoBlocked ? `${category} (GEO)` : category,
          stream_url: stream,
          poster_image_url: item.logo || poster,
          resolution: resolvedResolution,
          quality_tier: resolvedQualityTier,
          quality_reason: resolvedQualityTier === "unknown" ? v.qualityReason : null,
          bitrate_kbps: v.bitrateKbps ?? item.bitrateKbps ?? null,
          variants: v.variants as never,
          response_ms: v.responseMs,
          geo_country: geoCountry,
          priority,
          source: host,
          source_website: job.url,
          custom_headers: customHeaders as never,
          failover_group: failoverGroup,
          release_year: vodMeta.releaseYear,
          broadcaster: vodMeta.broadcaster,
          season_number: vodMeta.seasonNumber,
          episode_number: vodMeta.episodeNumber,
          audio_lang: aiVerdict.audioLang || vodMeta.audioLang || null,
          platform_brand: aiVerdict.platformBrand || vodMeta.platformBrand || null,
          status: isPlayableMedia ? "active" : "pending",
          failure_count: isPlayableMedia ? 0 : 1,
          last_checked_at: nowIso,
          is_active: isPlayableMedia,
          created_at: nowIso,
          updated_at: nowIso,
        };

        const { data: existing } = await supabaseAdmin
          .from("autonomous_streams")
          .select("id, status")
          .eq("stream_url", stream)
          .maybeSingle();

        if (existing) {
          if (isPlayableMedia) {
            const { created_at: _skipCreatedAt, ...updateRow } = row;
            await supabaseAdmin
              .from("autonomous_streams")
              .update({ ...updateRow, updated_at: nowIso } as never)
              .eq("id", existing.id);
            s.updated += 1;
          }
        } else {
          await supabaseAdmin.from("autonomous_streams").insert(row as never);
          if (isPlayableMedia) {
            s.inserted += 1;
            push({
              level: "ok",
              phase: "extract",
              message: `+ ${finalTitle} [${row.quality_tier} ${row.category}]${isTurkish ? " 🇹🇷" : ""}`,
            });
          }
        }

        if (isPlayableMedia) {
          const cp = await pushToChoicely({
            title: finalTitle,
            type,
            source: host,
            category,
            poster_image_url: row.poster_image_url,
            video_stream_url: stream,
            is_active: true,
            custom_headers: customHeaders,
            resolution: row.resolution,
          });
          if (cp.ok) {
            s.pushed += 1;
            await supabaseAdmin
              .from("autonomous_streams")
              .update({ last_pushed_at: nowIso, ...(cp.id ? { choicely_id: cp.id } : {}) } as never)
              .eq("stream_url", stream);
          }
        }
      });

      await supabaseAdmin
        .from("crawl_jobs")
        .update({ status: "done", locked_at: null, finished_at: new Date().toISOString() })
        .eq("id", job.id);
    } catch (e) {
      const retryState = scheduleJobRetryOrDead({
        id: job.id,
        error: (e as Error).message,
        errorKind: "exception",
      });
      push({
        level: "error",
        phase: "worker",
        message: `${job.url.slice(0, 60)}: ${(e as Error).message} [${retryState.finalStatus}]`,
      });
    }
  });

  const t = telemetry.snapshot();
  await supabaseAdmin.from("engine_metrics").insert({ kind: "worker", ...t, found: s.inserted });
  push({
    level: "info",
    phase: "worker",
    message: `Tur bitti — ${s.inserted} yeni, ${s.updated} güncel, ${t.banned} engel, ${t.timeouts} zaman aşımı, ort. ${t.avg_ms}ms`,
  });
  if (s.inserted > 0) {
    await notify("new_source", "Yeni akışlar bulundu", `${s.inserted} yeni akış eklendi (${s.pages} sayfa tarandı).`);
  }
  await log(buffer);
  return s;
}

export type PendingVerifySummary = {
  checked: number;
  activated: number;
  markedDead: number;
  deferred: number;
  remainingPending: number;
  providersUsed: string[];
};

/** Parallel Multi-AI + playback verifier with ZERO deferral: drains pending streams cleanly into active or quarantined. */
export async function runPendingVerification(
  batchSize?: number,
  opts?: { drainAll?: boolean }
): Promise<PendingVerifySummary> {
  const db = getRawDb();
  const pendingCountRow = db
    .prepare("SELECT count(*) as c FROM autonomous_streams WHERE status = 'pending'")
    .get() as { c: number } | undefined;
  const totalPending = Number(pendingCountRow?.c || 0);

  const defaultBatch = opts?.drainAll
    ? Math.min(Math.max(120, totalPending), 180)
    : totalPending > 500
    ? Math.max(60, computeDynamicBatchSize("pending", CONCURRENCY) * 2)
    : computeDynamicBatchSize("pending", CONCURRENCY);
  const limit = Math.max(1, Math.min(batchSize ?? defaultBatch, 100));
  const summary: PendingVerifySummary = {
    checked: 0,
    activated: 0,
    markedDead: 0,
    deferred: 0,
    remainingPending: totalPending,
    providersUsed: [],
  };

  const rows = db
    .prepare(
      `SELECT id, title, type, category, source, stream_url, source_website, custom_headers, geo_country, failure_count, quality_tier, resolution, bitrate_kbps
       FROM autonomous_streams
       WHERE status = 'pending'
         AND stream_url LIKE 'http%'
       ORDER BY
         CASE WHEN type IN ('movie', 'series', 'news') THEN 0 ELSE 1 END ASC,
         CASE WHEN geo_country = 'TR' THEN 0 ELSE 1 END ASC,
         COALESCE(last_checked_at, '') ASC,
         updated_at ASC
       LIMIT ?`
    )
    .all(limit) as Array<{
    id: string;
    title: string;
    type: string;
    category: string | null;
    source: string | null;
    stream_url: string;
    source_website: string | null;
    custom_headers: string | null;
    geo_country: string | null;
    failure_count: number;
    quality_tier: string | null;
    resolution: string | null;
    bitrate_kbps: number | null;
  }>;

  if (!rows.length) {
    // Also clean up any non-http pending rows so pending hits exact 0
    const nonHttpRes = db
      .prepare(
        `UPDATE autonomous_streams
         SET status = 'quarantined', is_active = 0, quarantine_reason = 'Geçersiz URL protokolü (pending temizliği)', updated_at = ?
         WHERE status = 'pending' AND (stream_url IS NULL OR stream_url NOT LIKE 'http%')`
      )
      .run(new Date().toISOString());
    summary.markedDead += Number(nonHttpRes.changes || 0);
    summary.remainingPending = Number(
      (db.prepare("SELECT count(*) as c FROM autonomous_streams WHERE status = 'pending'").get() as { c: number } | undefined)?.c || 0
    );
    return summary;
  }

  const aiSlots = getParallelAiWorkerSlots();
  const parallelWidth = Math.min(32, Math.max(20, aiSlots.length * 4));
  const usedSet = new Set<string>();
  let slotCursor = 0;

  await pooled(rows, parallelWidth, async (row) => {
    summary.checked++;
    const nowIso = new Date().toISOString();
    const assignedSlot = aiSlots[slotCursor++ % aiSlots.length];

    // Quarantine blocked sources non-destructively (Nomos Zero-Delete Guardrail)
    if (
      isBlockedMediaDomainOrUrl(row.stream_url, row.source, row.category, row.id) ||
      isNonPlayableEmbedUrl(row.stream_url)
    ) {
      db.prepare(
        `UPDATE autonomous_streams
         SET status = 'quarantined',
             is_active = 0,
             quarantine_reason = 'Engelli/geçersiz kaynak [Nomos Kalkanı: Silinmeden karantinaya alındı]',
             updated_at = ?
         WHERE id = ?`
      ).run(nowIso, row.id);
      summary.markedDead++;
      return;
    }

    const v = await validateStream(
      row.stream_url,
      row.source_website ?? undefined,
      row.geo_country ?? undefined,
      parseCustomHeaders(row.custom_headers)
    );

    if (v.ok && (v.isVideo || v.qualityTier === "AUDIO") && !v.isShortClip) {
      const verdict = await aiVerifyStreamPreAdmit("pending_verify", {
        url: row.stream_url,
        title: row.title,
        category: row.category || undefined,
        source: row.source || undefined,
        type: row.type,
        referer: row.source_website || undefined,
        bitrateKbps: v.bitrateKbps ?? row.bitrate_kbps ?? null,
        resolution: v.resolution,
        preferredProvider: assignedSlot,
      });
      usedSet.add(`${verdict.usedProvider}:${verdict.usedModel}`);

      if (!verdict.approved) {
        quarantineStream(row.id, `AI Bekleyen Onay Reddi (${verdict.usedModel}): ${verdict.reason}`);
        summary.markedDead++;
        return;
      }

      const qTier =
        v.qualityTier !== "unknown"
          ? v.qualityTier
          : verdict.quality || row.quality_tier || tierFromBitrateKbps(v.bitrateKbps).qualityTier;
      const resLabel =
        v.resolution !== "unknown" && v.resolution !== "auto"
          ? v.resolution
          : row.resolution && row.resolution !== "unknown"
          ? row.resolution
          : "auto";
      const finalTitle = verdict.title || row.title;
      const finalType = verdict.type || row.type;
      const finalCat = verdict.category || row.category || "Genel";
      const vodMeta = extractVodMetadata(finalTitle, row.stream_url, finalCat, row.source, row.source_website, v.variants);

      db.prepare(
        `UPDATE autonomous_streams
         SET title = ?,
             normalized_title = ?,
             type = ?,
             category = ?,
             status = 'active',
             is_active = 1,
             failure_count = 0,
             quarantine_reason = NULL,
             first_failed_at = NULL,
             resolution = ?,
             quality_tier = ?,
             quality_reason = ?,
             bitrate_kbps = COALESCE(?, bitrate_kbps),
             variants = ?,
             response_ms = ?,
             release_year = COALESCE(release_year, ?),
             broadcaster = COALESCE(broadcaster, ?),
             season_number = COALESCE(season_number, ?),
             episode_number = COALESCE(episode_number, ?),
             audio_lang = COALESCE(?, audio_lang),
             platform_brand = COALESCE(?, platform_brand),
             last_checked_at = ?,
             updated_at = ?
         WHERE id = ?`
      ).run(
        finalTitle,
        normKey(finalTitle),
        finalType,
        finalCat,
        resLabel,
        qTier,
        qTier === "unknown" ? (v.qualityReason ?? null) : null,
        v.bitrateKbps ?? null,
        JSON.stringify(v.variants || []),
        v.responseMs,
        vodMeta.releaseYear,
        vodMeta.broadcaster,
        vodMeta.seasonNumber,
        vodMeta.episodeNumber,
        verdict.audioLang || vodMeta.audioLang || null,
        verdict.platformBrand || vodMeta.platformBrand || null,
        nowIso,
        nowIso,
        row.id
      );
      summary.activated++;
      return;
    }

    // Zero deferral rule: never leave failed items stuck in pending; quarantine immediately so pending drains to 0
    const nextFail = (row.failure_count || 0) + 1;
    quarantineStream(row.id, v.errorReason || "Pending doğrulama başarısız oldu (ertelemeksizin karantinaya alındı)");
    db.prepare("UPDATE autonomous_streams SET failure_count = ? WHERE id = ?").run(nextFail, row.id);
    summary.markedDead++;
  });

  summary.providersUsed = Array.from(usedSet);
  summary.remainingPending = Number(
    (db.prepare("SELECT count(*) as c FROM autonomous_streams WHERE status = 'pending'").get() as { c: number } | undefined)?.c || 0
  );

  if (summary.checked > 0) {
    db.prepare(
      `INSERT INTO scraper_logs (level, phase, message, meta, created_at)
       VALUES (?, 'pending_verify', ?, ?, ?)`
    ).run(
      summary.activated > 0 ? "ok" : "info",
      `Paralel Çoklu AI Doğrulama: ${summary.checked} tarandı → ${summary.activated} aktif, ${summary.markedDead} karantina, 0 ertelendi (Kalan: ${summary.remainingPending}).`,
      JSON.stringify(summary),
      new Date().toISOString()
    );
  }

  return summary;
}

export type HealthSummary = {
  checked: number;
  killed: number;
  quarantined: number;
  suspicious: number;
  restored: number;
  removedFromChoicely: number;
  healthScore: number;
  updatedAt: string;
  message: string;
};

const QUARANTINE_DELETE_WINDOW_MS = 6 * 3600 * 1000; // 6 hours continuous quarantine before permanent deletion

export async function runHealthCheck(): Promise<HealthSummary> {
  telemetry.reset();
  const baseLimit = Math.max(48, computeDynamicBatchSize("health", CONCURRENCY));
  let backlogQ = 0;
  try {
    const qRow = getRawDb()
      .prepare("SELECT count(*) as c FROM autonomous_streams WHERE status = 'quarantined'")
      .get() as { c: number } | undefined;
    backlogQ = Number(qRow?.c || 0);
  } catch {}
  const limit = backlogQ > 500 ? Math.max(baseLimit, 240) : backlogQ > 100 ? Math.max(baseLimit, 140) : baseLimit;
  const healthConcurrency = backlogQ > 500 ? Math.max(CONCURRENCY, 16) : Math.max(CONCURRENCY, 10);
  const updatedAt = new Date().toISOString();
  const summary: HealthSummary = {
    checked: 0,
    killed: 0,
    quarantined: 0,
    suspicious: 0,
    restored: 0,
    removedFromChoicely: 0,
    healthScore: 100,
    updatedAt,
    message: "",
  };

  // Check active & quarantined streams cleanly separated from pending queue
  const rowsList = getRawDb()
    .prepare(
      `SELECT id, title, type, quality_tier, resolution, stream_url, failure_count, status, choicely_id, source_website, custom_headers, geo_country, first_failed_at, quarantined_at
       FROM autonomous_streams
       WHERE status IN ('active', 'quarantined')
         AND COALESCE(source, '') NOT LIKE 'youtube:%'
       ORDER BY
         CASE WHEN status = 'quarantined' THEN 0 ELSE 1 END ASC,
         COALESCE(last_checked_at, '') ASC
       LIMIT ?`
    )
    .all(limit) as any[];

  const isProtectedHighResVod = (row: any): boolean => {
    const t = String(row?.type || "").toLowerCase();
    if (t !== "movie" && t !== "series") return false;
    const marker = `${row?.quality_tier || ""} ${row?.resolution || ""} ${row?.title || ""} ${row?.stream_url || ""}`;
    return /\b(1080p?|fhd|full\s*hd|4k|uhd|2160p?)\b/i.test(marker);
  };

  const isRefreshableTokenStream = (row: any): boolean => {
    const hdrs = String(row?.custom_headers || "");
    const u = String(row?.stream_url || "");
    const src = String(row?.source_website || "");
    return (
      /X-FastPlay-Embed|X-FilmCehennemi-Page/i.test(hdrs) ||
      /fastplay\.mom|hdfilmcehennemi\./i.test(`${u} ${src}`)
    );
  };

  const buffer: LogRow[] = [
    { level: "info", phase: "health", message: `Otonom sağlık taraması: ${rowsList.length} aktif/karantina akış` },
  ];
  const failedItems: Array<{
    row: any;
    candidate: DeadProbeCandidate;
    transientFailure: boolean;
    protectedVod: boolean;
    refreshableToken: boolean;
  }> = [];

  await pooled(rowsList, healthConcurrency, async (row: any) => {
    summary.checked += 1;
    const parsedHdrs = parseCustomHeaders(row.custom_headers);
    const v = await validateStream(
      row.stream_url,
      row.source_website ?? undefined,
      row.geo_country ?? undefined,
      parsedHdrs
    );
    const now = new Date().toISOString();
    if (v.ok && (v.isVideo || v.qualityTier === "AUDIO")) {
      getRawDb().prepare(
        `UPDATE autonomous_streams
         SET failure_count = 0,
             status = 'active',
             is_active = 1,
             quarantine_reason = NULL,
             quarantined_at = NULL,
             first_failed_at = NULL,
             quality_tier = CASE WHEN ? != 'unknown' THEN ? ELSE quality_tier END,
             quality_reason = ?,
             bitrate_kbps = COALESCE(?, bitrate_kbps),
             variants = ?,
             response_ms = ?,
             last_checked_at = ?,
             updated_at = ?
         WHERE id = ?`
      ).run(
        v.qualityTier,
        v.qualityTier,
        v.qualityTier === "unknown" ? (v.qualityReason ?? null) : null,
        v.bitrateKbps ?? null,
        JSON.stringify(v.variants || []),
        v.responseMs,
        now,
        now,
        row.id
      );
      if (row.status !== "active") summary.restored += 1;
    } else {
      const refreshableToken = isRefreshableTokenStream(row);
      const protectedVod = isProtectedHighResVod(row);

      // Self-heal expired FastPlay / HDFilmCehennemi signed manifest tokens before flagging as failed
      if (refreshableToken) {
        const sourcePage = parsedHdrs?.["X-FilmCehennemi-Page"] || row.source_website;
        const embedUrl = parsedHdrs?.["X-FastPlay-Embed"];
        if (sourcePage || embedUrl) {
          try {
            const [{ extractStaticPlayerStreams }, { selectBestFullHdStream }] = await Promise.all([
              import("./turkish-media-crawler.server"),
              import("./vod-quality.server"),
            ]);
            const targetPage = sourcePage || embedUrl;
            const pageRes = await smartFetch(targetPage, {
              timeoutMs: 7000,
              kind: "document",
              country: "TR",
              attempts: 1,
              extraHeaders: {
                "User-Agent":
                  parsedHdrs?.["User-Agent"] ||
                  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36",
              },
            });
            if (pageRes.text && pageRes.status >= 200 && pageRes.status < 400) {
              const extracted = await extractStaticPlayerStreams(pageRes.text, pageRes.finalUrl || targetPage);
              const picked = await selectBestFullHdStream(
                extracted.streams,
                targetPage,
                row.title || "",
                extracted.extraHeadersByUrl
              );
              if (picked?.url && picked.val?.ok) {
                const refreshedHdrs = picked.val.customHeaders || extracted.extraHeadersByUrl[picked.url] || parsedHdrs || {};
                getRawDb().prepare(
                  `UPDATE autonomous_streams
                   SET stream_url = ?,
                       custom_headers = ?,
                       failure_count = 0,
                       status = 'active',
                       is_active = 1,
                       quarantine_reason = NULL,
                       quarantined_at = NULL,
                       first_failed_at = NULL,
                       quality_tier = CASE WHEN ? != 'unknown' THEN ? ELSE quality_tier END,
                       resolution = CASE WHEN ? NOT IN ('unknown', 'auto') THEN ? ELSE resolution END,
                       bitrate_kbps = COALESCE(?, bitrate_kbps),
                       variants = ?,
                       response_ms = ?,
                       last_checked_at = ?,
                       updated_at = ?
                   WHERE id = ?`
                ).run(
                  picked.url,
                  JSON.stringify(refreshedHdrs),
                  picked.val.qualityTier,
                  picked.val.qualityTier,
                  picked.val.resolution,
                  picked.val.resolution,
                  picked.val.bitrateKbps ?? null,
                  JSON.stringify(picked.val.variants || []),
                  picked.val.responseMs ?? v.responseMs,
                  now,
                  now,
                  row.id
                );
                if (row.status !== "active") summary.restored += 1;
                return;
              }
            }
          } catch {}
        }
      }

      let domain = "unknown";
      try {
        domain = new URL(row.stream_url).hostname;
      } catch {}
      failedItems.push({
        row,
        transientFailure: Boolean(v.transientFailure),
        protectedVod,
        refreshableToken,
        candidate: {
          id: row.id,
          title: row.title || "Bilinmeyen Yayın",
          streamUrl: row.stream_url,
          httpStatus: v.status || 0,
          isVideo: v.isVideo,
          failureCount: (row.failure_count ?? 0) + 1,
          errorReason: v.errorReason || (v.status === 0 ? "Timeout veya bağlantı reddi" : `HTTP ${v.status}`),
          domain,
          type: row.type || undefined,
          qualityTier: row.quality_tier || undefined,
          resolution: row.resolution || undefined,
          hasRefreshableToken: refreshableToken,
        },
      });
    }
  });

  if (failedItems.length > 0) {
    const aiMap = await classifyDeadStreamsWithAi(failedItems.map((f) => f.candidate));
    const now = new Date().toISOString();

    for (const { row, candidate, transientFailure, protectedVod, refreshableToken } of failedItems) {
      const verdict = aiMap.get(row.id) || {
        classification: "supheli" as const,
        reason: candidate.errorReason,
        usedAi: false,
      };
      const nextFail = candidate.failureCount;
      const isTemporaryHttp =
        transientFailure ||
        candidate.httpStatus === 0 ||
        candidate.httpStatus === 403 ||
        candidate.httpStatus === 408 ||
        candidate.httpStatus === 429 ||
        candidate.httpStatus >= 500;

      // Working Link & 1080p/FHD Protection Shield:
      // NEVER quarantine an active stream on a single failure or transient error.
      if (row.status === "active") {
        const minFailsToQuarantine =
          protectedVod || refreshableToken
            ? isTemporaryHttp || verdict.classification !== "kesin_olu"
              ? 4
              : 3
            : isTemporaryHttp || verdict.classification === "saglam"
            ? 3
            : 2;

        if (nextFail < minFailsToQuarantine) {
          summary.suspicious += 1;
          getRawDb().prepare(
            `UPDATE autonomous_streams
             SET failure_count = ?, first_failed_at = COALESCE(first_failed_at, ?), last_checked_at = ?, updated_at = ?
             WHERE id = ?`
          ).run(nextFail, now, now, now, row.id);
          continue;
        }

        quarantineStream(row.id, verdict.reason);
        getRawDb().prepare("UPDATE autonomous_streams SET failure_count = ? WHERE id = ?").run(nextFail, row.id);
        summary.quarantined += 1;
        continue;
      }

      const minFailsToInactive = protectedVod || refreshableToken ? 6 : 3;
      if (nextFail >= minFailsToInactive && row.status === "quarantined") {
        getRawDb().prepare(
          `UPDATE autonomous_streams
           SET failure_count = ?, status = 'inactive', is_active = 0, quarantine_reason = ?, last_checked_at = ?, updated_at = ?
           WHERE id = ?`
        ).run(nextFail, verdict.reason, now, now, row.id);
        summary.killed += 1;
        if (row.choicely_id && (await deactivateOnChoicely(row.choicely_id, row.stream_url)).ok) {
          summary.removedFromChoicely += 1;
        }
      } else {
        summary.suspicious += 1;
        getRawDb().prepare(
          `UPDATE autonomous_streams
           SET failure_count = ?, first_failed_at = COALESCE(first_failed_at, ?), last_checked_at = ?, updated_at = ?
           WHERE id = ?`
        ).run(nextFail, now, now, now, row.id);
      }
    }
  }

  const db = getRawDb();
  const ratioRow = db
    .prepare(
      `SELECT
         coalesce(sum(CASE WHEN status = 'active' THEN 1 ELSE 0 END), 0) as activeCnt,
         coalesce(sum(CASE WHEN status = 'quarantined' THEN 1 ELSE 0 END), 0) as qCnt
       FROM autonomous_streams`
    )
    .get() as { activeCnt: number; qCnt: number } | undefined;
  const activeCnt = Number(ratioRow?.activeCnt || 0);
  const qCnt = Number(ratioRow?.qCnt || 0);
  summary.healthScore = Math.max(40, Math.min(100, Math.round((activeCnt / Math.max(1, activeCnt + qCnt)) * 100)));
  summary.updatedAt = new Date().toISOString();
  summary.message = `Sağlık Taraması Tamamlandı: ${summary.checked} kontrol, ${summary.restored} kurtarıldı, ${summary.quarantined} karantina, ${summary.killed} pasif (Sağlık: %${summary.healthScore})`;

  try {
    db.prepare(
      `INSERT INTO engine_settings (key, value, updated_at)
       VALUES ('last_health_summary', ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
    ).run(JSON.stringify(summary), summary.updatedAt);
  } catch {}

  const t = telemetry.snapshot();
  await supabaseAdmin.from("engine_metrics").insert({ kind: "health", ...t, found: summary.restored });
  buffer.push({
    level: "ok",
    phase: "health",
    message: summary.message,
  });
  await log(buffer);
  return summary;
}

const CAT_TR: Record<string, string> = {
  news: "Haber",
  sports: "Spor",
  movies: "Sinema",
  series: "Dizi",
  music: "Müzik",
  kids: "Çocuk",
  animation: "Çocuk",
  documentary: "Belgesel",
  religious: "Dini",
  general: "Ulusal",
  entertainment: "Eğlence",
  comedy: "Eğlence",
  culture: "Kültür",
  classic: "Sinema",
};

function normalizeIptvQualityTier(quality: string | null | undefined, url: string): string {
  const q = (quality || "").toLowerCase();
  if (/2160|4k|uhd/.test(q)) return "4K";
  if (/1080|1440|fhd/.test(q)) return "FHD";
  if (/720|576|\bhd\b/.test(q)) return "HD";
  if (/480|360|240|\bsd\b/.test(q)) return "SD";
  const inferred = inferResolutionFromUrl(url);
  return inferred.qualityTier !== "unknown" ? inferred.qualityTier : "unknown";
}

/** iptv-org açık indeksinden yeni akışları toplu ekler; doğrulamayı runPendingVerification yapar. */
export async function ingestIptvOrg(max = 1500): Promise<number> {
  const idx = await fetchIptvOrgIndex();
  if (!idx.length) return 0;
  const known = new Set<string>();
  for (let from = 0; ; from += 1000) {
    const { data } = await supabaseAdmin.from("autonomous_streams").select("stream_url").range(from, from + 999);
    ((data as any[]) ?? []).forEach((r: any) => known.add(r.stream_url));
    if (!data || (data as any[]).length < 1000) break;
  }
  const fresh = idx
    .filter((s) => !known.has(s.url))
    .sort((a, b) => Number(b.country === "TR") - Number(a.country === "TR"))
    .slice(0, max);
  let inserted = 0;
  for (let i = 0; i < fresh.length; i += 300) {
    const rows = fresh.slice(i, i + 300).map((s) => {
      const title = cleanTitle(s.title);
      const type = "live_tv";
      const category =
        s.category === "movies"
          ? "Sinema Kanalları"
          : s.category === "series"
          ? "Dizi Kanalları"
          : CAT_TR[s.category] ?? "Diğer";
      const headers: Record<string, string> = {};
      if (s.referrer) headers["Referer"] = s.referrer;
      if (s.user_agent) headers["User-Agent"] = s.user_agent;
      const now = new Date().toISOString();
      const qTier = normalizeIptvQualityTier(s.quality, s.url);
      return {
        title,
        normalized_title: normKey(title),
        type,
        category,
        stream_url: s.url,
        resolution: s.quality ?? "unknown",
        quality_tier: qTier,
        quality_reason: qTier === "unknown" ? "iptv-org indeksinde çözünürlük etiketi yok (pending)" : null,
        geo_country: s.country,
        priority: 5,
        source: "iptv-org",
        source_website: "https://github.com/iptv-org/iptv",
        custom_headers: headers as never,
        failover_group: normalizeFailoverGroup(title, type),
        status: "pending",
        is_active: false,
        failure_count: 0,
        created_at: now,
        updated_at: now,
      };
    });
    const { data, error } = await supabaseAdmin.from("autonomous_streams").insert(rows as never).select("id");
    if (!error) inserted += data?.length ?? 0;
  }
  return inserted;
}

/** YouTube watch linkleri doğrudan dahili oynatıcıda çalışmadığı için devre dışı bırakıldı; yerine DDizi / DiziPal / VOD Crawler kullanılır. */
export async function ingestYouTube(_hour: number, _perRun = 0) {
  return { queries: [] as string[], accepted: 0, inserted: 0 };
}
