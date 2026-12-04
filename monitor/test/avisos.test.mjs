// Testes da fase 3 (avisos no Telegram) sem internet: Telegram, Cloudbet e Firestore simulados.
// Rodar: cd monitor && node --test test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runCollector } from '../comum.mjs';
import {
  makeTelegram, TelegramError, describeTelegram, coletaMessage, limitAlerts, avisosDaColeta, openAvisos, makeBanks, weekStart,
  moedaS, resumoCasa, saldoTexto,
} from '../avisos.mjs';
import { main as cloudbetMain, CloudbetError, isGrave } from '../cloudbet.mjs';
import { main as resumoMain, resumoMessage, collectors, stopped } from '../resumo.mjs';
import { LoginError } from '../firestore-rest.mjs';

// Firestore em memória com a mesma interface do firestore.mjs (mais setting/betsToReview da fase 3).
function memStore({ bets = [], settings = {}, state = {} } = {}) {
  const db = { bets: new Map(bets.map((b) => [b.id, structuredClone(b)])), balances: new Map(), state: structuredClone(state), settings: structuredClone(settings) };
  const ops = [];
  const all = () => [...db.bets.values()].map((b) => structuredClone(b));
  const s = {
    db,
    async monitorSettings() { return db.settings.monitor || null; },
    async setting(name) { return db.settings[name] || null; },
    async state() { return structuredClone(db.state); },
    async getBets(ids) { const m = new Map(); ids.forEach((id) => db.bets.has(id) && m.set(id, structuredClone(db.bets.get(id)))); return m; },
    async findByExtIds(ext) { return all().filter((b) => ext.includes(b.extId)); },
    async betsBetweenDates(a, z) { return all().filter((b) => b.date >= a && b.date <= z); },
    async betsToReview() { return all().filter((b) => b.review === 'conferir'); },
    async tombstoned() { return new Set(); },
    async balance(id) { return db.balances.get(id) || null; },
    create(bet) { ops.push(() => db.bets.set(bet.id, structuredClone(bet))); },
    update(id, f, remove = []) { ops.push(() => { const d = Object.assign(db.bets.get(id), structuredClone(f)); remove.forEach((k) => delete d[k]); }); },
    setBalance(id, data) { ops.push(() => db.balances.set(id, data)); },
    saveState(key, value) { ops.push(() => { db.state[key] = structuredClone(value); }); },
    async commit() { ops.splice(0).forEach((fn) => fn()); },
  };
  return s;
}

const T0 = Date.parse('2026-11-30T21:15:30Z'); // 18:15 de segunda-feira em Brasília
const DIA = '2026-11-30';
const ACCOUNT = { id: 'acc1', house: 'Cloudbet', name: 'Cloudbet principal', bankId: 'b1', currency: 'USDT', collector: 'api' };
const BANKS = { list: [{ id: 'b1', name: 'Principal', amount: 1000, units: 100 }], active: 'b1' }; // unidade = R$ 10
const RATE = 5;
const rate = async () => RATE;
const houseBet = (o = {}) => Object.assign({ extId: 'r-1', placedAt: T0, event: 'Flamengo v Palmeiras', market: 'Resultado final: Flamengo', sport: 'Futebol',
  odd: 2, currency: 'USDT', stake: 10, payout: 0, status: 'pendente' }, o);
const run = (store, bets, extra = {}) => runCollector(Object.assign({ key: 'cloudbet:acc1', account: ACCOUNT, bets, store, rate, now: T0 + 60000 }, extra));
const ficha = (o = {}) => Object.assign({ id: 'f1', date: DIA, bookie: 'Cloudbet', team1: 'Flamengo', team2: 'Palmeiras', teams: 'Flamengo x Palmeiras',
  market: 'Ambas marcam', odd: 2, stake: 50, result: 'pendente', profit: 0, bankId: 'b1', createdAt: T0 - 3600e3, updatedAt: T0 }, o);
const tmpFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'avisos-')), 'avisos.json');

// Telegram falso: guarda as mensagens; "fail" faz a próxima chamada falhar.
function fakeTelegram() {
  const t = { sent: [], fail: null, async send(text) { if (t.fail) { const e = t.fail; throw e; } t.sent.push(text); return {}; } };
  return t;
}

test('runCollector devolve os eventos: aposta nova, liquidada e ficha do Lucas que a casa liquidou', async () => {
  const st = memStore({ bets: [ficha({ id: 'm1', odd: 3, stake: 51, market: 'Over 2.5' })] });
  let n = await run(st, [houseBet()]);
  assert.deepEqual(n.eventos.map((e) => [e.tipo, e.conferir, e.ficha.id, e.ficha.result]), [['nova', false, 'ext-cloudbet-r-1', 'pendente']]);
  assert.equal(n.eventos[0].ficha.stake, 50);

  n = await run(st, [houseBet({ status: 'win', payout: 20 })], { now: T0 + 120000 });
  assert.deepEqual(n.eventos.map((e) => [e.tipo, e.ficha.id, e.ficha.result, e.ficha.profit]), [['liquidada', 'ext-cloudbet-r-1', 'win', 50]]);
  assert.equal(n.eventos[0].ficha.teams, 'Flamengo x Palmeiras', 'a ficha do evento traz o jogo');

  // Casa com a ficha m1 (feita à mão, pendente) já liquidada na casa → aviso de green.
  n = await run(st, [houseBet({ extId: 'r-2', odd: 3, stake: 10.2, status: 'loss' })], { now: T0 + 180000 });
  assert.equal(n.casadas, 1);
  assert.deepEqual(n.eventos.map((e) => [e.tipo, e.ficha.id, e.ficha.result]), [['liquidada', 'm1', 'loss']]);

  // Ficha casada ainda pendente, sem dúvida: não avisa (o Lucas mesmo registrou).
  const st2 = memStore({ bets: [ficha({ id: 'm2' })] });
  n = await run(st2, [houseBet()]);
  assert.equal(n.casadas, 1);
  assert.deepEqual(n.eventos, []);
});

test('mensagem do coletor: valores em R$ e unidades, HTML escapado, selo conferir e limite de tamanho', () => {
  const banks = makeBanks(BANKS);
  const eventos = [
    { tipo: 'nova', conferir: false, ficha: ficha({ stake: 53.23458, teams: 'A <b> & B', createdAt: T0 }) },
    { tipo: 'liquidada', conferir: true, ficha: ficha({ result: 'win', profit: 45.3 }) },
    { tipo: 'liquidada', conferir: false, ficha: ficha({ result: 'loss', profit: -50 }) },
  ];
  const text = coletaMessage({ conta: 'Cloudbet <principal>', eventos, banks, limites: ['⛔ limite'], hoje: ['📅 Hoje: +R$ 1,00'] });
  assert.match(text, /^<b>Cloudbet &lt;principal&gt;<\/b>/);
  assert.match(text, /🆕 <b>Aposta nova<\/b>\nA &lt;b&gt; &amp; B\nAmbas marcam @ 2,00\nStake R\$ 53,23 \(5,32u\)/);
  assert.match(text, /<b>✅ Green<\/b> \+R\$ 45,30 \(\+4,53u\)/);
  assert.match(text, /<b>❌ Red<\/b> -R\$ 50,00 \(-5,00u\)/);
  assert.match(text, /selo "conferir"/);
  assert.match(text, /⛔ limite\n\n📅 Hoje/);
  assert.equal(coletaMessage({ conta: 'x', eventos: [], banks }), null, 'nada mudou: nada a avisar');

  const many = Array.from({ length: 40 }, (_, i) => ({ tipo: 'nova', conferir: false, ficha: ficha({ id: 'x' + i, market: 'M'.repeat(200) }) }));
  const long = coletaMessage({ conta: 'x', eventos: many, banks });
  assert.ok(long.length <= 3900);
  assert.match(long, /e mais 28|continua no app/);
  assert.match(coletaMessage({ conta: 'Stake', primeira: true, n: { novas: 3, casadas: 1, conferir: 0 } }), /primeira leitura do histórico concluída\. 3 fichas novas, 1 ligada/);
});

test('resumo da casa no começo da mensagem: lidas, novas, liquidadas e saldo (lido agora, guardado antes ou não lido)', async () => {
  assert.equal(moedaS(812.5, 'BRL'), 'R$ 812,50');
  assert.equal(moedaS(12.3, 'USD'), 'US$ 12,30');
  assert.equal(moedaS(77.5, 'USDT'), '77,50 USDT');
  assert.equal(moedaS(0.0123, 'BTC'), '0,0123 BTC');
  // liquidadas = as que a casa liquidou agora + as novas que já vieram liquidadas (ficha do Lucas só ligada não conta)
  const n = { novas: 2, eventos: [
    { tipo: 'nova', ficha: ficha({ result: 'win' }) }, { tipo: 'nova', ficha: ficha() },
    { tipo: 'liquidada', ficha: ficha({ result: 'loss' }) }, { tipo: 'casada', ficha: ficha({ result: 'win' }) },
  ] };
  assert.equal(resumoCasa({ conta: 'Stake principal', casa: 'Stake', lidas: 20, n, saldo: 'saldo R$ 1,00' }),
    '📥 <b>Stake principal</b>\n20 apostas lidas · 2 novas · 2 liquidadas · saldo R$ 1,00');
  // nome da conta que não diz a casa: a casa vai junto; HTML escapado
  assert.equal(resumoCasa({ conta: 'Conta <2>', casa: 'Duel', lidas: 1, n: {} }), '📥 <b>Duel · Conta &lt;2&gt;</b>\n1 aposta lida · 0 novas · 0 liquidadas');

  const st = memStore();
  assert.equal(await saldoTexto({ store: st, account: ACCOUNT, n: { balance: { amount: 10, currency: 'USDT' } }, rate, now: T0 }), 'saldo 10,00 USDT (≈ R$ 50,00)');
  assert.equal(await saldoTexto({ store: st, account: ACCOUNT, n: {}, rate, now: T0 }), 'saldo não lido');
  // a casa não mostrou o saldo agora: o último guardado, com a hora; sem cotação, só a moeda da casa
  st.db.balances.set('acc1', { amount: 20, currency: 'USDT', at: T0 - 3600e3 });
  assert.equal(await saldoTexto({ store: st, account: ACCOUNT, n: {}, rate: async () => { throw new Error('fora do ar'); }, now: T0 }),
    'saldo 20,00 USDT, lido em 30/11 às 17:15');
  assert.equal(await saldoTexto({ store: st, account: { id: 'r1', currency: 'BRL' }, n: { balance: { amount: 5, currency: 'BRL' } }, rate, now: T0 }), 'saldo R$ 5,00');
  // leitura sem nada novo: nenhuma mensagem e nenhuma leitura a mais no app
  const quieto = { balance() { throw new Error('não devia ler'); }, setting() { throw new Error('não devia ler'); } };
  assert.equal(await avisosDaColeta({ store: quieto, conta: 'x', account: ACCOUNT, n: { eventos: [] }, primeira: false, now: T0 }), null);
});

test('limites do app: stake máxima, stop do dia uma vez só e aposta nova depois do stop', () => {
  const banks = makeBanks(BANKS);
  const limits = { maxStake: 4, stopDay: 5, stopWeek: 0 };
  const reds = [ficha({ id: 'a', result: 'loss', profit: -30 }), ficha({ id: 'b', result: 'loss', profit: -25 })]; // 5,5u perdidas
  const nova = { tipo: 'nova', conferir: false, ficha: ficha({ id: 'n', stake: 50, createdAt: T0 }) };
  let r = limitAlerts({ eventos: [nova], limits, banks, weekBets: reds, today: DIA });
  assert.deepEqual(r.linhas, [
    '⛔ Stake de 5,00u em Flamengo x Palmeiras passa do seu máximo de 4,00u.',
    '🛑 Stop-loss do dia atingido: 5,50u de 5,00u perdidos.',
  ]);
  assert.deepEqual(r.marks, { 'dia:b1': DIA });
  r = limitAlerts({ eventos: [nova], limits, banks, weekBets: reds, today: DIA, sent: r.marks });
  assert.deepEqual(r.linhas.slice(1), ['🛑 Entrou aposta nova com o stop-loss do dia já atingido (5,50u de 5,00u).']);
  r = limitAlerts({ eventos: [{ tipo: 'liquidada', conferir: false, ficha: reds[1] }], limits, banks, weekBets: reds, today: DIA, sent: { 'dia:b1': DIA } });
  assert.deepEqual(r.linhas, [], 'já avisado hoje e sem aposta nova: silêncio');
  r = limitAlerts({ eventos: [nova], limits: { maxStake: 0, stopDay: 0, stopWeek: 0 }, banks, weekBets: reds, today: DIA });
  assert.deepEqual(r.linhas, [], 'limites desligados');
  assert.equal(weekStart('2026-12-02'), '2026-11-30', 'semana começa na segunda');
  assert.equal(weekStart('2026-11-30'), '2026-11-30');
});

test('avisosDaColeta: lê limites e bancas, grava o stop avisado e soma o dia', async () => {
  // Red de antes com outra odd (não casa com a aposta nova).
  const st = memStore({ bets: [ficha({ id: 'old', odd: 5, result: 'loss', profit: -40, createdAt: T0 - 7200e3 })], settings: { limits: { stopDay: 5 }, banks: BANKS } });
  const n1 = await run(st, [houseBet()]);
  let text = await avisosDaColeta({ store: st, conta: 'Cloudbet principal', n: n1, primeira: false, now: T0 + 60000 });
  assert.match(text, /Aposta nova/);
  assert.doesNotMatch(text, /Stop-loss/);
  const n2 = await run(st, [houseBet({ status: 'loss' })], { now: T0 + 120000 });
  text = await avisosDaColeta({ store: st, conta: 'Cloudbet principal', n: n2, primeira: false, now: T0 + 120000 });
  assert.match(text, /❌ Red<\/b> -R\$ 50,00 \(-5,00u\)/);
  assert.match(text, /🛑 Stop-loss do dia atingido: 9,00u de 5,00u perdidos\./);
  assert.match(text, /📅 Hoje: -R\$ 90,00 \(-9,00u\) em 2 apostas liquidadas\./);
  assert.deepEqual(st.db.state.limites, { 'dia:b1': DIA });
  assert.equal(await avisosDaColeta({ store: st, conta: 'x', n: { eventos: [] }, primeira: false, now: T0 }), null);
});

test('Telegram: envia em HTML para o chat, espera no 429 e nunca expõe o token', async () => {
  const calls = [];
  let n = 0;
  const fetchFn = async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body) });
    if (++n === 1) return { status: 429, ok: false, json: async () => ({ ok: false, parameters: { retry_after: 1 } }) };
    return { status: 200, ok: true, json: async () => ({ ok: true, result: { message_id: 1 } }) };
  };
  const waits = [];
  const tg = makeTelegram({ token: '123:SEGREDO', chatId: '42', fetchFn, wait: async (ms) => waits.push(ms) });
  await tg.send('<b>oi</b>');
  assert.equal(calls.length, 2);
  assert.equal(calls[1].url, 'https://api.telegram.org/bot123:SEGREDO/sendMessage');
  assert.deepEqual(calls[1].body, { chat_id: '42', text: '<b>oi</b>', parse_mode: 'HTML', link_preview_options: { is_disabled: true } });
  assert.deepEqual(waits, [1000]);

  const boom = makeTelegram({ token: '123:SEGREDO', chatId: '42', fetchFn: async (url) => { throw new Error('falhou ' + url); } });
  await assert.rejects(boom.send('x'), (e) => e instanceof TelegramError && e.status === 0 && !e.message.includes('SEGREDO'));
  const bad = makeTelegram({ token: '123:SEGREDO', chatId: '42', fetchFn: async () => ({ status: 401, ok: false, json: async () => ({ ok: false }) }) });
  await assert.rejects(bad.send('x'), (e) => e instanceof TelegramError && e.status === 401);
  assert.match(describeTelegram(new TelegramError(401)), /-TrocarTelegram/);
  assert.match(describeTelegram(new TelegramError(403)), /bloqueado/);
  for (const s of [0, 400, 401, 403, 429, 500]) assert.ok(!describeTelegram(new TelegramError(s)).includes('SEGREDO'));
});

test('avisos no PC: guarda o que não foi enviado, avisa a falha uma vez e avisa quando volta', async () => {
  const file = tmpFile();
  const env = { MONITOR_AVISOS_ARQUIVO: file };
  const logs = [];
  let now = T0;
  const tg = fakeTelegram();
  const open = () => openAvisos({ env, conta: 'Coletor da Cloudbet', telegram: tg, log: (m) => logs.push(m), now: () => now });
  assert.equal(openAvisos({ env: {} }), null, 'sem token e chat: sem avisos');

  // Telegram fora do ar: a mensagem fica no arquivo e vai depois, marcada como atrasada.
  tg.fail = new TelegramError(0);
  await open().sucesso('<b>Cloudbet</b>\n\n✅ Green');
  assert.deepEqual(tg.sent, []);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).fila.length, 1);
  tg.fail = null; now += 15 * 60000;
  await open().sucesso(null);
  assert.equal(tg.sent.length, 1);
  assert.match(tg.sent[0], /^<i>Aviso das 30\/11 às 18:15, enviado com atraso:<\/i>\n<b>Cloudbet<\/b>/);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).fila.length, 0);

  // Falha grave (chave recusada): avisa na hora, uma vez só; quando volta, avisa também.
  await open().falha('a Cloudbet recusou a chave (HTTP 401)', true);
  await open().falha('a Cloudbet recusou a chave (HTTP 401)', true);
  assert.equal(tg.sent.length, 2);
  assert.match(tg.sent[1], /⚠️ <b>Coletor da Cloudbet<\/b> parou: a Cloudbet recusou a chave \(HTTP 401\)\./);
  await open().sucesso(null);
  assert.match(tg.sent[2], /✅ <b>Coletor da Cloudbet<\/b>: voltou a funcionar\./);
  await open().sucesso(null);
  assert.equal(tg.sent.length, 3);

  // Falha passageira (sem internet): só avisa depois de 2 h seguidas.
  await open().falha('a Cloudbet não respondeu', false);
  now += 60 * 60000;
  await open().falha('a Cloudbet não respondeu', false);
  assert.equal(tg.sent.length, 3);
  now += 61 * 60000;
  await open().falha('a Cloudbet não respondeu', false);
  assert.equal(tg.sent.length, 4);
  assert.match(tg.sent[3], /parou há mais de 2 h: a Cloudbet não respondeu/);
  assert.ok(logs.every((l) => !/Green|Cloudbet<|R\$/.test(l)), 'registro só com contagens');
});

test('isGrave: chave, senha e regras avisam na hora; rede e limite de chamadas esperam', () => {
  assert.equal(isGrave(new CloudbetError(401)), true);
  assert.equal(isGrave(new CloudbetError(403)), true);
  assert.equal(isGrave(new CloudbetError(0)), false);
  assert.equal(isGrave(new CloudbetError(503)), false);
  assert.equal(isGrave(new LoginError(400, 'INVALID_LOGIN_CREDENTIALS')), true);
  assert.equal(isGrave(new LoginError(400, 'TOO_MANY_ATTEMPTS_TRY_LATER')), false);
  assert.equal(isGrave(new LoginError(0)), false);
});

// Cloudbet falsa (API v4), no mesmo formato do coletor.test.mjs.
const cbBet = (i, result = 'PENDING') => ({
  betType: 'STRAIGHT', betId: 'id' + i, currency: 'USDT', createTime: new Date(T0 - i * 60e3).toISOString(),
  state: result === 'PENDING' ? 'ACCEPTED' : 'COMPLETED', result, price: '2', stake: '10',
  ...(result === 'WIN' ? { winLoss: '10' } : result === 'LOSS' ? { winLoss: '-10' } : {}),
  selection: { eventId: String(i), marketUrl: 'soccer.match_odds/home', price: '2', result },
});
const client = (items, failWith) => ({
  async bets() { if (failWith) throw failWith; return { items, hasNext: false }; },
  async betsByIds() { return { items: [], hasNext: false }; },
  async event(id) { return { home: { name: 'Time ' + id }, away: { name: 'Rival ' + id }, sport: { key: 'soccer' }, competition: { name: 'Liga' } }; },
  async currencies() { return { currencies: ['USDT'] }; },
  async balance() { return { amount: '77.5' }; },
});

test('coletor da Cloudbet com Telegram: avisa o green, avisa a falha e o registro continua sem valores', async () => {
  const file = tmpFile();
  const sent = [];
  const telegramFetch = async (url, init) => { sent.push(JSON.parse(init.body).text); return { status: 200, ok: true, json: async () => ({ ok: true, result: {} }) }; };
  const env = { CLOUDBET_API_KEY: 'k', FIREBASE_SERVICE_ACCOUNT: '{}', FIREBASE_UID: 'u', TELEGRAM_BOT_TOKEN: '1:T', TELEGRAM_CHAT_ID: '42', MONITOR_AVISOS_ARQUIVO: file };
  const st = memStore({ settings: { monitor: { accounts: [ACCOUNT] }, banks: BANKS, limits: {} } });
  const logs = [];
  const go = (items, now, failWith) => cloudbetMain(env, { log: (m) => logs.push(m), store: st, client: client(items, failWith), rate, now, telegramFetch });

  assert.equal(await go([cbBet(1)], T0), 0);
  // Resumo da casa no começo (lidas, novas, liquidadas, saldo com o valor em reais) e depois o resultado da importação.
  assert.equal(sent[0], '📥 <b>Cloudbet principal</b>\n1 aposta lida · 1 nova · 0 liquidadas · saldo 77,50 USDT (≈ R$ 387,50)' +
    '\n\nPrimeira leitura do histórico concluída: 1 ficha nova, 0 ligadas às suas fichas, 0 para conferir.');
  assert.equal(await go([cbBet(1)], T0 + 15 * 60000), 0);
  assert.equal(sent.length, 1, 'nada mudou: nada no Telegram');
  assert.equal(await go([cbBet(1, 'WIN')], T0 + 30 * 60000), 0);
  assert.equal(sent.length, 2);
  assert.match(sent[1], /^📥 <b>Cloudbet principal<\/b>\n1 aposta lida · 0 novas · 1 liquidada · saldo 77,50 USDT \(≈ R\$ 387,50\)\n\n<b>✅ Green<\/b> \+R\$ 50,00 \(\+5,00u\)\nTime 1 x Rival 1/);

  await assert.rejects(go([cbBet(1, 'WIN')], T0 + 45 * 60000, new CloudbetError(401)), CloudbetError);
  assert.match(sent[2], /Coletor da Cloudbet<\/b> parou: a Cloudbet recusou a chave \(HTTP 401\)/);
  assert.equal(await go([cbBet(1, 'WIN')], T0 + 60 * 60000), 0);
  assert.match(sent[3], /voltou a funcionar/);

  const text = logs.join('\n');
  for (const secret of ['Time 1', 'Rival', 'id1', '50,00', '77.5', 'USDT', 'acc1', '1:T', '42']) assert.ok(!text.includes(secret), 'registro sem valores: ' + secret);
  assert.match(text, /Telegram: 1 aviso enviado\./);
});

test('resumo das 23h: dia, semana, limites, fichas para conferir e última verificação', () => {
  const now = Date.parse('2026-12-03T02:03:00Z'); // 23h03 de quarta em Brasília
  const weekBets = [
    ficha({ id: 'a', date: '2026-12-02', result: 'win', profit: 50, stake: 50 }),
    ficha({ id: 'b', date: '2026-12-02', result: 'loss', profit: -30, stake: 30 }),
    ficha({ id: 'c', date: '2026-12-02', result: 'pendente', stake: 20 }),
    ficha({ id: 'd', date: '2026-12-01', result: 'win', profit: 10, stake: 10 }),
    ficha({ id: 'e', date: '2026-12-02', result: 'loss', profit: -100, deletedAt: 1 }),
  ];
  const state = { 'cloudbet:acc1': { at: now - 20 * 60000 }, 'robo:acc2': { at: now - 40 * 3600e3 }, limites: {} };
  const accounts = [ACCOUNT, { id: 'acc2', house: 'Stake', name: 'Stake principal', collector: 'robo' }, { id: 'acc3', house: 'Duel', name: 'Duel', collector: 'robo' }];
  const text = resumoMessage({ dia: '2026-12-02', banksDoc: BANKS, weekBets, limits: { stopDay: 5, stopWeek: 10 }, conferir: 2, accounts, state, now });
  assert.match(text, /^📊 <b>Resumo de quarta-feira, 02\/12<\/b>/);
  assert.match(text, /3 apostas: 1 green, 1 red, 1 em aberto/);
  assert.match(text, /Lucro do dia: \+R\$ 20,00 \(\+2,00u\) · ROI \+25,0%/);
  assert.match(text, /Semana: \+R\$ 30,00 \(\+3,00u\) em 3 apostas liquidadas/);
  assert.match(text, /Perdas: stop do dia 0,00u de 5,00u · da semana 0,00u de 10,00u/);
  assert.match(text, /⚠️ 2 fichas para conferir no app\./);
  assert.match(text, /🤖 Cloudbet principal: última verificação às 22:43\./);
  assert.match(text, /🤖 Stake principal: última verificação em 01\/12 às 07:03 ⚠️ parado\./);
  assert.doesNotMatch(text, /Duel/, 'conta que nunca rodou não aparece');
  assert.match(resumoMessage({ dia: '2026-12-02', banksDoc: BANKS, weekBets: [], now }), /Nenhuma aposta hoje\./);
  assert.deepEqual(stopped(collectors(accounts, state), now).map((c) => c.acc.id), ['acc2']);
});

test('GitHub: resumo e coletor parado mandam no Telegram, não repetem o aviso e o log só tem contagens', async () => {
  const now = Date.parse('2026-12-03T02:03:00Z');
  const st = memStore({
    bets: [ficha({ id: 'a', date: '2026-12-02', result: 'win', profit: 50 }), ficha({ id: 'r', date: '2026-12-02', review: 'conferir' })],
    settings: { monitor: { accounts: [ACCOUNT] }, banks: BANKS, limits: {} },
    state: { 'cloudbet:acc1': { at: now - 40 * 3600e3 } },
  });
  const tg = fakeTelegram();
  const logs = [];
  const go = (modo, at) => resumoMain([modo], {}, { store: st, telegram: tg, log: (m) => logs.push(m), now: at });

  assert.equal(await go('resumo', now), 0);
  assert.match(tg.sent[0], /Resumo de quarta-feira, 02\/12/);
  assert.match(tg.sent[0], /1 ficha para conferir/);
  assert.equal(await go('parado', now), 0);
  assert.match(tg.sent[1], /⏸️ <b>Cloudbet principal<\/b>: o coletor não roda há 40 h/);
  assert.equal(typeof st.db.state.parados.acc1, 'number');
  assert.equal(await go('parado', now + 6 * 3600e3), 0);
  assert.equal(tg.sent.length, 2, 'não repete em menos de 24 h');
  assert.equal(await go('parado', now + 25 * 3600e3), 0);
  assert.equal(tg.sent.length, 3, 'continua parado: repete depois de 24 h');
  st.db.state['cloudbet:acc1'].at = now + 26 * 3600e3;
  assert.equal(await go('parado', now + 27 * 3600e3), 0);
  assert.equal(tg.sent.length, 3, 'voltou a rodar: sem aviso');

  const text = logs.join('\n');
  assert.match(text, /Resumo do dia enviado \(2 apostas no dia\)\./);
  assert.match(text, /Coletores: 1 sem rodar há mais de 36 h; aviso enviado\./);
  for (const secret of ['Cloudbet', 'Flamengo', 'acc1', 'R$']) assert.ok(!text.includes(secret), 'log público sem valores: ' + secret);

  const out = [];
  assert.equal(await resumoMain(['resumo'], {}, { log: (m) => out.push(m) }), 0);
  assert.match(out[0], /Segredos do Telegram ainda não configurados/);
  assert.equal(await resumoMain(['resumo'], { TELEGRAM_BOT_TOKEN: 't', TELEGRAM_CHAT_ID: '1' }, { log: (m) => out.push(m) }), 0);
  assert.match(out[1], /Segredos do Firebase ainda não configurados/);
  assert.equal(await resumoMain(['outra'], {}, { log: (m) => out.push(m) }), 1);
});

test('avisosDaColeta: lê só as fichas de que a mensagem precisa (cota de leituras)', async () => {
  const faixas = (limits) => {
    const st = memStore({ settings: { limits, banks: BANKS } });
    const lidas = [];
    st.betsBetweenDates = async (a, z) => { lidas.push([a, z]); return []; };
    return { st, lidas };
  };
  const nova = { tipo: 'nova', conferir: false, ficha: ficha({ id: 'n1' }) };
  const green = { tipo: 'liquidada', conferir: false, ficha: ficha({ id: 'g1', result: 'win', profit: 50 }) };
  const hoje = '2026-12-02', agora = Date.parse(hoje + 'T15:00:00Z'); // quarta-feira
  let c = faixas({ stopDay: 0, stopWeek: 0 });
  await avisosDaColeta({ store: c.st, conta: 'x', n: { eventos: [nova] }, primeira: false, state: {}, now: agora });
  assert.deepEqual(c.lidas, [], 'sem stop e sem green/red: nenhuma ficha');
  c = faixas({ stopDay: 0, stopWeek: 0 });
  await avisosDaColeta({ store: c.st, conta: 'x', n: { eventos: [green] }, primeira: false, state: {}, now: agora });
  assert.deepEqual(c.lidas, [[hoje, hoje]], 'green sem stop: só as de hoje');
  c = faixas({ stopDay: 5, stopWeek: 0 });
  await avisosDaColeta({ store: c.st, conta: 'x', n: { eventos: [nova] }, primeira: false, state: {}, now: agora });
  assert.deepEqual(c.lidas, [[hoje, '9999-12-31']], 'stop do dia: desde hoje');
  c = faixas({ stopDay: 0, stopWeek: 20 });
  await avisosDaColeta({ store: c.st, conta: 'x', n: { eventos: [nova] }, primeira: false, state: {}, now: agora });
  assert.deepEqual(c.lidas, [['2026-11-30', '9999-12-31']], 'stop da semana: desde segunda');
});
