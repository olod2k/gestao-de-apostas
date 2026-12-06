// Testes da Central no Cloudflare sem internet: Telegram, Firestore e KV simulados.
// Rodar: cd central && npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { atender, agendado, criarContexto, igual } from '../src/index.mjs';
import { tratarUpdate, TECLADO } from '../src/comandos.mjs';
import { tudoTexto, listarCasas, agruparCasas } from '../src/tudo.mjs';
import { saldoMensagem, semanalMensagem, lancamento, estadoDaConta } from '../src/saldo.mjs';
import { historico } from '../src/dados.mjs';
import { abrirFirestore, esquecerSessao, descrever } from '../src/firebase.mjs';
import { contas, historicoMessage, periodo } from '../../monitor/relatorios.mjs';
import { FirestoreRestError, toValue, fromValue } from '../../monitor/firestore-rest.mjs';
import { botoesSaldo } from '../../monitor/formato.mjs';

const NOW = Date.parse('2026-12-06T15:00:00Z'); // domingo, 12h em Brasília
const CHAT = '123456';
const SEGREDO = 'segredo-do-webhook-abc123';
const UNTIL = Date.parse('2026-11-20T12:00:00Z'); // a unidade era R$ 5 antes disso; agora R$ 10
const BANKS = { list: [{ id: 'b1', name: 'Principal', amount: 1000, units: 100, hist: [{ until: UNTIL, uv: 5 }] }], active: 'b1' };
const ENV = { TELEGRAM_BOT_TOKEN: 'tok', TELEGRAM_CHAT_ID: CHAT, TELEGRAM_WEBHOOK_SECRET: SEGREDO, FIREBASE_REFRESH_TOKEN: 'refresh-xyz' };

const bet = (o) => Object.assign({ date: '2026-12-06', bookie: 'Stake', stake: 50, odd: 2, result: 'pendente', profit: 0, bankId: 'b1', createdAt: NOW - 3600e3, updatedAt: NOW - 3600e3 }, o);
const BETS = [
  bet({ id: 'a', result: 'win', profit: 50 }),
  bet({ id: 'b', result: 'loss', profit: -50, bookie: 'Cloudbet' }),
  bet({ id: 'c', result: 'halfwin', profit: 25, bookie: 'stake ' }), // mesma casa, escrita diferente
  bet({ id: 'd', result: 'void', profit: 0, bookie: 'Cloudbet' }),
  bet({ id: 'e', result: 'pendente', stake: 30, review: 'conferir' }),
  bet({ id: 'f', date: '2026-11-28', result: 'loss', profit: -20, stake: 20 }),
  bet({ id: 'g', date: '2026-11-10', result: 'cashout', profit: 10, stake: 40, bookie: 'Duel', createdAt: UNTIL - 864e5 }),
  bet({ id: 'h', date: '2026-01-05', result: 'win', profit: 100, stake: 100, bookie: 'Pinnacle', createdAt: UNTIL - 300 * 864e5 }),
  bet({ id: 'i', date: '2026-02-01', result: 'halfloss', profit: -15, stake: 30, bookie: 'Pinnacle', createdAt: UNTIL - 200 * 864e5, review: 'conferir' }),
  bet({ id: 'j', date: '2026-03-01', result: 'loss', profit: -10, stake: 10, bookie: '', createdAt: UNTIL - 100 * 864e5 }),
];

/* ------------------------------------------------------------------
   Firestore em memória, com a regra de índices vista no Firestore de verdade (6/dez/2026):
   contagem nunca pede índice; soma sem filtro de um campo só não pede; soma com filtro, ou duas somas, pedem índice
   composto com os campos do filtro e os somados (tem de existir no firestore.indexes.json).
   ------------------------------------------------------------------ */
const INDICES = JSON.parse(fs.readFileSync(new URL('../../firestore.indexes.json', import.meta.url), 'utf8')).indexes
  .map((i) => i.fields.map((f) => f.fieldPath).sort().join(','));

function casa(where, d) {
  if (!where) return true;
  if (where.compositeFilter) return where.compositeFilter.filters.every((f) => casa(f, d));
  const { field, op, value } = where.fieldFilter;
  const v = d[field.fieldPath];
  const x = fromValue(value);
  if (op === 'EQUAL') return v === x;
  if (op === 'IN') return v !== undefined && x.includes(v);
  if (op === 'LESS_THAN') return typeof v === typeof x && v < x;
  if (op === 'GREATER_THAN') return typeof v === typeof x && v > x;
  if (op === 'GREATER_THAN_OR_EQUAL') return typeof v === typeof x && v >= x;
  throw new Error('op ' + op);
}
const camposDoFiltro = (w) => (!w ? [] : w.compositeFilter ? w.compositeFilter.filters.flatMap(camposDoFiltro) : [w.fieldFilter.field.fieldPath]);

function memStore({ bets = BETS, settings = { banks: BANKS }, state = {}, balances = {}, tombstones = [] } = {}) {
  const docs = bets.map((b) => structuredClone(b));
  const st = {
    reads: 0, writes: [], aggs: [], indiceFaltando: [],
    houses: { data: settings.houses || null, updateTime: settings.houses ? 't1' : null },
    conflitoUmaVez: false,
  };
  const all = () => docs.filter((b) => true).map((b) => structuredClone(b));
  const store = {
    st,
    fieldFilter: (f, op, value) => ({ fieldFilter: { field: { fieldPath: f }, op, value } }),
    async setting(n) { st.reads++; return n === 'houses' ? st.houses.data : settings[n] || null; },
    async monitorSettings() { st.reads++; return settings.monitor || null; },
    async state() { st.reads++; return structuredClone(state); },
    async balances(ids) { st.reads += ids.length; return new Map(ids.filter((i) => balances[i]).map((i) => [i, balances[i]])); },
    async betsBetweenDates(a, z) { const r = all().filter((b) => b.date >= a && b.date <= z); st.reads += r.length; return r; },
    async allBets() { throw new Error('a Central nunca lê o histórico inteiro'); },
    async openBets() { const r = all().filter((b) => b.result === 'pendente'); st.reads += Math.max(1, r.length); return r; },
    async betsToReview() { const r = all().filter((b) => b.review === 'conferir'); st.reads += Math.max(1, r.length); return r; },
    async queryOrdered({ where, orderBy, limit, select, collectionId = 'bets' }) {
      let list = collectionId === 'tombstones' ? tombstones.map((t) => structuredClone(t)) : all();
      list = list.filter((d) => casa(where, d));
      if (orderBy) {
        const f = orderBy[0].field.fieldPath, desc = orderBy[0].direction === 'DESCENDING';
        list = list.filter((d) => d[f] !== undefined && d[f] !== null).sort((a, b) => (a[f] < b[f] ? -1 : a[f] > b[f] ? 1 : 0) * (desc ? -1 : 1));
      }
      if (limit) list = list.slice(0, limit);
      st.reads += Math.max(1, list.length);
      return select ? list.map((d) => Object.fromEntries([['id', d.id], ...select.map((k) => [k, d[k]])])) : list;
    },
    async aggregate(where, aggs) {
      st.reads++;
      const somas = Object.values(aggs).filter((a) => a.sum).map((a) => a.sum.field.fieldPath);
      const filtro = camposDoFiltro(where);
      if (somas.length && (filtro.length || somas.length > 1)) {
        const precisa = [...new Set([...filtro, ...somas])].sort().join(',');
        if (!INDICES.includes(precisa)) { st.indiceFaltando.push(precisa); throw new FirestoreRestError(400, 'FAILED_PRECONDITION'); }
      }
      st.aggs.push({ where, aggs });
      const list = all().filter((d) => casa(where, d));
      const out = {};
      for (const [k, a] of Object.entries(aggs)) {
        out[k] = a.count ? list.length : list.reduce((s, d) => s + (typeof d[a.sum.field.fieldPath] === 'number' ? d[a.sum.field.fieldPath] : 0), 0);
      }
      return out;
    },
    async docWithTime(rel) { st.reads++; assert.equal(rel, 'settings/houses'); return structuredClone(st.houses); },
    async setHouseTxsIfUnchanged(txs, updateTime) {
      if (st.conflitoUmaVez) { st.conflitoUmaVez = false; st.houses.updateTime = 't-outro'; throw new FirestoreRestError(400, 'FAILED_PRECONDITION'); }
      if (updateTime !== st.houses.updateTime) throw new FirestoreRestError(400, 'FAILED_PRECONDITION');
      st.writes.push({ txs: structuredClone(txs) });
      st.houses = { data: Object.assign({}, st.houses.data, { txs }), updateTime: 't' + (st.writes.length + 1) };
    },
    create() { throw new Error('a Central não cria fichas'); },
    update() { throw new Error('a Central não muda fichas'); },
    saveState() { throw new Error('a Central não grava monitor/state'); },
    commit() { throw new Error('a Central não grava fichas'); },
  };
  return store;
}

// KV do Cloudflare em memória.
function memKV() {
  const m = new Map();
  return { m, async get(k) { return m.has(k) ? m.get(k) : null; }, async put(k, v) { m.set(k, v); }, async delete(k) { m.delete(k); } };
}
// Telegram falso.
function fakeTg() {
  const t = {
    calls: [],
    async api(method, body) { t.calls.push({ method, body }); return method === 'getMe' ? { username: 'TesteBot' } : method === 'getWebhookInfo' ? { url: 'x', pending_update_count: 0 } : true; },
    async send(text, extra = {}) { t.calls.push({ method: 'sendMessage', body: Object.assign({ text }, extra) }); return { message_id: 1 }; },
  };
  t.sent = () => t.calls.filter((c) => c.method === 'sendMessage').map((c) => c.body);
  return t;
}
async function ctxDe({ store = memStore(), kvNs = memKV(), tg = fakeTg(), now = NOW, config, rate } = {}) {
  if (config) await kvNs.put('config', JSON.stringify(config));
  const ctx = await criarContexto(ENV, { kv: undefined, telegram: tg, abrirStore: async () => store, now: () => now, log: () => {}, fetch: async () => { throw new Error('sem internet no teste'); } });
  // KV pelo makeKV de verdade, sobre a memória
  const { makeKV, lerConfig } = await import('../src/kv.mjs');
  ctx.kv = makeKV(kvNs);
  ctx.config = await lerConfig(ctx.kv);
  if (rate) ctx.rate = rate;
  return { ctx, store, kvNs, tg };
}
const msg = (text, o = {}) => ({ update_id: 1, message: Object.assign({ message_id: 9, date: NOW / 1000 - 10, text, chat: { id: Number(CHAT), type: 'private' }, from: { id: Number(CHAT) } }, o) });
const toque = (data, markup) => ({ update_id: 2, callback_query: { id: 'q1', data, from: { id: Number(CHAT) }, message: { message_id: 5, chat: { id: Number(CHAT) }, reply_markup: markup } } });

/* ------------------------------------------------------------------ */

test('"Tudo" pela soma do Firestore bate com as contas do app sobre as mesmas fichas, sem ler as fichas', async () => {
  const store = memStore();
  const kvNs = memKV();
  const { makeKV } = await import('../src/kv.mjs');
  const r = await tudoTexto({ store, banksDoc: BANKS, kv: makeKV(kvNs), now: NOW });
  assert.deepEqual(store.st.indiceFaltando, [], 'nenhuma consulta pode pedir índice que não está no firestore.indexes.json');
  // O mesmo período pelo caminho das fichas (o do PC) dá os mesmos números gerais.
  const s = contas(BETS, (await import('../../monitor/formato.mjs')).makeBanks(BANKS));
  assert.equal(r.n, 10);
  const ref = historicoMessage({ periodo: periodo('tudo', NOW), banksDoc: BANKS, bets: BETS, conferirTotal: 2 });
  const geral = (t) => t.split('\n\n')[1]; // bloco geral (apostas, lucro, ROI, acerto, em aberto, conferir)
  assert.equal(geral(r.texto), geral(ref));
  assert.match(r.texto, /desde 05\/01\/2026/);
  assert.match(r.texto, new RegExp(`Lucro: <b>\\+R\\$ ${s.lucro.toFixed(2).replace('.', ',')}</b>`));
  // unidades pela unidade de cada época: h (R$ 100) e i (−R$ 15) e j (−R$ 10) e g (R$ 10) com R$ 5; o resto com R$ 10
  assert.ok(Math.abs(s.lucroU - ((100 - 15 - 10 + 10) / 5 + (50 - 50 + 25 + 0 - 20) / 10)) < 1e-9);
  // Por casa: Stake junta "Stake" e "stake "; ficha sem casa vai para "Sem casa"
  assert.match(r.texto, /<b>Stake<\/b>: 4 apostas · \+R\$ 55,00 \(\+5,50u\) · ROI \+45,8% · 1 em aberto · 1 p\/ conferir/);
  assert.match(r.texto, /<b>Pinnacle<\/b>: 2 apostas · \+R\$ 85,00 \(\+17,00u\)/);
  assert.match(r.texto, /<b>Sem casa<\/b>: 1 aposta/);
  assert.equal(r.completo, true);
  // custo: dezenas de leituras, não o histórico
  assert.ok(store.st.reads < 40, `leituras: ${store.st.reads}`);
});

test('"Tudo": se as casas não couberem no limite de 50 pedidos, as menores vão para "Outras casas" e o total continua exato', async () => {
  const store = memStore();
  const { makeKV } = await import('../src/kv.mjs');
  const kv = makeKV(memKV());
  await kv.put('casas', { at: NOW, grupos: agruparCasas(['Cloudbet', 'Duel', 'Pinnacle', 'Stake', 'stake ']).map((g) => Object.assign(g, { n: { stake: 4, cloudbet: 2, pinnacle: 2, duel: 1 }[g.chave] || 0 })) });
  const contador = { n: 50 - 6 - 4 }; // só cabem 2 casas (2 consultas cada, por causa da troca de unidade)
  const r = await tudoTexto({ store, banksDoc: BANKS, kv, contador, now: NOW });
  assert.equal(r.completo, false);
  assert.match(r.texto, /<b>Stake<\/b>: 4 apostas/);
  assert.match(r.texto, /<b>Outras 2 casas<\/b>: 4 apostas · −?\+?R\$/);
  assert.doesNotMatch(r.texto, /<b>Duel<\/b>/);
});

test('lista de casas pulando no índice: uma leitura por casa, só nomes em texto', async () => {
  const store = memStore();
  assert.deepEqual(await listarCasas(store), ['', 'Cloudbet', 'Duel', 'Pinnacle', 'Stake', 'stake ']);
  assert.deepEqual(agruparCasas(['Stake', 'stake ', 'Duel']).map((g) => g.chave), ['stake', 'duel']);
});

test('/historico: Semana pelas fichas do período e cache no KV quando nada mudou', async () => {
  const { ctx, store, tg } = await ctxDe();
  assert.equal(await tratarUpdate(ctx, toque('hist:semana')), 'semana');
  const t1 = tg.sent().at(-1);
  assert.match(t1.text, /Histórico: Últimos 7 dias/);
  assert.deepEqual(t1.reply_markup, TECLADO);
  const lidas = store.st.reads;
  await tratarUpdate(ctx, toque('hist:semana'));
  assert.equal(tg.sent().at(-1).text, t1.text);
  assert.ok(store.st.reads - lidas <= 3, 'do cache: só a marca dos dados e a banca');
});

test('/abertas e /saldo respondem; outra pessoa é ignorada; comando velho não é respondido', async () => {
  const monitor = { accounts: [{ id: 'acc-11111111', house: 'Stake', name: 'Stake principal', currency: 'BRL', collector: 'extensao' },
    { id: 'acc-22222222', house: 'Cloudbet', name: 'Cloudbet principal', currency: 'USDT', collector: 'api' }] };
  const aviso = { id: 'abc123', em: NOW - 7200e3, sobra: 500, moeda: 'BRL', sobraBRL: 500, sobraU: 50, taxa: 1, antes: 312.5, depois: 812.5 };
  const state = {
    'stake:acc-11111111': { at: NOW - 7200e3, conc: { moeda: 'BRL', ultima: { em: NOW - 7200e3, estado: 'diferenca', dif: 500, moeda: 'BRL' }, aviso } },
    'cloudbet:acc-22222222': { at: NOW - 600e3, conc: { moeda: 'USD', ultima: { em: NOW - 600e3, estado: 'espera', dif: 2, moeda: 'USDT' } } },
    'fora:cloudbet:acc-22222222': { em: NOW },
  };
  const balances = { 'acc-11111111': { amount: 812.5, currency: 'BRL', at: NOW - 7200e3 }, 'acc-22222222': { amount: 120.5, currency: 'USDT', at: NOW - 600e3 } };
  const store = memStore({ settings: { banks: BANKS, monitor }, state, balances });
  const { ctx, tg } = await ctxDe({ store, rate: async () => 5.4 });
  assert.equal(await tratarUpdate(ctx, msg('/abertas')), 'abertas');
  assert.match(tg.sent().at(-1).text, /Em aberto: 1 aposta/);
  assert.equal(await tratarUpdate(ctx, msg('/saldo')), 'saldo');
  const s = tg.sent().at(-1);
  assert.match(s.text, /<b>Stake principal<\/b>: R\$ 812,50 · lido hoje às 10:00/);
  assert.match(s.text, /"Saldo não bate" sem resposta: sobrou R\$ 500,00 em hoje às 10:00/);
  assert.match(s.text, /<b>Cloudbet principal<\/b>: 120,50 USDT \(≈ R\$ 650,70\)/);
  assert.match(s.text, /⏳ diferença de 2,00 USDT \(≈ R\$ 10,80\) esperando a próxima leitura/);
  assert.match(s.text, /Total nas casas:<\/b> ≈ R\$ 1\.463,20/);
  assert.deepEqual(s.reply_markup.inline_keyboard[0].map((b) => b.callback_data), ['sd:dep:acc-11111111:abc123', 'sd:bon:acc-11111111:abc123', 'sd:ign:acc-11111111:abc123']);
  // outra pessoa, grupo e comando velho
  const n = tg.sent().length;
  assert.equal(await tratarUpdate(ctx, msg('/saldo', { from: { id: 999 } })), 'ignorada');
  assert.equal(await tratarUpdate(ctx, msg('/saldo', { chat: { id: Number(CHAT), type: 'group' } })), 'ignorada');
  assert.equal(await tratarUpdate(ctx, msg('/saldo', { date: NOW / 1000 - 600 })), 'velha');
  assert.equal(await tratarUpdate(ctx, { update_id: 3, callback_query: { id: 'x', data: 'saldo', from: { id: 999 }, message: { message_id: 1, chat: { id: 999 } } } }), 'ignorada');
  assert.equal(tg.sent().length, n);
});

test('botões do "Saldo não bate": Depósito pede confirmação; em produção grava com cópia de segurança; repetido não grava de novo', async () => {
  const monitor = { accounts: [{ id: 'acc-22222222', house: 'Cloudbet', name: 'Cloudbet principal', currency: 'USDT', collector: 'api' }] };
  const aviso = { id: 'abc123', em: NOW - 7200e3, sobra: 100, moeda: 'USDT', sobraBRL: 540, sobraU: 54, taxa: 5.4 };
  const state = { 'cloudbet:acc-22222222': { at: NOW, conc: { moeda: 'USD', aviso } } };
  const houses = { txs: [{ id: 'm1', house: 'Stake', type: 'dep', amount: 100, date: '2026-12-01' }], apagadas: ['x'] };
  const store = memStore({ settings: { banks: BANKS, monitor, houses }, state });
  store.st.conflitoUmaVez = true; // o app grava a lista no meio: lê de novo e tenta outra vez
  const { ctx, tg, kvNs } = await ctxDe({ store, config: { modo: 'producao' } });
  const markup = { inline_keyboard: [botoesSaldo('acc-22222222', aviso)] };
  assert.equal(await tratarUpdate(ctx, toque('sd:saq:acc-22222222:abc123', markup)), 'saldo-saq');
  assert.match(tg.sent().at(-1).text, /"Saque" não combina com esse aviso \(sobrou dinheiro\)/);
  assert.equal(await tratarUpdate(ctx, toque('sd:dep:acc-22222222:abc123', markup)), 'saldo-dep');
  const pedido = tg.sent().at(-1);
  assert.match(pedido.text, /Registrar em Banca e dados → Saldo por casa\?\n📥 Depósito de R\$ 540,00 \(100,00 USDT\) na Cloudbet em 06\/12/);
  assert.equal(store.st.writes.length, 0, 'o primeiro toque não grava nada');
  assert.deepEqual(pedido.reply_markup.inline_keyboard[0].map((b) => b.callback_data), ['sc:dep:acc-22222222:abc123', 'sx:acc-22222222:abc123']);
  assert.equal(await tratarUpdate(ctx, toque('sc:dep:acc-22222222:abc123')), 'saldo-confirmado');
  assert.equal(store.st.writes.length, 1);
  const txs = store.st.writes[0].txs;
  assert.equal(txs.length, 2);
  assert.deepEqual(txs[1], { id: 'bot-abc123-dep', house: 'Cloudbet', type: 'dep', amount: 540, date: '2026-12-06', account: 'Cloudbet principal', source: 'bot',
    orig: { currency: 'USDT', amount: 100, rate: 5.4 } });
  assert.equal(store.st.houses.data.apagadas[0], 'x', 'o resto do documento fica');
  const backups = [...kvNs.m.keys()].filter((k) => k.startsWith('backup:houses:'));
  assert.ok(backups.length >= 1);
  assert.deepEqual(JSON.parse(kvNs.m.get(backups[0])).txs, houses.txs, 'cópia da lista antes de mudar');
  assert.match(tg.sent().at(-1).text, /✅ 📥 Depósito de R\$ 540,00/);
  // tocar de novo: já respondido, nada gravado
  await tratarUpdate(ctx, toque('sc:dep:acc-22222222:abc123'));
  await tratarUpdate(ctx, toque('sd:bon:acc-22222222:abc123'));
  assert.equal(store.st.writes.length, 1);
  assert.match(tg.sent().at(-1).text, /já foi respondido: Depósito/);
});

test('botões no modo de teste e Ignorar: nada é gravado no Firestore', async () => {
  const monitor = { accounts: [{ id: 'acc-11111111', house: 'Stake', name: 'Stake principal', currency: 'BRL', collector: 'extensao' }] };
  const aviso = { id: 'zz9', em: NOW, sobra: -80, moeda: 'BRL', sobraBRL: -80, sobraU: -8, taxa: 1 };
  const store = memStore({ settings: { banks: BANKS, monitor, houses: { txs: [] } }, state: { 'stake:acc-11111111': { at: NOW, conc: { aviso } } } });
  const { ctx, tg, kvNs } = await ctxDe({ store }); // modo de teste (padrão)
  await tratarUpdate(ctx, toque('sd:saq:acc-11111111:zz9'));
  assert.match(tg.sent().at(-1).text, /Modo de teste: nada será gravado/);
  await tratarUpdate(ctx, toque('sc:saq:acc-11111111:zz9'));
  assert.match(tg.sent().at(-1).text, /🧪 Teste: gravaria 📤 Saque de R\$ 80,00 na Stake em 06\/12/);
  assert.equal(store.st.writes.length, 0);
  // /teste_saldo: exemplo que vive só no KV
  assert.equal(await tratarUpdate(ctx, msg('/teste_saldo')), 'teste-saldo');
  const ex = tg.sent().at(-1);
  const id = ex.reply_markup.inline_keyboard[0][0].callback_data.split(':')[3];
  await tratarUpdate(ctx, toque(`sd:ign:teste:${id}`, ex.reply_markup));
  assert.match(tg.sent().at(-1).text, /🧪 Teste: Aviso de Conta de teste ignorado/);
  // Ignorar de verdade (produção): guarda a resposta só no KV
  ctx.config.modo = 'producao';
  await tratarUpdate(ctx, toque('sd:ign:acc-11111111:zz9', { inline_keyboard: [botoesSaldo('acc-11111111', aviso), [{ text: 'Outro', callback_data: 'sd:ign:acc-3:yy' }]] }));
  assert.equal(store.st.writes.length, 0);
  assert.equal(JSON.parse(kvNs.m.get('sd:zz9')).acao, 'ign');
  const edit = tg.calls.filter((c) => c.method === 'editMessageReplyMarkup').at(-1);
  assert.deepEqual(edit.body.reply_markup.inline_keyboard.map((r) => r[0].text), ['Outro'], 'tira só a linha do aviso respondido');
});

test('lançamento no formato do app: bônus vira type "bonus"; em reais sem orig', () => {
  const t = lancamento('bon', { house: 'Stake', name: 'Stake principal' }, { id: 'k', em: NOW, sobra: 20, moeda: 'BRL', sobraBRL: 20 });
  assert.deepEqual(t, { id: 'bot-k-bon', house: 'Stake', type: 'bonus', amount: 20, date: '2026-12-06', account: 'Stake principal', source: 'bot' });
  assert.equal(estadoDaConta({ 'fora:cloudbet:a1': { at: 9 }, 'cloudbet:a1': { at: 5, conc: 1 } }, 'a1').conc, 1);
});

test('coletor parado: avisa uma vez e repete depois de 24 h; casas da extensão não contam; nada grava no Firestore', async () => {
  const monitor = { accounts: [{ id: 'acc-1', house: 'Cloudbet', name: 'Cloudbet principal', collector: 'api' }, { id: 'acc-2', house: 'Stake', name: 'Stake principal', collector: 'robo' }] };
  const state = { 'cloudbet:acc-1': { at: NOW - 40 * 3600e3 }, 'stake:acc-2': { at: NOW - 400 * 3600e3 } };
  const store = memStore({ settings: { banks: BANKS, monitor }, state });
  const kvNs = memKV();
  const tg = fakeTg();
  const deps = { kv: undefined, telegram: tg, abrirStore: async () => store, log: () => {} };
  const { makeKV } = await import('../src/kv.mjs');
  const kv = makeKV(kvNs);
  const r1 = await agendado('41 0,12,18 * * *', ENV, Object.assign({}, deps, { kv, now: () => NOW }));
  assert.deepEqual(r1, { parados: 1, avisados: 1 });
  assert.match(tg.sent()[0].text, /^🧪 <i>Teste da Central<\/i>\n⏸️ <b>Cloudbet principal<\/b>: o coletor não roda há 40 h/);
  await agendado('41 0,12,18 * * *', ENV, Object.assign({}, deps, { kv, now: () => NOW + 6 * 3600e3 }));
  assert.equal(tg.sent().length, 1, 'não repete no mesmo dia');
  await agendado('41 0,12,18 * * *', ENV, Object.assign({}, deps, { kv, now: () => NOW + 25 * 3600e3 }));
  assert.equal(tg.sent().length, 2, 'repete depois de 24 h');
  assert.ok(kvNs.m.get('casas'), 'aproveitou para guardar a lista de casas do "Tudo"');
});

test('resumo do dia desligado de fábrica; /resumo liga e desliga; agendamento semanal guarda a base da comparação', async () => {
  const monitor = { accounts: [{ id: 'acc-1', house: 'Stake', name: 'Stake principal', collector: 'extensao' }] };
  const store = memStore({ settings: { banks: BANKS, monitor, houses: { txs: [{ house: 'Stake', type: 'dep', amount: 100, date: '2026-12-02' }] } },
    balances: { 'acc-1': { amount: 900, currency: 'BRL', at: NOW } } });
  const kvNs = memKV();
  const tg = fakeTg();
  const { makeKV } = await import('../src/kv.mjs');
  const kv = makeKV(kvNs);
  const deps = { kv, telegram: tg, abrirStore: async () => store, log: () => {}, now: () => NOW };
  assert.deepEqual(await agendado('0 2 * * *', ENV, deps), { desligado: true });
  assert.equal(tg.sent().length, 0);
  const ctx = await criarContexto(ENV, deps);
  assert.equal(await tratarUpdate(ctx, msg('/resumo')), 'resumo');
  assert.match(tg.sent().at(-1).text, /Resumo de domingo, 06\/12[\s\S]*Resumo automático das 23h: desligado/);
  assert.equal(await tratarUpdate(ctx, toque('cfg:resumo:on')), 'resumo-ligado');
  assert.equal(JSON.parse(kvNs.m.get('config')).resumoDiario, true);
  const r = await agendado('0 2 * * *', ENV, Object.assign({}, deps, { now: () => NOW + 12 * 3600e3 }));
  assert.equal(r.apostas, 5); // a, b, c, d, e (dia 06/12)
  // semanal (domingo 21h): guarda os saldos; o da semana seguinte compara
  await agendado('0 0 * * MON', ENV, deps);
  const sem = tg.sent().at(-1).text;
  assert.match(sem, /Saldo da semana<\/b>\n30\/11 a 06\/12/);
  assert.match(sem, /<b>Stake principal<\/b>: R\$ 900,00\n   apostas \+R\$ 75,00 · depósitos\/bônus \+R\$ 100,00/);
  assert.equal(JSON.parse(kvNs.m.get('semanal:saldos')).contas['acc-1'].amount, 900);
  const store2 = memStore({ settings: { banks: BANKS, monitor }, balances: { 'acc-1': { amount: 1000, currency: 'BRL', at: NOW + 7 * 864e5 } } });
  await agendado('0 0 * * MON', ENV, Object.assign({}, deps, { abrirStore: async () => store2, now: () => NOW + 7 * 864e5 }));
  assert.match(tg.sent().at(-1).text, /R\$ 1\.000,00 \(\+R\$ 100,00 desde 06\/12\)/);
});

test('webhook: sem o cabeçalho secreto do Telegram responde 401 e não faz nada; com ele, responde 200 e trabalha depois', async () => {
  const tg = fakeTg();
  const store = memStore();
  const deps = { kv: (await import('../src/kv.mjs')).makeKV(memKV()), telegram: tg, abrirStore: async () => store, log: () => {}, now: () => NOW };
  const pedido = (h) => new Request('https://central.exemplo.workers.dev/telegram', { method: 'POST', headers: h, body: JSON.stringify(msg('/historico')) });
  assert.equal((await atender(pedido({}), ENV, undefined, deps)).status, 401);
  assert.equal((await atender(pedido({ 'x-telegram-bot-api-secret-token': 'errado' }), ENV, undefined, deps)).status, 401);
  const fila = [];
  const r = await atender(pedido({ 'x-telegram-bot-api-secret-token': SEGREDO }), ENV, (p) => fila.push(p), deps);
  assert.equal(r.status, 200);
  await Promise.all(fila);
  assert.match(tg.sent()[0].text, /Escolha o período/);
  // a mesma atualização de novo (o Telegram reenviou): não responde duas vezes
  await atender(pedido({ 'x-telegram-bot-api-secret-token': SEGREDO }), ENV, (p) => fila.push(p), deps);
  await Promise.all(fila);
  assert.equal(tg.sent().length, 1);
  assert.equal((await atender(new Request('https://x/', { method: 'GET' }), ENV, undefined, deps)).status, 200);
  assert.equal((await atender(new Request('https://x/qualquer', { method: 'POST' }), ENV, undefined, deps)).status, 404);
});

test('admin: só com a chave; ligar põe o webhook com o segredo, o menu só na conversa do Lucas e o modo', async () => {
  const tg = fakeTg();
  const kvNs = memKV();
  const deps = { kv: (await import('../src/kv.mjs')).makeKV(kvNs), telegram: tg, abrirStore: async () => memStore(), log: () => {}, now: () => NOW,
    fetch: async (url) => { assert.match(String(url), /securetoken/); return new Response(JSON.stringify({ id_token: 'id', refresh_token: 'r', expires_in: '3600', user_id: 'u1' })); } };
  const pedido = (rota, chave, corpo = {}) => new Request('https://central.exemplo.workers.dev/admin/' + rota, { method: 'POST', headers: chave ? { 'x-central-chave': chave } : {}, body: JSON.stringify(corpo) });
  assert.equal((await atender(pedido('ligar', ''), ENV, undefined, deps)).status, 401);
  assert.equal((await atender(pedido('ligar', 'errada'), ENV, undefined, deps)).status, 401);
  esquecerSessao();
  // segredo do bot trocado e o Cloudflare ainda com o token anterior: não liga nada no bot errado (o instalador repete)
  const errado = await atender(pedido('ligar', SEGREDO, { modo: 'producao', bot: '@OutroBot' }), ENV, undefined, deps);
  assert.equal(errado.status, 409);
  assert.equal(tg.calls.some((c) => c.method === 'setWebhook'), false);
  assert.equal(kvNs.m.has('config'), false);
  const r = await (await atender(pedido('ligar', SEGREDO, { modo: 'teste', bot: 'testebot' }), ENV, undefined, deps)).json();
  assert.deepEqual({ ok: r.ok, bot: r.bot, modo: r.modo, login: r.login, chat: r.chat }, { ok: true, bot: '@TesteBot', modo: 'teste', login: 'ok', chat: 'ok' });
  const wh = tg.calls.find((c) => c.method === 'setWebhook').body;
  assert.deepEqual(wh, { url: 'https://central.exemplo.workers.dev/telegram', secret_token: SEGREDO, allowed_updates: ['message', 'callback_query'], drop_pending_updates: true, max_connections: 5 });
  assert.deepEqual(tg.calls.find((c) => c.method === 'setMyCommands').body.scope, { type: 'chat', chat_id: CHAT });
  assert.equal(JSON.parse(kvNs.m.get('config')).modo, 'teste');
  assert.doesNotMatch(JSON.stringify(r), /tok|refresh|segredo/i, 'a resposta não traz segredos');
  const rod = await (await atender(pedido('rodar', SEGREDO, { tarefa: 'resumo' }), ENV, undefined, deps)).json();
  // rodado à mão (instalar-central.ps1 -Rodar): manda mesmo com o automático desligado, com o aviso 🧪 do teste
  assert.equal(rod.resultado, 'resumo do dia (5 apostas)');
  assert.match(tg.sent().at(-1).text, /^🧪 <i>Teste da Central<\/i>\n[\s\S]*O resumo automático das 23h está desligado/);
  // o semanal rodado à mão não guarda a base da comparação de domingo; /parado à mão sempre responde
  await atender(pedido('rodar', SEGREDO, { tarefa: 'semanal' }), ENV, undefined, deps);
  assert.equal(kvNs.m.has('semanal:saldos'), false);
  const par = await (await atender(pedido('rodar', SEGREDO, { tarefa: 'parado' }), ENV, undefined, deps)).json();
  assert.equal(par.resultado, 'coletor parado: 0 parados, 0 avisado(s)');
  assert.match(tg.sent().at(-1).text, /Nenhum coletor automático/);
  const des = await (await atender(pedido('desligar', SEGREDO), ENV, undefined, deps)).json();
  assert.equal(des.webhook, 'desligado');
  assert.ok(tg.calls.some((c) => c.method === 'deleteWebhook'));
});

test('login: só o token de renovação; o idToken fica na memória e é renovado antes de vencer; erros viram frases', async () => {
  esquecerSessao();
  let pedidos = 0;
  const fetchFn = async (url, o) => {
    pedidos++;
    assert.match(String(url), /securetoken\.googleapis\.com\/v1\/token\?key=/); // https:// ou o emulador

    assert.match(o.body, /grant_type=refresh_token&refresh_token=refresh-xyz/);
    return new Response(JSON.stringify({ id_token: 'id' + pedidos, refresh_token: 'refresh-xyz', expires_in: '3600', user_id: 'uid-1' }));
  };
  let t = NOW;
  const s1 = await abrirFirestore(ENV, { fetchFn, now: () => t });
  await abrirFirestore(ENV, { fetchFn, now: () => t + 10 * 60e3 });
  assert.equal(pedidos, 1, 'reaproveita o idToken');
  t += 3600e3; // venceu
  await abrirFirestore(ENV, { fetchFn, now: () => t });
  assert.equal(pedidos, 2);
  assert.equal(s1.uid, 'uid-1');
  esquecerSessao();
  await assert.rejects(abrirFirestore(ENV, { fetchFn: async () => new Response(JSON.stringify({ error: { message: 'INVALID_REFRESH_TOKEN' } }), { status: 400 }) }),
    (e) => /TrocarLogin/.test(descrever(e)));
  await assert.rejects(abrirFirestore({}, {}), (e) => /instalar-central/.test(descrever(e)));
  assert.match(descrever(new FirestoreRestError(400, 'FAILED_PRECONDITION')), /firestore:indexes/);
  assert.match(descrever(new FirestoreRestError(429)), /cota grátis/);
  esquecerSessao();
});

test('comparação do segredo e botões do saldo dentro do limite do Telegram', () => {
  assert.equal(igual('abc', 'abc'), true);
  assert.equal(igual('abc', 'abd'), false);
  assert.equal(igual('', ''), false);
  assert.equal(igual(null, 'x'), false);
  const linha = botoesSaldo('acc-12345678', { id: Math.floor(NOW).toString(36), sobra: 10 });
  assert.ok(linha.every((b) => new TextEncoder().encode(b.callback_data).length <= 64));
  assert.equal(botoesSaldo('x'.repeat(60), { id: 'abc', sobra: 1 }), null);
  assert.equal(botoesSaldo('a', { id: 'abc', sobra: 0 }), null);
});

test('depósito já registrado (lido da casa ou à mão): o primeiro toque avisa antes de lançar outro; aviso com mais de 30 dias some do /saldo', async () => {
  const { parecido } = await import('../src/saldo.mjs');
  const t = { id: 'bot-k-dep', house: 'Stake', type: 'dep', amount: 300, date: '2026-12-06' };
  assert.equal(parecido([{ id: 'x', house: 'Stake.com', type: 'dep', amount: 299, date: '2026-12-04' }], t).id, 'x');
  assert.equal(parecido([{ id: 'x', house: 'Stake', type: 'saq', amount: 300, date: '2026-12-06' }], t), null, 'outro tipo');
  assert.equal(parecido([{ id: 'x', house: 'Stake', type: 'dep', amount: 300, date: '2026-12-01' }], t), null, 'muito antes');
  assert.equal(parecido([{ id: 'x', house: 'Duel', type: 'dep', amount: 300, date: '2026-12-06' }], t), null, 'outra casa');
  const monitor = { accounts: [{ id: 'acc-11111111', house: 'Stake', name: 'Stake principal', currency: 'BRL', collector: 'extensao' }] };
  const aviso = { id: 'qq1', em: NOW, sobra: 300, moeda: 'BRL', sobraBRL: 300, sobraU: 30, taxa: 1 };
  const houses = { txs: [{ id: 'ext-stake-77', house: 'Stake', type: 'dep', amount: 300, date: '2026-12-05', extId: '77', source: 'extensao' }] };
  const store = memStore({ settings: { banks: BANKS, monitor, houses }, state: { 'stake:acc-11111111': { at: NOW, conc: { aviso } } } });
  const { ctx, tg } = await ctxDe({ store, config: { modo: 'producao' } });
  await tratarUpdate(ctx, toque('sd:dep:acc-11111111:qq1'));
  const m = tg.sent().at(-1);
  assert.match(m.text, /⚠️ Já existe um parecido: 📥 Depósito de R\$ 300,00 na Stake em 05\/12 \(lido da casa\)/);
  assert.equal(m.reply_markup.inline_keyboard[0][0].text, 'Registrar mesmo assim');
  assert.equal(store.st.writes.length, 0);
  // 31 dias depois o aviso não aparece mais como "sem resposta"
  const { ctx: ctx2, tg: tg2 } = await ctxDe({ store, now: NOW + 31 * 864e5 });
  await tratarUpdate(ctx2, Object.assign(msg('/saldo'), { message: Object.assign(msg('/saldo').message, { date: (NOW + 31 * 864e5) / 1000 }) }));
  assert.doesNotMatch(tg2.sent().at(-1).text, /sem resposta/);
});

test('ligar com um bot que o Lucas ainda não abriu: não dá erro, diz para tocar em Começar; o /start põe o menu', async () => {
  const { TelegramError } = await import('../../monitor/formato.mjs');
  const tg = fakeTg();
  const api = tg.api;
  tg.api = async (method, body) => { if (method === 'setMyCommands' || method === 'sendMessage') { tg.calls.push({ method, body, falhou: true }); throw new TelegramError(400); } return api(method, body); };
  tg.send = async () => { throw new TelegramError(400); };
  const kvNs = memKV();
  const deps = { kv: (await import('../src/kv.mjs')).makeKV(kvNs), telegram: tg, abrirStore: async () => memStore(), log: () => {}, now: () => NOW,
    fetch: async () => new Response(JSON.stringify({ id_token: 'id', refresh_token: 'r', expires_in: '3600', user_id: 'u1' })) };
  esquecerSessao();
  const r = await atender(new Request('https://c.exemplo.workers.dev/admin/ligar', { method: 'POST', headers: { 'x-central-chave': SEGREDO }, body: '{}' }), ENV, undefined, deps);
  assert.equal(r.status, 200);
  const j = await r.json();
  assert.equal(j.ok, true);
  assert.equal(j.chat, 'abra o bot no Telegram e toque em Começar (/start)');
  assert.ok(tg.calls.some((c) => c.method === 'setWebhook'), 'o webhook fica ligado');
  assert.equal(JSON.parse(kvNs.m.get('config')).modo, 'teste');
  // depois do Começar: o /start põe o menu na conversa e responde
  const tg2 = fakeTg();
  const ctx = await criarContexto(ENV, Object.assign({}, deps, { telegram: tg2 }));
  assert.equal(await tratarUpdate(ctx, msg('/start')), 'ajuda');
  assert.deepEqual(tg2.calls.find((c) => c.method === 'setMyCommands').body.scope, { type: 'chat', chat_id: CHAT });
  assert.match(tg2.sent().at(-1).text, /Comandos:/);
  esquecerSessao();
});
