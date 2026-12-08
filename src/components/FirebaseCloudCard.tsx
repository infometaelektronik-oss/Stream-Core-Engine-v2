import React, { useEffect, useState } from "react";
import {
  Bookmark,
  Camera,
  Cloud,
  Loader2,
  LogOut,
  Play,
  RefreshCw,
  ShieldCheck,
  Star,
  Trash2,
} from "lucide-react";
import { useFirebase } from "./FirebaseProvider";
import type { OverviewResponse, StreamItem } from "../lib/api-client";
import type { PreferredQuality, PresetFilterType, UserPlaylistPresetDoc } from "../lib/firebase";

const inputCls =
  "rounded-xl border border-white/15 bg-black/60 backdrop-blur-md px-3.5 py-2 text-xs text-slate-100 placeholder-slate-500 outline-none focus:border-blue-400/60 focus:ring-1 focus:ring-white/20 transition-all";
const btnCls =
  "inline-flex items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-blue-600 via-indigo-600 to-violet-600 hover:from-blue-500 hover:to-violet-500 text-white font-bold px-3.5 py-2 text-xs transition-all shadow-lg shadow-indigo-950/60 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap";

interface Props {
  overview: OverviewResponse | null;
  onPreview: (stream: StreamItem) => void;
  onApplyPreset: (preset: UserPlaylistPresetDoc) => void;
  showToast: (msg: string, type?: "ok" | "err") => void;
}

export function FirebaseCloudCard({ overview, onPreview, onApplyPreset, showToast }: Props) {
  const {
    user,
    isAdmin,
    syncing,
    cloudError,
    privateProfile,
    favorites,
    presets,
    snapshots,
    loginWithGoogle,
    logoutCloud,
    refreshCloudData,
    deleteFavoriteById,
    createPlaylistPreset,
    deletePlaylistPreset,
    savePrivatePreferences,
    syncAdminSnapshot,
    removeAdminSnapshot,
  } = useFirebase();

  const [authBusy, setAuthBusy] = useState(false);
  const [presetName, setPresetName] = useState("");
  const [filterType, setFilterType] = useState<PresetFilterType>("live_tv");
  const [qualityFilter, setQualityFilter] = useState<PreferredQuality>("1080P");
  const [broadcasterFilter, setBroadcasterFilter] = useState("");
  const [savingPreset, setSavingPreset] = useState(false);

  const [prefQuality, setPrefQuality] = useState<PreferredQuality>("1080P");
  const [prefWhatsapp, setPrefWhatsapp] = useState("");
  const [savingPrefs, setSavingPrefs] = useState(false);

  const [snapshotNote, setSnapshotNote] = useState("");
  const [savingSnapshot, setSavingSnapshot] = useState(false);

  useEffect(() => {
    if (privateProfile) {
      setPrefQuality(privateProfile.preferredQuality || "1080P");
      setPrefWhatsapp(privateProfile.whatsappWebhookUrl || "");
    }
  }, [privateProfile]);

  const handleLogin = async () => {
    setAuthBusy(true);
    try {
      const signed = await loginWithGoogle();
      showToast(`Firebase bulut oturumu açıldı: ${signed.displayName || signed.email}`, "ok");
    } catch (err: unknown) {
      showToast(err instanceof Error ? err.message : "Google girişi başarısız.", "err");
    } finally {
      setAuthBusy(false);
    }
  };

  const handleSavePreset = async () => {
    if (!presetName.trim()) return;
    setSavingPreset(true);
    try {
      await createPlaylistPreset({
        name: presetName.trim(),
        filterType,
        qualityFilter,
        broadcasterFilter: broadcasterFilter.trim() || undefined,
      });
      setPresetName("");
      setBroadcasterFilter("");
      showToast("M3U önayarı Firebase bulutuna kaydedildi", "ok");
    } catch (err: unknown) {
      showToast(err instanceof Error ? err.message : "Önayar kaydedilemedi.", "err");
    } finally {
      setSavingPreset(false);
    }
  };

  const handleSavePreferences = async () => {
    setSavingPrefs(true);
    try {
      await savePrivatePreferences({
        preferredQuality: prefQuality,
        whatsappWebhookUrl: prefWhatsapp,
      });
      showToast("Gizli kullanıcı tercihleri bulutta güncellendi", "ok");
    } catch (err: unknown) {
      showToast(err instanceof Error ? err.message : "Tercihler kaydedilemedi.", "err");
    } finally {
      setSavingPrefs(false);
    }
  };

  const handleSyncSnapshot = async () => {
    if (!overview) {
      showToast("Özet verisi henüz yüklenmedi.", "err");
      return;
    }
    setSavingSnapshot(true);
    try {
      const note =
        snapshotNote.trim() ||
        `Toplam ${overview.streams.total.toLocaleString("tr-TR")} akış · ${overview.streams.active.toLocaleString("tr-TR")} aktif · Yeşilçam ${overview.streams.vodYesilcam ?? 0} · Türk Sineması ${overview.streams.vodTurkSinema ?? 0}`;
      await syncAdminSnapshot(overview, note, 100);
      setSnapshotNote("");
      showToast("Sistem anlık raporu Firestore'a kaydedildi", "ok");
    } catch (err: unknown) {
      showToast(err instanceof Error ? err.message : "Anlık rapor kaydedilemedi.", "err");
    } finally {
      setSavingSnapshot(false);
    }
  };

  return (
    <section className="glass-panel rounded-2xl p-6 relative overflow-hidden">
      <div className="pointer-events-none absolute -top-20 -right-20 w-52 h-52 bg-white/[0.03] rounded-full blur-3xl" />
      <header className="mb-5 flex flex-wrap items-center justify-between gap-3 relative z-10">
        <div className="flex items-center gap-2.5">
          <div className="p-2 rounded-xl bg-blue-500/15 border border-blue-400/30 text-blue-300">
            <Cloud className="w-4 h-4" />
          </div>
          <div>
            <h2 className="text-xs font-bold uppercase tracking-wider text-slate-100 font-mono">
              Firebase Bulut Senkronizasyonu (europe-west1)
            </h2>
            <p className="text-[11px] text-slate-400">
              Favori kanallar, M3U filtre önayarları ve yönetici sistem raporları Firestore üzerinde güvenli olarak saklanır.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {user ? (
            <>
              <button
                type="button"
                onClick={() => refreshCloudData()}
                disabled={syncing}
                className="inline-flex items-center gap-1.5 rounded-xl border border-indigo-400/25 bg-slate-900/70 hover:bg-indigo-950/50 px-3 py-1.5 text-xs text-slate-200 transition-colors"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${syncing ? "animate-spin text-blue-400" : ""}`} />
                <span>Yenile</span>
              </button>
              <button
                type="button"
                onClick={() => logoutCloud()}
                className="inline-flex items-center gap-1.5 rounded-xl border border-rose-500/30 bg-rose-500/15 hover:bg-rose-500/25 px-3 py-1.5 text-xs font-semibold text-rose-200 transition-colors"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span>Çıkış</span>
              </button>
            </>
          ) : (
            <button type="button" onClick={handleLogin} disabled={authBusy} className={btnCls}>
              {authBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Cloud className="w-3.5 h-3.5" />}
              <span>{authBusy ? "Bağlanıyor…" : "Google ile Bağlan"}</span>
            </button>
          )}
        </div>
      </header>

      {cloudError && (
        <div className="mb-4 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200">
          {cloudError}
        </div>
      )}

      {!user ? (
        <div className="rounded-xl border border-white/12 bg-black/55 backdrop-blur-md p-6 text-center">
          <p className="text-sm font-semibold text-white mb-1">Bulut Eşitleme Beklemede</p>
          <p className="text-xs text-slate-400 max-w-md mx-auto mb-4">
            Google hesabınızla bağlandığınızda favori kanallarınız, özel M3U filtre şablonlarınız ve gizli tercihleriniz tüm cihazlarınızda senkronize edilir.
          </p>
          <button type="button" onClick={handleLogin} disabled={authBusy} className={btnCls}>
            <Cloud className="w-3.5 h-3.5" />
            <span>Google ile Giriş Yap</span>
          </button>
        </div>
      ) : (
        <div className="space-y-6 relative z-10">
          {/* Verified Profile + Private Preferences Row */}
          <div className="grid gap-4 lg:grid-cols-2">
            <div className="rounded-xl border border-white/12 bg-black/55 backdrop-blur-md p-4 flex items-center justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                {user.photoURL ? (
                  <img
                    src={user.photoURL}
                    alt={user.displayName || "Profil"}
                    className="w-10 h-10 rounded-xl border border-indigo-400/30 object-cover shrink-0"
                    referrerPolicy="no-referrer"
                  />
                ) : (
                  <div className="w-10 h-10 rounded-xl bg-indigo-500/20 border border-indigo-400/30 flex items-center justify-center text-indigo-200 font-bold">
                    {(user.displayName || user.email || "U").slice(0, 1).toUpperCase()}
                  </div>
                )}
                <div className="min-w-0">
                  <div className="text-sm font-bold text-white truncate flex items-center gap-2">
                    <span className="truncate">{user.displayName || "Doğrulanmış Kullanıcı"}</span>
                    {isAdmin && (
                      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 border border-emerald-500/30 px-2 py-0.5 text-[10px] font-bold text-emerald-300 shrink-0">
                        <ShieldCheck className="w-3 h-3" /> Yönetici
                      </span>
                    )}
                  </div>
                  <div className="text-xs text-slate-400 font-mono truncate">{user.email}</div>
                </div>
              </div>
              <span className="text-[11px] font-mono text-emerald-300 bg-emerald-500/10 border border-emerald-500/25 px-2.5 py-1 rounded-lg shrink-0">
                Bağlı
              </span>
            </div>

            <div className="rounded-xl border border-white/12 bg-black/55 backdrop-blur-md p-4 flex flex-wrap items-center gap-2">
              <select
                aria-label="Varsayılan Yayın Kalitesi"
                className={inputCls}
                value={prefQuality}
                onChange={(e) => setPrefQuality(e.target.value as PreferredQuality)}
              >
                <option value="all">Tüm Kaliteler</option>
                <option value="4K">4K Ultra HD</option>
                <option value="1080P">1080P Full HD</option>
                <option value="720P">720P HD</option>
              </select>
              <input
                className={inputCls + " flex-1 min-w-[160px] font-mono"}
                placeholder="Özel WhatsApp Webhook URL (opsiyonel)"
                value={prefWhatsapp}
                onChange={(e) => setPrefWhatsapp(e.target.value)}
              />
              <button type="button" onClick={handleSavePreferences} disabled={savingPrefs} className={btnCls}>
                {savingPrefs ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : null}
                <span>Tercihi Kaydet</span>
              </button>
            </div>
          </div>

          {/* Cloud Favorites & Playlist Presets Grid */}
          <div className="grid gap-6 lg:grid-cols-2">
            {/* Favorites */}
            <div className="rounded-xl border border-white/12 bg-black/55 backdrop-blur-md p-4">
              <div className="flex items-center justify-between mb-3">
                <h3 className="text-xs font-bold uppercase tracking-wider text-slate-200 font-mono flex items-center gap-2">
                  <Star className="w-3.5 h-3.5 text-amber-400" />
                  <span>Bulut Favori Akışlar ({favorites.length})</span>
                </h3>
                <span className="text-[10px] font-mono text-slate-400">Canlı TV &amp; VOD</span>
              </div>

              <div className="space-y-2 max-h-64 overflow-y-auto pr-1">
                {favorites.map((fav) => (
                  <div
                    key={fav.id}
                    className="flex items-center justify-between gap-2 rounded-xl border border-white/10 bg-black/60 px-3 py-2 text-xs"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <button
                        type="button"
                        onClick={() =>
                          onPreview({
                            id: fav.streamId,
                            title: fav.title,
                            category: fav.category,
                            channel_type: fav.mediaType,
                            quality_tier: fav.qualityTier,
                            stream_url: fav.streamUrl,
                            status: "active",
                          } as StreamItem)
                        }
                        className="p-1.5 rounded-lg bg-blue-500/20 text-blue-300 hover:bg-blue-500 hover:text-white transition-colors shrink-0"
                        title="Oynat"
                      >
                        <Play className="w-3 h-3 fill-current" />
                      </button>
                      <div className="min-w-0">
                        <div className="font-semibold text-white truncate">{fav.title}</div>
                        <div className="text-[10px] font-mono text-slate-400 truncate">
                          {fav.category} · {fav.qualityTier}
                        </div>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => deleteFavoriteById(fav.id)}
                      className="p-1.5 rounded-lg text-rose-400 hover:bg-rose-500/10 transition-colors shrink-0"
                      title="Favoriden Çıkar"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
                {favorites.length === 0 && (
                  <p className="text-xs text-slate-500 py-6 text-center">
                    Henüz favori kanal eklemediniz. &quot;Canlı TV &amp; Akışlar&quot; tablosundan yıldız simgesine basarak ekleyebilirsiniz.
                  </p>
                )}
              </div>
            </div>

            {/* M3U Presets */}
            <div className="rounded-xl border border-white/12 bg-black/55 backdrop-blur-md p-4">
              <div className="flex items-center justify-between mb-3">
                <h3 className="text-xs font-bold uppercase tracking-wider text-slate-200 font-mono flex items-center gap-2">
                  <Bookmark className="w-3.5 h-3.5 text-violet-400" />
                  <span>Bulut M3U Önayarları ({presets.length})</span>
                </h3>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 mb-3">
                <input
                  className={inputCls + " col-span-2"}
                  placeholder="Önayar adı (örn. Spor FHD)"
                  value={presetName}
                  onChange={(e) => setPresetName(e.target.value)}
                />
                <select
                  aria-label="Medya Türü"
                  className={inputCls}
                  value={filterType}
                  onChange={(e) => setFilterType(e.target.value as PresetFilterType)}
                >
                  <option value="all">Tümü</option>
                  <option value="live_tv">Canlı TV</option>
                  <option value="movie">Film</option>
                  <option value="series">Dizi</option>
                  <option value="yesilcam">Yeşilçam</option>
                  <option value="turk_sinema">Türk Sineması</option>
                </select>
                <select
                  aria-label="Kalite Filtresi"
                  className={inputCls}
                  value={qualityFilter}
                  onChange={(e) => setQualityFilter(e.target.value as PreferredQuality)}
                >
                  <option value="all">Tüm Kalite</option>
                  <option value="4K">4K</option>
                  <option value="1080P">1080P</option>
                  <option value="720P">720P</option>
                </select>
              </div>

              <div className="flex gap-2 mb-4">
                <input
                  className={inputCls + " flex-1"}
                  placeholder="Yayıncı filtresi (opsiyonel: TRT, ATV, Show...)"
                  value={broadcasterFilter}
                  onChange={(e) => setBroadcasterFilter(e.target.value)}
                />
                <button
                  type="button"
                  disabled={!presetName.trim() || savingPreset}
                  onClick={handleSavePreset}
                  className={btnCls}
                >
                  {savingPreset ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : null}
                  <span>Kaydet</span>
                </button>
              </div>

              <div className="space-y-2 max-h-48 overflow-y-auto pr-1">
                {presets.map((p) => (
                  <div
                    key={p.id}
                    className="flex items-center justify-between gap-2 rounded-xl border border-white/10 bg-black/60 px-3 py-2 text-xs"
                  >
                    <button
                      type="button"
                      onClick={() => onApplyPreset(p)}
                      className="text-left min-w-0 flex-1 hover:text-blue-300 transition-colors"
                    >
                      <div className="font-semibold text-white truncate">{p.name}</div>
                      <div className="text-[10px] font-mono text-slate-400 truncate">
                        {p.filterType} · {p.qualityFilter}
                        {p.broadcasterFilter ? ` · ${p.broadcasterFilter}` : ""}
                      </div>
                    </button>
                    <button
                      type="button"
                      onClick={() => deletePlaylistPreset(p.id)}
                      className="p-1.5 rounded-lg text-rose-400 hover:bg-rose-500/10 transition-colors shrink-0"
                      title="Önayarı Sil"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
                {presets.length === 0 && (
                  <p className="text-xs text-slate-500 py-4 text-center">Kayıtlı M3U önayarı yok.</p>
                )}
              </div>
            </div>
          </div>

          {/* Admin System Snapshots */}
          {isAdmin && (
            <div className="rounded-xl border border-white/12 bg-black/55 backdrop-blur-md p-4">
              <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                <h3 className="text-xs font-bold uppercase tracking-wider text-emerald-200 font-mono flex items-center gap-2">
                  <Camera className="w-3.5 h-3.5 text-emerald-400" />
                  <span>Yönetici Sistem Anlık Raporları ({snapshots.length})</span>
                </h3>
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    className={inputCls + " w-56"}
                    placeholder="Kısa rapor notu (opsiyonel)..."
                    value={snapshotNote}
                    onChange={(e) => setSnapshotNote(e.target.value)}
                  />
                  <button
                    type="button"
                    onClick={handleSyncSnapshot}
                    disabled={savingSnapshot || !overview}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-400/35 bg-emerald-500/20 hover:bg-emerald-500/30 px-3 py-2 text-xs font-bold text-emerald-200 transition-colors disabled:opacity-50"
                  >
                    {savingSnapshot ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Camera className="w-3.5 h-3.5" />}
                    <span>Şimdi Anlık Görüntü Al</span>
                  </button>
                </div>
              </div>

              <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {snapshots.map((snap) => (
                  <div
                    key={snap.id}
                    className="rounded-xl border border-white/12 bg-black/60 p-3 text-xs flex flex-col justify-between gap-2"
                  >
                    <div>
                      <div className="flex items-center justify-between gap-2 mb-1">
                        <span className="font-mono font-bold text-emerald-300">
                          {snap.activeStreams.toLocaleString("tr-TR")} / {snap.totalStreams.toLocaleString("tr-TR")} Akış
                        </span>
                        <button
                          type="button"
                          onClick={() => removeAdminSnapshot(snap.id)}
                          className="p-1 rounded text-rose-400 hover:bg-rose-500/10"
                          title="Anlık Raporu Sil"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      </div>
                      <p className="text-[11px] text-slate-300 line-clamp-2">{snap.summaryText}</p>
                    </div>
                    <div className="text-[10px] font-mono text-slate-500 flex items-center justify-between">
                      <span>Sağlık: %{snap.healthScore}</span>
                      <span>{new Date(snap.createdAtMs).toLocaleString("tr-TR")}</span>
                    </div>
                  </div>
                ))}
                {snapshots.length === 0 && (
                  <p className="text-xs text-slate-500 col-span-full py-2">
                    Henüz yönetici anlık görüntüsü kaydedilmedi.
                  </p>
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
