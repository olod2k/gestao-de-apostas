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
import { signIn, openRestStore } from './firestore-rest.mjs';
import { makeTelegram, TelegramError, describeTelegram, esc, plural } from './avisos.mjs';
import { describe as descreverComum } from './cloudbet.mjs';
import { makeLog, segredosDoCofre, pastaBase } from './stake.mjs';
import { comCopia } from './copia.mjs';

const MAX_ATRASO_S = 5 * 60; // comando mandado com o PC desligado: passou disso, não responde (chegaria fora de hora)
const ESPERA_S = 50; // getUpdates segura a conexão até 50 s

// As contas e as mensagens ficam no relatorios.mjs (sem nada do Node), para a Central no Cloudflare usar as mesmas.
export { PERIODOS, TECLADO, COMANDOS, periodo, contas, historicoMessage, historicoTexto, dividir, abertasMensagens, abertasTexto } from './relatorios.mjs';
import { PERIODOS, TECLADO, COMANDOS, historicoTexto, abertasTexto } from './relatorios.mjs';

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
