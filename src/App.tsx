import React, { Suspense, lazy, useEffect, useState } from "react";
import { ConsolePage } from "./components/ConsolePage";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { FirebaseProvider } from "./components/FirebaseProvider";

const LandingPage = lazy(() =>
  import("./components/LandingPage").then((m) => ({ default: m.LandingPage }))
);
const AuthPage = lazy(() =>
  import("./components/AuthPage").then((m) => ({ default: m.AuthPage }))
);
const BrowsePage = lazy(() => import("./app/browse/page"));

function RouteFallback() {
  return (
    <div className="min-h-screen bg-transparent flex items-center justify-center text-xs font-mono text-indigo-300">
      Yükleniyor…
    </div>
  );
}

function AppRouter() {
  const [currentPath, setCurrentPath] = useState<string>(() => {
    const path = window.location.pathname || "/console";
    return path === "/" ? "/console" : path;
  });
  const [isAdminLoggedIn, setIsAdminLoggedIn] = useState<boolean>(() => {
    return true;
  });

  useEffect(() => {
    const onPopState = () => {
      setCurrentPath(window.location.pathname || "/");
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  const navigate = (path: string) => {
    window.history.pushState({}, "", path);
    setCurrentPath(path);
    window.scrollTo(0, 0);
  };

  if (currentPath === "/browse") {
    return (
      <Suspense fallback={<RouteFallback />}>
        <BrowsePage />
      </Suspense>
    );
  }

  if (currentPath === "/console") {
    if (!isAdminLoggedIn) {
      return (
        <Suspense fallback={<RouteFallback />}>
          <AuthPage
            onNavigate={navigate}
            onLoginSuccess={() => setIsAdminLoggedIn(true)}
          />
        </Suspense>
      );
    }
    return (
      <ConsolePage
        onNavigate={navigate}
        onLogout={() => setIsAdminLoggedIn(false)}
      />
    );
  }

  if (currentPath === "/auth") {
    return (
      <Suspense fallback={<RouteFallback />}>
        <AuthPage
          onNavigate={navigate}
          onLoginSuccess={() => setIsAdminLoggedIn(true)}
        />
      </Suspense>
    );
  }

  return (
    <Suspense fallback={<RouteFallback />}>
      <LandingPage onNavigate={navigate} />
    </Suspense>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <FirebaseProvider>
        <AppRouter />
      </FirebaseProvider>
    </ErrorBoundary>
  );
}

