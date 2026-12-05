// Leitor da Weiss (fase 5 do docs/monitor.md): transforma as respostas que a página "Minhas apostas" da weiss.bet
// recebeu nas apostas do contrato comum (comum.mjs).
//
// A parte de esportes da Weiss é da Altenar (motor de apostas de outra empresa, embutido na página). Ao abrir
// weiss.bet/pt-br/sport → Minhas apostas, a própria página pede à Altenar:
//   POST https://sb2bethistory-gateway-altenar2.biahosted.com/api/WidgetReports/widgetBetHistory
//        { dateFrom, dateTo, pageNumber, pageSize: 10, statuses: [...] }  → { isLastPage, bets: [aposta resumida] }
//   POST .../WidgetReports/WidgetGetBetDetails { id, createdDate }        → { bet: aposta com as seleções }
//        (só quando a aposta é aberta na lista; é daí que vêm mercado, seleção e esporte)
//   GET  https://sb2frontend-altenar2.biahosted.com/api/widget/GetClickableSportMenu → { sports, champs } (nomes)
// Aposta resumida (formato visto em dez/2026):
//   { id: 5669139536, type: 0 (simples), status: 1, totalStake: 25.67, totalWin: 56.474 (retorno), totalOdds: 2.2,
//     createdDate: "2026-11-18T02:09:53.98Z", currency: "UST" (= USDT), eventName: "A vs. B" ou "Visitante @ Mandante",
//     bonusPart, selectionsCount (null na simples) }
// Status (pelos filtros da página): Aberto = 0, 3, 10, 17, 20; Ganhou = 1, 8, 21; Perdida = 2; Cashout = 4, 18.
// Cassino nunca vem nessas respostas; turfe e galgos não viram ficha (semFicha: só a conferência do saldo usa).
import { sportLabel } from './cloudbet.mjs';
import { msDe } from './comum.mjs';

const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const txt = (v) => String(v ?? '').replace(/\s+/g, ' ').trim();

export const ABERTO = new Set([0, 3, 10, 17, 20]);
export const GANHOU = new Set([1, 8, 21]);
export const PERDIDA = new Set([2]);
export const CASHOUT = new Set([4, 18]);

// Esportes da Altenar (id → nome do ícone, que é a chave do sportLabel). Lista pública do menu de esportes da Weiss;
// quando a página traz o menu, ele vale mais.
const ESPORTES = { 66: 'soccer', 67: 'basketball', 68: 'tennis', 69: 'volleyball', 70: 'ice-hockey', 71: 'boxing', 72: 'badminton',
  73: 'handball', 74: 'cricket', 75: 'american-football', 76: 'baseball', 77: 'table-tennis', 78: 'darts', 79: 'bandy', 80: 'floorball',
  81: 'snooker', 83: 'waterpolo', 84: 'mma', 85: 'golf', 87: 'squash', 88: 'futsal', 89: 'cycling', 90: 'specials', 93: 'biathlon',
  100: 'greyhounds', 101: 'rugby-league', 102: 'rugby-union', 103: 'motorsport', 106: 'aussie-rules', 145: 'esports',
  146: 'e-football', 147: 'e-basketball', 165: 'horse-racing' };
const TURFE = /horse|greyhound|racing/i;

export function moeda(c) {
  const u = txt(c).toUpperCase();
  if (u === 'UST' || u === 'USDT' || u === 'USD₮') return 'USDT';
  return /^[A-Z0-9]{2,10}$/.test(u) ? u : 'USDT';
}

// "A vs. B" → "A x B"; "Visitante @ Mandante" (esportes americanos) → "Mandante x Visitante", como no app.
export function evento(nome) {
  const t = txt(nome);
  const arroba = t.split(/\s+@\s+/);
  if (arroba.length === 2 && arroba[0] && arroba[1]) return `${arroba[1]} x ${arroba[0]}`;
  const vs = t.split(/\s+(?:vs\.?|v\.?|x|×|-)\s+/i);
  if (vs.length === 2 && vs[0] && vs[1]) return `${vs[0]} x ${vs[1]}`;
  return t;
}
const juntar = (mercado, selecao) => (mercado && selecao ? `${mercado}: ${selecao}` : mercado || selecao);
// Seleção com a linha (spec), sem repetir quando o nome já traz a linha.
const selecao = (s) => { const n = txt(s.name), spec = txt(s.spec); return spec && !n.includes(spec) ? `${n} ${spec}`.trim() : n; };
const chaveEsporte = (icone) => String(icone || '').replace(/-\+$/, '').replace(/^e-sports$/, 'esports');

// Resultado no formato do app pelo status e pelo retorno real (mesma regra da Stake e da Duel).
export function resultado({ status, stake, payout, odd }) {
  const s = Number(status);
  if (ABERTO.has(s)) return { status: 'pendente', payout: 0 };
  if (CASHOUT.has(s)) return { status: 'cashout', payout, review: s !== 4 };
  if (!GANHOU.has(s) && !PERDIDA.has(s)) return { desconhecido: true };
  const perto = (a, b) => Math.abs(a - b) <= Math.max(0.011, Math.abs(b) * 0.005);
  if (payout <= 0.004) return { status: 'loss', payout: 0 };
  if (odd > 0 && perto(payout, stake * odd)) return { status: 'win', payout };
  if (perto(payout, stake)) return { status: 'void', payout };
  if (odd > 0 && perto(payout, stake * (1 + odd) / 2)) return { status: 'halfwin', payout };
  if (perto(payout, stake / 2)) return { status: 'halfloss', payout };
  return { status: 'cashout', payout, review: true };
}

// Uma aposta da Altenar (resumo da lista e, se a página trouxe, o detalhe) → contrato comum (ou { ignorar: motivo }).
export function converter(resumo, detalhe, nomes = {}) {
  const a = Object.assign({}, resumo || {}, detalhe || {});
  if (!a || a.id == null) return { ignorar: 'outras' };
  const id = txt(a.id).replace(/[:/]/g, '-');
  const placedAt = Date.parse(a.createdDate);
  if (!id || !Number.isFinite(placedAt)) return { ignorar: 'sem data' };
  const esportes = Object.assign({}, ESPORTES, nomes.esportes || {});
  const torneios = nomes.torneios || {};
  const sels = detalhe && Array.isArray(detalhe.selections) ? detalhe.selections : [];
  const pernas = sels.map((s) => ({
    jogo: txt(s.eventId) || txt(s.eventName),
    event: evento(s.eventName),
    market: juntar(txt(s.marketName), selecao(s)),
    sportKey: esportes[s.sportId] || '',
    competition: txt(torneios[s.champId]),
    odd: num(s.price),
    inicio: msDe(s.eventDate || s.startDate || s.eventStartDate),
  }));
  const turfe = pernas.some((l) => TURFE.test(l.sportKey));
  const stake = num(a.totalStake);
  const odd = num(a.totalOdds) > 1 ? num(a.totalOdds) : pernas.reduce((p, l) => p * (l.odd > 0 ? l.odd : 1), 1);
  const r = resultado({ status: a.status, stake, payout: num(a.totalWin), odd });
  if (r.desconhecido) return { ignorar: 'status desconhecido' };
  // Turfe não vira ficha: só o valor vai para a conferência do saldo.
  if (turfe) return { extId: 'turfe-' + id, placedAt, odd, currency: moeda(a.currency), stake, payout: r.payout, status: r.status, semFicha: 'turfe' };

  const jogos = new Set(pernas.map((l) => l.jogo || l.event));
  const comum = (k) => { const v = new Set(pernas.map((l) => l[k]).filter(Boolean)); return v.size === 1 ? [...v][0] : ''; };
  const sportKey = comum('sportKey');
  const out = { extId: id, placedAt, odd, currency: moeda(a.currency), stake, payout: r.payout, status: r.status,
    sport: sportKey ? sportLabel(sportKey) : '', competition: comum('competition') };
  // Data do jogo (na múltipla, o último jogo). Só vem no detalhe da aposta: sem ele, pode chegar numa leitura seguinte.
  const inicios = pernas.map((l) => l.inicio).filter((t) => t > 0);
  const inicioResumo = msDe(a.eventDate || a.startDate);
  if (inicios.length) out.eventAt = Math.max(...inicios);
  else if (inicioResumo) out.eventAt = inicioResumo;
  else if (!detalhe) out.dataDepois = true;
  const multipla = (pernas.length > 1 && jogos.size > 1) || (!pernas.length && Number(a.type) > 0);
  if (multipla) {
    out.kind = 'multipla';
    out.event = 'Múltipla';
    out.market = pernas.map((l) => (l.event ? `${l.market} (${l.event})` : l.market)).join(' + ');
    out.legs = pernas.map((l) => ({ event: l.event, market: l.market }));
  } else {
    out.event = (pernas[0] && pernas[0].event) || evento(a.eventName);
    out.market = pernas.map((l) => l.market).filter(Boolean).join(' + ');
  }
  const retiradas = (Array.isArray(a.partialCashouts) && a.partialCashouts.length) || num(a.partialCashOut) > 0;
  if (r.review || retiradas || num(a.bonusPart) > 0 || Number(a.type) > 1 || (multipla && !pernas.length) || !out.event || !(stake > 0)) out.review = true;
  return out;
}

// respostas: [{ url, corpo }] (o que a página recebeu). Devolve { bets, lidas, maisPaginas, ignoradas, saldos: [] }.
export function lerApostasWeiss(respostas) {
  const resumos = new Map();
  const detalhes = new Map();
  const nomes = { esportes: {}, torneios: {} };
  let maisPaginas = false;
  for (const r of Array.isArray(respostas) ? respostas : []) {
    if (!r || typeof r !== 'object') continue;
    const url = String(r.url || '');
    let j = r.corpo;
    if (typeof j === 'string') { try { j = JSON.parse(j); } catch (e) { continue; } }
    if (!j || typeof j !== 'object') continue;
    if (/\/widgetBetHistory/i.test(url) && Array.isArray(j.bets)) {
      if (j.isLastPage === false) maisPaginas = true;
      for (const b of j.bets) if (b && b.id != null) resumos.set(String(b.id), b);
    } else if (/\/WidgetGetBetDetails/i.test(url) && j.bet && j.bet.id != null) {
      detalhes.set(String(j.bet.id), j.bet);
    } else if (/\/GetClickableSportMenu|\/GetTopSportMenu/i.test(url)) {
      for (const s of [...(j.sports || []), ...(j.topSports || [])]) if (s && s.id != null && s.iconName) nomes.esportes[s.id] = chaveEsporte(s.iconName);
      for (const c of j.champs || []) if (c && c.id != null && c.name) nomes.torneios[c.id] = c.name;
    }
  }
  const ignoradas = {};
  const bets = [];
  for (const id of new Set([...resumos.keys(), ...detalhes.keys()])) {
    const b = converter(resumos.get(id), detalhes.get(id), nomes);
    if (b.ignorar) ignoradas[b.ignorar] = (ignoradas[b.ignorar] || 0) + 1;
    else { if (b.semFicha) ignoradas[b.semFicha] = (ignoradas[b.semFicha] || 0) + 1; bets.push(b); }
  }
  return { bets, lidas: bets.filter((b) => !b.semFicha).length + Object.values(ignoradas).reduce((s, v) => s + v, 0), maisPaginas, ignoradas, saldos: [],
    semDetalhe: bets.filter((b) => !b.semFicha && !detalhes.has(b.extId)).map((b) => b.extId) };
}
