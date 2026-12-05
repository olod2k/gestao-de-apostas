// Leitor da Stake (fase 4 do docs/monitor.md): transforma as respostas que a extensão do Chrome achou na página
// "Minhas apostas" da stake.com nas apostas do contrato comum (comum.mjs).
//
// A extensão não pede nada à Stake: a própria página já vem com as respostas do site embutidas no HTML (o site monta
// a página no servidor e guarda o que buscou em <script data-sveltekit-fetched>). A extensão só copia as listas de apostas:
//   sportBetList                  encerradas (página /my-bets/sports/settled; cada item é { iid, bet: SportBet | SwishBet |
//                                 RacingBet | SportsbookXMultiBet })
//   activeSportBets               em aberto, esportes (página /my-bets/sports)
//   activeSwishBetList            em aberto, apostas de jogador (Swish)
//   activeSportsbookXMultiBetList em aberto, múltipla cruzada (esporte + jogador)
//   activeRacingBets              em aberto, turfe (não vira ficha: só a conferência do saldo usa)
//   balances                      saldo, se a página trouxer
// Cassino nunca vem nessas listas (vem em Minhas apostas → Cassino, lido pela extensão como transação). Turfe não vira ficha.

import { msDe } from './comum.mjs';

export const LISTAS_ATIVAS = ['activeSportBets', 'activeSwishBetList', 'activeSportsbookXMultiBetList', 'activeRacingBets'];
export const LISTAS = ['sportBetList', ...LISTAS_ATIVAS];

// Status da aposta na Stake (SportBetStatusEnum).
const EM_ABERTO = new Set(['confirmed', 'confirmedPending', 'settledPending', 'cashoutPending', 'cancelPending', 'pending', 'active']);
const ENCERRADA = new Set(['settled', 'settledManual']);

const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const txt = (v) => String(v ?? '').replace(/\s+/g, ' ').trim();
const perto = (a, b) => Math.abs(a - b) <= Math.max(0.011, Math.abs(b) * 0.005);

// Boost de odd (e Stake Shield): a Stake guarda a odd que vale em customPrices ({ customOdds, originalOdds }); o
// potentialMultiplier e as odds das pernas continuam com a odd de antes do boost (ex.: Houston 1,46 → 1,90).
// Devolve a odd com o boost, ou null se a aposta não tem boost.
export function oddComBoost(bet, odd) {
  const lista = [].concat((bet && bet.customPrices) || []).filter((c) => c && num(c.customOdds) > 1);
  if (!lista.length) return null;
  if (lista.length === 1) {
    const co = num(lista[0].customOdds), oo = num(lista[0].originalOdds);
    if (odd > 1 && perto(odd, co)) return null; // a odd da aposta já é a do boost
    if (!(oo > 1) || !(odd > 1) || perto(odd, oo)) return co;
    return odd * co / oo; // boost numa perna da múltipla
  }
  let o = odd > 1 ? odd : 1;
  for (const c of lista) if (num(c.originalOdds) > 1) o = o * num(c.customOdds) / num(c.originalOdds);
  return o > 1 && !perto(o, odd) ? o : null;
}

// "Flamengo x Palmeiras" pelos times da partida (mandante primeiro); torneio de longo prazo (outright): o nome dele.
export function evento(fx) {
  if (!fx || typeof fx !== 'object') return '';
  const d = fx.data || {};
  if (!d.isOutright) {
    let t = Array.isArray(d.teams) && d.teams.length >= 2 ? d.teams.slice() : Array.isArray(d.competitors) && d.competitors.length >= 2 ? d.competitors.slice() : null;
    if (t) {
      t.sort((a, b) => (a && a.qualifier === 'away' ? 1 : 0) - (b && b.qualifier === 'away' ? 1 : 0));
      const a = txt(t[0] && t[0].name), b = txt(t[1] && t[1].name);
      if (a && b) return `${a} x ${b}`;
    }
    if (fx.homeTeam && fx.awayTeam) return `${txt(fx.homeTeam)} x ${txt(fx.awayTeam)}`;
  }
  const nome = txt(fx.name || d.name);
  const p = nome.split(/\s+-\s+/);
  return p.length === 2 && p[0] && p[1] ? `${p[0]} x ${p[1]}` : nome;
}
// Hora do jogo: fixture.data.startTime (partida ou torneio longo).
const inicioDe = (fx) => msDe(fx && ((fx.data && fx.data.startTime) || fx.startTime));
const esporte = (fx) => txt(fx && fx.tournament && fx.tournament.category && fx.tournament.category.sport && fx.tournament.category.sport.name);
const torneio = (fx) => txt(fx && fx.tournament && fx.tournament.name);
const juntar = (mercado, selecao) => (mercado && selecao ? `${mercado}: ${selecao}` : mercado || selecao);

// Uma seleção (perna) da aposta → { fixture, event, market, sport, competition, odd }.
function pernaEsporte(o) {
  const fx = o.fixture || null;
  return { fixture: fx && fx.id, event: evento(fx), market: juntar(txt(o.market && o.market.name), txt(o.outcome && o.outcome.name)),
    sport: esporte(fx), competition: torneio(fx), odd: num(o.odds), inicio: inicioDe(fx) };
}
function pernaJogador(o) {
  const mo = o.outcome || {};
  const game = (mo.market && mo.market.game) || {};
  const fx = game.fixture || null;
  const linha = o.lineType === 'over' ? 'Mais de' : o.lineType === 'under' ? 'Menos de' : '';
  const stat = txt(mo.market && mo.market.stat && mo.market.stat.name);
  const quem = txt(mo.competitor && mo.competitor.name) || txt(mo.name);
  const market = [quem, linha, mo.line != null ? String(mo.line) : '', stat].filter(Boolean).join(' ');
  return { fixture: (fx && fx.id) || game.id, event: evento(fx) || evento(game), market, sport: esporte(fx), competition: torneio(fx), odd: num(o.odds),
    inicio: inicioDe(fx) || inicioDe(game) };
}
function pernaCruzada(o) {
  const fx = o._fixture && o._fixture.name !== undefined ? o._fixture : null;
  const preco = (Array.isArray(o.prices) && o.prices[0]) || {};
  if (!fx) return { fixture: (o._fixture && o._fixture.id) || o.id, event: '', market: '', sport: '', competition: '', odd: num(preco.odds), incompleta: true };
  return { fixture: fx.id, event: evento(fx), market: juntar(txt(o._market && o._market.name), txt(preco.outcome && preco.outcome.name)),
    sport: esporte(fx), competition: torneio(fx), odd: num(preco.odds), inicio: inicioDe(fx) };
}

// Resultado no formato do app a partir do status e do retorno real (payout = retorno total na moeda da casa).
// Quando o retorno não bate com green, red, devolvida ou meio green/red (dead heat, perna anulada numa múltipla,
// promoção), vira "cashout" com o valor real e fica para conferir (mesma regra da Cloudbet no PARTIAL).
// Aposta retirada pela casa (a Stake marca como cashout de volta a stake inteira, ou com voidReason) = devolvida.
// Green que pagou mais que a odd (boost que a lista não trouxe): green com a odd paga (oddPaga) e "conferir".
export function resultado({ status, amount, payout, odd, retiradas = [], voidReason }) {
  const s = String(status || '');
  if (/^rejected/i.test(s)) return { recusada: true };
  if (EM_ABERTO.has(s)) return { status: 'pendente', payout: 0 };
  const soma = retiradas.reduce((t, c) => t + num(c && c.cashoutAmount), 0);
  if (s === 'cancelled') return { status: 'void', payout: amount };
  if (s === 'cashout') {
    const ret = payout > 0 ? payout : soma;
    if (amount > 0 && retiradas.length <= 1 && (txt(voidReason) || Math.abs(ret - amount) <= 0.011)) return { status: 'void', payout: amount };
    return { status: 'cashout', payout: ret, review: retiradas.length > 1 || (soma > 0 && Math.abs(soma - payout) > 0.01) };
  }
  if (ENCERRADA.has(s)) {
    if (soma > 0) return { status: 'cashout', payout: payout + soma, review: true }; // parte retirada antes, resto liquidado
    if (payout <= 0.004) return { status: 'loss', payout: 0 };
    if (odd > 0 && perto(payout, amount * odd)) return { status: 'win', payout };
    if (odd > 0 && amount > 0 && payout > amount * odd) return { status: 'win', payout, oddPaga: payout / amount, review: true };
    if (perto(payout, amount)) return { status: 'void', payout };
    if (odd > 0 && perto(payout, amount * (1 + odd) / 2)) return { status: 'halfwin', payout };
    if (perto(payout, amount / 2)) return { status: 'halfloss', payout };
    return { status: 'cashout', payout, review: true };
  }
  return { desconhecido: true };
}

// Turfe (RacingBet) não vira ficha: só a stake, o retorno e o resultado, para a conferência do saldo (semFicha).
function turfe(bet, iid) {
  const id = txt(iid || (bet.bet && bet.bet.iid) || bet.id).replace(/[:/]/g, '-');
  const placedAt = Date.parse(bet.createdAt);
  const amount = num(bet.amount);
  if (!id || !Number.isFinite(placedAt) || !(amount > 0)) return { ignorar: 'turfe' };
  const odd = num(bet.potentialMultiplier) || num(bet.payoutMultiplier);
  const r = resultado({ status: bet.status, amount, payout: num(bet.payout), odd, retiradas: Array.isArray(bet.cashouts) ? bet.cashouts : [], voidReason: bet.voidReason });
  if (r.recusada) return { ignorar: 'recusadas' };
  if (r.desconhecido) return { ignorar: 'turfe' };
  return { extId: 'turfe-' + id, placedAt, odd, currency: txt(bet.currency).toUpperCase() || 'BRL', stake: amount, payout: r.payout, status: r.status, semFicha: 'turfe' };
}

// Uma aposta da Stake → aposta do contrato comum (ou { ignorar: motivo }).
export function converter(tipo, bet, iid) {
  if (!bet || typeof bet !== 'object') return { ignorar: 'outras' };
  if (tipo === 'RacingBet') return turfe(bet, iid);
  const id = txt(iid || (bet.bet && bet.bet.iid) || bet.id).replace(/[:/]/g, '-');
  const placedAt = Date.parse(bet.createdAt);
  if (!id || !Number.isFinite(placedAt)) return { ignorar: 'sem data' };
  const amount = num(bet.amount);
  const outcomes = Array.isArray(bet.outcomes) ? bet.outcomes : [];
  const pernas = outcomes.map(tipo === 'SwishBet' ? pernaJogador : tipo === 'SportsbookXMultiBet' ? pernaCruzada : pernaEsporte);
  const prod = pernas.reduce((p, l) => p * (l.odd > 0 ? l.odd : 1), 1);
  const potencial = num(tipo === 'SportsbookXMultiBet' ? bet._potentialMultiplier : bet.potentialMultiplier);
  const semBoost = potencial > 1 ? potencial : pernas.length ? prod : num(bet.odds);
  const boost = oddComBoost(bet, semBoost);
  let odd = boost || semBoost;
  const r = resultado({ status: tipo === 'SportsbookXMultiBet' ? bet._betStatus : bet.status, amount, payout: num(bet.payout), odd,
    retiradas: Array.isArray(bet.cashouts) ? bet.cashouts : [], voidReason: bet.voidReason });
  if (r.recusada) return { ignorar: 'recusadas' };
  if (r.desconhecido) return { ignorar: 'status desconhecido' };
  if (r.oddPaga) odd = r.oddPaga;

  const jogos = new Set(pernas.map((l) => l.fixture || l.event));
  const comum = (k) => { const v = new Set(pernas.map((l) => l[k]).filter(Boolean)); return v.size === 1 ? [...v][0] : ''; };
  const out = { extId: id, placedAt, odd, currency: txt(bet.currency).toUpperCase() || 'BRL', stake: amount, payout: r.payout, status: r.status,
    sport: comum('sport'), competition: comum('competition') };
  // Data do jogo (na múltipla, o último jogo).
  const inicios = pernas.map((l) => l.inicio).filter((t) => t > 0);
  if (inicios.length) out.eventAt = Math.max(...inicios);
  // Com boost, a odd que vale é a da casa (também na ficha que o Lucas fez com a odd de antes); a original só ajuda a
  // achar essa ficha. Devolvida fica com a odd que o Lucas escreveu.
  if (boost || r.oddPaga) {
    out.oddOriginal = semBoost;
    if (r.status !== 'void') out.oddExata = true;
  }
  if (pernas.length > 1 && jogos.size > 1) {
    // Múltipla: igual ao app ("Múltipla" no evento e as seleções no mercado).
    out.kind = 'multipla';
    out.event = 'Múltipla';
    out.market = pernas.map((l) => (l.event ? `${l.market} (${l.event})` : l.market)).join(' + ');
    out.legs = pernas.map((l) => ({ event: l.event, market: l.market }));
  } else {
    // Simples, ou criar aposta (várias seleções no mesmo jogo): um evento, seleções juntas no mercado.
    out.event = (pernas[0] && pernas[0].event) || '';
    out.market = pernas.map((l) => l.market).filter(Boolean).join(' + ');
  }
  if (r.review || !out.event || pernas.some((l) => l.incompleta) || !pernas.length) out.review = true;
  return out;
}

// respostas: [{ sportBetList?, activeSportBets?, ..., balances? }] (o que a extensão mandou).
// Devolve { bets, lidas, encerradas, ignoradas: { motivo: n }, saldos: [{ amount, currency }], abertas }.
// abertas = a página trouxe a lista das apostas em aberto ("Minhas apostas" em aberto), mesmo vazia; só as encerradas = false
// (conciliação de saldo: aposta nova em aberto não aparece nessa página).
export function lerApostasStake(respostas) {
  const porId = new Map();
  const ignoradas = {};
  const saldos = [];
  let encerradas = 0, abertas = false;
  const LISTAS_ATIVAS = ['activeSportBets', 'activeSwishBetList', 'activeSportsbookXMultiBetList', 'activeRacingBets'];
  const contar = (m) => { ignoradas[m] = (ignoradas[m] || 0) + 1; };
  const vistos = new Set();
  const somar = (tipo, bet, iid, lista) => {
    const chave = txt(iid || (bet && bet.bet && bet.bet.iid) || (bet && bet.id));
    if (chave && vistos.has(chave)) return; // a mesma aposta pode vir em mais de uma resposta da página
    if (chave) vistos.add(chave);
    if (lista === 'sportBetList') encerradas++;
    const b = converter(tipo, bet, iid);
    if (b.ignorar) contar(b.ignorar);
    else { if (b.semFicha) contar(b.semFicha); porId.set(b.extId, b); }
  };
  for (const r of Array.isArray(respostas) ? respostas : []) {
    if (!r || typeof r !== 'object') continue;
    if (LISTAS_ATIVAS.some((k) => Array.isArray(r[k]))) abertas = true;
    for (const item of Array.isArray(r.sportBetList) ? r.sportBetList : []) {
      const bet = item && item.bet;
      somar(bet && bet.__typename, bet, item && item.iid, 'sportBetList');
    }
    for (const it of Array.isArray(r.activeSportBets) ? r.activeSportBets : []) somar('SportBet', it, null, 'ativas');
    for (const it of Array.isArray(r.activeSwishBetList) ? r.activeSwishBetList : []) somar('SwishBet', it, null, 'ativas');
    for (const it of Array.isArray(r.activeSportsbookXMultiBetList) ? r.activeSportsbookXMultiBetList : []) somar('SportsbookXMultiBet', it, null, 'ativas');
    for (const it of Array.isArray(r.activeRacingBets) ? r.activeRacingBets : []) somar('RacingBet', it, null, 'ativas');
    for (const b of Array.isArray(r.balances) ? r.balances : []) {
      const a = b && b.available;
      if (a && Number.isFinite(Number(a.amount)) && a.currency) saldos.push({ amount: Number(a.amount), currency: txt(a.currency).toUpperCase() });
    }
  }
  const bets = [...porId.values()];
  return { bets, lidas: bets.filter((b) => !b.semFicha).length + Object.values(ignoradas).reduce((s, v) => s + v, 0), encerradas, ignoradas, saldos, abertas };
}
