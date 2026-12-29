import { nativeCodeConfig,nativePasswordCodeEnabled } from './features/auth/services/nativePasswordCode';
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import type { PublicAuthBootstrapPromise } from './components/AuthPage';
import SparkLoader from './components/ui/SparkLoader';
import { isKnownSparkPath } from './app/navigation/rootPath';
import { SESSION_ENDING_EVENT, purgeBrowserSession } from './lib/sessionBoundary';

const NativePasswordOriginPage=lazy(()=>import('./features/auth/components/NativePasswordCodePages').then(m=>({default:m.NativePasswordOriginPage})));
const NativeAccountPage=lazy(()=>import('./features/auth/components/NativeAccountPage'));
const NativePasswordCallbackPage=lazy(()=>import('./features/auth/components/NativePasswordCodePages').then(m=>({default:m.NativePasswordCallbackPage})));
const BankSsoCallbackPage=lazy(()=>import('./features/auth/components/BankSsoCallbackPage'));
const HealthCheck = lazy(() => import('./HealthCheck'));
const PublicAuthRoot = lazy(() => import('./PublicAuthRoot'));
const AuthenticatedRoot = lazy(() => import('./AuthenticatedRoot'));
const NotFoundPage = lazy(() => import('./features/not-found/pages/NotFoundPage'));

type RootAuthState = 'checking' | 'public' | 'authenticated' | 'ending';

function StandardApplication() {
  const [authState, setAuthState] = useState<RootAuthState>('checking');
  const publicAuthBootstrapRef = useRef<PublicAuthBootstrapPromise | null>(null);

  useEffect(() => {
    let active = true;
    let unsubscribe: (() => void) | null = null;
    const ending = () => { if (active) setAuthState('ending'); };
    window.addEventListener(SESSION_ENDING_EVENT, ending);

    // Keep the Supabase SDK out of the initial application entry. The branded
    // loader can paint first on slower mobile CPUs while the auth client loads
    // in parallel, after which the existing session flow continues unchanged.
    void import('./lib/supabase')
      .then(({ supabase, isSparkSessionEnding }) => {
        if (!active) return;

        const showPublicAuth = () => {
          if (!active) return;
          if (isSparkSessionEnding()) { ending(); return; }

          if (!publicAuthBootstrapRef.current) {
            // Start the public configuration requests before AuthPage mounts.
            // PublicAuthRoot is also prefetched in parallel so neither request
            // waits for the lazy component waterfall seen in mobile Lighthouse.
            publicAuthBootstrapRef.current = Promise.all([
              supabase.rpc('get_public_auth_config'),
              supabase.rpc('get_public_login_methods'),
            ]);
            void import('./PublicAuthRoot').catch(() => { /* The rendered lazy route reports load failures. */ });
          }

          setAuthState('public');
        };

        const showAuthenticated = () => {
          if (isSparkSessionEnding()) { ending(); return; }
          publicAuthBootstrapRef.current = null;
          if (active) setAuthState('authenticated');
        };

        const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, session) => {
          if (!active) return;
          if (session) showAuthenticated();
          else showPublicAuth();
        });
        unsubscribe = () => subscription.unsubscribe();

        return supabase.auth.getSession()
          .then(({ data: { session } }) => {
            if (!active) return;
            if (session) showAuthenticated();
            else showPublicAuth();
          });
      })
      .catch(() => {
        if (active) setAuthState(old => old === 'ending' ? old : 'public');
      });

    return () => {
      active = false;
      unsubscribe?.();
      window.removeEventListener(SESSION_ENDING_EVENT, ending);
    };
  }, []);

  useEffect(() => {
    const hideSnapshot = (event: PageTransitionEvent) => {
      if (event.persisted) document.documentElement.style.visibility = 'hidden';
    };
    const revalidateSnapshot = (event: PageTransitionEvent) => {
      if (event.persisted) {
        document.documentElement.style.visibility = 'hidden';
        window.location.reload();
      }
    };
    window.addEventListener('pagehide', hideSnapshot);
    window.addEventListener('pageshow', revalidateSnapshot);
    return () => {
      window.removeEventListener('pagehide', hideSnapshot);
      window.removeEventListener('pageshow', revalidateSnapshot);
    };
  }, []);

  useEffect(() => {
    if (authState !== 'public') return;
    const cleanOldHistory = () => {
      if (window.history.state?.sparkNavigationV1) purgeBrowserSession(false, true);
    };
    window.addEventListener('popstate', cleanOldHistory);
    return () => window.removeEventListener('popstate', cleanOldHistory);
  }, [authState]);

  if (authState === 'ending') return <SparkLoader message="در حال خروج امن..." />;

  if (authState === 'checking') {
    return <SparkLoader message="در حال بررسی نشست..." />;
  }

  if (authState === 'public') {
    return (
      <Suspense fallback={<SparkLoader message="در حال بارگذاری صفحه ورود..." />}>
        <PublicAuthRoot
          onSessionEstablished={() => setAuthState(old => old === 'ending' ? old : 'authenticated')}
          initialAuthBootstrap={publicAuthBootstrapRef.current}
        />
      </Suspense>
    );
  }

  return (
    <Suspense fallback={<SparkLoader message="در حال بارگذاری سامانه..." />}>
      <AuthenticatedRoot />
    </Suspense>
  );
}

// ASVS v5.0.0 V3.7.5: authenticated routes require a secure browser
// context and native cryptographic primitives used by the login flows.
// The public health page remains available to operators for diagnosis.
function BrowserSecurityNotice() {
  return (
    <main dir="rtl" className="min-h-screen flex items-center justify-center bg-background p-6 text-foreground">
      <section role="alert" className="max-w-md rounded-xl border bg-card p-6 text-center shadow">
        <h1 className="text-xl font-semibold">مرورگر یا اتصال امن پشتیبانی نمی‌شود</h1>
        <p className="mt-4 text-sm text-muted-foreground">
          برای محافظت از حساب کاربری، ورود به سامانه در این شرایط امکان‌پذیر نیست.
          لطفاً از نسخه به‌روز مرورگر و نشانی امن HTTPS مورد تأیید سازمان استفاده کنید.
        </p>
      </section>
    </main>
  );
}

function supportsRequiredBrowserSecurity(): boolean {
  return window.isSecureContext === true
    && typeof globalThis.crypto?.getRandomValues === 'function'
    && typeof globalThis.crypto?.subtle?.digest === 'function'
    && typeof globalThis.TextEncoder === 'function'
    && typeof globalThis.fetch === 'function';
}

function RootApp() {
  if (window.location.pathname.replace(/\/+$/, '') === '/healthcheck') {
    return <Suspense fallback={<SparkLoader message="بررسی سلامت سامانه..." />}><HealthCheck /></Suspense>;
  }
  if (!supportsRequiredBrowserSecurity()) return <BrowserSecurityNotice />;
  const native=nativePasswordCodeEnabled?nativeCodeConfig():null;
  // The Auth origin is exclusively the credential UI; never mount app SDK/session UI there.
  if(native&&window.location.origin===native.authOrigin)return <Suspense fallback={<SparkLoader message="در حال بارگذاری صفحه ورود..."/>}>{window.location.pathname==='/register'?<NativeAccountPage mode="register"/>:window.location.pathname==='/forgot-password'?<NativeAccountPage mode="reset"/>:<NativePasswordOriginPage/>}</Suspense>;
  if(native&&window.location.origin===native.appOrigin&&window.location.pathname==='/auth/sso-callback')return <Suspense fallback={<SparkLoader message="در حال بررسی ورود سازمانی..."/>}><BankSsoCallbackPage/></Suspense>;
  if(native&&window.location.origin===native.appOrigin&&window.location.pathname==='/auth/callback')return <Suspense fallback={<SparkLoader message="در حال بررسی ورود..."/>}><NativePasswordCallbackPage/></Suspense>;
  if (!isKnownSparkPath(window.location.pathname)) {
    return (
      <Suspense fallback={<SparkLoader message="در حال بارگذاری صفحه..." />}>
        <NotFoundPage />
      </Suspense>
    );
  }

  return <StandardApplication />;
}

export default RootApp;
