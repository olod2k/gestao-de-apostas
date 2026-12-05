// Ajustes da fase 6 (docs/monitor.md): depósitos e saques lidos das casas e registrados em Saldo por casa, cassino e
// turfe só na conferência do saldo, Cloudbet pelo site e múltiplas da Cloudbet. Sem internet: casas, cotação e
// Firestore simulados.
// Rodar: cd monitor && node --test test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { lerMovimentos, registrarTransacoes, numeroTexto, situacao, textoTransacoes } from '../transacoes.mjs';
import { conciliar } from '../conciliacao.mjs';
import { runCollector, TransientError } from '../comum.mjs';
import { blocoSaldo, avisosDaColeta } from '../avisos.mjs';
import { atender } from '../stake.mjs';
import { lerApostasStake } from '../stake-leitor.mjs';
import { mapBet, eventInfo } from '../cloudbet.mjs';

const T = Date.parse('2026-12-04T15:00:00Z'); // 12h em Brasília
const MIN = 60000, H = 60 * MIN, DIA = 24 * H;
const BANKS = { list: [{ id: 'b1', name: 'Principal', amount: 1000, units: 100 }], active: 'b1' }; // meia unidade = R$ 5
const STAKE = { id: 'st1', house: 'Stake', name: 'Stake principal', bankId: 'b1', currency: 'BRL', collector: 'extensao' };
const DUEL = { id: 'du1', house: 'Duel', name: 'Duel principal', bankId: 'b1', currency: 'USD', collector: 'extensao' };
const CLOUDBET = { id: 'cb1', house: 'Cloudbet', name: 'Cloudbet principal', bankId: 'b1', currency: 'USDT', collector: 'api' };
const rateFake = async (cur) => (cur === 'USDT' ? 5 : cur === 'BRL' ? 1 : null);
const corpo = (o) => JSON.stringify(o);

// Firestore em memória, com settings/houses gravável (só o campo txs, como o firestore-rest.mjs).
function memStore({ settings = null, houses = null, bets = [], state = {} } = {}) {
  const db = { bets: new Map(bets.map((b) => [b.id, structuredClone(b)])), balances: new Map(), state: structuredClone(state),
    houses: houses ? structuredClone(houses) : null };
  const ops = [];
  const s = {
    db, lidos: [], gravacoesHouses: 0, writes: 0,
    async monitorSettings() { return settings; },
    async setting(nome) { s.lidos.push('settings/' + nome); return nome === 'banks' ? BANKS : nome === 'houses' ? structuredClone(db.houses) : null; },
    async setHouseTxs(txs) { s.gravacoesHouses++; db.houses = Object.assign({}, db.houses || {}, { txs: structuredClone(txs) }); },
    async state() { return structuredClone(db.state); },
    async getBets(ids) { const m = new Map(); ids.forEach((id) => db.bets.has(id) && m.set(id, structuredClone(db.bets.get(id)))); return m; },
    async findByExtIds(ext) { return [...db.bets.values()].filter((b) => ext.includes(b.extId)).map((b) => structuredClone(b)); },
    async betsBetweenDates(a, z) { return [...db.bets.values()].filter((b) => b.date >= a && b.date <= z).map((b) => structuredClone(b)); },
    async betsToReview() { return []; },
    async tombstoned() { return new Set(); },
    async balance(id) { return db.balances.get(id) || null; },
    async addMonitorAccount() {},
    create(bet) { ops.push(() => db.bets.set(bet.id, structuredClone(bet))); },
    update(id, f, remove = []) { ops.push(() => { const d = Object.assign(db.bets.get(id), structuredClone(f)); remove.forEach((k) => delete d[k]); }); },
    setBalance(id, data) { ops.push(() => db.balances.set(id, data)); },
    saveState(key, value) { ops.push(() => { db.state[key] = structuredClone(value); }); },
    async commit() { const list = ops.splice(0); s.writes += list.length; list.forEach((fn) => fn()); },
  };
  return s;
}

/* ------------------------------------------------------------------
   Leitores das páginas de transações
   ------------------------------------------------------------------ */
test('números e situações escritos pelas casas', () => {
  assert.equal(numeroTexto('R$50.00'), 50);
  assert.equal(numeroTexto('-R$999.99'), -999.99);
  assert.equal(numeroTexto('R$ 1.234,56'), 1234.56);
  assert.equal(numeroTexto('1,234.56'), 1234.56);
  assert.equal(numeroTexto('62.39 USDT'), 62.39);
  assert.ok(Number.isNaN(numeroTexto('—')));
  assert.equal(situacao('Bem-Sucedido'), 'ok');
  assert.equal(situacao('Complete'), 'ok');
  assert.equal(situacao('confirmed'), 'ok');
  assert.equal(situacao('Cancelado'), 'cancelada');
  assert.equal(situacao('failed'), 'cancelada');
  assert.equal(situacao('PENDING'), 'pendente');
});

test('Stake: tabelas de depósitos e saques da página e a lista do cassino', () => {
  const cab = ['Data', 'Valor', 'Status', 'ID'];
  const m = lerMovimentos('stake', [
    { pagina: '/pt/transactions/deposits/banking', respostas: [{ url: 'dom:stake-depositos', cabecalho: cab, linhas: [
      ['03/12/2026', 'R$50.00', 'Bem-Sucedido', '111'], ['02/12/2026', 'R$500.00', 'Cancelado', '112'], ['', '', '', ''],
    ] }] },
    { pagina: '/pt/transactions/withdrawals/banking', respostas: [{ url: 'dom:stake-saques', cabecalho: ['Data', 'Valor', 'Tipo', 'Status', 'ID'], linhas: [
      ['01/12/2026', '-R$999.99', 'Pix', 'Bem-Sucedido', '221'],
    ] }] },
    { pagina: '/pt/my-bets/casino', respostas: [{ url: 'ssr:stake-cassino', corpo: corpo([
      { iid: 'house:1', bet: { amount: 10, payout: 25, currency: 'brl', createdAt: '2026-12-04T13:00:00Z' } },
      { id: 'h2', amount: 5, payout: 0, currency: 'brl', createdAt: '2026-12-04T13:05:00Z' },
    ]) }] },
  ]);
  assert.deepEqual(m.transacoes.map((t) => [t.tipo, t.id, t.valor, t.moeda, t.situacao, t.data]), [
    ['dep', '111', 50, 'BRL', 'ok', '2026-12-03'], ['dep', '112', 500, 'BRL', 'cancelada', '2026-12-02'], ['saq', '221', 999.99, 'BRL', 'ok', '2026-12-01'],
  ]);
  assert.equal(m.cassino, true);
  assert.deepEqual(m.fora.map((x) => [x.id, x.tipo, x.valor, x.moeda]), [['cassino-house:1', 'cassino', 15, 'BRL'], ['cassino-h2', 'cassino', -5, 'BRL']]);
  // Página aberta pelo Lucas (sem extras): nada.
  assert.deepEqual(lerMovimentos('stake', undefined), { transacoes: [], fora: [], cassino: false });
});

test('Duel, Weiss, Betrebels, MyStake, 1win e Cloudbet: as respostas que a página recebeu', () => {
  const duel = lerMovimentos('duel', [{ respostas: [
    { url: 'https://duel.com/api/v2/user/transactions?page=1&per_page=15&type=deposits&grouped=1', corpo: corpo({ data: [
      { id: 9, delta: 1749, delta_coins: '17.490000', timestamp: T / 1000, data: { status_name: 'Complete' } }] }) },
    { url: 'https://duel.com/api/v2/user/transactions?page=1&type=dice%2Cplinko&grouped=1', corpo: corpo({ data: [
      { id: 10, delta: -200, delta_coins: '2.000000', timestamp: T / 1000 + 60 }, { id: 11, delta: 500, delta_coins: '5.000000', timestamp: T / 1000 + 120 }] }) },
    { url: 'https://duel.com/api/v2/user/transactions?page=1&type=credit_grants%2Crewards', corpo: corpo({ data: [{ id: 12, delta: 100, delta_coins: '1.0', timestamp: T / 1000 }] }) },
  ] }]);
  assert.deepEqual(duel.transacoes.map((t) => [t.tipo, t.valor, t.moeda, t.situacao]), [['dep', 17.49, 'USD', 'ok']]);
  assert.deepEqual(duel.fora.map((x) => [x.id, x.tipo, x.valor]), [['cassino-10', 'cassino', -2], ['cassino-11', 'cassino', 5], ['outro-12', 'outro', 1]]);
  assert.equal(duel.cassino, true);

  const weiss = lerMovimentos('weiss', [{ respostas: [{ url: 'https://api.pay-socket.services/api/client/transactions', corpo: corpo({ items: [
    { id: 'w1', createdAt: '2026-12-03T10:00:00+00:00', type: 'withdrawal', currency: { code: 'USDT', units: 6 }, amount: -62390000, status: 'success' },
    { id: 'w2', createdAt: '2026-12-03T09:00:00+00:00', type: 'withdrawal', currency: { code: 'USDT', units: 6 }, amount: -62390000, status: 'failed' },
  ] }) }] }]);
  assert.deepEqual(weiss.transacoes.map((t) => [t.tipo, t.valor, t.moeda, t.situacao]), [['saq', 62.39, 'USDT', 'ok'], ['saq', 62.39, 'USDT', 'cancelada']]);
  assert.equal(weiss.cassino, false, 'a Weiss não mostra o cassino');

  const br = lerMovimentos('betrebels', [{ respostas: [{ url: 'https://www.betrebels.com/service/query.php', corpo: corpo({ status: 'SUCCESS', histories: [
    { id: 5, requestDate: '2026-12-02 10:00:00', processDate: '2026-12-02 10:05:00', type: 'DEPOSIT', method: 'PIX', amount: '100.00', status: 'APPROVED' },
    { id: 6, requestDate: '2026-12-03 10:00:00', type: 'WITHDRAWAL', amount: '50.00', status: 'PENDING' },
  ] }) }] }]);
  assert.deepEqual(br.transacoes.map((t) => [t.tipo, t.valor, t.situacao, t.data]), [['dep', 100, 'ok', '2026-12-02'], ['saq', 50, 'pendente', '2026-12-03']]);

  const ms = lerMovimentos('mystake', [{ respostas: [{ url: 'https://mystake.com/api/profile/p/getTransactions?Count=20', corpo: corpo({ count: 4, transactions: [
    { transactionId: 1, orderDate: '2026-12-02T12:00:00Z', transactionStatus: 1, operationType: 1, localAmount: 200, accountName: 'SSEU[APM]', isGameTransaction: false },
    { transactionId: 2, orderDate: '2026-12-02T13:00:00Z', transactionStatus: 1, operationType: 3, localAmount: 20, accountName: 'SportsBook[]', isGameTransaction: true },
    { transactionId: 3, orderDate: '2026-12-02T14:00:00Z', transactionStatus: 1, operationType: 3, localAmount: 10, accountName: 'Slots[X]', isGameTransaction: true },
    { transactionId: 4, orderDate: '2026-12-02T14:01:00Z', transactionStatus: 1, operationType: 4, localAmount: 30, accountName: 'Slots[X]', isGameTransaction: true },
  ] }) }] }]);
  assert.deepEqual(ms.transacoes.map((t) => [t.tipo, t.valor]), [['dep', 200]]);
  assert.deepEqual(ms.fora.map((x) => [x.id, x.valor]), [['cassino-3', -10], ['cassino-4', 30]], 'aposta esportiva já está nas fichas');

  const ow = lerMovimentos('onewin', [{ respostas: [{ url: 'https://1win.com/api/v1/banking/GetAllTransactionsHistory', corpo: corpo({ count: 2, items: [
    { type: 'deposit', amount: 150, currency: 'BRL', time: '2026-12-01T20:00:00Z', status: 1, id: 71 },
    { type: 'withdrawal', amount: 300, currency: 'BRL', time: '2026-12-02T20:00:00Z', status: 2, id: 72 },
  ] }) }] }]);
  assert.deepEqual(ow.transacoes.map((t) => [t.tipo, t.valor, t.situacao]), [['dep', 150, 'ok'], ['saq', 300, 'cancelada']]);

  const cb = lerMovimentos('cloudbet', [{ respostas: [
    { url: 'https://www.cloudbet.com/iam-payments/v2/history?page=1&pageSize=10', corpo: corpo({ total: 1, transactions: [
      { amount: '62.39', createdAt: '2026-11-20T10:00:00Z', currency: 'USDT', id: 'c1', paymentMethod: 'crypto', state: 'confirmed', type: 'deposit' }] }) },
    { url: 'https://www.cloudbet.com/gaming-api/frontend/api/v1/my_casino/activity', corpo: corpo({ list: [] }) },
  ] }]);
  assert.deepEqual(cb.transacoes.map((t) => [t.tipo, t.valor, t.moeda, t.situacao]), [['dep', 62.39, 'USDT', 'ok']]);
  assert.equal(cb.cassino, true);
  // resposta estranha não quebra nada
  assert.deepEqual(lerMovimentos('duel', [{ respostas: [{ url: 'x', corpo: 'não é json' }, null] }]).transacoes, []);
});

/* ------------------------------------------------------------------
   Registro em Saldo por casa
   ------------------------------------------------------------------ */
const tx = (o) => Object.assign({ id: '111', tipo: 'dep', em: T - DIA, data: '2026-12-03', valor: 50, moeda: 'BRL', situacao: 'ok' }, o);

test('registro: só concluídos, sem duplicar; lançamento feito à mão só ganha o ID; apagado pelo Lucas não volta', async () => {
  const st = memStore({ houses: { txs: [
    { id: 'm1', house: 'Stake', type: 'saq', amount: 1000, date: '2026-12-01' }, // o Lucas registrou o saque à mão (R$ 1.000)
    { id: 'm2', house: 'Duel', type: 'dep', amount: 50, date: '2026-12-03' }, // outra casa: não serve
  ], apagadas: ['ext-stake-333', 'Stake.com|444'] } }); // 444: lançamento à mão ligado à casa e depois apagado no app
  const r = await registrarTransacoes({ account: STAKE, store: st, rate: rateFake, transacoes: [
    tx(), tx({ id: '112', valor: 500, situacao: 'cancelada' }), tx({ id: '113', situacao: 'pendente' }),
    tx({ id: '221', tipo: 'saq', valor: 999.99, data: '2026-12-01', em: T - 3 * DIA }),
    tx({ id: '333', valor: 70 }), tx({ id: '444', valor: 80 }),
  ] });
  assert.equal(r.novas.length, 1);
  assert.equal(r.ligadas, 1);
  assert.deepEqual(st.db.houses.txs, [
    { id: 'm1', house: 'Stake', type: 'saq', amount: 1000, date: '2026-12-01', extId: '221', account: 'Stake principal' },
    { id: 'm2', house: 'Duel', type: 'dep', amount: 50, date: '2026-12-03' },
    { id: 'ext-stake-111', house: 'Stake', type: 'dep', amount: 50, date: '2026-12-03', extId: '111', account: 'Stake principal', source: 'extensao',
      orig: { currency: 'BRL', amount: 50, rate: 1 } },
  ]);
  assert.deepEqual(st.db.houses.apagadas, ['ext-stake-333', 'Stake.com|444'], 'o resto do documento continua');
  assert.equal(st.gravacoesHouses, 1);
  // Leitura seguinte com a mesma lista: lê o documento uma vez e não grava nada.
  st.lidos.length = 0;
  const r2 = await registrarTransacoes({ account: STAKE, store: st, rate: rateFake, transacoes: [tx(), tx({ id: '221', tipo: 'saq', valor: 999.99, data: '2026-12-01' })] });
  assert.deepEqual([r2.novas.length, r2.ligadas], [0, 0]);
  assert.deepEqual(st.lidos, ['settings/houses']);
  assert.equal(st.gravacoesHouses, 1);
  // Nada concluído: nem lê.
  st.lidos.length = 0;
  await registrarTransacoes({ account: STAKE, store: st, rate: rateFake, transacoes: [tx({ id: '9', situacao: 'pendente' })] });
  assert.deepEqual(st.lidos, []);
  assert.match(textoTransacoes(r), /1 depósitos\/saques registrados em Saldo por casa · 1 depósitos\/saques ligados/);
});

test('registro: cripto vira R$ pela cotação da hora do depósito; cotação fora do ar fica para a próxima; simulação não lê nem grava', async () => {
  const st = memStore();
  const cotacao = async (cur, t) => { if (t === T) throw new TransientError('fora'); return cur === 'USDT' ? 5.5 : 1; };
  const r = await registrarTransacoes({ account: DUEL, store: st, rate: cotacao, transacoes: [
    tx({ id: '9', valor: 17.49, moeda: 'USD' }), tx({ id: '10', valor: 10, moeda: 'USD', em: T }),
  ] });
  assert.equal(r.adiadas, 1);
  assert.deepEqual(st.db.houses.txs, [{ id: 'ext-duel-9', house: 'Duel', type: 'dep', amount: 96.2, date: '2026-12-03', extId: '9', account: 'Duel principal',
    source: 'extensao', orig: { currency: 'USD', amount: 17.49, rate: 5.5 } }]);
  const s2 = memStore();
  const e = await registrarTransacoes({ account: DUEL, store: s2, rate: cotacao, ensaio: true, transacoes: [tx({ id: '9' })] });
  assert.equal(e.previstas, 1);
  assert.deepEqual(s2.lidos, []);
  assert.equal(s2.db.houses, null);
});

/* ------------------------------------------------------------------
   Conferência do saldo com cassino, turfe e depósitos lidos da casa
   ------------------------------------------------------------------ */
const aposta = (o = {}) => Object.assign({ extId: 'a1', placedAt: T - H, event: 'Flamengo x Palmeiras', market: 'Resultado final: Flamengo',
  odd: 2, currency: 'BRL', stake: 10, payout: 0, status: 'pendente' }, o);

test('cassino e turfe não viram ficha, mas explicam o saldo (cada movimento uma vez)', async () => {
  const st = memStore();
  let r = await conciliar({ conc: null, bets: [], balance: { amount: 500, currency: 'BRL' }, account: STAKE, store: st, rate: rateFake, now: T });
  assert.equal(r.resultado.estado, 'inicio');
  // depois: turfe feito e ganho (+10), cassino −20 e +45; saldo 500 + 10 + 25 = 535
  const turfe = aposta({ extId: 'turfe-r1', placedAt: T + 10 * MIN, stake: 10, odd: 2, payout: 20, status: 'win', semFicha: 'turfe' });
  const movs = [{ id: 'cassino-1', tipo: 'cassino', em: T + 20 * MIN, valor: -20, moeda: 'BRL' }, { id: 'cassino-2', tipo: 'cassino', em: T + 21 * MIN, valor: 45, moeda: 'BRL' },
    { id: 'cassino-0', tipo: 'cassino', em: T - MIN, valor: -999, moeda: 'BRL' }]; // antes do ponto de partida: já estava no saldo
  r = await conciliar({ conc: r.conc, bets: [turfe], movimentos: movs, cassinoVisivel: true, balance: null, account: STAKE, store: st, rate: rateFake, now: T + H });
  assert.equal(r.resultado.estado, 'sem-saldo');
  // a mesma lista de novo, agora com o saldo: cada movimento entra uma vez
  r = await conciliar({ conc: r.conc, bets: [turfe], movimentos: movs, cassinoVisivel: true, balance: { amount: 535, currency: 'BRL' }, account: STAKE, store: st,
    rate: rateFake, now: T + 2 * H });
  assert.equal(r.resultado.estado, 'confere');
  assert.deepEqual(r.resultado.fora, { turfe: 10, cassino: 25 });
  assert.deepEqual(r.conc.fora, {}, 'novo ponto de partida: zera');

  // Sobrou dinheiro numa casa que não mostra o cassino: o aviso diz que pode ser turfe ou cassino.
  r = await conciliar({ conc: r.conc, bets: [], balance: { amount: 600, currency: 'BRL' }, account: STAKE, store: st, rate: rateFake, now: T + 3 * H });
  assert.equal(r.resultado.estado, 'diferenca');
  assert.match(blocoSaldo(r.resultado), /Pode ser também turfe ou cassino/);
  const visivel = blocoSaldo(Object.assign({}, r.resultado, { cassinoVisivel: true, fora: { cassino: -12.5 } }));
  assert.doesNotMatch(visivel, /Pode ser também turfe ou cassino/);
  assert.match(visivel, /Fora das fichas \(já na conta acima\): cassino -R\$ 12,50/);
});

test('coletor: turfe (semFicha) não vira ficha nem entra no estado das apostas', async () => {
  const st = memStore();
  const turfe = aposta({ extId: 'turfe-r1', semFicha: 'turfe' });
  const n = await runCollector({ key: 'stake:st1', account: STAKE, bets: [aposta({ extId: 'a9' }), turfe], balance: { amount: 100, currency: 'BRL' }, store: st,
    rate: rateFake, source: 'extensao', duvida: 'mais-parecida', now: T, conciliar, abertasCompletas: true });
  assert.equal(n.novas, 1);
  assert.deepEqual([...st.db.bets.keys()], ['ext-stake-a9']);
  assert.deepEqual(Object.keys(st.db.state['stake:st1'].seen), ['a9']);
  assert.deepEqual(Object.keys(st.db.state['stake:st1'].conc.abertas).sort(), ['a9', 'turfe-r1'], 'mas a conferência do saldo conta com ele');
  // leitor da Stake: turfe conta como ignorada (não vira ficha) e vai junto para o saldo
  const l = lerApostasStake([{ activeRacingBets: [{ id: 'r1', amount: 10, currency: 'brl', status: 'confirmed', createdAt: '2026-12-04T12:00:00Z', potentialMultiplier: 3 }] }]);
  assert.deepEqual(l.ignoradas, { turfe: 1 });
  assert.equal(l.lidas, 1);
  assert.deepEqual(l.bets.map((b) => [b.extId, b.semFicha, b.status, b.stake]), [['turfe-r1', 'turfe', 'pendente', 10]]);
});

/* ------------------------------------------------------------------
   Programa do PC: extras da leitura pedida e Cloudbet pelo site
   ------------------------------------------------------------------ */
const pasta = () => fs.mkdtempSync(path.join(os.tmpdir(), 'tx-'));
const cab = ['Data', 'Valor', 'Status', 'ID'];

test('programa: depósito lido da Stake entra em Saldo por casa antes da conferência, que confere sem aviso de diferença', async () => {
  const st = memStore({ settings: { accounts: [STAKE] }, houses: { txs: [] } });
  const avisos = [], linhas = [];
  const deps = (now) => ({ store: st, rate: rateFake, now, log: (l) => linhas.push(l), avisos: { async sucesso(t) { if (t) avisos.push(t); }, async falha() {} } });
  const pagina = (amount, extras) => Object.assign({ pagina: '/pt/my-bets/sports', respostas: [{ activeSportBets: [], balances: [{ available: { amount, currency: 'brl' } }] }] },
    extras ? { extras } : {});
  const dir = pasta();
  let r = await atender({ tipo: 'apostas', confirmar: true, paginas: [pagina(500)] }, { MONITOR_PASTA: dir }, deps(T));
  assert.equal(r.conciliacao, 'inicio');
  // dia seguinte: depositou R$ 50 (data do depósito = amanhã) e a leitura pedida trouxe a página de depósitos
  const dep = { pagina: '/pt/transactions/deposits/banking', respostas: [{ url: 'dom:stake-depositos', cabecalho: cab, linhas: [['05/12/2026', 'R$50.00', 'Bem-Sucedido', '777']] }] };
  r = await atender({ tipo: 'apostas', paginas: [pagina(550, [dep])] }, { MONITOR_PASTA: dir }, deps(T + DIA));
  assert.equal(r.conciliacao, 'explicada', 'o depósito registrado explica a diferença');
  assert.deepEqual(r.transacoes, { lidas: 1, novas: 1, ligadas: 0, adiadas: 0, previstas: 0, cassino: 0 });
  assert.equal(st.db.houses.txs[0].id, 'ext-stake-777');
  assert.match(avisos.at(-1), /📥 Depósito de R\$ 50,00 em 05\/12/);
  assert.doesNotMatch(avisos.at(-1), /Saldo não bate/);
  assert.match(linhas.join('\n'), /1 depósitos\/saques registrados em Saldo por casa/);
  assert.doesNotMatch(linhas.join('\n'), /777|550/, 'o registro do PC não leva valores nem IDs');
  // a mesma página de novo: nada novo
  r = await atender({ tipo: 'apostas', paginas: [pagina(550, [dep])] }, { MONITOR_PASTA: dir }, deps(T + DIA + H));
  assert.equal(r.transacoes.novas, 0);
  assert.equal(st.db.houses.txs.length, 1);
});

test('programa: simulação (primeira leitura da casa) só conta os depósitos/saques, sem gravar', async () => {
  const st = memStore({ settings: { accounts: [STAKE] } });
  const dep = { pagina: '/x', respostas: [{ url: 'dom:stake-depositos', cabecalho: cab, linhas: [['05/12/2026', 'R$50.00', 'Bem-Sucedido', '777']] }] };
  const r = await atender({ tipo: 'apostas', paginas: [{ pagina: '/pt/my-bets/sports', respostas: [{ activeSportBets: [] }], extras: [dep] }] },
    { MONITOR_PASTA: pasta() }, { store: st, rate: rateFake, now: T, log: () => {}, avisos: null });
  assert.equal(r.ensaio, true);
  assert.equal(r.transacoes.previstas, 1);
  assert.equal(st.db.houses, null);
});

test('programa: Cloudbet pelo site — registra depósitos e guarda o cassino para o coletor da API', async () => {
  const st = memStore({ settings: { accounts: [CLOUDBET] }, houses: { txs: [] } });
  const avisos = [];
  const extras = [{ pagina: '/en/account/history', respostas: [
    { url: 'https://www.cloudbet.com/iam-payments/v2/history?page=1', corpo: corpo({ transactions: [
      { amount: '62.39', createdAt: '2026-12-03T10:00:00Z', currency: 'USDT', id: 'c1', state: 'confirmed', type: 'deposit' }] }) },
    { url: 'https://www.cloudbet.com/gaming-api/frontend/api/v1/my_casino/activity', corpo: corpo({ list: [
      { id: 'g1', createdAt: '2026-12-03T11:00:00Z', currency: 'USDT', amount: 2, payout: 0 }] }) },
  ] }];
  const r = await atender({ tipo: 'apostas', casa: 'cloudbet', paginas: [{ pagina: 'cloudbet:transacoes', respostas: [], extras }] }, { MONITOR_PASTA: pasta() },
    { store: st, rate: rateFake, now: T, log: () => {}, avisos: { async sucesso(t) { if (t) avisos.push(t); }, async falha() {} } });
  assert.equal(r.ok, true);
  assert.deepEqual(r.transacoes, { lidas: 1, novas: 1, ligadas: 0, adiadas: 0, previstas: 0, cassino: 1 });
  assert.deepEqual(st.db.houses.txs.map((t) => [t.id, t.amount, t.orig.amount]), [['ext-cloudbet-c1', 311.95, 62.39]]);
  assert.deepEqual(st.db.state['fora:cloudbet:cb1'].movs.map((m) => [m.id, m.valor]), [['cassino-g1', -2]]);
  assert.match(avisos[0], /💵 <b>Cloudbet principal<\/b>: lido da casa\n📥 Depósito de R\$ 311,95 \(62,39 USDT\) em 03\/12/);
  // o coletor da API passa o cassino guardado para a conferência do saldo
  const n = await runCollector({ key: 'cloudbet:cb1', account: CLOUDBET, bets: [], balance: { amount: 100, currency: 'USDT' }, store: st, rate: rateFake, now: T,
    conciliar, movimentos: st.db.state['fora:cloudbet:cb1'].movs, cassinoVisivel: true });
  assert.equal(n.conciliacao.estado, 'inicio');
  // sem conta da Cloudbet: erro claro
  const sem = await atender({ tipo: 'apostas', casa: 'cloudbet', paginas: [{ pagina: 'x', respostas: [], extras }] }, { MONITOR_PASTA: pasta() },
    { store: memStore({ settings: { accounts: [] } }), rate: rateFake, now: T, log: () => {}, avisos: null });
  assert.equal(sem.ok, false);
  assert.match(sem.erro, /Cloudbet/);
});

/* ------------------------------------------------------------------
   Cloudbet: múltipla casa com a ficha múltipla que o Lucas já tinha
   ------------------------------------------------------------------ */
test('Cloudbet: múltipla liga à ficha múltipla do Lucas (não à simples de um dos jogos), sem duplicar', async () => {
  const placedAt = Date.parse('2026-12-03T18:00:00Z');
  const info = new Map([
    ['e1', Object.assign(eventInfo({ home: { name: 'Flamengo' }, away: { name: 'Palmeiras' }, sport: { key: 'soccer' } }), { startAt: placedAt + H })],
    ['e2', Object.assign(eventInfo({ home: { name: 'Lakers' }, away: { name: 'Celtics' }, sport: { key: 'basketball' } }), { startAt: placedAt + 3 * H })],
  ]);
  const b = mapBet({ betId: 'm-1', betType: 'MULTIPLE', createTime: new Date(placedAt).toISOString(), currency: 'USDT', stake: '10', price: '3.4',
    state: 'ACCEPTED', result: 'PENDING', selections: [
      { eventId: 'e1', marketUrl: 'soccer.match_odds/home', price: '1.7', marketName: 'Match Odds', outcomeName: 'Home' },
      { eventId: 'e2', marketUrl: 'basketball.moneyline/away', price: '2.0', marketName: 'Moneyline', outcomeName: 'Away' }] }, info);
  assert.equal(b.kind, 'multipla');
  const fichas = [
    { id: 'f-simples', date: '2026-12-03', bookie: 'Cloudbet', team1: 'Flamengo', team2: 'Palmeiras', teams: 'Flamengo x Palmeiras', odd: 3.4, stake: 54, result: 'pendente', kind: 'simples' },
    { id: 'f-multi', date: '2026-12-03', bookie: 'Cloudbet', team1: 'Múltipla', teams: 'Múltipla', market: 'Flamengo + Celtics', odd: 3.4, stake: 54, result: 'pendente', kind: 'multipla' },
  ];
  const st = memStore({ bets: fichas });
  const n = await runCollector({ key: 'cloudbet:cb1', account: CLOUDBET, bets: [b], store: st, rate: rateFake, now: placedAt + MIN });
  assert.deepEqual([n.novas, n.casadas], [0, 1]);
  assert.equal(st.db.bets.get('f-multi').extId, b.extId);
  assert.equal(st.db.bets.get('f-simples').extId, undefined);
  assert.equal(st.db.bets.size, 2, 'sem ficha nova');
});

test('avisos: mensagem só com depósitos lidos (sem aposta nova nem diferença no saldo)', async () => {
  const st = memStore();
  const texto = await avisosDaColeta({ store: st, conta: 'Stake principal', n: { eventos: [] }, primeira: false, state: {}, now: T,
    transacoes: [{ type: 'saq', amount: 999.99, date: '2026-12-01' }] });
  assert.match(texto, /📤 Saque de R\$ 999,99 em 01\/12\nRegistrado em Banca e dados → Saldo por casa/);
});

/* ------------------------------------------------------------------
   transacoes.js (extensão) num documento falso
   ------------------------------------------------------------------ */
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
const EXT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'robo', 'extensao');

function rodarTransacoes(href, elementos = {}) {
  const enviados = [], cliques = [], ouvintes = {};
  const u = new URL(href);
  const el = (nome) => ({ click: () => cliques.push(nome) });
  const window = { addEventListener: (ev, fn) => { ouvintes[ev] = fn; } };
  window.top = window;
  const document = { readyState: 'complete', body: { innerText: '' }, querySelector: (s) => (elementos[s] ? el(elementos[s]) : null), querySelectorAll: () => [],
    addEventListener: () => {} };
  const timers = [];
  vm.runInContext(fs.readFileSync(path.join(EXT, 'transacoes.js'), 'utf8'), vm.createContext({
    window, document, location: { href, hostname: u.hostname, pathname: u.pathname }, MutationObserver: class { observe() {} disconnect() {} },
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; }, clearTimeout: () => {}, Date, JSON, Object, Array, Promise, TextDecoder, Uint8Array, atob,
    chrome: { runtime: { sendMessage: (m) => { enviados.push(JSON.parse(JSON.stringify(m))); return Promise.resolve(); } } },
  }));
  // Roda os relógios curtos (o de 30 s, "nada chegou", fica para o fim).
  const rodarTimers = async (ate = 29999) => {
    for (let i = 0; i < 80; i++) {
      const k = timers.findIndex((t) => t.ms <= ate);
      if (k < 0) break;
      const [t] = timers.splice(k, 1);
      await t.fn();
      await new Promise((r) => setImmediate(r));
    }
  };
  const resposta = (url, corpo) => ouvintes.message({ source: window, data: { gestaoApostas: 'transacoes-resposta', url, corpo } });
  return { enviados, cliques, rodarTimers, resposta, ouvintes };
}

test('extensão: transacoes.js só age na página aberta pela leitura; 1win abre o histórico pelo menu do perfil; tira dados da carteira', async () => {
  const sem = rodarTransacoes('https://1win.com/betting/bets-history', { '[data-testid="sidebar-profile-button"]': 'perfil' });
  await sem.rodarTimers();
  assert.deepEqual([sem.enviados, sem.cliques, sem.ouvintes.message], [[], [], undefined], 'página aberta pelo Lucas: nada');

  const p = rodarTransacoes('https://1win.com/betting/bets-history?ler-transacoes=1', {
    '[data-testid="sidebar-profile-button"]': 'perfil', '[data-testid="profile-transactionHistoryButton"]': 'historico' });
  await p.rodarTimers();
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(p.cliques, ['perfil', 'historico']);
  p.resposta('https://1win.com/api/v1/banking/GetAllTransactionsHistory', corpo({ items: [{ id: 1, type: 'deposit', amount: 5, wallet: '***1234', metadata: { a: 1 } }] }));
  await p.rodarTimers();
  assert.equal(p.enviados.length, 1);
  assert.equal(p.enviados[0].tipo, 'transacoes');
  assert.deepEqual(JSON.parse(p.enviados[0].respostas[0].corpo), { items: [{ id: 1, type: 'deposit', amount: 5 }] }, 'carteira e metadados não saem da página');
  await p.rodarTimers(Infinity);
  assert.equal(p.enviados.length, 1, 'manda uma vez só');
  // Casa fora do ar / sem login: depois de 30 s avisa mesmo assim, para a leitura seguir
  const v = rodarTransacoes('https://weiss.bet/pt-br/account/transactions?cashier=cashier-history#ler-transacoes');
  await v.rodarTimers(Infinity);
  assert.deepEqual(v.enviados.map((m) => [m.tipo, m.respostas.length, m.diag.motivo]), [['transacoes', 0, 'nada']]);
  assert.deepEqual(v.cliques, []);
});
