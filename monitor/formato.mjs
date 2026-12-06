// Formato das mensagens (igual ao app) e acesso ao Telegram, sem nada do Node nem do Windows.
// Usado pelo PC (avisos.mjs, bot.mjs) e pela Central no Cloudflare (central/), para as contas e os textos baterem.

const API = 'https://api.telegram.org/bot';
const MAX_LEN = 3900; // o Telegram aceita até 4096 caracteres por mensagem

/* ------------------------------------------------------------------
   Telegram Bot API (gratuita): sendMessage nos avisos; os comandos usam também api() (answerCallbackQuery,
   setMyCommands, editMessageReplyMarkup e, no PC, getUpdates).
   ------------------------------------------------------------------ */
export class TelegramError extends Error {
  constructor(status) { super('Telegram HTTP ' + status); this.status = status; }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function makeTelegram({ token, chatId, fetchFn = globalThis.fetch, wait = sleep }) {
  async function call(method, body, retry = true, timeoutMs = 20000) {
    let res;
    try {
      res = await fetchFn(API + token + '/' + method, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (e) {
      throw new TelegramError(0); // a mensagem original pode trazer o endereço, com o token
    }
    let j = null;
    try { j = await res.json(); } catch (e) { /* sem corpo */ }
    if (res.status === 429 && retry) {
      await wait(Math.min(30, Number(j && j.parameters && j.parameters.retry_after) || 3) * 1000);
      return call(method, body, false, timeoutMs);
    }
    if (!res.ok || !j || !j.ok) throw new TelegramError(res.status);
    return j.result;
  }
  return {
    // extra: campos a mais do sendMessage (ex.: reply_markup com botões).
    send: (html, extra = {}) => call('sendMessage', Object.assign({ chat_id: chatId, text: html, parse_mode: 'HTML', link_preview_options: { is_disabled: true } }, extra)),
    // Qualquer método da API; timeoutMs maior para o getUpdates, que segura a conexão até chegar mensagem.
    api: (method, body = {}, timeoutMs = 20000) => call(method, body, true, timeoutMs),
  };
}

export function describeTelegram(e) {
  if (!(e instanceof TelegramError)) return (e && e.name) || 'erro desconhecido';
  if (e.status === 0) return 'o Telegram não respondeu';
  if (e.status === 401 || e.status === 404) return `o Telegram recusou o token do bot (HTTP ${e.status}): no PC, rode o instalador com -TrocarTelegram; na Central no Cloudflare, rode o instalar-central.ps1 com -TrocarBot`;
  if (e.status === 400) return 'o Telegram não achou o chat (HTTP 400): confira o número do chat (TELEGRAM_CHAT_ID)';
  if (e.status === 403) return 'o bot está bloqueado no Telegram (HTTP 403): abra a conversa com o bot e toque em Começar ou Desbloquear';
  if (e.status === 429) return 'o Telegram pediu para esperar (HTTP 429)';
  return `o Telegram respondeu HTTP ${e.status}`;
}

/* ------------------------------------------------------------------
   Formato (igual ao app: fmtBRLs, fmtU) e unidades da banca (unitValueAt)
   ------------------------------------------------------------------ */
export const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
export const num = (n, d = 2) => (Number(n) || 0).toLocaleString('pt-BR', { minimumFractionDigits: d, maximumFractionDigits: d });
const sign = (n) => (n > 0.004 ? '+' : n < -0.004 ? '-' : '');
export const brl = (n) => (n < -0.004 ? '-' : '') + 'R$ ' + num(Math.abs(n));
export const brlS = (n) => sign(n) + 'R$ ' + num(Math.abs(n));
export const uS = (n) => sign(n) + num(Math.abs(n)) + 'u';
export const uA = (n) => num(Math.abs(n)) + 'u';
export const plural = (n, um, varios) => `${n} ${n === 1 ? um : varios}`;

export const RESULTADO = {
  win: '✅ Green', loss: '❌ Red', halfwin: '✅ Meio green', halfloss: '❌ Meio red',
  void: '↩️ Devolvida', cashout: '💰 Cashout', pendente: '🕒 Em aberto',
};

// Unidade da banca em R$ no momento t (como unitValueAt no app): hist = [{until (ms), uv}] com os valores antigos.
export function unidadeEm(banca, t) {
  const h = ((banca && banca.hist) || []).find((x) => t < Number(x.until));
  if (h) return Number(h.uv) || 1;
  return (Number(banca && banca.amount) / Number(banca && banca.units)) || 1;
}

// Mesmas regras do app: banca da ficha (betBankId) e unidade que valia quando a ficha foi registrada (unitValueAt).
export function makeBanks(doc) {
  const list = doc && Array.isArray(doc.list) && doc.list.length ? doc.list : [{ id: '', name: 'Banca', amount: 0, units: 0 }];
  const byId = (id) => list.find((b) => b.id === id) || list[0];
  const bankOf = (b) => (b.bankId && list.some((x) => x.id === b.bankId) ? b.bankId : list[0].id);
  const betTime = (b) => Number(b.createdAt) || (b.date ? Date.parse(b.date + 'T12:00:00-03:00') : 0) || 0;
  return {
    list, bankOf, byId,
    name: (id) => String(byId(id).name || 'Banca'),
    unitAt: (id, t) => unidadeEm(byId(id), t),
    uOf: (b, v) => (Number(v) || 0) / unidadeEm(byId(bankOf(b)), betTime(b)),
  };
}
// Perda em unidades (como lossU no app): só fichas liquidadas; lucro não vira "perda negativa".
export const lossU = (banks, list) => Math.max(0, -list.filter((b) => b.result !== 'pendente').reduce((s, b) => s + banks.uOf(b, b.profit), 0));
// Segunda-feira da semana (como weekStartISO no app).
export const weekStart = (iso) => {
  const d = new Date(iso + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
};

export const jogo = (f) => esc(f.teams || [f.team1, f.team2].filter(Boolean).join(' x ') || 'Jogo sem nome');
export const linhaMercado = (f) => (f.market ? esc(f.market) + ' @ ' : 'Odd ') + num(f.odd);

// Valor na moeda da conta: reais como no app; dólar com "US$"; cripto com mais casas quando é menos de 1.
export function moedaS(v, cur) {
  const c = String(cur || '').toUpperCase(), x = Number(v) || 0;
  if (!c || c === 'BRL') return brl(x);
  if (c === 'USD') return (x < -0.004 ? '-' : '') + 'US$ ' + num(Math.abs(x));
  const max = Math.abs(x) > 0 && Math.abs(x) < 1 ? 6 : 2;
  return x.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: max }) + ' ' + esc(c);
}

// Botões do aviso "Saldo não bate" (conciliacao.mjs guarda o aviso em conc.aviso; quem responde é a Central no
// Cloudflare). Sobrou dinheiro: Depósito, Bônus ou Ignorar; faltou: Saque ou Ignorar. callback_data =
// sd:<ação>:<conta>:<id do aviso> (o Telegram aceita até 64 bytes; passou disso, sem botões). rotulo = nome curto da
// conta, quando vários avisos vêm na mesma mensagem (/saldo). Devolve uma linha de botões ou null.
export function botoesSaldo(accId, aviso, rotulo = '') {
  if (!aviso || !aviso.id || !accId || !Number(aviso.sobra)) return null;
  const cb = (a) => `sd:${a}:${accId}:${aviso.id}`;
  if (new TextEncoder().encode(cb('dep')).length > 64) return null;
  const pre = rotulo ? rotulo + ': ' : '';
  return Number(aviso.sobra) > 0
    ? [{ text: pre + 'Depósito', callback_data: cb('dep') }, { text: 'Bônus', callback_data: cb('bon') }, { text: 'Ignorar', callback_data: cb('ign') }]
    : [{ text: pre + 'Saque', callback_data: cb('saq') }, { text: 'Ignorar', callback_data: cb('ign') }];
}

// Corta numa quebra de linha (as tags abrem e fecham na mesma linha, então o HTML continua válido).
export function cut(text) {
  if (text.length <= MAX_LEN) return text;
  const at = text.lastIndexOf('\n', MAX_LEN - 40);
  return text.slice(0, at > 0 ? at : MAX_LEN - 40) + '\n… (continua no app)';
}

// "30/11" e "18:15" no fuso de Brasília, montados à mão (o formato do Intl muda entre versões do Node).
const PARTES = new Intl.DateTimeFormat('en-GB', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
export function dataHora(ms) {
  const p = Object.fromEntries(PARTES.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return { data: `${p.day}/${p.month}`, hora: `${p.hour}:${p.minute}` };
}
