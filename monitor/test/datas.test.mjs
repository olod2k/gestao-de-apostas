// Datas (pedido do Lucas, dez/2026): a ficha nova de um coletor leva a data do jogo (na múltipla, a do último jogo; sem
// data do jogo, a da aposta); o casamento aceita a data da aposta ou a do jogo; os limites (stop do dia/semana) contam
// pela hora da aposta (createdAt). Também a correção das fichas antigas (corrigir-datas.mjs), que só grava quando o
// Lucas confirma, e o aviso de "coletor parado", que não vale para as casas da extensão. Sem internet.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runCollector, msDe, diaDoLimite, dataDaFicha, localDate, idFixo } from '../comum.mjs';
import { limitAlerts, makeBanks } from '../avisos.mjs';
import { collectors, stopped, EXTENSAO } from '../resumo.mjs';
import { main as corrigir } from '../corrigir-datas.mjs';
import { arquivoDatas, lerDatasJogos, guardarDatasJogos } from '../datas.mjs';
import { datasDosJogos as datasCloudbet } from '../cloudbet.mjs';

function memStore({ bets = [], settings = null, state = {} } = {}) {
  const db = { bets: new Map(bets.map((b) => [b.id, structuredClone(b)])), balances: new Map(), state: structuredClone(state), settings: structuredClone(settings) };
  const ops = [];
  const s = {
    db, writes: 0,
    async monitorSettings() { return structuredClone(db.settings); },
    async setting() { return null; },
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

const ACC = { id: 'st1', house: 'Stake', name: 'Stake principal', bankId: 'b1', currency: 'BRL', collector: 'extensao' };
const APOSTA = Date.parse('2026-11-22T14:00:00Z'); // 11h de Brasília, domingo 22/11
const JOGO = Date.parse('2026-11-24T23:30:00Z'); // 20h30 de terça 24/11
const real = async (cur) => (cur === 'BRL' ? 1 : null);
const aposta = (o = {}) => Object.assign({ extId: 's-1', placedAt: APOSTA, eventAt: JOGO, event: 'Flamengo x Palmeiras', market: 'Resultado final: Flamengo',
  sport: 'Futebol', odd: 2, currency: 'BRL', stake: 50, payout: 0, status: 'pendente' }, o);
const doLucas = (o = {}) => Object.assign({ id: 'f_1', date: '2026-11-22', bookie: 'Stake', team1: 'Flamengo', team2: 'Palmeiras', teams: 'Flamengo x Palmeiras',
  market: 'Flamengo', odd: 2, stake: 50, result: 'pendente', profit: 0, createdAt: APOSTA, notes: '' }, o);
const rodar = (st, bets, extra = {}) => runCollector(Object.assign({ key: 'stake:st1', account: ACC, bets, store: st, rate: real, source: 'extensao',
  duvida: 'mais-parecida', now: APOSTA + 3 * 86400e3 }, extra));

test('horas das casas: segundos, milissegundos ou texto; dia dos limites e data da ficha', () => {
  assert.equal(msDe(1795356000), 1795356000000);
  assert.equal(msDe('1795356000000'), 1795356000000);
  assert.equal(msDe('2026-11-24T23:30:00Z'), JOGO);
  for (const v of [0, null, undefined, '', 'amanhã', 12345]) assert.equal(msDe(v), 0, String(v));
  assert.equal(dataDaFicha({ placedAt: APOSTA, eventAt: JOGO }), '2026-11-24');
  assert.equal(dataDaFicha({ placedAt: APOSTA }), '2026-11-22', 'sem data do jogo: a da aposta');
  assert.equal(dataDaFicha({ placedAt: APOSTA, eventAt: Date.parse('2026-11-25T02:00:00Z') }), '2026-11-24', 'fuso de Brasília');
  // limites: o menor entre a data da ficha e o dia da aposta
  assert.equal(diaDoLimite({ date: '2026-11-24', createdAt: APOSTA }), '2026-11-22', 'ficha do coletor com o jogo depois');
  assert.equal(diaDoLimite({ date: '2026-11-20', createdAt: APOSTA }), '2026-11-20', 'ficha feita depois (à mão ou importada) fica com a data dela');
  assert.equal(diaDoLimite({ date: '2026-11-20' }), '2026-11-20');
  assert.equal(diaDoLimite({ createdAt: APOSTA }), '2026-11-22');
});

test('ficha nova do coletor: data do jogo, createdAt = hora da aposta; data guardada para a correção das antigas', async () => {
  const st = memStore();
  const n = await rodar(st, [aposta()]);
  assert.equal(n.novas, 1);
  const f = st.db.bets.get('ext-stake-s-1');
  assert.equal(f.date, '2026-11-24');
  assert.equal(f.createdAt, APOSTA);
  assert.deepEqual(n.datasJogo, { 'ext-stake-s-1': '2026-11-24' });
  // sem a hora do jogo: data da aposta
  const st2 = memStore();
  await rodar(st2, [aposta({ eventAt: undefined })]);
  assert.equal(st2.db.bets.get('ext-stake-s-1').date, '2026-11-22');
});

test('casamento: a ficha do Lucas pode estar com a data da aposta ou com a do jogo', async () => {
  for (const date of ['2026-11-22', '2026-11-24']) {
    const st = memStore({ bets: [doLucas({ date })] });
    const n = await rodar(st, [aposta()]);
    assert.equal(n.casadas, 1, date);
    assert.equal(st.db.bets.size, 1, 'sem duplicar');
    assert.equal(st.db.bets.get('f_1').date, date, 'a data que o Lucas escreveu fica');
    assert.equal(st.db.bets.get('f_1').extId, 's-1');
    assert.deepEqual(n.datasJogo, {}, 'ficha do Lucas não entra na correção');
  }
  // longe das duas datas: não casa
  const st = memStore({ bets: [doLucas({ date: '2026-11-27' })] });
  const n = await rodar(st, [aposta()]);
  assert.equal(n.casadas, 0);
  assert.equal(n.novas, 1);
});

test('data do jogo que chega depois (Weiss sem o detalhe): a ficha muda para a data do jogo, se o Lucas não mexeu', async () => {
  const st = memStore();
  await rodar(st, [aposta({ eventAt: undefined, dataDepois: true }), aposta({ extId: 's-2', eventAt: undefined, dataDepois: true, event: 'Bahia x Vitória' })]);
  assert.equal(st.db.bets.get('ext-stake-s-1').date, '2026-11-22');
  assert.deepEqual(st.db.state['stake:st1'].faltaData, { 's-1': 1, 's-2': 1 });
  // o Lucas mudou a data de uma delas à mão
  st.db.bets.get('ext-stake-s-2').date = '2026-11-23';
  const n = await rodar(st, [aposta(), aposta({ extId: 's-2', event: 'Bahia x Vitória' })]);
  assert.equal(n.datas, 1);
  assert.equal(st.db.bets.get('ext-stake-s-1').date, '2026-11-24');
  assert.equal(st.db.bets.get('ext-stake-s-2').date, '2026-11-23', 'a data que o Lucas escreveu fica');
  assert.equal(st.db.state['stake:st1'].faltaData, undefined, 'nada mais esperando');
  // leitura seguinte: nada muda
  assert.equal((await rodar(st, [aposta()])).datas, 0);
});

test('limites (stop do dia): contam pela hora da aposta, não pela data do jogo', () => {
  const banks = makeBanks({ list: [{ id: 'b1', name: 'Principal', amount: 1000, units: 100 }], active: 'b1' }); // unidade R$ 10
  const DIA = '2026-11-30';
  const ontem = Date.parse('2026-11-29T15:00:00Z'), hoje = Date.parse('2026-11-30T15:00:00Z');
  const ficha = (o) => Object.assign({ bankId: 'b1', result: 'loss', stake: 30, odd: 2 }, o);
  const reds = [
    ficha({ id: 'a', date: DIA, createdAt: ontem, profit: -30 }), // feita ontem para o jogo de hoje: conta para ontem
    ficha({ id: 'b', date: '2026-12-02', createdAt: hoje, profit: -55, stake: 55 }), // feita hoje, jogo depois: conta hoje
  ];
  const r = limitAlerts({ eventos: [{ tipo: 'liquidada', conferir: false, ficha: reds[1] }], limits: { stopDay: 5, stopWeek: 0, maxStake: 0 }, banks, weekBets: reds, today: DIA });
  assert.deepEqual(r.linhas, ['🛑 Stop-loss do dia atingido: 5,50u de 5,00u perdidos.']);
  const s = limitAlerts({ eventos: [{ tipo: 'liquidada', conferir: false, ficha: reds[1] }], limits: { stopDay: 6, stopWeek: 0, maxStake: 0 }, banks, weekBets: reds, today: DIA });
  assert.deepEqual(s.linhas, [], 'a de ontem não soma');
});

test('coletor parado: casas da extensão nunca contam (só são lidas quando o Lucas pede)', () => {
  const now = Date.parse('2026-12-03T12:00:00Z'), velho = now - 40 * 3600e3;
  const accounts = [
    { id: 's', house: 'Stake', name: 'Stake principal', collector: 'robo' }, // conta antiga da fase 4, com coletor "robo"
    { id: 'c', house: 'Cloudbet', name: 'Cloudbet principal', collector: 'api' },
    { id: 'm', house: 'Melbet', name: 'Melbet principal', collector: 'extensao' },
  ];
  const state = { 'stake:s': { at: velho }, 'cloudbet:c': { at: velho }, 'melbet:m': { at: velho } };
  assert.deepEqual(stopped(collectors(accounts, state), now).map((c) => c.acc.id), ['c']);
  for (const c of ['stake', 'duel', 'weiss', 'betrebels', 'melbet', 'mystake', 'marathonbet']) assert.ok(EXTENSAO.has(c), c);
});

test('datas-jogos.json: junta as datas novas, só de fichas de coletor; arquivo estragado não para nada', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'datas-'));
  const arq = arquivoDatas(dir);
  assert.deepEqual(lerDatasJogos(arq), {});
  assert.equal(guardarDatasJogos(arq, { 'ext-stake-1': '2026-11-24', f_1: '2026-11-24', 'ext-duel-2': 'amanhã' }), 1);
  assert.equal(guardarDatasJogos(arq, { 'ext-stake-1': '2026-11-24' }), 0, 'igual: não regrava');
  assert.equal(guardarDatasJogos(arq, { 'ext-stake-1': '2026-11-25', 'ext-duel-2': '2026-11-26' }), 2);
  assert.deepEqual(lerDatasJogos(arq), { 'ext-stake-1': '2026-11-25', 'ext-duel-2': '2026-11-26' });
  fs.writeFileSync(arq, '{estragado');
  assert.deepEqual(lerDatasJogos(arq), {});
});

test('Cloudbet: datas dos jogos de todo o histórico, pelo feed de cada jogo (uma consulta por jogo)', async () => {
  const consultas = [];
  const client = {
    async bets() { return { items: [
      { betId: 'b1', selection: { eventId: 77, marketUrl: 'soccer.match_odds/home' } },
      { betId: 'b2', selection: { eventId: 77, marketUrl: 'soccer.total_goals/over?total=2.5' } },
      { betId: 'b3', selection: { eventId: 88, marketUrl: 'soccer.match_odds/away' } },
      { betId: 'b4', betType: 'CASHOUT', selection: { eventId: 99 } },
    ], hasNext: false }; },
    async betsByIds() { return { items: [] }; },
    async event(id) { consultas.push(id); return id === '77' ? { home: { name: 'A' }, away: { name: 'B' }, startTime: '2026-11-24T23:30:00Z' } : { name: 'Sem hora' }; },
  };
  assert.deepEqual(await datasCloudbet(client, 'Cloudbet'), { [idFixo('Cloudbet', 'b1')]: '2026-11-24', [idFixo('Cloudbet', 'b2')]: '2026-11-24' });
  assert.deepEqual(consultas, ['77', '88']);
});

test('correção das fichas antigas: a prévia só mostra; com --aplicar guarda backup e muda só date e updatedAt', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'corrigir-'));
  const arquivo = arquivoDatas(dir);
  guardarDatasJogos(arquivo, { 'ext-stake-sport-1': '2026-11-24', 'ext-duel-2': '2026-11-20', 'ext-weiss-3': '2026-11-25', 'ext-melbet-4': '2026-12-05' });
  const ficha = (id, o) => Object.assign({ id, date: '2026-11-20', bookie: 'Stake', teams: 'Flamengo x Palmeiras', result: 'win', notes: 'minha', createdAt: APOSTA, updatedAt: 1 }, o);
  const st = memStore({ settings: { accounts: [] }, bets: [
    ficha('ext-stake-sport-1'),
    ficha('ext-duel-2', { bookie: 'Duel' }), // data já certa
    ficha('ext-weiss-3', { bookie: 'Weiss', deletedAt: 5 }), // na lixeira: fica
    ficha('ext-melbet-4', { bookie: 'Melbet', teams: 'Bahia x Vitória', date: '2026-12-02', result: 'pendente' }),
    ficha('f_1'), // do Lucas: nunca
  ] });
  const log = [];
  assert.equal(await corrigir([], {}, { store: st, arquivo, log: (m) => log.push(m) }), 0);
  assert.deepEqual(log, [
    '3 fichas de coletor com a data do jogo conhecida; 2 mudariam de data.',
    '  Stake · Flamengo x Palmeiras · 20/11/2026 → 24/11/2026',
    '  Melbet · Bahia x Vitória · 02/12/2026 → 05/12/2026 (em aberto)',
    'Prévia: nada foi gravado.',
  ]);
  assert.equal(st.writes, 0, 'a prévia não grava nada');

  const backup = path.join(dir, 'backup.json');
  const log2 = [];
  assert.equal(await corrigir(['--aplicar'], {}, { store: st, arquivo, backupFile: backup, now: 99, log: (m) => log2.push(m) }), 0);
  assert.deepEqual(JSON.parse(fs.readFileSync(backup, 'utf8')), { 'ext-stake-sport-1': '2026-11-20', 'ext-melbet-4': '2026-12-02' });
  const s1 = st.db.bets.get('ext-stake-sport-1');
  assert.deepEqual([s1.date, s1.updatedAt, s1.createdAt, s1.notes, s1.result], ['2026-11-24', 99, APOSTA, 'minha', 'win'], 'só date e updatedAt');
  assert.equal(st.db.bets.get('ext-melbet-4').date, '2026-12-05');
  assert.equal(st.db.bets.get('ext-weiss-3').date, '2026-11-20');
  assert.equal(st.db.bets.get('f_1').date, '2026-11-20');
  assert.match(log2.at(-1), /^2 datas corrigidas\. Backup das antigas: /);
  // de novo: nada a corrigir
  const log3 = [];
  await corrigir(['--aplicar'], {}, { store: st, arquivo, backupFile: backup, log: (m) => log3.push(m) });
  assert.equal(log3.at(-1), 'Nada a corrigir.');
  // sem arquivo de backup não grava
  const st2 = memStore({ settings: { accounts: [] }, bets: [ficha('ext-stake-sport-1')] });
  assert.equal(await corrigir(['--aplicar'], {}, { store: st2, arquivo, log: () => {} }), 1);
  assert.equal(st2.writes, 0);
  assert.equal(localDate(APOSTA), '2026-11-22');
});
