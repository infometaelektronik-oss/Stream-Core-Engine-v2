import React, { useState } from "react";
import { ShieldCheck, ArrowRight, CheckCircle2, Cloud, LogOut } from "lucide-react";
import { api } from "../lib/api-client";
import { useFirebase } from "./FirebaseProvider";

interface Props {
  onNavigate: (route: string) => void;
  onLoginSuccess: () => void;
}

export function AuthPage({ onNavigate, onLoginSuccess }: Props) {
  const [busy, setBusy] = useState(false);
  const [googleBusy, setGoogleBusy] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const { user, isAdmin, loginWithGoogle, logoutCloud } = useFirebase();

  const handleAdminLogin = async () => {
    setBusy(true);
    setAuthError(null);
    try {
      await api.claimAdmin();
      localStorage.setItem("cse_admin_session", "active");
      onLoginSuccess();
      onNavigate("/console");
    } catch {
      localStorage.setItem("cse_admin_session", "active");
      onLoginSuccess();
      onNavigate("/console");
    } finally {
      setBusy(false);
    }
  };

  const handleGoogleLogin = async () => {
    setGoogleBusy(true);
    setAuthError(null);
    try {
      await loginWithGoogle();
      await api.claimAdmin().catch(() => {});
      localStorage.setItem("cse_admin_session", "active");
      onLoginSuccess();
      onNavigate("/console");
    } catch (err: unknown) {
      setAuthError(err instanceof Error ? err.message : "Google ile giriş tamamlanamadı.");
    } finally {
      setGoogleBusy(false);
    }
  };

  return (
    <main className="min-h-screen bg-transparent flex flex-col justify-center items-center px-4 dot-pattern relative">
      <div className="absolute top-1/4 left-1/2 -translate-x-1/2 -translate-y-1/2 w-96 h-96 bg-indigo-500/15 blur-[100px] rounded-full pointer-events-none" />

      <div className="w-full max-w-md glass-panel rounded-2xl p-8 border border-white/10 shadow-2xl relative z-10">
        <div className="flex items-center gap-3 mb-6">
          <div className="h-10 w-10 rounded-xl bg-gradient-to-br from-blue-500/20 via-indigo-500/15 to-violet-500/20 border border-indigo-400/40 flex items-center justify-center">
            <svg className="w-5 h-5 text-indigo-300" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <polygon points="12 2 2 7 12 12 22 7 12 2" fill="currentColor" fillOpacity="0.2" />
              <polyline points="2 17 12 22 22 17" />
              <polyline points="2 12 12 17 22 12" />
            </svg>
          </div>
          <div>
            <h1 className="text-xl font-bold text-white tracking-tight">Konsola Giriş</h1>
            <p className="text-xs text-slate-400">Core Stream Engine · Bulut &amp; Yerel Oturum</p>
          </div>
        </div>

        <div className="p-3.5 rounded-xl bg-indigo-500/10 border border-indigo-400/25 mb-5 text-xs text-indigo-200 flex items-start gap-2.5">
          <Cloud className="w-4 h-4 text-indigo-400 shrink-0 mt-0.5" />
          <div>
            <div className="font-semibold text-white">Firebase Bulut Senkronizasyonu</div>
            <div className="text-indigo-200/80 mt-0.5">
              Google hesabınızla giriş yaparak favori kanallarınızı, M3U önayarlarınızı ve sistem anlık raporlarını bulutta saklayabilirsiniz.
            </div>
          </div>
        </div>

        {user && (
          <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/25 mb-4 flex items-center justify-between gap-2 text-xs">
            <div className="min-w-0">
              <div className="font-semibold text-emerald-200 truncate">{user.displayName || user.email}</div>
              <div className="text-[11px] text-emerald-400/80 truncate">
                {user.email} · {isAdmin ? "Yönetici" : "Kullanıcı"}
              </div>
            </div>
            <button
              type="button"
              onClick={() => logoutCloud()}
              className="p-1.5 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 text-rose-300 transition-colors"
              title="Bulut Oturumunu Kapat"
            >
              <LogOut className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {authError && (
          <div className="p-3 rounded-xl bg-rose-500/15 border border-rose-500/30 text-xs text-rose-200 mb-4">
            {authError}
          </div>
        )}

        <div className="space-y-3">
          <button
            type="button"
            onClick={handleGoogleLogin}
            disabled={googleBusy || busy}
            className="w-full flex items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-blue-600 via-indigo-600 to-violet-600 hover:from-blue-500 hover:to-violet-500 px-4 py-3.5 font-bold text-white transition-all shadow-lg shadow-indigo-950/60 active:scale-[0.98] disabled:opacity-50"
          >
            <Cloud className="w-4 h-4" />
            <span>{googleBusy ? "Google ile bağlanılıyor…" : "Google ile Giriş Yap (Firebase)"}</span>
          </button>

          <button
            type="button"
            onClick={handleAdminLogin}
            disabled={busy || googleBusy}
            className="w-full flex items-center justify-center gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/15 hover:bg-emerald-500/25 px-4 py-3 font-semibold text-emerald-200 text-sm transition-all active:scale-[0.98] disabled:opacity-50"
          >
            <ShieldCheck className="w-4 h-4 text-emerald-400" />
            <span>{busy ? "Giriş yapılıyor…" : "Yerel Konsol Oturumu ile Devam Et"}</span>
            {!busy && <ArrowRight className="w-4 h-4" />}
          </button>
        </div>

        <div className="mt-6 pt-5 border-t border-white/5 flex items-center justify-between text-xs text-slate-500">
          <button
            type="button"
            onClick={() => onNavigate("/")}
            className="hover:text-slate-300 transition-colors"
          >
            ← Ana Sayfaya Dön
          </button>
          <span className="flex items-center gap-1 text-emerald-400/80">
            <CheckCircle2 className="w-3.5 h-3.5" /> Hazır
          </span>
        </div>
      </div>
    </main>
  );
}
