// Cópia das fichas do bot no PC (copia.mjs, 4/dez/2026): depois da primeira leitura inteira, cada pedido busca só o que
// mudou; exclusões de vez somem; a cópia é refeita depois de 7 dias; sem cópia, as consultas filtradas passam direto.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { comCopia, REFAZER_MS } from '../copia.mjs';

function fakeStore(bets) {
  const db = new Map(bets.map((b) => [b.id, b]));
  const tomb = new Map();
  const s = {
    db, tomb, chamadas: [],
    async allBets() { s.chamadas.push('allBets'); return [...db.values()]; },
    async betsBetweenDates(a, z) { s.chamadas.push('betsBetweenDates'); return [...db.values()].filter((b) => b.date >= a && b.date <= z); },
    async openBets() { s.chamadas.push('openBets'); return [...db.values()].filter((b) => b.result === 'pendente'); },
    async betsToReview() { s.chamadas.push('betsToReview'); return [...db.values()].filter((b) => b.review === 'conferir'); },
    async betsUpdatedSince(ms) { s.chamadas.push('betsUpdatedSince'); return [...db.values()].filter((b) => b.updatedAt > ms); },
    async tombstonesSince(ms) { s.chamadas.push('tombstonesSince'); return [...tomb].filter(([, t]) => t > ms).map(([id]) => id); },
    async setting() { return null; },
  };
  return s;
}
const T = Date.parse('2026-12-04T15:00:00Z');
const f = (id, o = {}) => Object.assign({ id, date: '2026-12-01', result: 'win', updatedAt: T - 86400e3 }, o);

test('cópia do bot: "Tudo" lê inteira uma vez; depois só o que mudou', async () => {
  const arquivo = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'copia-')), 'fichas-bot.json');
  const st = fakeStore([f('a'), f('b', { result: 'pendente' }), f('c', { review: 'conferir' })]);

  // Sem cópia: os botões de período usam as consultas filtradas.
  let c = comCopia(st, arquivo, { now: () => T });
  assert.equal((await c.store.openBets()).length, 1);
  assert.deepEqual(st.chamadas, ['openBets']);
  assert.equal(c.info.leitura, 'direto');

  // "Tudo" (com a consulta das fichas para conferir junto): uma leitura inteira só.
  st.chamadas.length = 0;
  c = comCopia(st, arquivo, { now: () => T });
  const [todas, revisar] = await Promise.all([c.store.allBets(), c.store.betsToReview()]);
  assert.equal(todas.length, 3);
  assert.equal(revisar.length, 1);
  assert.deepEqual(st.chamadas.filter((x) => x === 'allBets'), ['allBets']);
  assert.equal(c.info.leitura, 'inteira');
  assert.ok(fs.existsSync(arquivo));

  // Depois: muda uma, entra outra, uma é apagada de vez → só as consultas do que mudou.
  st.db.set('b', f('b', { result: 'loss', updatedAt: T + 60000 }));
  st.db.set('d', f('d', { result: 'pendente', updatedAt: T + 60000 }));
  st.db.delete('a'); st.tomb.set('a', T + 60000);
  st.chamadas.length = 0;
  c = comCopia(st, arquivo, { now: () => T + 120000 });
  const [abertas, periodo, tudo] = await Promise.all([c.store.openBets(), c.store.betsBetweenDates('2026-12-01', '2026-12-01'), c.store.allBets()]);
  assert.deepEqual(abertas.map((b) => b.id), ['d']);
  assert.deepEqual(periodo.map((b) => b.id).sort(), ['b', 'c', 'd']);
  assert.equal(tudo.length, 3);
  assert.deepEqual(st.chamadas.sort(), ['betsUpdatedSince', 'tombstonesSince'], 'nenhuma leitura do histórico inteiro');
  assert.equal(c.info.leitura, 'cópia');

  // Mudança feita num aparelho com o relógio até 10 min atrasado ainda entra.
  st.db.set('c', f('c', { review: '', updatedAt: T + 120000 - 5 * 60000 }));
  c = comCopia(st, arquivo, { now: () => T + 180000 });
  assert.equal((await c.store.betsToReview()).length, 0);

  // Uma semana depois: lê inteira de novo.
  st.chamadas.length = 0;
  c = comCopia(st, arquivo, { now: () => T + REFAZER_MS + 1 });
  await c.store.allBets();
  assert.ok(st.chamadas.includes('allBets'));
  assert.equal(c.info.leitura, 'inteira');
});
