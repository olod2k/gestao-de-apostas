// Leitor da MyStake: transforma as respostas que a página "My Bets" de esportes da MyStake recebeu nas apostas do
// contrato comum (comum.mjs). A extensão do Chrome só copia essas respostas (não pede nada à casa).
//
// A parte de esportes da MyStake fica num quadro do próprio site (mystake.com/sportsbookv4/index.html), aberto por
// /en/sportsbook/mybets. A lista vem de:
//   POST /api/game/p/messagetosport  corpo {"name":"gethistory","message":"{\"countOnly\":false,\"language\":0,\"from\":\"\",\"to\":\"\"[,\"result\":N]}"}
//   → { Error: null, Tickets: [bilhete], Count }
// Bilhete (formato visto em 3/dez/2026, 11 bilhetes, todos múltiplas liquidadas):
//   { ID, ActionTime (ms), Amount (stake), Koef (odd), WinAmount, WinKoef, CurrencySTR: "BRL", Status: 10, Result
//     (2 = ganhou, 3 = perdeu; o filtro "Active" pede result 0), TicketType, IsSystem, SystemBet (= a stake, não é sistema), CashOut, IsBonus,
//     PossibleWin, Player (dado pessoal: a extensão tira antes de mandar; aqui também não é usado),
//     Items: [{ Result, Value (odd da perna), Deleted, Sport { KeyName "Soccer", Name }, Champ { Name },
//               Game { ID, StartTime (ms), Team1 { Name }, Team2 { Name } }, Market { Name }, Position { Name },
//               Outright, Team1Score, Team2Score }] }
// Resultado pelo Result e pelo retorno real (mesma regra das outras casas); o que não bater fica para conferir.
// Cassino não vem nesse histórico; turfe e galgos não viram ficha (semFicha: só a conferência do saldo usa).
import { esporteMelbet } from './melbet-leitor.mjs';

const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const txt = (v) => String(v ?? '').replace(/\s+/g, ' ').trim();
const ms = (t) => (num(t) > 1e12 ? num(t) : num(t) > 0 ? Math.round(num(t) * 1000) : 0);
const nome = (o) => txt(o && typeof o === 'object' ? o.Name || o.KeyName : o);
const TURFE = /horse|greyhound|racing|turfe|galgo/i;
const HISTORICO = /\/api\/game\/p\/messagetosport/i;

function evento(it) {
  const g = it.Game || {};
  const a = nome(g.Team1), b = nome(g.Team2);
  if (a && b) return `${a} x ${b}`;
  return nome(g) || nome(it.Champ);
}
function mercado(it) {
  const m = nome(it.Market), p = nome(it.Position);
  return m && p ? `${m}: ${p}` : m || p;
}

const EM_ABERTO = new Set([0, 1]);
const CONHECIDOS = new Set([2, 3]);
// Resultado pelo Result do bilhete e pelo retorno real. WinAmount costuma ser o retorno (stake × odd); se vier só o
// lucro (stake × (odd − 1)), soma a stake.
export function resultado({ result, stake, ganho, odd, cashout }) {
  const r = Number(result);
  const perto = (a, b) => Math.abs(a - b) <= Math.max(0.011, Math.abs(b) * 0.005);
  if (EM_ABERTO.has(r) && !cashout) return { status: 'pendente', payout: 0 };
  let payout = ganho;
  if (r === 2 && odd > 1 && !perto(ganho, stake * odd) && perto(ganho, stake * (odd - 1))) payout = ganho + stake;
  if (cashout) return { status: 'cashout', payout };
  const conhecido = CONHECIDOS.has(r);
  if (payout <= 0.004) return { status: 'loss', payout: 0, review: !conhecido };
  if (odd > 0 && perto(payout, stake * odd)) return { status: 'win', payout, review: !conhecido };
  if (perto(payout, stake)) return { status: 'void', payout, review: !conhecido };
  if (odd > 0 && perto(payout, stake * (1 + odd) / 2)) return { status: 'halfwin', payout, review: !conhecido };
  if (perto(payout, stake / 2)) return { status: 'halfloss', payout, review: !conhecido };
  return { status: 'cashout', payout, review: true };
}

// Um bilhete da MyStake → contrato comum (ou { ignorar: motivo }).
export function converter(t) {
  if (!t || typeof t !== 'object' || t.ID == null) return { ignorar: 'outras' };
  const id = txt(t.ID).replace(/[:/]/g, '-');
  const placedAt = ms(t.ActionTime);
  if (!id || !placedAt) return { ignorar: 'sem data' };
  const itens = (Array.isArray(t.Items) ? t.Items : []).filter((i) => i && typeof i === 'object');
  if (!itens.length) return { ignorar: 'outras' };
  const pernas = itens.map((i) => ({
    jogo: txt(i.Game && i.Game.ID) || evento(i), event: evento(i), market: mercado(i), sportRaw: nome(i.Sport),
    sport: esporteMelbet(txt(i.Sport && (i.Sport.KeyName || i.Sport.Name))), competition: nome(i.Champ), odd: num(i.Value),
    inicio: ms(i.Game && i.Game.StartTime), anulada: !!i.Deleted,
  }));
  const turfe = pernas.some((l) => TURFE.test(l.sportRaw));
  const stake = num(t.Amount);
  const odd = num(t.Koef) > 1 ? num(t.Koef) : pernas.reduce((p, l) => p * (l.odd > 0 ? l.odd : 1), 1);
  const cashout = t.CashOut === true || num(t.CashOut) > 0;
  const ganho = num(t.WinAmount) > 0 ? num(t.WinAmount) : cashout && typeof t.CashOut === 'number' ? num(t.CashOut) : 0;
  const r = resultado({ result: t.Result, stake, ganho, odd, cashout });
  // Turfe não vira ficha: só o valor vai para a conferência do saldo.
  if (turfe) return { extId: 'turfe-' + id, placedAt, odd, currency: txt(t.CurrencySTR).toUpperCase() || 'BRL', stake, payout: r.payout, status: r.status, semFicha: 'turfe' };
  const jogos = new Set(pernas.map((l) => l.jogo));
  const comum = (k) => { const v = new Set(pernas.map((l) => l[k]).filter(Boolean)); return v.size === 1 ? [...v][0] : ''; };
  // Data do jogo: o da aposta simples; na múltipla, o último jogo.
  const inicios = pernas.map((l) => l.inicio).filter((x) => x > 0);
  const out = { extId: id, placedAt, odd, currency: txt(t.CurrencySTR).toUpperCase() || 'BRL', stake, payout: r.payout, status: r.status,
    sport: comum('sport'), competition: comum('competition') };
  if (inicios.length) out.eventAt = Math.max(...inicios);
  if (pernas.length > 1 && jogos.size > 1) {
    out.kind = 'multipla';
    out.event = 'Múltipla';
    out.market = pernas.map((l) => (l.event ? `${l.market} (${l.event})` : l.market)).join(' + ');
    out.legs = pernas.map((l) => ({ event: l.event, market: l.market }));
  } else {
    out.event = pernas[0].event;
    out.market = pernas.map((l) => l.market).filter(Boolean).join(' + ');
  }
  // Sistema e aposta com bônus (stake que não é dinheiro dele): conferir.
  // (SystemBet não indica sistema: na MyStake ele traz a stake da aposta, em toda aposta; visto em 4/dez/2026.)
  const sistema = t.IsSystem === true;
  if (r.review || sistema || t.IsBonus === true || !out.event || !(stake > 0)) out.review = true;
  return out;
}

// respostas: [{ url, corpo }] (o que a extensão copiou da página). Devolve { bets, lidas, ignoradas, saldos, maisPaginas }.
export function lerApostasMyStake(respostas) {
  const porId = new Map();
  const ignoradas = {};
  const contar = (m) => { ignoradas[m] = (ignoradas[m] || 0) + 1; };
  const vistos = new Set();
  let maisPaginas = false;
  for (const r of Array.isArray(respostas) ? respostas : []) {
    if (!r || typeof r !== 'object' || !HISTORICO.test(String(r.url || ''))) continue;
    let j = r.corpo;
    if (typeof j === 'string') { try { j = JSON.parse(j); } catch (e) { continue; } }
    if (!j || typeof j !== 'object' || !Array.isArray(j.Tickets)) continue;
    // A lista diz quantos bilhetes tem; se for mais do que veio, há mais para ler (rolar a lista ou mudar as datas).
    if (num(j.Count) > j.Tickets.length) maisPaginas = true;
    for (const t of j.Tickets) {
      const k = txt(t && t.ID);
      const b = converter(t);
      if (k && vistos.has(k)) { if (!b.ignorar) porId.set(b.extId, b); continue; } // a mais recente vale
      if (k) vistos.add(k);
      if (b.ignorar) contar(b.ignorar);
      else { if (b.semFicha) contar(b.semFicha); porId.set(b.extId, b); }
    }
  }
  const bets = [...porId.values()];
  return { bets, lidas: bets.filter((b) => !b.semFicha).length + Object.values(ignoradas).reduce((s, v) => s + v, 0), ignoradas, saldos: [], maisPaginas };
}
