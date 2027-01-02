import React, { useState } from "react";
import { KeyRound, Copy, Check, Plus, Trash2, Power, Loader2, ShieldCheck, Link2 } from "lucide-react";
import { api, type ResourcesResponse } from "../lib/api-client";

interface CreatedKeyState {
  key: string;
  name: string;
}

export function TgNexoraApiCard({
  resources,
  onRefresh,
  showToast,
}: {
  resources: ResourcesResponse | null;
  onRefresh: () => void;
  showToast: (msg: string, type?: "ok" | "err") => void;
}) {
  const [clientName, setClientName] = useState("TG Nexora TV");
  const [creating, setCreating] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [created, setCreated] = useState<CreatedKeyState | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const origin =
    typeof window !== "undefined" ? window.location.origin.replace(/\/console\/?$/i, "") : "";
  const clients = resources?.clients || [];

  const copyText = (id: string, value: string, label: string) => {
    navigator.clipboard.writeText(value);
    setCopiedId(id);
    showToast(`${label} kopyalandı`, "ok");
    setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 2000);
  };

  const handleCreate = async () => {
    const cleanName = clientName.trim() || "TG Nexora TV";
    setCreating(true);
    try {
      const res = await api.createMasterKey({ name: cleanName, unlimited: true });
      if (!res?.key) throw new Error("API anahtarı oluşturulamadı");
      setCreated({ key: String(res.key), name: String(res.name || cleanName) });
      showToast(`${cleanName} için sınırsız API anahtarı oluşturuldu`, "ok");
      onRefresh();
    } catch (err: unknown) {
      showToast(err instanceof Error ? err.message : "Anahtar oluşturulamadı", "err");
    } finally {
      setCreating(false);
    }
  };

  const handleToggle = async (id: string, active: boolean) => {
    setBusyId(id);
    try {
      await api.toggleResource({ table: "api_clients", id, active: !active });
      showToast(!active ? "API anahtarı aktif edildi" : "API anahtarı pasife alındı", "ok");
      onRefresh();
    } catch (err: unknown) {
      showToast(err instanceof Error ? err.message : "İşlem başarısız", "err");
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (id: string) => {
    setBusyId(id);
    try {
      await api.toggleResource({ table: "api_clients", id, remove: true });
      showToast("API anahtarı silindi", "ok");
      onRefresh();
    } catch (err: unknown) {
      showToast(err instanceof Error ? err.message : "Silme işlemi başarısız", "err");
    } finally {
      setBusyId(null);
    }
  };

  const keyParam = created ? `key=${encodeURIComponent(created.key)}` : "key=<API_KEY>";
  const syncLinks = [
    {
      id: "manifest",
      label: "Otonom Sync Manifest (JSON)",
      url: `${origin}/api/public/v1/sync/manifest?${keyParam}`,
    },
    {
      id: "full_sync",
      label: "Otonom Tam Senkronizasyon",
      url: `${origin}/api/public/v1/sync?status=active&limit=250&offset=0&${keyParam}`,
    },
    {
      id: "delta_sync",
      label: "Artımlı (Delta) Sync Şablonu",
      url: `${origin}/api/public/v1/sync?status=all&updated_after={ISO_TIMESTAMP}&limit=250&offset=0&${keyParam}`,
    },
    {
      id: "m3u_direct",
      label: "M3U Çalma Listesi (Doğrudan)",
      url: `${origin}/api/public/v1/playlist.m3u?unlimited=true&${keyParam}`,
    },
    {
      id: "m3u_proxied",
      label: "M3U Çalma Listesi (Proxy'li)",
      url: `${origin}/api/public/v1/playlist.m3u?unlimited=true&proxied=1&${keyParam}`,
    },
    {
      id: "epg",
      label: "EPG XML Rehberi",
      url: `${origin}/api/public/v1/epg.xml?${keyParam}`,
    },
    {
      id: "verified_feed",
      label: "Doğrulanmış Akış Feed (JSON)",
      url: `${origin}/api/public/v1/verified-feed?page=1&limit=250&${keyParam}`,
    },
  ];

  return (
    <div className="glass-card rounded-2xl p-5 border border-indigo-400/20 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="p-2.5 rounded-xl bg-indigo-500/15 border border-indigo-400/30 text-indigo-300">
            <KeyRound className="w-5 h-5" />
          </div>
          <div>
            <h3 className="text-sm sm:text-base font-bold text-white flex items-center gap-2">
              TG Nexora TV · Otonom API Anahtarı &amp; Bağlantı Linkleri
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              Harici oynatıcı ve alıcı sistemlere `/console` eki olmadan doğrudan sınırsız senkronizasyon anahtarı üretin.
            </p>
          </div>
        </div>
        <span className="inline-flex items-center gap-1.5 text-[11px] font-mono px-2.5 py-1 rounded-full bg-emerald-500/10 border border-emerald-500/25 text-emerald-300">
          <ShieldCheck className="w-3.5 h-3.5" />
          SHA-256 Korumalı
        </span>
      </div>

      {/* Create Key Form */}
      <div className="flex flex-col sm:flex-row gap-2.5">
        <input
          type="text"
          value={clientName}
          onChange={(e) => setClientName(e.target.value)}
          placeholder="İstemci adı (ör. TG Nexora TV)"
          className="flex-1 rounded-xl border border-white/15 bg-black/55 px-3.5 py-2.5 text-sm text-slate-100 placeholder-slate-500 outline-none focus:border-indigo-400/60"
        />
        <button
          type="button"
          onClick={handleCreate}
          disabled={creating}
          className="inline-flex items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-blue-600 via-indigo-600 to-violet-600 hover:from-blue-500 hover:to-violet-500 text-white font-bold px-4 py-2.5 text-sm transition-all disabled:opacity-50 whitespace-nowrap"
        >
          {creating ? <Loader2 className="w-4 h-4 animate-spin" /> : <Plus className="w-4 h-4" />}
          <span>Sınırsız API Anahtarı Oluştur</span>
        </button>
      </div>

      {/* Newly Created Key Banner */}
      {created && (
        <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-4 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs font-bold text-emerald-300">
              {created.name} anahtarı oluşturuldu — şimdi kopyalayın (veritabanında yalnızca özeti saklanır)
            </p>
            <button
              type="button"
              onClick={() => copyText("raw_key", created.key, "API Anahtarı")}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-200 text-xs font-semibold"
            >
              {copiedId === "raw_key" ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
              <span>Anahtarı Kopyala</span>
            </button>
          </div>
          <code className="block w-full overflow-x-auto rounded-lg bg-black/70 border border-white/10 px-3 py-2 text-xs font-mono text-emerald-200 select-all">
            {created.key}
          </code>
          <div className="pt-1 flex flex-wrap items-center justify-between gap-2 text-[11px] text-emerald-200/90">
            <span className="font-mono">
              Secrets için: <strong>CORE_ENGINE_API_KEY</strong> ve <strong>CORE_ENGINE_BASE_URL</strong> ({origin})
            </span>
            <button
              type="button"
              onClick={() =>
                copyText(
                  "secrets_pair",
                  `CORE_ENGINE_API_KEY=${created.key}\nCORE_ENGINE_BASE_URL=${origin}`,
                  "Secrets çifti"
                )
              }
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-black/50 hover:bg-black/70 border border-emerald-400/30 text-emerald-200 text-xs font-semibold"
            >
              {copiedId === "secrets_pair" ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
              <span>Secrets Bloğunu Kopyala</span>
            </button>
          </div>
        </div>
      )}

      {/* Sync Links Grid */}
      <div className="space-y-2">
        <p className="text-xs font-semibold text-slate-300 flex items-center gap-1.5">
          <Link2 className="w-3.5 h-3.5 text-indigo-400" />
          TG Nexora TV Bağlantı Uçları (temiz kök adres: <span className="font-mono text-slate-200">{origin}</span>)
        </p>
        <div className="grid gap-2">
          {syncLinks.map((item) => (
            <div
              key={item.id}
              className="flex items-center justify-between gap-2 rounded-xl border border-white/10 bg-black/50 px-3 py-2"
            >
              <div className="min-w-0">
                <p className="text-[11px] font-semibold text-slate-300">{item.label}</p>
                <p className="text-[11px] font-mono text-slate-400 truncate">{item.url}</p>
              </div>
              <button
                type="button"
                onClick={() => copyText(item.id, item.url, item.label)}
                className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white/5 hover:bg-white/10 border border-white/10 text-xs text-slate-200 transition-colors"
              >
                {copiedId === item.id ? (
                  <Check className="w-3.5 h-3.5 text-emerald-400" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
                <span className="hidden sm:inline">Kopyala</span>
              </button>
            </div>
          ))}
        </div>
      </div>

      {/* Existing Clients List */}
      <div className="pt-2 border-t border-white/10 space-y-2">
        <p className="text-xs font-semibold text-slate-300">
          Kayıtlı API İstemcileri ({clients.length})
        </p>
        {clients.length === 0 ? (
          <p className="text-xs text-slate-500">
            Henüz kayıtlı API anahtarı yok. Yukarıdan oluşturarak TG Nexora TV ile otonom paylaşımı başlatabilirsiniz.
          </p>
        ) : (
          <div className="space-y-1.5">
            {clients.map((c) => (
              <div
                key={c.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-white/10 bg-black/45 px-3 py-2 text-xs"
              >
                <div className="min-w-0">
                  <span className="font-semibold text-slate-100">{c.name}</span>
                  <span className="ml-2 font-mono text-slate-400">{c.key_prefix}…</span>
                  <span className="ml-2 text-slate-500">
                    {c.request_count.toLocaleString("tr-TR")} istek
                  </span>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={busyId === c.id}
                    onClick={() => handleToggle(c.id, Boolean(c.active))}
                    className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border text-[11px] font-semibold transition-colors disabled:opacity-50 ${
                      c.active
                        ? "border-emerald-500/30 bg-emerald-500/15 text-emerald-300"
                        : "border-slate-600 bg-slate-800/70 text-slate-400"
                    }`}
                  >
                    <Power className="w-3 h-3" />
                    {c.active ? "Aktif" : "Pasif"}
                  </button>
                  <button
                    type="button"
                    disabled={busyId === c.id}
                    onClick={() => handleDelete(c.id)}
                    aria-label={`${c.name} anahtarını sil`}
                    className="p-1.5 rounded-lg border border-red-500/20 bg-red-500/10 hover:bg-red-500/20 text-red-300 disabled:opacity-50"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
