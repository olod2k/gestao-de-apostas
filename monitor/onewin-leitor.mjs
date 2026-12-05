// Leitor da 1win: transforma as respostas que a página "Bet history" da 1win (1win.com/betting/bets-history) recebeu
// nas apostas do contrato comum (comum.mjs). A extensão do Chrome só copia essas respostas (não pede nada à casa).
// Não há API oficial da 1win para o apostador ler as próprias apostas (pesquisa de 4/dez/2026).
//
// A parte de esportes da 1win pede a lista a um servidor do fornecedor dela:
//   POST https://api-gateway.top-parser.com/bets/history/get-many
//     corpo {"limit":150,"offset":0,"sportType":"sport"} (filtro "All"); "Settled" manda statuses [1,2,4,3];
//     a página também repete o pedido só com as em aberto ({"betIds":[...]}) para atualizar o cash out.
//   → { result: { items: [{ bet, selections }], meta: { total } } }
//   bet = { id: "429510395", betType: "ordinary" (simples; "express" = múltipla; "system"), createdAt (ISO), currencyCode: "BRL",
//           status, amount (stake), cf (odd), profitAmount (retorno; em aberto = retorno possível), possibleProfitAmount,
//           freebetAmount, bonusAmount, wallet: "real" }
//   status (código da página, 4/dez/2026): 0 = em aberto, 1 = perdida, 2 = ganhou, 3 = devolvida, 4 = vendida (cash out).
//   selection = { status, isHalfReturn, match { id, homeTeam { name }, awayTeam { name }, competitors, startAt (s) },
//                 odd { cf, name (seleção), groupName }, oddGroup { name } (mercado), sport { name, slug }, tournament { name, isEsport } }
// Saldo: GET https://1win.com/api/USER-SERVICE-API/api-v1-balances-get-activated → [{ currency, balance, amount }] (uma
// linha por moeda; a conta do Lucas é em reais).
// Cassino não vem nesse histórico (sportType "sport"); turfe não vira ficha (semFicha: só a conferência do saldo usa).
import { esporteMelbet } from './melbet-leitor.mjs';

const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const txt = (v) => String(v ?? '').replace(/\s+/g, ' ').trim();
const nome = (o) => txt(o && typeof o === 'object' ? o.name : o);
const ms = (t) => {
  if (typeof t === 'string' && !/^\d+(\.\d+)?$/.test(t)) { const d = Date.parse(t); return Number.isFinite(d) ? d : 0; }
  return num(t) > 1e12 ? num(t) : num(t) > 0 ? Math.round(num(t) * 1000) : 0;
};
const TURFE = /horse|greyhound|racing|turfe|galgo/i;
const HISTORICO = /^https:\/\/api-gateway\.top-parser\.com\/bets\/history\/get-many/i;
const SALDO = /^https:\/\/(www\.)?1win\.com\/api\/USER-SERVICE-API\/api-v1-balances-get-activated/i;

export const STATUS = { aberto: 0, perdida: 1, ganhou: 2, devolvida: 3, vendida: 4 };

function evento(s) {
  const m = s.match || {};
  const a = nome(m.homeTeam), b = nome(m.awayTeam);
  if (a && b) return `${a} x ${b}`;
  const c = Array.isArray(m.competitors) ? m.competitors.map(nome).filter(Boolean) : [];
  if (c.length === 2) return `${c[0]} x ${c[1]}`;
  return c[0] || nome(s.tournament);
}
function mercado(s) {
  const odd = s.odd || {};
  const m = nome(s.oddGroup) || txt(odd.groupName), p = nome(odd);
  return m && p ? `${m}: ${p}` : m || p;
}

// Resultado pelo status da 1win e pelo retorno real (mesma regra das outras casas); o que não bater fica para conferir.
export function resultado({ status, stake, retorno, odd }) {
  const s = Number(status);
  if (s === STATUS.aberto) return { status: 'pendente', payout: 0 };
  if (s === STATUS.vendida) return { status: 'cashout', payout: retorno };
  const conhecido = s === STATUS.perdida || s === STATUS.ganhou || s === STATUS.devolvida;
  const perto = (a, b) => Math.abs(a - b) <= Math.max(0.011, Math.abs(b) * 0.005);
  // Perdida: o campo pode trazer o retorno possível; só vale se for meio red (metade da stake de volta).
  let payout = s === STATUS.perdida && !perto(retorno, stake / 2) ? 0 : retorno;
  if (s === STATUS.devolvida && !(payout > 0)) payout = stake;
  if (payout <= 0.004) return { status: 'loss', payout: 0, review: !conhecido };
  if (odd > 0 && perto(payout, stake * odd)) return { status: 'win', payout, review: !conhecido };
  if (perto(payout, stake)) return { status: 'void', payout, review: !conhecido };
  if (odd > 0 && perto(payout, stake * (1 + odd) / 2)) return { status: 'halfwin', payout, review: !conhecido };
  if (perto(payout, stake / 2)) return { status: 'halfloss', payout, review: !conhecido };
  return { status: 'cashout', payout, review: true };
}

// Um item da lista da 1win → contrato comum (ou { ignorar: motivo }).
export function converter(item) {
  const b = item && item.bet;
  if (!b || typeof b !== 'object' || b.id == null) return { ignorar: 'outras' };
  const id = txt(b.id).replace(/[:/]/g, '-');
  const placedAt = ms(b.createdAt);
  if (!id || !placedAt) return { ignorar: 'sem data' };
  const sels = (Array.isArray(item.selections) ? item.selections : []).filter((s) => s && typeof s === 'object');
  if (!sels.length) return { ignorar: 'outras' };
  const pernas = sels.map((s) => ({
    jogo: txt(s.match && (s.match.id ?? s.match.matchId)) || evento(s), event: evento(s), market: mercado(s),
    sportRaw: nome(s.sport), sport: esporteMelbet(txt(s.sport && (s.sport.slug || s.sport.name))), competition: nome(s.tournament),
    odd: num(s.odd && s.odd.cf), inicio: ms(s.match && s.match.startAt),
  }));
  const turfe = pernas.some((l) => TURFE.test(l.sportRaw));
  const stake = num(b.amount);
  const odd = num(b.cf) > 1 ? num(b.cf) : pernas.reduce((p, l) => p * (l.odd > 0 ? l.odd : 1), 1);
  const r = resultado({ status: b.status, stake, retorno: num(b.profitAmount), odd });
  // Turfe não vira ficha: só o valor vai para a conferência do saldo.
  if (turfe) return { extId: 'turfe-' + id, placedAt, odd, currency: txt(b.currencyCode).toUpperCase() || 'BRL', stake, payout: r.payout, status: r.status, semFicha: 'turfe' };
  const jogos = new Set(pernas.map((l) => l.jogo));
  const comum = (k) => { const v = new Set(pernas.map((l) => l[k]).filter(Boolean)); return v.size === 1 ? [...v][0] : ''; };
  // Data do jogo: o da aposta simples; na múltipla, o último jogo.
  const inicios = pernas.map((l) => l.inicio).filter((x) => x > 0);
  const out = { extId: id, placedAt, odd, currency: txt(b.currencyCode).toUpperCase() || 'BRL', stake, payout: r.payout, status: r.status,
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
  // Sistema, aposta grátis ou com bônus (stake que não é dinheiro dele): conferir.
  const sistema = /system|sistema/i.test(txt(b.betType));
  const bonus = num(b.freebetAmount) > 0 || num(b.bonusAmount) > 0 || (b.wallet && txt(b.wallet) !== 'real');
  if (r.review || sistema || bonus || !out.event || !(stake > 0)) out.review = true;
  return out;
}

// respostas: [{ url, corpo }] (o que a extensão copiou da página). Devolve { bets, lidas, ignoradas, saldos, maisPaginas }.
export function lerApostasOneWin(respostas) {
  const porId = new Map();
  const ignoradas = {};
  const contar = (m) => { ignoradas[m] = (ignoradas[m] || 0) + 1; };
  const vistos = new Set();
  const saldos = [];
  let maisPaginas = false;
  for (const r of Array.isArray(respostas) ? respostas : []) {
    if (!r || typeof r !== 'object') continue;
    const url = String(r.url || '');
    let j = r.corpo;
    if (typeof j === 'string') { try { j = JSON.parse(j); } catch (e) { continue; } }
    if (!j || typeof j !== 'object') continue;
    if (SALDO.test(url)) {
      for (const c of Array.isArray(j) ? j : []) {
        const valor = c && Number.isFinite(Number(c.balance)) ? Number(c.balance) : c && Number(c.amount);
        if (c && c.currency && Number.isFinite(valor)) saldos.push({ amount: valor, currency: txt(c.currency).toUpperCase() });
      }
      continue;
    }
    const res = HISTORICO.test(url) && j.result;
    if (!res || !Array.isArray(res.items)) continue;
    // Lista completa (sem betIds) com menos itens do que o total: há mais para ler (rolar a lista).
    if (res.meta && num(res.meta.total) > res.items.length + num(r.offset)) maisPaginas = true;
    for (const item of res.items) {
      const k = txt(item && item.bet && item.bet.id);
      const b = converter(item);
      if (k && vistos.has(k)) { if (!b.ignorar) porId.set(b.extId, b); continue; } // a mais recente vale
      if (k) vistos.add(k);
      if (b.ignorar) contar(b.ignorar);
      else { if (b.semFicha) contar(b.semFicha); porId.set(b.extId, b); }
    }
  }
  const bets = [...porId.values()];
  return { bets, lidas: bets.filter((b) => !b.semFicha).length + Object.values(ignoradas).reduce((s, v) => s + v, 0), ignoradas, saldos, maisPaginas };
}
