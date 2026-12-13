// Dados no proprio aparelho (IndexedDB).
let db;
const esperar = (r) => new Promise((ok, ruim) => { r.onsuccess = () => ok(r.result); r.onerror = () => ruim(r.error); });

export async function abrir(nome = 'presenca') {
  const r = indexedDB.open(nome, 1);
  r.onupgradeneeded = () => {
    r.result.createObjectStore('pessoas', { keyPath: 'id' });
    const v = r.result.createObjectStore('visitas', { keyPath: 'id' });
    v.createIndex('pessoa', 'pessoa');
    v.createIndex('fim', 'fim');
    r.result.createObjectStore('ajustes');
  };
  db = await esperar(r);
}
const loja = (n, modo = 'readonly') => db.transaction(n, modo).objectStore(n);
const fim = (t) => new Promise((ok, ruim) => { t.oncomplete = () => ok(); t.onerror = t.onabort = () => ruim(t.error); });

export const pessoas = () => esperar(loja('pessoas').getAll());
export const visitas = (desde = 0) => esperar(loja('visitas').index('fim').getAll(IDBKeyRange.lowerBound(desde)));
export const salvarPessoa = (p) => esperar(loja('pessoas', 'readwrite').put(p));
export const salvarVisita = ({ id, pessoa, inicio, fim: f }) => esperar(loja('visitas', 'readwrite').put({ id, pessoa, inicio, fim: f }));
export const lerAjustes = async () => (await esperar(loja('ajustes').get('geral'))) || {};
export const salvarAjustes = (a) => esperar(loja('ajustes', 'readwrite').put(a, 'geral'));

function apagarPor(t, indice, faixa) {
  t.objectStore('visitas').index(indice).openCursor(faixa).onsuccess = ({ target: { result: c } }) => {
    if (c) { c.delete(); c.continue(); }
  };
}
export function apagarPessoa(id) {
  const t = db.transaction(['pessoas', 'visitas'], 'readwrite');
  t.objectStore('pessoas').delete(id);
  apagarPor(t, 'pessoa', IDBKeyRange.only(id));
  return fim(t);
}
export function apagarVisitasAntes(quando) {
  const t = db.transaction('visitas', 'readwrite');
  apagarPor(t, 'fim', IDBKeyRange.upperBound(quando, true));
  return fim(t);
}
export function apagarTudo() {
  const t = db.transaction(['pessoas', 'visitas'], 'readwrite');
  t.objectStore('pessoas').clear();
  t.objectStore('visitas').clear();
  return fim(t);
}
export function restaurar(ps, vs) {
  const t = db.transaction(['pessoas', 'visitas'], 'readwrite');
  ps.forEach((p) => t.objectStore('pessoas').put(p));
  vs.forEach((v) => t.objectStore('visitas').put(v));
  return fim(t);
}
