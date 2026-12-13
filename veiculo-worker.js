import { carregar, analisar } from './veiculo-motor.js';

let pronto;
onmessage = async ({ data: { id, img, cache, base } }) => {
  try {
    pronto ??= (async () => {
      const c = await caches.open(cache);
      await carregar(async (n) => {
        const r = await c.match(new URL(n, base).href);
        if (!r) throw new Error('arquivos incompletos; baixe o leitor de novo');
        return r.arrayBuffer();
      });
    })();
    await pronto;
    postMessage({ id, veiculos: img ? await analisar(img) : null });
  } catch (e) {
    postMessage({ id, erro: String(e?.message || e) });
  }
};
