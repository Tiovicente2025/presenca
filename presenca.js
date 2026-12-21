// Regras de presenca, sem tela nem banco: faceis de testar.
export const PADRAO = { limite: 0.42, ausencia: 60, confirmar: 3, vida: true, retencao: 180, auto: true, placas: true, contador: 0, cameraIp: '' };

export const semelhanca = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };

export function reconhecer(vetor, pessoas, limite) {
  let melhor = null, nota = -1;
  for (const p of pessoas) for (const v of p.vetores) {
    const s = semelhanca(vetor, v);
    if (s > nota) { nota = s; melhor = p; }
  }
  return nota >= limite ? { pessoa: melhor, nota } : { pessoa: null, nota };
}

export class Presenca {
  constructor(ajustes, visitasRecentes = []) {
    this.aj = ajustes;
    this.abertas = new Map();
    this.vistos = new Map();
    // Se o app foi reaberto logo, continua a mesma visita.
    for (const v of visitasRecentes) {
      const a = this.abertas.get(v.pessoa);
      if (!a || v.fim > a.fim) this.abertas.set(v.pessoa, { ...v });
    }
  }

  // Devolve a visita atual, ou null enquanto nao confirmou. visita.nova indica que acabou de comecar.
  ver(pessoa, agora) {
    let v = this.abertas.get(pessoa);
    if (v && agora - v.fim <= this.aj.ausencia * 1000) {
      v.fim = agora;
      v.nova = false;
      return v;
    }
    let c = this.vistos.get(pessoa);
    if (!c || agora - c.ultimo > 5000) c = { desde: agora, n: 0 };
    c.n++; c.ultimo = agora;
    this.vistos.set(pessoa, c);
    if (c.n < this.aj.confirmar) return null;
    this.vistos.delete(pessoa);
    v = { id: `${pessoa}-${c.desde}`, pessoa, inicio: c.desde, fim: agora, nova: true };
    this.abertas.set(pessoa, v);
    return v;
  }

  presentes(agora) {
    return [...this.abertas.values()].filter((v) => agora - v.fim <= this.aj.ausencia * 1000);
  }
}

const dd = (n) => String(n).padStart(2, '0');
export const duracao = (ms) => {
  const s = Math.round(ms / 1000);
  return `${dd((s / 3600) | 0)}:${dd(((s % 3600) / 60) | 0)}:${dd(s % 60)}`;
};
const dia = (t) => { const d = new Date(t); return `${d.getFullYear()}-${dd(d.getMonth() + 1)}-${dd(d.getDate())}`; };
export const CHAVES = {
  pessoa: () => '',
  dia,
  hora: (t) => `${dd(new Date(t).getHours())}h`,
  mes: (t) => dia(t).slice(0, 7),
};

export function resumir(visitas, nomes, por) {
  const g = new Map();
  for (const v of visitas) {
    const periodo = CHAVES[por](v.inicio), k = `${periodo}|${v.pessoa}`;
    const l = g.get(k) || { periodo, pessoa: v.pessoa, nome: nomes.get(v.pessoa) || '?', visitas: 0, total: 0, ultima: 0 };
    l.visitas++; l.total += v.fim - v.inicio; l.ultima = Math.max(l.ultima, v.fim);
    g.set(k, l);
  }
  const linhas = [...g.values()].map((l) => ({ ...l, media: l.total / l.visitas }));
  const inv = por === 'dia' || por === 'mes' ? -1 : 1;
  return linhas.sort((a, b) => inv * a.periodo.localeCompare(b.periodo) || b.visitas - a.visitas || a.nome.localeCompare(b.nome));
}

export function csv(cab, linhas) {
  // Aspas sempre; e um apostrofo impede que o Excel execute um nome como formula.
  const c = (x) => { let s = String(x); if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; return `"${s.replaceAll('"', '""')}"`; };
  return '﻿' + [cab, ...linhas].map((l) => l.map(c).join(';')).join('\r\n');
}
