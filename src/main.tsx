import './lib/browserCryptoCompat';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import { detectMobileNavigation } from './app/layout/hooks/useMobileNavigation';
import { LoadErrorBoundary } from './components/ui/LoadErrorBoundary';
import './index.css';
import './responsive.css';
import './meeting-mobile-fixes.css';
import './spark-loader.css';
import './corporate-theme.css';
import './interaction-motion.css';
// Load the shared auth foundation up front so the public login page has the
// same cascade before the first login and after a logout. AuthenticatedApp also
// references this stylesheet, but Vite de-duplicates the module; the important
// part is that its position in the entry cascade is stable.
import './auth-modern.css';
// Public login styles are critical above-the-fold assets. Keep them in the
// entry CSS so the browser can discover them immediately while PublicAuthRoot
// itself remains lazy-loaded.
import './auth-login-v2.css';
import './auth-login-motion.css';
import './auth-placeholder-theme.css';

// Apply the persisted/system theme before React mounts so the branded loading
// screen never flashes in the wrong color scheme while ThemeProvider is lazy-loaded.
try {
  const savedTheme = localStorage.getItem('theme');
  const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
  const shouldUseDark = savedTheme === 'dark' || (!savedTheme && prefersDark);
  document.documentElement.classList.toggle('dark', shouldUseDark);
} catch {
  // Storage can be unavailable in hardened/private browser contexts. In that
  // case the application safely falls back to the light loader until mounted.
}

const syncNavigationTypography = () => {
  document.documentElement.dataset.sparkNavigation = detectMobileNavigation() ? 'mobile' : 'web';
};
syncNavigationTypography();
window.addEventListener('resize', syncNavigationTypography);
window.addEventListener('orientationchange', syncNavigationTypography);

// Last-resort browser diagnostics: use a finite event category, UTC time and
// an optional correlation reference. Never emit raw exceptions, component
// traces, URLs, request data, or rejection values into browser logs.
type BrowserFailureKind = 'REACT_CAUGHT' | 'REACT_UNCAUGHT' | 'REACT_RECOVERABLE' | 'WINDOW_ERROR' | 'UNHANDLED_REJECTION';
function reportBrowserFailure(event: BrowserFailureKind): void {
  try {
    const incidentId = typeof globalThis.crypto?.randomUUID === 'function' ? globalThis.crypto.randomUUID() : null;
    console.error(JSON.stringify({ timestamp: new Date().toISOString(), severity: 'error', component: 'spark-browser', event, incidentId }));
  } catch { /* Do not turn a diagnostic failure into a second application error. */ }
}
window.addEventListener('error', event => {
  reportBrowserFailure('WINDOW_ERROR');
  event.preventDefault();
});
window.addEventListener('unhandledrejection', event => {
  reportBrowserFailure('UNHANDLED_REJECTION');
  event.preventDefault();
});

createRoot(document.getElementById('root')!, {
  onCaughtError: () => reportBrowserFailure('REACT_CAUGHT'),
  onUncaughtError: () => reportBrowserFailure('REACT_UNCAUGHT'),
  onRecoverableError: () => reportBrowserFailure('REACT_RECOVERABLE'),
}).render(
  <StrictMode>
    <LoadErrorBoundary><App /></LoadErrorBoundary>
  </StrictMode>
);
