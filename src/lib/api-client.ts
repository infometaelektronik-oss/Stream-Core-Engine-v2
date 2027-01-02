import {
  cachedJsonFetch,
  browserRequestQueue,
  browserCache,
  invalidateApiCache,
  isClientRateLimited,
} from "./client-cache-queue";

export interface ScrapingSkillItem {
  id: string;
  name: string;
  status: "active" | "ready" | "standby";
  detail: string;
  metric: string;
}

export interface OverviewResponse {
  streams: {
    total: number;
    active: number;
    pending?: number;
    quarantined?: number;
    dead: number;
    fhd: number;
    hd: number;
    sd: number;
    liveTvActive?: number;
    newsCount?: number;
    vodTotal?: number;
    vodMovies?: number;
    vodSeries?: number;
    vodFhd?: number;
    vodYesilcam?: number;
    vodTurkSinema?: number;
    vodForeignSeries?: number;
    vodDublaj?: number;
    vodAltyazili?: number;
    programCount?: number;
    comedyProgramCount?: number;
    vodYerliPlatforms?: number;
    vodYabanciPlatforms?: number;
    excludedCount?: number;
    deletedAuditCount?: number;
    breakdownNote?: {
      archiveCount: number;
      githubIptvCount: number;
      embedAudioCount: number;
    };
  };
  engine: {
    queuedJobs: number;
    runningJobs?: number;
    doneJobs?: number;
    skippedJobs?: number;
    deadJobs?: number;
    activeProxies: number;
    activeSkillsCount?: number;
    scrapingSkills?: ScrapingSkillItem[];
    activeClients: number;
    totalQueries: number;
    journalMode?: string;
    sourceReliability?: any[];
    healthScore?: number;
    lastHealthCheckAt?: string | null;
    lastHealthSummary?: any;
  };
  logs: Array<{
    id: number;
    level: string;
    phase: string;
    message: string;
    meta?: any;
    created_at: string;
  }>;
  metrics: Array<any>;
  lastChecked: string;
  aiProof?: {
    totalCalls: number;
    totalApproved: number;
    totalRejected: number;
    activeRolesCount: number;
    configuredProvidersCount: number;
    lastRunAt: string | null;
    lastRoleId: string | null;
    lastProvider: string | null;
    lastModel: string | null;
    lastSummary: string | null;
    roles: Array<{
      roleId: string;
      label: string;
      primaryProvider: string;
      primaryModel: string;
      enabled: boolean;
      calls: number;
      approved: number;
      rejected: number;
      lastRunAt: string | null;
      lastProvider: string | null;
      lastModel: string | null;
      lastSummary: string | null;
    }>;
  };
  tvBroProof?: {
    playwrightReady: boolean;
    chromiumBinary: string | null;
    heartbeat: {
      targetsVisited: number;
      subpagesVisited: number;
      capturedCount: number;
      verifiedAdmitted: number;
      rejectedCount: number;
      usedModels: string[];
      ranAt: string;
      lastError: string | null;
    } | null;
    activeTargetsCount: number;
    totalTargetsCount: number;
    capturedStreamsCount: number;
    recentLogs: Array<{ id: number; level: string; phase: string; message: string; created_at: string }>;
  };
}

export interface StreamItem {
  id: string;
  title: string;
  type: string;
  category: string | null;
  genres?: string | null;
  stream_url: string;
  poster_image_url: string | null;
  resolution: string | null;
  quality_tier: string | null;
  bitrate_kbps: number | null;
  response_ms: number | null;
  status: string;
  failure_count: number;
  source: string | null;
  source_website?: string | null;
  priority: number;
  geo_country?: string | null;
  audio_lang?: string | null;
  platform_brand?: string | null;
  origin_scope?: "yerli" | "yabanci" | string | null;
  media_kind?: string | null;
  iptv_group?: string | null;
  channel_type?: string | null;
  release_year?: number | null;
  broadcaster?: string | null;
  season_number?: number | null;
  episode_number?: number | null;
  last_checked_at: string | null;
  updated_at?: string | null;
  quarantine_reason?: string | null;
  quarantined_at?: string | null;
  has_active_copy?: boolean;
  failover_group: string | null;
  custom_headers?: Record<string, string>;
  backup_count?: number;
  backups?: StreamItem[];
}

export interface ResourcesResponse {
  proxies: Array<{
    id: string;
    label: string;
    template: string;
    country: string | null;
    success_count: number;
    fail_count: number;
    ban_count: number;
    active: number;
  }>;
  scrapingSkills?: ScrapingSkillItem[];
  clients: Array<{
    id: string;
    name: string;
    key_prefix: string;
    ip_whitelist: string[];
    rate_limit_per_min: number;
    active: number;
    request_count: number;
    last_used_at: string | null;
    created_at: string;
  }>;
  webhooks: Array<{
    id: string;
    name: string;
    kind: string;
    url: string;
    telegram_chat_id: string | null;
    events: string[];
    active: number;
    last_status: number | null;
  }>;
  epg: Array<{
    id: string;
    url: string;
    active: number;
    last_synced_at: string | null;
    program_count: number;
  }>;
  queries: Array<{
    id: string;
    engine: string;
    query: string;
    active: number;
    hit_count: number;
    last_run_at: string | null;
  }>;
  captchaReady: boolean;
}

export const api = {
  getCacheStats() {
    return {
      cache: browserCache.getStats(),
      queue: browserRequestQueue.getStats(),
    };
  },

  prefetchConsoleTabs() {
    // Lazy-loaded on tab click; skip eager multi-query burst on initial mount to prevent gateway 429 rate limits.
    if (isClientRateLimited()) return;
  },

  async getOverview(forceRefresh = false): Promise<OverviewResponse> {
    return cachedJsonFetch<OverviewResponse>("/api/console/overview", {
      ttlMs: 20000,
      staleTtlMs: 60000,
      priority: "high",
      forceRefresh,
      errorMessage: "Genel durum verisi alınamadı",
    });
  },

  async listStreams(params: {
    q?: string;
    status?: string;
    tier?: string;
    type?: string;
    onlyTurkish?: boolean;
    onlyUnknown?: boolean;
    onlyM3u?: boolean;
    onlyLiveTv?: boolean;
    onlyNews?: boolean;
    onlyVod?: boolean;
    onlyQuarantined?: boolean;
    groupBackups?: boolean;
    excludeShorts?: boolean;
    excludeForeign?: boolean;
    limit?: number;
    offset?: number;
    forceRefresh?: boolean;
  } = {}): Promise<StreamItem[]> {
    const sp = new URLSearchParams();
    if (params.q) sp.set("q", params.q);
    if (params.status) sp.set("status", params.status);
    if (params.tier) sp.set("tier", params.tier);
    if (params.type) sp.set("type", params.type);
    if (params.onlyTurkish) sp.set("onlyTurkish", "1");
    if (params.onlyUnknown) sp.set("onlyUnknown", "1");
    if (params.onlyM3u) sp.set("onlyM3u", "1");
    if (params.onlyLiveTv) sp.set("onlyLiveTv", "1");
    if (params.onlyNews) sp.set("onlyNews", "1");
    if (params.onlyVod) sp.set("onlyVod", "1");
    if (params.onlyQuarantined) sp.set("onlyQuarantined", "1");
    if (params.groupBackups) sp.set("groupBackups", "1");
    if (params.excludeShorts !== undefined) sp.set("excludeShorts", params.excludeShorts ? "1" : "0");
    if (params.excludeForeign) sp.set("excludeForeign", "1");
    if (params.limit) sp.set("limit", String(params.limit));
    if (params.offset) sp.set("offset", String(params.offset));

    const qs = sp.toString();
    return cachedJsonFetch<StreamItem[]>(`/api/console/streams${qs ? `?${qs}` : ""}`, {
      ttlMs: 12000,
      staleTtlMs: 45000,
      priority: "high",
      forceRefresh: params.forceRefresh,
      errorMessage: "Akış listesi yüklenemedi",
    });
  },

  async getForeignChannels(params: {
    country?: string;
    genre?: string;
    q?: string;
    tier?: string;
    excludeShorts?: boolean;
    groupBackups?: boolean;
    limit?: number;
    offset?: number;
    forceRefresh?: boolean;
  } = {}): Promise<{
    ok: boolean;
    total: number;
    filteredTotal: number;
    countryCount: number;
    countries: Array<{ code: string; name: string; flag: string; region: string; count: number }>;
    genres: Array<{ name: string; count: number }>;
    items: StreamItem[];
  }> {
    const sp = new URLSearchParams();
    if (params.country && params.country !== "ALL") sp.set("country", params.country);
    if (params.genre && params.genre !== "ALL") sp.set("genre", params.genre);
    if (params.q) sp.set("q", params.q);
    if (params.tier) sp.set("tier", params.tier);
    if (params.excludeShorts !== undefined) sp.set("excludeShorts", params.excludeShorts ? "1" : "0");
    if (params.groupBackups !== undefined) sp.set("groupBackups", params.groupBackups ? "1" : "0");
    if (params.limit) sp.set("limit", String(params.limit));
    if (params.offset) sp.set("offset", String(params.offset));
    const qs = sp.toString();
    return cachedJsonFetch(`/api/console/foreign-channels${qs ? `?${qs}` : ""}`, {
      ttlMs: 15000,
      staleTtlMs: 45000,
      priority: "high",
      forceRefresh: params.forceRefresh,
      errorMessage: "Yabancı kanallar yüklenemedi",
    });
  },

  async discoverForeignChannels(params: { country?: string; genre?: string } = {}): Promise<{
    ok: boolean;
    enqueued: number;
    discoveredUrls: number;
    message: string;
  }> {
    const res = await fetch("/api/console/foreign-channels/discover", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(params),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "Yabancı kanal keşfi başlatılamadı");
    return data;
  },

  async updateStream(data: { id: string; priority?: number; status?: string; remove?: boolean }) {
    const res = await fetch("/api/console/streams/update", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    });
    if (!res.ok) throw new Error("Akış güncellenemedi");
    invalidateApiCache(["/api/console/overview", "/api/console/streams", "/api/console/vod", "/api/console/passive-streams", "/api/console/quarantine"]);
    return res.json();
  },

  async quarantineStream(id: string, reason: string) {
    const res = await fetch("/api/console/streams/quarantine", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id, reason }),
    });
    if (!res.ok) throw new Error("Akış karantinaya alınamadı");
    invalidateApiCache(["/api/console/overview", "/api/console/streams", "/api/console/vod", "/api/console/passive-streams", "/api/console/quarantine"]);
    return res.json();
  },

  async restoreQuarantineStream(id: string, newUrl?: string) {
    const res = await fetch("/api/console/streams/restore-quarantine", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id, newUrl }),
    });
    if (!res.ok) throw new Error("Akış karantinadan çıkarılamadı");
    invalidateApiCache(["/api/console/overview", "/api/console/streams", "/api/console/vod", "/api/console/passive-streams", "/api/console/quarantine"]);
    return res.json();
  },

  async deleteStream(id: string) {
    const res = await fetch("/api/console/streams/delete", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id }),
    });
    if (!res.ok) throw new Error("Akış silinemedi");
    invalidateApiCache(["/api/console/overview", "/api/console/streams", "/api/console/vod", "/api/console/passive-streams", "/api/console/quarantine"]);
    return res.json();
  },

  async aiResolveStream(id: string) {
    const res = await fetch("/api/console/ai/resolve-stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: "AI analizi tamamlanamadı" }));
      throw new Error(err.error || "AI analizi tamamlanamadı");
    }
    return res.json();
  },

  async aiResolveUnknowns(limit = 25) {
    const res = await fetch("/api/console/ai/resolve-unknowns", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ limit }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: "AI toplu çözümleme başarısız" }));
      throw new Error(err.error || "AI toplu çözümleme başarısız");
    }
    const data = await res.json();
    invalidateApiCache(["/api/console/overview", "/api/console/streams"]);
    return data;
  },

  async seedTurkishChannels() {
    const res = await fetch("/api/console/seed-turkish", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: "Türk kanalları yüklenemedi" }));
      throw new Error(err.error || "Türk kanalları yüklenemedi");
    }
    invalidateApiCache(["/api/console/overview", "/api/console/streams"]);
    return res.json();
  },

  async autoResolveUnknownChannels(limit = 2500) {
    const res = await fetch("/api/console/channels/auto-resolve-unknowns", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ limit }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: "Bilinmeyen kanallar çözümlenemedi" }));
      throw new Error(err.error || "Bilinmeyen kanallar çözümlenemedi");
    }
    invalidateApiCache(["/api/console/overview", "/api/console/streams"]);
    return res.json();
  },

  async getVodOverview(forceRefresh = false): Promise<any> {
    return cachedJsonFetch<any>("/api/console/vod/overview", {
      ttlMs: 15000,
      staleTtlMs: 45000,
      priority: "normal",
      forceRefresh,
      errorMessage: "Film & Dizi genel durumu alınamadı",
    });
  },

  async listVodStreams(params: {
    type?: string;
    platform?: string;
    broadcaster?: string;
    seriesScope?: "all" | "foreign" | "turkish" | "platform" | "platform_and_foreign";
    platformBrand?: string;
    platformGroup?: "all" | "yerli_platforms" | "yabanci_platforms" | "ulusal_tv";
    originScope?: "all" | "yerli" | "yabanci";
    audioLang?: "all" | "dublaj" | "altyazili" | "yerli" | "orijinal";
    sort?: "quality" | "year_desc" | "year_asc" | "episode_asc" | "latest";
    cinemaGroup?: "yesilcam" | "turk_sinema" | "all_turkish" | "non_turkish";
    quality?: string;
    genre?: string;
    releaseYear?: number | string;
    q?: string;
    limit?: number;
    offset?: number;
    forceRefresh?: boolean;
  } = {}): Promise<{ streams: StreamItem[]; count: number; total?: number; offset?: number; limit?: number }> {
    const sp = new URLSearchParams();
    if (params.type) sp.set("type", params.type);
    if (params.platform) sp.set("platform", params.platform);
    if (params.broadcaster) sp.set("broadcaster", params.broadcaster);
    if (params.seriesScope && params.seriesScope !== "all") sp.set("seriesScope", params.seriesScope);
    if (params.platformBrand && params.platformBrand !== "all") sp.set("platformBrand", params.platformBrand);
    if (params.platformGroup && params.platformGroup !== "all") sp.set("platformGroup", params.platformGroup);
    if (params.originScope && params.originScope !== "all") sp.set("originScope", params.originScope);
    if (params.audioLang && params.audioLang !== "all") sp.set("audioLang", params.audioLang);
    if (params.sort) sp.set("sort", params.sort);
    if (params.cinemaGroup) sp.set("cinemaGroup", params.cinemaGroup);
    if (params.quality) sp.set("quality", params.quality);
    if (params.genre && params.genre !== "all") sp.set("genre", params.genre);
    if (params.releaseYear !== undefined && params.releaseYear !== "") sp.set("releaseYear", String(params.releaseYear));
    if (params.q) sp.set("q", params.q);
    if (params.limit) sp.set("limit", String(params.limit));
    if (params.offset) sp.set("offset", String(params.offset));

    const qs = sp.toString();
    return cachedJsonFetch<{ streams: StreamItem[]; count: number; total?: number; offset?: number; limit?: number }>(
      `/api/console/vod/streams${qs ? `?${qs}` : ""}`,
      {
        ttlMs: 15000,
        staleTtlMs: 45000,
        priority: "high",
        forceRefresh: params.forceRefresh,
        errorMessage: "Film & Dizi akışları yüklenemedi",
      }
    );
  },

  async listTvPrograms(params: {
    subFilter?: "all" | "comedy" | "reality" | "daytime";
    q?: string;
    limit?: number;
    offset?: number;
    forceRefresh?: boolean;
  } = {}): Promise<{
    ok: boolean;
    streams: StreamItem[];
    total: number;
    totalFiltered: number;
    comedyCount: number;
    realityCount: number;
    daytimeCount: number;
  }> {
    const sp = new URLSearchParams();
    if (params.subFilter && params.subFilter !== "all") sp.set("subFilter", params.subFilter);
    if (params.q) sp.set("q", params.q);
    if (params.limit) sp.set("limit", String(params.limit));
    if (params.offset) sp.set("offset", String(params.offset));
    const qs = sp.toString();
    return cachedJsonFetch(`/api/console/tv-programs${qs ? `?${qs}` : ""}`, {
      ttlMs: 12000,
      staleTtlMs: 40000,
      priority: "high",
      forceRefresh: params.forceRefresh,
      errorMessage: "TV ve komedi programları yüklenemedi",
    });
  },

  async resolveVodPosters(limit = 45): Promise<{
    ok: boolean;
    checked: number;
    resolved: number;
    failed: number;
  }> {
    const res = await fetch("/api/console/vod/resolve-posters", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ limit }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || !body.ok) {
      throw new Error(body.error || "Posterler çözümlenemedi");
    }
    invalidateApiCache([
      "/api/console/vod",
      "/api/console/tv-programs",
      "/api/console/streams",
      "/api/console/overview",
    ]);
    return body;
  },

  async listNewsStreams(params: {
    subFilter?: "all" | "live" | "programs";
    q?: string;
    limit?: number;
    offset?: number;
    forceRefresh?: boolean;
  } = {}): Promise<{
    ok: boolean;
    streams: StreamItem[];
    total: number;
    totalFiltered: number;
    liveCount: number;
    programCount: number;
  }> {
    const sp = new URLSearchParams();
    if (params.subFilter) sp.set("subFilter", params.subFilter);
    if (params.q) sp.set("q", params.q);
    if (params.limit) sp.set("limit", String(params.limit));
    if (params.offset) sp.set("offset", String(params.offset));
    const qs = sp.toString();
    return cachedJsonFetch(`/api/console/news${qs ? `?${qs}` : ""}`, {
      ttlMs: 12000,
      staleTtlMs: 40000,
      priority: "high",
      forceRefresh: params.forceRefresh,
      errorMessage: "Haber akışları yüklenemedi",
    });
  },

  async runNewsBot(): Promise<{
    ok: boolean;
    pagesScanned: number;
    itemsDiscovered: number;
    streamsAdded: number;
    logs: string[];
  }> {
    const res = await fetch("/api/console/news/crawl", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || !body.ok) {
      throw new Error(body.error || "Haber botu çalıştırılamadı");
    }
    invalidateApiCache(["/api/console/news", "/api/console/overview", "/api/console/vod", "/api/console/streams"]);
    return body;
  },

  async getMediaCrawlerPyStatus(forceRefresh = false): Promise<{
    ok: boolean;
    exists: boolean;
    path: string;
    lineCount: number;
    sizeBytes: number;
    archiveExists: boolean;
    archiveFile: string;
    archiveUpdatedAt: string | null;
    archiveCount: number;
    archivePreview: Array<{ platform: string; title: string; link: string; type: string }>;
  }> {
    return cachedJsonFetch("/api/console/media-crawler-py/status", {
      ttlMs: 10000,
      staleTtlMs: 30000,
      priority: "normal",
      forceRefresh,
      errorMessage: "media_crawler.py durumu alınamadı",
    });
  },

  async runMediaCrawlerPy(opts: { pages?: number; enqueue?: boolean } = {}): Promise<{
    ok: boolean;
    count: number;
    enqueued: number;
    items: Array<{ type: string; category: string; platform: string; audio_lang: string; title: string; link: string }>;
    archiveFile: string;
    message: string;
  }> {
    const res = await fetch("/api/console/media-crawler-py/run", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pages: opts.pages ?? 1, enqueue: opts.enqueue ?? true }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || !body.ok) {
      throw new Error(body.error || "media_crawler.py çalıştırılamadı");
    }
    invalidateApiCache([
      "/api/console/media-crawler-py",
      "/api/console/jobs",
      "/api/console/overview",
      "/api/console/vod",
    ]);
    return body;
  },

  async runVodWorker(batch = 12) {
    const res = await fetch("/api/console/vod/worker", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ batch }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: "Film & Dizi kuyruk işleyicisi çalıştırılamadı" }));
      throw new Error(err.error || "Film & Dizi kuyruk işleyicisi çalıştırılamadı");
    }
    invalidateApiCache(["/api/console/overview", "/api/console/vod", "/api/console/jobs"]);
    return res.json();
  },

  async purgeVodShorts(): Promise<{ ok: boolean; purgedStreams: number; purgedJobs: number }> {
    const res = await fetch("/api/console/vod/purge-shorts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: "Kısa video ve fragman temizliği yapılamadı" }));
      throw new Error(err.error || "Kısa video ve fragman temizliği yapılamadı");
    }
    invalidateApiCache(["/api/console/overview", "/api/console/vod", "/api/console/jobs"]);
    return res.json();
  },

  async upgradeVodHd(limit = 20): Promise<{
    ok: boolean;
    result: {
      audited: number;
      upgradedToFullHd: number;
      verifiedRealQuality: number;
      removedAudioOrDead: number;
      details: string[];
    };
  }> {
    const res = await fetch("/api/console/vod/upgrade-hd", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ limit }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: "Full HD (1080p) yükseltme yapılamadı" }));
      throw new Error(err.error || "Full HD (1080p) yükseltme yapılamadı");
    }
    invalidateApiCache(["/api/console/overview", "/api/console/vod", "/api/console/streams"]);
    return res.json();
  },

  async getVodCookies(): Promise<{
    ok: boolean;
    totalCookies: number;
    domains: Array<{ domain: string; cookieCount: number; cookieNames: string[]; updatedAt: string }>;
  }> {
    const res = await fetch("/api/console/vod/cookies");
    if (!res.ok) throw new Error("Çerez kasası bilgisi alınamadı");
    return res.json();
  },

  async importVodCookies(rawCookies: string): Promise<{
    ok: boolean;
    importedCount: number;
    domains: Array<{ domain: string; cookieCount: number; cookieNames: string[]; updatedAt: string }>;
    totalCookies: number;
  }> {
    const res = await fetch("/api/console/vod/cookies", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ rawCookies }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "Çerezler içe aktarılamadı");
    return data;
  },

  async deleteVodCookies(domain?: string): Promise<{
    ok: boolean;
    removed: number;
    totalCookies: number;
    domains: Array<{ domain: string; cookieCount: number; cookieNames: string[]; updatedAt: string }>;
  }> {
    const qs = domain ? `?domain=${encodeURIComponent(domain)}` : "";
    const res = await fetch(`/api/console/vod/cookies${qs}`, { method: "DELETE" });
    if (!res.ok) throw new Error("Çerezler silinemedi");
    return res.json();
  },

  async runEngine(
    task: "discover" | "worker" | "health" | "epg" | "media_crawler" | "vod_worker" | "core_engine" | "forum_crawler" | "tvbro_agent" | "pending_verify",
    payload?: Record<string, any>
  ) {
    const res = await fetch("/api/console/run-engine", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ task, ...(payload || {}) }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: "Motor görevi başlatılamadı" }));
      throw new Error(err.error || "Motor görevi başlatılamadı");
    }
    invalidateApiCache([
      "/api/console/overview",
      "/api/console/streams",
      "/api/console/news",
      "/api/console/tv-programs",
      "/api/console/vod",
      "/api/console/jobs",
      "/api/console/resources",
      "/api/console/core-engine/source",
    ]);
    return res.json();
  },

  async runTask(
    task: "discover" | "worker" | "health" | "epg" | "media_crawler" | "vod_worker" | "core_engine" | "forum_crawler" | "tvbro_agent" | "pending_verify",
    payload?: Record<string, any>
  ) {
    return this.runEngine(task, payload);
  },

  async runTurkishMediaCrawler(maxPages = 3) {
    return this.runEngine("media_crawler", { maxPages });
  },

  async getResources(forceRefresh = false): Promise<ResourcesResponse> {
    return cachedJsonFetch<ResourcesResponse>("/api/console/resources", {
      ttlMs: 20000,
      staleTtlMs: 60000,
      priority: "normal",
      forceRefresh,
      errorMessage: "Kaynak verileri alınamadı",
    });
  },

  async addProxy(data: { label: string; template: string; country?: string }) {
    const res = await fetch("/api/console/proxy/add", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    });
    if (!res.ok) throw new Error("Proxy eklenemedi");
    invalidateApiCache(["/api/console/resources", "/api/console/overview"]);
    return res.json();
  },

  async testProxy(data: { template?: string; id?: string; testUrl?: string; country?: string }) {
    const res = await fetch("/api/console/proxy/test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: "Proxy testi gerçekleştirilemedi" }));
      throw new Error(err.error || "Proxy testi gerçekleştirilemedi");
    }
    return res.json();
  },

  async createApiClient(data: { name: string; ips: string; rate: number }) {
    const res = await fetch("/api/console/client/create", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    });
    if (!res.ok) throw new Error("API istemcisi oluşturulamadı");
    return res.json();
  },

  async addWebhook(data: { name: string; kind: string; url: string; chatId?: string }) {
    const res = await fetch("/api/console/webhook/add", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error || "Bildirim kanalı eklenemedi");
    invalidateApiCache(["/api/console/resources"]);
    return body;
  },

  async testWebhooks() {
    const res = await fetch("/api/console/webhook/test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
    });
    if (!res.ok) throw new Error("Webhook test bildirimi gönderilemedi");
    return res.json();
  },

  async addEpgSource(data: { url: string }) {
    const res = await fetch("/api/console/epg/add", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    });
    if (!res.ok) throw new Error("EPG kaynağı eklenemedi");
    return res.json();
  },

  async addQuery(data: { engine: string; query: string }) {
    const res = await fetch("/api/console/query/add", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    });
    if (!res.ok) throw new Error("Keşif sorgusu eklenemedi");
    invalidateApiCache(["/api/console/resources", "/api/console/overview"]);
    return res.json();
  },

  async toggleResource(data: { table: string; id: string; active?: boolean; remove?: boolean }) {
    const res = await fetch("/api/console/resource/toggle", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    });
    if (!res.ok) throw new Error("Kaynak durumu güncellenemedi");
    invalidateApiCache(["/api/console/resources", "/api/console/overview"]);
    return res.json();
  },

  async claimAdmin() {
    const res = await fetch("/api/console/claim-admin", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
    });
    if (!res.ok) throw new Error("Yönetici yetkisi doğrulanamadı");
    return res.json();
  },

  async getBackupStatus(): Promise<any> {
    return cachedJsonFetch<any>("/api/console/backup-status", {
      ttlMs: 25000,
      staleTtlMs: 60000,
      priority: "low",
      errorMessage: "Yedek durumu alınamadı",
    });
  },

  async triResolveStream(data: { id?: string; stream_url?: string; title?: string; source?: string; apply?: boolean }) {
    const res = await fetch("/api/console/ai/tri-resolve-stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: "3 Yapay Zeka analizi tamamlanamadı" }));
      throw new Error(err.error || "3 Yapay Zeka analizi tamamlanamadı");
    }
    invalidateApiCache(["/api/console/streams", "/api/console/overview"]);
    return res.json();
  },

  async triResolveBatch(limit = 15) {
    const res = await fetch("/api/console/ai/tri-resolve-batch", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ limit }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: "Toplu AI konsensüs analizi başarısız" }));
      throw new Error(err.error || "Toplu AI konsensüs analizi başarısız");
    }
    invalidateApiCache(["/api/console/streams", "/api/console/overview"]);
    return res.json();
  },

  async getPassiveStreams(params: { q?: string; limit?: number } = {}): Promise<any> {
    const sp = new URLSearchParams();
    if (params.q) sp.set("q", params.q);
    if (params.limit) sp.set("limit", String(params.limit));
    const qs = sp.toString();
    return cachedJsonFetch<any>(`/api/console/passive-streams${qs ? `?${qs}` : ""}`, {
      ttlMs: 12000,
      staleTtlMs: 30000,
      priority: "normal",
      errorMessage: "Pasif akışlar yüklenemedi",
    });
  },

  async getQuarantineList(
    params: { status?: string; type?: string; reason?: string; q?: string; hideDuplicates?: boolean; limit?: number; offset?: number } = {},
    forceRefresh = false
  ): Promise<any> {
    const sp = new URLSearchParams();
    if (params.status) sp.set("status", params.status);
    if (params.type) sp.set("type", params.type);
    if (params.reason) sp.set("reason", params.reason);
    if (params.q) sp.set("q", params.q);
    if (params.hideDuplicates) sp.set("hideDuplicates", "1");
    if (params.limit) sp.set("limit", String(params.limit));
    if (params.offset) sp.set("offset", String(params.offset));
    const qs = sp.toString();
    return cachedJsonFetch<any>(`/api/console/quarantine${qs ? `?${qs}` : ""}`, {
      ttlMs: 6000,
      staleTtlMs: 15000,
      forceRefresh,
      priority: "normal",
      errorMessage: "Karantina kayıtları alınamadı",
    });
  },

  async revivePassiveStream(data: { id?: string; all?: boolean }) {
    const res = await fetch("/api/console/passive-streams/revive", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    });
    if (!res.ok) throw new Error("Akış canlandırılamadı");
    invalidateApiCache(["/api/console/passive-streams", "/api/console/streams", "/api/console/overview"]);
    return res.json();
  },

  async purgePassiveStreams(data: { id?: string; allHardFailed?: boolean }) {
    const res = await fetch("/api/console/passive-streams/purge", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    });
    if (!res.ok) throw new Error("Akış silinemedi");
    invalidateApiCache(["/api/console/passive-streams", "/api/console/streams", "/api/console/overview"]);
    return res.json();
  },

  async createMasterKey(data?: string | { name?: string; unlimited?: boolean }) {
    const payload = typeof data === "string" ? { name: data } : data || {};
    const res = await fetch("/api/console/master-key/create", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!res.ok) throw new Error("Master API Anahtarı oluşturulamadı");
    invalidateApiCache(["/api/console/resources", "/api/console/overview"]);
    return res.json();
  },

  async getGithubStatus(): Promise<any> {
    return cachedJsonFetch<any>("/api/console/github/status", {
      ttlMs: 30000,
      staleTtlMs: 60000,
      priority: "low",
      errorMessage: "GitHub durumu alınamadı",
    });
  },

  async pushToGithub(token: string) {
    const res = await fetch("/api/console/github/push", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) {
      throw new Error(data.error || "GitHub push işlemi başarısız");
    }
    return data;
  },

  async getCoreEngineSource(forceRefresh = false): Promise<any> {
    return cachedJsonFetch<any>("/api/console/core-engine/source", {
      ttlMs: 20000,
      staleTtlMs: 60000,
      priority: "normal",
      forceRefresh,
      errorMessage: "Çekirdek motor kaynak dosyası yüklenemedi",
    });
  },

  async getJobs(params: { status?: string; limit?: number } = {}): Promise<any> {
    const sp = new URLSearchParams();
    if (params.status) sp.set("status", params.status);
    if (params.limit) sp.set("limit", String(params.limit));
    const qs = sp.toString();
    return cachedJsonFetch<any>(`/api/console/jobs${qs ? `?${qs}` : ""}`, {
      ttlMs: 5000,
      staleTtlMs: 15000,
      priority: "normal",
      errorMessage: "Kuyruk işleri yüklenemedi",
    });
  },

  async getAiStatus(): Promise<any> {
    return cachedJsonFetch<any>("/api/console/ai/status", {
      ttlMs: 60000,
      staleTtlMs: 120000,
      priority: "low",
      errorMessage: "Yapay zeka motor durumu alınamadı",
    });
  },

  async aiGenerateQueries(data: { focus?: "all" | "live_tv" | "movies" | "series"; count?: number } = {}) {
    const res = await fetch("/api/console/ai/generate-queries", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || !body.ok) {
      throw new Error(body.error || "NVIDIA NIM sorgu üretimi başarısız");
    }
    invalidateApiCache(["/api/console/resources", "/api/console/overview"]);
    return body;
  },

  async getConsortiumReport(forceRefresh = false): Promise<{ ok: boolean; report: any }> {
    return cachedJsonFetch<{ ok: boolean; report: any }>("/api/console/ai/consortium-report", {
      ttlMs: 15000,
      staleTtlMs: 45000,
      priority: "normal",
      forceRefresh,
      errorMessage: "Geniş özet raporu yüklenemedi",
    });
  },

  async runConsortiumAudit(repair = true): Promise<{ ok: boolean; report: any }> {
    const res = await fetch("/api/console/ai/consortium-audit", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ repair }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || !body.ok) {
      throw new Error(body.error || "3 AI Konsorsiyumu denetimi başarısız");
    }
    invalidateApiCache([
      "/api/console/overview",
      "/api/console/streams",
      "/api/console/vod",
      "/api/console/resources",
      "/api/console/ai/consortium-report",
    ]);
    return body;
  },

  async sendConsortiumWhatsapp(): Promise<{ ok: boolean; sent: number; failed: number; message?: string }> {
    const res = await fetch("/api/console/ai/consortium-whatsapp", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || !body.ok) {
      throw new Error(body.error || "WhatsApp özet bildirimi gönderilemedi");
    }
    return body;
  },

  async getAutonomousStatus(forceRefresh = false): Promise<any> {
    return cachedJsonFetch<any>("/api/console/autonomous/status", {
      ttlMs: 15000,
      staleTtlMs: 120000,
      priority: "normal",
      forceRefresh,
      retries: 1,
      retryDelayMs: 1000,
      fallbackToStaleOnError: true,
      errorMessage: "Otonom motor durumu alınamadı",
    });
  },

  async updateAutonomousConfig(patch: {
    enabled?: boolean;
    profile?: "balanced" | "intensive" | "ultra";
    vodWorkerIntervalSec?: number;
    vodCrawlerIntervalMin?: number;
    crawlerMaxPages?: number;
    workerBatchSize?: number;
    verifyPendingAfterCrawl?: boolean;
  }): Promise<any> {
    const res = await fetch("/api/console/autonomous/config", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || !body.ok) {
      throw new Error(body.error || "Otonom ayarlar güncellenemedi");
    }
    invalidateApiCache(["/api/console/autonomous/status", "/api/console/overview"]);
    return body;
  },

  async runAutonomousCycleNow(opts: { maxPages?: number; batchSize?: number } = {}): Promise<any> {
    const res = await fetch("/api/console/autonomous/run-now", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(opts),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || !body.ok) {
      throw new Error(body.error || "Otonom film & dizi turu başlatılamadı");
    }
    invalidateApiCache([
      "/api/console/autonomous/status",
      "/api/console/overview",
      "/api/console/vod",
      "/api/console/streams",
      "/api/console/jobs",
    ]);
    return body;
  },

  async getAiRoles(forceRefresh = false): Promise<{
    ok: boolean;
    roles: Array<{
      roleId: string;
      label: string;
      description: string;
      primaryProvider: string;
      primaryModel: string;
      fallbackChain: string[];
      enabled: boolean;
    }>;
    providers: Array<{
      provider: string;
      label: string;
      envVarName: string;
      configured: boolean;
      coolingDown: boolean;
      cooldownRemainingSec: number;
      lastError: string | null;
      availableModels: Array<{ id: string; label: string }>;
    }>;
    roleStats?: Record<
      string,
      {
        roleId: string;
        calls: number;
        approved: number;
        rejected: number;
        lastRunAt: string | null;
        lastProvider: string | null;
        lastModel: string | null;
        lastSummary: string | null;
      }
    >;
  }> {
    return cachedJsonFetch("/api/console/ai/roles", {
      ttlMs: 10000,
      staleTtlMs: 30000,
      priority: "normal",
      forceRefresh,
      errorMessage: "Yapay zeka rol ayarları alınamadı",
    });
  },

  async saveAiRoles(
    roles: Record<string, { primaryProvider?: string; primaryModel?: string; enabled?: boolean }>
  ) {
    const res = await fetch("/api/console/ai/roles", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ roles }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || !body.ok) {
      throw new Error(body.error || "Yapay zeka rol ayarları kaydedilemedi");
    }
    invalidateApiCache(["/api/console/ai/roles"]);
    return body;
  },

  async processPendingWithAi(
    batch = 45,
    opts?: { drainAll?: boolean }
  ): Promise<{
    ok: boolean;
    summary: {
      checked: number;
      activated: number;
      markedDead: number;
      deferred: number;
      remainingPending?: number;
      providersUsed?: string[];
    };
    remainingPending: number;
    remainingQueued: number;
    providersUsed?: string[];
  }> {
    const res = await fetch("/api/console/ai/process-pending", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ batch, drainAll: Boolean(opts?.drainAll) }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || !body.ok) {
      throw new Error(body.error || "Bekleyen akış doğrulaması başarısız oldu");
    }
    invalidateApiCache([
      "/api/console/overview",
      "/api/console/streams",
      "/api/console/news",
      "/api/console/vod",
      "/api/console/jobs",
    ]);
    return body;
  },

  async listPoolSites(kind?: string, forceRefresh = false): Promise<{
    ok: boolean;
    sites: Array<{
      id: string;
      url: string;
      label: string;
      kind: "forum" | "portal" | "bot_source" | "tvbro_target" | "auto";
      active: number;
      last_crawled_at: string | null;
      created_at: string;
    }>;
  }> {
    const qs = kind && kind !== "all" ? `?kind=${encodeURIComponent(kind)}` : "";
    return cachedJsonFetch(`/api/console/pool-sites${qs}`, {
      ttlMs: 10000,
      staleTtlMs: 30000,
      priority: "normal",
      forceRefresh,
      errorMessage: "Kaynak havuzu yüklenemedi",
    });
  },

  async addPoolSite(data: { url: string; label?: string; kind?: string }) {
    const res = await fetch("/api/console/pool-sites", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || !body.ok) {
      throw new Error(body.error || "Site havuza eklenemedi");
    }
    invalidateApiCache(["/api/console/pool-sites", "/api/console/tvbro/status"]);
    return body;
  },

  async togglePoolSite(data: { id: string; active?: boolean; remove?: boolean }) {
    const res = await fetch("/api/console/pool-sites/toggle", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || !body.ok) {
      throw new Error(body.error || "Site güncellenemedi");
    }
    invalidateApiCache(["/api/console/pool-sites", "/api/console/tvbro/status"]);
    return body;
  },

  async runForumCrawl(data: { siteId?: string; maxSites?: number } = {}) {
    const res = await fetch("/api/console/forum/crawl", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || !body.ok) {
      throw new Error(body.error || "IPTV Forum taraması başlatılamadı");
    }
    invalidateApiCache(["/api/console/overview", "/api/console/streams", "/api/console/pool-sites"]);
    return body;
  },

  async runTvBroAgent(data: { customUrl?: string; siteId?: string; maxTargets?: number } = {}) {
    const res = await fetch("/api/console/tvbro/run-agent", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || !body.ok) {
      throw new Error(body.error || "Otonom TV-Bro Playwright ajanı çalışırken hata oluştu");
    }
    invalidateApiCache(["/api/console/overview", "/api/console/streams", "/api/console/vod", "/api/console/tvbro/status", "/api/console/pool-sites"]);
    return body;
  },

  async getTvBroStatus(forceRefresh = false): Promise<{
    ok: boolean;
    playwrightReady: boolean;
    chromiumBinary?: string | null;
    heartbeat: {
      targetsVisited: number;
      subpagesVisited: number;
      capturedCount: number;
      verifiedAdmitted: number;
      rejectedCount: number;
      usedModels: string[];
      ranAt: string;
      lastError: string | null;
    } | null;
    activeTargetsCount: number;
    totalTargetsCount: number;
    capturedStreamsCount: number;
    recentStreams: StreamItem[];
    recentLogs?: Array<{ id: number; level: string; phase: string; message: string; created_at: string }>;
  }> {
    return cachedJsonFetch("/api/console/tvbro/status", {
      ttlMs: 8000,
      staleTtlMs: 25000,
      priority: "normal",
      forceRefresh,
      errorMessage: "TV-Bro motor durumu alınamadı",
    });
  },
};
