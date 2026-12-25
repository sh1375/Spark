import { parseAbsoluteWebUrl } from './safeNavigationUrl';
const publicBucketPath = '/storage/v1/object/public/portal-assets/';

// Stored portal asset values are not trusted as executable URL schemes.
// Keep legacy public Supabase asset paths portable across installations.
export function portalAssetUrl(value: unknown, base = typeof window !== 'undefined' ? window.location.origin : 'https://spark.invalid'): string | null {
  if (typeof value !== 'string' || !value || /[\u0000-\u0020\u007f\\]/.test(value) || value.startsWith('//')) return null;
  try {
    const origin = new URL(base);
    // Relative local paths are required by online and air-gapped installs.
    if (!/^[a-z][a-z0-9+.-]*:/i.test(value)) {
      const url = new URL(value, origin);
      return url.origin === origin.origin && !url.username && !url.password ? url.pathname + url.search + url.hash : null;
    }
    const url = parseAbsoluteWebUrl(value, true);
    if (!url) return null;
    if (url.protocol === 'http:' && url.origin !== origin.origin) return null;
    if (url.protocol === 'https:' && url.hostname.endsWith('.supabase.co') && url.pathname.startsWith(publicBucketPath)) {
      return url.pathname;
    }
    if (url.origin === origin.origin) return url.pathname + url.search + url.hash;
    return url.href;
  } catch {
    return null;
  }
}
