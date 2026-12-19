export const SPARK_HISTORY_KEY = 'sparkNavigationV1';
export type RouteContext = { minute?: string; meeting?: string; mtab?: string };
export type SparkEntry<P extends string> = {
  flow: string; user: string; position: number; page: P;
  context: RouteContext; kind: 'page' | 'boundary' | 'overlay'; overlay?: string;
};

const contextKeys = ['minute', 'meeting', 'mtab'] as const;

export function readRouteContext(href: string, page: string): RouteContext {
  const params = new URL(href).searchParams;
  const keys = page === 'minutes-detail' ? ['minute', 'mtab'] as const
    : page === 'minutes-edit' ? ['minute'] as const
    : page === 'minutes-new' ? ['meeting'] as const : [];
  const ctx: RouteContext = {};
  for (const key of keys) {
    const value = params.get(key);
    if (value) ctx[key] = value;
  }
  return ctx;
}

export function routeUrl(href: string, context: RouteContext, page: string): string {
  const url = new URL(href);
  url.searchParams.delete('mpage');
  if (page !== 'minutes-detail') url.searchParams.delete('print');
  if (url.pathname === '/admin' || url.pathname.startsWith('/admin/')) url.pathname = '/';
  for (const key of contextKeys) {
    url.searchParams.delete(key);
    if (context[key]) url.searchParams.set(key, context[key]);
  }
  return url.href;
}

export function stateWithEntry<P extends string>(state: unknown, entry: SparkEntry<P>) {
  return { ...(state && typeof state === 'object' ? state : {}), [SPARK_HISTORY_KEY]: entry };
}

export function readSparkEntry<P extends string>(state: unknown, pages: ReadonlySet<P>, user: string): SparkEntry<P> | null {
  if (!state || typeof state !== 'object') return null;
  const e = (state as Record<string, unknown>)[SPARK_HISTORY_KEY] as SparkEntry<P> | undefined;
  if (!e || e.user !== user || !pages.has(e.page) || typeof e.flow !== 'string'
    || !Number.isSafeInteger(e.position) || e.position < 0
    || !['page', 'boundary', 'overlay'].includes(e.kind)
    || !e.context || typeof e.context !== 'object'
    || contextKeys.some(key => e.context[key] !== undefined && typeof e.context[key] !== 'string')
    || (e.kind === 'overlay' && typeof e.overlay !== 'string')) return null;
  return e;
}

export function sameRoute<P extends string>(first: SparkEntry<P>, second: SparkEntry<P>): boolean {
  return first.page === second.page && contextKeys.every(key => first.context[key] === second.context[key]);
}
