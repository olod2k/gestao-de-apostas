// Leitor da Duel (fase 5 do docs/monitor.md): transforma as respostas que a extensão do Chrome copiou da página
// "My Bets" da duel.com/sports nas apostas do contrato comum (comum.mjs).
//
// A parte de esportes da Duel é da BetBy (motor de apostas de outra empresa, embutido na página). Ao abrir
// duel.com/sports?bt-path=/bets, a própria página pede a lista à BetBy:
//   GET https://api-*.sptpub.com/api/v1/my_bets/list?currency=USD&lang=en&limit=15&skip=0&status=<open|vazio>
// e recebe { count, results: [aposta] }. A extensão só copia essas respostas (não pede nada).
// Aposta (formato visto em dez/2026):
//   { id: "2736289121671733318", type: "1/1" (simples; "2/2", "3/3"… múltipla; "2/3"… sistema), currency: "$",
//     sum: "8.56" (stake), k: "2.14" (odd total), result_sum: "18.32" (retorno; "0" no red), status: "won"|"lost"|"open"…,
//     timestamp: 1795356391.66 (segundos), is_bet_builder,
//     selections: [{ market_name: "FC Augsburg total", outcome_name: "over 1.5", k, status, live, virtual,
//                    desc: { type: "match", competitors: [{name}, {name}], sport: {name: "Soccer"}, tournament: {name} } }] }
// Saldo não vem nessa lista. Cassino nunca vem nela; turfe e galgos não viram ficha (semFicha: só a conferência do saldo usa).
import { sportLabel } from './cloudbet.mjs';
import { msDe } from './comum.mjs';

const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const txt = (v) => String(v ?? '').replace(/\s+/g, ' ').trim();

// Status da BetBy. Os filtros da página são: All, Open, Won, Lost, Cashed Out, Cancelled, Refund.
const EM_ABERTO = /^(open|opened|pending|new|accepted|active|in[ _-]?progress|not[ _-]?settled)$/i;
const RECUSADA = /^(rejected|declined|failed|denied)$/i;
const DEVOLVIDA = /cancel|refund|void|return/i;
const RETIRADA = /cash/i;
const ENCERRADA = /^(won|win|lost|lose|loss|half[ _-]?(won|win|lost|lose|loss)|settled)$/i;

// Moeda da lista: símbolo ("$") ou código. Sem nada, a do endereço do pedido (currency=USD).
const SIMBOLOS = { '$': 'USD', 'US$': 'USD', '€': 'EUR', 'R$': 'BRL', '£': 'GBP', '₮': 'USDT', '₿': 'BTC' };
export function moeda(c, padrao = 'USD') {
  const s = txt(c);
  if (!s) return padrao;
  if (SIMBOLOS[s]) return SIMBOLOS[s];
  const u = s.toUpperCase();
  return /^[A-Z0-9]{2,10}$/.test(u) ? u : padrao;
}

const TURFE = /horse|greyhound|racing|turfe|galgo/i;
export const esporteDuel = (nome) => { const n = txt(nome); return n ? sportLabel(n.toLowerCase().replace(/\s+/g, '-')) : ''; };

// "Mandante x Visitante" pelos competidores (a BetBy põe o mandante primeiro); torneio longo (outright): o nome dele.
function evento(desc) {
  if (!desc || typeof desc !== 'object') return '';
  const c = Array.isArray(desc.competitors) ? desc.competitors : [];
  const a = txt(c[0] && c[0].name), b = txt(c[1] && c[1].name);
  if (desc.type !== 'outright' && a && b) return `${a} x ${b}`;
  return txt(desc.name) || txt(desc.tournament && desc.tournament.name) || a;
}
const juntar = (mercado, selecao) => (mercado && selecao ? `${mercado}: ${selecao}` : mercado || selecao);

function perna(s) {
  const d = (s && s.desc) || {};
  return {
    jogo: txt(s && s.event_id) || txt(d.id),
    event: evento(d),
    market: juntar(txt(s && s.market_name), txt(s && s.outcome_name)),
    sport: esporteDuel(d.sport && d.sport.name),
    sportRaw: txt(d.sport && d.sport.name),
    competition: txt(d.tournament && d.tournament.name),
    odd: num(s && s.k),
    inicio: msDe(d.scheduled), // hora do jogo
  };
}

// Resultado no formato do app pelo status e pelo retorno real (mesma regra da Stake): quando o retorno não bate com
// green, red, devolvida ou meio green/red, vira "cashout" com o valor real e fica para conferir.
export function resultado({ status, stake, payout, odd }) {
  const s = txt(status);
  if (RECUSADA.test(s)) return { recusada: true };
  if (EM_ABERTO.test(s)) return { status: 'pendente', payout: 0 };
  if (RETIRADA.test(s)) return { status: 'cashout', payout };
  if (DEVOLVIDA.test(s)) return { status: 'void', payout: payout > 0 ? payout : stake };
  if (!ENCERRADA.test(s)) return { desconhecido: true };
  const perto = (a, b) => Math.abs(a - b) <= Math.max(0.011, Math.abs(b) * 0.005);
  if (payout <= 0.004) return { status: 'loss', payout: 0 };
  if (odd > 0 && perto(payout, stake * odd)) return { status: 'win', payout };
  if (perto(payout, stake)) return { status: 'void', payout };
  if (odd > 0 && perto(payout, stake * (1 + odd) / 2)) return { status: 'halfwin', payout };
  if (perto(payout, stake / 2)) return { status: 'halfloss', payout };
  return { status: 'cashout', payout, review: true };
}

// Uma aposta da BetBy → aposta do contrato comum (ou { ignorar: motivo }).
export function converter(a, moedaPadrao = 'USD') {
  if (!a || typeof a !== 'object') return { ignorar: 'outras' };
  const id = txt(a.id).replace(/[:/]/g, '-');
  const placedAt = Math.round(num(a.timestamp) * 1000);
  if (!id || !(placedAt > 0)) return { ignorar: 'sem data' };
  const pernas = (Array.isArray(a.selections) ? a.selections : []).map(perna);
  const turfe = pernas.some((l) => TURFE.test(l.sportRaw));
  const stake = num(a.sum);
  const prod = pernas.reduce((p, l) => p * (l.odd > 0 ? l.odd : 1), 1);
  const odd = num(a.k) > 1 ? num(a.k) : pernas.length ? prod : 0;
  const r = resultado({ status: a.status, stake, payout: num(a.result_sum), odd });
  if (r.recusada) return { ignorar: 'recusadas' };
  if (r.desconhecido) return { ignorar: 'status desconhecido' };
  // Turfe não vira ficha: só o valor vai para a conferência do saldo.
  if (turfe) return { extId: 'turfe-' + id, placedAt, odd, currency: moeda(a.currency, moedaPadrao), stake, payout: r.payout, status: r.status, semFicha: 'turfe' };

  const [acertos, total] = txt(a.type).split('/').map(Number);
  const sistema = total > 1 && acertos !== total; // "2/3": sistema, o app não tem esse tipo
  const jogos = new Set(pernas.map((l) => l.jogo || l.event));
  const comum = (k) => { const v = new Set(pernas.map((l) => l[k]).filter(Boolean)); return v.size === 1 ? [...v][0] : ''; };
  const out = { extId: id, placedAt, odd, currency: moeda(a.currency, moedaPadrao), stake, payout: r.payout, status: r.status,
    sport: comum('sport'), competition: comum('competition') };
  // Data do jogo (na múltipla, o último jogo).
  const inicios = pernas.map((l) => l.inicio).filter((t) => t > 0);
  if (inicios.length) out.eventAt = Math.max(...inicios);
  if (pernas.length > 1 && jogos.size > 1) {
    // Múltipla: igual ao app ("Múltipla" no evento e as seleções no mercado).
    out.kind = 'multipla';
    out.event = 'Múltipla';
    out.market = pernas.map((l) => (l.event ? `${l.market} (${l.event})` : l.market)).join(' + ');
    out.legs = pernas.map((l) => ({ event: l.event, market: l.market }));
  } else {
    // Simples, ou criar aposta (bet builder: várias seleções no mesmo jogo): um evento, seleções juntas no mercado.
    out.event = (pernas[0] && pernas[0].event) || '';
    out.market = pernas.map((l) => l.market).filter(Boolean).join(' + ');
  }
  if (r.review || sistema || !out.event || !pernas.length || !(stake > 0)) out.review = true;
  return out;
}

// respostas: [{ url, corpo }] (o que a extensão copiou da página). corpo = texto JSON da BetBy.
// Devolve { bets, lidas, total, ignoradas: { motivo: n }, saldos: [], abertas }. total = quantas a casa diz ter no filtro (count).
// abertas = veio a lista "All" ou "Open" (as apostas novas em aberto aparecem nela; conciliação de saldo).
export function lerApostasDuel(respostas) {
  const porId = new Map();
  const ignoradas = {};
  const vistos = new Set();
  let total = 0, abertas = false;
  const contar = (m) => { ignoradas[m] = (ignoradas[m] || 0) + 1; };
  for (const r of Array.isArray(respostas) ? respostas : []) {
    if (!r || typeof r !== 'object' || !/\/my_bets\/list/.test(String(r.url || ''))) continue;
    let j = r.corpo;
    if (typeof j === 'string') { try { j = JSON.parse(j); } catch (e) { continue; } }
    if (!j || !Array.isArray(j.results)) continue;
    const padrao = moeda((/[?&]currency=([^&]*)/.exec(String(r.url)) || [])[1], 'USD');
    if (!/[?&]status=[a-z]/i.test(String(r.url))) total = Math.max(total, num(j.count)); // lista "All"
    if (!/[?&]status=[a-z]/i.test(String(r.url)) || /[?&]status=open(&|$)/i.test(String(r.url))) abertas = true;
    for (const a of j.results) {
      const chave = txt(a && a.id);
      if (chave && vistos.has(chave)) {
        // A mesma aposta pode vir em "Open" e em "All": fica a versão com resultado.
        const b = converter(a, padrao);
        if (!b.ignorar && b.status !== 'pendente') porId.set(b.extId, b);
        continue;
      }
      if (chave) vistos.add(chave);
      const b = converter(a, padrao);
      if (b.ignorar) contar(b.ignorar);
      else { if (b.semFicha) contar(b.semFicha); porId.set(b.extId, b); }
    }
  }
  const bets = [...porId.values()];
  return { bets, lidas: bets.filter((b) => !b.semFicha).length + Object.values(ignoradas).reduce((s, v) => s + v, 0), total, ignoradas, saldos: [], abertas };
}
