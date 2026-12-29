import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { readdirSync, mkdirSync, copyFileSync, statSync, existsSync } from 'fs';
import { join } from 'path';

// Production HTML entry points must load executable and style/font resources
// locally for Airgap compatibility. This build guard is not a replacement for CSP.
function requireLocalEntryAssets(): Plugin {
  const localOrigin = 'https://spark-build.invalid';
  const attribute = (tag: string, name: string) => {
    const match = new RegExp('(?:^|\\s)' + name + '\\s*=\\s*(?:"([^"]*)"|\\x27([^\\x27]*)\\x27|([^\\s>]+))', 'i').exec(tag);
    return match?.[1] ?? match?.[2] ?? match?.[3];
  };
  return {
    name: 'require-local-entry-assets',
    apply: 'build',
    transformIndexHtml: {
      order: 'post',
      handler(html) {
        for (const match of html.matchAll(/<(script|link)\b[^>]*>/gi)) {
          const tag = match[0];
          const isScript = match[1].toLowerCase() === 'script';
          const rel = (attribute(tag, 'rel') ?? '').toLowerCase().split(/\s+/);
          const kind = (attribute(tag, 'as') ?? '').toLowerCase();
          if (!isScript && !rel.includes('stylesheet') && !rel.includes('modulepreload') &&
            !(rel.includes('preload') && ['script', 'style', 'font'].includes(kind))) continue;
          const source = attribute(tag, isScript ? 'src' : 'href');
          if (!source) continue;
          const url = new URL(source.trim(), localOrigin + '/');
          if (url.origin !== localOrigin || /^[a-z][a-z0-9+.-]*:|^[/\\]{2}/i.test(source.trim())) {
            throw new Error('Production entry assets must be served from the application origin');
          }
        }
        return html;
      },
    },
  };
}

// Copies required public assets; a failed copy must fail the build.
function safeCopyPublicDir(): Plugin {
  let root = '';
  let isBuild = false;
  return {
    name: 'safe-copy-public-dir',
    configResolved(config) {
      root = config.root;
      isBuild = config.command === 'build';
    },
    closeBundle() {
      if (!isBuild) return;
      const publicDir = join(root, 'public');
      const distDir = join(root, 'dist');
      copyDirSafe(publicDir, distDir);

      // The login renders the Spark logo at about 70px. Reuse the existing
      // 192px branded PWA icon in production instead of shipping the 1024px
      // source PNG for the same small UI surface. The public URL stays stable.
      const compactLogo = join(publicDir, 'icons', 'icon-192x192.png');
      if (existsSync(compactLogo)) {
        copyFileSync(compactLogo, join(distDir, 'logo_spark.png'));
      }
    },
  };
}

function copyDirSafe(src: string, dest: string) {
  mkdirSync(dest, { recursive: true });
  for (const entry of readdirSync(src)) {
    const srcPath = join(src, entry);
    const destPath = join(dest, entry);
    if (statSync(srcPath).isDirectory()) {
      copyDirSafe(srcPath, destPath);
    } else {
      copyFileSync(srcPath, destPath);
    }
  }
}

export default defineConfig(({ command }) => ({
  plugins: [react(), safeCopyPublicDir(), requireLocalEntryAssets()],
  build: {
    // Disable Vite's built-in public dir copy; safeCopyPublicDir handles it
    // and propagates failures instead of publishing incomplete assets.
    copyPublicDir: false,
    // Explicitly disable sourcemaps in production. Without this, a future
    // accidental change to sourcemap: true would expose original source code.
    sourcemap: false,
  },
  optimizeDeps: {
    exclude: ['lucide-react'],
  },
  server: {
    port: 5173,
    host: true,
    open: true
  },
  preview: {
    port: 5173,
    host: true
  },
  define: {
    global: 'window',
    ...(command === 'build'
      ? {
          // Never bake an internal IP or a specific DNS name into production.
          // Every legacy VITE_SUPABASE_URL reference is compiled to the current
          // browser origin, so all Supabase HTTP/WebSocket traffic follows the
          // same reverse-proxy hostname that served Spark.
          'import.meta.env.VITE_SUPABASE_URL': 'window.location.origin',
        }
      : {}),
  }
}));
