// Central no Cloudflare (docs/monitor.md, "Central no Cloudflare: bot, agendamentos e conector").
//
// Um Worker no plano grátis que faz tudo o que não depende do PC do Lucas:
//   POST /telegram          webhook do bot (comandos e botões), só com o cabeçalho secreto do Telegram
//   agendamentos            coletor parado, relatório semanal de saldo, resumo do dia (desligado) — agenda.mjs
//   POST /admin/ligar       liga o webhook neste Worker e o menu de comandos ({ modo: 'teste' | 'producao' })
//   POST /admin/desligar    tira o webhook (volta atrás: o bot do PC pode escutar de novo)
//   POST /admin/estado      situação do webhook, do login e da configuração (sem segredos)
//   POST /admin/rodar       roda um agendamento agora ({ tarefa: 'parado' | 'semanal' | 'resumo' }), para testar
// As rotas /admin/* exigem o cabeçalho x-central-chave = TELEGRAM_WEBHOOK_SECRET (o instalar-central.ps1 guarda essa
// chave no Gerenciador de Credenciais do PC). Reservado para a próxima etapa: o conector do Claude (/mcp), que vai
// usar o mesmo login (firebase.mjs, abrirFirestore).
//
// Segredos (wrangler secret put, nunca no repositório): TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID, TELEGRAM_WEBHOOK_SECRET,
// FIREBASE_REFRESH_TOKEN. KV: CENTRAL (kv.mjs).
import { makeTelegram, TelegramError, describeTelegram } from '../../monitor/formato.mjs';
import { makeRates } from '../../monitor/comum.mjs';
import { abrirFirestore, descrever } from './firebase.mjs';
import { makeKV, lerConfig, gravarConfig } from './kv.mjs';
import { tratarUpdate, COMANDOS, TECLADO } from './comandos.mjs';
import { AGENDA, rodarTarefa, descreverTarefa } from './agenda.mjs';

// O Telegram reenvia o que não recebeu 200; a mesma atualização duas vezes não é respondida duas vezes.
const vistos = new Set();

export async function criarContexto(env, deps = {}, { prefixo = '' } = {}) {
  const contador = { n: 0 }; // pedidos para fora nesta execução (o plano grátis permite 50)
  const base = deps.fetch || ((...a) => fetch(...a));
  const fetchFn = (...a) => { contador.n++; return base(...a); };
  const now = deps.now || (() => Date.now());
  const kv = deps.kv || makeKV(env.CENTRAL);
  const config = await lerConfig(kv);
  const tg = deps.telegram || makeTelegram({ token: env.TELEGRAM_BOT_TOKEN, chatId: env.TELEGRAM_CHAT_ID, fetchFn });
  let store = null;
  const ctx = {
    env, kv, tg, contador, fetchFn, now, config,
    get modo() { return ctx.config.modo === 'producao' ? 'producao' : 'teste'; },
    chatId: String(env.TELEGRAM_CHAT_ID || ''),
    rate: makeRates(fetchFn),
    log: deps.log || ((t) => console.log(t)),
    async store() { return store || (store = await (deps.abrirStore ? deps.abrirStore() : abrirFirestore(env, { fetchFn, now }))); },
    enviar: (html, extra = {}) => tg.send(prefixo + html, extra),
  };
  return ctx;
}

// Comparação sem vazar pelo tempo quantos caracteres batem.
export function igual(a, b) {
  const x = new TextEncoder().encode(String(a || '')), y = new TextEncoder().encode(String(b || ''));
  let d = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) d |= (x[i] || 0) ^ (y[i] || 0);
  return d === 0 && x.length > 0;
}

const json = (obj, status = 200) => new Response(JSON.stringify(obj, null, 2), { status, headers: { 'content-type': 'application/json; charset=utf-8' } });
const prefixoTeste = (config) => (config.modo === 'producao' ? '' : '🧪 <i>Teste da Central</i>\n');

async function admin(rota, request, env, deps) {
  const ctx = await criarContexto(env, deps);
  const corpo = await request.json().catch(() => ({}));
  const origem = new URL(request.url).origin;
  if (rota === 'ligar') {
    const modo = corpo.modo === 'producao' ? 'producao' : 'teste';
    const me = await ctx.tg.api('getMe');
    // Logo depois de trocar o segredo do bot, o Cloudflare ainda pode atender com o token anterior por alguns segundos:
    // ligar assim poria o webhook no bot errado. O instalador diz qual bot espera e tenta de novo (409).
    const esperado = String(corpo.bot || '').replace(/^@/, '').toLowerCase();
    if (esperado && String(me.username || '').toLowerCase() !== esperado) {
      return json({ ok: false, erro: `a Central ainda está com o bot @${me.username}; tentando de novo`, esperando: true }, 409);
    }
    await ctx.tg.api('setWebhook', {
      url: origem + '/telegram', secret_token: env.TELEGRAM_WEBHOOK_SECRET, allowed_updates: ['message', 'callback_query'],
      drop_pending_updates: true, max_connections: 5,
    });
    ctx.config = await gravarConfig(ctx.kv, { modo });
    let login = 'ok';
    try { await abrirFirestore(env, { fetchFn: ctx.fetchFn }); } catch (e) { login = descrever(e); }
    // Bot que o Lucas ainda não abriu (nunca tocou em Começar): o Telegram responde 400 "chat not found" ao menu e à
    // mensagem. O webhook já está ligado; ao tocar em Começar, o /start põe o menu e responde (comandos.mjs).
    const semChat = (e) => (e instanceof TelegramError && (e.status === 400 || e.status === 403)
      ? 'abra o bot no Telegram e toque em Começar (/start)' : describeTelegram(e));
    let chat = 'ok';
    try {
      await ctx.tg.api('setMyCommands', { commands: COMANDOS, scope: { type: 'chat', chat_id: env.TELEGRAM_CHAT_ID } });
      await ctx.enviar(`🟢 <b>Central no Cloudflare ligada</b> (${modo === 'producao' ? 'produção' : 'modo de teste'})\n` +
        'Mande /historico, /abertas ou /saldo. Respondo mesmo com o PC desligado.' + (login === 'ok' ? '' : `\n⚠️ Login do app: ${login}.`), { reply_markup: TECLADO });
    } catch (e) { chat = semChat(e); }
    return json({ ok: true, bot: '@' + me.username, modo, webhook: origem + '/telegram', login, chat });
  }
  if (rota === 'desligar') {
    await ctx.tg.api('deleteWebhook', { drop_pending_updates: false });
    return json({ ok: true, webhook: 'desligado' });
  }
  if (rota === 'estado') {
    const info = await ctx.tg.api('getWebhookInfo');
    let login = 'ok';
    try { await abrirFirestore(env, { fetchFn: ctx.fetchFn }); } catch (e) { login = descrever(e); }
    return json({
      ok: true, config: ctx.config, login,
      webhook: { url: info.url || '(nenhum)', pendentes: info.pending_update_count || 0, ultimoErro: info.last_error_message || '',
        ultimoErroEm: info.last_error_date ? new Date(info.last_error_date * 1000).toISOString() : '' },
      agendamentos: AGENDA,
    });
  }
  if (rota === 'rodar') {
    const tarefa = String(corpo.tarefa || '');
    const ctx2 = await criarContexto(env, deps, { prefixo: prefixoTeste(ctx.config) });
    const r = await rodarTarefa(ctx2, tarefa, { manual: true });
    return json({ ok: true, tarefa, resultado: descreverTarefa(tarefa, r) });
  }
  return json({ ok: false, erro: 'rota desconhecida' }, 404);
}

export async function atender(request, env, waitUntil = (p) => p, deps = {}) {
  const url = new URL(request.url);
  if (request.method === 'GET' && url.pathname === '/') return new Response('Central de Gestão de Apostas: no ar.\n', { headers: { 'content-type': 'text/plain; charset=utf-8' } });
  if (request.method !== 'POST') return new Response('Não encontrado.\n', { status: 404 });

  if (url.pathname === '/telegram') {
    // Só o Telegram sabe o segredo do webhook (secret_token do setWebhook).
    if (!env.TELEGRAM_WEBHOOK_SECRET || !igual(request.headers.get('x-telegram-bot-api-secret-token'), env.TELEGRAM_WEBHOOK_SECRET)) {
      return new Response('Não autorizado.\n', { status: 401 });
    }
    const u = await request.json().catch(() => null);
    if (!u || u.update_id == null || vistos.has(u.update_id)) return new Response('ok');
    vistos.add(u.update_id);
    if (vistos.size > 500) vistos.delete(vistos.values().next().value);
    // Responde ao Telegram na hora e trabalha depois (até 30 s), para ele não reenviar.
    waitUntil((async () => {
      try {
        const ctx = await criarContexto(env, deps);
        await tratarUpdate(ctx, u);
      } catch (e) {
        console.log('Resposta não enviada: ' + (e instanceof TelegramError ? describeTelegram(e) : descrever(e)) + '.');
      }
    })());
    return new Response('ok');
  }

  const m = /^\/admin\/(ligar|desligar|estado|rodar)$/.exec(url.pathname);
  if (m) {
    if (!env.TELEGRAM_WEBHOOK_SECRET || !igual(request.headers.get('x-central-chave'), env.TELEGRAM_WEBHOOK_SECRET)) {
      return json({ ok: false, erro: 'não autorizado' }, 401);
    }
    try {
      return await admin(m[1], request, env, deps);
    } catch (e) {
      return json({ ok: false, erro: e instanceof TelegramError ? describeTelegram(e) : descrever(e) }, 500);
    }
  }
  return new Response('Não encontrado.\n', { status: 404 });
}

export async function agendado(cron, env, deps = {}) {
  const tarefa = AGENDA[cron];
  if (!tarefa) return null;
  const kv = deps.kv || makeKV(env.CENTRAL);
  const config = await lerConfig(kv);
  const ctx = await criarContexto(env, Object.assign({ kv }, deps), { prefixo: prefixoTeste(config) });
  try {
    const r = await rodarTarefa(ctx, tarefa);
    ctx.log(`Agendamento: ${descreverTarefa(tarefa, r)}.`);
    return r;
  } catch (e) {
    ctx.log(`Agendamento (${tarefa}) falhou: ${e instanceof TelegramError ? describeTelegram(e) : descrever(e)}.`);
    // O coletor parado é o aviso que mais importa: se a Central não conseguiu ler o app, avisa (uma vez por dia).
    if (tarefa === 'parado') {
      const chave = 'falha-parado:' + new Date(ctx.now()).toISOString().slice(0, 10);
      if (!(await kv.get(chave))) {
        try { await ctx.enviar(`⚠️ A Central não conseguiu conferir os coletores: ${descrever(e)}.`); await kv.put(chave, 1, 2 * 864e2); } catch (x) { /* sem Telegram */ }
      }
    }
    return null;
  }
}

export default {
  async fetch(request, env, ctx) { return atender(request, env, (p) => ctx.waitUntil(p)); },
  async scheduled(event, env, ctx) { ctx.waitUntil(agendado(event.cron, env)); },
};
