import React from "react";
import { AlertTriangle, ExternalLink, RotateCcw } from "lucide-react";
import firebaseConfig from "../../firebase-applet-config.json";

interface Props {
  children: React.ReactNode;
}

interface State {
  hasError: boolean;
  message: string;
  isQuotaError: boolean;
  isPermissionError: boolean;
  isModuleLoadError: boolean;
}

export class ErrorBoundary extends React.Component<Props, State> {
  constructor(props: Props) {
    super(props);
    this.state = {
      hasError: false,
      message: "",
      isQuotaError: false,
      isPermissionError: false,
      isModuleLoadError: false,
    };
  }

  static getDerivedStateFromError(error: Error): State {
    const raw = error?.message || "Beklenmeyen bir hata oluştu.";
    let displayMessage = raw;
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed.error === "string") {
        displayMessage = parsed.error;
      }
    } catch {
      // plain string error
    }
    const lower = displayMessage.toLowerCase();
    return {
      hasError: true,
      message: displayMessage,
      isQuotaError:
        lower.includes("quota exceeded") ||
        lower.includes("resource-exhausted") ||
        lower.includes("resource_exhausted"),
      isPermissionError:
        lower.includes("permission-denied") ||
        lower.includes("missing or insufficient permissions"),
      isModuleLoadError:
        lower.includes("dynamically imported module") ||
        lower.includes("loading chunk") ||
        lower.includes("chunkloaderror") ||
        lower.includes("rate exceeded"),
    };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    console.error("ErrorBoundary caught error:", error, info);
  }

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    const consoleDbUrl = `https://console.firebase.google.com/project/${firebaseConfig.projectId}/firestore`;

    return (
      <div className="min-h-screen bg-transparent text-slate-100 flex items-center justify-center p-6">
        <div className="w-full max-w-lg rounded-2xl border border-rose-500/30 bg-black/78 backdrop-blur-2xl p-7 shadow-2xl">
          <div className="flex items-center gap-3 mb-4">
            <div className="p-2.5 rounded-xl bg-rose-500/15 border border-rose-500/30 text-rose-400">
              <AlertTriangle className="w-6 h-6" />
            </div>
            <div>
              <h1 className="text-lg font-bold text-white">
                {this.state.isQuotaError
                  ? "Firestore Kotası Aşıldı"
                  : this.state.isPermissionError
                  ? "Bulut Erişim İzni Gerekli"
                  : this.state.isModuleLoadError
                  ? "Modül Bağlantısı Yenileniyor"
                  : "Uygulama Hatası Oluştu"}
              </h1>
              <p className="text-xs text-slate-400">Core Stream Engine · Güvenlik ve Kararlılık Koruması</p>
            </div>
          </div>

          <p className="text-sm text-slate-300 leading-relaxed mb-4">
            {this.state.isQuotaError
              ? "Günlük ücretsiz Firestore okuma/yazma kotanız doldu. Devam etmek için Firebase projenizin faturalandırma ayarlarını yükseltebilir veya yarın kotanın sıfırlanmasını bekleyebilirsiniz."
              : this.state.isPermissionError
              ? "Bu bulut işlemi için doğrulanmış Google oturumu veya yönetici yetkisi gerekiyor."
              : this.state.isModuleLoadError
              ? "Sunucu kısa süreli güncellendiği veya ağ bağlantısı kesildiği için modül yüklenemedi. Sayfayı yenileyerek kaldığınız yerden devam edebilirsiniz."
              : "Beklenmedik bir çalışma hatası yakalandı."}
          </p>

          <div className="rounded-xl border border-white/10 bg-black/40 p-3 text-xs font-mono text-rose-300/90 break-words mb-5">
            {this.state.message}
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={() => {
                this.setState({ hasError: false, message: "", isQuotaError: false, isPermissionError: false });
                window.location.reload();
              }}
              className="inline-flex items-center gap-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 px-4 py-2.5 text-xs font-bold text-white transition-colors"
            >
              <RotateCcw className="w-4 h-4" />
              Sayfayı Yenile
            </button>

            {this.state.isQuotaError && (
              <>
                <a
                  href="https://firebase.google.com/pricing#cloud-firestore"
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1.5 rounded-xl border border-amber-400/30 bg-amber-500/15 hover:bg-amber-500/25 px-3.5 py-2.5 text-xs font-semibold text-amber-200 transition-colors"
                >
                  <span>Firestore Fiyatlandırma</span>
                  <ExternalLink className="w-3.5 h-3.5" />
                </a>
                <a
                  href={consoleDbUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1.5 rounded-xl border border-indigo-400/30 bg-indigo-500/15 hover:bg-indigo-500/25 px-3.5 py-2.5 text-xs font-semibold text-indigo-200 transition-colors"
                >
                  <span>Firebase Veritabanı</span>
                  <ExternalLink className="w-3.5 h-3.5" />
                </a>
              </>
            )}
          </div>
        </div>
      </div>
    );
  }
}
