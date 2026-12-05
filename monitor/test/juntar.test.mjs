// Sem lixeira (5/dez/2026): juntar fichas duplicadas só com o OK do Lucas, excluindo de vez a que sai, e a limpeza
// única da lixeira antiga. Firestore em memória.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { main as juntar, lerPares, planejar, estadoNovo } from '../juntar-duplicadas.mjs';
import { main as esvaziar } from '../esvaziar-lixeira.mjs';
import { runCollector } from '../comum.mjs';

function memStore({ bets = [], state = {}, tomb = [] } = {}) {
  const db = { bets: new Map(bets.map((b) => [b.id, structuredClone(b)])), tomb: new Map(tomb.map((id) => [id, 1])), state: structuredClone(state) };
  const ops = [];
  const s = {
    db, reads: 0, consultas: [],
    async state() { s.reads++; return structuredClone(db.state); },
    async getBets(ids) { s.reads += ids.length; const m = new Map(); ids.forEach((id) => db.bets.has(id) && m.set(id, structuredClone(db.bets.get(id)))); return m; },
    async trashedBets() { s.consultas.push('trashedBets'); return [...db.bets.values()].filter((b) => b.deletedAt > 0).map((b) => structuredClone(b)); },
    async allBets() { throw new Error('não pode ler o histórico inteiro'); },
    async findByExtIds(ext) { return [...db.bets.values()].filter((b) => ext.includes(b.extId)).map((b) => structuredClone(b)); },
    async betsBetweenDates(a, z) { return [...db.bets.values()].filter((b) => b.date >= a && b.date <= z).map((b) => structuredClone(b)); },
    async tombstoned(ids) { return new Set(ids.filter((id) => db.tomb.has(id))); },
    async balance() { return null; },
    create(bet) { ops.push(() => db.bets.set(bet.id, structuredClone(bet))); },
    update(id, f, remove = []) {
      ops.push(() => {
        if (!db.bets.has(id)) throw new Error('NOT_FOUND');
        const d = Object.assign(db.bets.get(id), structuredClone(f));
        remove.forEach((k) => delete d[k]);
      });
    },
    deleteBet(id, { tombstone = true, now = Date.now() } = {}) {
      ops.push(() => { db.bets.delete(id); if (tombstone) db.tomb.set(id, now); });
    },
    setBalance() {},
    saveState(key, value) { ops.push(() => { db.state[key] = structuredClone(value); }); },
    async commit() { ops.splice(0).forEach((fn) => fn()); },
  };
  return s;
}

const NOW = Date.parse('2026-12-05T15:00:00Z');
const ficha = (o) => Object.assign({ date: '2026-12-02', bookie: 'Stake', team1: 'Barcelona', team2: 'Atlético', teams: 'Barcelona x Atlético', market: 'Resultado final: Barcelona',
  sport: 'Futebol', kind: 'simples', tipster: 'Eu', notes: 'minha nota', bankId: 'principal', result: 'pendente', stake: 50, odd: 1.35, profit: 0, createdAt: 1, updatedAt: 1, source: 'manual' }, o);
// A do Lucas (sem extId, pendente) e a que o coletor criou com "conferir" (boost: odd 1,62, green).
const LUCAS = ficha({ id: 'cs_lucas' });
const COLETOR = ficha({ id: 'ext-stake-sport-704238030', extId: 'sport-704238030', account: 'Stake principal', source: 'extensao', result: 'win', odd: 1.62, stake: 50.004,
  profit: 31, orig: { currency: 'BRL', stake: 50.004, payout: 81.01, rate: 1 }, review: 'conferir', notes: '' });
const COPIA = ficha({ id: 'cs_copia', notes: '' });
const STATE = { 'stake:acc-1': { at: 5, full: true, seen: { 'sport-704238030': 'win', 'sport-9': 'loss' }, conc: { saldo: 1 } }, 'duel:acc-2': { at: 5, seen: { x: 'win' } } };

test('lerPares: --apagar e --manter na mesma ordem, com vírgulas', () => {
  assert.deepEqual(lerPares(['--apagar', 'a,b', '--manter', 'x', '--manter', 'y']), [{ apagar: 'a', manter: 'x' }, { apagar: 'b', manter: 'y' }]);
  assert.equal(lerPares(['--apagar', 'a,b', '--manter', 'x']), null, 'quantidades diferentes');
  assert.equal(lerPares([]), null);
});

test('prévia: mostra o que faria e não grava nada', async () => {
  const st = memStore({ bets: [LUCAS, COLETOR], state: STATE });
  const out = [];
  const code = await juntar(['--apagar', COLETOR.id, '--manter', LUCAS.id], {}, { store: st, log: (s) => out.push(s), now: NOW });
  assert.equal(code, 0);
  const texto = out.join('\n');
  assert.match(texto, /sai \(excluída de vez\): ext-stake-sport-704238030/);
  assert.match(texto, /recebe da casa: ligação sport-704238030, conta "Stake principal", stake R\$ 50,00, odd 1,62, resultado green/);
  assert.match(texto, /stake:acc-1 passa a apontar/);
  assert.match(texto, /nada foi gravado/);
  assert.equal(st.db.bets.size, 2);
  assert.equal(st.db.tomb.size, 0);
  assert.equal(st.db.bets.get(LUCAS.id).extId, undefined);
});

test('--aplicar: a do Lucas recebe o que veio da casa, a do coletor é excluída de vez e o estado aponta para a que ficou', async () => {
  const st = memStore({ bets: [LUCAS, COLETOR], state: STATE });
  const code = await juntar(['--apagar', COLETOR.id, '--manter', LUCAS.id, '--aplicar'], {}, { store: st, log: () => {}, now: NOW });
  assert.equal(code, 0);
  assert.equal(st.db.bets.has(COLETOR.id), false, 'excluída de vez (sem deletedAt, sem lixeira)');
  assert.equal(st.db.tomb.get(COLETOR.id), NOW, 'registro de exclusão para os aparelhos');
  const m = st.db.bets.get(LUCAS.id);
  assert.equal(m.extId, 'sport-704238030');
  assert.equal(m.account, 'Stake principal');
  assert.equal(m.result, 'win');
  assert.equal(m.odd, 1.62);
  assert.equal(m.stake, 50.004, 'stake exata da casa');
  assert.equal(m.profit, 31);
  assert.equal(m.review, undefined, 'conferida ao aprovar');
  assert.equal(m.notes, 'minha nota', 'observação do Lucas intocada');
  assert.equal(m.tipster, 'Eu');
  assert.equal(m.source, 'manual');
  assert.equal(m.updatedAt, NOW);
  assert.equal(m.deletedAt, undefined);
  assert.equal(st.db.state['stake:acc-1'].seen['sport-704238030'], 'win|cs_lucas');
  assert.equal(st.db.state['stake:acc-1'].seen['sport-9'], 'loss', 'o resto do estado fica');
  assert.deepEqual(st.db.state['stake:acc-1'].conc, { saldo: 1 });
  assert.deepEqual(st.db.state['duel:acc-2'], STATE['duel:acc-2']);

  // A leitura seguinte atualiza a ficha que ficou e não recria a outra.
  const n = await runCollector({ key: 'stake:acc-1', account: { id: 'acc-1', house: 'Stake', name: 'Stake principal', bankId: 'principal', currency: 'BRL' },
    bets: [{ extId: 'sport-704238030', placedAt: NOW - 3 * 864e5, event: 'Barcelona x Atlético', market: 'x', odd: 1.62, currency: 'BRL', stake: 50.004, payout: 0, status: 'void' }],
    store: st, rate: async () => 1, now: NOW + 1000 });
  assert.equal(n.novas, 0);
  assert.equal(st.db.bets.has(COLETOR.id), false);
  assert.equal(st.db.bets.get(LUCAS.id).result, 'void');
});

test('casa ainda pendente e o Lucas já deu o resultado: fica o dele', () => {
  const lucas = ficha({ id: 'l', result: 'cashout', cashout: 70, profit: 20 });
  const col = ficha({ id: 'ext-stake-1', extId: '1', result: 'pendente', odd: 1.4 });
  const { pares } = planejar([{ apagar: col.id, manter: lucas.id }], new Map([[lucas.id, lucas], [col.id, col]]), NOW);
  assert.equal(pares[0].campos.result, 'cashout');
  assert.equal(pares[0].campos.profit, 20);
  assert.equal(pares[0].campos.cashout, 70, 'o cashout dele continua');
  assert.deepEqual(pares[0].remover, []);
});

test('duas cópias sem ligação: só exclui a que sai; a que fica não muda e o estado não é lido', async () => {
  const st = memStore({ bets: [LUCAS, COPIA], state: STATE });
  const code = await juntar(['--apagar', COPIA.id, '--manter', LUCAS.id, '--aplicar'], {}, { store: st, log: () => {}, now: NOW });
  assert.equal(code, 0);
  assert.equal(st.db.bets.has(COPIA.id), false);
  const m = st.db.bets.get(LUCAS.id);
  assert.equal(m.extId, undefined);
  assert.equal(m.result, 'pendente');
  assert.equal(st.reads, 2, 'só as duas fichas');
  assert.deepEqual(st.db.state, STATE);
});

test('par com problema: nada é gravado', async () => {
  const outra = ficha({ id: 'ext-stake-2', extId: '2' });
  const duel = ficha({ id: 'd1', bookie: 'Duel' });
  for (const [apagar, manter, msg] of [
    ['nao-existe', LUCAS.id, /não existe: nao-existe/],
    [LUCAS.id, LUCAS.id, /são a mesma/],
    [duel.id, LUCAS.id, /casas diferentes/],
    [COLETOR.id, outra.id, /apostas diferentes na casa/],
  ]) {
    const st = memStore({ bets: [LUCAS, COLETOR, outra, duel], state: STATE });
    const out = [];
    const code = await juntar(['--apagar', apagar, '--manter', manter, '--aplicar'], {}, { store: st, log: (s) => out.push(s), now: NOW });
    assert.equal(code, 1);
    assert.match(out.join('\n'), msg);
    assert.equal(st.db.bets.size, 4);
    assert.equal(st.db.tomb.size, 0);
  }
});

test('estadoNovo: só a aposta que apontava para a ficha que sai (pelo ID fixo ou pelo ID guardado)', () => {
  const a = { id: 'cs_x', bookie: 'Stake', extId: 'e1' };
  const state = { 'stake:1': { seen: { e1: 'win|cs_x' } }, 'stake:2': { seen: { e1: 'win|outra' } } };
  const novo = estadoNovo(state, [{ apagar: a, manter: { id: 'm' } }]);
  assert.deepEqual(Object.keys(novo), ['stake:1']);
  assert.equal(novo['stake:1'].seen.e1, 'win|m');
});

test('esvaziar a lixeira antiga: prévia só conta; --aplicar apaga de vez só as fichas com deletedAt, sem ler o histórico', async () => {
  const lixo = [ficha({ id: 't1', deletedAt: Date.parse('2026-11-20T12:00:00Z') }), ficha({ id: 'ext-stake-t2', bookie: 'Stake', deletedAt: Date.parse('2026-12-03T12:00:00Z') })];
  const st = memStore({ bets: [LUCAS, COLETOR, ...lixo] });
  const out = [];
  assert.equal(await esvaziar([], {}, { store: st, log: (s) => out.push(s) }), 0);
  assert.match(out.join('\n'), /2 ficha\(s\) na lixeira/);
  assert.match(out.join('\n'), /2026-11 1 · 2026-12 1/);
  assert.match(out.join('\n'), /1 delas foram criadas por coletor/);
  assert.equal(st.db.bets.size, 4, 'prévia não apaga');
  assert.equal(await esvaziar(['--aplicar'], {}, { store: st, log: () => {} }), 0);
  assert.deepEqual([...st.db.bets.keys()].sort(), [COLETOR.id, LUCAS.id].sort());
  assert.equal(st.db.tomb.size, 0, 'sem registro de exclusão');
  assert.deepEqual(st.consultas, ['trashedBets', 'trashedBets']);
});
