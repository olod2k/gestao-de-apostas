// Testes do coletor sem internet: Cloudbet, cotação e Firestore simulados.
// Rodar: cd monitor && node --test test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runCollector, makeRates, TransientError, calcProfit, localDate, sameEvent, splitEvent } from '../comum.mjs';
import { mapBet, marketLabel, readHistory, main, describe, CloudbetError } from '../cloudbet.mjs';
import { LoginError, FirestoreRestError } from '../firestore-rest.mjs';

// Firestore em memória com a mesma interface do firestore.mjs.
function memStore({ bets = [], tombstones = [], settings = null, state = {} } = {}) {
  const db = { bets: new Map(bets.map((b) => [b.id, structuredClone(b)])), tomb: new Set(tombstones), balances: new Map(), state: structuredClone(state) };
  const ops = [];
  const s = {
    db, writes: 0, reads: 0,
    async monitorSettings() { return settings; },
    async state() { s.reads++; return structuredClone(db.state); },
    async getBets(ids) { s.reads += ids.length; const m = new Map(); ids.forEach((id) => db.bets.has(id) && m.set(id, structuredClone(db.bets.get(id)))); return m; },
    async findByExtIds(ext) { return [...db.bets.values()].filter((b) => ext.includes(b.extId)).map((b) => structuredClone(b)); },
    async betsBetweenDates(a, z) { return [...db.bets.values()].filter((b) => b.date >= a && b.date <= z).map((b) => structuredClone(b)); },
    async tombstoned(ids) { return new Set(ids.filter((id) => db.tomb.has(id))); },
    async balance(id) { return db.balances.get(id) || null; },
    create(bet) { ops.push(() => db.bets.set(bet.id, structuredClone(bet))); },
    update(id, f, remove = []) {
      ops.push(() => {
        if (!db.bets.has(id)) throw new Error('NOT_FOUND');
        const d = Object.assign(db.bets.get(id), structuredClone(f));
        remove.forEach((k) => delete d[k]);
      });
    },
    setBalance(id, data) { ops.push(() => db.balances.set(id, data)); },
    saveState(key, value) { ops.push(() => { db.state[key] = structuredClone(value); }); },
    async commit() { const list = ops.splice(0); s.writes += list.length; list.forEach((fn) => fn()); },
  };
  return s;
}

const ACCOUNT = { id: 'acc1', house: 'Cloudbet', name: 'Cloudbet principal', bankId: 'cripto', currency: 'USDT', collector: 'api' };
const T0 = Date.parse('2026-11-30T21:15:30Z'); // 18:15 em Brasília
const RATE = 5.4321;
const rateFake = async (cur) => {
  if (cur === 'USDT') return RATE;
  if (cur === 'ERR') throw new TransientError('fora do ar');
  return null;
};
const houseBet = (over = {}) => Object.assign({
  extId: 'r-1', placedAt: T0, event: 'Manchester City v Manchester United', market: 'Resultado final: Manchester City', sport: 'Futebol',
  odd: 1.85, currency: 'USDT', stake: 9.8, payout: 0, status: 'pendente',
}, over);
const run = (store, bets, extra = {}) => runCollector(Object.assign({ key: 'cloudbet:acc1', account: ACCOUNT, bets, store, rate: rateFake, now: T0 + 60000 }, extra));

test('aposta nova vira ficha com a stake exata em R$, sem arredondar', async () => {
  const st = memStore();
  const n = await run(st, [houseBet()]);
  assert.equal(n.novas, 1);
  const b = st.db.bets.get('ext-cloudbet-r-1');
  assert.ok(b, 'ficha com ID fixo ext-cloudbet-<extId>');
  assert.equal(b.stake, 9.8 * RATE); // 53.23458 — exato
  assert.notEqual(b.stake, Math.round(b.stake * 100) / 100);
  assert.deepEqual(b.orig, { currency: 'USDT', stake: 9.8, payout: 0, rate: RATE });
  assert.equal(b.createdAt, T0, 'createdAt = hora da aposta (unidade daquele momento)');
  assert.equal(b.date, '2026-11-30', 'data no fuso de Brasília');
  assert.equal(b.source, 'api');
  assert.equal(b.bankId, 'cripto');
  assert.equal(b.account, 'Cloudbet principal');
  assert.equal(b.bookie, 'Cloudbet');
  assert.equal(b.teams, 'Manchester City x Manchester United');
  assert.equal(b.result, 'pendente');
  assert.equal(b.profit, 0);
  assert.equal(b.review, undefined);
});

test('nada mudou: não regrava ficha nenhuma', async () => {
  const st = memStore();
  await run(st, [houseBet()]);
  const before = structuredClone(st.db.bets.get('ext-cloudbet-r-1'));
  st.writes = 0;
  const n = await run(st, [houseBet()], { now: T0 + 120000 });
  assert.equal(n.novas + n.atualizadas + n.casadas, 0);
  assert.equal(st.writes, 1, 'só o estado');
  assert.deepEqual(st.db.bets.get('ext-cloudbet-r-1'), before);
});

test('liquidação: vira green sozinha, lucro pela regra do app', async () => {
  const st = memStore();
  await run(st, [houseBet()]);
  const n = await run(st, [houseBet({ status: 'win', payout: 18.13 })], { now: T0 + 3600e3 });
  assert.equal(n.atualizadas, 1);
  const b = st.db.bets.get('ext-cloudbet-r-1');
  assert.equal(b.result, 'win');
  assert.equal(b.profit, calcProfit(9.8 * RATE, 1.85, 'win'));
  assert.equal(b.orig.payout, 18.13);
  assert.equal(b.stake, 9.8 * RATE, 'stake continua exata');
  assert.equal(b.updatedAt, T0 + 3600e3);
});

test('cashout / dead heat: retorno convertido pela cotação da hora da aposta', async () => {
  const st = memStore();
  await run(st, [houseBet()]);
  await run(st, [houseBet({ status: 'cashout', payout: 6 })]);
  const b = st.db.bets.get('ext-cloudbet-r-1');
  assert.equal(b.result, 'cashout');
  assert.equal(b.cashout, 6 * RATE);
  assert.equal(b.profit, calcProfit(9.8 * RATE, 1.85, 'cashout', 6 * RATE));
});

test('casa com a ficha feita pelo print: preenche extId e troca a stake pela exata, sem duplicar', async () => {
  const manual = { id: 'm1', date: '2026-12-01', bookie: 'CloudBet', team1: 'Man City', team2: 'Man Utd', teams: 'Man City x Man Utd', odd: 1.86, stake: 53, result: 'pendente', profit: 0, source: 'print', createdAt: T0 + 5000, tipster: 'Fulano' };
  const st = memStore({ bets: [manual] });
  const n = await run(st, [houseBet()]);
  assert.equal(n.casadas, 1);
  assert.equal(n.novas, 0);
  assert.equal(st.db.bets.size, 1, 'não criou ficha nova');
  const b = st.db.bets.get('m1');
  assert.equal(b.extId, 'r-1');
  assert.equal(b.stake, 9.8 * RATE);
  assert.equal(b.account, 'Cloudbet principal');
  assert.equal(b.source, 'print', 'origem da ficha continua a mesma');
  assert.equal(b.tipster, 'Fulano', 'o resto da ficha não muda');
  assert.equal(b.odd, 1.86);
  // depois liquida a ficha casada
  await run(st, [houseBet({ status: 'loss' })]);
  assert.equal(st.db.bets.get('m1').result, 'loss');
  assert.equal(st.db.bets.get('m1').profit, -Math.round(9.8 * RATE * 100) / 100);
});

test('casa: Lucas já marcou green na ficha e a casa ainda está pendente → mantém o green', async () => {
  const manual = { id: 'm1', date: '2026-11-30', bookie: 'Cloudbet', team1: 'Manchester City', team2: 'Manchester United', teams: 'x', odd: 1.85, stake: 50, result: 'win', profit: 42.5, createdAt: T0 };
  const st = memStore({ bets: [manual] });
  await run(st, [houseBet()]);
  const b = st.db.bets.get('m1');
  assert.equal(b.result, 'win');
  assert.equal(b.profit, calcProfit(9.8 * RATE, 1.85, 'win'));
});

test('duas fichas parecidas: cria a do coletor com o selo "conferir"', async () => {
  const a = { id: 'm1', date: '2026-11-30', bookie: 'Cloudbet', team1: 'Manchester City', team2: 'Manchester United', odd: 1.85, stake: 50, result: 'pendente' };
  const st = memStore({ bets: [a, Object.assign({}, a, { id: 'm2', odd: 1.83 })] });
  const n = await run(st, [houseBet()]);
  assert.equal(n.novas, 1);
  assert.equal(n.conferir, 1);
  assert.equal(st.db.bets.get('ext-cloudbet-r-1').review, 'conferir');
  assert.equal(st.db.bets.get('m1').extId, undefined);
});

test('não casa com outra casa, outro evento, odd longe ou data longe', async () => {
  const base = { date: '2026-11-30', bookie: 'Cloudbet', team1: 'Manchester City', team2: 'Manchester United', odd: 1.85, stake: 50, result: 'pendente' };
  const st = memStore({ bets: [
    Object.assign({}, base, { id: 'a', bookie: 'Stake' }),
    Object.assign({}, base, { id: 'b', team1: 'Arsenal', team2: 'Chelsea' }),
    Object.assign({}, base, { id: 'c', odd: 2.2 }),
    Object.assign({}, base, { id: 'd', date: '2026-11-27' }),
  ] });
  const n = await run(st, [houseBet()]);
  assert.equal(n.casadas, 0);
  assert.equal(n.novas, 1);
  assert.equal(n.conferir, 0);
});

test('ficha apagada de vez pelo Lucas não volta', async () => {
  const st = memStore({ tombstones: ['ext-cloudbet-r-1'] });
  const n = await run(st, [houseBet()]);
  assert.equal(n.novas, 0);
  assert.equal(st.db.bets.size, 0);
  await run(st, [houseBet({ status: 'win' })]);
  assert.equal(st.db.bets.size, 0);
});

test('estado perdido: acha a ficha pelo ID fixo e pelo extId, sem duplicar', async () => {
  const st = memStore();
  await run(st, [houseBet(), houseBet({ extId: 'r-2', event: 'Arsenal v Chelsea', odd: 2.1 })]);
  // simula a ficha r-2 casada com uma ficha manual
  const r2 = st.db.bets.get('ext-cloudbet-r-2'); st.db.bets.delete(r2.id); st.db.bets.set('m9', Object.assign(r2, { id: 'm9' }));
  st.db.state = {};
  const n = await run(st, [houseBet({ status: 'win' }), houseBet({ extId: 'r-2', event: 'Arsenal v Chelsea', odd: 2.1, status: 'loss' })]);
  assert.equal(n.novas, 0);
  assert.equal(n.atualizadas, 2);
  assert.equal(st.db.bets.size, 2);
  assert.equal(st.db.bets.get('m9').result, 'loss');
});

test('cotação fora do ar: a aposta fica para a próxima execução', async () => {
  const st = memStore();
  const n = await run(st, [houseBet({ currency: 'ERR' })]);
  assert.equal(n.adiadas, 1);
  assert.equal(st.db.bets.size, 0);
  assert.equal(st.db.state['cloudbet:acc1'].seen['r-1'], undefined);
  const n2 = await run(st, [houseBet()]);
  assert.equal(n2.novas, 1);
});

test('moeda sem cotação: entra com stake 0 e o selo "conferir"', async () => {
  const st = memStore();
  const n = await run(st, [houseBet({ currency: 'XYZ' })]);
  assert.equal(n.conferir, 1);
  const b = st.db.bets.get('ext-cloudbet-r-1');
  assert.equal(b.stake, 0);
  assert.equal(b.review, 'conferir');
  assert.equal(b.orig.rate, null);
});

test('saldo: grava em balances/{conta} só quando muda', async () => {
  const st = memStore();
  await run(st, [], { balance: { amount: 120.5, currency: 'USDT' } });
  assert.deepEqual(st.db.balances.get('acc1'), { amount: 120.5, currency: 'USDT', at: T0 + 60000, source: 'api' });
  st.writes = 0;
  await run(st, [], { balance: { amount: 120.5, currency: 'USDT' }, now: T0 + 999e3 });
  assert.equal(st.writes, 1, 'só o estado');
});

test('cotação da Binance: par direto, via USDT e par inexistente', async () => {
  const calls = [];
  const minute = Math.floor(T0 / 60000) * 60000;
  const fakeFetch = async (url) => {
    calls.push(url);
    const sym = new URL(url).searchParams.get('symbol');
    const prices = { USDTBRL: [minute, 5.43], BTCBRL: [minute, 500000], USDCBRL: [minute + 200 * 86400e3, 5.5], USDCUSDT: [minute, 1.001] };
    if (!prices[sym]) return { ok: false, status: 400, json: async () => ({ code: -1121 }) };
    return { ok: true, status: 200, json: async () => [[prices[sym][0], '0', '0', '0', String(prices[sym][1])]] };
  };
  const rate = makeRates(fakeFetch);
  assert.equal(await rate('BRL', T0), 1);
  assert.equal(await rate('USDT', T0), 5.43);
  assert.equal(await rate('BTC', T0), 500000);
  assert.equal(await rate('USDC', T0), 1.001 * 5.43, 'USDCBRL ainda não existia naquela hora: passa pelo USDT');
  assert.equal(await rate('DOGEX', T0), null);
  const n = calls.length;
  await rate('USDT', T0 + 20000); // mesmo minuto: usa o cache
  assert.equal(calls.length, n);
  const down = makeRates(async () => ({ ok: false, status: 503 }));
  await assert.rejects(() => down('USDT', T0), TransientError);
});

test('mapBet e nomes de mercado', () => {
  const b = mapBet({ referenceId: 'abc', price: '1.652', eventId: '1', marketUrl: 'soccer.asian_handicap/away?handicap=0.5', side: 'BACK', currency: 'USDT',
    stake: '1.1', createTime: '2026-11-30T21:15:30Z', status: 'ACCEPTED', returnAmount: '0.0', eventName: 'Manchester City v Manchester United', sportsKey: 'soccer' });
  assert.equal(b.status, 'pendente');
  assert.equal(b.odd, 1.652);
  assert.equal(b.stake, 1.1);
  assert.equal(b.sport, 'Futebol');
  assert.equal(b.market, 'Handicap asiático: Manchester United (-0,5)');
  assert.equal(marketLabel('soccer.total_goals/over?total=2.5'), 'Total de gols: Mais de 2,5');
  assert.equal(marketLabel('soccer.match_odds/draw'), 'Resultado final: Empate');
  assert.equal(marketLabel('basketball.moneyline/home', { team1: 'Lakers', team2: 'Celtics' }), 'Vencedor: Lakers');
  assert.equal(marketLabel('soccer.total_goals/under?period=ht&total=1.5'), 'Total de gols: Menos de 1,5 (1º tempo)');
  assert.equal(marketLabel('soccer.double_chance/home_draw', { team1: 'A', team2: 'B' }), 'Dupla chance: A ou Empate');
  assert.equal(marketLabel('soccer.something_new/yes'), 'Something new: Sim');
  assert.equal(mapBet({ status: 'WIN', currency: 'USDT', referenceId: 'x', price: '2', stake: '1', createTime: '2026-11-30T21:15:30Z' }).status, 'win');
  assert.equal(mapBet({ status: 'PUSH', currency: 'USDT', referenceId: 'x', price: '2', stake: '1', createTime: '2026-11-30T21:15:30Z' }).status, 'void');
  assert.equal(mapBet({ status: 'PARTIAL', currency: 'USDT', referenceId: 'x', price: '2', stake: '1', createTime: '2026-11-30T21:15:30Z' }).status, 'cashout');
  assert.equal(mapBet({ status: 'PRICE_ABOVE_MARKET' }).skip, 'recusadas');
  assert.equal(mapBet({ status: 'PENDING_ACCEPTANCE' }).skip, 'recusadas');
  assert.equal(mapBet({ status: 'ALGO_NOVO' }).skip, 'status desconhecido');
  assert.equal(mapBet({ status: 'WIN', currency: 'PLAY_EUR', referenceId: 'x', price: '2', stake: '1', createTime: '2026-11-30T21:15:30Z' }).skip, 'dinheiro de teste');
  assert.equal(mapBet({ status: 'WIN', currency: 'USDT', referenceId: 'x', price: '2', stake: '1', createTime: '2026-11-30T21:15:30Z', side: 'LAY' }).review, true);
});

test('evento: "Man City x Man Utd" casa com "Manchester City v Manchester United", invertido também', () => {
  const ev = splitEvent('Manchester City v Manchester United');
  assert.ok(sameEvent({ team1: 'Man City', team2: 'Man Utd' }, ev));
  assert.ok(sameEvent({ team1: 'Manchester United', team2: 'Manchester City' }, ev));
  assert.ok(sameEvent({ teams: 'Manchester City - Manchester United' }, ev));
  assert.ok(!sameEvent({ team1: 'Arsenal', team2: 'Chelsea' }, ev));
  assert.equal(localDate(Date.parse('2026-12-01T02:30:00Z')), '2026-11-30', 'madrugada em UTC ainda é o dia anterior em Brasília');
});

// Cloudbet simulada: histórico paginado, do mais recente para o mais antigo.
function fakeClient(all, { failWith } = {}) {
  const c = {
    pages: 0,
    async history(offset) { if (failWith) throw failWith; c.pages++; return { bets: all.slice(offset, offset + 50), totalBets: String(all.length) }; },
    async currencies() { return { currencies: ['PLAY_EUR', 'USDT', 'BTC'] }; },
    async balance(cur) { return { amount: cur === 'USDT' ? '77.5' : '0.001' }; },
  };
  return c;
}
const cb = (i, status = 'WIN') => ({ referenceId: 'id' + i, price: '1.9', marketUrl: 'soccer.match_odds/home', side: 'BACK', currency: 'USDT', stake: '10',
  createTime: new Date(T0 - i * 3600e3).toISOString(), status, returnAmount: status === 'WIN' ? '19' : '0', eventName: `Time ${i} v Rival ${i}`, sportsKey: 'soccer' });

test('histórico: primeira vez lê tudo; depois para cedo, mas sempre acha as pendentes antigas', async () => {
  const all = Array.from({ length: 180 }, (_, i) => cb(i, i === 150 ? 'ACCEPTED' : 'WIN'));
  const c1 = fakeClient(all);
  assert.equal((await readHistory(c1, {}, false)).length, 180);
  assert.equal(c1.pages, 4);
  const seen = Object.fromEntries(all.map((b, i) => [b.referenceId, i === 150 ? 'pendente' : 'win']));
  const c2 = fakeClient(all);
  await readHistory(c2, seen, true);
  assert.equal(c2.pages, 4, 'vai até a página da pendente (posição 150)');
  delete seen.id150; seen.id150 = 'win';
  const c3 = fakeClient(all);
  await readHistory(c3, seen, true);
  assert.equal(c3.pages, 1, 'sem pendentes: para na primeira página já vista');
});

test('main: segredos faltando não falha; execução completa só imprime contagens', async () => {
  const logs = [];
  assert.equal(await main({}, { log: (m) => logs.push(m) }), 0);
  assert.match(logs[0], /Segredos ainda não configurados/);

  const all = [cb(1, 'ACCEPTED'), cb(2, 'WIN'), cb(3, 'PRICE_ABOVE_MARKET'), Object.assign(cb(4), { currency: 'PLAY_EUR' })];
  const st = memStore({ settings: { accounts: [ACCOUNT, Object.assign({}, ACCOUNT, { id: 'x', house: 'Stake', collector: 'robo' })] } });
  const out = [];
  const env = { CLOUDBET_API_KEY: 'k', FIREBASE_SERVICE_ACCOUNT: '{}', FIREBASE_UID: 'u' };
  assert.equal(await main(env, { log: (m) => out.push(m), store: st, client: fakeClient(all), rate: rateFake, now: T0 }), 0);
  const text = out.join('\n');
  assert.match(text, /Primeira importação/);
  assert.match(text, /2 novas/);
  assert.match(text, /1 ignoradas \(recusadas\)/);
  assert.match(text, /1 ignoradas \(dinheiro de teste\)/);
  assert.match(text, /saldo lido/);
  for (const secret of ['Time 1', 'Rival', 'id1', '77.5', '10', '19', 'USDT', 'acc1']) assert.ok(!text.includes(secret), 'log sem valores/eventos/IDs: ' + secret);
  assert.deepEqual(st.db.balances.get('acc1').amount, 77.5);
  assert.equal(st.db.bets.size, 2);

  const out2 = [];
  await main(env, { log: (m) => out2.push(m), store: memStore({ settings: { accounts: [] } }), client: fakeClient([]) });
  assert.match(out2[0], /Nenhuma conta da Cloudbet/);
});

test('erros sem valores no log', () => {
  assert.match(describe(new CloudbetError(403)), /plano B/);
  assert.match(describe(new CloudbetError(401)), /CLOUDBET_API_KEY/);
  assert.match(describe(new LoginError(400, "INVALID_LOGIN_CREDENTIALS")), /rode o instalador de novo/);
  assert.match(describe(new FirestoreRestError(403)), /regras do Firestore/);
  for (const e of [new LoginError(400, "INVALID_LOGIN_CREDENTIALS"), new FirestoreRestError(500), new CloudbetError(0)]) assert.ok(!/@/.test(describe(e)));
  assert.match(describe({ code: 7 }), /papéis da conta de serviço/);
});
