import * as banco from './banco.js';
import { PADRAO, Presenca, reconhecer, semelhanca, resumir, duracao, csv } from './presenca.js';
import { iniciar as iniciarVeiculos, limpar as limparPlaca, chave as chavePlaca } from './veiculos.js';

const $ = (id) => document.getElementById(id);
const el = (tag, txt, props = {}) => Object.assign(document.createElement(tag), txt == null ? {} : { textContent: txt }, props);
let ajustes, pessoas = [], presenca;

// ---------- motor (em segundo plano, para a tela nao travar) ----------
const motor = new Worker('motor-worker.js', { type: 'module' });
const pedidos = new Map();
let seq = 0;
const motorPronto = new Promise((ok, ruim) => {
  motor.onmessage = ({ data }) => {
    if (data.pronto) return ok();
    if (data.falha) return ruim(new Error(data.falha));
    const p = pedidos.get(data.id);
    pedidos.delete(data.id);
    if (data.erro) p.ruim(new Error(data.erro)); else p.ok(data.faces);
  };
  motor.onerror = (e) => ruim(new Error(e.message || 'falha ao abrir o motor'));
});
motorPronto.catch(() => {}); // tratado no inicio do app
const analisar = (img, opcoes) => new Promise((ok, ruim) => {
  const id = ++seq;
  pedidos.set(id, { ok, ruim });
  motor.postMessage({ id, img, opcoes }, [img.data.buffer]);
});

const tela = el('canvas'), ctx = tela.getContext('2d', { willReadFrequently: true });
function pixels(fonte, w, h, maximo, zoom = 1) {
  const cw = w / zoom, ch = h / zoom; // zoom digital: analisa so o centro, com mais pixels no alvo
  const e = Math.min(1, maximo / Math.max(cw, ch));
  tela.width = Math.round(cw * e); tela.height = Math.round(ch * e);
  ctx.drawImage(fonte, (w - cw) / 2, (h - ch) / 2, cw, ch, 0, 0, tela.width, tela.height);
  return ctx.getImageData(0, 0, tela.width, tela.height);
}

let sumir;
function recado(t) {
  $('recado').textContent = t; $('recado').hidden = false;
  clearTimeout(sumir); sumir = setTimeout(() => { $('recado').hidden = true; }, 5000);
}
const erroCamera = (e) => ({
  NotAllowedError: 'A câmera está bloqueada. Libere a permissão nas configurações do site e tente de novo.',
  NotFoundError: 'Nenhuma câmera encontrada neste aparelho.',
  NotReadableError: 'A câmera está em uso por outro aplicativo. Feche-o e tente de novo.',
})[e.name] || `Não foi possível abrir a câmera: ${e.message}`;

// ---------- camera ----------
const video = $('video'), marcas = $('marcas');
let fluxo = null, lado = localStorage.lado || 'environment', rodada = 0, trava = null, religar = false;

async function abrirCamera(alvo, facing) {
  if (!navigator.mediaDevices) throw new Error('abra o app por um endereço https');
  const f = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: facing, width: { ideal: 3840 }, height: { ideal: 2160 } } });
  alvo.srcObject = f;
  await alvo.play();
  return f;
}
// Camera IP: o navegador nao toca RTSP, entao o endereco aqui e um MP4/HLS (ex.: go2rtc converte o RTSP).
async function abrirIP(alvo, url) {
  alvo.crossOrigin = 'anonymous'; // sem isso o canvas fica "contaminado" e nao da para ler os pixels
  alvo.src = url;
  await alvo.play();
  return { ip: true, getTracks: () => [], getVideoTracks: () => [{}] };
}
// ---------- zoom ----------
// Usa o zoom da propria camera quando o aparelho oferece; o que faltar e recorte digital.
let zoom = Number(localStorage.zoom) || 1, digital = 1;
async function aplicarZoom() {
  const faixa = fluxo?.getVideoTracks()[0], cap = faixa?.getCapabilities?.().zoom;
  let optico = 1;
  if (cap) {
    const alvo = Math.min(cap.max, Math.max(cap.min, zoom));
    try { await faixa.applyConstraints({ advanced: [{ zoom: alvo }] }); optico = alvo; } catch (e) { console.error(e); }
  }
  digital = Math.max(1, zoom / optico);
  video.style.transform = `scale(${video.classList.contains('espelho') ? -digital : digital}, ${digital})`;
  placasMarcas = [];
  $('zoom').value = zoom;
  $('zoom-valor').textContent = `${zoom.toFixed(1).replace('.', ',')}x`;
}
$('zoom').oninput = ({ target }) => { zoom = Number(target.value); localStorage.zoom = zoom; aplicarZoom(); };

const fechar = (f) => f?.getTracks().forEach((t) => t.stop());
let reconectar = false;

async function ligar() {
  desligar();
  const minha = ++rodada;
  $('ligar').disabled = true;
  try {
    const f = ajustes.cameraIp ? await abrirIP(video, ajustes.cameraIp) : await abrirCamera(video, lado);
    if (minha !== rodada) return fechar(f);
    fluxo = f;
  } catch (e) {
    $('capa-texto').textContent = erroCamera(e);
    return;
  } finally { $('ligar').disabled = false; }
  video.classList.toggle('espelho', lado === 'user' && !fluxo.ip);
  $('capa').hidden = true;
  $('zoom-caixa').hidden = false;
  aplicarZoom();
  if (fluxo.ip) { // camera IP caiu: tenta religar sozinho
    reconectar = true;
    video.onerror = video.onended = () => {
      if (minha !== rodada) return;
      desligar(); $('capa-texto').textContent = 'A câmera IP caiu. Tentando religar…';
      setTimeout(() => { if (reconectar && !fluxo) ligar(); }, 4000);
    };
  }
  fluxo.getVideoTracks()[0].onended = () => { if (minha === rodada) { desligar(); $('capa-texto').textContent = 'A câmera foi desconectada.'; } };
  navigator.wakeLock?.request('screen').then((t) => { if (fluxo) trava = t; else t.release(); }, () => {});
  vigiar(minha);
  vigiarPlacas(minha);
}
function desligar() {
  rodada++;
  fechar(fluxo); fluxo = null; video.srcObject = null;
  video.onerror = video.onended = null;
  if (video.getAttribute('src')) { video.removeAttribute('src'); video.load(); }
  trava?.release(); trava = null;
  marcas.getContext('2d').clearRect(0, 0, marcas.width, marcas.height);
  $('capa').hidden = false;
  $('zoom-caixa').hidden = true;
  textoCapa();
}
function textoCapa() {
  const auto = ajustes?.auto ? ' Rostos novos são gravados sozinhos como Visitante.' : '';
  $('capa-texto').textContent = pessoas.length
    ? `${pessoas.length === 1 ? '1 pessoa cadastrada' : `${pessoas.length} pessoas cadastradas`}.${auto} Deixe o app aberto e a tela ligada durante o registro.`
    : ajustes?.auto ? `Ninguém cadastrado ainda.${auto} Deixe o app aberto e a tela ligada.`
      : 'Cadastre alguém em Pessoas antes de começar. Só quem está cadastrado é registrado.';
}

const gravadas = new Map();
const espera = (ms) => new Promise((ok) => setTimeout(ok, ms));
async function vigiar(minha) {
  while (minha === rodada) {
    const ini = performance.now();
    if (video.readyState >= 2 && video.videoWidth) {
      try {
        const img = pixels(video, video.videoWidth, video.videoHeight, 1280, digital);
        const dim = [img.width, img.height];
        const faces = await analisar(img, { lado: 640, vida: ajustes.vida });
        if (minha !== rodada) return;
        await registrar(faces, dim);
      } catch (e) { console.error(e); recado(`Falha ao analisar a imagem: ${e.message}`); await espera(2000); }
    }
    await espera(Math.max(30, 200 - (performance.now() - ini)));
  }
}

// ---------- placas pela camera ----------
let placasMarcas = [], placasQuando = 0;
async function vigiarPlacas(minha) {
  if (!ajustes.placas) return;
  let avisou = false;
  while (minha === rodada && !(await carros.instalado())) { // leitor ainda nao baixado: avisa e espera
    if (!avisou) { avisou = true; recado('Placas desligadas: baixe o leitor de veículos na aba Veículos.'); }
    await espera(3000);
  }
  while (minha === rodada) {
    const ini = performance.now();
    if (video.readyState >= 2 && video.videoWidth) {
      try { placasMarcas = await carros.lerQuadro(video, digital); placasQuando = Date.now(); }
      catch (e) { console.error(e); await espera(3000); }
    }
    await espera(Math.max(300, 1000 - (performance.now() - ini)));
  }
  placasMarcas = [];
}

// ---------- rostos novos: gravados sozinhos ----------
const candidatos = [];
function recorte(f) { // a tela ainda guarda o quadro que foi analisado
  const mini = el('canvas', null, { width: 160, height: 160 }), t = Math.max(f.x2 - f.x1, f.y2 - f.y1) * 1.4;
  mini.getContext('2d').drawImage(tela, (f.x1 + f.x2 - t) / 2, (f.y1 + f.y2 - t) / 2, t, t, 0, 0, 160, 160);
  return mini.toDataURL('image/jpeg', 0.8);
}
// So grava depois de ver o mesmo rosto em 6 quadros seguidos (cerca de 1 s), para nao gravar quem so passou.
async function desconhecido(f, agora) {
  for (let i = candidatos.length - 1; i >= 0; i--) if (agora - candidatos[i].ultimo > 4000) candidatos.splice(i, 1);
  // rosto distante gera vetor menos nitido: aceita nota um pouco menor e compara com todos os vetores do candidato
  let c = candidatos.find((x) => x.vetores.some((v) => semelhanca(v, f.vetor) >= ajustes.limite - 0.05));
  if (!c) { c = { vetores: [], n: 0 }; candidatos.push(c); }
  c.n++; c.ultimo = agora;
  const largura = f.x2 - f.x1;
  if (largura > (c.largura || 0)) { c.largura = largura; c.foto = recorte(f); c.melhor = f.vetor; } // guarda foto e vetor do rosto maior (mais nitido)
  if (c.n % 2 === 1 && c.vetores.length < 3) c.vetores.push(f.vetor);
  if (c.n < 6 || largura < 56) return null;
  if (c.melhor) c.vetores = [c.melhor, ...c.vetores.filter((v) => v !== c.melhor)].slice(0, 3);
  candidatos.splice(candidatos.indexOf(c), 1);
  ajustes.contador = (ajustes.contador || 0) + 1;
  await banco.salvarAjustes({ ...ajustes });
  const p = { id: crypto.randomUUID(), nome: `Visitante ${ajustes.contador}`, vetores: c.vetores, foto: c.foto, autorizado: 0, auto: true, criado: agora };
  await banco.salvarPessoa(p);
  await recarregar();
  recado(`Rosto novo gravado como ${p.nome}.`);
  return p;
}
// A cada retorno de um visitante, guarda mais um angulo do rosto (ate 5) para reconhecer melhor.
async function aprender(p, f, nota, agora) {
  if (!p.auto || p.vetores.length >= 5 || nota > ajustes.limite + 0.12 || agora - (p.aprendeu || 0) < 3000) return;
  p.aprendeu = agora; p.vetores.push(f.vetor);
  const { aprendeu, ...salvar } = p;
  await banco.salvarPessoa(salvar);
}

async function registrar(faces, dim) {
  const agora = Date.now(), itens = [], usados = new Set();
  for (const f of faces) {
    let texto = 'não cadastrado', cor = '#cfd8d4';
    if (f.pequeno) texto = 'chegue mais perto';
    else if (ajustes.vida && f.vida < 0.5) { texto = 'parece foto ou tela'; cor = '#ffc24d'; }
    else {
      const { pessoa, nota } = reconhecer(f.vetor, pessoas, ajustes.limite);
      if (!pessoa && ajustes.auto) {
        const nova = await desconhecido(f, agora);
        texto = nova ? `${nova.nome} · gravado` : 'rosto novo · gravando…';
        cor = nova ? '#8fe3c8' : '#ffc24d';
      }
      if (pessoa && !usados.has(pessoa.id)) {
        await aprender(pessoa, f, nota, agora);
        usados.add(pessoa.id);
        const v = presenca.ver(pessoa.id, agora);
        texto = v ? `${pessoa.nome} · ${duracao(v.fim - v.inicio)}` : pessoa.nome;
        cor = '#8fe3c8';
        if (v && (v.nova || agora - (gravadas.get(v.id) || 0) > 2000)) {
          gravadas.set(v.id, agora);
          await banco.salvarVisita(v);
        }
      }
    }
    itens.push({ f, texto, cor });
  }
  if (agora - placasQuando < 2500) for (const m of placasMarcas) {
    const [w, h] = dim;
    itens.push({ f: { x1: m.x1 * w, y1: m.y1 * h, x2: m.x2 * w, y2: m.y2 * h }, texto: m.texto, cor: m.cor });
  }
  desenhar(itens, dim);
  mostrarPresentes(agora);
}
function mostrarPresentes(agora) {
  const p = presenca.presentes(agora).map((v) => pessoas.find((x) => x.id === v.pessoa)?.nome).filter(Boolean);
  $('qtd').textContent = p.length;
  $('presentes').replaceChildren(...p.map((n) => el('li', n)));
}
function desenhar(itens, [w, h]) {
  const L = marcas.clientWidth, A = marcas.clientHeight, dpr = devicePixelRatio || 1, c = marcas.getContext('2d');
  marcas.width = L * dpr; marcas.height = A * dpr;
  c.scale(dpr, dpr);
  const e = Math.max(L / w, A / h), ox = (L - w * e) / 2, oy = (A - h * e) / 2;
  c.font = '600 16px system-ui, Roboto, sans-serif'; c.lineWidth = 3;
  for (const { f, texto, cor } of itens) {
    const larg = (f.x2 - f.x1) * e, y = f.y1 * e + oy;
    let x = f.x1 * e + ox;
    if (lado === 'user') x = L - x - larg;
    c.strokeStyle = c.fillStyle = cor;
    c.beginPath(); c.roundRect(x, y, larg, (f.y2 - f.y1) * e, 10); c.stroke();
    const t = c.measureText(texto).width + 16, tx = Math.max(4, Math.min(L - t - 4, x)), ty = Math.max(4, y - 34);
    c.beginPath(); c.roundRect(tx, ty, t, 28, 6); c.fill();
    c.fillStyle = '#08221b'; c.fillText(texto, tx + 8, ty + 20);
  }
}
$('ligar').onclick = ligar;
$('desligar').onclick = () => { reconectar = false; desligar(); };
$('virar').onclick = () => { lado = localStorage.lado = lado === 'user' ? 'environment' : 'user'; if (fluxo) ligar(); };
// O Android corta a camera em segundo plano: solta e religa ao voltar.
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { religar = !!fluxo; if (fluxo) desligar(); if ($('cadastro').open) fecharPrevia(); }
  else if (religar) { religar = false; ligar(); }
});

const carros = iniciarVeiculos({ $, el, recado, pixels, soltarCamera: () => { if (fluxo) desligar(); }, ajustes: () => ajustes });

// ---------- navegacao ----------
for (const b of document.querySelectorAll('nav button')) b.onclick = () => {
  for (const o of document.querySelectorAll('nav button')) {
    if (o === b) o.setAttribute('aria-current', 'page'); else o.removeAttribute('aria-current');
    $(`tela-${o.dataset.tela}`).hidden = o !== b;
  }
  if (b.dataset.tela === 'relatorios') relatorio();
  if (b.dataset.tela !== 'veiculos' && !fluxo) carros.sair(); // com a camera ligada o leitor de placas segue aberto
};

// ---------- pessoas ----------
async function recarregar() {
  pessoas = (await banco.pessoas()).sort((a, b) => a.nome.localeCompare(b.nome));
  $('sem-pessoas').hidden = pessoas.length > 0;
  $('lista-pessoas').replaceChildren(...pessoas.map((p) => {
    const li = el('li'), d = el('div');
    const data = (t) => new Date(t).toLocaleDateString('pt-BR');
    d.append(el('strong', p.nome), el('small', p.autorizado ? `Autorizado em ${data(p.autorizado)}` : `Gravado automaticamente em ${data(p.criado)}`));
    const nomear = el('button', 'Dar nome', { onclick: async () => {
      const nome = prompt(`Nome para ${p.nome}:`, p.auto ? '' : p.nome)?.trim();
      if (!nome) return;
      if (pessoas.some((x) => x !== p && x.nome.toLowerCase() === nome.toLowerCase())) return recado('Já existe alguém com este nome. Acrescente o sobrenome.');
      const { aprendeu, ...salvar } = p;
      await banco.salvarPessoa({ ...salvar, nome, auto: false });
      await recarregar();
      recado(`Agora é ${nome}.`);
    } });
    nomear.setAttribute('aria-label', `Dar nome a ${p.nome}`);
    const b = el('button', 'Apagar', { className: 'perigo', onclick: async () => {
      if (!confirm(`Apagar ${p.nome}, o rosto e todas as visitas? Não dá para desfazer.`)) return;
      pessoas = pessoas.filter((x) => x.id !== p.id); // para de registrar antes de apagar
      presenca.abertas.delete(p.id); presenca.vistos.delete(p.id);
      await banco.apagarPessoa(p.id);
      await recarregar();
      recado(`${p.nome} foi apagado do aparelho.`);
    } });
    b.setAttribute('aria-label', `Apagar ${p.nome}`);
    li.append(el('img', null, { src: p.foto, alt: '' }), d, ...(p.autorizado ? [] : [nomear]), b);
    return li;
  }));
  if (!fluxo && !$('ligar').disabled) textoCapa();
}

let fotos = [], fluxoPrevia = null, voltarCamera = false;
const aviso = (t) => { $('aviso-cadastro').textContent = t; };
function podeSalvar() { $('salvar').disabled = !(fotos.length && $('nome').value.trim() && $('autorizou').checked); }
function fecharPrevia() { fechar(fluxoPrevia); fluxoPrevia = null; $('video-cadastro').srcObject = null; $('previa').hidden = true; }
function mostrarFotos() {
  $('fotos').replaceChildren(...fotos.map((f, i) => {
    const li = el('li'), b = el('button', null, { type: 'button', onclick: () => { fotos.splice(i, 1); mostrarFotos(); } });
    b.append(el('img', null, { src: f.foto, alt: `Foto ${i + 1}` }), 'Remover');
    li.append(b);
    return li;
  }));
  podeSalvar();
}
async function juntarFoto(fonte, w, h) {
  if (fotos.length >= 5) return 'O limite é de 5 fotos.';
  const img = pixels(fonte, w, h, 1280), e = w / img.width;
  const copia = el('canvas', null, { width: img.width, height: img.height }); // o video segue andando durante a analise
  copia.getContext('2d').putImageData(img, 0, 0);
  await motorPronto;
  const faces = await analisar(img, { lado: 640, vida: false });
  if (faces.length !== 1) return faces.length ? `Há ${faces.length} rostos na foto. Use uma só com a pessoa.` : 'Não encontrei um rosto. Tente de frente e com mais luz.';
  const [f] = faces;
  if (f.pequeno) return 'O rosto está pequeno demais. Use uma foto mais próxima.';
  if (fotos.length && semelhanca(fotos[0].vetor, f.vetor) < PADRAO.limite) return 'Esta foto parece ser de outra pessoa.';
  const outro = reconhecer(f.vetor, pessoas, PADRAO.limite).pessoa;
  if (outro) return outro.autorizado ? `Esta pessoa parece já estar cadastrada como ${outro.nome}.`
    : `Este rosto já foi gravado automaticamente como ${outro.nome}. Use "Dar nome" na lista.`;
  const mini = el('canvas', null, { width: 160, height: 160 }), t = Math.max(f.x2 - f.x1, f.y2 - f.y1) * 1.4;
  mini.getContext('2d').drawImage(copia, (f.x1 + f.x2 - t) / 2, (f.y1 + f.y2 - t) / 2, t, t, 0, 0, 160, 160);
  fotos.push({ vetor: f.vetor, foto: mini.toDataURL('image/jpeg', 0.8) });
  mostrarFotos();
  return null;
}
$('nova').onclick = () => {
  voltarCamera = !!fluxo;
  if (fluxo) desligar();
  fotos = []; $('nome').value = ''; $('autorizou').checked = false;
  aviso('Use de 1 a 5 fotos, só com a pessoa, de frente e com boa luz.');
  mostrarFotos();
  $('cadastro').showModal();
};
$('cadastro').onclose = () => { fecharPrevia(); fotos = []; mostrarFotos(); if (voltarCamera) ligar(); };
$('nome').oninput = $('autorizou').onchange = podeSalvar;
$('nome').onkeydown = (e) => { if (e.key === 'Enter') e.preventDefault(); };
$('da-galeria').onclick = () => $('arq-fotos').click();
$('arq-fotos').onchange = async ({ target }) => {
  const erros = [], arquivos = [...target.files];
  target.value = '';
  if (!arquivos.length) return;
  aviso('Analisando…');
  for (const arq of arquivos) {
    let b;
    try { b = await createImageBitmap(arq); } catch { erros.push(`${arq.name}: não consegui abrir esta imagem.`); continue; }
    try {
      const r = await juntarFoto(b, b.width, b.height);
      if (r) erros.push(`${arq.name}: ${r}`);
    } catch (e) { erros.push(`${arq.name}: ${e.message}`); }
    b.close();
  }
  aviso(erros.join(' ') || 'Fotos aceitas.');
};
$('da-camera').onclick = async () => {
  if (fluxoPrevia) return;
  try {
    const f = await abrirCamera($('video-cadastro'), lado);
    if (!$('cadastro').open || fluxoPrevia) return fechar(f);
    fluxoPrevia = f;
    $('video-cadastro').classList.toggle('espelho', lado === 'user');
    $('previa').hidden = false;
  } catch (e) { aviso(erroCamera(e)); }
};
$('tirar').onclick = async () => {
  const v = $('video-cadastro');
  $('tirar').disabled = true;
  try { aviso(await juntarFoto(v, v.videoWidth, v.videoHeight) || 'Foto aceita. Tire outra com o rosto um pouco de lado para reconhecer melhor.'); }
  catch (e) { aviso(`Não consegui analisar a foto: ${e.message}`); }
  finally { $('tirar').disabled = false; }
};
$('salvar').onclick = async () => {
  const nome = $('nome').value.trim();
  if (pessoas.some((p) => p.nome.toLowerCase() === nome.toLowerCase())) return aviso('Já existe alguém com este nome. Acrescente o sobrenome.');
  $('salvar').disabled = true;
  try {
    await banco.salvarPessoa({ id: crypto.randomUUID(), nome, vetores: fotos.map((f) => f.vetor), foto: fotos[0].foto, autorizado: Date.now() });
  } catch (e) { podeSalvar(); return aviso(`Não consegui salvar: ${e.message}`); }
  navigator.storage?.persist?.(); // pede ao navegador para nao descartar os dados
  await recarregar();
  $('cadastro').close();
  recado(`${nome} foi cadastrado.`);
};

// ---------- relatorios ----------
const CAB = { pessoa: [], dia: ['Dia'], hora: ['Hora'], mes: ['Mês'] };
const quando = (t) => new Date(t).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
const periodoBR = (p) => p.split('-').reverse().join('/');
async function dados() {
  const dias = +$('periodo').value, d = new Date();
  d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - dias);
  const vs = (await banco.visitas()).filter((v) => dias < 0 || v.inicio >= d.getTime());
  return { vs, nomes: new Map(pessoas.map((p) => [p.id, p.nome])) };
}
async function relatorio() {
  const { vs, nomes } = await dados(), por = $('por').value;
  const cab = [...CAB[por], 'Pessoa', 'Visitas', ...(por === 'pessoa' ? ['Retornos'] : []), 'Tempo total', 'Média', 'Última vez'];
  const linhas = resumir(vs, nomes, por).map((l) => [...(por === 'pessoa' ? [] : [periodoBR(l.periodo)]), l.nome, l.visitas,
    ...(por === 'pessoa' ? [l.visitas - 1] : []), duracao(l.total), duracao(l.media), quando(l.ultima)]);
  const linha = (cs, tag) => { const tr = el('tr'); tr.append(...cs.map((c) => el(tag, c))); return tr; };
  $('tabela').hidden = !linhas.length; $('sem-visitas').hidden = linhas.length > 0; $('exportar').disabled = !linhas.length;
  $('tabela').tHead.replaceChildren(linha(cab, 'th'));
  $('tabela').tBodies[0].replaceChildren(...linhas.map((l) => linha(l, 'td')));
}
$('periodo').onchange = $('por').onchange = relatorio;
function baixar(nome, texto, tipo) {
  const url = URL.createObjectURL(new Blob([texto], { type: tipo }));
  el('a', null, { href: url, download: nome }).click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}
const hoje = () => new Date().toLocaleDateString('sv-SE');
$('exportar').onclick = async () => {
  const { vs, nomes } = await dados(), f = (t) => new Date(t).toLocaleString('pt-BR').replace(',', '');
  baixar(`visitas-${hoje()}.csv`, csv(['Pessoa', 'Entrada', 'Última leitura', 'Permanência'],
    vs.sort((a, b) => a.inicio - b.inicio).map((v) => [nomes.get(v.pessoa) || '?', f(v.inicio), f(v.fim), duracao(v.fim - v.inicio)])), 'text/csv');
};

// ---------- ajustes ----------
const form = $('ajustes');
function mostrarAjustes() {
  for (const k of ['ausencia', 'limite', 'retencao']) form[k].value = ajustes[k];
  form.cameraIp.value = ajustes.cameraIp || '';
  for (const k of ['vida', 'auto', 'placas']) form[k].checked = ajustes[k];
}
// Apaga visitas antigas e os visitantes sem nome que nao voltaram dentro do prazo.
async function limpar() {
  const corte = Date.now() - ajustes.retencao * 864e5;
  await banco.apagarVisitasAntes(corte);
  const ativos = new Set((await banco.visitas(corte)).map((v) => v.pessoa));
  for (const p of await banco.pessoas()) if (p.auto && (p.criado || 0) < corte && !ativos.has(p.id)) await banco.apagarPessoa(p.id);
}
form.onsubmit = (e) => e.preventDefault();
form.onchange = async () => {
  if (!form.checkValidity() || !form.ausencia.value || !form.retencao.value) { recado('Valor fora do permitido. Mantive o anterior.'); return mostrarAjustes(); }
  if (+form.retencao.value < ajustes.retencao && !confirm(`As visitas com mais de ${form.retencao.value} dias serão apagadas. Continuar?`)) return mostrarAjustes();
  const ip = form.cameraIp.value.trim();
  if (ip && location.protocol === 'https:' && !/^https:\/\//.test(ip) && !/^http:\/\/(localhost|127\.0\.0\.1)[:/]/.test(ip)) {
    recado('Este app é https: o navegador bloqueia vídeo http. Use um endereço https.'); return mostrarAjustes();
  }
  const placasAntes = ajustes.placas, ipAntes = ajustes.cameraIp;
  Object.assign(ajustes, { ausencia: +form.ausencia.value, limite: +form.limite.value, retencao: +form.retencao.value,
    vida: form.vida.checked, auto: form.auto.checked, placas: form.placas.checked, cameraIp: ip });
  await banco.salvarAjustes({ ...ajustes });
  await limpar();
  await recarregar();
  if (fluxo && (placasAntes !== ajustes.placas || ipAntes !== ajustes.cameraIp)) ligar();
  recado('Ajuste salvo.');
};

$('backup').onclick = async () => {
  const ps = (await banco.pessoas()).map((p) => ({ ...p, vetores: p.vetores.map((v) => [...v]) }));
  baixar(`presenca-copia-${hoje()}.json`, JSON.stringify({ app: 'presenca', versao: 1, pessoas: ps, visitas: await banco.visitas(), veiculos: await banco.veiculos() }), 'application/json');
};
$('restaurar').onclick = () => $('arq-backup').click();
$('arq-backup').onchange = async ({ target }) => {
  const arq = target.files[0];
  if (!arq) return;
  try {
    const d = JSON.parse(await arq.text());
    if (d.app !== 'presenca' || d.versao !== 1) throw new Error('formato');
    const ps = d.pessoas.map((p) => {
      const vetores = p.vetores.map((v) => Float32Array.from(v));
      if (!p.id || !p.nome || !vetores.length || vetores.some((v) => v.length !== 128 || !v.every(Number.isFinite)) || !/^data:image\/jpeg;base64,/.test(p.foto)) throw new Error('pessoa');
      return { id: String(p.id), nome: String(p.nome), vetores, foto: p.foto, autorizado: +p.autorizado || 0, auto: !!p.auto, criado: +p.criado || 0 };
    });
    const vs = d.visitas.map((v) => { if (!v.id || !(v.fim >= v.inicio)) throw new Error('visita'); return { id: String(v.id), pessoa: String(v.pessoa), inicio: +v.inicio, fim: +v.fim }; });
    const cs = (d.veiculos || []).map((v) => {
      const placa = limparPlaca(v.placa);
      if (placa.length < 5) throw new Error('veiculo');
      const t = (k) => String(v[k] || '');
      const n = (k) => (Number.isFinite(+v[k]) ? +v[k] : 0);
      return { chave: chavePlaca(placa), placa, marca: t('marca'), modelo: t('modelo'), cor: t('cor'), responsavel: t('responsavel'),
        auto: !!v.auto, primeira: n('primeira'), ultima: n('ultima'), visitas: n('visitas') };
    });
    await banco.restaurar(ps, vs, cs);
    await recarregar();
    await carros.recarregar();
    recado(`Cópia restaurada: ${ps.length} pessoas, ${vs.length} visitas e ${cs.length} veículos.`);
  } catch { recado('Este arquivo não é uma cópia válida do app. Nada foi alterado.'); }
  target.value = '';
};
$('apagar-tudo').onclick = async () => {
  if (!confirm('Apagar todas as pessoas, rostos, visitas e veículos deste aparelho? Não dá para desfazer.')) return;
  if (fluxo) desligar();
  await banco.apagarTudo();
  presenca = new Presenca(ajustes);
  await recarregar();
  await carros.recarregar();
  carros.limparTela();
  mostrarPresentes(Date.now());
  recado('Todos os dados foram apagados.');
};

// ---------- inicio ----------
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch((e) => console.warn('sem modo offline', e));
try {
  await banco.abrir();
  ajustes = { ...PADRAO, ...(await banco.lerAjustes()) };
  await limpar();
  presenca = new Presenca(ajustes, await banco.visitas(Date.now() - ajustes.ausencia * 1000));
  mostrarAjustes();
  await recarregar();
  await carros.recarregar();
  await carros.mostrarEstado();
  await motorPronto;
  $('ligar').disabled = false;
  textoCapa();
} catch (e) {
  console.error(e);
  $('capa-texto').textContent = `O app não conseguiu iniciar: ${e.message}. Feche e abra de novo com internet.`;
}
