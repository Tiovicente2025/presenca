// Aba Veiculos: le placas (por foto ou pela camera ao vivo), salva sozinho e conta as visitas de cada placa.
import * as banco from './banco.js';

const CACHE = 'veiculos-1', BASE = new URL('./modelos-veiculo/', import.meta.url).href;
// tamanho em bytes: usado na barra e para conferir se o arquivo chegou inteiro
const ARQUIVOS = {'detector.onnx': 3659407, 'placa.onnx': 7771218, 'leitura.onnx': 5262230, 'visao.onnx': 94098316, 'textos.json': 2855, 'textos.bin': 900096};
const TOTAL = Object.values(ARQUIVOS).reduce((a, b) => a + b);
const TIPOS = { onibus: 'Ônibus', caminhao: 'Caminhão', carro: 'Carro', moto: 'Moto', picape: 'Picape', van: 'Van' };
const CERTEZA_MARCA = 0.7;

export const limpar = (p) => String(p).toUpperCase().replace(/[^A-Z0-9]/g, '');
// ABC1234 e ABC1C34 sao o mesmo veiculo: o 5o caractere vira letra (0=A ... 9=J).
export const chave = (p) => { const t = limpar(p); return /^[A-Z]{3}\d{4}$/.test(t) ? t.slice(0, 4) + 'ABCDEFGHIJ'[t[4]] + t.slice(5) : t; };

const quando = (t) => new Date(t).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
const vezes = (n) => (n === 1 ? '1 visita' : `${n || 0} visitas`);

export function iniciar({ $, el, recado, pixels, soltarCamera, ajustes }) {
  let lista = [], motor = null, seq = 0, editando = null;
  const leituras = new Map(), salvos = new Map();
  const pedidos = new Map();

  // ---------- arquivos do leitor ----------
  async function instalado() {
    const c = await caches.open(CACHE);
    for (const n of Object.keys(ARQUIVOS)) if (!await c.match(BASE + n)) return false;
    return true;
  }
  async function mostrarEstado() {
    const ok = await instalado();
    $('v-baixar-caixa').hidden = ok; $('v-fotos').hidden = !ok;
  }
  $('v-baixar').onclick = async () => {
    $('v-baixar').disabled = true; $('v-progresso').hidden = false;
    let feito = 0;
    try {
      const c = await caches.open(CACHE);
      for (const [n, tam] of Object.entries(ARQUIVOS)) {
        if (!await c.match(BASE + n)) {
          const r = await fetch(BASE + n);
          if (!r.ok) throw new Error(`servidor respondeu ${r.status}`);
          const partes = [], leitor = r.body.getReader();
          let lido = 0;
          for (;;) {
            const { done, value } = await leitor.read();
            if (done) break;
            partes.push(value); lido += value.length;
            $('v-progresso').value = (feito + lido) / TOTAL;
          }
          if (lido !== tam) throw new Error('o arquivo chegou incompleto');
          await c.put(BASE + n, new Response(new Blob(partes)));
        }
        feito += tam;
        $('v-progresso').value = feito / TOTAL;
      }
      navigator.storage?.persist?.();
      recado('Leitor de veículos instalado. Já funciona sem internet.');
    } catch (e) { recado(`Não consegui baixar: ${e.message}. Toque de novo para continuar.`); }
    $('v-baixar').disabled = false; $('v-progresso').hidden = true;
    await mostrarEstado();
  };

  function pedir(img, modo = 'tudo') {
    if (!motor) {
      motor = new Worker('veiculo-worker.js', { type: 'module' });
      motor.onmessage = ({ data }) => { const p = pedidos.get(data.id); pedidos.delete(data.id); if (data.erro) p.ruim(new Error(data.erro)); else p.ok(data.veiculos); };
      motor.onerror = (e) => { for (const p of pedidos.values()) p.ruim(new Error(e.message || 'o leitor parou')); pedidos.clear(); motor = null; };
    }
    return new Promise((ok, ruim) => { const id = ++seq; pedidos.set(id, { ok, ruim }); motor.postMessage({ id, img, cache: CACHE, base: BASE, modo }, [img.data.buffer]); });
  }
  // Solta a memoria dos modelos ao sair da aba.
  function sair() { if (motor && !pedidos.size && !vivo) { motor.terminate(); motor = null; } }

  // ---------- registro automatico ----------
  // Salva a placa na primeira vez e conta uma visita nova quando ela some por mais que o tempo de ausencia.
  async function registrarPlaca(texto, extra = {}) {
    const agora = Date.now(), k = chave(texto), ausencia = ajustes().ausencia * 1000;
    let v = lista.find((x) => x.chave === k), nova = false, visita = false;
    if (!v) {
      v = { chave: k, placa: limpar(texto), marca: '', modelo: '', cor: '', responsavel: '', auto: true, primeira: agora, ultima: agora, visitas: 1, ...extra };
      nova = visita = true;
    } else {
      if (!v.ultima || agora - v.ultima > ausencia) { v.visitas = (v.visitas || 0) + 1; visita = true; }
      for (const [c, x] of Object.entries(extra)) if (x && !v[c]) v[c] = x; // completa sem apagar o que voce digitou
      v.primeira ||= agora; v.ultima = agora;
    }
    // Grava na hora quando e visita nova; durante a visita, no maximo a cada 10 s.
    if (visita || agora - (salvos.get(k) || 0) > 10000) {
      salvos.set(k, agora);
      await banco.salvarVeiculo(v);
      if (visita) await recarregar();
    }
    if (nova) recado(`Placa ${v.placa} salva automaticamente.`);
    return { v, nova, visita };
  }

  // ---------- camera ao vivo ----------
  const tela = document.createElement('canvas'), ctx = tela.getContext('2d', { willReadFrequently: true });
  let vivo = false;
  async function lerQuadro(video, zoom = 1) {
    const cw = video.videoWidth / zoom, ch = video.videoHeight / zoom;
    const e = Math.min(1, 1920 / Math.max(cw, ch));
    tela.width = Math.round(cw * e); tela.height = Math.round(ch * e);
    ctx.drawImage(video, (video.videoWidth - cw) / 2, (video.videoHeight - ch) / 2, cw, ch, 0, 0, tela.width, tela.height);
    const img = ctx.getImageData(0, 0, tela.width, tela.height), W = img.width, H = img.height;
    vivo = true;
    let placas;
    try { placas = await pedir(img, 'placas'); } finally { vivo = false; }
    const agora = Date.now(), marcas = [];
    for (const p of placas) {
      const k = chave(p.texto), conhecida = lista.find((x) => x.chave === k);
      let texto = `${p.texto}?`, cor = '#ffc24d';
      if (p.brasileira) {
        // Placa nova so e salva depois de lida igual 2 vezes, para nao gravar leitura errada.
        let l = leituras.get(k);
        if (!l || agora - l.ultimo > 10000) l = { n: 0 };
        l.n++; l.ultimo = agora; leituras.set(k, l);
        if (conhecida || l.n >= 2 || p.conf >= 0.93) { // leitura muito segura vale sozinha
          const { v, nova } = await registrarPlaca(p.texto);
          texto = nova ? `${v.placa} · salva agora` : `${v.placa} · ${v.visitas}ª visita${v.responsavel ? ` · ${v.responsavel}` : ''}`;
          cor = '#8fe3c8';
        }
      }
      marcas.push({ x1: p.x1 / W, y1: p.y1 / H, x2: p.x2 / W, y2: p.y2 / H, texto, cor });
    }
    for (const [k, l] of leituras) if (agora - l.ultimo > 10000) leituras.delete(k);
    return marcas;
  }

  // ---------- leitura ----------
  $('v-tirar').onclick = () => { soltarCamera(); $('v-arq-camera').click(); };
  $('v-escolher').onclick = () => $('v-arq').click();
  $('v-arq').onchange = $('v-arq-camera').onchange = async ({ target }) => {
    const arq = target.files[0];
    target.value = '';
    if (!arq) return;
    let b;
    try { b = await createImageBitmap(arq); } catch { return recado('Não consegui abrir esta imagem.'); }
    const img = pixels(b, b.width, b.height, 1600), q = $('v-quadro');
    b.close();
    q.width = img.width; q.height = img.height; q.hidden = false;
    q.getContext('2d').putImageData(img, 0, 0);
    $('v-resultado').replaceChildren(); $('v-aviso').hidden = false;
    $('v-aviso').textContent = motor ? 'Analisando…' : 'Abrindo o leitor e analisando. A primeira vez demora mais…';
    $('v-tirar').disabled = $('v-escolher').disabled = true;
    try { await mostrar(await pedir(img)); }
    catch (e) { $('v-aviso').textContent = `Não consegui analisar: ${e.message}`; }
    finally { $('v-tirar').disabled = $('v-escolher').disabled = false; }
  };
  async function mostrar(veiculos) {
    const regs = [];
    for (const v of veiculos) {
      const p = v.placa;
      regs.push(p?.texto && p.brasileira ? await registrarPlaca(p.texto, {
        marca: v.marca && v.certezaMarca >= CERTEZA_MARCA ? v.marca : '', cor: v.certezaCor >= 0.5 ? v.cor : '',
      }) : null);
    }
    const q = $('v-quadro'), c = q.getContext('2d'), t = Math.max(3, q.width / 200);
    c.lineWidth = t; c.font = `700 ${t * 7}px system-ui, Roboto, sans-serif`;
    veiculos.forEach((v, i) => {
      c.strokeStyle = c.fillStyle = '#8fe3c8'; c.strokeRect(v.x1 + t / 2, v.y1 + t / 2, v.x2 - v.x1 - t, v.y2 - v.y1 - t);
      if (veiculos.length > 1) { c.fillRect(v.x1, v.y1, t * 10, t * 10); c.fillStyle = '#08221b'; c.fillText(i + 1, v.x1 + t * 3, v.y1 + t * 7.5); }
      if (v.placa) { c.strokeStyle = '#ffc24d'; c.strokeRect(v.placa.x1, v.placa.y1, v.placa.x2 - v.placa.x1, v.placa.y2 - v.placa.y1); }
    });
    $('v-aviso').hidden = veiculos.length > 0;
    $('v-aviso').textContent = 'Não encontrei um veículo. Tente mais perto, com a placa visível.';
    $('v-resultado').replaceChildren(...veiculos.map((v, i) => cartao(v, veiculos.length > 1 ? i + 1 : 0, regs[i])));
  }
  function cartao(v, n, reg) {
    const li = el('li'), p = v.placa, achado = reg?.v || (p?.texto && lista.find((x) => x.chave === chave(p.texto)));
    const certaMarca = v.marca && v.certezaMarca >= CERTEZA_MARCA, certaCor = v.certezaCor >= 0.5;
    li.append(el('strong', (n ? `${n}. ` : '') + (p?.texto || (p ? 'Placa não lida' : 'Placa não visível')), { className: 'v-placa' }));
    if (p?.texto && !p.brasileira) li.append(el('p', 'Fora do padrão brasileiro. Confira na foto.'));
    if (reg?.nova) li.append(el('p', 'Placa nova: salva automaticamente na sua lista.', { className: 'v-ok' }));
    else if (achado) li.append(el('p', `Na sua lista: ${[achado.marca, achado.modelo, achado.cor].filter(Boolean).join(' ') || 'sem detalhes'}${achado.responsavel ? `, de ${achado.responsavel}` : ''} · ${achado.visitas || 1}ª visita`, { className: 'v-ok' }));
    li.append(el('p', `${TIPOS[v.tipo]}, cor ${v.cor}${certaCor ? '' : ' (incerta)'}`));
    if (v.marca && (!achado || reg?.nova)) li.append(el('p', certaMarca ? `Marca provável: ${v.marca} (não confirmada)` : 'Marca incerta'));
    if (achado) li.append(el('button', 'Editar dados', { type: 'button', onclick: () => abrirCadastro(achado) }));
    else li.append(el('button', 'Salvar na minha lista', { type: 'button', onclick: () => abrirCadastro({ placa: p?.texto || '', marca: certaMarca ? v.marca : '', cor: certaCor ? v.cor : '' }) }));
    return li;
  }

  // ---------- lista ----------
  const form = $('v-form');
  function abrirCadastro(d = {}) {
    editando = d.chave || null;
    for (const k of ['placa', 'marca', 'modelo', 'cor', 'responsavel']) form[k].value = d[k] || '';
    $('v-erro').textContent = 'Confira a placa antes de salvar.';
    $('v-cadastro').showModal();
  }
  $('v-novo').onclick = () => abrirCadastro();
  $('v-cancelar').onclick = () => $('v-cadastro').close();
  form.onsubmit = async (e) => {
    e.preventDefault();
    const placa = limpar(form.placa.value);
    if (placa.length < 5) { $('v-erro').textContent = 'Digite a placa completa.'; return; }
    const k = chave(placa), ja = lista.find((x) => x.chave === k), antigo = lista.find((x) => x.chave === editando);
    if (ja && ja.chave !== editando && !confirm(`${ja.placa} já está na lista. Trocar os dados?`)) return;
    // Mantem o historico de visitas ao editar.
    const v = { visitas: 0, ...(antigo || {}), ...(ja || {}), chave: k, placa, auto: false };
    for (const c of ['marca', 'modelo', 'cor', 'responsavel']) v[c] = form[c].value.trim();
    try {
      await banco.salvarVeiculo(v);
      if (antigo && antigo.chave !== k) await banco.apagarVeiculo(antigo.chave);
    } catch (er) { $('v-erro').textContent = `Não consegui salvar: ${er.message}`; return; }
    await recarregar();
    $('v-cadastro').close();
    recado(`${placa} foi salvo na lista.`);
  };
  async function recarregar() {
    lista = (await banco.veiculos()).sort((a, b) => (b.ultima || 0) - (a.ultima || 0) || a.placa.localeCompare(b.placa));
    $('v-vazia').hidden = lista.length > 0;
    $('v-lista').replaceChildren(...lista.map((v) => {
      const li = el('li'), d = el('div');
      const info = [[v.marca, v.modelo, v.cor].filter(Boolean).join(' '), v.responsavel,
        v.ultima ? `${vezes(v.visitas)}, última ${quando(v.ultima)}` : '', v.auto ? 'salva automaticamente' : ''];
      d.append(el('strong', v.placa), el('small', info.filter(Boolean).join(' · ')));
      const ed = el('button', 'Editar', { onclick: () => abrirCadastro(v) });
      ed.setAttribute('aria-label', `Editar ${v.placa}`);
      const b = el('button', 'Apagar', { className: 'perigo', onclick: async () => {
        if (!confirm(`Apagar ${v.placa} da lista?`)) return;
        await banco.apagarVeiculo(v.chave);
        await recarregar();
      } });
      b.setAttribute('aria-label', `Apagar ${v.placa}`);
      li.append(d, ed, b);
      return li;
    }));
  }
  function limparTela() { $('v-resultado').replaceChildren(); $('v-quadro').hidden = $('v-aviso').hidden = true; }
  return { recarregar, mostrarEstado, sair, limparTela, lerQuadro, instalado };
}
