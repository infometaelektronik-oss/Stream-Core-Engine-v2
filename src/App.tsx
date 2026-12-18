import React, { Suspense, useEffect, useState } from "react";
import { LandingPage } from "./components/LandingPage";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { FirebaseProvider } from "./components/FirebaseProvider";
import { lazyWithRetry } from "./lib/lazy-with-retry";

const ConsolePage = lazyWithRetry(() =>
  import("./components/ConsolePage").then((m) => ({ default: m.ConsolePage }))
);
const AuthPage = lazyWithRetry(() =>
  import("./components/AuthPage").then((m) => ({ default: m.AuthPage }))
);
const BrowsePage = lazyWithRetry(() => import("./app/browse/page"));

function RouteFallback() {
  return (
    <div className="min-h-screen bg-transparent flex items-center justify-center text-xs font-mono text-indigo-300">
      Yükleniyor…
    </div>
  );
}

function AppRouter() {
  const [currentPath, setCurrentPath] = useState<string>(() => {
    return window.location.pathname || "/";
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
      <Suspense fallback={<RouteFallback />}>
        <ConsolePage
          onNavigate={navigate}
          onLogout={() => setIsAdminLoggedIn(false)}
        />
      </Suspense>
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

  return <LandingPage onNavigate={navigate} />;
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

