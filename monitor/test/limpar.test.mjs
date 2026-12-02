// Limpeza das observações automáticas do Smart Score (sem internet, Firestore em memória).
// Rodar: cd monitor && node --test test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { limparNota, main } from '../limpar-observacoes.mjs';

test('limparNota: tira só os textos automáticos do Smart Score', () => {
  const casos = [
    ['Importada do Smart Score · 14:30', ''],
    ['Importada do Smart Score · 9:05 · resultado conferido no Smart Score', ''],
    ['Importada do Smart Score · 14:30 resultado conferido no Smart Score', ''],
    ['resultado conferido no Smart Score', ''],
    ['importada do smart score', ''],
    ['Importada do Smart Score · 14:30.', ''],
    ['entrada ao vivo · Importada do Smart Score · 14:30', 'entrada ao vivo'],
    ['Importada do Smart Score · 14:30\nodd caiu; entrou tarde', 'odd caiu; entrou tarde'],
    ['odd caiu - resultado conferido no Smart Score', 'odd caiu'],
    ['minha nota · 12:30', 'minha nota · 12:30'],
    ['', ''],
  ];
  for (const [antes, depois] of casos) assert.equal(limparNota(antes), depois, antes);
});

test('prévia não grava; -Aplicar grava só notes e updatedAt e guarda o backup', async () => {
  const bets = new Map([
    ['a', { id: 'a', date: '2026-11-20', notes: 'Importada do Smart Score · 14:30', stake: 50, updatedAt: 1 }],
    ['b', { id: 'b', date: '2026-11-21', notes: 'minha nota · Importada do Smart Score · 08:15', stake: 50, updatedAt: 1 }],
    ['c', { id: 'c', date: '2026-11-22', notes: 'minha nota', stake: 50, updatedAt: 1 }],
    ['d', { id: 'd', date: '2026-11-23', stake: 50, updatedAt: 1 }],
  ]);
  const ops = [];
  const store = {
    async betsBetweenDates() { return [...bets.values()].map((b) => structuredClone(b)); },
    update(id, f) { ops.push(() => Object.assign(bets.get(id), f)); },
    async commit() { ops.splice(0).forEach((fn) => fn()); },
  };
  const logs = [];
  assert.equal(await main([], {}, { store, log: (m) => logs.push(m) }), 0);
  assert.equal(bets.get('a').notes, 'Importada do Smart Score · 14:30', 'prévia não grava');
  assert.match(logs.join('\n'), /4 fichas lidas; 2 com observação automática/);
  assert.match(logs.join('\n'), /"Importada do Smart Score · HH:MM"  →  \(vazia\)/);

  assert.equal(await main(['--aplicar'], {}, { store, log: () => {} }), 1, 'sem backup não grava');
  assert.equal(bets.get('a').updatedAt, 1);

  const backupFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'limpar-')), 'backup.json');
  assert.equal(await main(['--aplicar'], {}, { store, log: () => {}, backupFile, now: 99 }), 0);
  assert.deepEqual([bets.get('a').notes, bets.get('b').notes, bets.get('c').notes, bets.get('d').notes], ['', 'minha nota', 'minha nota', undefined]);
  assert.deepEqual([bets.get('a').updatedAt, bets.get('b').updatedAt, bets.get('c').updatedAt], [99, 99, 1], 'só as fichas limpas mudam');
  assert.equal(bets.get('a').stake, 50);
  assert.deepEqual(JSON.parse(fs.readFileSync(backupFile, 'utf8')), { a: 'Importada do Smart Score · 14:30', b: 'minha nota · Importada do Smart Score · 08:15' });
});
