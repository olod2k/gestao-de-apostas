// Depósitos, saques e movimentos fora das fichas (cassino, prêmios), lidos direto das casas (ajustes da fase 6,
// docs/monitor.md, "Depósitos e saques lidos da casa").
//
// - Casas da extensão: na leitura que o Lucas pede ("Ler todas as casas agora" ou "Abrir só a ..."), a extensão abre
//   antes a página de transações da casa e manda o que ela recebeu junto com a primeira página de apostas
//   (paginas[].extras). Cloudbet: a API não tem depósitos; a extensão lê a página "Transactions" do site.
// - Depósito/saque concluído entra em Banca e dados → Saldo por casa (settings/houses.txs) sem perguntar, com o ID da
//   casa (ext-<casa>-<id>). Lançamento que o Lucas já tinha feito à mão (mesma casa, mesmo tipo, valor até 3% ou R$ 1
//   e data até 1 dia) só ganha o ID: não duplica. Lançamento lido da casa que o Lucas apagou no app (fica em
//   settings/houses.apagadas) não volta.
// - Cassino e "outros" (prêmios, gorjetas) e turfe não viram ficha: os valores só ajudam a conferência do saldo
//   (conciliacao.mjs, "fora").
//
// Cota do Firestore: settings/houses é lido uma vez por leitura que trouxe transações e gravado (só o campo txs) quando
// há lançamento novo. Nada de fichas.
import { localDate, msDe, round2, sameHouse, slug, TransientError } from './comum.mjs';

const num = (v) => { const x = Number(v); return Number.isFinite(x) ? x : NaN; };
const txt = (v) => (v === null || v === undefined ? '' : String(v)).trim();
const json = (c) => { if (c && typeof c === 'object') return c; try { return JSON.parse(c); } catch (e) { return null; } };

// Número escrito na página ("R$50.00", "-R$ 1.234,56", "62.39 USDT") → número com sinal.
export function numeroTexto(t) {
  let s = String(t || '').replace(/[^\d.,-]/g, '');
  const neg = /^-|-$/.test(s) || /^\s*-/.test(String(t || ''));
  s = s.replace(/-/g, '');
  if (!/\d/.test(s)) return NaN;
  const v = s.lastIndexOf(','), p = s.lastIndexOf('.');
  if (v > -1 && p > -1) s = v > p ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
  else if (v > -1) s = /,\d{1,2}$/.test(s) && s.split(',').length === 2 ? s.replace(',', '.') : s.replace(/,/g, '');
  else if (p > -1 && s.split('.').length > 2) s = s.replace(/\./g, '');
  const x = Number(s);
  return neg ? -x : x;
}
const moedaDoTexto = (t) => (/R\$|BRL/i.test(t) ? 'BRL' : /USDT|USD₮/i.test(t) ? 'USDT' : /US\$|\$|USD/.test(t) ? 'USD' : '');

// Situação do pedido na casa → 'ok' | 'pendente' | 'cancelada'.
export function situacao(v) {
  const s = txt(v).toLowerCase();
  if (/cancel|fail|falh|recus|reject|declin|expir|erro|error|revers|estorn/.test(s)) return 'cancelada';
  if (/success|sucesso|bem-sucedid|complete|conclu|confirm|approv|aprovad|paid|pago|done|finish|credit/.test(s)) return 'ok';
  return 'pendente';
}

// Data dd/mm/aaaa (Stake) ou texto de data → hora (meio-dia de Brasília quando só há o dia).
function horaDe(v) {
  const s = txt(v);
  const br = /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:[ ,]+(\d{1,2}):(\d{2}))?/.exec(s);
  if (br) {
    const [, d, m, a, h, mi] = br;
    const iso = `${a}-${m.padStart(2, '0')}-${d.padStart(2, '0')}T${h ? h.padStart(2, '0') + ':' + mi : '12:00'}:00-03:00`;
    const t = Date.parse(iso);
    return Number.isFinite(t) ? t : 0;
  }
  // "2026-12-03 14:22:11" sem fuso: hora de Brasília.
  if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2})?$/.test(s)) return Date.parse(s.replace(' ', 'T') + (s.length === 16 ? ':00' : '') + '-03:00') || 0;
  return msDe(v);
}

const tx = (id, tipo, em, valor, moeda, sit) => ({ id: txt(id), tipo, em, data: em ? localDate(em) : '', valor: Math.abs(valor), moeda: txt(moeda).toUpperCase(), situacao: sit });
const mov = (id, tipo, em, valor, moeda) => ({ id: txt(id), tipo, em, valor, moeda: txt(moeda).toUpperCase() });

/* ------------------------------------------------------------------
   Leitores por casa. Cada resposta: { url, corpo } (texto JSON da página) ou, na Stake, a tabela da página
   ({ url: 'dom:stake-depositos' | 'dom:stake-saques', cabecalho, linhas }) e a lista do cassino ('ssr:stake-cassino').
   ------------------------------------------------------------------ */
function tabelaStake(r, out) {
  const tipo = /saques/.test(r.url) ? 'saq' : 'dep';
  const cab = (Array.isArray(r.cabecalho) ? r.cabecalho : []).map((c) => txt(c).toLowerCase());
  const col = (re, padrao) => { const i = cab.findIndex((c) => re.test(c)); return i >= 0 ? i : padrao; };
  const iData = col(/data|date/, 0), iValor = col(/valor|amount|quantia/, 1), iStatus = col(/status|estado|situa/, -1), iId = col(/^id$|identifica|transa/, -1);
  for (const l of Array.isArray(r.linhas) ? r.linhas : []) {
    if (!Array.isArray(l)) continue;
    const valor = numeroTexto(l[iValor]);
    const em = horaDe(l[iData]);
    const id = iId >= 0 ? txt(l[iId]) : '';
    if (!id || !(Math.abs(valor) > 0) || !em) continue;
    out.transacoes.push(tx(id, tipo, em, valor, moedaDoTexto(l[iValor]) || 'BRL', iStatus >= 0 ? situacao(l[iStatus]) : 'ok'));
  }
}

// Item de cassino sem formato conhecido (Stake, Cloudbet): stake e retorno ou o efeito no saldo.
function cassinoGenerico(it, moedaPadrao) {
  if (!it || typeof it !== 'object') return null;
  const b = it.bet && typeof it.bet === 'object' ? Object.assign({}, it.bet, it) : it;
  const id = txt(b.iid || b.id || b.betId || b.roundId || b.transactionId);
  const em = msDe(b.createdAt || b.created_at || b.updatedAt || b.timestamp || b.time || b.date);
  const moeda = txt(b.currency || b.currencyCode || moedaPadrao);
  let valor = num(b.delta ?? b.balanceChange ?? b.net ?? b.profit);
  if (!Number.isFinite(valor)) {
    const ap = num(b.amount ?? b.betAmount ?? b.stake ?? b.wager);
    const ret = num(b.payout ?? b.winAmount ?? b.win ?? b.return ?? 0);
    if (Number.isFinite(ap)) valor = (Number.isFinite(ret) ? ret : 0) - ap;
  }
  if (!id || !em || !Number.isFinite(valor) || !moeda) return null;
  return mov(id, 'cassino', em, valor, moeda);
}

const DUEL_TIPOS = /[?&]type=([^&]+)/;
function duel(r, out) {
  const j = json(r.corpo);
  const itens = j && Array.isArray(j.data) ? j.data : null;
  if (!itens) return false;
  const m = DUEL_TIPOS.exec(r.url || '');
  const tipos = m ? decodeURIComponent(m[1]) : '';
  const qual = /^deposits?$/.test(tipos) ? 'dep' : /^withdrawals?$/.test(tipos) ? 'saq' : /credit_grants|rewards|tips|merch/.test(tipos) ? 'outro' : 'cassino';
  if (qual === 'cassino') out.cassino = true;
  for (const it of itens) {
    if (!it || typeof it !== 'object') continue;
    const em = msDe(it.timestamp) || horaDe(it.date);
    let valor = num(it.delta_coins);
    if (!Number.isFinite(valor)) valor = num(it.delta) / 100;
    if (Number(it.delta) < 0 && valor > 0) valor = -valor;
    if (!it.id || !em || !Number.isFinite(valor)) continue;
    if (qual === 'dep' || qual === 'saq') {
      const st = it.data && typeof it.data === 'object' ? it.data.status_name ?? it.data.status : it.status;
      out.transacoes.push(tx(it.id, qual, em, valor, 'USD', st == null ? 'ok' : situacao(st)));
    } else out.fora.push(mov(`${qual}-${it.id}`, qual, em, valor, 'USD'));
  }
  return true;
}

// Weiss (carteira da pay-socket): valor inteiro na menor unidade da moeda (currency.units casas).
function weiss(r, out) {
  const j = json(r.corpo);
  if (!j || !Array.isArray(j.items)) return false;
  for (const it of j.items) {
    if (!it || typeof it !== 'object') continue;
    const tipo = /withdraw|saque|payout/i.test(it.type) ? 'saq' : /deposit/i.test(it.type) ? 'dep' : '';
    if (!tipo) continue;
    const cur = it.currency && typeof it.currency === 'object' ? it.currency : { code: it.currency };
    const u = Number(cur.units);
    const valor = num(it.amount) / 10 ** (Number.isInteger(u) && u >= 0 && u <= 18 ? u : 0);
    if (!Number.isFinite(valor)) continue;
    out.transacoes.push(tx(it.id || it.operationId, tipo, msDe(it.createdAt), valor, cur.code || 'USDT', situacao(it.status)));
  }
  return true;
}

// Betrebels (query.php → getBankingHistory).
function betrebels(r, out) {
  const j = json(r.corpo);
  if (!j || !Array.isArray(j.histories)) return false;
  for (const it of j.histories) {
    if (!it || typeof it !== 'object') continue;
    const tipo = /withdraw|saque/i.test(it.type) ? 'saq' : /deposit/i.test(it.type) ? 'dep' : '';
    if (!tipo) continue;
    const em = horaDe(it.processDate || it.requestDate);
    out.transacoes.push(tx(it.id, tipo, em, numeroTexto(it.amount), 'BRL', situacao(it.status)));
  }
  return true;
}

// MyStake (/api/profile/p/getTransactions). operationType: 1 depósito, 2 saque, 3 aposta, 4 ganho.
function mystake(r, out) {
  const j = json(r.corpo);
  const lista = j && (Array.isArray(j.transactions) ? j.transactions : Array.isArray(j.Transactions) ? j.Transactions : null);
  if (!lista) return false;
  out.cassino = true;
  for (const it of lista) {
    if (!it || typeof it !== 'object') continue;
    const op = Number(it.operationType), em = msDe(it.orderDate), valor = Math.abs(num(it.localAmount ?? it.amount));
    const id = txt(it.transactionId ?? it.id);
    if (!id || !em || !Number.isFinite(valor)) continue;
    const sit = Number(it.transactionStatus) === 1 ? 'ok' : situacao(it.transactionStatusName || it.status || '');
    if (it.isGameTransaction) {
      if (/sports?book/i.test(it.accountName || '')) continue; // aposta esportiva: já está nas fichas
      if (sit !== 'ok' || (op !== 3 && op !== 4)) continue;
      out.fora.push(mov(`cassino-${id}`, 'cassino', em, op === 3 ? -valor : valor, 'BRL'));
    } else if (op === 1 || op === 2) out.transacoes.push(tx(id, op === 1 ? 'dep' : 'saq', em, valor, 'BRL', sit));
  }
  return true;
}

// 1win (/api/v1/banking/GetAllTransactionsHistory). status 1 concluído, 2 cancelado.
function onewin(r, out) {
  const j = json(r.corpo);
  if (!j || !Array.isArray(j.items)) return false;
  for (const it of j.items) {
    if (!it || typeof it !== 'object') continue;
    const tipo = /withdraw/i.test(it.type) ? 'saq' : /deposit/i.test(it.type) ? 'dep' : '';
    if (!tipo) continue;
    const st = Number(it.status);
    const sit = st === 1 ? 'ok' : st === 2 ? 'cancelada' : Number.isFinite(st) ? 'pendente' : situacao(it.status);
    out.transacoes.push(tx(it.id, tipo, msDe(it.time), num(it.amount), it.currency || 'BRL', sit));
  }
  return true;
}

// Cloudbet (site: /iam-payments/v2/history e /gaming-api/…/my_casino/activity).
function cloudbet(r, out) {
  const j = json(r.corpo);
  if (!j) return false;
  if (/my_casino/.test(r.url || '')) {
    const lista = Array.isArray(j.list) ? j.list : Array.isArray(j.items) ? j.items : [];
    out.cassino = true;
    for (const it of lista) { const m = cassinoGenerico(it, 'USDT'); if (m) out.fora.push(Object.assign(m, { id: 'cassino-' + m.id })); }
    return true;
  }
  if (!Array.isArray(j.transactions)) return false;
  for (const it of j.transactions) {
    if (!it || typeof it !== 'object') continue;
    const tipo = /withdraw/i.test(it.type) ? 'saq' : /deposit/i.test(it.type) ? 'dep' : '';
    if (!tipo) continue;
    out.transacoes.push(tx(it.id || it.txReference, tipo, msDe(it.createdAt), num(it.amount), it.currency, situacao(it.state || it.status)));
  }
  return true;
}

const LEITORES = { duel, weiss, betrebels, mystake, onewin, cloudbet };

// extras: [{ pagina, respostas: [...] }] (o que a extensão mandou das páginas de transações).
// Devolve { transacoes, fora, cassino } — cassino = a casa mostrou a lista do cassino nesta leitura.
export function lerMovimentos(casa, extras) {
  const out = { transacoes: [], fora: [], cassino: false };
  for (const p of Array.isArray(extras) ? extras : []) {
    for (const r of p && Array.isArray(p.respostas) ? p.respostas : []) {
      if (!r || typeof r !== 'object') continue;
      try {
        if (casa === 'stake') {
          if (/^dom:stake-(depositos|saques)$/.test(r.url)) tabelaStake(r, out);
          else if (r.url === 'ssr:stake-cassino') {
            out.cassino = true;
            const lista = json(r.corpo);
            for (const it of Array.isArray(lista) ? lista : []) { const m = cassinoGenerico(it, 'BRL'); if (m) out.fora.push(Object.assign(m, { id: 'cassino-' + m.id })); }
          }
        } else if (LEITORES[casa]) LEITORES[casa](r, out);
      } catch (e) { /* resposta estranha: segue com as outras */ }
    }
  }
  // Sem repetir (a mesma lista pode vir mais de uma vez).
  const unico = (lista) => [...new Map(lista.filter((x) => x.id).map((x) => [x.tipo + ':' + x.id, x])).values()];
  out.transacoes = unico(out.transacoes).filter((t) => t.em > 0 && t.valor > 0);
  out.fora = unico(out.fora).filter((m) => m.em > 0 && Number.isFinite(m.valor) && m.valor !== 0);
  return out;
}

/* ------------------------------------------------------------------
   Registro em Banca e dados → Saldo por casa
   ------------------------------------------------------------------ */
export const idTransacao = (house, id) => `ext-${slug(house)}-${String(id).replace(/[/\s]/g, '_')}`;
const diasEntre = (a, b) => Math.abs((Date.parse(a + 'T12:00:00Z') - Date.parse(b + 'T12:00:00Z')) / 864e5);

// Grava os depósitos/saques concluídos que o app ainda não tem. Devolve { novas: [lançamentos gravados], ligadas,
// adiadas (sem cotação agora: entram na próxima leitura) }. ensaio = só conta, não lê nem grava nada.
export async function registrarTransacoes({ transacoes, account, store, rate, source = 'extensao', ensaio = false }) {
  const res = { novas: [], ligadas: 0, adiadas: 0, previstas: 0 };
  const ok = (transacoes || []).filter((t) => t.situacao === 'ok');
  if (!ok.length) return res;
  if (ensaio) { res.previstas = ok.length; return res; }
  const doc = (await store.setting('houses')) || {};
  const txs = Array.isArray(doc.txs) ? doc.txs.slice() : [];
  const apagadas = new Set(Array.isArray(doc.apagadas) ? doc.apagadas : []);
  const usadas = new Set();
  let mudou = false;
  for (const t of ok.sort((a, b) => a.em - b.em)) {
    const id = idTransacao(account.house, t.id);
    const apagada = apagadas.has(id) || [...apagadas].some((x) => {
      const i = String(x).lastIndexOf('|');
      return i > 0 && String(x).slice(i + 1) === String(t.id) && sameHouse(String(x).slice(0, i), account.house);
    });
    if (apagada || txs.some((x) => x && (x.id === id || (x.extId === t.id && sameHouse(x.house, account.house))))) continue;
    let taxa;
    try { taxa = await rate(t.moeda === 'USD' ? 'USDT' : t.moeda, t.em); }
    catch (e) { if (e instanceof TransientError) { res.adiadas++; continue; } throw e; }
    if (!(Number(taxa) > 0)) { res.adiadas++; continue; }
    const brl = round2(t.valor * taxa);
    // Lançamento feito à mão para o mesmo depósito/saque: só ganha o ID da casa.
    const manual = txs.find((x) => x && !x.extId && !usadas.has(x) && sameHouse(x.house, account.house) && x.type === t.tipo &&
      Math.abs(Number(x.amount) - brl) <= Math.max(1, brl * 0.03) && x.date && diasEntre(x.date, t.data) <= 1);
    if (manual) {
      usadas.add(manual);
      const i = txs.indexOf(manual);
      txs[i] = Object.assign({}, manual, { extId: t.id, account: account.name || '' });
      res.ligadas++; mudou = true;
      continue;
    }
    const novo = { id, house: account.house, type: t.tipo, amount: brl, date: t.data, extId: t.id, account: account.name || '', source,
      orig: { currency: t.moeda, amount: t.valor, rate: taxa } };
    txs.push(novo);
    res.novas.push(novo);
    mudou = true;
  }
  if (mudou) await store.setHouseTxs(txs);
  return res;
}

// Para o registro do PC e a resposta à extensão (só contagens).
export function textoTransacoes(r) {
  if (!r) return '';
  const p = [];
  if (r.previstas) p.push(`${r.previstas} depósitos/saques lidos (registrados ao confirmar)`);
  if (r.novas && r.novas.length) p.push(`${r.novas.length} depósitos/saques registrados em Saldo por casa`);
  if (r.ligadas) p.push(`${r.ligadas} depósitos/saques ligados aos seus lançamentos`);
  if (r.adiadas) p.push(`${r.adiadas} depósitos/saques adiados (sem cotação agora)`);
  return p.join(' · ');
}
