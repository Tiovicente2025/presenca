// Guarda o app no aparelho para abrir sem internet. Mude VERSAO ao trocar modelos ou lib.
const VERSAO = 'presenca-3';
const FIXOS = ['lib/ort.wasm.min.mjs', 'lib/ort-wasm-simd-threaded.mjs', 'lib/ort-wasm-simd-threaded.wasm',
  'modelos/yunet.onnx', 'modelos/sface.onnx', 'modelos/minifasnet.onnx'];
const APP = ['./', 'index.html', 'estilo.css', 'app.js', 'banco.js', 'presenca.js', 'motor.js', 'motor-worker.js',
  'veiculos.js', 'veiculo-motor.js', 'veiculo-worker.js',
  'manifest.webmanifest', 'icones/192.png', 'icones/512.png', 'icones/mascara.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSAO).then((c) => c.addAll([...APP, ...FIXOS])).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k.startsWith('presenca-') && k !== VERSAO).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  e.respondWith((async () => {
    const c = await caches.open(VERSAO), guardado = await c.match(e.request, { ignoreSearch: true });
    if (guardado && /\/(lib|modelos)\//.test(url.pathname)) return guardado;
    try {
      const r = await fetch(e.request);
      if (r.ok && guardado) await c.put(e.request, r.clone());
      return r;
    } catch (erro) {
      if (guardado) return guardado;
      throw erro;
    }
  })());
});
