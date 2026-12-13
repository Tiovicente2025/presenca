// Aba Veiculos: le uma foto, mostra o resultado e compara a placa com a lista do aparelho.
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

export function iniciar({ $, el, recado, pixels, soltarCamera }) {
  let lista = [], motor = null, seq = 0;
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

  function pedir(img) {
    if (!motor) {
      motor = new Worker('veiculo-worker.js', { type: 'module' });
      motor.onmessage = ({ data }) => { const p = pedidos.get(data.id); pedidos.delete(data.id); if (data.erro) p.ruim(new Error(data.erro)); else p.ok(data.veiculos); };
      motor.onerror = (e) => { for (const p of pedidos.values()) p.ruim(new Error(e.message || 'o leitor parou')); pedidos.clear(); motor = null; };
    }
    return new Promise((ok, ruim) => { const id = ++seq; pedidos.set(id, { ok, ruim }); motor.postMessage({ id, img, cache: CACHE, base: BASE }, [img.data.buffer]); });
  }
  // Solta a memoria dos modelos ao sair da aba.
  function sair() { if (motor && !pedidos.size) { motor.terminate(); motor = null; } }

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
    try { mostrar(await pedir(img)); }
    catch (e) { $('v-aviso').textContent = `Não consegui analisar: ${e.message}`; }
    finally { $('v-tirar').disabled = $('v-escolher').disabled = false; }
  };
  function mostrar(veiculos) {
    const q = $('v-quadro'), c = q.getContext('2d'), t = Math.max(3, q.width / 200);
    c.lineWidth = t; c.font = `700 ${t * 7}px system-ui, Roboto, sans-serif`;
    veiculos.forEach((v, i) => {
      c.strokeStyle = c.fillStyle = '#8fe3c8'; c.strokeRect(v.x1 + t / 2, v.y1 + t / 2, v.x2 - v.x1 - t, v.y2 - v.y1 - t);
      if (veiculos.length > 1) { c.fillRect(v.x1, v.y1, t * 10, t * 10); c.fillStyle = '#08221b'; c.fillText(i + 1, v.x1 + t * 3, v.y1 + t * 7.5); }
      if (v.placa) { c.strokeStyle = '#ffc24d'; c.strokeRect(v.placa.x1, v.placa.y1, v.placa.x2 - v.placa.x1, v.placa.y2 - v.placa.y1); }
    });
    $('v-aviso').hidden = veiculos.length > 0;
    $('v-aviso').textContent = 'Não encontrei um veículo. Tente mais perto, com a placa visível.';
    $('v-resultado').replaceChildren(...veiculos.map((v, i) => cartao(v, veiculos.length > 1 ? i + 1 : 0)));
  }
  function cartao(v, n) {
    const li = el('li'), p = v.placa, achado = p?.texto && lista.find((x) => x.chave === chave(p.texto));
    const certaMarca = v.marca && v.certezaMarca >= CERTEZA_MARCA, certaCor = v.certezaCor >= 0.5;
    li.append(el('strong', (n ? `${n}. ` : '') + (p?.texto || (p ? 'Placa não lida' : 'Placa não visível')), { className: 'v-placa' }));
    if (p?.texto && !p.brasileira) li.append(el('p', 'Fora do padrão brasileiro. Confira na foto.'));
    if (achado) li.append(el('p', `Na sua lista: ${[achado.marca, achado.modelo, achado.cor].filter(Boolean).join(' ') || 'sem detalhes'}${achado.responsavel ? `, de ${achado.responsavel}` : ''}`, { className: 'v-ok' }));
    li.append(el('p', `${TIPOS[v.tipo]}, cor ${v.cor}${certaCor ? '' : ' (incerta)'}`));
    if (!achado && v.marca) li.append(el('p', certaMarca ? `Marca provável: ${v.marca} (não confirmada)` : 'Marca incerta'));
    if (!achado) li.append(el('button', 'Salvar na minha lista', { type: 'button', onclick: () => abrirCadastro({ placa: p?.texto || '', marca: certaMarca ? v.marca : '', cor: certaCor ? v.cor : '' }) }));
    return li;
  }

  // ---------- lista ----------
  const form = $('v-form');
  function abrirCadastro(d = {}) {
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
    const v = { chave: chave(placa), placa };
    for (const k of ['marca', 'modelo', 'cor', 'responsavel']) v[k] = form[k].value.trim();
    const ja = lista.find((x) => x.chave === v.chave);
    if (ja && !confirm(`${ja.placa} já está na lista. Trocar os dados?`)) return;
    try { await banco.salvarVeiculo(v); } catch (er) { $('v-erro').textContent = `Não consegui salvar: ${er.message}`; return; }
    await recarregar();
    $('v-cadastro').close();
    recado(`${placa} foi salvo na lista.`);
  };
  async function recarregar() {
    lista = (await banco.veiculos()).sort((a, b) => a.placa.localeCompare(b.placa));
    $('v-vazia').hidden = lista.length > 0;
    $('v-lista').replaceChildren(...lista.map((v) => {
      const li = el('li'), d = el('div');
      d.append(el('strong', v.placa), el('small', [[v.marca, v.modelo, v.cor].filter(Boolean).join(' '), v.responsavel].filter(Boolean).join(' · ')));
      const b = el('button', 'Apagar', { className: 'perigo', onclick: async () => {
        if (!confirm(`Apagar ${v.placa} da lista?`)) return;
        await banco.apagarVeiculo(v.chave);
        await recarregar();
      } });
      b.setAttribute('aria-label', `Apagar ${v.placa}`);
      li.append(d, b);
      return li;
    }));
  }
  function limparTela() { $('v-resultado').replaceChildren(); $('v-quadro').hidden = $('v-aviso').hidden = true; }
  return { recarregar, mostrarEstado, sair, limparTela };
}
