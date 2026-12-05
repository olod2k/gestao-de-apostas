// Testes da leitura da Stake pelo Chrome (fase 4) sem internet: casamento, leitor das respostas da Stake (dados
// inventados no formato do site), extensão (leitor.js rodando num documento falso e regras do manifest) e o programa do PC.
// Rodar: cd monitor && node --test test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import crypto from 'node:crypto';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { runCollector, faixasDeDias } from '../comum.mjs';
import { lerApostasStake, resultado, evento } from '../stake-leitor.mjs';
import { atender, receberApostas, lerMensagem, empacotar, main, testar, travar, OcupadoError, VERSAO } from '../stake.mjs';

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const EXT = path.join(RAIZ, 'robo', 'extensao');

function memStore({ bets = [], settings = null, state = {} } = {}) {
  const db = { bets: new Map(bets.map((b) => [b.id, structuredClone(b)])), balances: new Map(), state: structuredClone(state) };
  const ops = [];
  const s = {
    db, writes: 0,
    async monitorSettings() { return settings; },
    async setting() { return null; },
    async state() { return structuredClone(db.state); },
    async getBets(ids) { const m = new Map(); ids.forEach((id) => db.bets.has(id) && m.set(id, structuredClone(db.bets.get(id)))); return m; },
    async findByExtIds(ext) { return [...db.bets.values()].filter((b) => ext.includes(b.extId)).map((b) => structuredClone(b)); },
    async betsBetweenDates(a, z) { return [...db.bets.values()].filter((b) => b.date >= a && b.date <= z).map((b) => structuredClone(b)); },
    async betsToReview() { return []; },
    async tombstoned() { return new Set(); },
    async balance(id) { return db.balances.get(id) || null; },
    create(bet) { ops.push(() => db.bets.set(bet.id, structuredClone(bet))); },
    update(id, f, remove = []) { ops.push(() => { const d = Object.assign(db.bets.get(id), structuredClone(f)); remove.forEach((k) => delete d[k]); }); },
    setBalance(id, data) { ops.push(() => db.balances.set(id, data)); },
    saveState(key, value) { ops.push(() => { db.state[key] = structuredClone(value); }); },
    async commit() { const list = ops.splice(0); s.writes += list.length; list.forEach((fn) => fn()); },
  };
  return s;
}

const ACC = { id: 'st1', house: 'Stake', name: 'Stake principal', bankId: 'b1', currency: 'BRL', collector: 'extensao' };
const T0 = Date.parse('2026-11-20T22:00:00Z'); // 19h em Brasília
const real = async (cur) => (cur === 'BRL' ? 1 : null);
const aposta = (o = {}) => Object.assign({ extId: 's-1', placedAt: T0, event: 'Flamengo x Palmeiras', market: 'Resultado final: Flamengo',
  sport: 'Futebol', odd: 2.1, currency: 'BRL', stake: 50, payout: 105, status: 'win' }, o);
const imp = (id, o = {}) => Object.assign({ id, date: '2026-11-20', bookie: 'Stake', team1: 'Flamengo', team2: 'Palmeiras', teams: 'Flamengo x Palmeiras',
  market: 'Flamengo', odd: 2.1, stake: 50, result: 'win', profit: 55, createdAt: 1, notes: '' }, o);
const rodar = (st, bets, extra = {}) => runCollector(Object.assign({ key: 'stake:st1', account: ACC, bets, store: st, rate: real, source: 'extensao', duvida: 'mais-parecida', now: T0 + 1000 }, extra));

/* ------------------------------------------------------------------
   Casamento (comum.mjs)
   ------------------------------------------------------------------ */
test('importação: casa com a ficha imp_ que já existe, sem duplicar', async () => {
  const st = memStore({ bets: [imp('imp_abc')] });
  const n = await rodar(st, [aposta()]);
  assert.equal(n.casadas, 1);
  assert.equal(n.novas, 0);
  assert.equal(st.db.bets.size, 1, 'nenhuma ficha nova');
  const d = st.db.bets.get('imp_abc');
  assert.equal(d.extId, 's-1');
  assert.equal(d.account, 'Stake principal');
  assert.deepEqual(d.orig, { currency: 'BRL', stake: 50, payout: 105, rate: 1 });
  assert.equal(d.review, undefined);
  assert.equal(d.notes, '');
});

test('dúvida entre duas fichas: liga à mais parecida e marca "conferir", sem criar ficha', async () => {
  // stakes 46 e 53 contra 50: nenhuma a até 3%, então sobra dúvida
  const st = memStore({ bets: [imp('imp_1', { stake: 46, createdAt: 1 }), imp('imp_2', { stake: 53, createdAt: 2 })] });
  const n = await rodar(st, [aposta({ stake: 50 })]);
  assert.equal(n.novas, 0);
  assert.equal(n.casadas, 1);
  assert.equal(n.conferir, 1);
  assert.equal(st.db.bets.size, 2);
  assert.equal(st.db.bets.get('imp_2').extId, 's-1', 'stake 53 é a mais perto de 50');
  assert.equal(st.db.bets.get('imp_2').review, 'conferir');
  assert.equal(st.db.bets.get('imp_1').extId, undefined);
  // e a outra aposta igual liga à que sobrou
  const n2 = await rodar(st, [aposta({ stake: 50 }), aposta({ extId: 's-2', stake: 46 })], { now: T0 + 2000 });
  assert.equal(n2.casadas, 1);
  assert.equal(st.db.bets.get('imp_1').extId, 's-2');
});

test('dúvida com a regra padrão (Cloudbet) continua criando a ficha do coletor com "conferir"', async () => {
  const st = memStore({ bets: [imp('imp_1', { stake: 40 }), imp('imp_2', { stake: 60 })] });
  const n = await rodar(st, [aposta({ stake: 50 })], { duvida: 'nova', source: 'api' });
  assert.equal(n.novas, 1);
  assert.equal(st.db.bets.get('ext-stake-s-1').review, 'conferir');
});

test('múltipla: entra no formato do app e casa com a múltipla importada do Pro Stake pela odd', async () => {
  const multi = aposta({ extId: 'm-1', kind: 'multipla', event: 'Múltipla', odd: 4.62,
    market: 'Flamengo (Flamengo x Palmeiras) + Mais de 2,5 (Real Madrid x Barcelona)',
    legs: [{ event: 'Flamengo x Palmeiras', market: 'Flamengo' }, { event: 'Real Madrid x Barcelona', market: 'Mais de 2,5' }] });
  const st = memStore();
  await rodar(st, [multi]);
  const nova = st.db.bets.get('ext-stake-m-1');
  assert.equal(nova.kind, 'multipla');
  assert.equal(nova.team1, 'Múltipla');
  assert.equal(nova.team2, '');
  assert.equal(nova.source, 'extensao');
  assert.match(nova.market, / \+ /);
  // casamento com ficha importada (Pro Stake não tem o tipo: o texto diz que é múltipla)
  const st2 = memStore({ bets: [imp('imp_m', { team1: 'Multiple', team2: '', teams: 'Multiple x ', market: 'Flamengo + Over 2.5', odd: 4.6 }),
    imp('imp_s', { odd: 4.62 })] });
  const n = await rodar(st2, [multi]);
  assert.equal(n.casadas, 1);
  assert.equal(st2.db.bets.get('imp_m').extId, 'm-1');
  assert.equal(st2.db.bets.get('imp_s').extId, undefined, 'a simples de um dos jogos perde para a ficha que é múltipla');
});

/* ------------------------------------------------------------------
   Leitor das respostas da Stake (formato do site, dados inventados)
   ------------------------------------------------------------------ */
const fixture = (casa, fora, o = {}) => Object.assign({
  id: 'fx-' + casa, name: `${casa} - ${fora}`,
  data: { __typename: 'SportFixtureDataMatch', isOutright: false, teams: [{ name: fora, qualifier: 'away' }, { name: casa, qualifier: 'home' }] },
  tournament: { name: 'Brasileirão Série A', category: { name: 'Brasil', sport: { name: 'Futebol', slug: 'soccer' } } },
}, o);
const perna = (fx, mercado, selecao, odds) => ({ odds, status: 'pending', outcome: { name: selecao }, market: { name: mercado }, fixture: fx });
const sportBet = (o = {}) => Object.assign({
  __typename: 'SportBet', id: 'uuid-1', amount: 50, currency: 'brl', status: 'settled', payout: 105, potentialMultiplier: 2.1,
  createdAt: 'Fri, 20 Nov 2026 22:00:00 GMT', cashouts: [], bet: { iid: 'sport:704461990' },
  outcomes: [perna(fixture('Flamengo', 'Palmeiras'), 'Resultado Final', 'Flamengo', 2.1)],
}, o);
const encerrada = (bet) => ({ id: 'w-' + bet.id, iid: bet.bet.iid, bet });

test('leitor: simples encerrada vira aposta do contrato (evento, mercado, odd, valores, esporte, ID)', () => {
  const r = lerApostasStake([{ sportBetList: [encerrada(sportBet())] }]);
  assert.equal(r.bets.length, 1);
  assert.equal(r.encerradas, 1);
  const b = r.bets[0];
  assert.equal(b.extId, 'sport-704461990');
  assert.equal(b.placedAt, T0);
  assert.equal(b.event, 'Flamengo x Palmeiras', 'mandante primeiro');
  assert.equal(b.market, 'Resultado Final: Flamengo');
  assert.equal(b.odd, 2.1);
  assert.equal(b.currency, 'BRL');
  assert.equal(b.stake, 50);
  assert.equal(b.payout, 105);
  assert.equal(b.status, 'win');
  assert.equal(b.sport, 'Futebol');
  assert.equal(b.competition, 'Brasileirão Série A');
  assert.equal(b.kind, undefined);
  assert.equal(b.review, undefined);
});

test('leitor: resultado pelo retorno real (red, devolvida, meio green/red, cancelada, cashout, retorno estranho)', () => {
  const r = (status, payout, extra = {}) => resultado(Object.assign({ status, amount: 50, payout, odd: 2 }, extra));
  assert.deepEqual(r('settled', 0), { status: 'loss', payout: 0 });
  assert.deepEqual(r('settled', 100), { status: 'win', payout: 100 });
  assert.deepEqual(r('settledManual', 50), { status: 'void', payout: 50 });
  assert.deepEqual(r('settled', 75), { status: 'halfwin', payout: 75 });
  assert.deepEqual(r('settled', 25), { status: 'halfloss', payout: 25 });
  assert.deepEqual(r('cancelled', 0), { status: 'void', payout: 50 });
  assert.deepEqual(r('cashout', 80, { retiradas: [{ cashoutAmount: 80 }] }), { status: 'cashout', payout: 80, review: false });
  assert.deepEqual(r('settled', 60), { status: 'cashout', payout: 60, review: true }, 'dead heat / perna anulada: valor real e conferir');
  assert.deepEqual(r('settled', 40, { retiradas: [{ cashoutAmount: 30 }] }), { status: 'cashout', payout: 70, review: true }, 'cashout parcial');
  assert.deepEqual(r('confirmed', 0), { status: 'pendente', payout: 0 });
  assert.deepEqual(r('settledPending', 100), { status: 'pendente', payout: 0 }, 'ainda liquidando: espera');
  assert.deepEqual(r('rejectedOddsChanged', 0), { recusada: true });
});

test('leitor: boost de odd (customPrices) e aposta retirada pela casa — caso real de 30/nov/2026', () => {
  const den = fixture('Detroit Pistons', 'Denver Nuggets', { tournament: { name: 'NBA', category: { sport: { name: 'Basquete' } } } });
  const hou = fixture('Houston Rockets', 'LA Lakers', { tournament: { name: 'NBA', category: { sport: { name: 'Basquete' } } } });
  const boost = (de, para) => [{ __typename: 'SportBetCustomPrice', customOdds: para, originalOdds: de, type: 'boost', promotion: { name: 'Boost' } }];
  const r = lerApostasStake([{ sportBetList: [
    // Denver com boost 2,50 → 3,25: a casa retirou a aposta e devolveu a stake
    encerrada(sportBet({ bet: { iid: 'sport:703084459' }, amount: 111, status: 'cashout', payout: 111, potentialMultiplier: 2.5,
      cashouts: [{ cashoutAmount: 111 }], customPrices: boost(2.5, 3.25), outcomes: [perna(den, 'Vencedor', 'Denver Nuggets', 2.5)] })),
    // Denver de novo com o boost: red
    encerrada(sportBet({ bet: { iid: 'sport:703084822' }, amount: 111, status: 'settled', payout: 0, potentialMultiplier: 2.5,
      customPrices: boost(2.5, 3.25), outcomes: [perna(den, 'Vencedor', 'Denver Nuggets', 2.5)] })),
    // Houston com boost 1,46 → 1,90: green pago a 1,90
    encerrada(sportBet({ bet: { iid: 'sport:703085201' }, amount: 111, status: 'settled', payout: 210.9, potentialMultiplier: 1.46,
      customPrices: boost(1.46, 1.9), outcomes: [perna(hou, 'Vencedor', 'Houston Rockets', 1.46)] })),
    // green que pagou acima da odd sem customPrices (boost que a lista não trouxe): green com a odd paga, para conferir
    encerrada(sportBet({ bet: { iid: 'sport:704238030' }, amount: 100, status: 'settled', payout: 162, potentialMultiplier: 1.35 })),
  ] }]);
  const [ret, red, green, semLista] = ['sport-703084459', 'sport-703084822', 'sport-703085201', 'sport-704238030'].map((id) => r.bets.find((b) => b.extId === id));
  assert.equal(ret.status, 'void', 'retirada pela casa = devolvida');
  assert.equal(ret.payout, 111);
  assert.equal(ret.odd, 3.25);
  assert.equal(ret.oddExata, undefined, 'devolvida fica com a odd que o Lucas escreveu');
  assert.equal(ret.review, undefined);
  assert.equal(red.status, 'loss');
  assert.equal(red.odd, 3.25);
  assert.equal(red.oddOriginal, 2.5);
  assert.equal(red.oddExata, true);
  assert.equal(green.status, 'win');
  assert.equal(green.odd, 1.9);
  assert.equal(green.review, undefined, 'green com boost não é cashout nem fica para conferir');
  assert.equal(semLista.status, 'win');
  assert.ok(Math.abs(semLista.odd - 1.62) < 1e-9);
  assert.equal(semLista.review, true);
  // retirada com o motivo da casa, mesmo com valor diferente da stake
  assert.deepEqual(resultado({ status: 'cashout', amount: 50, payout: 50, odd: 2, retiradas: [] }), { status: 'void', payout: 50 });
  assert.deepEqual(resultado({ status: 'cashout', amount: 50, payout: 0, odd: 2, voidReason: 'boostWithdrawn' }), { status: 'void', payout: 50 });
  // boost numa perna da múltipla: só aquela perna muda
  const fla = fixture('Flamengo', 'Palmeiras'), rm = fixture('Real Madrid', 'Barcelona');
  const m = lerApostasStake([{ activeSportBets: [sportBet({ bet: { iid: 'sport:9' }, status: 'confirmed', payout: 0, potentialMultiplier: 4,
    customPrices: boost(2, 2.5), outcomes: [perna(fla, 'Resultado Final', 'Flamengo', 2), perna(rm, 'Resultado Final', 'Real Madrid', 2)] })] }]).bets[0];
  assert.equal(m.odd, 5);
});

test('casamento com boost: as fichas cs_ do Lucas (odd com boost, retirada com odd 1) recebem o extId, sem duplicar', async () => {
  const den = { date: '2026-11-30', team1: 'Detroit Pistons', team2: 'Denver Nuggets', teams: 'Detroit Pistons x Denver Nuggets', stake: 111 };
  const st = memStore({ bets: [
    imp('cs_1000wt', Object.assign({}, den, { market: 'Denver Nuggets vencedor · aposta retirada pela casa', odd: 1, result: 'void', profit: 0 })),
    imp('cs_2iv8yc', Object.assign({}, den, { market: 'Denver Nuggets vencedor · boost 2.50→3.25', odd: 3.25, result: 'loss', profit: -111 })),
    imp('cs_d4e5fa', { date: '2026-11-30', team1: 'Houston Rockets', team2: 'Los Angeles Lakers', teams: 'Houston Rockets x Los Angeles Lakers', odd: 1.9, stake: 111, result: 'win', profit: 99.9 }),
    imp('cs_outra', { date: '2026-11-30', team1: 'Houston Rockets', team2: 'Los Angeles Lakers', teams: 'Houston Rockets x Los Angeles Lakers', odd: 1.46, stake: 30, result: 'loss', profit: -30 }),
  ] });
  const t = Date.parse('2026-12-01T00:00:06Z');
  const base = { currency: 'BRL', stake: 111, sport: 'Basquete' };
  const n = await rodar(st, [
    Object.assign({}, base, { extId: 'sport-703084459', placedAt: t, event: 'Detroit Pistons x Denver Nuggets', market: 'Vencedor: Denver Nuggets', odd: 3.25, oddOriginal: 2.5, payout: 111, status: 'void' }),
    Object.assign({}, base, { extId: 'sport-703084822', placedAt: t + 34000, event: 'Detroit Pistons x Denver Nuggets', market: 'Vencedor: Denver Nuggets', odd: 3.25, oddOriginal: 2.5, oddExata: true, payout: 0, status: 'loss' }),
    Object.assign({}, base, { extId: 'sport-703085201', placedAt: t + 75000, event: 'Houston Rockets x LA Lakers', market: 'Vencedor: Houston Rockets', odd: 1.9, oddOriginal: 1.46, oddExata: true, payout: 210.9, status: 'win' }),
  ], { now: t + 86400000 });
  assert.equal(n.novas, 0, 'nenhuma ficha duplicada');
  assert.equal(n.casadas, 3);
  assert.equal(st.db.bets.size, 4);
  const b = (id) => st.db.bets.get(id);
  assert.equal(b('cs_1000wt').extId, 'sport-703084459', 'a retirada vai para a ficha devolvida, não para a do red');
  assert.equal(b('cs_1000wt').odd, 1);
  assert.equal(b('cs_1000wt').result, 'void');
  assert.equal(b('cs_2iv8yc').extId, 'sport-703084822');
  assert.equal(b('cs_2iv8yc').profit, -111);
  assert.equal(b('cs_d4e5fa').extId, 'sport-703085201');
  assert.equal(b('cs_d4e5fa').odd, 1.9);
  assert.equal(b('cs_d4e5fa').profit, 99.9);
  assert.equal(b('cs_outra').extId, undefined);

  // ficha do Lucas com a odd de antes do boost: casa e fica com a odd do boost (lucro certo)
  const st2 = memStore({ bets: [imp('cs_h', { date: '2026-11-30', team1: 'Houston Rockets', team2: 'Los Angeles Lakers', teams: 'Houston Rockets x Los Angeles Lakers', odd: 1.46, stake: 111, result: 'pendente', profit: 0 })] });
  await rodar(st2, [Object.assign({}, base, { extId: 'sport-703085201', placedAt: t + 75000, event: 'Houston Rockets x LA Lakers', odd: 1.9, oddOriginal: 1.46, oddExata: true, payout: 210.9, status: 'win' })], { now: t + 86400000 });
  assert.equal(st2.db.bets.get('cs_h').odd, 1.9);
  assert.equal(st2.db.bets.get('cs_h').profit, 99.9);
});

test('leitor: múltipla, criar aposta no mesmo jogo, jogador (Swish), múltipla cruzada e turfe', () => {
  const fla = fixture('Flamengo', 'Palmeiras'), real = fixture('Real Madrid', 'Barcelona', { tournament: { name: 'LaLiga', category: { sport: { name: 'Futebol' } } } });
  const multipla = sportBet({ bet: { iid: 'sport:2' }, potentialMultiplier: 4.2, payout: 0,
    outcomes: [perna(fla, 'Resultado Final', 'Flamengo', 2.1), perna(real, 'Total de gols', 'Mais de 2.5', 2)] });
  const criar = sportBet({ bet: { iid: 'sport:3' }, potentialMultiplier: 3.5, payout: 175,
    outcomes: [perna(fla, 'Resultado Final', 'Flamengo', 2.1), perna(fla, 'Ambas marcam', 'Sim', 1.8)] });
  const swish = { id: 'sw', amount: 20, currency: 'brl', status: 'confirmed', payout: 0, potentialMultiplier: 1.9, createdAt: '2026-11-20T23:00:00Z',
    bet: { iid: 'swish:9' }, outcomes: [{ odds: 1.9, lineType: 'over', outcome: { line: 25.5, competitor: { name: 'LeBron James' },
      market: { stat: { name: 'Pontos' }, game: { homeTeam: 'Lakers', awayTeam: 'Celtics', fixture: { id: 'nba1', name: 'Lakers - Celtics',
        data: { teams: [{ name: 'Lakers', qualifier: 'home' }, { name: 'Celtics', qualifier: 'away' }] },
        tournament: { name: 'NBA', category: { sport: { name: 'Basquete' } } } } } } } }] };
  const cruzada = { id: 'xm', amount: 10, currency: 'brl', _betStatus: 'confirmed', payout: 0, _potentialMultiplier: 5, createdAt: '2026-11-20T23:30:00Z',
    bet: { iid: 'xmulti:5' }, outcomes: [
      { _market: { name: 'Resultado Final' }, _fixture: fla, prices: [{ odds: 2.1, outcome: { name: 'Flamengo' } }] },
      { _fixture: { id: 'jogo-swish' }, prices: [{ odds: 2.4 }] }] };
  const turfe = { id: 'rc', amount: 5, status: 'confirmed', createdAt: '2026-11-20T23:00:00Z' };
  const r = lerApostasStake([
    { sportBetList: [encerrada(multipla), encerrada(criar)] },
    { activeSwishBetList: [swish], activeSportsbookXMultiBetList: [cruzada], activeRacingBets: [turfe] },
  ]);
  const por = Object.fromEntries(r.bets.map((b) => [b.extId, b]));
  assert.equal(por['sport-2'].kind, 'multipla');
  assert.equal(por['sport-2'].event, 'Múltipla');
  assert.equal(por['sport-2'].market, 'Resultado Final: Flamengo (Flamengo x Palmeiras) + Total de gols: Mais de 2.5 (Real Madrid x Barcelona)');
  assert.deepEqual(por['sport-2'].legs.map((l) => l.event), ['Flamengo x Palmeiras', 'Real Madrid x Barcelona']);
  assert.equal(por['sport-2'].status, 'loss');
  assert.equal(por['sport-2'].sport, 'Futebol', 'mesmo esporte nas duas pernas');
  assert.equal(por['sport-2'].competition, '', 'campeonatos diferentes');
  assert.equal(por['sport-3'].kind, undefined, 'criar aposta (mesmo jogo) é simples');
  assert.equal(por['sport-3'].event, 'Flamengo x Palmeiras');
  assert.equal(por['sport-3'].market, 'Resultado Final: Flamengo + Ambas marcam: Sim');
  assert.equal(por['sport-3'].status, 'win');
  assert.equal(por['swish-9'].market, 'LeBron James Mais de 25.5 Pontos');
  assert.equal(por['swish-9'].event, 'Lakers x Celtics');
  assert.equal(por['swish-9'].status, 'pendente');
  assert.equal(por['swish-9'].sport, 'Basquete');
  assert.equal(por['xmulti-5'].kind, 'multipla');
  assert.equal(por['xmulti-5'].odd, 5);
  assert.equal(por['xmulti-5'].review, true, 'perna de jogador sem nome do jogo: conferir');
  assert.deepEqual(r.ignoradas, { turfe: 1 });
  assert.equal(r.lidas, 5);
  assert.equal(r.encerradas, 2);
});

test('leitor: recusada não entra, aposta repetida conta uma vez, saldo, torneio de longo prazo', () => {
  const b = sportBet();
  const recusada = sportBet({ bet: { iid: 'sport:7' }, status: 'rejectedOddsChanged' });
  const longo = sportBet({ bet: { iid: 'sport:8' }, status: 'confirmed', outcomes: [perna({ id: 'o1', name: 'Brasileirão 2026', data: { isOutright: true, name: 'Brasileirão 2026' },
    tournament: { name: 'Brasileirão', category: { sport: { name: 'Futebol' } } } }, 'Campeão', 'Flamengo', 3.5)] });
  const r = lerApostasStake([{ sportBetList: [encerrada(b), encerrada(recusada)] }, { activeSportBets: [b, longo], balances: [{ available: { amount: 812.5, currency: 'brl' } }, { available: { amount: 0.01, currency: 'btc' } }] }]);
  assert.equal(r.bets.length, 2);
  assert.deepEqual(r.ignoradas, { recusadas: 1 });
  assert.deepEqual(r.saldos, [{ amount: 812.5, currency: 'BRL' }, { amount: 0.01, currency: 'BTC' }]);
  assert.equal(r.bets.find((x) => x.extId === 'sport-8').event, 'Brasileirão 2026');
  assert.equal(evento({ name: 'Grêmio - Inter' }), 'Grêmio x Inter', 'sem times: nome do jogo com "x"');
  assert.deepEqual(lerApostasStake(null).bets, []);
});

/* ------------------------------------------------------------------
   Extensão: regras do manifest e o leitor.js num documento falso
   ------------------------------------------------------------------ */
const lerExt = (f) => fs.readFileSync(path.join(EXT, f), 'utf8');

test('extensão: só lê — sem rede, só nas páginas das casas, sem acesso a outro site', () => {
  const m = JSON.parse(lerExt('manifest.json'));
  assert.equal(m.manifest_version, 3);
  // scripting = só para tirar os leitores da Melbet que versões antigas registravam (a Melbet saiu na 2.4.3);
  // alarms = prazo de cada casa na leitura pedida (nada de leitura sozinha)
  assert.deepEqual(m.permissions.slice().sort(), ['alarms', 'nativeMessaging', 'scripting', 'storage']);
  assert.equal(m.host_permissions, undefined, 'nenhum acesso fixo a sites');
  assert.equal(m.optional_permissions, undefined);
  assert.equal(m.optional_host_permissions, undefined, 'a Melbet saiu: nenhum site escolhido à parte');
  const mystake = ['https://www.mystake.com/*', 'https://mystake.com/*'];
  const casas = ['https://stake.com/*', 'https://duel.com/*', 'https://weiss.bet/*', 'https://www.betrebels.com/*', 'https://betrebels.com/*',
    'https://www.mystake.com/*', 'https://mystake.com/*', 'https://1win.com/*', 'https://www.1win.com/*', 'https://www.cloudbet.com/*'];
  assert.deepEqual(m.content_scripts.map((c) => [c.matches, c.js, c.world || 'ISOLATED', !!c.all_frames]), [
    [['https://stake.com/*my-bets/sports*'], ['leitor.js'], 'ISOLATED', false],
    [['https://stake.com/*'], ['stake-abriu.js'], 'ISOLATED', false], // só olha o endereço da aba
    [['https://duel.com/*'], ['duel-pagina.js'], 'MAIN', false], // da página inicial para Esportes a Duel não recarrega
    [['https://duel.com/*'], ['duel.js'], 'ISOLATED', false],
    [['https://weiss.bet/*', 'https://www.betrebels.com/*', 'https://betrebels.com/*'], ['weiss-pagina.js'], 'MAIN', false],
    [['https://weiss.bet/*', 'https://www.betrebels.com/*', 'https://betrebels.com/*'], ['weiss.js'], 'ISOLATED', false],
    [mystake, ['mystake-pagina.js'], 'MAIN', true], // a parte de esportes da MyStake fica num quadro do próprio site
    [mystake, ['mystake.js'], 'ISOLATED', false], // só a janela principal fala com a extensão
    [['https://1win.com/*', 'https://www.1win.com/*'], ['onewin-pagina.js'], 'MAIN', false],
    [['https://1win.com/*', 'https://www.1win.com/*'], ['onewin.js'], 'ISOLATED', false],
    [casas, ['transacoes-pagina.js'], 'MAIN', false], // depósitos, saques e cassino (só na leitura pedida)
    [casas, ['transacoes.js'], 'ISOLATED', false],
  ]);
  assert.ok(!m.content_scripts.some((c) => c.matches.some((u) => /marathonbet/.test(u))), 'a Marathonbet saiu (2.5.0)');
  assert.ok(!fs.existsSync(path.join(EXT, 'aprender.js')) && !fs.existsSync(path.join(EXT, 'aprender-pagina.js')));
  assert.match(m.content_security_policy.extension_pages, /connect-src 'none'/, 'fundo e janela não podem abrir conexão nenhuma');
  const semComentario = (f) => lerExt(f).replace(/\/\/.*$/gm, '');
  const LEITORES = ['leitor.js', 'stake-abriu.js', 'duel.js', 'weiss.js', 'mystake.js', 'onewin.js', 'transacoes.js'];
  for (const f of [...LEITORES, 'fundo.js', 'popup.js']) {
    assert.doesNotMatch(semComentario(f), /\bfetch\s*\(|XMLHttpRequest|WebSocket|sendBeacon|EventSource|\beval\s*\(|new Function|innerHTML|insertAdjacentHTML|document\.write|importScripts|chrome\.(debugger|cookies|webRequest|history|downloads)|executeScript|insertCSS|\.submit\s*\(|dispatchEvent/,
      `${f} não pode pedir nada à internet nem mexer na página`);
  }
  // só o fundo mexe em leitores registrados (e só para tirar os da Melbet de versões antigas)
  for (const f of [...LEITORES, 'popup.js']) assert.doesNotMatch(semComentario(f), /chrome\.scripting/, f);
  assert.deepEqual([...new Set(semComentario('fundo.js').match(/chrome\.scripting\.\w+/g))].sort(),
    ['chrome.scripting.getRegisteredContentScripts', 'chrome.scripting.unregisterContentScripts']);
  for (const f of ['leitor.js', 'stake-abriu.js', 'fundo.js', 'popup.js', 'onewin.js']) assert.doesNotMatch(semComentario(f), /\.click\s*\(/, `${f} não clica em nada`);
  // Transações: só na página que a extensão abriu (ler-transacoes); cliques só na aba de pagamentos da Betrebels e no
  // perfil → "Transaction history" da 1win
  const t = semComentario('transacoes.js');
  assert.match(t, /if \(window\.top !== window \|\| !\/ler-transacoes\/\.test\(location\.href\)\) return;/);
  assert.match(semComentario('transacoes-pagina.js'), /if \(!\/ler-transacoes\/\.test\(location\.href\)\) return;/);
  assert.deepEqual(t.match(/\.click\s*\(/g), ['.click(', '.click(', '.click(']);
  assert.match(t, /aba\.click\(\)/);
  assert.match(t, /perfil\.click\(\)/);
  assert.match(t, /item\.click\(\)/);
  assert.match(t, /PESSOAL = \/\^\(wallet\|walletAddress\|address\|txReference/, 'tira carteira e cadastro antes de mandar');
  // o vigia da Stake não lê a página: só o endereço da aba
  assert.doesNotMatch(semComentario('stake-abriu.js'), /document\.|querySelector|textContent|innerText|MutationObserver|postMessage/);
  // Duel: um único clique, no filtro "All" da lista de apostas, só na leitura pedida (endereço com #ler-apostas)
  assert.deepEqual(semComentario('duel.js').match(/\.click\s*\(/g), ['.click(']);
  assert.match(semComentario('duel.js'), /todas\.click\(\)/);
  // Weiss/Betrebels: cliques nas abas do histórico ("Processado" e "Aberto") e, só na Betrebels, no "Login" do topo e no
  // "Login" do formulário que o Chrome já preencheu (tentarEntrar, uma vez por dia); tudo só na leitura pedida
  const w = semComentario('weiss.js');
  assert.deepEqual(w.match(/\.click\s*\(/g), ['.click(', '.click(', '.click(']);
  assert.match(w, /aba\.click\(\)/);
  const entrarFn = w.slice(w.indexOf('async function tentarEntrar'), w.indexOf('function olharLogin'));
  assert.match(entrarFn, /abrir\.click\(\)/);
  assert.match(entrarFn, /botao\.click\(\)/);
  assert.match(entrarFn, /!usuario\.value \|\| !senha\.value/, 'só aperta com os campos já preenchidos pelo Chrome');
  assert.doesNotMatch(entrarFn, /senha\.value\s*[^\s|)]|sendMessage|postMessage/, 'a senha nunca sai dali');
  assert.match(w, /if \(casa === 'betrebels'\) \{\s*tentarEntrar\(\)/);
  // os leitores não alteram a página: só leem
  for (const f of LEITORES) assert.doesNotMatch(lerExt(f), /appendChild|\.remove\(|setAttribute|removeAttribute|\.value\s*=|textContent\s*=|innerHTML\s*=|outerHTML\s*=/, f);
  // as partes que rodam dentro da página só olham as respostas que a página recebeu: não pedem nada e devolvem à página
  // o pedido original
  for (const f of ['duel-pagina.js', 'weiss-pagina.js', 'transacoes-pagina.js']) {
    const pag = semComentario(f);
    assert.doesNotMatch(pag, /new\s+(window\.)?(XMLHttpRequest|Pedido)\b|\bfetch\s*\(|WebSocket|sendBeacon|EventSource|\beval\s*\(|new Function|innerHTML|document\.write|\.click\s*\(|\.send\s*\(|chrome\.|localStorage|sessionStorage|document\.cookie/, f);
    assert.match(pag, /Reflect\.apply\(fetchDaPagina, this, arguments\)/, f);
    assert.match(pag, /Reflect\.apply\(abrir, this, arguments\)/, f);
    assert.match(pag, /return resposta;/, f);
  }
  // Melbet saiu (2.4.3): nenhum arquivo dela na extensão
  assert.ok(!fs.existsSync(path.join(EXT, 'melbet.js')) && !fs.existsSync(path.join(EXT, 'melbet-pagina.js')));
});

test('extensão: o ID fixo (chave do manifest) é o mesmo que o instalador autoriza', () => {
  const m = JSON.parse(lerExt('manifest.json'));
  const hash = crypto.createHash('sha256').update(Buffer.from(m.key, 'base64')).digest().subarray(0, 16).toString('hex');
  const id = [...hash].map((c) => String.fromCharCode(97 + parseInt(c, 16))).join('');
  const inst = fs.readFileSync(path.join(RAIZ, 'robo', 'instalar-stake.ps1'), 'utf8');
  assert.equal(/\$extensaoId = '([a-p]{32})'/.exec(inst)[1], id);
  assert.match(lerExt('fundo.js'), /const HOST = 'br\.gestaoapostas\.stake'/);
  assert.match(inst, /\$hostNome = 'br\.gestaoapostas\.stake'/);
});

// Documento falso: os <script data-sveltekit-fetched> aparecem enquanto a página carrega e o site os apaga antes do fim.
function rodarLeitor({ scripts, pathname = '/pt/my-bets/sports/settled', search = '?page=2&utm=x' }) {
  let observador = null, aoCarregar = null;
  const enviados = [];
  let naPagina = [];
  const no = ({ url, corpo }) => ({ nodeType: 1, matches: (s) => s === 'script[data-sveltekit-fetched]', getAttribute: (a) => (a === 'data-url' ? url : null),
    textContent: typeof corpo === 'string' ? corpo : JSON.stringify(corpo) });
  const ctx = vm.createContext({
    MutationObserver: class { constructor(fn) { observador = fn; } observe() {} disconnect() {} },
    document: { readyState: 'loading', addEventListener: (ev, fn) => { if (ev === 'DOMContentLoaded') aoCarregar = fn; }, querySelectorAll: () => naPagina },
    location: { pathname, search },
    chrome: { runtime: { sendMessage: (m) => { enviados.push(JSON.parse(JSON.stringify(m))); return Promise.resolve(); } } },
    URLSearchParams, atob, TextDecoder,
  });
  vm.runInContext(lerExt('leitor.js'), ctx);
  const nos = scripts.map(no);
  observador([{ addedNodes: nos.slice(0, 1) }]);
  observador([{ addedNodes: nos.slice(1) }]);
  naPagina = []; // o site já apagou os scripts
  aoCarregar();
  return enviados;
}

test('extensão: leitor.js pega as listas de apostas da página (mesmo depois de o site apagar os scripts)', () => {
  const env = (data, extra = {}) => Object.assign({ status: 200, statusText: 'OK', headers: {}, body: JSON.stringify({ data }) }, extra);
  const settled = { user: { id: 'u', name: 'apelido', sportBetList: [encerrada(sportBet())] } };
  const ativas = { user: { id: 'u', activeSportBets: [sportBet({ status: 'confirmed' })], balances: [{ available: { amount: 10, currency: 'brl' } }], houseBetList: [{ id: 'cassino' }] } };
  const enviados = rodarLeitor({ scripts: [
    { url: '/_api/v1/graphql', corpo: env(settled) },
    { url: '/_api/v1/graphql', corpo: env(null, { b64: true, body: Buffer.from(JSON.stringify({ data: ativas })).toString('base64') }) },
    { url: 'https://tdrhge4k.apicdn.sanity.io/v2023-03-26/data/query', corpo: env({ user: { sportBetList: [1] } }) },
    { url: '/_api/v1/graphql', corpo: env({ user: null }) },
    { url: '/_api/v1/graphql', corpo: env(settled, { status: 403 }) },
    { url: '/_api/v1/graphql', corpo: '{quebrado' },
  ] });
  assert.equal(enviados.length, 1);
  const m = enviados[0];
  assert.equal(m.tipo, 'stake-pagina');
  assert.equal(m.pagina, '/pt/my-bets/sports/settled?page=2', 'só o número da página vai junto');
  assert.equal(m.respostas.length, 2);
  assert.deepEqual(Object.keys(m.respostas[0]), ['sportBetList']);
  assert.deepEqual(Object.keys(m.respostas[1]).sort(), ['activeSportBets', 'balances'], 'cassino e nome de usuário não vão');
  assert.deepEqual(m.diag, { scripts: 6, graphql: 5, comUsuario: 2, campos: ['id', 'name', 'sportBetList', 'activeSportBets', 'balances', 'houseBetList'] });
  // e o que ele mandou o programa do PC entende
  assert.equal(lerApostasStake(m.respostas).bets.length, 1, 'a mesma aposta em aberto e encerrada conta uma vez');
});

test('extensão: página sem login não manda apostas', () => {
  const enviados = rodarLeitor({ pathname: '/pt/my-bets/sports', search: '', scripts: [{ url: '/_api/v1/graphql', corpo: { status: 200, body: '{"data":{"user":null}}' } }] });
  assert.equal(enviados[0].pagina, '/pt/my-bets/sports');
  assert.deepEqual(enviados[0].respostas, []);
});

/* ------------------------------------------------------------------
   Programa do PC (native messaging)
   ------------------------------------------------------------------ */
test('programa: conversa no formato do Chrome (tamanho + JSON), mesmo chegando em pedaços', async () => {
  const entrada = new PassThrough();
  const p = lerMensagem(entrada);
  const pacote = empacotar({ tipo: 'ping', texto: 'ação' });
  entrada.write(pacote.subarray(0, 3));
  entrada.write(pacote.subarray(3, 9));
  entrada.write(pacote.subarray(9));
  assert.deepEqual(await p, { tipo: 'ping', texto: 'ação' });

  const entrada2 = new PassThrough(), saida = new PassThrough();
  const pedacos = [];
  saida.on('data', (c) => pedacos.push(c));
  entrada2.end(empacotar({ tipo: 'ping' }));
  const resp = await main({ MONITOR_PASTA: fs.mkdtempSync(path.join(os.tmpdir(), 'stake-')) }, { entrada: entrada2, saida, log: () => {} });
  assert.deepEqual(resp, { ok: true, versao: VERSAO });
  const out = Buffer.concat(pedacos);
  assert.equal(out.readUInt32LE(0), out.length - 4);
  assert.deepEqual(JSON.parse(out.subarray(4).toString('utf8')), { ok: true, versao: VERSAO });
});

const paginaEncerradas = (bets, pagina = '/pt/my-bets/sports/settled') => ({ pagina, respostas: [{ sportBetList: bets.map(encerrada) }] });
const pasta = () => fs.mkdtempSync(path.join(os.tmpdir(), 'stake-'));

test('programa: primeira vez só simula (nada gravado); confirmando, grava e casa com a ficha imp_', async () => {
  const st = memStore({ bets: [imp('imp_abc')], settings: { accounts: [{ id: 'c', house: 'Cloudbet', collector: 'api' }, ACC] } });
  const avisos = [];
  const deps = { store: st, rate: real, now: T0 + 5000, avisos: { async sucesso(t) { avisos.push(t); }, async falha() {} } };
  const novaAposta = sportBet({ bet: { iid: 'sport:99' }, outcomes: [perna(fixture('Grêmio', 'Inter'), 'Resultado Final', 'Empate', 3.2)], potentialMultiplier: 3.2, payout: 0 });
  const msg = { tipo: 'apostas', paginas: [paginaEncerradas([sportBet(), novaAposta])] };
  const env = { MONITOR_PASTA: pasta() };

  const sim = await atender(msg, env, deps);
  assert.equal(sim.ok, true);
  assert.equal(sim.ensaio, true);
  assert.equal(sim.primeira, true);
  assert.equal(st.writes, 0, 'simulação não grava nada');
  assert.deepEqual(avisos, [], 'simulação não avisa no Telegram');
  assert.deepEqual(sim.plano.map((l) => [l.tipo, l.ficha || null]), [['liga', 'imp_abc'], ['nova', null]]);
  assert.match(sim.plano[0].texto, /^20\/11 · Flamengo x Palmeiras · odd 2\.1 · R\$ 50,00 · win$/);
  assert.match(sim.plano[1].texto, /Grêmio x Inter/);

  const ok = await atender(Object.assign({ confirmar: true }, msg), env, deps);
  assert.equal(ok.ensaio, false);
  assert.equal(ok.casadas, 1);
  assert.equal(ok.novas, 1);
  assert.equal(st.db.bets.get('imp_abc').extId, 'sport-704461990');
  const nova = st.db.bets.get('ext-stake-sport-99');
  assert.equal(nova.source, 'extensao');
  assert.equal(nova.account, 'Stake principal');
  assert.equal(nova.bankId, 'b1');
  assert.equal(nova.notes, '', 'observação é só do Lucas');
  assert.equal(nova.result, 'loss');
  assert.equal(avisos.length, 1, 'aviso da primeira importação');

  // depois da primeira vez, grava direto (sem simulação)
  const depois = await atender({ tipo: 'apostas', pagina: '/pt/my-bets/sports', respostas: [{ activeSportBets: [sportBet({ bet: { iid: 'sport:100' }, status: 'confirmed', payout: 0 })] }] }, env, deps);
  assert.equal(depois.ensaio, false);
  assert.equal(depois.novas, 1);
  assert.equal(st.db.bets.get('ext-stake-sport-100').result, 'pendente');
});

test('programa: página cheia só com apostas novas sugere ler as mais antigas', async () => {
  const vinte = Array.from({ length: 20 }, (_, i) => sportBet({ bet: { iid: 'sport:' + (500 + i) }, payout: 0,
    outcomes: [perna(fixture('Time' + i, 'Rival' + i), 'Resultado Final', 'Time' + i, 2)], potentialMultiplier: 2 }));
  const st = memStore({ settings: { accounts: [ACC] } });
  const deps = { store: st, rate: real, now: T0 + 5000, avisos: null };
  const env = { MONITOR_PASTA: pasta() };
  const r1 = await atender({ tipo: 'apostas', confirmar: true, paginas: [paginaEncerradas(vinte)] }, env, deps);
  assert.equal(r1.maisAntigas, true);
  // a mesma página de novo: já conhecidas, nada mais antigo para buscar
  const r2 = await atender({ tipo: 'apostas', paginas: [paginaEncerradas(vinte)] }, env, deps);
  assert.equal(r2.maisAntigas, false);
  assert.equal(r2.novas, 0);
  // página de em aberto nunca sugere
  const r3 = await atender({ tipo: 'apostas', confirmar: true, paginas: [{ pagina: '/pt/my-bets/sports', respostas: [{ activeSportBets: vinte.map((b) => ({ ...b, bet: { iid: b.bet.iid + '0' } })) }] }] }, env, deps);
  assert.equal(r3.maisAntigas, false);
});

test('programa: saldo da página entra na conta (moeda da conta)', async () => {
  const st = memStore({ settings: { accounts: [ACC] } });
  const r = await atender({ tipo: 'apostas', confirmar: true, paginas: [{ pagina: '/pt/my-bets/sports', respostas: [{ activeSportBets: [], balances: [{ available: { amount: 812.5, currency: 'brl' } }] }] }] },
    { MONITOR_PASTA: pasta() }, { store: st, rate: real, now: T0, avisos: null });
  assert.equal(r.saldo, true);
  assert.deepEqual(st.db.balances.get('st1'), { amount: 812.5, currency: 'BRL', at: T0, source: 'extensao' });
});

test('programa: depois da primeira leitura grava sozinho; dúvida vira "conferir", nada é apagado nem juntado; Telegram começa pelo resumo da casa', async () => {
  // A Stake já foi lida e gravada antes (há estado da conta): esta leitura grava direto, sem confirmar.
  const st = memStore({
    bets: [imp('f_a', { result: 'pendente', profit: 0, createdAt: 10 }), imp('f_b', { result: 'pendente', profit: 0, createdAt: 20 })],
    settings: { accounts: [ACC] }, state: { 'stake:st1': { at: T0 - 86400e3, full: true, seen: {} } },
  });
  const avisos = [];
  const deps = { store: st, rate: real, now: T0 + 5000, avisos: { async sucesso(t) { avisos.push(t); }, async falha() {} } };
  const r = await atender({ tipo: 'apostas', paginas: [{ pagina: '/pt/my-bets/sports/settled',
    respostas: [{ sportBetList: [encerrada(sportBet())], balances: [{ available: { amount: 812.5, currency: 'brl' } }] }] }] }, { MONITOR_PASTA: pasta() }, deps);
  assert.equal(r.ok, true);
  assert.equal(r.ensaio, false, 'não é simulação');
  assert.equal(r.casadas, 1);
  assert.equal(r.conferir, 1);
  // Duas fichas iguais do Lucas: a aposta liga à mais parecida, com o selo; a outra fica como estava.
  assert.equal(st.db.bets.size, 2, 'nenhuma ficha nova e nenhuma apagada');
  const a = st.db.bets.get('f_a'), b = st.db.bets.get('f_b');
  assert.equal(a.extId, 'sport-704461990');
  assert.equal(a.review, 'conferir');
  assert.equal(a.result, 'win');
  assert.equal(b.extId, undefined);
  assert.equal(b.result, 'pendente');
  assert.ok([...st.db.bets.values()].every((x) => !x.deletedAt), 'nada vai para a lixeira');
  assert.equal(avisos.length, 1);
  assert.match(avisos[0], /^📥 <b>Stake principal<\/b>\n1 aposta lida · 0 novas · 1 liquidada · saldo R\$ 812,50\n\n<b>✅ Green<\/b>/);
  assert.match(avisos[0], /selo "conferir"/);
});

test('programa: erros viram frases para a janela da extensão', async () => {
  const env = { MONITOR_PASTA: pasta() };
  const msg = { tipo: 'apostas', paginas: [paginaEncerradas([sportBet()])] };
  // sem conta da Stake no app
  const r1 = await atender(msg, env, { store: memStore({ settings: { accounts: [{ id: 'c', house: 'Cloudbet', collector: 'api' }] } }), avisos: null });
  assert.equal(r1.ok, false);
  assert.match(r1.erro, /Contas monitoradas/);
  // conta antiga com coletor "robo" também serve
  const r2 = await atender(msg, env, { store: memStore({ settings: { accounts: [Object.assign({}, ACC, { collector: 'robo' })] } }), rate: real, avisos: null });
  assert.equal(r2.ok, true);
  // login do app não guardado
  const r3 = await atender(msg, env, { segredos: () => ({}), avisos: null });
  assert.match(r3.erro, /login do app/);
  // outra leitura em andamento
  const soltar = await travar(path.join(env.MONITOR_PASTA, 'stake.trava'));
  const r4 = await atender(msg, env, { store: memStore({ settings: { accounts: [ACC] } }), avisos: null, esperarMs: 0 });
  soltar();
  assert.match(r4.erro, /Outra página/);
  // pedido estranho
  assert.equal((await atender({ tipo: 'apostar' }, env, {})).ok, false);
  assert.equal((await atender(null, env, {})).ok, false);
});

test('trava: uma leitura por vez; trava de processo que já morreu é ignorada', async () => {
  const arq = path.join(pasta(), 'stake.trava');
  const soltar = await travar(arq);
  await assert.rejects(travar(arq), OcupadoError);
  soltar();
  (await travar(arq))();
  fs.writeFileSync(arq, JSON.stringify({ pid: 999999, desde: 0 }));
  (await travar(arq))();
});

test('conferência do instalador: login e contas da Stake e da Duel', async () => {
  const logs = [];
  assert.equal(await testar({}, { store: memStore({ settings: { accounts: [ACC] } }), log: (m) => logs.push(m) }), 0);
  assert.match(logs.join('\n'), /Conta da Stake no app: "Stake principal"/);
  assert.match(logs.join('\n'), /Conta da Duel: ainda não existe; vai ser criada na primeira leitura/);
  const logs2 = [];
  assert.equal(await testar({}, { store: memStore({ settings: { accounts: [Object.assign({}, ACC, { collector: 'robo' })] } }), log: (m) => logs2.push(m) }), 0);
  assert.match(logs2.join('\n'), /Extensão do Chrome/);
  // sem nenhuma conta, as duas vão ser criadas; sem o login do app guardado, falha
  assert.equal(await testar({}, { store: memStore({ settings: null }), log: () => {} }), 0);
  const logs3 = [];
  assert.equal(await testar({}, { segredos: () => ({}), log: (m) => logs3.push(m) }), 1);
  assert.match(logs3.join('\n'), /login do app/);
});

// Cota de leituras do Firestore (4/dez/2026): a simulação guarda no PC o que leu (cada página nova não relê as mesmas
// fichas) e a leitura que grava lê tudo fresco e apaga o cache; o coletor só lê os dias das apostas, não o período inteiro.
test('simulação: segunda página usa o cache do PC; ao confirmar lê fresco e apaga o cache', async () => {
  const st = memStore({ bets: [imp('imp_abc')], settings: { accounts: [ACC] } });
  const leituras = [];
  for (const k of ['getBets', 'findByExtIds', 'betsBetweenDates', 'tombstoned']) {
    const orig = st[k];
    st[k] = async (...a) => { leituras.push(k); return orig.apply(st, a); };
  }
  const deps = { store: st, rate: real, now: T0 + 5000, avisos: null };
  const msg = { tipo: 'apostas', paginas: [paginaEncerradas([sportBet()])] };
  const env = { MONITOR_PASTA: pasta() };
  const arquivo = path.join(env.MONITOR_PASTA, 'cache-stake.json');

  const sim1 = await atender(msg, env, deps);
  assert.equal(sim1.ensaio, true);
  assert.ok(leituras.length > 0);
  assert.ok(fs.existsSync(arquivo), 'cache guardado no PC');
  const n1 = leituras.length;
  const sim2 = await atender(msg, env, deps);
  assert.deepEqual(sim2.plano, sim1.plano, 'mesmo plano');
  assert.equal(leituras.length, n1, 'segunda página não lê de novo as mesmas fichas');

  const ok = await atender(Object.assign({ confirmar: true }, msg), env, deps);
  assert.equal(ok.casadas, 1);
  assert.ok(leituras.length > n1, 'a leitura que grava lê fresco');
  assert.ok(!fs.existsSync(arquivo), 'cache apagado');
});

test('coletor: lê só as faixas de dias das apostas (±1), não o período inteiro', async () => {
  assert.deepEqual(faixasDeDias(['2026-11-21', '2026-11-22', '2026-11-24', '2026-12-02']),
    [['2026-11-20', '2026-11-25'], ['2026-12-01', '2026-12-03']]);
  const st = memStore({ bets: [imp('imp_abc', { date: '2026-11-20' })] });
  const faixas = [];
  const orig = st.betsBetweenDates;
  st.betsBetweenDates = async (a, z) => { faixas.push([a, z]); return orig.call(st, a, z); };
  const n = await rodar(st, [aposta(), aposta({ extId: 's-2', placedAt: Date.parse('2026-12-10T15:00:00Z'), event: 'Grêmio x Inter' })]);
  assert.equal(n.casadas, 1);
  assert.equal(n.novas, 1);
  assert.deepEqual(faixas, [['2026-11-19', '2026-11-21'], ['2026-12-09', '2026-12-11']]);
});
