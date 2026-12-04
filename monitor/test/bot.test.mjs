// Testes do bot do /historico (bot.mjs) sem internet: Telegram e Firestore simulados.
// Rodar: cd monitor && node --test test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  periodo, contas, historicoMessage, historicoTexto, makeBot, escutar, travaBot, main, TECLADO, COMANDOS, abertasMensagens, dividir,
} from '../bot.mjs';
import { makeBanks } from '../avisos.mjs';
import { FirestoreRestError } from '../firestore-rest.mjs';

const NOW = Date.parse('2026-12-03T15:00:00Z'); // 12h de quinta-feira, 3/12, em Brasília
const CHAT = '123456';
const BANKS = { list: [{ id: 'b1', name: 'Principal', amount: 1000, units: 100 }], active: 'b1' }; // unidade = R$ 10

const bet = (o) => Object.assign({ date: '2026-12-03', bookie: 'Stake', stake: 50, odd: 2, result: 'pendente', profit: 0, bankId: 'b1', createdAt: NOW - 3600e3 }, o);
const BETS = [
  bet({ id: 'a', result: 'win', profit: 50 }),
  bet({ id: 'b', result: 'loss', profit: -50, bookie: 'Cloudbet' }),
  bet({ id: 'c', result: 'halfwin', profit: 25 }),
  bet({ id: 'd', result: 'void', profit: 0, bookie: 'Cloudbet' }),
  bet({ id: 'e', result: 'pendente', stake: 30, review: 'conferir' }),
  bet({ id: 'f', date: '2026-11-28', result: 'loss', profit: -20, stake: 20 }),
  bet({ id: 'g', date: '2026-11-10', result: 'cashout', profit: 10, stake: 40, bookie: 'Duel' }),
  bet({ id: 'h', date: '2026-01-05', result: 'win', profit: 100, stake: 100, bookie: 'Pinnacle' }),
  bet({ id: 'x', result: 'win', profit: 999, deletedAt: NOW - 1000 }), // lixeira: fica fora
  bet({ id: 'y', date: '2026-11-30', result: 'pendente', review: 'conferir', deletedAt: NOW - 1000 }),
];

// Firestore em memória: só leitura; qualquer gravação falha o teste.
function memStore(bets = BETS, settings = { banks: BANKS }) {
  const all = () => bets.map((b) => structuredClone(b));
  const proibido = () => { throw new Error('o bot não pode gravar'); };
  return {
    async setting(name) { return settings[name] || null; },
    async betsBetweenDates(a, z) { return all().filter((b) => b.date >= a && b.date <= z); },
    async allBets() { return all(); },
    async openBets() { return all().filter((b) => b.result === 'pendente'); },
    async betsToReview() { return all().filter((b) => b.review === 'conferir'); },
    create: proibido, update: proibido, saveState: proibido, commit: proibido,
  };
}

// Telegram falso: guarda as chamadas; "respostas" alimenta o getUpdates.
function fakeTg(respostas = []) {
  const t = {
    calls: [],
    async api(method, body) {
      t.calls.push({ method, body });
      if (method === 'getUpdates') {
        const r = respostas.shift();
        if (r instanceof Error) throw r;
        return r || [];
      }
      return { message_id: t.calls.length };
    },
  };
  t.sent = () => t.calls.filter((c) => c.method === 'sendMessage').map((c) => c.body);
  return t;
}
const msg = (text, o = {}) => ({ update_id: 1, message: Object.assign({ message_id: 9, date: NOW / 1000 - 10, text, chat: { id: Number(CHAT), type: 'private' }, from: { id: Number(CHAT) } }, o) });
const toque = (data, o = {}) => ({ update_id: 2, callback_query: Object.assign({ id: 'q1', data, from: { id: Number(CHAT) }, message: { message_id: 5, chat: { id: Number(CHAT) } } }, o) });

test('períodos no fuso de Brasília, iguais à Análise do app', () => {
  assert.deepEqual(periodo('hoje', NOW), { de: '2026-12-03', ate: '2026-12-03', titulo: 'Hoje', datas: '03/12' });
  assert.equal(periodo('semana', NOW).de, '2026-11-27');
  assert.equal(periodo('30d', NOW).de, '2026-11-04');
  assert.equal(periodo('tudo', NOW).de, null);
  // 1h de 4/12 em UTC ainda é 3/12 em Brasília
  assert.equal(periodo('hoje', Date.parse('2026-12-04T01:00:00Z')).de, '2026-12-03');
  assert.equal(periodo('xyz', NOW), null);
});

test('contas seguem o stats() do app (acerto sem devolvida e cashout, ROI só das liquidadas)', () => {
  const banks = makeBanks(BANKS);
  const s = contas(BETS.filter((b) => !b.deletedAt && b.date === '2026-12-03'), banks);
  assert.equal(s.n, 5);
  assert.equal(s.green, 2); // win + halfwin
  assert.equal(s.red, 1);
  assert.equal(s.devolvida, 1);
  assert.equal(s.aberto, 1);
  assert.equal(s.abertoR, 30);
  assert.equal(s.abertoU, 3);
  assert.equal(s.lucro, 25);
  assert.equal(s.lucroU, 2.5);
  assert.equal(s.stake, 200);
  assert.equal(s.roi, 12.5);
  assert.ok(Math.abs(s.acerto - 200 / 3) < 1e-9);
  assert.equal(s.conferir, 1);
});

test('mensagem do dia: totais, em aberto, conferir e detalhe por casa', async () => {
  const { texto, n } = await historicoTexto({ store: memStore(), chave: 'hoje', now: NOW });
  assert.equal(n, 5);
  assert.match(texto, /Histórico: Hoje<\/b>\n03\/12/);
  assert.match(texto, /5 apostas: 2 green, 1 red, 1 devolvida, 1 em aberto/);
  assert.match(texto, /Lucro: <b>\+R\$ 25,00<\/b> \(\+2,50u\)/);
  assert.match(texto, /ROI \+12,5% · acerto 66,7% \(2G · 1R\)/);
  assert.match(texto, /Em aberto: 1, R\$ 30,00 \(3,00u\) em jogo/);
  assert.match(texto, /1 ficha para conferir/);
  assert.match(texto, /• <b>Stake<\/b>: 3 apostas · \+R\$ 75,00 \(\+7,50u\) · ROI \+75,0% · acerto 100% · 1 em aberto · 1 p\/ conferir/);
  assert.match(texto, /• <b>Cloudbet<\/b>: 2 apostas · -R\$ 50,00 \(-5,00u\) · ROI -50,0% · acerto 0%/);
  assert.doesNotMatch(texto, /999/); // lixeira fora
  assert.doesNotMatch(texto, /No app inteiro/); // a única para conferir fora da lixeira é de hoje
});

test('Tudo: desde a primeira ficha; casa sem nome; conferir de fora do período aparece no rodapé', async () => {
  const bets = [...BETS, bet({ id: 'z', date: '2026-10-01', bookie: '', result: 'pendente', review: 'conferir' })];
  const tudo = (await historicoTexto({ store: memStore(bets), chave: 'tudo', now: NOW })).texto;
  assert.match(tudo, /Histórico: Tudo<\/b>\ndesde 05\/01\/2026/);
  assert.match(tudo, /• <b>Sem casa<\/b>: 1 aposta · 1 em aberto · 1 p\/ conferir/);
  assert.match(tudo, /• <b>Pinnacle<\/b>/);
  const hoje = (await historicoTexto({ store: memStore(bets), chave: 'hoje', now: NOW })).texto;
  assert.match(hoje, /No app inteiro: 2 fichas para conferir/);
  const semana = (await historicoTexto({ store: memStore(bets), chave: 'semana', now: NOW })).texto;
  assert.match(semana, /6 apostas/); // 5 de hoje + 1 de 28/11
  assert.doesNotMatch(semana, /Duel/);
});

test('período vazio e várias bancas (cada uma com a sua unidade)', () => {
  const vazio = historicoMessage({ periodo: periodo('hoje', NOW), banksDoc: BANKS, bets: [] });
  assert.match(vazio, /Nenhuma aposta nesse período/);
  const banksDoc = { list: [BANKS.list[0], { id: 'b2', name: 'Teste', amount: 100, units: 100 }] }; // unidade R$ 1
  const t = historicoMessage({ periodo: periodo('hoje', NOW), banksDoc, bets: [bet({ id: '1', result: 'win', profit: 10 }), bet({ id: '2', bankId: 'b2', result: 'win', profit: 10 })] });
  assert.match(t, /🏦 <b>Principal<\/b>\n1 aposta: 1 green\nLucro: <b>\+R\$ 10,00<\/b> \(\+1,00u\)/);
  assert.match(t, /🏦 <b>Teste<\/b>\n1 aposta: 1 green\nLucro: <b>\+R\$ 10,00<\/b> \(\+10,00u\)/);
});

test('nome de casa com HTML é escapado e a mensagem respeita o limite do Telegram', () => {
  const muitas = Array.from({ length: 120 }, (_, i) => bet({ id: 'm' + i, bookie: `Casa <${i}> & cia com um nome bem comprido`, result: 'win', profit: 1 }));
  const t = historicoMessage({ periodo: periodo('tudo', NOW), banksDoc: BANKS, bets: muitas });
  assert.ok(t.length <= 4096);
  assert.match(t, /Casa &lt;0&gt; &amp; cia/);
  assert.match(t, /continua no app/);
});

test('/historico do Lucas manda os quatro botões; de outra pessoa é ignorado', async () => {
  const tg = fakeTg();
  const bot = makeBot({ tg, chatId: CHAT, abrirStore: async () => memStore(), now: () => NOW });
  assert.equal(await bot.tratar(msg('/historico')), 'menu');
  assert.equal(await bot.tratar(msg('/historico@BetinhoGDABot')), 'menu');
  assert.deepEqual(tg.sent()[0].reply_markup, TECLADO);
  assert.equal(String(tg.sent()[0].chat_id), CHAT);
  assert.deepEqual(TECLADO.inline_keyboard.flat().map((b) => b.text), ['Hoje', 'Semana', '30 dias', 'Tudo', 'Em aberto']);
  const antes = tg.calls.length;
  assert.equal(await bot.tratar(msg('/historico', { chat: { id: 999, type: 'private' }, from: { id: 999 } })), 'ignorada');
  assert.equal(await bot.tratar(msg('/historico', { chat: { id: Number(CHAT), type: 'group' } })), 'ignorada');
  assert.equal(await bot.tratar(msg('/historico', { from: { id: 999 } })), 'ignorada');
  assert.equal(await bot.tratar(toque('hist:hoje', { from: { id: 999 } })), 'ignorada');
  assert.equal(await bot.tratar(msg('oi')), 'ignorada');
  assert.equal(tg.calls.length, antes, 'nada foi mandado para estranhos');
  assert.equal(await bot.tratar(msg('/start')), 'ajuda');
});

test('toque no botão responde o toque e manda o resumo com os botões de novo', async () => {
  const tg = fakeTg();
  const logs = [];
  const bot = makeBot({ tg, chatId: CHAT, abrirStore: async () => memStore(), now: () => NOW, log: (l) => logs.push(l) });
  assert.equal(await bot.tratar(toque('hist:semana')), 'semana');
  assert.deepEqual(tg.calls[0], { method: 'answerCallbackQuery', body: { callback_query_id: 'q1', text: 'Calculando…' } });
  const [m] = tg.sent();
  assert.match(m.text, /Últimos 7 dias/);
  assert.equal(m.parse_mode, 'HTML');
  assert.deepEqual(m.reply_markup, TECLADO);
  assert.deepEqual(logs, ['Histórico enviado (Semana, 6 apostas).']); // o registro não leva valores
});

test('comando antigo (PC estava desligado) e toque da primeira leitura ficam sem resumo', async () => {
  const tg = fakeTg();
  const bot = makeBot({ tg, chatId: CHAT, abrirStore: async () => memStore(), now: () => NOW });
  assert.equal(await bot.tratar(msg('/historico', { date: NOW / 1000 - 3600 })), 'velha');
  assert.equal(await bot.tratar(toque('hist:hoje'), { velho: true }), 'velha');
  assert.equal(await bot.tratar(toque('outra:coisa')), 'velha');
  assert.equal(tg.sent().length, 0);
  assert.deepEqual(tg.calls.map((c) => c.method), ['answerCallbackQuery', 'answerCallbackQuery']);
});

test('app fora do ar: avisa no Telegram sem valores e o registro diz o motivo', async () => {
  const tg = fakeTg();
  const logs = [];
  const bot = makeBot({ tg, chatId: CHAT, abrirStore: async () => { throw new FirestoreRestError(0); }, now: () => NOW, log: (l) => logs.push(l) });
  assert.equal(await bot.tratar(toque('hist:tudo')), 'erro');
  assert.match(tg.sent()[0].text, /Não consegui ler o app agora: o Firestore não respondeu/);
  assert.match(logs[0], /^Histórico \(Tudo\): não consegui ler o app/);
});

// Apostas em aberto (/abertas): Stake hoje e amanhã (uma para conferir), 1win dia 10, uma da lixeira e uma liquidada.
const ABERTAS = [
  bet({ id: 'p1', teams: 'Flamengo x Palmeiras', market: 'Resultado final: Flamengo', odd: 2.1, stake: 50 }),
  bet({ id: 'p2', teams: 'Grêmio x Inter', market: '', odd: 1.5, stake: 20, date: '2026-12-04', review: 'conferir' }),
  bet({ id: 'p3', bookie: '1win', teams: 'Lakers <x> Celtics', market: 'Vencedor', odd: 1.8, stake: 30, date: '2026-12-10' }),
  bet({ id: 'p4', teams: 'Apagada x Lixeira', deletedAt: NOW - 1000 }),
  bet({ id: 'p5', teams: 'Já x Liquidada', result: 'win', profit: 50 }),
];

test('/abertas: pendentes fora da lixeira, por casa, com jogo, mercado, odd, unidades apostadas e o total em jogo', async () => {
  const tg = fakeTg();
  const logs = [];
  const bot = makeBot({ tg, chatId: CHAT, abrirStore: async () => memStore(ABERTAS), now: () => NOW, log: (l) => logs.push(l) });
  assert.equal(await bot.tratar(msg('/abertas')), 'abertas');
  const [m] = tg.sent();
  assert.equal(m.text, [
    '🕒 <b>Em aberto: 3 apostas</b>',
    'Em jogo: <b>R$ 100,00</b> (10,00u) · retorno possível R$ 189,00 (18,90u)',
    '',
    '<b>Stake</b> · 2 apostas · R$ 70,00 em jogo',
    '• Hoje · Flamengo x Palmeiras',
    '   Resultado final: Flamengo @ 2,10 · 5,00u',
    '• Amanhã · Grêmio x Inter ⚠️',
    '   Odd 1,50 · 2,00u',
    '',
    '<b>1win</b> · 1 aposta · R$ 30,00 em jogo',
    '• 10/12 · Lakers &lt;x&gt; Celtics',
    '   Vencedor @ 1,80 · 3,00u',
    '',
    '⚠️ = ficha com o selo "conferir" no app.',
  ].join('\n'));
  assert.equal(m.parse_mode, 'HTML');
  assert.deepEqual(m.reply_markup, TECLADO);
  assert.deepEqual(logs, ['Em aberto enviado (3 apostas).'], 'o registro não leva valores');

  // O botão "Em aberto" (embaixo do /historico) faz o mesmo; de outra pessoa é ignorado.
  assert.equal(await bot.tratar(toque('abertas')), 'abertas');
  assert.deepEqual(tg.calls.find((c) => c.method === 'answerCallbackQuery').body, { callback_query_id: 'q1', text: 'Buscando…' });
  assert.equal(tg.sent().length, 2);
  assert.equal(await bot.tratar(msg('/abertas', { from: { id: 999 } })), 'ignorada');
  assert.equal(await bot.tratar(toque('abertas', { from: { id: 999 } })), 'ignorada');
  assert.equal(await bot.tratar(toque('abertas'), { velho: true }), 'velha');
  assert.equal(tg.sent().length, 2);
  assert.ok(COMANDOS.some((c) => c.command === 'abertas'), 'aparece no menu "/" da conversa');
});

test('/abertas: nenhuma em aberto, várias bancas e lista grande em várias mensagens (botões só na última)', async () => {
  assert.deepEqual(abertasMensagens({ banksDoc: BANKS, bets: [], now: NOW }), ['🕒 <b>Em aberto</b>\nNenhuma aposta em aberto agora.']);

  const banksDoc = { list: [BANKS.list[0], { id: 'b2', name: 'Teste', amount: 100, units: 100 }] }; // unidade R$ 1 na Teste
  const [t] = abertasMensagens({ banksDoc, now: NOW, bets: [bet({ id: '1', teams: 'A x B' }), bet({ id: '2', bankId: 'b2', teams: 'C x D' })] });
  assert.match(t, /^🕒 <b>Em aberto: 2 apostas<\/b>\nEm jogo: <b>R\$ 100,00<\/b> · retorno possível R\$ 200,00\n\n🏦 <b>Principal<\/b>: 1 aposta\nEm jogo: <b>R\$ 50,00<\/b> \(5,00u\)/);
  assert.match(t, /🏦 <b>Teste<\/b>: 1 aposta\nEm jogo: <b>R\$ 50,00<\/b> \(50,00u\)/);

  const muitas = Array.from({ length: 60 }, (_, i) => bet({ id: 'm' + i, teams: `Time ${i} x Rival ${i}`, market: 'Mercado bem comprido '.repeat(4) + i }));
  const msgs = abertasMensagens({ banksDoc: BANKS, bets: muitas, now: NOW });
  assert.ok(msgs.length > 1 && msgs.length <= 5);
  assert.ok(msgs.every((x) => x.length <= 4096));
  assert.equal(msgs.join('\n').match(/^• /gm).length, 60, 'nenhuma aposta perdida nem cortada ao meio');
  assert.ok(msgs.every((x) => !/• [^\n]*$/.test(x)), 'cada aposta sai com as duas linhas juntas');

  // Mais do que cabe em 5 mensagens: "e mais N" no fim.
  const partes = Array.from({ length: 200 }, (_, i) => ({ aposta: true, texto: `• aposta ${i} ` + 'x'.repeat(100) }));
  const cortadas = dividir(partes);
  assert.equal(cortadas.length, 5);
  assert.ok(cortadas.every((x) => x.length <= 4096));
  const mostradas = cortadas.join('\n').match(/^• /gm).length;
  assert.match(cortadas[4], new RegExp(`e mais ${200 - mostradas} apostas em aberto: veja no app\\.$`));

  // Pelo bot: várias mensagens, os botões só na última.
  const tg = fakeTg();
  const bot = makeBot({ tg, chatId: CHAT, abrirStore: async () => memStore(muitas), now: () => NOW });
  assert.equal(await bot.tratar(msg('/abertas')), 'abertas');
  const enviadas = tg.sent();
  assert.equal(enviadas.length, msgs.length);
  assert.ok(enviadas.slice(0, -1).every((x) => !x.reply_markup));
  assert.deepEqual(enviadas.at(-1).reply_markup, TECLADO);
});

test('/abertas com o app fora do ar: avisa sem valores', async () => {
  const tg = fakeTg();
  const logs = [];
  const bot = makeBot({ tg, chatId: CHAT, abrirStore: async () => { throw new FirestoreRestError(0); }, now: () => NOW, log: (l) => logs.push(l) });
  assert.equal(await bot.tratar(msg('/abertas')), 'erro');
  assert.match(tg.sent()[0].text, /Não consegui ler o app agora/);
  assert.match(logs[0], /^Em aberto: não consegui ler o app/);
});

test('escuta: segue o offset, trata a primeira leitura como antiga e espera quando o Telegram falha', async () => {
  const { TelegramError } = await import('../avisos.mjs');
  const tg = fakeTg([
    [Object.assign(toque('hist:hoje'), { update_id: 10 })], // estava na fila quando o PC ligou
    new TelegramError(0),
    new TelegramError(0),
    [Object.assign(msg('/historico'), { update_id: 11 }), Object.assign(toque('hist:hoje'), { update_id: 12 })],
  ]);
  const bot = makeBot({ tg, chatId: CHAT, abrirStore: async () => memStore(), now: () => NOW });
  const esperas = [], logs = [];
  let voltas = 0;
  await escutar({ tg, bot, log: (l) => logs.push(l), wait: async (ms) => { esperas.push(ms); }, parar: () => voltas++ >= 4 });
  const gets = tg.calls.filter((c) => c.method === 'getUpdates').map((c) => c.body);
  assert.deepEqual(gets.map((g) => [g.offset, g.timeout]), [[0, 0], [11, 50], [11, 50], [11, 50]]);
  assert.deepEqual(gets[0].allowed_updates, ['message', 'callback_query']);
  assert.deepEqual(esperas, [5000, 10000]);
  assert.deepEqual(logs, ['Telegram: o Telegram não respondeu; tentando de novo.', 'Telegram: voltou.']); // um aviso por sequência
  assert.equal(tg.sent().length, 2); // menu + resumo; o toque antigo ficou sem resumo
});

test('trava: um bot por PC; trava de antes de ligar o PC ou de processo morto não vale', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-'));
  const arq = path.join(dir, 'bot.trava');
  const soltar = travaBot(arq);
  assert.ok(soltar);
  assert.equal(travaBot(arq), null);
  soltar();
  fs.writeFileSync(arq, JSON.stringify({ pid: process.pid, desde: 1000 }));
  assert.ok(travaBot(arq, { boot: 5000 })); // de antes do boot
  fs.writeFileSync(arq, JSON.stringify({ pid: 999999, desde: Date.now() }));
  const s2 = travaBot(arq, { pidVivo: () => false });
  assert.ok(s2);
  s2();
  assert.equal(fs.existsSync(arq), false);
});

test('programa: sem Telegram ou login não liga; ligado, cadastra o comando só no chat do Lucas', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-'));
  const logs = [];
  const log = (l) => logs.push(l);
  assert.equal(await main({ MONITOR_PASTA: dir }, { log, segredos: {} }), 1);
  assert.match(logs.pop(), /Telegram não está ligado/);
  assert.equal(await main({ MONITOR_PASTA: dir }, { log, segredos: { TELEGRAM_BOT_TOKEN: 't', TELEGRAM_CHAT_ID: CHAT } }), 1);
  assert.match(logs.pop(), /Login do app/);

  const tg = fakeTg([[msg('/historico')]]);
  let voltas = 0;
  const code = await main({ MONITOR_PASTA: dir }, {
    log, telegram: tg, abrirStore: async () => memStore(), now: () => NOW, wait: async () => {}, parar: () => voltas++ >= 1,
    segredos: { TELEGRAM_BOT_TOKEN: 't', TELEGRAM_CHAT_ID: CHAT, FIREBASE_EMAIL: 'e', FIREBASE_PASSWORD: 'p' },
  });
  assert.equal(code, 0);
  assert.deepEqual(tg.calls[0], { method: 'setMyCommands', body: { commands: COMANDOS, scope: { type: 'chat', chat_id: CHAT } } });
  assert.equal(tg.sent().length, 1);
  assert.deepEqual(logs, ['Bot ligado: esperando /historico e /abertas.']);
  assert.equal(fs.existsSync(path.join(dir, 'bot.trava')), false, 'soltou a trava');
});
