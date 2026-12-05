// Bot do Telegram no PC: comandos /historico e /abertas (docs/monitor.md, "Histórico pelo Telegram").
//
// Fica ligado enquanto o Lucas está logado no Windows (tarefa "GestaoApostas - Bot do Telegram", criada pelo
// robo/instalar-bot.ps1) e escuta o bot por getUpdates ("long polling": a conexão fica aberta até chegar mensagem;
// não precisa de servidor nem de porta aberta no PC). Com o PC desligado, ninguém responde.
//
// /historico → botões Hoje, Semana (últimos 7 dias, igual à Análise do app), 30 dias, Tudo e Em aberto. Cada toque manda
// o resumo do período: apostas, lucro em R$ e u, ROI, acerto, em aberto, fichas para conferir e o detalhe por casa.
// /abertas (ou o botão "Em aberto", pedido do Lucas, 4/dez/2026) → as apostas pendentes por casa (jogo, mercado, odd e
// unidades apostadas) e o total em jogo.
//
// Só responde ao chat guardado no Gerenciador de Credenciais (o do Lucas); qualquer outra pessoa é ignorada em silêncio.
// Só LÊ o Firestore (login do app). O registro bot.log só tem contagens e o período pedido, nunca valores.
// Guarda uma cópia das fichas no PC (fichas-bot.json, copia.mjs): depois do primeiro "Tudo", cada pedido só busca o que
// mudou desde o anterior, em vez de reler o histórico (cota grátis de leituras do Firestore, 4/dez/2026).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { localDate, shiftDate } from './comum.mjs';
import { signIn, openRestStore } from './firestore-rest.mjs';
import { makeTelegram, TelegramError, describeTelegram, esc, num, brl, brlS, uS, uA, plural, makeBanks, cut, jogo, linhaMercado } from './avisos.mjs';
import { describe as descreverComum } from './cloudbet.mjs';
import { makeLog, segredosDoCofre, pastaBase } from './stake.mjs';
import { comCopia } from './copia.mjs';

const MAX_ATRASO_S = 5 * 60; // comando mandado com o PC desligado: passou disso, não responde (chegaria fora de hora)
const ESPERA_S = 50; // getUpdates segura a conexão até 50 s

export const PERIODOS = { hoje: 'Hoje', semana: 'Semana', '30d': '30 dias', tudo: 'Tudo' };
export const TECLADO = {
  inline_keyboard: [
    [{ text: 'Hoje', callback_data: 'hist:hoje' }, { text: 'Semana', callback_data: 'hist:semana' }],
    [{ text: '30 dias', callback_data: 'hist:30d' }, { text: 'Tudo', callback_data: 'hist:tudo' }],
    [{ text: 'Em aberto', callback_data: 'abertas' }],
  ],
};
export const COMANDOS = [
  { command: 'historico', description: 'Resumo das apostas por período' },
  { command: 'abertas', description: 'Apostas em aberto e o total em jogo' },
];
const MAX_MSG = 3900; // o Telegram aceita até 4096 caracteres por mensagem
const MAX_PARTES = 5; // /abertas com muitas apostas vai em várias mensagens, no máximo 5

const dm = (iso) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;
const dma = (iso) => `${dm(iso)}/${iso.slice(0, 4)}`;
const pct = (v) => (v > 0.04 ? '+' : v < -0.04 ? '-' : '') + num(Math.abs(v), 1) + '%';

// Datas no fuso de Brasília, como no app (periodRange da Análise). Tudo = sem limite.
export function periodo(chave, now) {
  const hoje = localDate(now);
  if (chave === 'hoje') return { de: hoje, ate: hoje, titulo: 'Hoje', datas: dm(hoje) };
  if (chave === 'semana') { const de = shiftDate(hoje, -6); return { de, ate: hoje, titulo: 'Últimos 7 dias', datas: `${dm(de)} a ${dm(hoje)}` }; }
  if (chave === '30d') { const de = shiftDate(hoje, -29); return { de, ate: hoje, titulo: 'Últimos 30 dias', datas: `${dm(de)} a ${dm(hoje)}` }; }
  if (chave === 'tudo') return { de: null, ate: null, titulo: 'Tudo', datas: '' };
  return null;
}

/* ------------------------------------------------------------------
   Contas (mesmas regras do stats() do app: acerto = greens / (greens + reds), meio green conta como green,
   cashout e devolvida ficam fora do acerto; ROI = lucro / stake das liquidadas)
   ------------------------------------------------------------------ */
export function contas(list, banks) {
  const s = { n: list.length, green: 0, red: 0, devolvida: 0, cashout: 0, aberto: 0, abertoR: 0, abertoU: 0, stake: 0, lucro: 0, lucroU: 0, conferir: 0 };
  for (const b of list) {
    if (b.review === 'conferir') s.conferir++;
    const st = Number(b.stake) || 0;
    if (b.result === 'pendente') { s.aberto++; s.abertoR += st; s.abertoU += banks.uOf(b, st); continue; }
    const p = Number(b.profit) || 0;
    s.stake += st; s.lucro += p; s.lucroU += banks.uOf(b, p);
    if (b.result === 'win' || b.result === 'halfwin') s.green++;
    else if (b.result === 'loss' || b.result === 'halfloss') s.red++;
    else if (b.result === 'cashout') s.cashout++;
    else s.devolvida++;
  }
  s.liquidadas = s.n - s.aberto;
  s.roi = s.stake > 0 ? s.lucro / s.stake * 100 : null;
  s.acerto = s.green + s.red ? s.green / (s.green + s.red) * 100 : null;
  return s;
}

function blocoGeral(s) {
  const partes = [[s.green, 'green', 'green'], [s.red, 'red', 'red'], [s.devolvida, 'devolvida', 'devolvidas'],
    [s.cashout, 'cashout', 'cashouts'], [s.aberto, 'em aberto', 'em aberto']].filter((p) => p[0]).map(([n, a, b]) => plural(n, a, b));
  const linhas = [`${plural(s.n, 'aposta', 'apostas')}: ${partes.join(', ')}`];
  if (s.liquidadas) {
    linhas.push(`Lucro: <b>${brlS(s.lucro)}</b> (${uS(s.lucroU)})`);
    const kpi = [];
    if (s.roi != null) kpi.push(`ROI ${pct(s.roi)}`);
    if (s.acerto != null) kpi.push(`acerto ${num(s.acerto, 1)}% (${s.green}G · ${s.red}R)`);
    if (kpi.length) linhas.push(kpi.join(' · '));
  } else linhas.push('Nenhuma liquidada ainda.');
  if (s.aberto) linhas.push(`🕒 Em aberto: ${s.aberto}, ${brl(s.abertoR)} (${uA(s.abertoU)}) em jogo`);
  if (s.conferir) linhas.push(`⚠️ ${plural(s.conferir, 'ficha para conferir', 'fichas para conferir')}`);
  return linhas.join('\n');
}

function linhaCasa(nome, s) {
  const p = [plural(s.n, 'aposta', 'apostas')];
  if (s.liquidadas) p.push(`${brlS(s.lucro)} (${uS(s.lucroU)})`);
  if (s.roi != null) p.push(`ROI ${pct(s.roi)}`);
  if (s.acerto != null) p.push(`acerto ${num(s.acerto, 0)}%`);
  if (s.aberto) p.push(`${s.aberto} em aberto`);
  if (s.conferir) p.push(`${s.conferir} p/ conferir`);
  return `• <b>${esc(nome)}</b>: ${p.join(' · ')}`;
}

function porCasa(list, banks) {
  const grupos = new Map();
  for (const b of list) {
    const nome = String(b.bookie || '').trim() || 'Sem casa';
    const k = nome.toLowerCase();
    if (!grupos.has(k)) grupos.set(k, { nome, list: [] });
    grupos.get(k).list.push(b);
  }
  return [...grupos.values()].map((g) => ({ nome: g.nome, s: contas(g.list, banks) }))
    .sort((a, b) => b.s.n - a.s.n || a.nome.localeCompare(b.nome, 'pt-BR'))
    .map((g) => linhaCasa(g.nome, g.s));
}

// bets: fichas do período, sem as com deletedAt (lixeira antiga, que saiu em 5/dez/2026; por garantia). conferirTotal: fichas para conferir no app inteiro.
export function historicoMessage({ periodo: p, banksDoc, bets, conferirTotal = 0 }) {
  const banks = makeBanks(banksDoc);
  const desde = !p.de && bets.length ? bets.reduce((m, b) => (b.date && b.date < m ? b.date : m), '9999-99-99') : '';
  const datas = p.datas || (desde && desde !== '9999-99-99' ? `desde ${dma(desde)}` : '');
  const blocos = [`📊 <b>Histórico: ${esc(p.titulo)}</b>${datas ? '\n' + datas : ''}`];
  if (!bets.length) blocos.push('Nenhuma aposta nesse período.');
  const multi = banks.list.length > 1;
  for (const banca of banks.list.map((b) => b.id)) {
    const mine = bets.filter((b) => banks.bankOf(b) === banca);
    if (!mine.length) continue;
    // Cada banca tem a sua unidade: somar unidades de bancas diferentes não faria sentido.
    blocos.push((multi ? `🏦 <b>${esc(banks.name(banca))}</b>\n` : '') + blocoGeral(contas(mine, banks)));
    blocos.push('<b>Por casa</b>\n' + porCasa(mine, banks).join('\n'));
  }
  const noPeriodo = bets.filter((b) => b.review === 'conferir').length;
  if (conferirTotal > noPeriodo) {
    blocos.push(`⚠️ No app inteiro: ${plural(conferirTotal, 'ficha para conferir', 'fichas para conferir')}.`);
  }
  return cut(blocos.join('\n\n'));
}

export async function historicoTexto({ store, chave, now }) {
  const p = periodo(chave, now);
  const [banksDoc, bets, revisar] = await Promise.all([
    store.setting('banks'), p.de ? store.betsBetweenDates(p.de, p.ate) : store.allBets(), store.betsToReview(),
  ]);
  const vivas = bets.filter((b) => !b.deletedAt);
  return {
    texto: historicoMessage({ periodo: p, banksDoc, bets: vivas, conferirTotal: revisar.filter((b) => !b.deletedAt).length }),
    n: vivas.length,
  };
}

/* ------------------------------------------------------------------
   /abertas: apostas pendentes por casa e o total em jogo
   ------------------------------------------------------------------ */
// Retorno possível = stake × odd (o que volta se der green; na múltipla, a odd total).
const retorno = (b) => (Number(b.stake) || 0) * (Number(b.odd) || 0);

// Junta as partes em mensagens de até MAX_MSG caracteres, sem partir uma aposta ao meio (no máximo MAX_PARTES; o que
// sobrar vira "… e mais N"). partes = [{ texto, aposta? }]; texto '' = linha em branco entre blocos.
export function dividir(partes, max = MAX_MSG, maxPartes = MAX_PARTES) {
  const msgs = [];
  let atual = '';
  for (let i = 0; i < partes.length; i++) {
    const t = partes[i].texto;
    // Uma parte sozinha maior que a mensagem (não acontece na prática): vai cortada, sem deixar entidade HTML pela metade.
    if (!atual && t.length > max) { atual = t.slice(0, max - 20).replace(/&[a-z]*$/i, '') + '…'; continue; }
    const junto = atual ? atual + '\n' + t : t;
    // A última mensagem guarda espaço para o "e mais N".
    if (junto.length <= (msgs.length === maxPartes - 1 ? max - 80 : max)) { atual = junto; continue; }
    msgs.push(atual.replace(/\n+$/, ''));
    if (msgs.length === maxPartes) {
      const resto = partes.slice(i).filter((p) => p.aposta).length;
      if (resto) msgs[msgs.length - 1] += `\n\n… e mais ${plural(resto, 'aposta em aberto', 'apostas em aberto')}: veja no app.`;
      return msgs;
    }
    atual = t;
  }
  if (atual.trim()) msgs.push(atual.replace(/\n+$/, ''));
  return msgs;
}

// bets: fichas pendentes (sem as com deletedAt, lixeira antiga). Devolve as mensagens (uma ou mais) com a lista e o total em jogo.
export function abertasMensagens({ banksDoc, bets, now = Date.now() }) {
  const banks = makeBanks(banksDoc);
  const hoje = localDate(now), amanha = shiftDate(hoje, 1);
  const quando = (d) => (!d ? 'sem data' : d === hoje ? 'Hoje' : d === amanha ? 'Amanhã' : dm(d));
  const total = bets.reduce((s, b) => s + (Number(b.stake) || 0), 0);
  if (!bets.length) return ['🕒 <b>Em aberto</b>\nNenhuma aposta em aberto agora.'];

  const partes = [{ texto: `🕒 <b>Em aberto: ${plural(bets.length, 'aposta', 'apostas')}</b>` }];
  const multi = banks.list.length > 1;
  const bancas = banks.list.map((b) => b.id).filter((id) => bets.some((b) => banks.bankOf(b) === id));
  // Uma banca só: total em R$ e u. Várias: o total geral em R$ e cada banca com a sua unidade.
  if (multi && bancas.length > 1) partes.push({ texto: `Em jogo: <b>${brl(total)}</b> · retorno possível ${brl(bets.reduce((s, b) => s + retorno(b), 0))}` });
  for (const banca of bancas) {
    const mine = bets.filter((b) => banks.bankOf(b) === banca);
    const st = mine.reduce((s, b) => s + (Number(b.stake) || 0), 0), stU = mine.reduce((s, b) => s + banks.uOf(b, b.stake), 0);
    const rt = mine.reduce((s, b) => s + retorno(b), 0), rtU = mine.reduce((s, b) => s + banks.uOf(b, retorno(b)), 0);
    const totais = `Em jogo: <b>${brl(st)}</b> (${uA(stU)}) · retorno possível ${brl(rt)} (${uA(rtU)})`;
    if (multi && bancas.length > 1) partes.push({ texto: '' }, { texto: `🏦 <b>${esc(banks.name(banca))}</b>: ${plural(mine.length, 'aposta', 'apostas')}\n${totais}` });
    else partes.push({ texto: (multi ? `🏦 ${esc(banks.name(banca))}\n` : '') + totais });
    // Por casa: a com mais apostas primeiro; dentro dela, pela data do jogo e pela hora da aposta.
    const grupos = new Map();
    for (const b of mine) {
      const nome = String(b.bookie || '').trim() || 'Sem casa';
      const k = nome.toLowerCase();
      if (!grupos.has(k)) grupos.set(k, { nome, list: [] });
      grupos.get(k).list.push(b);
    }
    const ordem = [...grupos.values()].sort((a, b) => b.list.length - a.list.length || a.nome.localeCompare(b.nome, 'pt-BR'));
    for (const g of ordem) {
      const emJogo = g.list.reduce((s, b) => s + (Number(b.stake) || 0), 0);
      partes.push({ texto: '' }, { texto: `<b>${esc(g.nome)}</b> · ${plural(g.list.length, 'aposta', 'apostas')} · ${brl(emJogo)} em jogo` });
      g.list.sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')) || (Number(a.createdAt) || 0) - (Number(b.createdAt) || 0));
      for (const b of g.list) {
        // Em cada aposta só as unidades apostadas (pedido do Lucas, 4/dez/2026: sem stake e retorno em reais).
        partes.push({ aposta: true, texto: `• ${quando(b.date)} · ${jogo(b)}${b.review === 'conferir' ? ' ⚠️' : ''}\n` +
          `   ${linhaMercado(b)} · ${uA(banks.uOf(b, b.stake))}` });
      }
    }
  }
  if (bets.some((b) => b.review === 'conferir')) partes.push({ texto: '' }, { texto: '⚠️ = ficha com o selo "conferir" no app.' });
  return dividir(partes);
}

export async function abertasTexto({ store, now }) {
  const [banksDoc, bets] = await Promise.all([store.setting('banks'), store.openBets()]);
  const vivas = bets.filter((b) => !b.deletedAt && b.result === 'pendente');
  return { msgs: abertasMensagens({ banksDoc, bets: vivas, now }), n: vivas.length };
}

export const descrever = (e) => (e instanceof TelegramError ? describeTelegram(e) : descreverComum(e));

/* ------------------------------------------------------------------
   Respostas
   ------------------------------------------------------------------ */
// tratar(update, { velho }) devolve o que fez: 'menu', 'ajuda', 'hoje'|'semana'|'30d'|'tudo', 'abertas', 'erro', 'velha' ou 'ignorada'.
// velho = primeira leitura depois de ligar (o PC estava desligado): toque em botão fica sem resposta.
export function makeBot({ tg, chatId, abrirStore, log = () => {}, now = () => Date.now() }) {
  const meu = (id) => id != null && String(id) === String(chatId);
  const enviar = (text, extra = {}) => tg.api('sendMessage', Object.assign({
    chat_id: chatId, text, parse_mode: 'HTML', link_preview_options: { is_disabled: true },
  }, extra));

  async function historico(chave) {
    let texto, n = 0, falhou = null;
    try {
      ({ texto, n } = await historicoTexto({ store: await abrirStore(), chave, now: now() }));
    } catch (e) {
      falhou = descrever(e);
      texto = `⚠️ Não consegui ler o app agora: ${esc(falhou)}. Tente de novo daqui a pouco.`;
    }
    await enviar(texto, { reply_markup: TECLADO });
    log(falhou ? `Histórico (${PERIODOS[chave]}): não consegui ler o app (${falhou}).`
      : `Histórico enviado (${PERIODOS[chave]}, ${plural(n, 'aposta', 'apostas')}).`);
    return falhou ? 'erro' : chave;
  }

  // Apostas em aberto: uma ou mais mensagens; os botões vão na última.
  async function abertas() {
    let msgs, n = 0, falhou = null;
    try {
      ({ msgs, n } = await abertasTexto({ store: await abrirStore(), now: now() }));
    } catch (e) {
      falhou = descrever(e);
      msgs = [`⚠️ Não consegui ler o app agora: ${esc(falhou)}. Tente de novo daqui a pouco.`];
    }
    for (let i = 0; i < msgs.length; i++) await enviar(msgs[i], i === msgs.length - 1 ? { reply_markup: TECLADO } : {});
    log(falhou ? `Em aberto: não consegui ler o app (${falhou}).` : `Em aberto enviado (${plural(n, 'aposta', 'apostas')}).`);
    return falhou ? 'erro' : 'abertas';
  }

  async function tratar(u, { velho = false } = {}) {
    if (u.message) {
      const m = u.message;
      if (!m.chat || m.chat.type !== 'private' || !meu(m.chat.id) || !m.from || !meu(m.from.id)) return 'ignorada';
      if (now() / 1000 - Number(m.date || 0) > MAX_ATRASO_S) return 'velha';
      const cmd = String(m.text || '').trim().split(/\s+/)[0].toLowerCase().replace(/@\w+$/, '');
      if (cmd === '/historico' || cmd === '/histórico') {
        await enviar('📊 <b>Histórico</b>\nEscolha o período:', { reply_markup: TECLADO });
        return 'menu';
      }
      if (cmd === '/abertas') return abertas();
      if (cmd === '/start' || cmd === '/ajuda' || cmd === '/help') {
        await enviar('Mande /historico para ver o resumo das suas apostas por período, ou /abertas para as apostas em aberto e o total em jogo (só com o PC ligado).');
        return 'ajuda';
      }
      return 'ignorada';
    }
    if (u.callback_query) {
      const q = u.callback_query;
      if (!q.from || !meu(q.from.id) || !q.message || !q.message.chat || !meu(q.message.chat.id)) return 'ignorada';
      const data = String(q.data || '');
      const chave = data.startsWith('hist:') ? data.slice(5) : '';
      const ehAbertas = data === 'abertas';
      const vale = !velho && (ehAbertas || Object.prototype.hasOwnProperty.call(PERIODOS, chave));
      // Responder o toque tira o "carregando" do botão; um toque antigo pode já ter vencido no Telegram.
      try { await tg.api('answerCallbackQuery', vale ? { callback_query_id: q.id, text: ehAbertas ? 'Buscando…' : 'Calculando…' } : { callback_query_id: q.id }); } catch (e) { /* venceu */ }
      if (!vale) return 'velha';
      return ehAbertas ? abertas() : historico(chave);
    }
    return 'ignorada';
  }
  return { tratar };
}

/* ------------------------------------------------------------------
   Escuta (getUpdates em laço)
   ------------------------------------------------------------------ */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function escutar({ tg, bot, log = () => {}, parar = () => false, wait = sleep }) {
  let offset = 0, primeira = true, falha = null, n = 0;
  while (!parar()) {
    let ups;
    try {
      ups = await tg.api('getUpdates', { offset, timeout: primeira ? 0 : ESPERA_S, allowed_updates: ['message', 'callback_query'] }, (ESPERA_S + 15) * 1000);
    } catch (e) {
      const st = e instanceof TelegramError ? e.status : -1;
      // Registra só a primeira falha de uma sequência (PC dormindo, sem internet) e quando volta.
      if (!falha) { falha = { desde: Date.now() }; log(`Telegram: ${st === 409 ? 'outro programa está lendo este bot (o instalador?)' : descrever(e)}; tentando de novo.`); }
      n++;
      await wait(st === 401 || st === 404 ? 30 * 60000 : st === 409 ? 60000 : Math.min(60, 5 * n) * 1000);
      continue;
    }
    if (falha) { log('Telegram: voltou.'); falha = null; }
    n = 0;
    for (const u of Array.isArray(ups) ? ups : []) {
      offset = Math.max(offset, Number(u.update_id) + 1);
      try { await bot.tratar(u, { velho: primeira }); } catch (e) { log(`Resposta não enviada (${descrever(e)}).`); }
    }
    primeira = false;
  }
}

/* ------------------------------------------------------------------
   Trava: um bot só por PC (dois lendo o mesmo bot brigam pelo getUpdates)
   ------------------------------------------------------------------ */
const vivo = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
// Devolve a função que solta, ou null se outro bot já está rodando. Trava de antes de ligar o PC não vale.
export function travaBot(arquivo, { pidVivo = vivo, boot = Date.now() - os.uptime() * 1000 } = {}) {
  for (let i = 0; i < 2; i++) {
    try {
      fs.writeFileSync(arquivo, JSON.stringify({ pid: process.pid, desde: Date.now() }), { flag: 'wx' });
      return () => { try { fs.unlinkSync(arquivo); } catch (e) { /* já saiu */ } };
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      let d = null;
      try { d = JSON.parse(fs.readFileSync(arquivo, 'utf8')); } catch (x) { /* pela metade */ }
      if (d && Number(d.desde) > boot && pidVivo(Number(d.pid))) return null;
      try { fs.unlinkSync(arquivo); } catch (x) { /* outro tirou */ }
    }
  }
  return null;
}

/* ------------------------------------------------------------------
   Programa
   ------------------------------------------------------------------ */
export async function main(env = process.env, deps = {}) {
  const base = pastaBase(env);
  const log = deps.log || makeLog(path.join(base, 'bot.log'));
  let s;
  try { s = deps.segredos || (env.TELEGRAM_BOT_TOKEN ? env : segredosDoCofre(env)); } catch (e) { log('Não consegui ler as chaves guardadas neste PC.'); return 1; }
  if (!s.TELEGRAM_BOT_TOKEN || !s.TELEGRAM_CHAT_ID) { log('Telegram não está ligado neste PC: rode o instalar-bot.ps1.'); return 1; }
  if (!s.FIREBASE_EMAIL || !s.FIREBASE_PASSWORD) { log('Login do app não guardado neste PC: rode o instalar-bot.ps1.'); return 1; }
  const soltar = travaBot(path.join(base, 'bot.trava'), deps.trava);
  if (!soltar) return 0; // a tarefa tenta de 5 em 5 min; já ligado, não faz nada
  process.on('exit', soltar);
  try {
    const tg = deps.telegram || makeTelegram({ token: s.TELEGRAM_BOT_TOKEN, chatId: s.TELEGRAM_CHAT_ID, fetchFn: deps.fetch });
    // O comando aparece no menu "/" só na conversa do Lucas.
    try { await tg.api('setMyCommands', { commands: COMANDOS, scope: { type: 'chat', chat_id: s.TELEGRAM_CHAT_ID } }); } catch (e) { /* tenta na próxima vez */ }
    const abrirFirestore = deps.abrirStore || (async () => openRestStore(await signIn({ email: s.FIREBASE_EMAIL, password: s.FIREBASE_PASSWORD, fetchFn: deps.fetch })));
    // Cópia das fichas no PC (copia.mjs): depois do primeiro "Tudo", cada pedido busca só o que mudou (cota de leituras).
    const arquivoCopia = path.join(base, 'fichas-bot.json');
    const abrirStore = async () => comCopia(await abrirFirestore(), arquivoCopia, { now: deps.now }).store;
    const bot = makeBot({ tg, chatId: s.TELEGRAM_CHAT_ID, abrirStore, log, now: deps.now });
    log('Bot ligado: esperando /historico e /abertas.');
    await escutar({ tg, bot, log, parar: deps.parar, wait: deps.wait });
    return 0;
  } finally {
    soltar();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then((code) => process.exit(code), (e) => {
    makeLog(path.join(pastaBase(), 'bot.log'))('Parou: ' + descrever(e) + '.');
    process.exit(1);
  });
}
