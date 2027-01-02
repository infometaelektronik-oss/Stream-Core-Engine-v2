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
    const p = window.location.pathname || "/";
    if (p === "/console" || p === "/console/") {
      window.history.replaceState({}, "", "/");
      return "/";
    }
    return p;
  });
  const [isAdminLoggedIn, setIsAdminLoggedIn] = useState<boolean>(() => {
    return true;
  });

  useEffect(() => {
    const onPopState = () => {
      const p = window.location.pathname || "/";
      if (p === "/console" || p === "/console/") {
        window.history.replaceState({}, "", "/");
        setCurrentPath("/");
        return;
      }
      setCurrentPath(p);
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  const navigate = (path: string) => {
    const nextPath = path === "/console" || path === "/console/" ? "/" : path;
    window.history.pushState({}, "", nextPath);
    setCurrentPath(nextPath);
    window.scrollTo(0, 0);
  };

  if (currentPath === "/browse") {
    return (
      <Suspense fallback={<RouteFallback />}>
        <BrowsePage />
      </Suspense>
    );
  }

  if (currentPath === "/landing") {
    return <LandingPage onNavigate={navigate} />;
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

export default function App() {
  return (
    <ErrorBoundary>
      <FirebaseProvider>
        <AppRouter />
      </FirebaseProvider>
    </ErrorBoundary>
  );
}

