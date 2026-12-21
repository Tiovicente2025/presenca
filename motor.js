// Motor de rosto: detecta (YuNet), confere se e ao vivo (MiniFASNet) e gera o vetor (SFace).
import * as ort from './lib/ort.wasm.min.mjs';

ort.env.wasm.wasmPaths = new URL('./lib/', import.meta.url).href;
ort.env.wasm.numThreads = 1;
ort.env.logLevel = 'error';

const MODELO = [[38.2946, 51.6963], [73.5318, 51.5014], [56.0252, 71.7366], [41.5493, 92.3655], [70.7299, 92.2041]];
let det, rec, viv;

export async function carregar() {
  const abrir = (n) => ort.InferenceSession.create(new URL(`./modelos/${n}.onnx`, import.meta.url).href,
    { executionProviders: ['wasm'], graphOptimizationLevel: 'all' });
  [det, rec, viv] = [await abrir('yunet'), await abrir('sface'), await abrir('minifasnet')];
}

// Amostra a imagem RGBA com a transformacao inversa (x,y de saida -> origem), em planos CHW.
function amostrar(img, w, h, fx, fy, bgr) {
  const { data, width: W, height: H } = img;
  const out = new Float32Array(3 * w * h), n = w * h;
  const r = bgr ? 2 : 0, b = bgr ? 0 : 2;
  for (let y = 0, k = 0; y < h; y++) for (let x = 0; x < w; x++, k++) {
    const sx = fx(x, y), sy = fy(x, y);
    if (sx < 0 || sy < 0 || sx > W - 1 || sy > H - 1) continue;
    const x0 = sx | 0, y0 = sy | 0, x1 = Math.min(x0 + 1, W - 1), y1 = Math.min(y0 + 1, H - 1);
    const ax = sx - x0, ay = sy - y0;
    const p = (y0 * W + x0) * 4, q = (y0 * W + x1) * 4, s = (y1 * W + x0) * 4, t = (y1 * W + x1) * 4;
    const a = (1 - ax) * (1 - ay), c = ax * (1 - ay), d = (1 - ax) * ay, e = ax * ay;
    out[r * n + k] = data[p] * a + data[q] * c + data[s] * d + data[t] * e;
    out[n + k] = data[p + 1] * a + data[q + 1] * c + data[s + 1] * d + data[t + 1] * e;
    out[b * n + k] = data[p + 2] * a + data[q + 2] * c + data[s + 2] * d + data[t + 2] * e;
  }
  return out;
}

const sobrepoe = (a, b) => {
  const w = Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1), h = Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1);
  if (w <= 0 || h <= 0) return 0;
  const area = (c) => (c.x2 - c.x1) * (c.y2 - c.y1);
  return w * h / (area(a) + area(b) - w * h);
};

export async function detectar(img, lado = 320, minimo = 0.75) {
  const e = Math.max(img.width, img.height) / lado;
  const t = amostrar(img, lado, lado, (x) => (x + 0.5) * e - 0.5 < 0 ? 0 : (x + 0.5) * e - 0.5,
    (x, y) => (y + 0.5) * e - 0.5 < 0 ? 0 : (y + 0.5) * e - 0.5, true);
  const o = await det.run({ input: new ort.Tensor('float32', t, [1, 3, lado, lado]) });
  const achados = [];
  for (const s of [8, 16, 32]) {
    const cls = o[`cls_${s}`].data, obj = o[`obj_${s}`].data, bb = o[`bbox_${s}`].data, kp = o[`kps_${s}`].data;
    const cols = lado / s;
    for (let i = 0; i < cls.length; i++) {
      const nota = Math.sqrt(Math.max(0, Math.min(1, cls[i])) * Math.max(0, Math.min(1, obj[i])));
      if (nota < minimo) continue;
      const c = i % cols, l = (i / cols) | 0;
      const cx = (c + bb[i * 4]) * s, cy = (l + bb[i * 4 + 1]) * s;
      const w = Math.exp(bb[i * 4 + 2]) * s, h = Math.exp(bb[i * 4 + 3]) * s;
      const pontos = [];
      for (let k = 0; k < 5; k++) pontos.push([(kp[i * 10 + 2 * k] + c) * s * e, (kp[i * 10 + 2 * k + 1] + l) * s * e]);
      achados.push({ nota, x1: (cx - w / 2) * e, y1: (cy - h / 2) * e, x2: (cx + w / 2) * e, y2: (cy + h / 2) * e, pontos });
    }
  }
  achados.sort((a, b) => b.nota - a.nota);
  const ficam = [];
  for (const a of achados) if (!ficam.some((f) => sobrepoe(a, f) > 0.3)) ficam.push(a);
  return ficam;
}

export async function vetor(img, pontos) {
  // Transformacao de semelhanca (rotacao + escala) que leva os pontos ao modelo 112x112.
  const media = (p, i) => p.reduce((s, v) => s + v[i], 0) / 5;
  const mx = media(pontos, 0), my = media(pontos, 1), ux = media(MODELO, 0), uy = media(MODELO, 1);
  let a = 0, b = 0, n = 0;
  pontos.forEach(([x, y], i) => {
    const dx = x - mx, dy = y - my, X = MODELO[i][0] - ux, Y = MODELO[i][1] - uy;
    a += dx * X + dy * Y; b += dx * Y - dy * X; n += dx * dx + dy * dy;
  });
  a /= n; b /= n;
  const q = a * a + b * b;
  const t = amostrar(img, 112, 112,
    (x, y) => (a * (x - ux) + b * (y - uy)) / q + mx,
    (x, y) => (-b * (x - ux) + a * (y - uy)) / q + my, false);
  const v = (await rec.run({ data: new ort.Tensor('float32', t, [1, 3, 112, 112]) })).fc1.data;
  const norma = Math.hypot(...v);
  return Float32Array.from(v, (x) => x / norma);
}

export async function aoVivo(img, f) {
  const w = f.x2 - f.x1, h = f.y2 - f.y1, W = img.width, H = img.height;
  const s = Math.min((H - 1) / h, (W - 1) / w, 2.7), cx = (f.x1 + f.x2) / 2, cy = (f.y1 + f.y2) / 2;
  const x1 = Math.max(0, cx - w * s / 2), y1 = Math.max(0, cy - h * s / 2);
  const x2 = Math.min(W - 1, cx + w * s / 2), y2 = Math.min(H - 1, cy + h * s / 2);
  const ex = (x2 - x1 + 1) / 80, ey = (y2 - y1 + 1) / 80;
  const t = amostrar(img, 80, 80, (x) => Math.max(0, Math.min(W - 1, x1 + (x + 0.5) * ex - 0.5)),
    (x, y) => Math.max(0, Math.min(H - 1, y1 + (y + 0.5) * ey - 0.5)), true);
  const o = (await viv.run({ [viv.inputNames[0]]: new ort.Tensor('float32', t, [1, 3, 80, 80]) }))[viv.outputNames[0]].data;
  const m = Math.max(...o), p = Array.from(o, (v) => Math.exp(v - m)), soma = p.reduce((x, y) => x + y);
  return p[1] / soma;
}

// Analise completa. larguraMin descarta rostos pequenos demais para reconhecer.
export async function analisar(img, { lado = 640, larguraMin = 48, vida = true, minimo = 0.65 } = {}) {
  const faces = await detectar(img, lado, minimo);
  for (const f of faces) {
    f.pequeno = f.x2 - f.x1 < larguraMin;
    if (f.pequeno) continue;
    if (vida) f.vida = await aoVivo(img, f);
    f.vetor = await vetor(img, f.pontos);
  }
  return faces;
}
