// Acesso ao Firestore pela API REST, entrando com o e-mail e a senha do app.
// Usado no PC (plano B da Cloudbet e, na fase 4, o robô): as regras de segurança valem, então ele só
// enxerga users/{uid}/** do próprio Lucas. Mesma interface do firestore.mjs (conta de serviço) e sem dependências.
// Respeita FIRESTORE_EMULATOR_HOST e FIREBASE_AUTH_EMULATOR_HOST (testes).
const PROJECT = 'apostas-e3512';
const WEB_API_KEY = 'AIzaSyAQzt3gydHmeaPKV7iRn74ssqq6VfUff9E'; // pública por design, a mesma do index.html

export class LoginError extends Error {
  constructor(status, code) { super('login HTTP ' + status); this.status = status; this.code = code || ''; }
}
export class FirestoreRestError extends Error {
  constructor(status) { super('Firestore HTTP ' + status); this.status = status; }
}

const chunks = (a, n) => { const out = []; for (let i = 0; i < a.length; i += n) out.push(a.slice(i, i + n)); return out; };

// Valores no formato da API REST do Firestore (o SDK da web grava inteiro como integerValue e o resto como doubleValue).
export function toValue(v) {
  if (v === null || v === undefined) return { nullValue: null };
  if (typeof v === 'boolean') return { booleanValue: v };
  if (typeof v === 'number') return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (typeof v === 'string') return { stringValue: v };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(toValue) } };
  if (typeof v === 'object') return { mapValue: { fields: toFields(v) } };
  throw new TypeError('tipo não suportado: ' + typeof v);
}
export function toFields(o) {
  const f = {};
  for (const [k, v] of Object.entries(o || {})) if (v !== undefined) f[k] = toValue(v);
  return f;
}
export function fromValue(v) {
  if (!v || 'nullValue' in v) return null;
  if ('booleanValue' in v) return v.booleanValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return Number(v.doubleValue);
  if ('stringValue' in v) return v.stringValue;
  if ('arrayValue' in v) return (v.arrayValue.values || []).map(fromValue);
  if ('mapValue' in v) return fromFields(v.mapValue.fields);
  if ('timestampValue' in v) return v.timestampValue;
  return v.referenceValue || v.bytesValue || v.geoPointValue || null;
}
export function fromFields(f) {
  const o = {};
  for (const [k, v] of Object.entries(f || {})) o[k] = fromValue(v);
  return o;
}
// Caminho de campo: nomes com ":" ou "-" (ex.: "cloudbet:acc-1") vão entre crases.
export const fieldPath = (k) => (/^[A-Za-z_][A-Za-z_0-9]*$/.test(k) ? k : '`' + k.replace(/\\/g, '\\\\').replace(/`/g, '\\`') + '`');

export async function signIn({ email, password, fetchFn = globalThis.fetch, apiKey = WEB_API_KEY }) {
  const emu = process.env.FIREBASE_AUTH_EMULATOR_HOST;
  const url = (emu ? `http://${emu}/` : 'https://') + `identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${apiKey}`;
  let res;
  try {
    res = await fetchFn(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password, returnSecureToken: true }), signal: AbortSignal.timeout(20000) });
  } catch (e) {
    throw new LoginError(0);
  }
  if (!res.ok) {
    let code = '';
    try { code = String(((await res.json()).error || {}).message || '').split(' ')[0]; } catch (e) { /* sem corpo */ }
    throw new LoginError(res.status, code);
  }
  const j = await res.json();
  return { uid: j.localId, idToken: j.idToken };
}

export function openRestStore({ uid, idToken, fetchFn = globalThis.fetch, project }) {
  const emu = process.env.FIRESTORE_EMULATOR_HOST;
  project = project || (emu && process.env.GCLOUD_PROJECT) || PROJECT;
  const base = emu ? `http://${emu}/v1/` : 'https://firestore.googleapis.com/v1/';
  const root = `projects/${project}/databases/(default)/documents`;
  const userPath = `${root}/users/${uid}`;
  const name = (rel) => `${userPath}/${rel}`;
  const idOf = (n) => n.slice(n.lastIndexOf('/') + 1);
  const withId = (doc) => Object.assign(fromFields(doc.fields), { id: idOf(doc.name) });
  const ops = [];

  async function call(method, path, body) {
    let res;
    try {
      res = await fetchFn(base + path, {
        method,
        headers: { authorization: 'Bearer ' + idToken, 'content-type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(30000),
      });
    } catch (e) {
      throw new FirestoreRestError(0);
    }
    if (res.status === 404 && method === 'GET') return null;
    if (!res.ok) throw new FirestoreRestError(res.status);
    return res.json();
  }
  const getDoc = async (rel) => {
    const d = await call('GET', name(rel).split('/').map(encodeURIComponent).join('/'));
    return d ? fromFields(d.fields) : null;
  };
  async function batchGet(rels) {
    const out = [];
    for (const part of chunks([...new Set(rels)], 100)) {
      const r = await call('POST', `${root}:batchGet`, { documents: part.map(name) });
      for (const x of r || []) if (x.found) out.push(withId(x.found));
    }
    return out;
  }
  async function query(where, collectionId = 'bets') {
    const r = await call('POST', `${userPath}:runQuery`, { structuredQuery: { from: [{ collectionId }], where } });
    return (r || []).filter((x) => x.document).map((x) => withId(x.document));
  }
  const fieldFilter = (field, op, value) => ({ fieldFilter: { field: { fieldPath: field }, op, value } });

  return {
    async monitorSettings() { return getDoc('settings/monitor'); },
    // settings/limits, settings/banks… (avisos)
    async setting(name) { return getDoc('settings/' + name); },
    async state() { return (await getDoc('monitor/state')) || {}; },
    async betsToReview() { return query(fieldFilter('review', 'EQUAL', toValue('conferir'))); },
    // Todas as fichas (botão "Tudo" do /historico, bot.mjs). Uma consulta só.
    async allBets() { return query(); },
    // Fichas em aberto (/abertas do bot.mjs): só as pendentes, uma consulta.
    async openBets() { return query(fieldFilter('result', 'EQUAL', toValue('pendente'))); },
    // Fichas da lixeira antiga (com deletedAt; não há lixeira desde 5/dez/2026): só elas, para o esvaziar-lixeira.mjs.
    async trashedBets() { return query(fieldFilter('deletedAt', 'GREATER_THAN', toValue(0))); },
    // Fichas de uma casa, pelo nome exato (correções únicas, ex.: corrigir-mercados.mjs), sem ler o histórico inteiro.
    async betsOfHouse(house) { return query(fieldFilter('bookie', 'EQUAL', toValue(String(house)))); },
    // Só o que mudou desde ms (cópia local do bot, copia.mjs): fichas com updatedAt maior e exclusões de vez (tombstones).
    async betsUpdatedSince(ms) { return query(fieldFilter('updatedAt', 'GREATER_THAN', toValue(Math.floor(ms)))); },
    async tombstonesSince(ms) { return (await query(fieldFilter('deletedAt', 'GREATER_THAN', toValue(Math.floor(ms))), 'tombstones')).map((d) => d.id); },
    async getBets(ids) {
      const out = new Map();
      (await batchGet(ids.map((id) => 'bets/' + id))).forEach((d) => out.set(d.id, d));
      return out;
    },
    async findByExtIds(extIds) {
      const out = [];
      for (const part of chunks([...new Set(extIds)], 30)) {
        out.push(...await query(fieldFilter('extId', 'IN', { arrayValue: { values: part.map(toValue) } })));
      }
      return out;
    },
    async betsBetweenDates(from, to) {
      return query({ compositeFilter: { op: 'AND', filters: [
        fieldFilter('date', 'GREATER_THAN_OR_EQUAL', toValue(from)),
        fieldFilter('date', 'LESS_THAN_OR_EQUAL', toValue(to)),
      ] } });
    },
    async tombstoned(ids) {
      return new Set((await batchGet(ids.map((id) => 'tombstones/' + id))).map((d) => d.id));
    },
    async balance(accountId) { return getDoc('balances/' + accountId); },
    // Conta nova em Contas monitoradas (casa que ainda não tinha conta, fase 5). Grava na hora e só o campo "accounts",
    // mantendo as outras contas e o resto do documento.
    async addMonitorAccount(conta) {
      const atual = (await getDoc('settings/monitor')) || {};
      const contas = Array.isArray(atual.accounts) ? atual.accounts : [];
      if (contas.some((a) => a && a.id === conta.id)) return;
      await call('POST', `${root}:commit`, { writes: [{
        update: { name: name('settings/monitor'), fields: { accounts: toValue([...contas, conta]) } },
        updateMask: { fieldPaths: ['accounts'] },
      }] });
    },
    // Depósitos e saques lidos das casas (transacoes.mjs): grava na hora só o campo "txs" de settings/houses, mantendo o
    // resto do documento (ex.: "apagadas", os lançamentos lidos da casa que o Lucas apagou no app).
    async setHouseTxs(txs) {
      await call('POST', `${root}:commit`, { writes: [{
        update: { name: name('settings/houses'), fields: { txs: toValue(txs) } },
        updateMask: { fieldPaths: ['txs'] },
      }] });
    },

    create(bet) { ops.push({ update: { name: name('bets/' + bet.id), fields: toFields(bet) } }); },
    // Campo que está na máscara mas não vem em "fields" é apagado (é assim que a API REST apaga campo).
    update(id, fields, remove = []) {
      ops.push({
        update: { name: name('bets/' + id), fields: toFields(fields) },
        updateMask: { fieldPaths: [...Object.keys(fields), ...remove].map(fieldPath) },
        currentDocument: { exists: true },
      });
    },
    // Exclusão de vez (não há lixeira desde 5/dez/2026). Com o registro de exclusão (tombstones/{id}), como o app faz,
    // para os aparelhos apagarem também e nenhum coletor recriar a ficha. Só com o OK do Lucas (juntar-duplicadas.mjs).
    deleteBet(id, { tombstone = true, now = Date.now() } = {}) {
      ops.push({ delete: name('bets/' + id) });
      if (tombstone) ops.push({ update: { name: name('tombstones/' + id), fields: toFields({ deletedAt: Math.floor(now) }) } });
    },
    setBalance(accountId, data) { ops.push({ update: { name: name('balances/' + accountId), fields: toFields(data) } }); },
    saveState(key, value) {
      ops.push({ update: { name: name('monitor/state'), fields: { [key]: toValue(value) } }, updateMask: { fieldPaths: [fieldPath(key)] } });
    },
    async commit() {
      for (const part of chunks(ops.splice(0), 400)) await call('POST', `${root}:commit`, { writes: part });
    },
  };
}
