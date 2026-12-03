// Testes do coletor da 4casters (exchange, API oficial) sem internet: API, cotação e Firestore simulados.
// Dados inventados no formato da documentação (docs.4casters.io, dez/2026).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { main, montarApostas, mercadoDe, eventoDe, decimalDaAmericana, describe, isGrave, makeClient, FourcastersError,
  SIMULACAO_PRECISA_CONFIRMAR } from '../4casters.mjs';
import { calcProfit } from '../comum.mjs';

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

function memStore({ bets = [], settings = null, state = {}, banks = { list: [{ id: 'b1', name: 'Principal' }], active: 'b1' } } = {}) {
  const db = { bets: new Map(bets.map((b) => [b.id, structuredClone(b)])), balances: new Map(), state: structuredClone(state), settings: structuredClone(settings) };
  const ops = [];
  const s = {
    db, writes: 0,
    async monitorSettings() { return structuredClone(db.settings); },
    async setting(n) { return n === 'banks' ? structuredClone(banks) : null; },
    async addMonitorAccount(conta) { s.writes++; db.settings = db.settings || {}; db.settings.accounts = [...(db.settings.accounts || []), structuredClone(conta)]; },
    async state() { return structuredClone(db.state); },
    async getBets(ids) { const m = new Map(); ids.forEach((id) => db.bets.has(id) && m.set(id, structuredClone(db.bets.get(id)))); return m; },
    async findByExtIds(ext) { return [...db.bets.values()].filter((b) => ext.includes(b.extId)).map((b) => structuredClone(b)); },
    async betsBetweenDates(a, z) { return [...db.bets.values()].filter((b) => b.date >= a && b.date <= z).map((b) => structuredClone(b)); },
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

const RATE = 5.5;
const rate = async (c) => (c === 'USD' ? RATE : null);
const T0 = Date.parse('2026-12-01T23:10:04.380Z'); // 20h10 em Brasília
const JOGO = {
  id: '6a0000000000000000000001', league: 'NBA', sport: 'basketball', start: '2026-12-02T00:30:00.000Z', ended: false,
  participants: [
    { id: 'p-away', longName: 'Philadelphia 76ers', shortName: 'PHI', homeAway: 'away' },
    { id: 'p-home', longName: 'Toronto Raptors', shortName: 'TOR', homeAway: 'home' },
  ],
  eventName: 'TORONTO RAPTORS VS PHILADELPHIA 76ERS', periodName: 'Game',
};
// Pedaço casado em aberto (getMatchedBets): $100 a -110 com 1% de comissão → risco 101, ganho 89.91.
const casada = (o = {}) => Object.assign({ id: 'ord-1', txID: 'tx-1', type: 'moneyline', bet: 100, odds: -110, participantID: 'p-home',
  createdAt: new Date(T0).toISOString(), matchedTime: new Date(T0 + 1000).toISOString(), origin: 'wager', risk: '101.00', win: '89.91',
  graded: false, closed: false, adminRefund: false, game: JOGO }, o);
const liquidada = (o = {}) => Object.assign(casada(), { graded: true, outcome: 'winner', fee: '1.00', result: '89.91',
  settledAt: new Date(T0 + 4 * 3600e3).toISOString() }, o);

function apiFalsa({ casadas = [], liquidadas = [], saldo = 250.5, criada = '2026-06-01T12:00:00.000Z', status = 200, codigo = '' } = {}) {
  const chamadas = [];
  const client = {
    chamadas,
    async me() { chamadas.push('me'); if (status !== 200) throw new FourcastersError(status, codigo); return { user: { displayBalance: saldo, createdAt: criada } }; },
    async casadas() { chamadas.push('casadas'); return { matchedBets: casadas }; },
    async liquidadas(q) {
      chamadas.push(q.cursor ? 'cursor:' + q.cursor : 'since:' + q.desde);
      if (!q.cursor) return { graded: liquidadas.slice(0, 1), hasMore: liquidadas.length > 1, cursor: 'c2', settledThrough: '2026-12-02T10:00:00.000Z' };
      return { graded: liquidadas.slice(1), hasMore: false, cursor: null, settledThrough: '2026-12-02T12:00:00.000Z' };
    },
  };
  return client;
}
const ENV = { FOURCASTERS_API_KEY: '4ck_teste', FIREBASE_EMAIL: 'a@b.c', FIREBASE_PASSWORD: 'x' };
const rodar = (store, client, modo = '', extra = {}) => {
  const linhas = [];
  return main(Object.assign({}, ENV, { MONITOR_MODO: modo }), Object.assign({ store, client, rate, avisos: null, log: (l) => linhas.push(l), now: T0 + 5 * 3600e3 }, extra))
    .then((codigo) => ({ codigo, linhas }));
};

test('odd americana → decimal', () => {
  assert.equal(decimalDaAmericana(-110), 1 + 100 / 110);
  assert.equal(decimalDaAmericana(165), 2.65);
  assert.equal(decimalDaAmericana(0), 0);
});

test('evento com o mandante primeiro e mercados em português', () => {
  assert.equal(eventoDe(JOGO), 'Toronto Raptors x Philadelphia 76ers');
  assert.equal(mercadoDe(casada(), JOGO), 'Vencedor: Toronto Raptors');
  assert.equal(mercadoDe(casada({ type: 'spread', spread: -4.5 }), JOGO), 'Handicap: Toronto Raptors (-4,5)');
  assert.equal(mercadoDe(casada({ type: 'spread', spread: 4.5, participantID: 'p-away' }), JOGO), 'Handicap: Philadelphia 76ers (+4,5)');
  assert.equal(mercadoDe(casada({ type: 'total', total: 221.5, OU: 'under' }), JOGO), 'Total: Menos de 221,5');
  assert.equal(mercadoDe(casada({ type: 'moneyline1x2', market: 'draw', side: 'yes' }), JOGO), 'Resultado final: Empate');
  assert.equal(mercadoDe(casada({ type: 'moneyline1x2', market: 'home', side: 'no' }), JOGO), 'Resultado final: Toronto Raptors (contra)');
  assert.equal(mercadoDe(casada(), Object.assign({}, JOGO, { periodName: '1st Half' })), 'Vencedor: Toronto Raptors (1st Half)');
});

test('pedaços da mesma ordem viram uma aposta; stake = risco e odd que dá o lucro exato com a comissão', () => {
  const { bets } = montarApostas([casada(), casada({ txID: 'tx-2', bet: 50, risk: '50.50', win: '44.95' })]);
  assert.equal(bets.length, 1);
  const b = bets[0];
  assert.equal(b.extId, 'ord-1');
  assert.equal(b.stake, 151.5);
  assert.equal(b.status, 'pendente');
  assert.equal(b.payout, 0);
  assert.equal(b.currency, 'USD');
  assert.equal(b.marca, '2p150.00');
  assert.ok(b.oddExata);
  assert.equal(b.event, 'Toronto Raptors x Philadelphia 76ers');
  assert.equal(b.sport, 'Basquete');
  assert.equal(b.competition, 'NBA');
  // green = ganho da casa (89.91 + 44.95); red = −risco (151.50)
  assert.equal(calcProfit(b.stake, b.odd, 'win'), 134.86);
  assert.equal(calcProfit(b.stake, b.odd, 'loss'), -151.5);
});

test('liquidadas: resultado e retorno pelo lucro líquido da casa; linha liquidada vale mais que a em aberto', () => {
  const ganhou = montarApostas([casada(), liquidada()]).bets[0];
  assert.equal(ganhou.status, 'win');
  assert.equal(ganhou.payout, 190.91);
  const perdeu = montarApostas([liquidada({ outcome: 'loser', result: '-101.00' })]).bets[0];
  assert.equal(perdeu.status, 'loss');
  assert.equal(perdeu.payout, 0);
  const devolvida = montarApostas([liquidada({ outcome: 'refunded', result: '0.00', fee: '0.00' })]).bets[0];
  assert.equal(devolvida.status, 'void');
  assert.equal(devolvida.payout, 101);
  const misturada = montarApostas([liquidada(), liquidada({ txID: 'tx-2', outcome: 'loser', result: '-101.00' })]).bets[0];
  assert.equal(misturada.status, 'cashout');
  assert.ok(misturada.review, 'pedaços com resultados diferentes: conferir');
  const quebrada = montarApostas([liquidada({ game: { _id: 'x', error: 'not found' } })]).bets[0];
  assert.ok(quebrada.review, 'sem o jogo: conferir');
});

test('primeira vez: só simula (nada gravado); confirmar grava, cria a conta e guarda até onde leu', async () => {
  const st = memStore({ settings: { accounts: [{ id: 'acc-cb', house: 'Cloudbet', name: 'Cloudbet principal', bankId: 'b1', currency: 'USDT', collector: 'api' }] } });
  const api = apiFalsa({ casadas: [casada({ id: 'ord-2', txID: 'tx-9' })], liquidadas: [liquidada(), liquidada({ id: 'ord-3', txID: 'tx-3', outcome: 'loser', result: '-101.00' })] });

  // Tarefa agendada antes da confirmação: simula, não grava, não pede nada.
  let r = await rodar(st, api);
  assert.equal(r.codigo, 0);
  assert.equal(st.db.bets.size, 0);
  assert.equal(st.writes, 0);
  assert.match(r.linhas.join('\n'), /SIMULAÇÃO/);
  assert.match(r.linhas.join('\n'), /instalar-4casters/);

  // Instalador: simulação com o plano na tela; código 10 = precisa confirmar.
  r = await rodar(st, apiFalsa({ casadas: [casada({ id: 'ord-2', txID: 'tx-9' })], liquidadas: [liquidada()] }), 'simular');
  assert.equal(r.codigo, SIMULACAO_PRECISA_CONFIRMAR);
  assert.equal(st.db.bets.size, 0);
  assert.match(r.linhas.join('\n'), /Conta que vai ser criada: "4casters principal"/);
  assert.match(r.linhas.join('\n'), /ficha nova: 01\/12 · Toronto Raptors x Philadelphia 76ers/);

  r = await rodar(st, api, 'confirmar');
  assert.equal(r.codigo, 0);
  const conta = st.db.settings.accounts.find((a) => a.house === '4casters');
  assert.ok(conta, 'conta criada');
  assert.equal(conta.currency, 'USD');
  assert.equal(conta.collector, 'api');
  assert.equal(conta.bankId, 'b1', 'banca das outras contas monitoradas');
  assert.equal(st.db.bets.size, 3);
  const g = st.db.bets.get('ext-4casters-ord-1');
  assert.equal(g.result, 'win');
  assert.equal(g.stake, 101 * RATE);
  assert.equal(g.profit, Math.round(89.91 * RATE * 100) / 100);
  assert.equal(g.source, 'api');
  assert.equal(g.notes, '');
  assert.equal(g.market, 'Vencedor: Toronto Raptors');
  assert.equal(st.db.bets.get('ext-4casters-ord-3').profit, -Math.round(101 * RATE * 100) / 100);
  assert.equal(st.db.balances.get(conta.id).amount, 250.5);
  const estado = st.db.state['4casters:' + conta.id];
  assert.equal(estado.desde, '2026-12-02T12:00:00.000Z', 'próxima leitura começa daqui (menos a margem)');
  assert.ok(api.chamadas.includes('since:2026-05-31T12:00:00.000Z'), 'primeira leitura desde a criação da conta');
  assert.ok(api.chamadas.includes('cursor:c2'), 'segue o cursor');
  assert.ok(!api.chamadas.some((c) => /place|cancel|edit/i.test(c)));
});

test('ordem que cresce em aberto atualiza a stake; depois liquida; e a próxima leitura começa 3 dias antes do ponto salvo', async () => {
  const conta = { id: 'acc-4c', house: '4casters', name: '4casters principal', bankId: 'b1', currency: 'USD', collector: 'api' };
  const st = memStore({ settings: { accounts: [conta] }, state: { ['4casters:acc-4c']: { at: 1, full: true, seen: {}, desde: '2026-12-01T00:00:00.000Z' } } });
  let api = apiFalsa({ casadas: [casada()] });
  await rodar(st, api);
  assert.ok(api.chamadas.includes('since:2026-11-28T00:00:00.000Z'));
  assert.equal(st.db.bets.get('ext-4casters-ord-1').stake, 101 * RATE);

  api = apiFalsa({ casadas: [casada(), casada({ txID: 'tx-2', bet: 50, risk: '50.50', win: '44.95' })] });
  await rodar(st, api);
  let f = st.db.bets.get('ext-4casters-ord-1');
  assert.equal(f.stake, 151.5 * RATE, 'stake cresceu com o segundo pedaço');
  assert.equal(f.orig.stake, 151.5);
  assert.equal(f.result, 'pendente');

  api = apiFalsa({ liquidadas: [liquidada(), liquidada({ txID: 'tx-2', bet: 50, risk: '50.50', win: '44.95', result: '44.95' })] });
  await rodar(st, api);
  f = st.db.bets.get('ext-4casters-ord-1');
  assert.equal(f.result, 'win');
  assert.equal(f.profit, Math.round(134.86 * RATE * 100) / 100);
});

test('ficha feita à mão casa e fica com a odd exata (com a comissão) e a stake em R$', async () => {
  const conta = { id: 'acc-4c', house: '4casters', name: '4casters principal', bankId: 'b1', currency: 'USD', collector: 'api' };
  const minha = { id: 'm1', date: '2026-12-01', bookie: '4casters', team1: 'Toronto Raptors', team2: 'Philadelphia 76ers', teams: 'Toronto Raptors x Philadelphia 76ers',
    market: 'ML Raptors', odd: 1.91, stake: 550, result: 'pendente', profit: 0, notes: 'minha' };
  const st = memStore({ bets: [minha], settings: { accounts: [conta] }, state: { ['4casters:acc-4c']: { at: 1, full: true, seen: {} } } });
  await rodar(st, apiFalsa({ liquidadas: [liquidada()] }));
  const f = st.db.bets.get('m1');
  assert.equal(f.extId, 'ord-1');
  assert.equal(f.result, 'win');
  assert.equal(f.stake, 101 * RATE);
  assert.ok(Math.abs(f.odd - (1 + 89.91 / 101)) < 1e-9);
  assert.equal(f.profit, Math.round(89.91 * RATE * 100) / 100);
  assert.equal(f.notes, 'minha');
  assert.equal(f.market, 'ML Raptors', 'o mercado dele fica');
});

test('erros viram frases sem valores; chave recusada ou vencida é grave', async () => {
  assert.match(describe(new FourcastersError(401, 'InvalidCredentials')), /recusou a chave/);
  assert.match(describe(new FourcastersError(401, 'ApiKeyExpired')), /venceu/);
  assert.match(describe(new FourcastersError(403, 'ApiKeyIpNotAllowed')), /restrição de IP/);
  assert.ok(isGrave(new FourcastersError(401)));
  assert.ok(!isGrave(new FourcastersError(0)));
  assert.ok(!isGrave(new FourcastersError(503)));
  const st = memStore();
  await assert.rejects(rodar(st, apiFalsa({ status: 401, codigo: 'InvalidCredentials' })), FourcastersError);
  assert.equal(st.writes, 0, 'chave errada: nada muda no app');
});

test('cliente: chave no cabeçalho Authorization, só endereços de leitura, espera no 429', async () => {
  const pedidos = [];
  let vez = 0;
  const fetchFalso = async (url, op) => {
    pedidos.push({ url, op });
    if (url.endsWith('/user/getMe') && vez++ === 0) return { status: 429, ok: false, headers: { get: () => '0' }, json: async () => ({}) };
    if (url.includes('getGradedSince')) return { status: 200, ok: true, json: async () => ({ data: { graded: [], hasMore: false } }) };
    return { status: 200, ok: true, json: async () => ({ data: { user: { displayBalance: 1 } } }) };
  };
  const c = makeClient('4ck_x', fetchFalso, { gap: 0 });
  assert.deepEqual(await c.me(), { user: { displayBalance: 1 } });
  await c.liquidadas({ desde: '2026-01-01T00:00:00.000Z' });
  await c.liquidadas({ cursor: 'a b' });
  assert.equal(pedidos[0].op.headers.Authorization, '4ck_x');
  assert.ok(pedidos.every((p) => p.op.method === 'GET'));
  assert.equal(pedidos[2].url, 'https://api.4casters.io/user/v2/getGradedSince?since=2026-01-01T00%3A00%3A00.000Z');
  assert.equal(pedidos[3].url, 'https://api.4casters.io/user/v2/getGradedSince?cursor=a%20b');
  const erro = await makeClient('k', async () => ({ status: 401, ok: false, json: async () => ({ error: 'InvalidCredentials', message: 'segredo 4ck_abc' }) }), { gap: 0 }).me().catch((e) => e);
  assert.equal(erro.codigo, 'InvalidCredentials');
  assert.doesNotMatch(describe(erro), /4ck_abc/);
});

test('o coletor nunca chama endereço de apostar, editar ou cancelar', () => {
  const codigo = fs.readFileSync(path.join(RAIZ, 'monitor', '4casters.mjs'), 'utf8');
  const enderecos = [...codigo.matchAll(/'\/user\/[^'?]+/g)].map((m) => m[0]);
  assert.deepEqual(enderecos.sort(), ["'/user/getMatchedBets", "'/user/getMe", "'/user/v2/getGradedSince"]);
  assert.doesNotMatch(codigo, /\/(place|cancel|edit)\w*['"`?]/i);
});

test('scripts do PC em UTF-8 com BOM (o PowerShell 5.1 estraga os acentos sem ele)', () => {
  for (const f of ['instalar-4casters.ps1', 'rodar-4casters.ps1', 'desinstalar-4casters.ps1']) {
    const b = fs.readFileSync(path.join(RAIZ, 'robo', f));
    assert.deepEqual([...b.subarray(0, 3)], [0xef, 0xbb, 0xbf], f);
  }
});
