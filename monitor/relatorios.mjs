// Relatórios do bot e dos agendamentos, sem nada do Node nem do Windows (docs/monitor.md, "Histórico pelo Telegram" e
// "Central no Cloudflare"). Usados pelo PC (bot.mjs, resumo.mjs) e pela Central no Cloudflare (central/), para os
// números baterem com o app: /historico, /abertas, resumo do dia e aviso de coletor parado.
import { localDate, shiftDate, diaDoLimite } from './comum.mjs';
import { esc, num, brl, brlS, uS, uA, plural, makeBanks, cut, jogo, linhaMercado, lossU, weekStart, dataHora } from './formato.mjs';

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

export function blocoGeral(s) {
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

export function linhaCasa(nome, s) {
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

/* ------------------------------------------------------------------
   Resumo do dia e coletor parado (antes só no GitHub Actions, resumo.mjs)
   ------------------------------------------------------------------ */
const H = 60 * 60 * 1000;
export const PARADO_MS = 36 * H;
export const REPETE_MS = 24 * H; // coletor que continua parado: o aviso repete a cada 24 h

const SEMANA = ['domingo', 'segunda-feira', 'terça-feira', 'quarta-feira', 'quinta-feira', 'sexta-feira', 'sábado'];
const diaTxt = (iso) => `${SEMANA[new Date(iso + 'T12:00:00Z').getUTCDay()]}, ${iso.slice(8, 10)}/${iso.slice(5, 7)}`;
const quando = (at, now) => { const d = dataHora(at); return (localDate(at) === localDate(now) ? '' : `em ${d.data} `) + `às ${d.hora}`; };

// Casas da extensão do Chrome (chave do estado "<casa>:<conta>").
export const EXTENSAO = new Set(['stake', 'duel', 'weiss', 'betrebels', 'melbet', 'mystake', 'onewin']);
// Contas com coletor automático e a última verificação de cada uma (monitor/state["<casa>:<conta>"].at).
export function collectors(accounts, state) {
  const out = [];
  for (const acc of accounts || []) {
    if (!acc || !(acc.collector === 'api' || acc.collector === 'robo')) continue;
    // Casas lidas pela extensão do Chrome só são lidas quando o Lucas pede: nunca contam como "parado", mesmo numa
    // conta antiga com coletor "robo" (Stake da fase 4).
    const at = Math.max(0, ...Object.entries(state || {})
      .filter(([k, v]) => k.endsWith(':' + acc.id) && !EXTENSAO.has(k.split(':')[0]) && v && Number(v.at) > 0).map(([, v]) => Number(v.at)));
    if (at > 0) out.push({ acc, at }); // conta que nunca rodou não entra (ex.: casa do robô antes da fase 4)
  }
  return out;
}
export const stopped = (list, now) => list.filter((c) => now - c.at > PARADO_MS);
const contaNome = (acc) => esc(acc.name || acc.house || 'Conta');

function bancaBloco({ banks, bank, weekBets, dia, limits, multi }) {
  const ws = weekStart(dia);
  const mine = weekBets.filter((b) => !b.deletedAt && banks.bankOf(b) === bank);
  const hoje = mine.filter((b) => b.date === dia);
  const done = hoje.filter((b) => b.result !== 'pendente');
  const linhas = [];
  if (multi) linhas.push(`<b>${esc(banks.name(bank))}</b>`);
  if (!hoje.length) linhas.push('Nenhuma aposta hoje.');
  else {
    const c = (rs) => hoje.filter((b) => rs.includes(b.result)).length;
    const partes = [[c(['win', 'halfwin']), 'green', 'green'], [c(['loss', 'halfloss']), 'red', 'red'], [c(['void']), 'devolvida', 'devolvidas'],
      [c(['cashout']), 'cashout', 'cashouts'], [c(['pendente']), 'em aberto', 'em aberto']].filter((p) => p[0]).map(([n, a, b]) => plural(n, a, b));
    linhas.push(`${plural(hoje.length, 'aposta', 'apostas')}: ${partes.join(', ')}`);
    if (done.length) {
      const p = done.reduce((s, b) => s + (Number(b.profit) || 0), 0), pu = done.reduce((s, b) => s + banks.uOf(b, b.profit), 0);
      const st = done.reduce((s, b) => s + (Number(b.stake) || 0), 0);
      linhas.push(`Lucro do dia: ${brlS(p)} (${uS(pu)})` + (st > 0 ? ` · ROI ${(p > 0.004 ? '+' : '') + num(p / st * 100, 1)}%` : ''));
    }
  }
  const semana = mine.filter((b) => b.date >= ws && b.date <= dia && b.result !== 'pendente');
  if (semana.length) {
    const p = semana.reduce((s, b) => s + (Number(b.profit) || 0), 0), pu = semana.reduce((s, b) => s + banks.uOf(b, b.profit), 0);
    linhas.push(`Semana: ${brlS(p)} (${uS(pu)}) em ${plural(semana.length, 'aposta liquidada', 'apostas liquidadas')}`);
  }
  const L = limits || {}, stops = [];
  // Limites pela hora da aposta (a ficha do coletor leva a data do jogo).
  if (Number(L.stopDay) > 0) stops.push(`stop do dia ${uA(lossU(banks, mine.filter((b) => diaDoLimite(b) === dia)))} de ${uA(L.stopDay)}`);
  if (Number(L.stopWeek) > 0) stops.push(`da semana ${uA(lossU(banks, mine.filter((b) => diaDoLimite(b) >= ws && diaDoLimite(b) <= dia)))} de ${uA(L.stopWeek)}`);
  if (stops.length) linhas.push('Perdas: ' + stops.join(' · '));
  return linhas.join('\n');
}

export function resumoMessage({ dia, banksDoc, weekBets = [], limits, conferir = 0, accounts = [], state = {}, now }) {
  const banks = makeBanks(banksDoc);
  const multi = banks.list.length > 1;
  const used = banks.list.map((b) => b.id).filter((id) => weekBets.some((x) => !x.deletedAt && banks.bankOf(x) === id));
  const show = multi ? used : [banks.list[0].id];
  const blocos = [`📊 <b>Resumo de ${esc(diaTxt(dia))}</b>`];
  if (!show.length) blocos.push('Nenhuma aposta hoje.');
  for (const bank of show) blocos.push(bancaBloco({ banks, bank, weekBets, dia, limits, multi }));
  const rodape = [];
  if (conferir > 0) rodape.push(`⚠️ ${plural(conferir, 'ficha para conferir', 'fichas para conferir')} no app.`);
  for (const c of collectors(accounts, state)) {
    rodape.push(`🤖 ${contaNome(c.acc)}: última verificação ${quando(c.at, now)}${now - c.at > PARADO_MS ? ' ⚠️ parado' : ''}.`);
  }
  if (rodape.length) blocos.push(rodape.join('\n'));
  return blocos.join('\n\n');
}

export function paradoMessage(list, now) {
  const linhas = list.map((c) => `⏸️ <b>${contaNome(c.acc)}</b>: o coletor não roda há ${Math.floor((now - c.at) / H)} h ` +
    `(última verificação ${quando(c.at, now)}).`);
  linhas.push('', 'O PC está desligado? Se estiver ligado, confira a tarefa no Agendador de Tarefas do Windows. Enquanto isso, as apostas dessa casa podem entrar pelo print.');
  return linhas.join('\n');
}
