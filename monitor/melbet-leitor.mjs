// Leitor da Melbet: transforma as respostas que a página "Histórico de apostas" da Melbet (/office/history) recebeu nas
// apostas do contrato comum (comum.mjs). A extensão do Chrome só copia essas respostas (não pede nada à casa).
//
// A Melbet muda de endereço (espelhos, ex.: melbet-03787.pro); os caminhos continuam os mesmos:
//   POST /bethistory-api/Web/GetBetInfoHistoryWithSummaryByDates → { BetInfos: [aposta], BetsSummaryInfo }
//   GET  /account-api/user/balance → { balance: [{ money, kode: "BRL", TypeAccount, ... }], bonus: [...] }
// Aposta (formato visto em dez/2026):
//   { BetId: 91157765811, BetTypeId: 0, BetTypeName: "Single" (múltipla: "Express"/"Accumulator"; "System"),
//     BetDate: 1795354502 (s), BetSettlingDate (s, só liquidada), BetStatus: 2, BetSum: 50, Coef: 2.14, CurrencyCode: "BRL",
//     PayoutSum/WinSum (retorno, quando ganhou), UnixGameStartDate (s),
//     Events: [{ GameId, MainGameId, StartDate (s), SportName: "Football", ChampName, Opp1Name, Opp2Name, GameName,
//                GameTypeName ("Fouls", "Corners"… quando o mercado é de estatística), PeriodName, EventTypeName
//                ("Total Under (21.5)"), Coef, EventStatus: "Loss"|"Win"|…, IsFinished }] }
// BetStatus visto: 2 = perdida, 4 = ganhou. Os outros (1 = em aberto, 3 = devolvida, 5 = vendida/cashout, na família de
// sites da Melbet) entram pelo retorno real, como nas outras casas; o que não bater fica para conferir.
// Cassino não vem nesse histórico; turfe e galgos são contados e ignorados.
import { sportLabel } from './cloudbet.mjs';

const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const txt = (v) => String(v ?? '').replace(/\s+/g, ' ').trim();
const ms = (s) => (num(s) > 1e12 ? num(s) : num(s) > 0 ? Math.round(num(s) * 1000) : 0);
const TURFE = /horse|greyhound|racing|turfe|galgo/i;

const ESPORTES = { football: 'soccer', soccer: 'soccer', 'ice hockey': 'ice-hockey', 'american football': 'american-football',
  'table tennis': 'table-tennis', 'e-sports': 'esports', esports: 'esports', cybersport: 'esports' };
export const esporteMelbet = (nome) => { const n = txt(nome).toLowerCase(); return n ? sportLabel(ESPORTES[n] || n.replace(/\s+/g, '-')) : ''; };

function evento(e) {
  const a = txt(e.Opp1Name), b = txt(e.Opp2Name);
  if (a && b) return `${a} x ${b}`;
  const g = txt(e.GameName).split(/\s+-\s+/);
  return g.length === 2 && g[0] && g[1] ? `${g[0]} x ${g[1]}` : txt(e.GameName) || txt(e.ChampName);
}
// "Total Under (21.5)", com o tipo de jogo da estatística ("Fouls") e o período quando houver.
function mercado(e) {
  const antes = [txt(e.GameTypeName), txt(e.PeriodName)].filter(Boolean).join(' ');
  const m = txt(e.EventTypeName) || txt(e.GroupIdName);
  return antes && m ? `${antes}: ${m}` : m || antes;
}

const EM_ABERTO = new Set([0, 1]);
const VENDIDA = new Set([5]);
// Resultado pelo status e pelo retorno real (mesma regra da Duel e da Weiss).
export function resultado({ status, stake, payout, odd, liquidada }) {
  const s = Number(status);
  if (EM_ABERTO.has(s) || (!liquidada && ![2, 3, 4, 5].includes(s))) return { status: 'pendente', payout: 0, review: !EM_ABERTO.has(s) };
  if (VENDIDA.has(s)) return { status: 'cashout', payout };
  const perto = (a, b) => Math.abs(a - b) <= Math.max(0.011, Math.abs(b) * 0.005);
  const conhecido = [2, 3, 4].includes(s);
  if (payout <= 0.004) return { status: 'loss', payout: 0, review: !conhecido };
  if (odd > 0 && perto(payout, stake * odd)) return { status: 'win', payout, review: !conhecido };
  if (perto(payout, stake)) return { status: 'void', payout, review: !conhecido };
  if (odd > 0 && perto(payout, stake * (1 + odd) / 2)) return { status: 'halfwin', payout, review: !conhecido };
  if (perto(payout, stake / 2)) return { status: 'halfloss', payout, review: !conhecido };
  return { status: 'cashout', payout, review: true };
}

// Uma aposta da Melbet → contrato comum (ou { ignorar: motivo }).
export function converter(a) {
  if (!a || typeof a !== 'object' || a.BetId == null) return { ignorar: 'outras' };
  const id = txt(a.BetId).replace(/[:/]/g, '-');
  const placedAt = ms(a.BetDate);
  if (!id || !placedAt) return { ignorar: 'sem data' };
  const evs = Array.isArray(a.Events) ? a.Events : [];
  if (!evs.length) return { ignorar: 'outras' };
  const pernas = evs.map((e) => ({
    jogo: txt(e.MainGameId) || txt(e.GameId) || evento(e), event: evento(e), market: mercado(e), sport: esporteMelbet(e.SportName),
    sportRaw: txt(e.SportName), competition: txt(e.ChampName), odd: num(e.Coef), inicio: ms(e.StartDate),
  }));
  if (pernas.some((l) => TURFE.test(l.sportRaw))) return { ignorar: 'turfe' };
  const stake = num(a.BetSum);
  const odd = num(a.Coef) > 1 ? num(a.Coef) : pernas.reduce((p, l) => p * (l.odd > 0 ? l.odd : 1), 1);
  const payout = a.PayoutSum != null ? num(a.PayoutSum) : num(a.WinSum);
  const r = resultado({ status: a.BetStatus, stake, payout, odd, liquidada: num(a.BetSettlingDate) > 0 });
  const jogos = new Set(pernas.map((l) => l.jogo));
  const comum = (k) => { const v = new Set(pernas.map((l) => l[k]).filter(Boolean)); return v.size === 1 ? [...v][0] : ''; };
  // Data do jogo: o da aposta simples; na múltipla, o último jogo.
  const inicios = pernas.map((l) => l.inicio).filter((t) => t > 0);
  const eventAt = inicios.length ? Math.max(...inicios) : ms(a.UnixGameStartDate);
  const out = { extId: id, placedAt, odd, currency: txt(a.CurrencyCode).toUpperCase() || 'BRL', stake, payout: r.payout, status: r.status,
    sport: comum('sport'), competition: comum('competition') };
  if (eventAt) out.eventAt = eventAt;
  const sistema = /system|sistema/i.test(txt(a.BetTypeName)) || num(a.BetSystemType) > 1;
  if (pernas.length > 1 && jogos.size > 1) {
    out.kind = 'multipla';
    out.event = 'Múltipla';
    out.market = pernas.map((l) => (l.event ? `${l.market} (${l.event})` : l.market)).join(' + ');
    out.legs = pernas.map((l) => ({ event: l.event, market: l.market }));
  } else {
    out.event = pernas[0].event;
    out.market = pernas.map((l) => l.market).filter(Boolean).join(' + ');
  }
  if (r.review || sistema || !out.event || !(stake > 0)) out.review = true;
  return out;
}

// respostas: [{ url, corpo }] (o que a extensão copiou da página). Devolve { bets, lidas, ignoradas, saldos }.
export function lerApostasMelbet(respostas) {
  const porId = new Map();
  const ignoradas = {};
  const saldos = [];
  const contar = (m) => { ignoradas[m] = (ignoradas[m] || 0) + 1; };
  const vistos = new Set();
  for (const r of Array.isArray(respostas) ? respostas : []) {
    if (!r || typeof r !== 'object') continue;
    const url = String(r.url || '');
    let j = r.corpo;
    if (typeof j === 'string') { try { j = JSON.parse(j); } catch (e) { continue; } }
    if (!j || typeof j !== 'object') continue;
    if (/\/account-api\/user\/balance/i.test(url)) {
      // Conta principal (a de bônus fica de fora).
      const contas = Array.isArray(j.balance) ? j.balance : [];
      const principal = contas.find((c) => c && !num(c.TypeAccount) && !num(c.typ)) || contas[0];
      if (principal && Number.isFinite(Number(principal.money)) && principal.kode) saldos.push({ amount: Number(principal.money), currency: txt(principal.kode).toUpperCase() });
      continue;
    }
    if (!/\/bethistory-api\//i.test(url) || !Array.isArray(j.BetInfos)) continue;
    for (const a of j.BetInfos) {
      const k = txt(a && a.BetId);
      const b = converter(a);
      if (k && vistos.has(k)) { if (!b.ignorar) porId.set(b.extId, b); continue; } // a mais recente vale
      if (k) vistos.add(k);
      if (b.ignorar) contar(b.ignorar);
      else porId.set(b.extId, b);
    }
  }
  const bets = [...porId.values()];
  return { bets, lidas: bets.length + Object.values(ignoradas).reduce((s, v) => s + v, 0), ignoradas, saldos };
}
