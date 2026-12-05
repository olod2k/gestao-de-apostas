// Avisos no Telegram (fase 3 do docs/monitor.md).
//
// No PC: logo depois de cada verificação, o coletor manda UMA mensagem com o que mudou (aposta nova, green ou red,
// ficha para conferir, limite do app passado) e avisa quando para de funcionar e quando volta (openAvisos). A mensagem
// começa com o resumo da casa (pedido do Lucas, 4/dez/2026): apostas lidas, novas, liquidadas e o saldo da conta.
// No GitHub (resumo.mjs): resumo das 23h e coletor parado, com o mesmo makeTelegram() e as mesmas contas.
//
// Token do bot e chat vêm do ambiente (TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID): no PC, do Gerenciador de Credenciais
// do Windows; no GitHub, de GitHub Secrets. Os valores vão só para o chat privado do Lucas no Telegram: o log continua
// só com contagens, e nenhum erro repassa o endereço da API (que leva o token).
import fs from 'node:fs';
import { FINAL, localDate, shiftDate, diaDoLimite, normText } from './comum.mjs';

const API = 'https://api.telegram.org/bot';
const MAX_LEN = 3900; // o Telegram aceita até 4096 caracteres por mensagem
const MAX_EVENTOS = 12; // por mensagem; o resto vira "e mais N"
const MAX_FILA = 20; // mensagens guardadas no PC enquanto o Telegram não responde
const PASSAGEIRA_MS = 2 * 60 * 60 * 1000; // falha de rede só vira aviso depois de 2 h seguidas
const ATRASO_MS = 10 * 60 * 1000;

/* ------------------------------------------------------------------
   Telegram Bot API (gratuita): sendMessage nos avisos; o bot do /historico (bot.mjs) usa também api() para
   getUpdates, answerCallbackQuery e setMyCommands.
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
    send: (html) => call('sendMessage', { chat_id: chatId, text: html, parse_mode: 'HTML', link_preview_options: { is_disabled: true } }),
    // Qualquer método da API; timeoutMs maior para o getUpdates, que segura a conexão até chegar mensagem.
    api: (method, body = {}, timeoutMs = 20000) => call(method, body, true, timeoutMs),
  };
}

export function describeTelegram(e) {
  if (!(e instanceof TelegramError)) return (e && e.name) || 'erro desconhecido';
  if (e.status === 0) return 'o Telegram não respondeu';
  if (e.status === 401 || e.status === 404) return `o Telegram recusou o token do bot (HTTP ${e.status}): no PC, rode o instalador com -TrocarTelegram; no GitHub, confira o segredo TELEGRAM_BOT_TOKEN`;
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

// Mesmas regras do app: banca da ficha (betBankId) e unidade que valia quando a ficha foi registrada (unitValueAt).
export function makeBanks(doc) {
  const list = doc && Array.isArray(doc.list) && doc.list.length ? doc.list : [{ id: '', name: 'Banca', amount: 0, units: 0 }];
  const byId = (id) => list.find((b) => b.id === id) || list[0];
  const bankOf = (b) => (b.bankId && list.some((x) => x.id === b.bankId) ? b.bankId : list[0].id);
  const unitValue = (id) => { const b = byId(id); return (Number(b.amount) / Number(b.units)) || 1; };
  const unitValueAt = (id, t) => { const h = (byId(id).hist || []).find((x) => t < Number(x.until)); return h ? Number(h.uv) || 1 : unitValue(id); };
  const betTime = (b) => Number(b.createdAt) || (b.date ? Date.parse(b.date + 'T12:00:00-03:00') : 0) || 0;
  return {
    list, bankOf,
    name: (id) => String(byId(id).name || 'Banca'),
    uOf: (b, v) => (Number(v) || 0) / unitValueAt(bankOf(b), betTime(b)),
  };
}
// Perda em unidades (como lossU no app): só fichas liquidadas; lucro não vira "perda negativa".
export const lossU = (banks, list) => Math.max(0, -list.filter((b) => b.result !== 'pendente').reduce((s, b) => s + banks.uOf(b, b.profit), 0));
// Segunda-feira da semana (como weekStartISO no app).
export const weekStart = (iso) => shiftDate(iso, -((new Date(iso + 'T12:00:00Z').getUTCDay() + 6) % 7));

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

function blocoEvento(ev, banks) {
  const f = ev.ficha, u = (v) => banks.uOf(f, v);
  const res = RESULTADO[f.result] || esc(f.result);
  const linhas = [];
  if (ev.tipo === 'nova') {
    linhas.push(FINAL.has(f.result) ? `🆕 <b>Aposta nova, já liquidada: ${res}</b> ${brlS(f.profit)} (${uS(u(f.profit))})` : '🆕 <b>Aposta nova</b>');
  } else if (ev.tipo === 'liquidada') {
    linhas.push(`<b>${res}</b> ${brlS(f.profit)} (${uS(u(f.profit))})`);
  } else {
    linhas.push('🔗 <b>Aposta ligada à sua ficha</b>');
  }
  linhas.push(jogo(f), linhaMercado(f), `Stake ${brl(f.stake)} (${uA(u(f.stake))})`);
  if (ev.conferir) linhas.push('⚠️ Ficha com o selo "conferir": abra o app e confira.');
  return linhas.join('\n');
}

// Corta numa quebra de linha (as tags abrem e fecham na mesma linha, então o HTML continua válido).
export function cut(text) {
  if (text.length <= MAX_LEN) return text;
  const at = text.lastIndexOf('\n', MAX_LEN - 40);
  return text.slice(0, at > 0 ? at : MAX_LEN - 40) + '\n… (continua no app)';
}

/* ------------------------------------------------------------------
   Limites do app (settings/limits, em unidades; 0 = desligado)
   ------------------------------------------------------------------ */
// sent = monitor/state.limites ({ "dia:<banca>": data, "semana:<banca>": segunda-feira }): o "atingido" vai uma vez só.
export function limitAlerts({ eventos, limits, banks, weekBets, today, sent = {} }) {
  const L = limits || {};
  const maxStake = Number(L.maxStake) || 0, stopDay = Number(L.stopDay) || 0, stopWeek = Number(L.stopWeek) || 0;
  const linhas = [], marks = {};
  if (maxStake > 0) {
    for (const ev of eventos) {
      if (ev.tipo !== 'nova') continue;
      const su = banks.uOf(ev.ficha, ev.ficha.stake);
      if (su > maxStake + 1e-9) linhas.push(`⛔ Stake de ${uA(su)} em ${jogo(ev.ficha)} passa do seu máximo de ${uA(maxStake)}.`);
    }
  }
  if (!(stopDay > 0 || stopWeek > 0)) return { linhas, marks };
  const ws = weekStart(today);
  const live = weekBets.filter((b) => !b.deletedAt);
  const touched = [...new Set(eventos.filter((e) => e.tipo !== 'casada').map((e) => banks.bankOf(e.ficha)))];
  for (const bank of touched) {
    const mine = live.filter((b) => banks.bankOf(b) === bank);
    const novaHoje = eventos.some((e) => e.tipo === 'nova' && diaDoLimite(e.ficha) === today && banks.bankOf(e.ficha) === bank);
    const onde = banks.list.length > 1 ? ` na banca ${esc(banks.name(bank))}` : '';
    const check = (limit, used, key, period, label) => {
      if (!(limit > 0) || used < limit) return;
      if (sent[key] !== period) {
        linhas.push(`🛑 Stop-loss ${label} atingido${onde}: ${uA(used)} de ${uA(limit)} perdidos.`);
        marks[key] = period;
      } else if (novaHoje) {
        linhas.push(`🛑 Entrou aposta nova com o stop-loss ${label} já atingido${onde} (${uA(used)} de ${uA(limit)}).`);
      }
    };
    // Limites pela hora da aposta (a ficha do coletor leva a data do jogo).
    check(stopDay, lossU(banks, mine.filter((b) => diaDoLimite(b) === today)), 'dia:' + bank, today, 'do dia');
    check(stopWeek, lossU(banks, mine.filter((b) => diaDoLimite(b) >= ws && diaDoLimite(b) <= today)), 'semana:' + bank, ws, 'da semana');
  }
  return { linhas, marks };
}

// Lucro de hoje por banca, depois de um green ou red.
function hojeLinhas({ eventos, banks, weekBets, today }) {
  if (!eventos.some((e) => e.tipo !== 'casada' && FINAL.has(e.ficha.result))) return [];
  const out = [];
  for (const bank of new Set(eventos.map((e) => banks.bankOf(e.ficha)))) {
    const list = weekBets.filter((b) => !b.deletedAt && b.date === today && banks.bankOf(b) === bank);
    const done = list.filter((b) => b.result !== 'pendente');
    if (!done.length) continue;
    const p = done.reduce((s, b) => s + (Number(b.profit) || 0), 0), pu = done.reduce((s, b) => s + banks.uOf(b, b.profit), 0);
    const open = list.length - done.length;
    const onde = banks.list.length > 1 ? ` (${esc(banks.name(bank))})` : '';
    out.push(`📅 Hoje${onde}: ${brlS(p)} (${uS(pu)}) em ${plural(done.length, 'aposta liquidada', 'apostas liquidadas')}${open ? `, ${open} em aberto` : ''}.`);
  }
  return out;
}

// Fichas que ganharam resultado nesta leitura: as que a casa liquidou agora e as novas que já vieram liquidadas.
export const liquidadasDe = (eventos = []) => eventos.filter((e) => e.tipo !== 'casada' && FINAL.has(e.ficha && e.ficha.result)).length;

// Resumo da casa, no começo da mensagem de cada leitura (pedido do Lucas, 4/dez/2026):
//   📥 Stake principal
//   20 apostas lidas · 3 novas · 2 liquidadas · saldo R$ 812,50
// casa entra no título só quando o nome da conta não diz qual é a casa. saldo = texto pronto (saldoTexto).
export function resumoCasa({ conta, casa = '', lidas = 0, n = {}, saldo = '' }) {
  const nome = String(conta || casa || 'Casa');
  const titulo = casa && !normText(nome).includes(normText(casa)) ? `${casa} · ${nome}` : nome;
  const partes = [plural(Number(lidas) || 0, 'aposta lida', 'apostas lidas'), plural(n.novas || 0, 'nova', 'novas'),
    plural(liquidadasDe(n.eventos), 'liquidada', 'liquidadas')];
  if (saldo) partes.push(saldo);
  return `📥 <b>${esc(titulo)}</b>\n${partes.join(' · ')}`;
}

// Saldo da conta: o lido agora (n.balance) ou, se a casa não mostrou, o último guardado (balances/{conta}, com a hora).
// Fora de reais, também o valor em reais pela cotação de agora (rate do comum.mjs; sem cotação, só a moeda da casa).
export async function saldoTexto({ store, account = null, n = {}, rate = null, now = Date.now() }) {
  let s = n.balance || null, antigo = false;
  if (!s && account && account.id && store && typeof store.balance === 'function') {
    try { s = await store.balance(account.id); antigo = !!s; } catch (e) { s = null; }
  }
  if (!s || !Number.isFinite(Number(s.amount))) return 'saldo não lido';
  const cur = String(s.currency || account && account.currency || '').toUpperCase();
  let t = 'saldo ' + moedaS(s.amount, cur);
  if (rate && cur && cur !== 'BRL') {
    try {
      const r = await rate(cur, now - 60000);
      if (r > 0) t += ` (≈ ${brl(Number(s.amount) * r)})`;
    } catch (e) { /* sem cotação agora: fica só a moeda da casa */ }
  }
  if (antigo && Number(s.at) > 0) { const d = dataHora(Number(s.at)); t += `, lido em ${d.data} às ${d.hora}`; }
  return t;
}

// Diferença no saldo (fase 6, conciliacao.mjs): r = n.conciliacao com estado 'diferenca'; '' para os outros estados.
//   💸 Saldo não bate: sobrou +R$ 500,00 (+50,00u)
//   Saldo em 03/12 às 18:15: R$ 812,50 → agora R$ 1.312,50 (+R$ 500,00)
//   Apostas explicam +R$ 0,00 (0 apostas feitas, 0 liquidadas)
//   Foi depósito, …? Se foi depósito, registre em Banca e dados → Saldo por casa.
// Valores na moeda da casa; fora de reais, a diferença também em R$ pela cotação de agora.
export function blocoSaldo(r) {
  if (!r || r.estado !== 'diferenca') return '';
  const cur = String(r.moeda || 'BRL').toUpperCase();
  const brl = cur === 'BRL';
  const v = (x) => (Number(x) > 0 && Math.abs(Number(x)) >= 0.005 ? '+' : '') + moedaS(x, cur);
  const sobra = Number(r.sobra) || 0, sobrou = sobra > 0;
  const equivale = brl ? `(${uS(r.sobraU)})` : `(≈ ${brlS(r.sobraBRL)}, ${uS(r.sobraU)})`;
  const d = dataHora(Number(r.desde) || 0);
  const linhas = [
    `💸 <b>Saldo não bate: ${sobrou ? 'sobrou' : 'faltou'} ${v(sobra)}</b> ${equivale}`,
    `Saldo em ${d.data} às ${d.hora}: ${moedaS(r.antes, cur)} → agora ${moedaS(r.depois, cur)} (${v((Number(r.depois) || 0) - (Number(r.antes) || 0))})`,
    `Apostas explicam ${v(r.esperado)} (${plural(Number(r.ap) || 0, 'aposta feita', 'apostas feitas')}, ${plural(Number(r.liq) || 0, 'liquidada', 'liquidadas')})`,
  ];
  if (r.nRegistrados) linhas.push(`Já registrado no app no período (depósitos − saques): ${v(r.registrado)}`);
  // Turfe, cassino e "outros" não viram ficha, mas entram na conta das apostas (ajustes da fase 6).
  const fora = r.fora || {};
  const NOMES = { turfe: 'turfe', cassino: 'cassino', outro: 'prêmios/outros' };
  const partesFora = Object.entries(fora).filter(([, x]) => Math.abs(Number(x) || 0) >= 0.005).map(([k, x]) => `${NOMES[k] || k} ${v(x)}`);
  if (partesFora.length) linhas.push(`Fora das fichas (já na conta acima): ${partesFora.join(', ')}`);
  const ate = r.maxAberto != null ? ` (até ${moedaS(r.maxAberto, cur)})` : '';
  if (r.forcado) {
    linhas.push(`⏳ Há mais de 7 dias a conta não fecha` + (r.emAberto && sobrou
      ? `: ${plural(r.emAberto, 'aposta em aberto não apareceu', 'apostas em aberto não apareceram')} nas últimas leituras; se já liquidaram, o retorno delas${ate} é parte disso.`
      : ': as leituras não mostraram a lista das apostas em aberto.'));
  } else if (r.emAberto && sobrou) {
    linhas.push(`${plural(r.emAberto, 'aposta em aberto não apareceu', 'apostas em aberto não apareceram')} nesta leitura; se já ${r.emAberto === 1 ? 'liquidou' : 'liquidaram'}, o retorno${ate} é parte disso.`);
  }
  linhas.push(sobrou
    ? 'Foi depósito, bônus, cashout parcial ou prêmio de aposta que não está no app? Se foi depósito, registre em Banca e dados → Saldo por casa.'
    : 'Foi saque ou aposta que ficou fora do app? Se foi saque, registre em Banca e dados → Saldo por casa.');
  // A casa não mostrou turfe/cassino para a leitura: pode ser isso (o Lucas joga só esportes, mas fica o aviso).
  if (!r.cassinoVisivel) linhas.push('Pode ser também turfe ou cassino: esta casa não mostra isso para a leitura.');
  return linhas.join('\n');
}

// Depósitos e saques lidos da casa e registrados em Saldo por casa (transacoes.mjs).
export function linhasTransacoes(novas) {
  const lista = novas || [];
  if (!lista.length) return [];
  const linhas = lista.slice(0, MAX_EVENTOS).map((t) => {
    const fora = t.orig && t.orig.currency && t.orig.currency !== 'BRL' ? ` (${moedaS(t.orig.amount, t.orig.currency)})` : '';
    const d = String(t.date || '');
    return `${t.type === 'saq' ? '📤 Saque' : '📥 Depósito'} de ${brl(t.amount)}${fora} em ${d.slice(8, 10)}/${d.slice(5, 7)}`;
  });
  if (lista.length > MAX_EVENTOS) linhas.push(`… e mais ${lista.length - MAX_EVENTOS}.`);
  linhas.push('Registrado em Banca e dados → Saldo por casa (se estiver errado, apague lá: não volta).');
  return linhas;
}
export const blocoTransacoes = (conta, novas) => `💵 <b>${esc(conta)}</b>: lido da casa\n` + linhasTransacoes(novas).join('\n');

// resumo = resumoCasa() pronto (vai no lugar do nome da conta, no começo da mensagem). saldo = blocoSaldo() pronto.
export function coletaMessage({ conta, resumo = '', eventos = [], primeira = false, n = {}, banks = makeBanks(null), limites = [], hoje = [], saldo = '', transacoes = [] }) {
  const head = resumo || `<b>${esc(conta)}</b>`;
  if (primeira) {
    const contas = `${plural(n.novas || 0, 'ficha nova', 'fichas novas')}, ` +
      `${plural(n.casadas || 0, 'ligada às suas fichas', 'ligadas às suas fichas')}, ${n.conferir || 0} para conferir.`;
    return resumo ? `${resumo}\n\nPrimeira leitura do histórico concluída: ${contas}` : `📥 ${head}: primeira leitura do histórico concluída. ${contas}`;
  }
  const blocos = eventos.slice(0, MAX_EVENTOS).map((e) => blocoEvento(e, banks));
  if (eventos.length > MAX_EVENTOS) blocos.push(`… e mais ${eventos.length - MAX_EVENTOS}. Veja no app.`);
  if (limites.length) blocos.push(limites.join('\n'));
  if (transacoes && transacoes.length) blocos.push(linhasTransacoes(transacoes).join('\n'));
  if (saldo) blocos.push(saldo);
  if (!blocos.length) return null;
  if (hoje.length) blocos.push(hoje.join('\n'));
  return cut(head + '\n\n' + blocos.join('\n\n'));
}

// Monta a mensagem de uma verificação (null = nada a avisar). Lê settings/limits, settings/banks e as fichas da semana
// só quando há o que avisar; grava monitor/state.limites quando um stop é atingido.
// account, lidas e rate (opcionais) montam o resumo da casa no começo; sem account, a mensagem começa só com o nome da conta.
// Diferença no saldo (fase 6): vai mesmo sem aposta nova nesta leitura, e aí sem ler limites, banca nem fichas.
// transacoes = depósitos/saques lidos da casa e registrados nesta leitura (transacoes.mjs).
export async function avisosDaColeta({ store, conta, account = null, lidas, rate = null, n, primeira, state, now = Date.now(), transacoes = [] }) {
  const eventos = (n && n.eventos) || [];
  const saldo = blocoSaldo(n && n.conciliacao);
  transacoes = transacoes || [];
  if (!primeira && !eventos.length && !saldo && !transacoes.length) return null;
  const resumo = account ? resumoCasa({ conta, casa: account.house || '', lidas: lidas ?? (n && n.lidas) ?? 0, n: n || {},
    saldo: await saldoTexto({ store, account, n: n || {}, rate, now }) }) : '';
  if (primeira) return coletaMessage({ conta, resumo, primeira, n });
  if (!eventos.length) return coletaMessage({ conta, resumo, saldo, transacoes });
  const [limits, banksDoc] = await Promise.all([store.setting('limits'), store.setting('banks')]);
  const banks = makeBanks(banksDoc);
  const today = localDate(now);
  // Fichas só do que a mensagem usa (cota de leituras do Firestore, 4/dez/2026): stop da semana ligado → desde segunda;
  // só o do dia → desde hoje; até o fim (ficha com o jogo daqui a dias, feita agora, conta nos limites). Sem stop, só as
  // de hoje e só se houve green/red (lucro do dia); senão, nenhuma.
  const L = limits || {};
  const mexeu = (Number(L.stopDay) > 0 || Number(L.stopWeek) > 0) && eventos.some((e) => e.tipo !== 'casada');
  const liquidou = eventos.some((e) => e.tipo !== 'casada' && FINAL.has(e.ficha && e.ficha.result));
  const weekBets = mexeu || liquidou
    ? await store.betsBetweenDates(mexeu && Number(L.stopWeek) > 0 ? weekStart(today) : today, mexeu ? '9999-12-31' : today)
    : [];
  const sent = ((state || await store.state()) || {}).limites || {};
  const { linhas, marks } = limitAlerts({ eventos, limits, banks, weekBets, today, sent });
  if (Object.keys(marks).length) {
    store.saveState('limites', Object.assign({}, sent, marks));
    await store.commit();
  }
  return coletaMessage({ conta, resumo, eventos, banks, limites: linhas, hoje: hojeLinhas({ eventos, banks, weekBets, today }), saldo, transacoes });
}

/* ------------------------------------------------------------------
   Envio pelo PC: fila e falhas guardadas num arquivo local (MONITOR_AVISOS_ARQUIVO)
   ------------------------------------------------------------------ */
// "30/11" e "18:15" no fuso de Brasília, montados à mão (o formato do Intl muda entre versões do Node).
const PARTES = new Intl.DateTimeFormat('en-GB', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
export function dataHora(ms) {
  const p = Object.fromEntries(PARTES.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return { data: `${p.day}/${p.month}`, hora: `${p.hour}:${p.minute}` };
}
const hora = (ms) => { const d = dataHora(ms); return `${d.data} às ${d.hora}`; };

// Devolve null quando o Telegram não está configurado neste PC.
//   sucesso(texto): verificação deu certo; manda o texto (se houver) e avisa se o coletor tinha parado e voltou.
//   falha(motivo, grave): verificação falhou; avisa uma vez só (grave = na hora; passageira = depois de 2 h).
// Mensagem que o Telegram não aceitou agora fica no arquivo e vai na próxima verificação.
export function openAvisos({ env = process.env, conta = 'Coletor', fetchFn, telegram, log = console.log, now = () => Date.now() } = {}) {
  const token = env.TELEGRAM_BOT_TOKEN, chatId = env.TELEGRAM_CHAT_ID;
  if (!telegram && !(token && chatId)) return null;
  const tg = telegram || makeTelegram({ token, chatId, fetchFn });
  const file = env.MONITOR_AVISOS_ARQUIVO || '';
  let mem = { falha: null, fila: [] };
  if (file) {
    try {
      const j = JSON.parse(fs.readFileSync(file, 'utf8'));
      mem = { falha: j.falha || null, fila: Array.isArray(j.fila) ? j.fila : [] };
    } catch (e) { /* primeira vez */ }
  }
  function save() {
    if (!file) return;
    try {
      fs.writeFileSync(file + '.tmp', JSON.stringify(mem));
      fs.renameSync(file + '.tmp', file);
    } catch (e) { log('Avisos: não consegui guardar o arquivo de avisos (' + ((e && e.code) || 'erro') + ').'); }
  }
  async function enviar(novas) {
    const t = now();
    const todas = [...mem.fila, ...novas.filter(Boolean).map((text) => ({ text, at: t }))];
    let i = 0, erro = null;
    for (; i < todas.length; i++) {
      const m = todas[i];
      const text = t - m.at > ATRASO_MS ? `<i>Aviso das ${hora(m.at)}, enviado com atraso:</i>\n${m.text}` : m.text;
      try { await tg.send(text); } catch (e) { erro = e; break; }
    }
    mem.fila = file ? todas.slice(i).slice(-MAX_FILA) : [];
    save();
    if (i) log(`Telegram: ${plural(i, 'aviso enviado', 'avisos enviados')}.`);
    if (erro) log(`Telegram: ${plural(todas.length - i, 'aviso', 'avisos')} ${file ? 'para a próxima verificação' : 'não enviado(s)'} (${describeTelegram(erro)}).`);
  }
  return {
    async sucesso(texto) {
      const out = [];
      if (mem.falha && mem.falha.avisado) out.push(`✅ <b>${esc(conta)}</b>: voltou a funcionar.`);
      mem.falha = null;
      if (texto) out.push(texto);
      await enviar(out);
    },
    async falha(motivo, grave) {
      if (!file) return; // sem arquivo não dá para avisar uma vez só
      const t = now();
      const f = mem.falha || { desde: t, avisado: false };
      const out = [];
      if (!f.avisado && (grave || t - f.desde >= PASSAGEIRA_MS)) {
        out.push(`⚠️ <b>${esc(conta)}</b> parou${grave ? '' : ' há mais de 2 h'}: ${esc(motivo)}.`);
        f.avisado = true;
      }
      f.motivo = motivo;
      mem.falha = f;
      await enviar(out);
    },
  };
}
