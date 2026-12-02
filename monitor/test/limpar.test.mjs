// Limpeza das observações automáticas do Smart Score (sem internet, Firestore em memória).
// Rodar: cd monitor && node --test test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { limparNota, novaNota, main } from '../limpar-observacoes.mjs';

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

test('novaNota: observação inteira de IA fica vazia; a do Lucas fica', () => {
  const vazias = [
    'Importada da Stake · 22:39',
    'Conferida na casa em 02/12 · 105 x 108',
    'Tip do MMA US · valores conferidos na Cloudbet',
    'valores conferidos na Stake · Prochazka perdeu (confirmado pela derrota do KO/decisão na Stake)',
    'tipster 14:34 (1,5%) · não conferida na casa (MyStake deslogada)',
    'Lançada em 02/12 a pedido do Lucas: feita em outra conta',
    'Stake: retorno R$99,92',
    'resolvida na Stake: green, pagou R$99,92',
    'Betrebels #5698484270 · placar 0 x 4',
    'bilhete Melbet nº 91106581605 · green informado pelo Lucas',
    'corrigida para dupla conforme MyStake #312881933 (12:29); perna Man United faltas perdeu',
    'cartões 2 x 4 (Sportradar) · Smart Score marcou green por engano',
    'Importada do Smart Score · 14:30 · conferida na Stake (odd 2,55, R$ 75)',
  ];
  for (const s of vazias) assert.equal(novaNota(s), '', s);
  const ficam = ['escadinha', 'antony anulado', 'falta AJ Auxerre - Brestois, domingo', 'jogos do brasileirao', 'bingo',
    'Lakers perdiam por 7 no intervalo', 'tip arriscada', 'conferir depois'];
  for (const s of ficam) assert.equal(novaNota(s), s, s);
  assert.equal(novaNota('minha nota · Importada do Smart Score · 08:15'), 'minha nota');
});

test('prévia não grava; -Aplicar grava só notes e updatedAt e guarda o backup', async () => {
  const bets = new Map([
    ['a', { id: 'a', date: '2026-11-20', notes: 'Importada do Smart Score · 14:30', stake: 50, updatedAt: 1 }],
    ['b', { id: 'b', date: '2026-11-21', notes: 'minha nota · Importada do Smart Score · 08:15', stake: 50, updatedAt: 1 }],
    ['c', { id: 'c', date: '2026-11-22', notes: 'minha nota', stake: 50, updatedAt: 1 }],
    ['d', { id: 'd', date: '2026-11-23', stake: 50, updatedAt: 1 }],
    ['e', { id: 'e', date: '2026-11-24', notes: 'Importada da Stake · 22:39', stake: 50, updatedAt: 1 }],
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
  assert.match(logs.join('\n'), /5 fichas lidas; 3 com observação automática/);
  assert.match(logs.join('\n'), /"Importada do Smart Score · #"  →  \(vazia\)/);
  assert.match(logs.join('\n'), /Ficam 2 observações[^]*"minha nota"/);

  assert.equal(await main(['--aplicar'], {}, { store, log: () => {} }), 1, 'sem backup não grava');
  assert.equal(bets.get('a').updatedAt, 1);

  const backupFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'limpar-')), 'backup.json');
  assert.equal(await main(['--aplicar'], {}, { store, log: () => {}, backupFile, now: 99 }), 0);
  assert.deepEqual([...bets.values()].map((b) => b.notes), ['', 'minha nota', 'minha nota', undefined, '']);
  assert.deepEqual([...bets.values()].map((b) => b.updatedAt), [99, 99, 1, 1, 99], 'só as fichas limpas mudam');
  assert.equal(bets.get('a').stake, 50);
  assert.deepEqual(JSON.parse(fs.readFileSync(backupFile, 'utf8')),
    { a: 'Importada do Smart Score · 14:30', b: 'minha nota · Importada do Smart Score · 08:15', e: 'Importada da Stake · 22:39' });
});
