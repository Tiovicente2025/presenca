import { carregar, analisar } from './motor.js';

const pronto = carregar();
pronto.then(() => postMessage({ pronto: true }), (e) => postMessage({ falha: String(e?.message || e) }));

onmessage = async ({ data: { id, img, opcoes } }) => {
  try {
    await pronto;
    postMessage({ id, faces: await analisar(img, opcoes) });
  } catch (e) {
    postMessage({ id, erro: String(e?.message || e) });
  }
};
