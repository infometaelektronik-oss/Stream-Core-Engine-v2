import React, { useEffect, useState } from "react";
import {
  Bot,
  CheckCircle2,
  Copy,
  ExternalLink,
  Globe2,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  Rss,
  ShieldCheck,
  Sparkles,
  Trash2,
  Tv,
} from "lucide-react";
import { api, type StreamItem } from "../lib/api-client";

interface PoolSite {
  id: string;
  url: string;
  label: string;
  kind: "forum" | "portal" | "bot_source" | "tvbro_target" | "auto";
  active: number;
  last_crawled_at: string | null;
  created_at: string;
}

const KIND_LABELS: Record<string, { label: string; cls: string }> = {
  forum: { label: "IPTV Forum", cls: "bg-blue-500/15 text-blue-300 border-blue-400/30" },
  bot_source: { label: "Bot / M3U", cls: "bg-violet-500/15 text-violet-300 border-violet-400/30" },
  portal: { label: "VOD Portal", cls: "bg-emerald-500/15 text-emerald-300 border-emerald-400/30" },
  tvbro_target: { label: "TV-Bro Hedef", cls: "bg-amber-500/15 text-amber-300 border-amber-400/30" },
  auto: { label: "Otomatik", cls: "bg-slate-500/15 text-slate-300 border-slate-400/30" },
};

export function TvBroEnginePanel({
  onPlayStream,
  onOpenFullscreenBrowse,
  onRefreshOverview,
  showToast,
}: {
  onPlayStream: (stream: StreamItem) => void;
  onOpenFullscreenBrowse?: () => void;
  onRefreshOverview: () => void;
  showToast: (msg: string, type?: "ok" | "err") => void;
}) {
  const [status, setStatus] = useState<Awaited<ReturnType<typeof api.getTvBroStatus>> | null>(null);
  const [sites, setSites] = useState<PoolSite[]>([]);
  const [loading, setLoading] = useState(true);
  const [kindFilter, setKindFilter] = useState<string>("all");

  const [customUrl, setCustomUrl] = useState("");
  const [runningTvBro, setRunningTvBro] = useState(false);
  const [runningForum, setRunningForum] = useState(false);
  const [scanningSiteId, setScanningSiteId] = useState<string | null>(null);

  const [newSiteUrl, setNewSiteUrl] = useState("");
  const [newSiteLabel, setNewSiteLabel] = useState("");
  const [newSiteKind, setNewSiteKind] = useState<"forum" | "bot_source" | "portal" | "tvbro_target">("forum");
  const [addingSite, setAddingSite] = useState(false);

  const loadData = async (force = false) => {
    setLoading(true);
    try {
      const [tvRes, poolRes] = await Promise.all([
        api.getTvBroStatus(force),
        api.listPoolSites(undefined, force),
      ]);
      setStatus(tvRes);
      setSites(poolRes.sites || []);
    } catch (err: any) {
      showToast(err?.message || "TV-Bro ve forum havuzu verileri yüklenemedi", "err");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadData(false);
  }, []);

  const handleRunTvBro = async (targetCustomUrl?: string) => {
    setRunningTvBro(true);
    try {
      const res = await api.runTvBroAgent(
        targetCustomUrl
          ? { customUrl: targetCustomUrl, maxTargets: 1 }
          : { maxTargets: 2 }
      );
      const s = res.summary;
      showToast(
        `TV-Bro Playwright Ajanı: ${s.targetsVisited} hedef (+${s.subpagesVisited} alt sayfa) tarandı → ${s.verifiedAdmitted} doğrulanmış akış eklendi (${s.rejectedCount} elendi).`,
        s.verifiedAdmitted > 0 || !s.lastError ? "ok" : "err"
      );
      if (targetCustomUrl) setCustomUrl("");
      await loadData(true);
      onRefreshOverview();
    } catch (err: any) {
      showToast(err?.message || "TV-Bro ajanı çalıştırılamadı", "err");
    } finally {
      setRunningTvBro(false);
    }
  };

  const handleRunForumCrawl = async () => {
    setRunningForum(true);
    try {
      const res = await api.runForumCrawl({ maxSites: 4 });
      const s = res.summary;
      showToast(
        `IPTV Forum & Bot Tarayıcısı: ${s.sitesScanned} forum + ${s.threadPagesScanned} konu → ${s.streamVerified} çalışan, ${s.inserted} yeni eklendi (${s.rejected} reddedildi).`,
        "ok"
      );
      await loadData(true);
      onRefreshOverview();
    } catch (err: any) {
      showToast(err?.message || "Forum taraması başarısız", "err");
    } finally {
      setRunningForum(false);
    }
  };

  const handleScanSingleSite = async (site: PoolSite) => {
    setScanningSiteId(site.id);
    try {
      if (site.kind === "forum" || site.kind === "bot_source") {
        const res = await api.runForumCrawl({ siteId: site.id, maxSites: 1 });
        const s = res.summary;
        showToast(
          `${site.label}: ${s.linksExtracted} aday çıkarıldı → ${s.inserted} yeni, ${s.updated} güncellendi (${s.rejected} elendi).`,
          "ok"
        );
      } else {
        const res = await api.runTvBroAgent({ siteId: site.id, maxTargets: 1 });
        const s = res.summary;
        showToast(
          `${site.label} (Playwright): ${s.verifiedAdmitted} çalışan akış eklendi (${s.rejectedCount} elendi).`,
          "ok"
        );
      }
      await loadData(true);
      onRefreshOverview();
    } catch (err: any) {
      showToast(err?.message || `${site.label} taranamadı`, "err");
    } finally {
      setScanningSiteId(null);
    }
  };

  const handleAddSite = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newSiteUrl.trim()) return;
    setAddingSite(true);
    try {
      const res = await api.addPoolSite({
        url: newSiteUrl.trim(),
        label: newSiteLabel.trim() || undefined,
        kind: newSiteKind,
      });
      setSites(res.sites || []);
      setNewSiteUrl("");
      setNewSiteLabel("");
      showToast("Kaynak site havuza eklendi", "ok");
    } catch (err: any) {
      showToast(err?.message || "Site eklenemedi", "err");
    } finally {
      setAddingSite(false);
    }
  };

  const handleToggleSite = async (site: PoolSite) => {
    try {
      const res = await api.togglePoolSite({ id: site.id, active: site.active !== 1 });
      setSites(res.sites || []);
      showToast(site.active === 1 ? "Kaynak pasife alındı" : "Kaynak aktifleştirildi", "ok");
    } catch (err: any) {
      showToast(err?.message || "Durum güncellenemedi", "err");
    }
  };

  const handleDeleteSite = async (site: PoolSite) => {
    try {
      const res = await api.togglePoolSite({ id: site.id, remove: true });
      setSites(res.sites || []);
      showToast("Kaynak havuzdan silindi", "ok");
    } catch (err: any) {
      showToast(err?.message || "Kaynak silinemedi", "err");
    }
  };

  const handleCopyUrl = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      showToast("Akış bağlantısı kopyalandı", "ok");
    } catch {
      showToast("Panoya kopyalanamadı", "err");
    }
  };

  const filteredSites =
    kindFilter === "all" ? sites : sites.filter((s) => s.kind === kindFilter);

  return (
    <div className="space-y-6">
      {/* Header: Integrated Autonomous TV-Bro Playwright & Forum Engine */}
      <section className="glass-panel rounded-2xl p-6 relative overflow-hidden">
        <div className="pointer-events-none absolute -top-20 -right-16 w-60 h-60 rounded-full bg-white/[0.04] blur-3xl" />
        <div className="relative z-10 flex flex-wrap items-start justify-between gap-4">
          <div className="flex items-start gap-4 min-w-0">
            <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-blue-600/35 via-indigo-600/35 to-cyan-500/25 border border-blue-400/35 flex items-center justify-center text-blue-300 shrink-0">
              <Tv className="w-6 h-6" />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-base font-bold text-white">
                  Motor İçi Otonom TV-Bro Playwright &amp; IPTV Forum Tarayıcısı
                </h2>
                <span
                  className={`text-[11px] font-mono px-2.5 py-0.5 rounded-full border font-semibold ${
                    status?.playwrightReady
                      ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/30"
                      : "bg-amber-500/15 text-amber-300 border-amber-500/30"
                  }`}
                >
                  {status?.playwrightReady
                    ? `● Playwright Chromium Bağlı (${status.chromiumBinary || "chromium"})`
                    : "● Chromium Kontrol Ediliyor"}
                </span>
                <span className="text-[11px] font-mono px-2.5 py-0.5 rounded-full bg-indigo-500/15 text-indigo-300 border border-indigo-400/25 tabular-nums">
                  {status?.activeTargetsCount || 0} Aktif Hedef · {status?.capturedStreamsCount || 0} Yakalanan Akış
                </span>
              </div>
              <p className="text-xs text-slate-300 mt-1.5 leading-relaxed max-w-3xl">
                TV-Bro doğrudan ana akış motorunun içine entegre çalışır. Yapay zeka destekli Playwright ajanı hedef portallara ve IPTV forumlarına girer, oynatıcı linklerini yakalar, canlı oynatılabilirlik + AI kapı kontrolünden geçirir ve sadece çalışan akışları veritabanına ekler.
              </p>

              {status?.heartbeat && (
                <div className="mt-3 flex flex-wrap items-center gap-3 text-[11px] font-mono text-slate-300 bg-black/55 backdrop-blur-md border border-white/12 rounded-xl px-3 py-2">
                  <span>
                    Son Ajan Turu:{" "}
                    <strong className="text-white">
                      {new Date(status.heartbeat.ranAt).toLocaleTimeString("tr-TR")}
                    </strong>
                  </span>
                  <span>
                    Hedef: <strong className="text-blue-300">{status.heartbeat.targetsVisited}</strong> (+{status.heartbeat.subpagesVisited} alt sayfa)
                  </span>
                  <span>
                    Eklenen: <strong className="text-emerald-300">{status.heartbeat.verifiedAdmitted}</strong>
                  </span>
                  <span>
                    Elenen: <strong className="text-rose-300">{status.heartbeat.rejectedCount}</strong>
                  </span>
                  {status.heartbeat.usedModels?.length > 0 && (
                    <span className="text-indigo-300">
                      AI: {status.heartbeat.usedModels.join(", ")}
                    </span>
                  )}
                </div>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={runningTvBro}
              onClick={() => handleRunTvBro()}
              className="px-4 py-2.5 rounded-xl bg-gradient-to-r from-blue-600 via-indigo-600 to-violet-600 hover:from-blue-500 hover:to-violet-500 text-white text-xs font-bold inline-flex items-center gap-2 shadow-lg shadow-indigo-950/60 transition-all disabled:opacity-50 whitespace-nowrap"
            >
              {runningTvBro ? <Loader2 className="w-4 h-4 animate-spin" /> : <Bot className="w-4 h-4" />}
              <span>Otonom TV-Bro Taraması Başlat</span>
            </button>

            <button
              type="button"
              disabled={runningForum}
              onClick={handleRunForumCrawl}
              className="px-4 py-2.5 rounded-xl bg-emerald-600/90 hover:bg-emerald-500 text-white text-xs font-bold inline-flex items-center gap-2 transition-all disabled:opacity-50 whitespace-nowrap"
            >
              {runningForum ? <Loader2 className="w-4 h-4 animate-spin" /> : <Rss className="w-4 h-4" />}
              <span>IPTV Forumları Tara</span>
            </button>

            {onOpenFullscreenBrowse && (
              <button
                type="button"
                onClick={onOpenFullscreenBrowse}
                className="px-3 py-2.5 rounded-xl border border-indigo-400/25 bg-slate-900/75 hover:bg-indigo-950/50 text-slate-200 text-xs font-semibold inline-flex items-center gap-1.5 transition-all whitespace-nowrap"
                title="İsteğe bağlı manuel tam ekran tarayıcı görünümü"
              >
                <ExternalLink className="w-3.5 h-3.5 text-blue-400" />
                <span>Tam Ekran Görünüm</span>
              </button>
            )}
          </div>
        </div>

        {/* Custom Direct URL Sniff with Playwright + AI Gate */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (customUrl.trim()) void handleRunTvBro(customUrl.trim());
          }}
          className="relative z-10 mt-5 pt-4 border-t border-white/10 flex flex-wrap sm:flex-nowrap items-center gap-2.5"
        >
          <Globe2 className="w-4 h-4 text-blue-400 shrink-0 hidden sm:block" />
          <input
            type="url"
            value={customUrl}
            onChange={(e) => setCustomUrl(e.target.value)}
            placeholder="Doğrudan URL tara (Playwright AI alt sayfaları gezer, oynatıcıyı yakalar ve test edip ekler)..."
            className="flex-1 min-w-[16rem] rounded-xl border border-white/15 bg-black/60 backdrop-blur-md px-3.5 py-2.5 text-xs text-slate-100 placeholder-slate-500 outline-none focus:border-blue-400/60"
          />
          <button
            type="submit"
            disabled={!customUrl.trim() || runningTvBro}
            className="px-4 py-2.5 rounded-xl bg-blue-600/90 hover:bg-blue-500 text-white text-xs font-bold inline-flex items-center gap-2 transition-all disabled:opacity-50 whitespace-nowrap"
          >
            {runningTvBro ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
            <span>Playwright AI ile Tara &amp; Ekle</span>
          </button>
        </form>
      </section>

      {/* Forum & Portal Source Pool (pool_sites) */}
      <section className="glass-panel rounded-2xl p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-bold text-white flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-emerald-400" />
              <span>IPTV Forum, Bot Kaynağı &amp; TV-Bro Hedef Havuzu</span>
              <span className="text-[11px] font-mono px-2 py-0.5 rounded-full bg-indigo-500/15 text-indigo-300 border border-indigo-400/25 tabular-nums">
                {sites.length} Kayıt
              </span>
            </h3>
            <p className="text-xs text-slate-400 mt-1">
              Otomatik zamanlayıcı (her 12-15 dakikada bir) buradaki aktif forum, bot paylaşım sitesi ve portalları tarar; bulduğu linkleri önce test eder ve AI onayından geçirir.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {[
              { id: "all", label: "Tümü" },
              { id: "forum", label: "Forumlar" },
              { id: "bot_source", label: "Bot / M3U" },
              { id: "portal", label: "VOD Portallar" },
              { id: "tvbro_target", label: "TV-Bro Hedef" },
            ].map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => setKindFilter(f.id)}
                className={`px-3 py-1.5 rounded-xl text-xs font-semibold transition-all ${
                  kindFilter === f.id
                    ? "bg-indigo-600 text-white"
                    : "bg-slate-900/70 text-slate-400 hover:text-white border border-white/5"
                }`}
              >
                {f.label}
              </button>
            ))}
            <button
              type="button"
              onClick={() => void loadData(true)}
              className="p-1.5 rounded-xl bg-slate-900/70 border border-indigo-400/20 text-slate-300 hover:text-white"
              title="Listeyi Yenile"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
            </button>
          </div>
        </div>

        {/* Add Custom Forum / Bot / Portal URL */}
        <form onSubmit={handleAddSite} className="grid gap-2.5 sm:grid-cols-12 items-center bg-black/55 backdrop-blur-md border border-white/12 rounded-xl p-3">
          <input
            type="url"
            required
            value={newSiteUrl}
            onChange={(e) => setNewSiteUrl(e.target.value)}
            placeholder="https://ornek-iptv-forum.com/ veya ham M3U/portal URL"
            className="sm:col-span-5 rounded-xl border border-white/15 bg-black/65 px-3 py-2 text-xs text-slate-100 placeholder-slate-500 outline-none focus:border-blue-400/60"
          />
          <input
            type="text"
            value={newSiteLabel}
            onChange={(e) => setNewSiteLabel(e.target.value)}
            placeholder="Kaynak Etiketi (örn: Türkçe IPTV Forumu)"
            className="sm:col-span-3 rounded-xl border border-white/15 bg-black/65 px-3 py-2 text-xs text-slate-100 placeholder-slate-500 outline-none focus:border-blue-400/60"
          />
          <select
            aria-label="Kaynak Türü"
            value={newSiteKind}
            onChange={(e) => setNewSiteKind(e.target.value as any)}
            className="sm:col-span-2 rounded-xl border border-white/15 bg-black/65 px-2.5 py-2 text-xs text-slate-100 outline-none focus:border-blue-400/60"
          >
            <option value="forum">IPTV Forum</option>
            <option value="bot_source">Bot / M3U Listesi</option>
            <option value="portal">VOD Portal</option>
            <option value="tvbro_target">TV-Bro Hedefi</option>
          </select>
          <button
            type="submit"
            disabled={addingSite || !newSiteUrl.trim()}
            className="sm:col-span-2 px-3 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold inline-flex items-center justify-center gap-1.5 transition-all disabled:opacity-50"
          >
            {addingSite ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Plus className="w-3.5 h-3.5" />}
            <span>Ekle</span>
          </button>
        </form>

        {/* Pool Sites List */}
        <div className="space-y-2 max-h-[24rem] overflow-auto pr-1">
          {filteredSites.map((site) => {
            const meta = KIND_LABELS[site.kind] || KIND_LABELS.auto;
            const isScanning = scanningSiteId === site.id;
            return (
              <div
                key={site.id}
                className="flex flex-wrap sm:flex-nowrap items-center justify-between gap-3 rounded-xl border border-white/12 bg-black/55 backdrop-blur-md px-3.5 py-2.5 text-xs hover:border-white/25 transition-colors"
              >
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className={`text-[10px] font-mono px-2 py-0.5 rounded-full border ${meta.cls}`}>
                      {meta.label}
                    </span>
                    <span className="font-bold text-white truncate">{site.label}</span>
                    {site.last_crawled_at && (
                      <span className="text-[10px] font-mono text-slate-500">
                        Son tarama: {new Date(site.last_crawled_at).toLocaleTimeString("tr-TR")}
                      </span>
                    )}
                  </div>
                  <div className="font-mono text-[11px] text-slate-400 truncate">{site.url}</div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => handleToggleSite(site)}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border transition-colors ${
                      site.active === 1
                        ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/30"
                        : "bg-slate-800 text-slate-400 border-white/10"
                    }`}
                  >
                    {site.active === 1 ? "Aktif" : "Pasif"}
                  </button>
                  <button
                    type="button"
                    disabled={isScanning}
                    onClick={() => handleScanSingleSite(site)}
                    className="px-2.5 py-1 rounded-lg bg-blue-600/25 hover:bg-blue-600/40 text-blue-200 border border-blue-400/30 text-[11px] font-semibold inline-flex items-center gap-1 disabled:opacity-50"
                  >
                    {isScanning ? <Loader2 className="w-3 h-3 animate-spin" /> : <Play className="w-3 h-3" />}
                    <span>Tara</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDeleteSite(site)}
                    className="p-1.5 rounded-lg text-rose-400 hover:bg-rose-500/10 transition-colors"
                    title="Havuzdan Sil"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            );
          })}
          {!filteredSites.length && !loading && (
            <div className="py-8 text-center text-xs text-slate-400">
              Bu filtrede kayıtlı site bulunamadı. Yukarıdan yeni forum veya portal adresi ekleyebilirsiniz.
            </div>
          )}
        </div>
      </section>

      {/* Recently Admitted TV-Bro & Forum Verified Streams */}
      <section className="glass-panel rounded-2xl p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-bold text-white flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-400" />
              <span>TV-Bro Tarafından Doğrulanıp Sisteme Eklenen Akışlar</span>
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              Playwright ajanı tarafından yakalanıp oynatma + yapay zeka kapısından geçen son canlı/VOD akışları.
            </p>
          </div>
          <span className="text-[11px] font-mono text-slate-400 tabular-nums">
            {(status?.recentStreams || []).length} son kayıt gösteriliyor
          </span>
        </div>

        <div className="grid gap-2.5 md:grid-cols-2">
          {(status?.recentStreams || []).slice(0, 16).map((stream) => (
            <div
              key={stream.id}
              className="rounded-xl border border-white/12 bg-black/55 backdrop-blur-md p-3 flex items-center justify-between gap-3 hover:border-white/25 transition-colors"
            >
              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex items-center gap-2">
                  <span className="font-bold text-xs text-white truncate">{stream.title}</span>
                  {stream.quality_tier && (
                    <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/25 shrink-0">
                      {stream.quality_tier}
                    </span>
                  )}
                  <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-indigo-500/15 text-indigo-300 border border-indigo-400/20 shrink-0">
                    {stream.type}
                  </span>
                </div>
                <div className="text-[11px] font-mono text-slate-400 truncate">{stream.stream_url}</div>
                <div className="text-[10px] text-slate-500 truncate">
                  Kaynak: {stream.source || "TV-Bro"} {stream.category ? `· ${stream.category}` : ""}
                </div>
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => onPlayStream(stream)}
                  className="p-2 rounded-lg bg-blue-600/25 hover:bg-blue-600/45 text-blue-200 border border-blue-400/30"
                  title="Dahili Oynatıcıda Aç"
                >
                  <Play className="w-3.5 h-3.5 fill-current" />
                </button>
                <button
                  type="button"
                  onClick={() => void handleCopyUrl(stream.stream_url)}
                  className="p-2 rounded-lg bg-slate-900 hover:bg-slate-800 text-slate-300 border border-white/10"
                  title="URL Kopyala"
                >
                  <Copy className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          ))}
          {(!status?.recentStreams || status.recentStreams.length === 0) && !loading && (
            <div className="md:col-span-2 py-8 text-center text-xs text-slate-400">
              Henüz TV-Bro ajanı tarafından kaydedilen aktif akış yok. Yukarıdan &quot;Otonom TV-Bro Taraması Başlat&quot; butonuna basabilirsiniz.
            </div>
          )}
        </div>
      </section>
      {/* Live TV-Bro & Forum Execution Proof Logs */}
      <section className="glass-panel rounded-2xl p-6 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-bold text-white flex items-center gap-2">
              <Bot className="w-4 h-4 text-blue-400" />
              <span>Canlı TV-Bro Playwright &amp; Forum Çalışma Kayıtları</span>
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              Arka plan zamanlayıcısının ve manuel TV-Bro ajanının yaptığı son tarama ve doğrulama turları.
            </p>
          </div>
          <span className="text-[11px] font-mono text-slate-400 tabular-nums">
            {(status?.recentLogs || []).length} son kayıt
          </span>
        </div>

        <div className="space-y-1.5 max-h-52 overflow-auto pr-1 font-mono text-[11px]">
          {(status?.recentLogs || []).map((log) => (
            <div
              key={log.id}
              className="flex flex-wrap sm:flex-nowrap items-center justify-between gap-2 rounded-xl border border-white/12 bg-black/55 px-3 py-2"
            >
              <div className="min-w-0 flex items-center gap-2">
                <span className="text-blue-300 shrink-0">[{log.phase}]</span>
                <span className="text-slate-200 truncate">{log.message}</span>
              </div>
              <span className="text-slate-500 shrink-0 tabular-nums">
                {new Date(log.created_at).toLocaleTimeString("tr-TR")}
              </span>
            </div>
          ))}
          {(!status?.recentLogs || status.recentLogs.length === 0) && (
            <div className="py-5 text-center text-xs font-sans text-slate-400">
              Henüz yeni TV-Bro veya forum tarama kaydı yok — yukarıdaki butonla anında test edebilirsiniz.
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
