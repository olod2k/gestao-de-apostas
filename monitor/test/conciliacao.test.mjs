// Testes da conciliação de saldo (fase 6 do docs/monitor.md), sem internet: casas, cotação e Firestore simulados.
// Rodar: cd monitor && node --test test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { conciliar, chaveMoeda, textoConciliacao } from '../conciliacao.mjs';
import { runCollector, localDate } from '../comum.mjs';
import { avisosDaColeta, blocoSaldo } from '../avisos.mjs';
import { lerApostasStake } from '../stake-leitor.mjs';
import { lerApostasDuel } from '../duel-leitor.mjs';
import { atender } from '../stake.mjs';

const T = Date.parse('2026-12-04T15:00:00Z'); // 12h em Brasília
const MIN = 60000, H = 60 * MIN, DIA = 24 * H;
const ACC = { id: 'st1', house: 'Stake', name: 'Stake principal', bankId: 'b1', currency: 'BRL', collector: 'extensao' };
const BANKS = { list: [{ id: 'b1', name: 'Principal', amount: 1000, units: 100 }], active: 'b1' }; // unidade R$ 10 → meia unidade R$ 5
const rateFake = async (cur) => (cur === 'USDT' ? 5 : cur === 'BRL' ? 1 : null);

// Só o que a conciliação pode ler, anotando cada leitura (a cota do Firestore é por documento).
function loja({ banks = BANKS, houses = null, bets = [] } = {}) {
  const lidos = [];
  return {
    lidos,
    async setting(nome) { lidos.push('settings/' + nome); return nome === 'banks' ? banks : nome === 'houses' ? houses : null; },
    async getBets(ids) {
      lidos.push(...ids.map((id) => 'bets/' + id));
      return new Map(bets.filter((b) => ids.includes(b.id)).map((b) => [b.id, b]));
    },
  };
}
const aposta = (o = {}) => Object.assign({ extId: 'a1', placedAt: T - H, event: 'Flamengo x Palmeiras', market: 'Resultado final: Flamengo',
  odd: 2, currency: 'BRL', stake: 10, payout: 0, status: 'pendente' }, o);
// Uma leitura: apostas que a casa mostrou + saldo (null = a leitura não trouxe saldo).
async function passo(conc, bets, amount, now, { account = ACC, moeda = 'BRL', store, abertas, prevSeen } = {}) {
  const st = store || loja();
  const r = await conciliar({ conc, bets, balance: amount === null ? null : { amount, currency: moeda }, account, store: st, rate: rateFake, now,
    abertasCompletas: abertas, prevSeen });
  return Object.assign(r, { st, estado: r.resultado.estado });
}

test('primeira leitura: guarda o saldo de partida, sem comparar e sem ler nada', async () => {
  const r = await passo(null, [aposta()], 500, T);
  assert.equal(r.estado, 'inicio');
  assert.deepEqual(r.conc.ultima, { em: T, estado: 'inicio', dif: 0, moeda: 'BRL' });
  assert.equal(r.conc.saldo, 500);
  assert.equal(r.conc.moeda, 'BRL');
  assert.deepEqual(Object.keys(r.conc.abertas), ['a1']);
  assert.deepEqual(r.st.lidos, []);
  // Sem saldo não há ponto de partida.
  const s = await passo(null, [aposta()], null, T);
  assert.equal(s.estado, 'sem-saldo');
  assert.equal(s.conc, null);
});

test('apostas feitas e liquidadas entre duas leituras: o saldo confere sem ler nenhum documento', async () => {
  let r = await passo(null, [aposta()], 500, T);
  // a1 deu green (retorno 20); a2 foi feita depois e está em aberto (15); a3 foi feita e já perdeu (8).
  const lista = [aposta({ status: 'win', payout: 20 }), aposta({ extId: 'a2', placedAt: T + 10 * MIN, stake: 15, odd: 1.8 }),
    aposta({ extId: 'a3', placedAt: T + 20 * MIN, stake: 8, status: 'loss' })];
  r = await passo(r.conc, lista, 500 + 20 - 15 - 8, T + H);
  assert.equal(r.estado, 'confere');
  assert.equal(r.resultado.esperado, 20 - 15 - 8);
  assert.equal(r.resultado.ap, 2);
  assert.equal(r.resultado.liq, 2);
  assert.deepEqual(r.st.lidos, [], 'nenhuma ficha, banca ou configuração lida');
  assert.deepEqual(Object.keys(r.conc.abertas), ['a2']);
  // A mesma lista de novo: nada conta duas vezes.
  r = await passo(r.conc, lista, 497, T + 2 * H);
  assert.equal(r.estado, 'confere');
  assert.equal(r.resultado.esperado, 0);
  // a2 liquida (green 27): só o retorno entra (a stake já tinha saído).
  r = await passo(r.conc, [aposta({ extId: 'a2', placedAt: T + 10 * MIN, stake: 15, odd: 1.8, status: 'win', payout: 27 })], 524, T + 3 * H);
  assert.equal(r.estado, 'confere');
  assert.deepEqual(r.conc.abertas, {});
});

test('depósito: sobra mais de meia unidade → aviso; só aí lê a banca e os depósitos registrados', async () => {
  let r = await passo(null, [aposta()], 500, T);
  r = await passo(r.conc, [aposta()], 800, T + H);
  assert.equal(r.estado, 'diferenca');
  assert.equal(r.resultado.sobra, 300);
  assert.equal(r.resultado.sobraBRL, 300);
  assert.equal(r.resultado.sobraU, 30);
  assert.deepEqual(r.st.lidos.sort(), ['settings/banks', 'settings/houses']);
  // O aviso fica guardado para os botões da Central (Depósito/Bônus/Ignorar) e o /saldo.
  const aviso = r.conc.aviso;
  assert.deepEqual(aviso, { id: Math.floor(T + H).toString(36), em: T + H, sobra: 300, moeda: 'BRL', sobraBRL: 300, sobraU: 30, taxa: 1, antes: 500, depois: 800 });
  assert.deepEqual(r.conc.ultima, { em: T + H, estado: 'diferenca', dif: 300, moeda: 'BRL' });
  assert.equal(r.resultado.avisoId, aviso.id, 'os botões da mensagem do PC apontam para este aviso');
  // Novo ponto de partida: a mesma diferença não é avisada de novo.
  r = await passo(r.conc, [aposta()], 800, T + 2 * H);
  assert.equal(r.estado, 'confere');
  assert.deepEqual(r.conc.ultima, { em: T + 2 * H, estado: 'confere', dif: 0, moeda: 'BRL' });
  assert.deepEqual(r.conc.aviso, aviso, 'o último aviso continua guardado até vir outro');
  assert.deepEqual(r.st.lidos, []);
  // Diferença de R$ 3 (menos de meia unidade): confere, com a meia unidade guardada (não relê a banca no mesmo dia).
  r = await passo(r.conc, [aposta()], 803, T + 3 * H);
  assert.equal(r.estado, 'confere');
  assert.deepEqual(r.st.lidos, []);
});

test('depósito ou saque registrado no app (Saldo por casa) explica a diferença: não avisa', async () => {
  const dia = localDate(T + H);
  const ini = (await passo(null, [aposta()], 500, T)).conc;
  const houses = { txs: [{ id: 't1', house: 'Stake', type: 'dep', amount: 300, date: dia }, { id: 't2', house: 'MyStake', type: 'dep', amount: 50, date: dia }] };
  const r = await passo(ini, [aposta()], 800, T + H, { store: loja({ houses }) });
  assert.equal(r.estado, 'explicada', 'o depósito da MyStake não entra na conta da Stake');
  // Saque registrado de 100, mas o saldo caiu 150: avisa os 50 que faltam, mostrando o registrado.
  const s = await passo(ini, [aposta()], 350, T + H, { store: loja({ houses: { txs: [{ id: 't3', house: 'Stake', type: 'saq', amount: 100, date: dia }] } }) });
  assert.equal(s.estado, 'diferenca');
  assert.equal(s.resultado.sobra, -50);
  assert.equal(s.resultado.registrado, -100);
  assert.equal(s.resultado.nRegistrados, 1);
});

test('saque ou aposta que ficou fora: faltou dinheiro com a lista das em aberto vista agora → aviso', async () => {
  let r = await passo(null, [aposta()], 500, T);
  r = await passo(r.conc, [aposta()], 300, T + H);
  assert.equal(r.estado, 'diferenca');
  assert.equal(r.resultado.sobra, -200);
  assert.equal(r.resultado.forcado, false);
});

test('leitura sem saldo: as apostas entram na conta e a comparação vem na próxima leitura com saldo', async () => {
  let r = await passo(null, [aposta()], 500, T);
  r = await passo(r.conc, [aposta({ status: 'win', payout: 20 })], null, T + H);
  assert.equal(r.estado, 'sem-saldo');
  assert.equal(r.conc.esperado, 20);
  r = await passo(r.conc, [aposta({ status: 'win', payout: 20 })], 520, T + 2 * H);
  assert.equal(r.estado, 'confere');
});

test('Stake em duas leituras (em aberto, depois encerradas): espera e depois confere, sem alarme falso', async () => {
  const a2 = aposta({ extId: 'a2', stake: 20, odd: 3 });
  let r = await passo(null, [aposta(), a2], 500, T, { abertas: true });
  // No dia seguinte a1 deu green (20) e a2 continua em aberto. Primeira leitura: só a lista das em aberto (a2).
  const t1 = T + DIA;
  r = await passo(r.conc, [a2], 520, t1, { abertas: true });
  assert.equal(r.estado, 'espera', 'a1 sumiu das em aberto: o retorno dela (até 20) pode explicar');
  // Um minuto depois, a página das encerradas mostra a1.
  r = await passo(r.conc, [aposta({ status: 'win', payout: 20 })], 520, t1 + MIN, { abertas: false });
  assert.equal(r.estado, 'confere');
});

test('Stake em duas leituras com um depósito no meio: um aviso só, sem "faltou" na leitura seguinte', async () => {
  const a2 = aposta({ extId: 'a2', stake: 20, odd: 3 });
  const ini = (await passo(null, [aposta(), a2], 500, T, { abertas: true })).conc;
  const t1 = T + DIA;
  // Depósito de 300 e a1 com green de 20 que a página das em aberto não mostra: sobra entre 300 e 320.
  const r = await passo(ini, [a2], 820, t1, { abertas: true });
  assert.equal(r.estado, 'diferenca');
  assert.equal(r.resultado.sobra, 320);
  assert.equal(r.resultado.emAberto, 1);
  assert.equal(r.resultado.maxAberto, 20);
  assert.match(blocoSaldo(r.resultado), /1 aposta em aberto não apareceu nesta leitura; se já liquidou, o retorno \(até R\$ 20,00\) é parte disso/);
  // Encerradas: a1 aparece com o green. O retorno já estava no saldo avisado → confere.
  const r2 = await passo(r.conc, [aposta({ status: 'win', payout: 20 })], 820, t1 + MIN, { abertas: false });
  assert.equal(r2.estado, 'confere');
  // Ou a1 só liquidou depois do aviso (o retorno entrou agora) → confere também.
  const r3 = await passo(r.conc, [aposta({ status: 'win', payout: 20 })], 840, t1 + H, { abertas: false });
  assert.equal(r3.estado, 'confere');
});

test('só a página das encerradas e uma aposta nova em aberto que ela não mostra: espera, não acusa saque', async () => {
  const antiga = aposta({ status: 'win', payout: 20, placedAt: T - 2 * H });
  let r = await passo(null, [antiga], 500, T, { abertas: false });
  // O Lucas apostou 50 e abriu só as encerradas: o saldo caiu 50 e a aposta não aparece.
  r = await passo(r.conc, [antiga], 450, T + H, { abertas: false });
  assert.equal(r.estado, 'espera');
  // Depois a página das em aberto mostra a aposta nova: confere.
  r = await passo(r.conc, [aposta({ extId: 'n1', placedAt: T + 30 * MIN, stake: 50 })], 450, T + 2 * H, { abertas: true });
  assert.equal(r.estado, 'confere');
});

test('aposta feita segundos antes de uma leitura que ainda não a mostrava (MyStake, 5/dez/2026): sem aviso falso', async () => {
  // Saldo 197,71; às 10h34 o Lucas faz uma múltipla de 37,50 e, 7 s depois, a leitura chega com a lista vazia.
  let r = await passo(null, [], 197.71, T, { abertas: true });
  r = await passo(r.conc, [], 160.21, T + 20 * MIN, { abertas: false });
  assert.equal(r.estado, 'espera', 'faltou, mas a lista das em aberto não veio: espera em vez de acusar saque');
  // Se a conta já tinha recomeçado com 160,21 (aviso dado), o cashout de 50,63 dessa aposta e uma nova de 37,50 não
  // viram "sobrou": a stake já estava fora do saldo de partida e o retorno pode ter entrado antes ou depois.
  const feita = aposta({ extId: 'm1', placedAt: T + 20 * MIN - 7000, stake: 37.5, odd: 3.1185, status: 'cashout', payout: 50.63 });
  const nova = aposta({ extId: 'm2', placedAt: T + 6 * H, stake: 37.5, odd: 3.79 });
  const recomecada = Object.assign({}, r.conc, { saldo: 160.21, em: T + 20 * MIN, desde: T, esperado: 0, abertas: {}, feitas: [] });
  r = await passo(recomecada, [feita, nova], 173.34, T + 8 * H, { abertas: true });
  assert.equal(r.estado, 'confere');
  // Na leitura seguinte a mesma lista não conta de novo (feitas atravessa o recomeço).
  assert.ok(r.conc.feitas.includes('m1'));
  r = await passo(r.conc, [feita, Object.assign({}, nova, { status: 'loss' })], 173.34, T + 9 * H, { abertas: true });
  assert.equal(r.estado, 'confere');
  // Aposta antiga (antes do ponto de partida anterior) que aparece liquidada não muda nada.
  r = await passo(r.conc, [aposta({ extId: 'velha', placedAt: T - 3 * DIA, status: 'win', payout: 80 })], 173.34, T + 10 * H, { abertas: true });
  assert.equal(r.estado, 'confere');
});

test('7 dias sem fechar a conta: avisa assim mesmo, dizendo o motivo', async () => {
  let r = await passo(null, [], 500, T, { abertas: false });
  r = await passo(r.conc, [], 400, T + 2 * DIA, { abertas: false });
  assert.equal(r.estado, 'espera');
  r = await passo(r.conc, [], 400, T + 8 * DIA, { abertas: false });
  assert.equal(r.estado, 'diferenca');
  assert.equal(r.resultado.forcado, true);
  assert.equal(r.resultado.sobra, -100);
  assert.match(blocoSaldo(r.resultado), /Há mais de 7 dias a conta não fecha: as leituras não mostraram a lista das apostas em aberto/);
});

test('exchange: ordem que cresce em aberto (4casters); conta em dólar com a meia unidade pela cotação', async () => {
  const ACC4 = { id: '4c', house: '4casters', name: '4casters principal', bankId: 'b1', currency: 'USD', collector: 'api' };
  const o = (x = {}) => aposta(Object.assign({ currency: 'USD', stake: 10, odd: 1.9 }, x));
  const op = { account: ACC4, moeda: 'USD', abertas: true };
  let r = await passo(null, [o()], 100, T, op);
  r = await passo(r.conc, [o({ stake: 15 })], 95, T + H, op); // casou mais 5 dólares
  assert.equal(r.estado, 'confere');
  r = await passo(r.conc, [o({ stake: 15, status: 'win', payout: 28.5 })], 123.5, T + 2 * H, op);
  assert.equal(r.estado, 'confere');
  // Meia unidade = R$ 5 ÷ 5 (cotação do dólar) = US$ 1: US$ 0,80 confere; US$ 2 avisa (≈ R$ 10, 1u).
  r = await passo(r.conc, [], 124.3, T + 3 * H, op);
  assert.equal(r.estado, 'confere');
  r = await passo(r.conc, [], 126.3, T + 4 * H, op);
  assert.equal(r.estado, 'diferenca');
  assert.ok(Math.abs(r.resultado.sobra - 2) < 1e-9);
  assert.ok(Math.abs(r.resultado.sobraBRL - 10) < 1e-9);
  assert.ok(Math.abs(r.resultado.sobraU - 1) < 1e-9);
  const txt = blocoSaldo(r.resultado);
  assert.match(txt, /sobrou \+US\$ 2,00<\/b> \(≈ \+R\$ 10,00, \+1,00u\)/);
});

test('moeda: dólar, "$" e USDT valem o mesmo (Duel: apostas em "$", saldo do topo em USDT); outra moeda não entra', async () => {
  assert.equal(chaveMoeda('$'), chaveMoeda('USDT'));
  assert.equal(chaveMoeda('UST'), chaveMoeda('usd'));
  const ACCD = { id: 'd1', house: 'Duel', name: 'Duel principal', bankId: 'b1', currency: 'USD', collector: 'extensao' };
  let r = await passo(null, [aposta({ currency: 'USD' })], 50, T, { account: ACCD, moeda: 'USDT' });
  r = await passo(r.conc, [aposta({ currency: 'USD', status: 'win', payout: 20 }), aposta({ extId: 'btc', placedAt: T + MIN, currency: 'BTC', stake: 0.001 })],
    70, T + H, { account: ACCD, moeda: 'USDT' });
  assert.equal(r.estado, 'confere', 'a aposta em BTC não mexe no saldo em USDT');
});

test('devolvida sem retorno informado devolve a stake; cashout entra pelo valor recebido', async () => {
  let r = await passo(null, [aposta(), aposta({ extId: 'a2', stake: 30 })], 500, T);
  r = await passo(r.conc, [aposta({ status: 'void', payout: 0 }), aposta({ extId: 'a2', stake: 30, status: 'cashout', payout: 22.4 })], 532.4, T + H);
  assert.equal(r.estado, 'confere');
});

test('primeira vez com apostas em aberto no estado que esta leitura não mostrou: lê só as fichas delas, pelo ID', async () => {
  const prevSeen = { x1: 'pendente|f-1', x2: 'pendente~3|', x3: 'win', x4: 'pendente|-', x5: 'pendente', a1: 'pendente' };
  const st = loja({ bets: [{ id: 'f-1', odd: 2, result: 'pendente', orig: { currency: 'BRL', stake: 30 } },
    { id: 'ext-stake-x2', odd: 3, result: 'pendente', orig: { currency: 'BRL', stake: 10 } },
    { id: 'ext-stake-x5', odd: 2, result: 'win', orig: { currency: 'BRL', stake: 10 } }] });
  const r = await passo(null, [aposta()], 500, T, { store: st, prevSeen });
  assert.equal(r.estado, 'inicio');
  assert.deepEqual(r.st.lidos, ['bets/f-1', 'bets/ext-stake-x2', 'bets/ext-stake-x5'], 'só as fichas delas; a apagada (|-) e a liquidada não');
  assert.deepEqual(r.conc.abertas.x1, { s: 30, m: 60, v: 0, c: T });
  assert.deepEqual(r.conc.abertas.x2, { s: 10, m: 30, v: 0, c: T });
  assert.deepEqual(r.conc.abertas.x4, { s: null, m: null, v: 0, c: T });
  assert.equal(r.conc.abertas.x3, undefined);
  assert.equal(r.conc.abertas.x5, undefined, 'a ficha já tem resultado: liquidada antes do ponto de partida');
  // x1 liquida (green 60) numa leitura seguinte: o retorno entra.
  const r2 = await passo(r.conc, [aposta(), aposta({ extId: 'x1', placedAt: T - DIA, stake: 30, status: 'win', payout: 60 })], 560, T + H);
  assert.equal(r2.estado, 'confere');
});

test('leitores: Stake e Duel dizem se a página mostrou a lista das apostas em aberto', () => {
  assert.equal(lerApostasStake([{ activeSportBets: [] }]).abertas, true);
  assert.equal(lerApostasStake([{ sportBetList: [] }]).abertas, false, 'só as encerradas');
  const duel = (status) => lerApostasDuel([{ url: `https://api-x.sptpub.com/api/v1/my_bets/list?currency=USD&limit=15${status ? '&status=' + status : ''}`, corpo: '{"results":[],"count":0}' }]).abertas;
  assert.equal(duel(''), true, 'All');
  assert.equal(duel('open'), true);
  assert.equal(duel('won'), false);
});

test('mensagem: diferença em reais e o texto do registro sem valores', () => {
  const r = { estado: 'diferenca', moeda: 'BRL', antes: 812.5, depois: 1312.5, desde: T - DIA, esperado: -20, ap: 1, liq: 0, sobra: 520, sobraBRL: 520, sobraU: 52 };
  const t = blocoSaldo(r);
  assert.match(t, /💸 <b>Saldo não bate: sobrou \+R\$ 520,00<\/b> \(\+52,00u\)/);
  assert.match(t, /Saldo em 03\/12 às 12:00: R\$ 812,50 → agora R\$ 1\.312,50 \(\+R\$ 500,00\)/);
  assert.match(t, /Apostas explicam -R\$ 20,00 \(1 aposta feita, 0 liquidadas\)/);
  assert.match(t, /Se foi depósito, registre em Banca e dados → Saldo por casa/);
  const f = blocoSaldo(Object.assign({}, r, { sobra: -200, sobraBRL: -200, sobraU: -20, nRegistrados: 1, registrado: -100 }));
  assert.match(f, /faltou -R\$ 200,00/);
  assert.match(f, /Já registrado no app no período \(depósitos − saques\): -R\$ 100,00/);
  assert.match(f, /Foi saque ou aposta que ficou fora do app/);
  assert.equal(blocoSaldo({ estado: 'espera' }), '');
  assert.equal(blocoSaldo({ estado: 'confere' }), '');
  for (const e of ['inicio', 'confere', 'explicada', 'espera', 'diferenca', 'erro']) assert.doesNotMatch(textoConciliacao({ estado: e }), /\d/);
  assert.equal(textoConciliacao({ estado: 'sem-saldo' }), '');
});

test('o resumo guardado no estado passa pela API REST do Firestore e volta igual (stake desconhecida = null)', async () => {
  const { toValue, fromValue } = await import('../firestore-rest.mjs');
  let r = await passo(null, [aposta(), aposta({ extId: 'sport-704461990', stake: 12.5, odd: 1.83 })], 500, T,
    { prevSeen: { x4: 'pendente|-' } });
  r = await passo(r.conc, [aposta({ status: 'win', payout: 20 })], 900, T + H);
  assert.equal(r.estado, 'espera', 'x4 (stake desconhecida) pode ter pago qualquer valor');
  assert.equal(r.conc.abertas.x4.s, null);
  assert.ok(r.conc.tol > 0);
  assert.deepEqual(fromValue(toValue(r.conc)), r.conc);
});

/* ------------------------------------------------------------------
   Coletor (comum.mjs) e programa da extensão (stake.mjs)
   ------------------------------------------------------------------ */
// Firestore em memória, contando as leituras por tipo.
function memStore({ bets = [], settings = null, state = {}, banks = BANKS, houses = null } = {}) {
  const db = { bets: new Map(bets.map((b) => [b.id, structuredClone(b)])), balances: new Map(), state: structuredClone(state) };
  const ops = [];
  const lidos = [];
  const s = {
    db, lidos, writes: 0,
    async monitorSettings() { return settings; },
    async setting(nome) { lidos.push('settings/' + nome); return nome === 'banks' ? banks : nome === 'houses' ? houses : null; },
    async state() { return structuredClone(db.state); },
    async getBets(ids) { lidos.push(...ids.map((id) => 'bets/' + id)); const m = new Map(); ids.forEach((id) => db.bets.has(id) && m.set(id, structuredClone(db.bets.get(id)))); return m; },
    async findByExtIds(ext) { lidos.push('findByExtIds'); return [...db.bets.values()].filter((b) => ext.includes(b.extId)).map((b) => structuredClone(b)); },
    async betsBetweenDates(a, z) { lidos.push(`betsBetweenDates ${a}..${z}`); return [...db.bets.values()].filter((b) => b.date >= a && b.date <= z).map((b) => structuredClone(b)); },
    async betsToReview() { return []; },
    async tombstoned() { return new Set(); },
    async balance(id) { lidos.push('balances/' + id); return db.balances.get(id) || null; },
    create(bet) { ops.push(() => db.bets.set(bet.id, structuredClone(bet))); },
    update(id, f, remove = []) { ops.push(() => { const d = Object.assign(db.bets.get(id), structuredClone(f)); remove.forEach((k) => delete d[k]); }); },
    setBalance(id, data) { ops.push(() => db.balances.set(id, data)); },
    saveState(key, value) { ops.push(() => { db.state[key] = structuredClone(value); }); },
    async commit() { const list = ops.splice(0); s.writes += list.length; list.forEach((fn) => fn()); },
  };
  return s;
}

test('coletor: o resumo da conferência fica no estado da conta; diferença vai ao Telegram mesmo sem aposta nova, sem ler fichas', async () => {
  const st = memStore();
  const rodar = (bets, amount, now) => runCollector({ key: 'stake:st1', account: ACC, bets, balance: { amount, currency: 'BRL' }, store: st,
    rate: rateFake, source: 'extensao', duvida: 'mais-parecida', now, conciliar, abertasCompletas: true });
  let n = await rodar([aposta()], 500, T);
  assert.equal(n.conciliacao.estado, 'inicio');
  assert.equal(st.db.state['stake:st1'].conc.saldo, 500);
  assert.ok(st.db.state['stake:st1'].seen.a1, 'o resto do estado continua');

  st.lidos.length = 0;
  n = await rodar([aposta()], 800, T + H);
  assert.equal(n.conciliacao.estado, 'diferenca');
  assert.equal(st.db.state['stake:st1'].conc.saldo, 800, 'novo ponto de partida guardado');
  const state = await st.state();
  const texto = await avisosDaColeta({ store: st, conta: ACC.name, account: ACC, lidas: 1, rate: rateFake, n, primeira: false, state, now: T + H });
  assert.match(texto, /^📥 <b>Stake principal<\/b>\n1 aposta lida · 0 novas · 0 liquidadas · saldo R\$ 800,00\n\n💸 <b>Saldo não bate: sobrou \+R\$ 300,00<\/b> \(\+30,00u\)/);
  assert.deepEqual(st.lidos.filter((x) => !x.startsWith('balances/')).sort(), ['settings/banks', 'settings/houses'],
    'nenhuma ficha lida (nem as da semana, nem limites): só a banca e os depósitos registrados');

  // Leitura sem novidade e com o saldo certo: nenhuma mensagem.
  n = await rodar([aposta()], 800, T + 2 * H);
  assert.equal(n.conciliacao.estado, 'confere');
  assert.equal(await avisosDaColeta({ store: st, conta: ACC.name, account: ACC, lidas: 1, rate: rateFake, n, primeira: false, state: await st.state(), now: T + 2 * H }), null);

  // Falha na conferência não para a leitura e não perde o resumo anterior.
  const quebra = async () => { throw new Error('x'); };
  n = await runCollector({ key: 'stake:st1', account: ACC, bets: [aposta()], balance: { amount: 900, currency: 'BRL' }, store: st, rate: rateFake,
    source: 'extensao', now: T + 3 * H, conciliar: quebra });
  assert.equal(n.conciliacao.estado, 'erro');
  assert.equal(st.db.state['stake:st1'].conc.saldo, 800);
});

const pasta = () => fs.mkdtempSync(path.join(os.tmpdir(), 'conc-'));
test('programa da extensão: conferência entre uma leitura e a próxima, aviso no Telegram e resposta à janelinha', async () => {
  const st = memStore({ settings: { accounts: [ACC] } });
  const avisos = [], linhas = [];
  const deps = (now) => ({ store: st, rate: rateFake, now, log: (l) => linhas.push(l), avisos: { async sucesso(t) { if (t) avisos.push(t); }, async falha() {} } });
  const pagina = (amount) => ({ pagina: '/pt/my-bets/sports', respostas: [{ activeSportBets: [], balances: [{ available: { amount, currency: 'brl' } }] }] });
  const dir = pasta();
  let r = await atender({ tipo: 'apostas', confirmar: true, paginas: [pagina(812.5)] }, { MONITOR_PASTA: dir }, deps(T));
  assert.equal(r.ok, true);
  assert.equal(r.conciliacao, 'inicio');
  assert.equal(avisos.length, 1, 'primeira leitura do histórico');
  assert.doesNotMatch(avisos[0], /Saldo não bate/);
  r = await atender({ tipo: 'apostas', paginas: [pagina(812.5)] }, { MONITOR_PASTA: dir }, deps(T + DIA));
  assert.equal(r.conciliacao, 'confere');
  assert.equal(avisos.length, 1, 'nada mudou: nenhuma mensagem');
  r = await atender({ tipo: 'apostas', paginas: [pagina(1312.5)] }, { MONITOR_PASTA: dir }, deps(T + 2 * DIA));
  assert.equal(r.conciliacao, 'diferenca');
  assert.equal(avisos.length, 2);
  assert.match(avisos[1], /Saldo não bate: sobrou \+R\$ 500,00/);
  const log = linhas.join('\n');
  assert.match(log, /saldo de partida guardado/);
  assert.match(log, /saldo confere/);
  assert.match(log, /diferença no saldo/);
  assert.doesNotMatch(log, /500|812|1312/, 'o registro do PC não leva valores');
});
