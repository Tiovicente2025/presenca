import { carregar, analisar, placas } from './veiculo-motor.js';

let pronto;
onmessage = async ({ data: { id, img, cache, base, modo } }) => {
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
    postMessage({ id, veiculos: !img ? null : modo === 'placas' ? await placas(img) : await analisar(img) });
  } catch (e) {
    postMessage({ id, erro: String(e?.message || e) });
  }
};
