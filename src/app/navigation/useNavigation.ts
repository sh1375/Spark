import { useState, useEffect, useCallback, useRef } from 'react';
import toast from 'react-hot-toast';
import { navigationScope } from '../../lib/sessionBoundary';
import type { UserPreferences } from '../../features/user-preferences';
import {
  type SparkEntry, readRouteContext, readSparkEntry, routeUrl, sameRoute, stateWithEntry,
} from './historyState';
import {
  canDismissHistoryOverlay, confirmDiscardRouteDraft, dismissHistoryOverlay, isHistoryOverlayOpen,
  MINUTES_TAB_CHANGED, OVERLAY_CLOSED, OVERLAY_OPENED,
} from './navigationGuards';

export type PageId =
  | 'management-dashboard'
  | 'meetings' | 'create-meeting' | 'tasks' | 'reports' | 'notes'
  | 'profile' | 'contacts' | 'contacts_email' | 'calendar' | 'tutorial'
  | 'admin' | 'chat' | 'video-conference' | 'portal-config' | 'spark'
  | 'groups' | 'channels'
  | 'minutes' | 'minutes-new' | 'minutes-edit' | 'minutes-detail'
  | 'minutes-approvals' | 'minutes-my-decisions' | 'minutes-followup'
  | 'minutes-report' | 'minutes-reports' | 'minutes-dashboard' | 'minutes-hub';

const pages = new Set<PageId>([
  'management-dashboard', 'meetings', 'create-meeting', 'tasks', 'reports', 'notes',
  'profile', 'contacts', 'contacts_email', 'calendar', 'tutorial', 'admin', 'chat',
  'video-conference', 'portal-config', 'spark', 'groups', 'channels', 'minutes',
  'minutes-new', 'minutes-edit', 'minutes-detail', 'minutes-approvals',
  'minutes-my-decisions', 'minutes-followup', 'minutes-report', 'minutes-reports',
  'minutes-dashboard', 'minutes-hub',
]);

function syncMinute(entry: SparkEntry<PageId>) {
  if (entry.context.minute) sessionStorage.setItem('selectedMinuteId', entry.context.minute);
  else sessionStorage.removeItem('selectedMinuteId');
}

/** Keep transient UI and application routes in browser history without using
 * legacy mpage URLs or treating a return to a named page as a sign-out. */
export function useNavigation(
  isAuthenticated: boolean,
  prefsLoading: boolean,
  defaultLandingPage: UserPreferences['default_landing_page'],
  identity: string,
) {
  // History stores an opaque per-session scope, not the authenticated user ID.
  const user = identity ? navigationScope() : '';
  const [route, setRoute] = useState<{ page: PageId; key: string }>({ page: 'calendar', key: 'initial' });
  const current = useRef<SparkEntry<PageId> | null>(null);
  const restoring = useRef(false);

  const show = useCallback((e: SparkEntry<PageId>) => {
    syncMinute(e);
    // A detail-to-detail transition must reload the actual record.
    setRoute({ page: e.page, key: [e.page, e.context.minute, e.context.meeting].join(':') });
  }, []);

  useEffect(() => {
    if (!isAuthenticated || prefsLoading || current.current?.user === user) return;
    const href = window.location.href;
    const mobile = window.matchMedia('(pointer: coarse), (max-width: 767px)').matches;
    const landing = pages.has(defaultLandingPage as PageId) ? defaultLandingPage as PageId : 'calendar';
    const old = readSparkEntry(window.history.state, pages, user);
    if (old) {
      const entry = { ...old, kind: 'page' as const, overlay: undefined };
      window.history.replaceState(stateWithEntry(window.history.state, entry), '', routeUrl(href, entry.context, entry.page));
      current.current = entry;
      show(entry);
      return;
    }
    const query = new URL(href).searchParams;
    const deepLink: PageId | null = query.has('minute')
      ? (query.get('mpage') === 'minutes-edit' ? 'minutes-edit' : 'minutes-detail')
      : query.has('meeting') && query.get('mpage') === 'minutes-new' ? 'minutes-new' : null;
    const base: SparkEntry<PageId> = {
      flow: typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : String(Date.now()),
      user, position: 0, page: landing, context: {}, kind: mobile ? 'boundary' : 'page',
    };
    const initialUrl = routeUrl(href, {}, landing);
    // Leave the legacy /admin path for the separate permission guard.
    const initialPath = window.location.pathname.startsWith('/admin') ? href : initialUrl;
    window.history.replaceState(stateWithEntry(window.history.state, base), '', initialPath);
    let entry = base;
    if (mobile) {
      entry = { ...base, position: 1, kind: 'page' };
      window.history.pushState(stateWithEntry(null, entry), '', initialPath);
    }
    if (deepLink) {
      entry = { ...entry, position: entry.position + 1, page: deepLink, context: readRouteContext(href, deepLink) };
      window.history.pushState(stateWithEntry(null, entry), '', routeUrl(href, entry.context, entry.page));
    }
    current.current = entry;
    show(entry);
  }, [defaultLandingPage, isAuthenticated, prefsLoading, show, user]);

  const navigate = useCallback((page: PageId) => {
    const source = current.current;
    if (!source) return;
    const href = window.location.href;
    const next = {
      ...source, page, kind: 'page' as const, overlay: undefined,
      position: source.position + (source.kind === 'overlay' ? 0 : 1),
      context: readRouteContext(href, page),
    };
    const previous = new URL(routeUrl(href, source.context, source.page));
    previous.searchParams.delete('print');
    const previousUrl = previous.href;
    const targetUrl = routeUrl(href, next.context, page);
    if (sameRoute(source, next) && source.kind === 'overlay') {
      if (source.overlay && canDismissHistoryOverlay(source.overlay)) dismissHistoryOverlay(source.overlay);
      return;
    }
    if (sameRoute(source, next)) {
      window.history.replaceState(stateWithEntry(window.history.state, source), '', targetUrl);
      return;
    }
    if (!sameRoute(source, next) && !confirmDiscardRouteDraft()) {
      window.history.replaceState(stateWithEntry(window.history.state, source), '', previousUrl);
      syncMinute(source);
      return;
    }
    if (source.kind === 'overlay') {
      window.history.replaceState(stateWithEntry(window.history.state, next), '', targetUrl);
      if (source.overlay) dismissHistoryOverlay(source.overlay);
    } else {
      window.history.replaceState(stateWithEntry(window.history.state, source), '', previousUrl);
      window.history.pushState(stateWithEntry(null, next), '', targetUrl);
    }
    current.current = next;
    show(next);
  }, [show]);

  useEffect(() => {
    const handlePop = (event: PopStateEvent) => {
      const source = current.current;
      let next = readSparkEntry(event.state, pages, user);
      if (!next || !source || next.flow !== source.flow) {
        if (source && event.state?.sparkNavigationV1) {
          window.history.replaceState(stateWithEntry(null, source), '', routeUrl(window.location.href, source.context, source.page));
          syncMinute(source);
        }
        return;
      }
      if (restoring.current) { restoring.current = false; return; }
      const leavingOverlay = source.kind === 'overlay' && source.overlay !== next.overlay;
      const allowed = leavingOverlay && sameRoute(source, next)
        ? canDismissHistoryOverlay(source.overlay)
        : sameRoute(source, next) || confirmDiscardRouteDraft();
      if (!allowed) {
        const delta = source.position - next.position;
        if (delta) {
          restoring.current = true;
          window.history.go(delta);
        }
        return;
      }
      if (source.kind === 'overlay' && source.overlay && source.overlay !== next.overlay) {
        dismissHistoryOverlay(source.overlay);
      }
      if (next.kind === 'boundary') {
        if (window.confirm('از صفحهٔ اسپارک خارج می‌شوید؟')) {
          current.current = next;
          window.history.back();
        } else {
          restoring.current = true;
          window.history.go(source.position - next.position);
        }
        return;
      }
      if (next.kind === 'overlay' && !isHistoryOverlayOpen(next.overlay)) {
        next = { ...next, kind: 'page', overlay: undefined };
        window.history.replaceState(stateWithEntry(window.history.state, next), '', window.location.href);
      }
      current.current = next;
      show(next);
      if (next.page === 'minutes-detail') window.dispatchEvent(new Event('spark:minutes-tab-restored'));
    };
    const open = (event: Event) => {
      const source = current.current;
      if (!source) return;
      const next = { ...source, position: source.position + 1, kind: 'overlay' as const, overlay: (event as CustomEvent<string>).detail };
      current.current = next;
      window.history.pushState(stateWithEntry(null, next), '', window.location.href);
    };
    const close = (event: Event) => {
      const source = current.current;
      if (!source || source.kind !== 'overlay' || source.overlay !== (event as CustomEvent<string>).detail) return;
      queueMicrotask(() => {
        const actual = readSparkEntry(window.history.state, pages, user);
        if (current.current === source && actual?.overlay === source.overlay) window.history.back();
      });
    };
    const tabChanged = () => {
      const source = current.current;
      if (!source || source.page !== 'minutes-detail') return;
      const href = window.location.href;
      const entry = { ...source, position: source.position + 1, context: readRouteContext(href, source.page) };
      if (source.kind === 'overlay' || sameRoute(source, entry)) return;
      window.history.replaceState(stateWithEntry(window.history.state, source), '', routeUrl(href, source.context, source.page));
      window.history.pushState(stateWithEntry(null, entry), '', href);
      current.current = entry;
    };
    window.addEventListener('popstate', handlePop);
    window.addEventListener(OVERLAY_OPENED, open);
    window.addEventListener(OVERLAY_CLOSED, close);
    window.addEventListener(MINUTES_TAB_CHANGED, tabChanged);
    return () => {
      window.removeEventListener('popstate', handlePop);
      window.removeEventListener(OVERLAY_OPENED, open);
      window.removeEventListener(OVERLAY_CLOSED, close);
      window.removeEventListener(MINUTES_TAB_CHANGED, tabChanged);
    };
  }, [show, user]);

  return { activePage: route.page, navigationKey: route.key, navigate };
}

export function useAdminPathGuard(
  isAuthenticated: boolean,
  hasConfigAccess: boolean,
  navigate: (page: PageId) => void,
) {
  useEffect(() => {
    if (!isAuthenticated || !/^\/admin(?:\/|$)/.test(window.location.pathname)) return;
    if (hasConfigAccess) {
      navigate('portal-config');
      return;
    }
    window.history.replaceState(window.history.state, '', routeUrl(window.location.href, {}, 'calendar'));
    toast.error('شما دسترسی به پیکربندی ندارید');
  }, [hasConfigAccess, isAuthenticated, navigate]);
}
