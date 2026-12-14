import { privateHeaders } from './orders.mjs';

export { ConfereOrders } from './orders.mjs';

const project = 'https://raw.githubusercontent.com/EVELYN-MENEGATTE/confere/';
const cdn = 'https://cdn.jsdelivr.net/npm/';
const projectFiles = new Map([
  ['/', ['web/index.html', 'text/html; charset=utf-8']],
  ['/app.js', ['web/app.js', 'text/javascript; charset=utf-8']],
  ['/styles.css', ['web/styles.css', 'text/css; charset=utf-8']],
  ['/caixas.jpg', ['web/caixas.jpg', 'image/jpeg']],
  ['/icon.svg', ['web/icon.svg', 'image/svg+xml']],
  ['/manifest.webmanifest', ['web/manifest.webmanifest', 'application/manifest+json']],
  ['/smoke-alarm-beep.mp3', ['web/smoke-alarm-beep.mp3', 'audio/mpeg']],
  ['/assets/portable.mjs', ['web/portable.mjs', 'text/javascript; charset=utf-8']],
  ['/assets/photo.mjs', ['web/photo.mjs', 'text/javascript; charset=utf-8']],
  ['/assets/vendor/exifr-7.1.3.mjs', ['web/vendor/exifr-7.1.3.mjs', 'text/javascript; charset=utf-8']],
  ['/assets/label.mjs', ['server/label.mjs', 'text/javascript; charset=utf-8']],
  ['/assets/ocr-layout.mjs', ['server/ocr-layout.mjs', 'text/javascript; charset=utf-8']],
  ['/assets/por.traineddata', ['server/tessdata/por.traineddata', 'application/octet-stream']],
]);
const vendor = new Map([
  ['/assets/tesseract.js', ['tesseract.js@6.0.1/dist/tesseract.min.js', 'text/javascript; charset=utf-8']],
  ['/assets/tesseract-worker.js', ['tesseract.js@6.0.1/dist/worker.min.js', 'text/javascript; charset=utf-8']],
  ['/assets/tesseract-core-simd-lstm.wasm.js', ['tesseract.js-core@6.0.0/tesseract-core-simd-lstm.wasm.js', 'text/javascript; charset=utf-8']],
  ['/assets/tesseract-core-lstm.wasm.js', ['tesseract.js-core@6.0.0/tesseract-core-lstm.wasm.js', 'text/javascript; charset=utf-8']],
  ['/assets/zxing.js', ['zxing-wasm@2.2.1/dist/iife/reader/index.js', 'text/javascript; charset=utf-8']],
  ['/assets/zxing_reader.wasm', ['zxing-wasm@2.2.1/dist/reader/zxing_reader.wasm', 'application/wasm']],
  ['/assets/pdf-lib.js', ['pdf-lib@1.17.1/dist/pdf-lib.min.js', 'text/javascript; charset=utf-8']],
  ['/assets/mediabunny.mjs', ['mediabunny@1.24.0/dist/bundles/mediabunny.min.mjs', 'text/javascript; charset=utf-8']],
]);
const csp = "default-src 'self'; img-src 'self' blob: data:; media-src 'self' blob:; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; worker-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname === '/index.html' ? '/' : url.pathname;
    if (path.startsWith('/api/')) return env.ORDERS.getByName('confere').fetch(request);
    const local = projectFiles.get(path);
    const entry = local || vendor.get(path);
    if (!entry || !['GET', 'HEAD'].includes(request.method)) {
      return new Response('Página não encontrada.', { status: 404, headers: privateHeaders });
    }
    const [file, mime] = entry;
    const origin = (local ? project + env.CONFERE_REVISION + '/' : cdn) + file;
    const key = new URL(path, url.origin);
    key.searchParams.set('_confere_version', local ? env.CONFERE_REVISION : file);
    const cache = caches.default;
    try {
      let asset = await cache.match(key.href);
      if (!asset) {
        const upstream = await fetch(origin, { redirect: 'manual' });
        if (!upstream.ok) return new Response('Recurso indisponível. Tente novamente.', { status: 502, headers: privateHeaders });
        const headers = new Headers({
          ...privateHeaders, 'content-type': mime, 'content-security-policy': csp,
          'cache-control': 'public, max-age=86400',
        });
        asset = new Response(upstream.body, { headers });
        ctx.waitUntil(cache.put(key.href, asset.clone()).catch(() => {}));
      }
      const headers = new Headers(asset.headers);
      headers.set('cache-control', path.startsWith('/assets/') ? 'public, max-age=3600' : 'public, max-age=0, must-revalidate');
      return new Response(request.method === 'HEAD' ? null : asset.body, { headers });
    } catch (error) {
      console.error('confere asset', path, error.message?.slice(0, 160));
      return new Response('Recurso indisponível. Tente novamente.', { status: 502, headers: privateHeaders });
    }
  }
};
