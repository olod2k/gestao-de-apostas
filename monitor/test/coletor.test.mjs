// Testes do coletor sem internet: Cloudbet, cotação e Firestore simulados.
// Rodar: cd monitor && node --test test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runCollector, makeRates, TransientError, calcProfit, localDate, sameEvent, splitEvent } from '../comum.mjs';
import { mapBet, eventInfo, marketLabel, readHistory, main, describe, isGrave, CloudbetError, makeClient, nomeDaSelecao, consertarMercado } from '../cloudbet.mjs';
import { main as corrigirMercados } from '../corrigir-mercados.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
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

test('observação é só do Lucas: o coletor não escreve nela, nem ao criar, nem ao casar, nem ao liquidar', async () => {
  const st = memStore({ bets: [{ id: 'm1', date: '2026-11-30', bookie: 'Cloudbet', team1: 'Man City', team2: 'Man Utd', teams: 'Man City x Man Utd',
    odd: 1.85, stake: 53, result: 'pendente', profit: 0, notes: 'minha nota' }] });
  const r2 = (o = {}) => houseBet(Object.assign({ extId: 'r-2', event: 'Arsenal v Chelsea', odd: 2.1 }, o));
  await run(st, [houseBet(), r2()]);
  await run(st, [houseBet({ status: 'win', payout: 18.13 }), r2({ status: 'loss' })], { now: T0 + 120000 });
  assert.equal(st.db.bets.get('m1').extId, 'r-1', 'casou com a ficha do Lucas');
  assert.equal(st.db.bets.get('m1').notes, 'minha nota', 'a observação dele fica como está');
  assert.equal(st.db.bets.get('ext-cloudbet-r-2').notes, '', 'ficha do coletor sem observação');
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

test('cashout que devolveu a stake inteira = aposta cancelada: entra como devolvida (também ficha já gravada)', async () => {
  const st = memStore();
  await run(st, [houseBet({ status: 'cashout', payout: 9.8 })]);
  let b = st.db.bets.get('ext-cloudbet-r-1');
  assert.equal(b.result, 'void');
  assert.equal(b.profit, 0);
  assert.equal(b.cashout, undefined);
  // ficha que um coletor antigo gravou como cashout com a stake de volta: vira devolvida na próxima leitura
  const st2 = memStore({ state: { 'cloudbet:acc1': { seen: { 'r-2': 'cashout' } } },
    bets: [{ id: 'ext-cloudbet-r-2', extId: 'r-2', bookie: 'Cloudbet', result: 'cashout', stake: 9.8 * RATE, odd: 1.85, cashout: 9.8 * RATE, profit: 0, date: '2026-11-30' }] });
  await run(st2, [houseBet({ extId: 'r-2', status: 'cashout', payout: 9.8 })]);
  b = st2.db.bets.get('ext-cloudbet-r-2');
  assert.equal(b.result, 'void');
  assert.equal(b.profit, 0);
  // cashout com outro valor continua cashout
  const st3 = memStore();
  await run(st3, [houseBet({ status: 'cashout', payout: 9.5 })]);
  assert.equal(st3.db.bets.get('ext-cloudbet-r-1').result, 'cashout');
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
  const st = memStore({ bets: [a, Object.assign({}, a, { id: 'm2' })] });
  const n = await run(st, [houseBet({ odd: 1.85 })]);
  assert.equal(n.novas, 1);
  assert.equal(n.conferir, 1);
  assert.equal(st.db.bets.get('ext-cloudbet-r-1').review, 'conferir');
  assert.equal(st.db.bets.get('m1').extId, undefined);
});

test('fichas parecidas: desempata pela odd igual e depois pela stake próxima', async () => {
  const a = { id: 'm1', date: '2026-11-30', bookie: 'Cloudbet', team1: 'Manchester City', team2: 'Manchester United', odd: 1.85, stake: 50, result: 'pendente' };
  let st = memStore({ bets: [a, Object.assign({}, a, { id: 'm2', odd: 1.83 })] });
  let n = await run(st, [houseBet({ odd: 1.83 })]);
  assert.deepEqual([n.casadas, n.novas], [1, 0]);
  assert.equal(st.db.bets.get('m2').extId, 'r-1');
  st = memStore({ bets: [Object.assign({}, a, { stake: 20 }), Object.assign({}, a, { id: 'm2', stake: 9.8 * 5.4321 + 0.5 })] });
  n = await run(st, [houseBet({ odd: 1.85 })]);
  assert.deepEqual([n.casadas, n.novas], [1, 0]);
  assert.equal(st.db.bets.get('m2').extId, 'r-1');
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

test('mapBet (API v4) e nomes de mercado', () => {
  const info = eventInfo({ name: 'Manchester City V Manchester United', home: { name: 'Manchester City' }, away: { name: 'Manchester United' }, sport: { key: 'soccer' }, competition: { name: 'Premier League' } });
  assert.deepEqual(info, { event: 'Manchester City x Manchester United', team1: 'Manchester City', team2: 'Manchester United', sport: 'soccer', competition: 'Premier League' });
  const base = { betType: 'STRAIGHT', betId: 'abc', currency: 'USDT', createTime: '2026-11-30T21:15:30Z', state: 'ACCEPTED', result: 'PENDING', price: '1.652', stake: '1.1', channel: 'WEB',
    selection: { eventId: '1', marketUrl: 'soccer.asian_handicap/away?handicap=0.5', price: '1.652' } };
  const b = mapBet(base, info);
  assert.equal(b.extId, 'abc');
  assert.equal(b.status, 'pendente');
  assert.equal(b.odd, 1.652);
  assert.equal(b.stake, 1.1);
  assert.equal(b.payout, 0);
  assert.equal(b.sport, 'Futebol');
  assert.equal(b.competition, 'Premier League');
  assert.equal(b.event, 'Manchester City x Manchester United');
  assert.equal(b.market, 'Handicap asiático: Manchester United (-0,5)');
  assert.equal(b.review, undefined);
  // winLoss é o lucro líquido; o contrato recebe o retorno bruto
  const set = (o) => Object.assign({}, base, { state: 'COMPLETED', isSettled: true }, o);
  assert.equal(mapBet(set({ result: 'WIN', winLoss: '0.7172' }), info).payout, 1.8172);
  assert.equal(mapBet(set({ result: 'LOSS', winLoss: '-1.1' }), info).payout, 0);
  assert.equal(mapBet(set({ result: 'PUSH', winLoss: '0' }), info).status, 'void');
  const dh = mapBet(set({ result: 'PARTIAL', winLoss: '0.2' }), info);
  assert.deepEqual([dh.status, dh.payout], ['cashout', 1.3]);
  assert.equal(mapBet(set({ result: 'CASHED_OUT', winLoss: '-0.5' }), info).payout, 0.6);
  assert.equal(mapBet(set({ state: 'CANCELLED', result: 'PENDING' }), info).status, 'void');
  assert.equal(mapBet(set({ result: 'HALF_WIN' }), info).status, 'halfwin');
  assert.equal(mapBet(Object.assign({}, base, { state: 'REJECTED' })).skip, 'recusadas');
  assert.equal(mapBet(Object.assign({}, base, { state: 'PENDING_ACCEPTANCE' })).skip, 'aguardando aceite');
  assert.equal(mapBet(set({ result: 'ALGO_NOVO' })).skip, 'status desconhecido');
  assert.equal(mapBet(Object.assign({}, base, { currency: 'PLAY_EUR' })).skip, 'dinheiro de teste');
  assert.equal(mapBet(Object.assign({}, base, { betType: 'MULTIPLE', selection: undefined, selections: [{}, {}] })).skip, undefined, 'múltipla agora vira ficha');
  assert.equal(mapBet(Object.assign({}, base, { betType: 'OUTRO_TIPO' })).skip, 'tipo desconhecido');
  // Múltipla (5/dez/2026): ficha múltipla com os jogos no mercado e as pernas para o casamento
  const jogos = new Map([['1', Object.assign({}, info, { startAt: Date.parse('2026-12-01T20:00:00Z') })],
    ['2', Object.assign(eventInfo({ home: { name: 'Lakers' }, away: { name: 'Celtics' }, sport: { key: 'basketball' }, competition: { name: 'NBA' } }), { startAt: Date.parse('2026-12-02T01:00:00Z') })]]);
  const multi = { betType: 'MULTIPLE', betId: 'mul1', currency: 'USDT', createTime: '2026-11-30T21:15:30Z', state: 'COMPLETED', result: 'WIN', price: '3.3', stake: '2', winLoss: '4.6',
    selections: [{ eventId: '1', marketUrl: 'soccer.match_odds/home', price: '1.5', result: 'WIN' }, { eventId: '2', marketUrl: 'basketball.moneyline/away', price: '2.2', result: 'WIN' }] };
  const mb = mapBet(multi, jogos);
  assert.equal(mb.kind, 'multipla');
  assert.equal(mb.event, 'Múltipla');
  assert.equal(mb.market, 'Resultado final: Manchester City (Manchester City x Manchester United) + Vencedor: Celtics (Lakers x Celtics)');
  assert.deepEqual(mb.legs, [{ event: 'Manchester City x Manchester United', market: 'Resultado final: Manchester City' }, { event: 'Lakers x Celtics', market: 'Vencedor: Celtics' }]);
  assert.deepEqual([mb.status, mb.odd, mb.stake, mb.payout, mb.sport, mb.competition, mb.review], ['win', 3.3, 2, 6.6, '', '', undefined]);
  assert.equal(mb.eventAt, Date.parse('2026-12-02T01:00:00Z'), 'data do último jogo');
  const semUm = mapBet(multi, new Map([['1', info]]));
  assert.deepEqual([semUm.review, semUm.eventAt], [true, undefined], 'jogo desconhecido: conferir e data da aposta');
  // Criar aposta (mesmo jogo): simples com as seleções unidas
  const sgp = mapBet(Object.assign({}, multi, { betType: 'SAME_GAME_PARLAY', selections: [{ eventId: '1', marketUrl: 'soccer.match_odds/home', price: '1.5' },
    { eventId: '1', marketUrl: 'soccer.total_goals/over?total=2.5', price: '1.9' }] }), jogos);
  assert.deepEqual([sgp.kind, sgp.event, sgp.market, sgp.competition], [undefined, 'Manchester City x Manchester United', 'Resultado final: Manchester City + Total de gols: Mais de 2,5', 'Premier League']);
  // Cashout de múltipla (registro separado, sem odd): só atualiza a ficha que já existe
  const com = mapBet({ betType: 'CASHOUT', betId: 'mul1', currency: 'USDT', createTime: multi.createTime, state: 'COMPLETED', result: 'CASHED_OUT', cashoutAmount: '3', selections: multi.selections });
  assert.deepEqual([com.status, com.payout, com.onlyUpdate, com.kind], ['cashout', 3, true, 'multipla']);
  // sem o jogo: nome do mercado da casa quando vier, esporte pela URL e selo "conferir"
  const p = mapBet(Object.assign({}, base, { selection: { eventId: '9', marketUrl: 'american_football.player_props_receptions_player_ou_incl_ot/over?total=4.5', price: '1.652', marketName: 'Receptions', outcomeName: 'Over 4.5' } }));
  assert.deepEqual([p.market, p.sport, p.event, p.review], ['Receptions: Over 4.5', 'Futebol Americano', '', true]);
  const co = mapBet({ betType: 'CASHOUT', betId: 'abc', currency: 'USDT', createTime: base.createTime, state: 'COMPLETED', result: 'CASHED_OUT', cashoutAmount: '0.8', selections: [base.selection] });
  assert.deepEqual([co.status, co.payout, co.onlyUpdate], ['cashout', 0.8, true]);
  assert.equal(marketLabel('soccer.total_goals/over?total=2.5'), 'Total de gols: Mais de 2,5');
  assert.equal(marketLabel('soccer.match_odds/draw'), 'Resultado final: Empate');
  assert.equal(marketLabel('basketball.moneyline/home', { team1: 'Lakers', team2: 'Celtics' }), 'Vencedor: Lakers');
  assert.equal(marketLabel('soccer.total_goals/under?period=ht&total=1.5'), 'Total de gols: Menos de 1,5 (1º tempo)');
  assert.equal(marketLabel('soccer.double_chance/home_draw', { team1: 'A', team2: 'B' }), 'Dupla chance: A ou Empate');
  assert.equal(marketLabel('soccer.something_new/yes'), 'Something new: Sim');
});

// Visto de verdade em 4/dez/2026 (MMA): o nome da seleção veio como molde em código de endereço.
const MOLDE_KO = 'outcome=%7B%7Bhome%7D%7D%20by%20ko';
test('Cloudbet: nome da seleção em molde ({{home}}/{{away}} em código) vira o nome do lutador', () => {
  const ev = { team1: 'Magomed Tuchalov', team2: 'Ion Cutelaba' };
  assert.equal(nomeDaSelecao(MOLDE_KO, ev), 'Magomed Tuchalov by ko');
  assert.equal(nomeDaSelecao('outcome=%7B%7Baway%7D%7D%20by%20decision', ev), 'Ion Cutelaba by decision');
  assert.equal(nomeDaSelecao('{{away}} by submission', ev), 'Ion Cutelaba by submission');
  assert.equal(nomeDaSelecao('outcome=Over%20%7B%7Btotal%7D%7D', ev, 'mma.total_rounds/over?total=2.5'), 'Over 2.5');
  assert.equal(nomeDaSelecao('Over 3.5', ev), 'Over 3.5', 'nome normal fica como veio');
  assert.equal(nomeDaSelecao('Uran Satybaldiev by ko', ev), 'Uran Satybaldiev by ko');
  assert.equal(nomeDaSelecao(MOLDE_KO, {}), '', 'sem o jogo não dá para completar');

  const base = { betType: 'STRAIGHT', betId: 'mma-1', currency: 'USDT', createTime: '2026-12-04T15:00:00Z', state: 'ACCEPTED', result: 'PENDING', price: '4.08', stake: '5',
    selection: { eventId: '77', marketUrl: 'mma.winning_method/home_ko', price: '4.08', marketName: 'Winning method', outcomeName: MOLDE_KO } };
  const info = { event: 'Magomed Tuchalov x Ion Cutelaba', team1: 'Magomed Tuchalov', team2: 'Ion Cutelaba', sport: 'mma', competition: 'UFC' };
  assert.equal(mapBet(base, info).market, 'Winning method: Magomed Tuchalov by ko');
  // sem o jogo: não grava o molde; usa o rótulo montado pelo endereço do mercado
  assert.doesNotMatch(mapBet(base, null).market, /%7B|\{\{|outcome=/);

  // ficha já gravada com o molde: corrige pelos times da própria ficha
  assert.equal(consertarMercado('Winning method: ' + MOLDE_KO, { team1: 'Magomed Tuchalov', team2: 'Ion Cutelaba' }), 'Winning method: Magomed Tuchalov by ko');
  assert.equal(consertarMercado('Winning method: Magomed Tuchalov by ko', ev), null, 'já está certo');
  assert.equal(consertarMercado('Winning method: ' + MOLDE_KO, { team1: 'Só um nome', team2: '' }), null, 'sem os dois times fica como está');
});

test('correção dos mercados da Cloudbet: prévia não grava; aplicar guarda backup e grava só market e updatedAt', async () => {
  const errado = 'Winning method: ' + MOLDE_KO;
  const st = memStore({ bets: [
    { id: 'ext-cloudbet-1', bookie: 'Cloudbet', date: '2026-12-05', team1: 'Magomed Tuchalov', team2: 'Ion Cutelaba', teams: 'Magomed Tuchalov x Ion Cutelaba', market: errado, result: 'pendente', notes: '', updatedAt: 1 },
    { id: 'ext-cloudbet-2', bookie: 'Cloudbet', date: '2026-12-04', team1: 'Uran Satybaldiev', team2: 'Ivan Gnizditskiy', market: 'Winning method: Uran Satybaldiev by ko', result: 'pendente', updatedAt: 1 },
    { id: 'ext-cloudbet-3', bookie: 'Cloudbet', date: '2026-12-01', team1: 'Sem rival', team2: '', market: errado, result: 'loss', updatedAt: 1 },
    { id: 'ext-cloudbet-4', bookie: 'Cloudbet', date: '2026-12-01', team1: 'A', team2: 'B', market: errado, result: 'win', deletedAt: 5, updatedAt: 1 },
    { id: 'ext-stake-1', bookie: 'Stake', date: '2026-12-01', team1: 'A', team2: 'B', market: errado, result: 'win', updatedAt: 1 },
  ] });
  st.betsOfHouse = async (casa) => [...st.db.bets.values()].filter((b) => b.bookie === casa).map((b) => structuredClone(b));
  const logs = [];
  assert.equal(await corrigirMercados([], {}, { store: st, log: (l) => logs.push(l) }), 0);
  assert.equal(st.writes, 0, 'prévia não grava');
  assert.match(logs[0], /^2 fichas da Cloudbet com o mercado em código; 1 podem ser corrigidas\./);
  assert.match(logs.join('\n'), /→ "Winning method: Magomed Tuchalov by ko"/);
  assert.match(logs.join('\n'), /Fica como está \(sem os dois times na ficha\): 01\/12\/2026 · Sem rival/);

  const backupFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mercados-')), 'backup.json');
  assert.equal(await corrigirMercados(['--aplicar'], {}, { store: st, log: () => {}, backupFile, now: 99 }), 0);
  assert.deepEqual(JSON.parse(fs.readFileSync(backupFile, 'utf8')), { 'ext-cloudbet-1': errado });
  const b1 = st.db.bets.get('ext-cloudbet-1');
  assert.deepEqual([b1.market, b1.updatedAt, b1.result, b1.notes], ['Winning method: Magomed Tuchalov by ko', 99, 'pendente', '']);
  assert.equal(st.db.bets.get('ext-cloudbet-3').market, errado, 'sem os dois times: intocada');
  assert.equal(st.db.bets.get('ext-cloudbet-4').market, errado, 'lixeira: intocada');
  assert.equal(st.db.bets.get('ext-stake-1').market, errado, 'só a Cloudbet');
  assert.equal(st.writes, 1);
});

test('evento: "Man City x Man Utd" casa com "Manchester City v Manchester United", invertido também', () => {
  const ev = splitEvent('Manchester City v Manchester United');
  assert.ok(sameEvent({ team1: 'Man City', team2: 'Man Utd' }, ev));
  assert.ok(sameEvent({ team1: 'Manchester United', team2: 'Manchester City' }, ev));
  assert.ok(sameEvent({ teams: 'Manchester City - Manchester United' }, ev));
  assert.ok(!sameEvent({ team1: 'Arsenal', team2: 'Chelsea' }, ev));
  assert.equal(localDate(Date.parse('2026-12-01T02:30:00Z')), '2026-11-30', 'madrugada em UTC ainda é o dia anterior em Brasília');
});

// Cloudbet simulada (API v4): histórico paginado do mais recente para o mais antigo, só "window" apostas visíveis
// sem filtro de data (a API mostra 90 dias), busca por ID e o jogo pelo feed.
function fakeClient(all, { failWith, window = Infinity } = {}) {
  const visible = all.slice(0, window);
  const c = {
    pages: 0, byIds: 0, events: 0,
    async bets(offset) { if (failWith) throw failWith; c.pages++; return { items: visible.slice(offset, offset + 50), hasNext: offset + 50 < visible.length }; },
    async betsByIds(ids) { c.byIds++; assert.ok(ids.length <= 20); return { items: all.filter((b) => ids.includes(b.betId)), hasNext: false }; },
    async event(id) {
      c.events++;
      if (id === '404') throw new CloudbetError(404);
      return { name: `Time ${id} V Rival ${id}`, home: { name: 'Time ' + id }, away: { name: 'Rival ' + id }, sport: { key: 'soccer' }, competition: { name: 'Liga' } };
    },
    async currencies() { return { currencies: ['PLAY_EUR', 'USDT', 'BTC'] }; },
    async balance(cur) { return { amount: cur === 'USDT' ? '77.5' : '0.001' }; },
  };
  return c;
}
const cb = (i, result = 'WIN') => ({
  betType: 'STRAIGHT', betId: 'id' + i, betslipId: 's' + i, positionId: 'p' + i, currency: 'USDT', channel: 'WEB',
  createTime: new Date(T0 - i * 3600e3).toISOString(), state: result === 'PENDING' ? 'ACCEPTED' : 'COMPLETED', isSettled: result !== 'PENDING', result,
  price: '1.9', stake: '10', potentialReturnAmount: '19', ...(result === 'WIN' ? { winLoss: '9' } : result === 'LOSS' ? { winLoss: '-10' } : {}),
  selection: { eventId: String(i), marketUrl: 'soccer.match_odds/home', price: '1.9', result },
});

test('histórico: primeira vez lê tudo; depois para cedo e busca as pendentes antigas pelo ID', async () => {
  const all = Array.from({ length: 180 }, (_, i) => cb(i, i === 150 ? 'PENDING' : 'WIN'));
  const c1 = fakeClient(all);
  assert.equal((await readHistory(c1, {}, false)).length, 180);
  assert.equal(c1.pages, 4);
  const seen = Object.fromEntries(all.map((b, i) => [b.betId, i === 150 ? 'pendente' : 'win']));
  const c2 = fakeClient(all);
  const r2 = await readHistory(c2, seen, true);
  assert.equal(c2.pages, 1, 'para na primeira página já vista');
  assert.equal(c2.byIds, 1, 'a pendente da posição 150 vem pelo ID');
  assert.ok(r2.some((b) => b.betId === 'id150'));
  const c3 = fakeClient(all, { window: 100 });
  const r3 = await readHistory(c3, seen, false);
  assert.equal(c3.pages, 2);
  assert.ok(r3.some((b) => b.betId === 'id150'), 'pendente fora dos 90 dias também');
  seen.id150 = 'win';
  const c4 = fakeClient(all);
  await readHistory(c4, seen, true);
  assert.deepEqual([c4.pages, c4.byIds], [1, 0]);
});

test('cliente da Cloudbet: endereços da API v4, espera o limite e repete uma vez no 429', async () => {
  const urls = [];
  let first = true;
  const fetchFn = async (url) => {
    urls.push(url.replace('https://sports-api.cloudbet.com/pub', ''));
    if (url.includes('/v4/bets?limit') && first) { first = false; return { ok: false, status: 429 }; }
    if (url.includes('markets=')) return { ok: false, status: 400 };
    return { ok: true, status: 200, json: async () => ({ items: [], hasNext: false }) };
  };
  const c = makeClient('k', fetchFn, { gap: 1 });
  await c.bets(50);
  await c.betsByIds(['a', 'b']);
  await c.event('77', 'soccer.match_odds');
  assert.deepEqual(urls, ['/v4/bets?limit=50&offset=50', '/v4/bets?limit=50&offset=50', '/v4/bets?betIds=a&betIds=b',
    '/v2/odds/events/77?markets=soccer.match_odds', '/v2/odds/events/77']);
  await assert.rejects(makeClient('k', async () => ({ ok: false, status: 404 }), { gap: 1 }).bets(0), (e) => e instanceof CloudbetError && e.status === 404);
});

test('main: segredos faltando não falha; execução completa só imprime contagens', async () => {
  const logs = [];
  assert.equal(await main({}, { log: (m) => logs.push(m) }), 0);
  assert.match(logs[0], /Segredos ainda não configurados/);

  const all = [cb(1, 'PENDING'), cb(2, 'WIN'), Object.assign(cb(3), { state: 'REJECTED' }), Object.assign(cb(4), { currency: 'PLAY_EUR' }),
    Object.assign(cb(5), { selection: Object.assign({}, cb(5).selection, { eventId: '404' }) })];
  const st = memStore({ settings: { accounts: [ACCOUNT, Object.assign({}, ACCOUNT, { id: 'x', house: 'Stake', collector: 'robo' })] } });
  const out = [];
  const env = { CLOUDBET_API_KEY: 'k', FIREBASE_SERVICE_ACCOUNT: '{}', FIREBASE_UID: 'u' };
  const client = fakeClient(all);
  assert.equal(await main(env, { log: (m) => out.push(m), store: st, client, rate: rateFake, now: T0 }), 0);
  assert.equal(client.events, 3, 'um jogo por aposta nova (recusada e dinheiro de teste não consultam)');
  const text = out.join('\n');
  assert.match(text, /Primeira importação/);
  assert.match(text, /3 novas/);
  assert.match(text, /1 para conferir/);
  assert.match(text, /1 ignoradas \(recusadas\)/);
  assert.match(text, /1 ignoradas \(dinheiro de teste\)/);
  assert.match(text, /saldo lido/);
  for (const secret of ['Time 1', 'Rival', 'id1', '77.5', '10', '19', 'USDT', 'acc1']) assert.ok(!text.includes(secret), 'log sem valores/eventos/IDs: ' + secret);
  assert.deepEqual(st.db.balances.get('acc1').amount, 77.5);
  assert.equal(st.db.bets.size, 3);
  const b1 = st.db.bets.get('ext-cloudbet-id1');
  assert.deepEqual([b1.team1, b1.team2, b1.competition, b1.sport, b1.result], ['Time 1', 'Rival 1', 'Liga', 'Futebol', 'pendente']);
  assert.equal(st.db.bets.get('ext-cloudbet-id5').review, 'conferir', 'jogo não encontrado: conferir');
  const again = fakeClient(all);
  await main(env, { log: () => {}, store: st, client: again, rate: rateFake, now: T0 + 1000 });
  assert.equal(again.events, 0, 'na segunda vez não consulta jogo de aposta conhecida');

  const out2 = [];
  await main(env, { log: (m) => out2.push(m), store: memStore({ settings: { accounts: [] } }), client: fakeClient([]) });
  assert.match(out2[0], /Nenhuma conta da Cloudbet/);
});

test('erros sem valores no log', () => {
  assert.match(describe(new CloudbetError(403)), /plano B/);
  assert.match(describe(new CloudbetError(401)), /CLOUDBET_API_KEY/);
  assert.match(describe(new LoginError(400, "INVALID_LOGIN_CREDENTIALS")), /rode o instalador de novo/);
  assert.match(describe(new FirestoreRestError(403)), /regras do Firestore/);
  // Cota grátis do dia (4/dez/2026): frase que diz quando volta, e continua passageira (aviso só depois de 2 h).
  assert.match(describe(new FirestoreRestError(429)), /cota grátis do dia acabou e volta às 5h/);
  assert.match(describe({ code: 8 }), /cota grátis do dia/);
  assert.equal(isGrave(new FirestoreRestError(429)), false);
  for (const e of [new LoginError(400, "INVALID_LOGIN_CREDENTIALS"), new FirestoreRestError(500), new CloudbetError(0)]) assert.ok(!/@/.test(describe(e)));
  assert.match(describe({ code: 7 }), /papéis da conta de serviço/);
});
