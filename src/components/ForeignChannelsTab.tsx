import React, { useEffect, useMemo, useState } from "react";
import {
  Globe2,
  Layers,
  Loader2,
  Play,
  RefreshCw,
  Search,
  Shield,
  Sparkles,
} from "lucide-react";
import { api, type StreamItem } from "../lib/api-client";

interface ForeignChannelsTabProps {
  onPreview: (stream: StreamItem) => void;
  showToast: (msg: string, type?: "ok" | "err") => void;
}

export function ForeignChannelsTab({ onPreview, showToast }: ForeignChannelsTabProps) {
  const [selectedCountry, setSelectedCountry] = useState<string>("ALL");
  const [selectedGenre, setSelectedGenre] = useState<string>("ALL");
  const [countrySearch, setCountrySearch] = useState("");
  const [q, setQ] = useState("");
  const [tier, setTier] = useState("");
  const [hideShorts, setHideShorts] = useState(true);
  const [groupBackups, setGroupBackups] = useState(true);
  const [expandedBackupsId, setExpandedBackupsId] = useState<string | null>(null);

  const [loading, setLoading] = useState(true);
  const [discovering, setDiscovering] = useState(false);
  const [total, setTotal] = useState(0);
  const [filteredTotal, setFilteredTotal] = useState(0);
  const [countryCount, setCountryCount] = useState(0);
  const [countries, setCountries] = useState<
    Array<{ code: string; name: string; flag: string; region: string; count: number }>
  >([]);
  const [genres, setGenres] = useState<Array<{ name: string; count: number }>>([]);
  const [items, setItems] = useState<StreamItem[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);

  const loadChannels = async (append = false, forceRefresh = false) => {
    const offset = append ? items.length : 0;
    if (append) setLoadingMore(true);
    else setLoading(true);
    try {
      const res = await api.getForeignChannels({
        country: selectedCountry,
        genre: selectedGenre,
        q: q.trim() || undefined,
        tier: tier || undefined,
        excludeShorts: hideShorts,
        groupBackups,
        limit: 100,
        offset,
        forceRefresh,
      });
      setTotal(res.total);
      setFilteredTotal(res.filteredTotal);
      setCountryCount(res.countryCount);
      setCountries(res.countries);
      setGenres(res.genres);
      setHasMore(offset + res.items.length < res.filteredTotal);
      if (append) {
        setItems((prev) => {
          const seen = new Set(prev.map((x) => x.id));
          return [...prev, ...res.items.filter((x) => !seen.has(x.id))];
        });
      } else {
        setItems(res.items);
      }
    } catch (err: any) {
      showToast(err?.message || "Yabancı kanallar yüklenemedi", "err");
    } finally {
      setLoading(false);
      setLoadingMore(false);
    }
  };

  useEffect(() => {
    const timer = setTimeout(() => {
      loadChannels(false);
    }, 180);
    return () => clearTimeout(timer);
  }, [selectedCountry, selectedGenre, q, tier, hideShorts, groupBackups]);

  const visibleCountries = useMemo(() => {
    const needle = countrySearch.trim().toLocaleLowerCase("tr-TR");
    if (!needle) return countries;
    return countries.filter(
      (c) =>
        c.name.toLocaleLowerCase("tr-TR").includes(needle) ||
        c.code.toLowerCase().includes(needle) ||
        c.region.toLocaleLowerCase("tr-TR").includes(needle)
    );
  }, [countries, countrySearch]);

  const activeCountryMeta = useMemo(
    () => countries.find((c) => c.code === selectedCountry) || null,
    [countries, selectedCountry]
  );

  const handleDiscover = async () => {
    setDiscovering(true);
    try {
      const res = await api.discoverForeignChannels({
        country: selectedCountry !== "ALL" ? selectedCountry : undefined,
        genre: selectedGenre !== "ALL" ? selectedGenre : undefined,
      });
      showToast(res.message, "ok");
      await loadChannels(false, true);
    } catch (err: any) {
      showToast(err?.message || "Yabancı kanal keşfi başlatılamadı", "err");
    } finally {
      setDiscovering(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* Header & stats */}
      <div className="rounded-2xl border border-white/12 bg-black/55 backdrop-blur-xl p-5 flex flex-col md:flex-row md:items-center md:justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <Globe2 className="w-5 h-5 text-cyan-400" />
            <h2 className="text-lg font-bold text-white">Yabancı Kanallar (Ülke Bazlı Dünya TV)</h2>
            <span className="px-2 py-0.5 rounded-full text-[11px] font-mono bg-cyan-500/15 text-cyan-300 border border-cyan-400/30">
              {total.toLocaleString("tr-TR")} Kanal • {countryCount} Ülke
            </span>
          </div>
          <p className="text-xs text-slate-400">
            Türk Canlı TV kategorisinden tamamen ayrıdır. Her ülke kendi alt kategorisinde, Spor, Haber, Sinema, Belgesel, Çocuk ve Müzik türleriyle ayrılır.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleDiscover}
            disabled={discovering}
            className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl bg-gradient-to-r from-cyan-600 to-blue-600 hover:from-cyan-500 hover:to-blue-500 text-white text-xs font-bold transition-all disabled:opacity-50"
          >
            {discovering ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
            <span>Dünya Kanallarını Tara</span>
          </button>
          <button
            type="button"
            onClick={() => loadChannels(false, true)}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-white/15 bg-white/5 hover:bg-white/10 text-slate-200 text-xs font-medium transition-colors"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
            <span>Yenile</span>
          </button>
        </div>
      </div>

      {/* Country sub-categories */}
      <div className="rounded-2xl border border-white/12 bg-black/50 backdrop-blur-xl p-4 space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
          <span className="text-xs font-semibold uppercase tracking-wider text-slate-300">
            Ülke Alt Kategorileri
          </span>
          <div className="relative w-full sm:w-56">
            <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={countrySearch}
              onChange={(e) => setCountrySearch(e.target.value)}
              placeholder="Ülke ara (Almanya, ABD...)"
              className="w-full pl-8 pr-3 py-1.5 rounded-lg border border-white/12 bg-black/60 text-xs text-slate-100 placeholder-slate-500 outline-none focus:border-cyan-400/50"
            />
          </div>
        </div>

        <div className="flex flex-wrap gap-1.5 max-h-40 overflow-y-auto pr-1">
          <button
            type="button"
            onClick={() => {
              setSelectedCountry("ALL");
              setSelectedGenre("ALL");
              setExpandedBackupsId(null);
            }}
            className={`px-2.5 py-1.5 rounded-lg text-xs font-medium border transition-colors whitespace-nowrap ${
              selectedCountry === "ALL"
                ? "bg-cyan-500/20 text-cyan-200 border-cyan-400/50"
                : "bg-white/[0.03] text-slate-300 border-white/10 hover:bg-white/10"
            }`}
          >
            🌍 Tüm Ülkeler ({total.toLocaleString("tr-TR")})
          </button>
          {visibleCountries.map((c) => (
            <button
              key={c.code}
              type="button"
              onClick={() => {
                setSelectedCountry(c.code);
                setSelectedGenre("ALL");
                setExpandedBackupsId(null);
              }}
              className={`px-2.5 py-1.5 rounded-lg text-xs font-medium border transition-colors whitespace-nowrap inline-flex items-center gap-1.5 ${
                selectedCountry === c.code
                  ? "bg-cyan-500/20 text-cyan-200 border-cyan-400/50"
                  : "bg-white/[0.03] text-slate-300 border-white/10 hover:bg-white/10"
              }`}
            >
              <span>{c.flag}</span>
              <span>{c.name}</span>
              <span className="font-mono text-[10px] text-slate-400">({c.count})</span>
            </button>
          ))}
        </div>
      </div>

      {/* Genre chips + search + toggles */}
      <div className="rounded-2xl border border-white/12 bg-black/50 backdrop-blur-xl p-4 space-y-3">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setSelectedGenre("ALL")}
            className={`px-2.5 py-1 rounded-lg text-xs font-medium border transition-colors ${
              selectedGenre === "ALL"
                ? "bg-indigo-500/25 text-indigo-200 border-indigo-400/50"
                : "bg-white/[0.03] text-slate-300 border-white/10 hover:bg-white/10"
            }`}
          >
            Tüm Türler
          </button>
          {genres.map((g) => (
            <button
              key={g.name}
              type="button"
              onClick={() => setSelectedGenre(g.name)}
              className={`px-2.5 py-1 rounded-lg text-xs font-medium border transition-colors ${
                selectedGenre === g.name
                  ? "bg-indigo-500/25 text-indigo-200 border-indigo-400/50"
                  : "bg-white/[0.03] text-slate-300 border-white/10 hover:bg-white/10"
              }`}
            >
              {g.name} <span className="font-mono text-[10px] text-slate-400">({g.count})</span>
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative flex-1 min-w-[200px]">
            <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder={
                activeCountryMeta
                  ? `${activeCountryMeta.name} içinde kanal ara...`
                  : "Yabancı kanal ara (ESPN, BBC, Sky, Rai...)"
              }
              className="w-full pl-8 pr-3 py-1.5 rounded-xl border border-white/12 bg-black/60 text-xs text-slate-100 placeholder-slate-500 outline-none focus:border-cyan-400/50"
            />
          </div>
          <select
            value={tier}
            onChange={(e) => setTier(e.target.value)}
            className="px-2.5 py-1.5 rounded-xl border border-white/12 bg-black/60 text-xs text-slate-200 outline-none"
          >
            <option value="">Kalite</option>
            <option value="4K">4K</option>
            <option value="1080P">1080p</option>
            <option value="720P">720p</option>
            <option value="480P">480p</option>
          </select>
          <button
            type="button"
            onClick={() => setGroupBackups((v) => !v)}
            className={`px-2.5 py-1.5 rounded-xl border text-xs font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap ${
              groupBackups
                ? "bg-emerald-500/15 text-emerald-300 border-emerald-400/35"
                : "bg-black/60 text-slate-400 border-white/12"
            }`}
          >
            <Layers className="w-3.5 h-3.5" />
            <span>{groupBackups ? "Yedekli: Açık" : "Tüm Kopyalar"}</span>
          </button>
          <button
            type="button"
            onClick={() => setHideShorts((v) => !v)}
            className={`px-2.5 py-1.5 rounded-xl border text-xs font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap ${
              hideShorts
                ? "bg-blue-500/15 text-blue-300 border-blue-400/35"
                : "bg-black/60 text-slate-400 border-white/12"
            }`}
          >
            <Shield className="w-3.5 h-3.5" />
            <span>{hideShorts ? "Kısa/Dikey: Gizli" : "Kısa/Dikey: Açık"}</span>
          </button>
        </div>
      </div>

      {/* Results table */}
      <div className="overflow-x-auto rounded-2xl border border-white/12 bg-black/50 backdrop-blur-xl">
        <table className="w-full text-xs">
          <thead className="text-left uppercase font-mono text-slate-400 bg-black/65 border-b border-white/10">
            <tr>
              <th className="py-3 px-4">Kanal</th>
              <th className="py-3 px-3">Ülke</th>
              <th className="py-3 px-3">Tür</th>
              <th className="py-3 px-3">Kalite</th>
              <th className="py-3 px-3">Yanıt</th>
              <th className="py-3 px-3">Kaynak</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-white/5">
            {loading && items.length === 0 ? (
              <tr>
                <td colSpan={6} className="py-12 text-center text-slate-400">
                  <Loader2 className="w-5 h-5 animate-spin inline mr-2" />
                  Yabancı kanallar yükleniyor...
                </td>
              </tr>
            ) : items.length === 0 ? (
              <tr>
                <td colSpan={6} className="py-12 text-center text-slate-400">
                  Seçili ülke/tür için kanal bulunamadı.
                </td>
              </tr>
            ) : (
              items.map((s) => {
                const cMeta = countries.find((c) => c.code === s.geo_country);
                const backups = s.backups || [];
                const backupCount = s.backup_count || 0;
                const isExpanded = expandedBackupsId === s.id;
                let host = s.source || "-";
                try {
                  host = new URL(s.stream_url).hostname;
                } catch {}
                return (
                  <React.Fragment key={s.id}>
                    <tr className="hover:bg-white/[0.04] transition-colors">
                      <td className="py-2.5 px-4 font-medium text-white max-w-sm">
                        <div className="flex items-center gap-2 min-w-0">
                          <button
                            type="button"
                            onClick={() => onPreview(s)}
                            className="p-1.5 rounded-lg bg-cyan-500/20 text-cyan-300 hover:bg-cyan-500 hover:text-white transition-colors shrink-0"
                            title="Oynat"
                          >
                            <Play className="w-3 h-3 fill-current" />
                          </button>
                          <span className="truncate" title={s.title}>
                            {s.title}
                          </span>
                          {backupCount > 0 && (
                            <button
                              type="button"
                              onClick={() => setExpandedBackupsId(isExpanded ? null : s.id)}
                              className="shrink-0 px-1.5 py-0.5 rounded text-[10px] font-mono font-bold bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 hover:bg-emerald-500/25"
                            >
                              +{backupCount} Yedek
                            </button>
                          )}
                        </div>
                      </td>
                      <td className="py-2.5 px-3 whitespace-nowrap">
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-white/5 border border-white/10 text-slate-200">
                          <span>{cMeta?.flag || "🌐"}</span>
                          <span>{cMeta?.name || s.geo_country || "Uluslararası"}</span>
                        </span>
                      </td>
                      <td className="py-2.5 px-3 whitespace-nowrap">
                        <span className="px-2 py-0.5 rounded bg-indigo-500/15 text-indigo-300 border border-indigo-400/25">
                          {(s as any).normalized_genre || s.category || "Diğer"}
                        </span>
                      </td>
                      <td className="py-2.5 px-3 whitespace-nowrap font-mono text-blue-300">
                        {s.quality_tier || s.resolution || "-"}
                      </td>
                      <td className="py-2.5 px-3 whitespace-nowrap font-mono text-slate-400 tabular-nums">
                        {s.response_ms ? `${s.response_ms} ms` : "-"}
                      </td>
                      <td className="py-2.5 px-3 font-mono text-[11px] text-slate-500 max-w-[180px] truncate" title={s.stream_url}>
                        {host}
                      </td>
                    </tr>
                    {isExpanded && backups.length > 0 && (
                      <tr className="bg-emerald-950/15">
                        <td colSpan={6} className="px-6 py-3">
                          <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                            {backups.map((b, idx) => {
                              let bHost = b.source || "-";
                              try {
                                bHost = new URL(b.stream_url).hostname;
                              } catch {}
                              return (
                                <div
                                  key={b.id}
                                  className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-black/55 border border-white/10 text-[11px]"
                                >
                                  <div className="min-w-0 flex items-center gap-2">
                                    <span className="px-1.5 py-0.5 rounded bg-white/10 text-slate-300 font-mono text-[10px]">
                                      Yedek {idx + 1}
                                    </span>
                                    <span className="text-slate-200 font-medium">
                                      {b.quality_tier || b.resolution || "Oto"}
                                    </span>
                                    <span className="font-mono text-slate-400 tabular-nums">
                                      {b.response_ms ? `${b.response_ms} ms` : "-"}
                                    </span>
                                    <span className="truncate text-slate-500 font-mono text-[10px]" title={b.stream_url}>
                                      {bHost}
                                    </span>
                                  </div>
                                  <button
                                    type="button"
                                    onClick={() => onPreview(b)}
                                    className="px-2 py-1 rounded bg-cyan-500/20 hover:bg-cyan-500 text-cyan-300 hover:text-white transition-colors shrink-0 inline-flex items-center gap-1"
                                  >
                                    <Play className="w-2.5 h-2.5 fill-current" />
                                    <span>Oynat</span>
                                  </button>
                                </div>
                              );
                            })}
                          </div>
                        </td>
                      </tr>
                    )}
                  </React.Fragment>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {hasMore && (
        <div className="flex justify-center">
          <button
            type="button"
            onClick={() => loadChannels(true)}
            disabled={loadingMore}
            className="px-4 py-2 rounded-xl border border-white/15 bg-white/5 hover:bg-white/10 text-slate-200 text-xs font-medium inline-flex items-center gap-2"
          >
            {loadingMore && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            <span>Daha Fazla Yükle ({items.length} / {filteredTotal})</span>
          </button>
        </div>
      )}
    </div>
  );
}
