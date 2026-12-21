// Motor de veiculos: acha o veiculo (YOLOX), acha e le a placa, e compara a imagem
// com descricoes de tipo, cor e marca (SigLIP). Mesmo metodo de veiculo.py.
import * as ort from './lib/ort.wasm.min.mjs';

ort.env.wasm.wasmPaths = new URL('./lib/', import.meta.url).href;
ort.env.wasm.numThreads = 1;
ort.env.logLevel = 'error';

export const CERTEZA_MARCA = 0.7;
const AREA_MIN = 0.06, ALFABETO = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ_';
const ANTIGA = /^[A-Z]{3}\d{4}$/, MERCOSUL = /^[A-Z]{3}\d[A-Z]\d{2}$/;
let det, plc, ocr, vis, textos, ler, completo;

const abrir = async (n) => ort.InferenceSession.create(new Uint8Array(await ler(`${n}.onnx`)), { executionProviders: ['wasm'], graphOptimizationLevel: 'all' });
// So as placas (leve, para a camera ao vivo); o resto abre quando precisar.
export async function carregar(leitor) {
  ler = leitor;
  plc = await abrir('placa'); ocr = await abrir('leitura');
}
function carregarTudo() {
  return completo ??= (async () => {
    det = await abrir('detector'); vis = await abrir('visao');
    const nomes = JSON.parse(new TextDecoder().decode(await ler('textos.json'))), v = new Float32Array(await ler('textos.bin'));
    textos = {};
    let i = 0;
    for (const [k, lista] of Object.entries(nomes)) textos[k] = lista.map((nome) => [nome, v.subarray(i * 768, ++i * 768)]);
  })();
}

// Recorta e redimensiona pela media da area (bilinear ao ampliar). Devolve RGB em 0..255.
function redimensionar({ data, width: W, height: H }, x1, y1, x2, y2, w, h) {
  const eixo = (a, b, n, lim) => Array.from({ length: n }, (_, i) => {
    const p = (b - a) / n, r = [];
    if (p <= 1) {
      const c = Math.max(a, Math.min(b - 1, a + (i + 0.5) * p - 0.5)), k = Math.floor(c), f = c - k;
      r.push([k, 1 - f]);
      if (f > 0) r.push([Math.min(k + 1, lim - 1), f]);
    } else {
      const ini = a + i * p, fim = ini + p;
      for (let k = Math.floor(ini); k < Math.min(lim, Math.ceil(fim - 1e-6)); k++) r.push([k, (Math.min(k + 1, fim) - Math.max(k, ini)) / p]);
    }
    return r;
  });
  const ex = eixo(x1, x2, w, W), ey = eixo(y1, y2, h, H), out = new Float32Array(w * h * 3);
  for (let y = 0, o = 0; y < h; y++) for (let x = 0; x < w; x++, o += 3) {
    let r = 0, g = 0, b = 0;
    for (const [ky, py] of ey[y]) for (const [kx, px] of ex[x]) {
      const q = (ky * W + kx) * 4, p = py * px;
      r += data[q] * p; g += data[q + 1] * p; b += data[q + 2] * p;
    }
    out[o] = r; out[o + 1] = g; out[o + 2] = b;
  }
  return out;
}

// Encaixa a imagem inteira em um quadrado n x n, com borda cinza.
function encaixar(img, n, centro, bgr, div) {
  const e = Math.min(n / img.width, n / img.height), w = Math.round(img.width * e), h = Math.round(img.height * e);
  const dx = centro ? Math.round((n - w) / 2 - 0.1) : 0, dy = centro ? Math.round((n - h) / 2 - 0.1) : 0;
  const p = redimensionar(img, 0, 0, img.width, img.height, w, h), t = new Float32Array(3 * n * n).fill(114 / div);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (let c = 0; c < 3; c++)
    t[(bgr ? 2 - c : c) * n * n + (y + dy) * n + x + dx] = p[(y * w + x) * 3 + c] / div;
  return { t: new ort.Tensor('float32', t, [1, 3, n, n]), e, dx, dy };
}

const sobrepoe = (a, b) => {
  const w = Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1), h = Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1);
  return w <= 0 || h <= 0 ? 0 : w * h / ((a.x2 - a.x1) * (a.y2 - a.y1) + (b.x2 - b.x1) * (b.y2 - b.y1) - w * h);
};

async function acharVeiculos(img) {
  const n = 416, { t, e } = encaixar(img, n, false, true, 1), d = (await det.run({ images: t })).output.data, achados = [];
  let i = 0;
  for (const s of [8, 16, 32]) for (let y = 0; y < n / s; y++) for (let x = 0; x < n / s; x++, i += 85) {
    const nota = d[i + 4] * Math.max(d[i + 7], d[i + 8], d[i + 10], d[i + 12]); // carro, moto, onibus, caminhao
    if (nota <= 0.3) continue;
    const cx = (d[i] + x) * s / e, cy = (d[i + 1] + y) * s / e, w = Math.exp(d[i + 2]) * s / e, h = Math.exp(d[i + 3]) * s / e;
    achados.push({ nota, x1: cx - w / 2, y1: cy - h / 2, x2: cx + w / 2, y2: cy + h / 2 });
  }
  achados.sort((a, b) => b.nota - a.nota);
  const ficam = [];
  for (const a of achados) if (!ficam.some((f) => sobrepoe(a, f) > 0.45)) ficam.push(a);
  const area = (c) => (c.x2 - c.x1) * (c.y2 - c.y1);
  return ficam.filter((c) => area(c) >= AREA_MIN * img.width * img.height).map((c) => {
    const mx = (c.x2 - c.x1) * 0.04, my = (c.y2 - c.y1) * 0.04;
    return { x1: Math.max(0, Math.trunc(c.x1 - mx)), y1: Math.max(0, Math.trunc(c.y1 - my)), x2: Math.min(img.width, Math.trunc(c.x2 + mx)), y2: Math.min(img.height, Math.trunc(c.y2 + my)) };
  }).sort((a, b) => area(b) - area(a));
}

async function ocrDe(rgb) {
  const d = (await ocr.run({ input: new ort.Tensor('uint8', Uint8Array.from(rgb, Math.round), [1, 64, 128, 3]) })).plate.data;
  let texto = '', soma = 0;
  for (let i = 0; i < 10; i++) {
    let m = 0;
    for (let k = 1; k < 37; k++) if (d[i * 37 + k] > d[i * 37 + m]) m = k;
    texto += ALFABETO[m]; soma += d[i * 37 + m];
  }
  return { texto: texto.replaceAll('_', ''), conf: soma / 10 };
}
async function lerPlaca(img, p) {
  const { x1, y1, x2, y2 } = p, h = y2 - y1, w = x2 - x1;
  const opcoes = [await ocrDe(redimensionar(img, x1, y1, x2, y2, 128, 64))];
  if (h / w > 0.5 && h >= 24) for (const c of [0.5, 0.58]) { // moto: duas linhas, colocadas lado a lado
    const k = y1 + Math.trunc(h * c), a = redimensionar(img, x1, y1 + Math.trunc(h * 0.12), x2, k, 64, 64), b = redimensionar(img, x1, k, x2, y2, 64, 64), j = new Float32Array(128 * 64 * 3);
    for (let y = 0; y < 64; y++) { j.set(a.subarray(y * 192, (y + 1) * 192), y * 384); j.set(b.subarray(y * 192, (y + 1) * 192), y * 384 + 192); }
    opcoes.push(await ocrDe(j));
  }
  const br = opcoes.filter((o) => ANTIGA.test(o.texto) || MERCOSUL.test(o.texto));
  const m = (br.length ? br : opcoes.slice(0, 1)).reduce((a, b) => (b.conf > a.conf ? b : a));
  const ok = br.length ? m.conf >= 0.7 : m.texto.length >= 5 && m.conf >= 0.85;
  return { ...p, texto: ok ? m.texto : null, conf: ok ? m.conf : 0, brasileira: ok && br.length > 0 };
}
// Copia uma regiao da imagem (a placa fica maior quando o detector olha so um pedaco do quadro).
function recortar(img, x, y, w, h) {
  const d = new Uint8ClampedArray(w * h * 4);
  for (let r = 0; r < h; r++) d.set(img.data.subarray(((y + r) * img.width + x) * 4, ((y + r) * img.width + x + w) * 4), r * w * 4);
  return { data: d, width: w, height: h };
}
async function caixasDePlaca(img, ox, oy) {
  const { t, e, dx, dy } = encaixar(img, 384, true, false, 255), s = await plc.run({ images: t }), { data: d, dims } = s.output0, caixas = [];
  for (let i = 0; i < dims[0]; i++) {
    const [, a, b, c, f, , nota] = d.subarray(i * 7, i * 7 + 7);
    if (nota < 0.3) continue;
    const p = { nota, x1: ox + Math.max(0, Math.trunc((a - dx) / e)), y1: oy + Math.max(0, Math.trunc((b - dy) / e)), x2: ox + Math.min(img.width, Math.trunc((c - dx) / e)), y2: oy + Math.min(img.height, Math.trunc((f - dy) / e)) };
    if (p.x2 - p.x1 > 4 && p.y2 - p.y1 > 4) caixas.push(p);
  }
  return caixas;
}
// ladrilhar: o detector so recebe 384 x 384, entao em quadro largo olha tambem cada ponta em separado e acha placas mais distantes.
async function acharPlacas(img, ladrilhar = false) {
  const W = img.width, H = img.height, partes = [[0, 0, W, H]];
  if (ladrilhar && W > H * 1.4) partes.push([0, 0, H, H], [W - H, 0, H, H]);
  else if (ladrilhar && H > W * 1.4) partes.push([0, 0, W, W], [0, H - W, W, W]);
  const todas = [];
  for (const [x, y, w, h] of partes) todas.push(...await caixasDePlaca(w === W && h === H ? img : recortar(img, x, y, w, h), x, y));
  todas.sort((a, b) => b.nota - a.nota);
  const ficam = [];
  for (const c of todas) if (!ficam.some((f) => sobrepoe(c, f) > 0.3)) ficam.push(c);
  const placas = [];
  for (const p of ficam) placas.push(await lerPlaca(img, p));
  return placas;
}

async function vetor(img, x1, y1, x2, y2) {
  const p = redimensionar(img, x1, y1, x2, y2, 224, 224), n = 224 * 224, t = new Float32Array(3 * n);
  for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) t[c * n + i] = p[i * 3 + c] / 127.5 - 1;
  const v = (await vis.run({ pixel_values: new ort.Tensor('float32', t, [1, 3, 224, 224]) }, ['pooler_output'])).pooler_output.data;
  const norma = Math.hypot(...v);
  return v.map((x) => x / norma);
}
function notas(tabela, v, quantos = 3) {
  const z = new Map();
  for (const [nome, t] of tabela) { let s = 0; for (let i = 0; i < 768; i++) s += t[i] * v[i]; z.set(nome, [...(z.get(nome) || []), s]); }
  const q = [...z].map(([nome, s]) => { s.sort((a, b) => b - a); s = s.slice(0, quantos); return [nome, 100 * s.reduce((a, b) => a + b) / s.length]; });
  const m = Math.max(...q.map((x) => x[1])), p = q.map(([k, x]) => [k, Math.exp(x - m)]), soma = p.reduce((a, x) => a + x[1], 0);
  return p.map(([k, x]) => [k, x / soma]);
}
const melhor = (p) => p.reduce((a, b) => (b[1] > a[1] ? b : a));

async function identificar(img, c, placa) {
  const v = await vetor(img, c.x1, c.y1, c.x2, c.y2), [tipo] = melhor(notas(textos.tipo, v, 1)), moto = tipo === 'moto';
  const [cor, certezaCor] = melhor(notas(textos[moto ? 'cor_moto' : 'cor'], v)), r = { ...c, placa, tipo, cor, certezaCor, marca: null, certezaMarca: 0 };
  if (tipo === 'onibus' || tipo === 'caminhao') return r;
  let p = notas(textos[moto ? 'moto' : 'carro'], v);
  if (placa && !moto) { // o logotipo costuma ficar logo acima da placa
    const a = placa.x2 - placa.x1, cx = (placa.x1 + placa.x2) / 2;
    const l = [Math.max(0, Math.trunc(cx - a)), Math.max(0, Math.trunc(placa.y1 - 1.9 * a)), Math.min(img.width, Math.trunc(cx + a)), Math.max(1, placa.y1)];
    if (a >= 50 && Math.min(l[2] - l[0], l[3] - l[1]) > 30) {
      const q = new Map(notas(textos.logo, await vetor(img, ...l)));
      p = p.map(([k, x]) => [k, Math.sqrt(x * q.get(k))]);
      const soma = p.reduce((s, x) => s + x[1], 0);
      p = p.map(([k, x]) => [k, x / soma]);
    }
  }
  [r.marca, r.certezaMarca] = melhor(p);
  return r;
}

// Camera ao vivo: so acha e le as placas.
export const placas = async (img) => (await acharPlacas(img, true)).filter((p) => p.texto);

export async function analisar(img) {
  await carregarTudo();
  const livres = await acharPlacas(img), caixas = await acharVeiculos(img), fim = [], larga = (a, b) => (b.x2 - b.x1 > a.x2 - a.x1 ? b : a);
  const tirar = (lista) => { if (!lista.length) return null; const p = lista.reduce(larga); livres.splice(livres.indexOf(p), 1); return p; };
  for (const c of caixas.slice(0, 4)) {
    const p = tirar(livres.filter((q) => { const x = (q.x1 + q.x2) / 2, y = (q.y1 + q.y2) / 2; return x >= c.x1 && x <= c.x2 && y >= c.y1 && y <= c.y2; }));
    fim.push(await identificar(img, c, p));
  }
  if (!caixas.length && livres.length) fim.push(await identificar(img, { x1: 0, y1: 0, x2: img.width, y2: img.height }, tirar(livres)));
  return fim;
}
