// Contrato comum dos coletores do monitor (docs/monitor.md).
//
// Cada coletor (Cloudbet pela API, robô do PC nas próximas fases…) lê a casa e entrega as apostas assim:
//   { extId, placedAt, event, market, sport, odd, currency, stake, payout, status, review? }
//   - extId: ID da aposta na casa
//   - placedAt: hora em que a aposta foi feita (ms)
//   - eventAt (opcional): hora do jogo (ms); na múltipla, a do último jogo (dataDepois: true = pode vir numa leitura seguinte). A ficha nova leva a data do jogo (pedido do
//     Lucas, dez/2026); sem ela, a data da aposta. O createdAt continua sendo a hora da aposta (unidade da banca e
//     limites do dia/semana pela hora da aposta).
//   - stake e payout: na moeda da casa; payout = retorno total (0 enquanto pendente)
//   - status: resultado no formato do app (pendente | win | loss | halfwin | halfloss | void | cashout)
//   - review: true quando o leitor já sabe que a ficha precisa ser conferida
//   - múltipla (robô da Stake): kind: 'multipla', event: 'Múltipla', market: "seleção (jogo) + seleção (jogo)" (igual ao
//     app) e legs: [{ event, market }] para o casamento
// e, se puder, o saldo: { amount, currency }.
//
// runCollector() faz o resto, igual para todas as casas: converte para R$ pela cotação da hora da aposta
// (sem arredondar), casa com fichas feitas à mão ou pelo print, grava só o que mudou e guarda o que já viu
// em users/{uid}/monitor/state. Devolve as contagens e, em "eventos", o que mudou (para os avisos do avisos.mjs):
//   { tipo: 'nova' | 'liquidada' | 'casada', conferir, ficha } (ficha = como ficou gravada)

export const FINAL = new Set(['win', 'loss', 'halfwin', 'halfloss', 'void', 'cashout']);
export const round2 = (v) => Math.round(v * 100) / 100;

// Mesma regra do app (calcProfit no index.html).
export function calcProfit(stake, odd, result, cashout) {
  stake = Number(stake) || 0; odd = Number(odd) || 0;
  switch (result) {
    case 'win': return round2(stake * (odd - 1));
    case 'loss': return -round2(stake);
    case 'halfwin': return round2(stake / 2 * (odd - 1));
    case 'halfloss': return -round2(stake / 2);
    case 'cashout': return round2((Number(cashout) || 0) - stake);
    default: return 0;
  }
}

// Data YYYY-MM-DD no fuso do Lucas (o app grava a data local do aparelho; o Actions roda em UTC).
const TZ = 'America/Sao_Paulo';
const dateFmt = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });
export const localDate = (ms) => dateFmt.format(new Date(ms));
export function shiftDate(iso, days) {
  const d = new Date(iso + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
// Dias pedidos ±folga, juntos em faixas contínuas ([[de, até], ...]).
export function faixasDeDias(datas, folga = 1) {
  const dias = new Set();
  for (const d of datas) if (d) for (let k = -folga; k <= folga; k++) dias.add(shiftDate(d, k));
  const out = [];
  for (const d of [...dias].sort()) {
    const u = out[out.length - 1];
    if (u && shiftDate(u[1], 1) === d) u[1] = d; else out.push([d, d]);
  }
  return out;
}
// Fichas desses dias (±folga), uma consulta por faixa, sem repetir ficha.
export async function fichasDosDias(store, datas, folga = 1) {
  const porId = new Map();
  for (const [de, ate] of faixasDeDias(datas, folga)) (await store.betsBetweenDates(de, ate)).forEach((d) => porId.set(d.id, d));
  return [...porId.values()];
}
// Hora de um campo das casas: segundos ou milissegundos (número ou texto) ou data em texto. 0 quando não dá.
export function msDe(v) {
  if (v === null || v === undefined || v === '') return 0;
  const n = Number(v);
  if (Number.isFinite(n)) return n > 1e12 ? Math.round(n) : n > 1e8 ? Math.round(n * 1000) : 0;
  const t = Date.parse(String(v));
  return Number.isFinite(t) ? t : 0;
}
// Dia que conta para os limites (stop do dia/semana): o da aposta. Como no app (limitDay no index.html): o menor entre
// a data da ficha e o dia do createdAt (ficha feita depois, à mão ou importada, fica com a data dela; ficha do coletor
// com o jogo daqui a dias conta no dia em que a aposta foi feita).
export function diaDoLimite(b) {
  const c = Number(b && b.createdAt);
  const d = c > 0 ? localDate(c) : '';
  const f = (b && b.date) || '';
  return d && f ? (d < f ? d : f) : f || d;
}
// Data da ficha nova: a do jogo, ou a da aposta quando a casa não diz quando é o jogo.
export const dataDaFicha = (b) => localDate(b.eventAt > 0 ? b.eventAt : b.placedAt);
const dayDiff = (a, b) => Math.round((Date.parse(a + 'T12:00:00Z') - Date.parse(b + 'T12:00:00Z')) / 864e5);

// Igual ao splitEvent do app: "A x B", "A vs B", "A v B" → team1/team2/teams.
export function splitEvent(s) {
  const t = String(s || '').trim().replace(/\s+/g, ' ');
  const p = t.split(/\s+(?:x|vs\.?|v\.?|×)\s+/i);
  if (p.length === 2 && p[0].trim() && p[1].trim()) return { team1: p[0].trim(), team2: p[1].trim(), teams: p[0].trim() + ' x ' + p[1].trim() };
  return { team1: t, team2: '', teams: t };
}

/* ------------------------------------------------------------------
   Cotação em R$ na hora da aposta: preços públicos da Binance (sem chave,
   sem custo), vela de 1 minuto. Par direto com BRL; se não houver, via USDT.
   ------------------------------------------------------------------ */
const BINANCE = 'https://data-api.binance.vision/api/v3/klines';
const NEAR = 60 * 60 * 1000; // vela a mais de 1 h da aposta não serve (par sem negociação naquela hora)

// Falha passageira (rede, limite de chamadas): a aposta fica para a próxima execução.
export class TransientError extends Error {}

export function makeRates(fetchFn = globalThis.fetch) {
  const cache = new Map();
  async function candle(symbol, t) {
    const minute = Math.floor(t / 60000) * 60000;
    const key = symbol + '@' + minute;
    if (cache.has(key)) return cache.get(key);
    let res;
    try {
      res = await fetchFn(`${BINANCE}?symbol=${symbol}&interval=1m&startTime=${minute}&limit=1`, { signal: AbortSignal.timeout(15000) });
    } catch (e) {
      throw new TransientError('cotação sem resposta');
    }
    let price = null;
    if (res.status === 400) price = null; // par não existe
    else if (!res.ok) throw new TransientError('cotação HTTP ' + res.status);
    else {
      const rows = await res.json();
      const r = Array.isArray(rows) ? rows[0] : null;
      if (r && Math.abs(Number(r[0]) - minute) <= NEAR) price = Number(r[4]) || null; // fechamento do minuto da aposta
    }
    cache.set(key, price);
    return price;
  }
  // Devolve quantos R$ vale 1 unidade da moeda no minuto t, ou null se não houver cotação.
  return async function rate(currency, t) {
    let c = String(currency || '').toUpperCase().replace(/^BONUS_/, '');
    if (c === 'BRL') return 1;
    if (c === 'USD') c = 'USDT'; // conta em dólar: USDT como dólar
    if (!/^[A-Z0-9]{2,10}$/.test(c)) return null;
    const direct = await candle(c + 'BRL', t);
    if (direct) return direct;
    if (c === 'USDT') return null;
    const inUsdt = await candle(c + 'USDT', t);
    if (!inUsdt) return null;
    const usdt = await candle('USDTBRL', t);
    return usdt ? inUsdt * usdt : null;
  };
}

/* ------------------------------------------------------------------
   Casamento com ficha existente (feita à mão ou pelo print):
   mesma casa, data a até 1 dia, odd parecida e mesmo evento.
   ------------------------------------------------------------------ */
export const normText = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const houseKey = (s) => normText(s).replace(/ /g, '');
// Mesma casa: nome igual ou com um final a mais ("Stake" = "Stake.com" = "Stake BR"). Um começo a mais é OUTRA casa:
// "MyStake" não é a "Stake".
export function sameHouse(a, b) {
  const x = houseKey(a), y = houseKey(b);
  return !!x && !!y && (x === y || x.startsWith(y) || y.startsWith(x));
}
export const slug = (s) => houseKey(s) || 'casa';
// ID fixo da ficha criada por um coletor: ext-<casa>-<ID na casa>.
export const idFixo = (house, extId) => `ext-${slug(house)}-${String(extId).replace(/\//g, '_')}`;

const STOP = new Set(['club', 'clube', 'the', 'and', 'esporte', 'sport', 'sports', 'futebol', 'football', 'calcio']);
const tokens = (s) => normText(s).split(' ').filter((w) => w.length >= 3 && !STOP.has(w));
// "man" casa com "manchester", "utd" não casa com "united" (por isso basta metade das palavras).
const sameWord = (a, b) => a === b || a.startsWith(b) || b.startsWith(a);
function overlap(a, b) {
  const A = tokens(a), B = tokens(b);
  if (!A.length || !B.length) return 0;
  return A.filter((x) => B.some((y) => sameWord(x, y))).length / Math.min(A.length, B.length);
}
export function sameEvent(ficha, ev) {
  const f1 = ficha.team1 || ficha.teams || '', f2 = ficha.team2 || '';
  if (f2 && ev.team2) {
    const direct = Math.min(overlap(f1, ev.team1), overlap(f2, ev.team2));
    const swapped = Math.min(overlap(f1, ev.team2), overlap(f2, ev.team1));
    return Math.max(direct, swapped) >= 0.5;
  }
  return overlap(f1 + ' ' + f2, ev.team1 + ' ' + ev.team2) >= 0.6;
}
// Várias fichas parecidas (ex.: várias props no mesmo jogo): fica a de resultado igual (aposta já liquidada na casa e
// ficha já liquidada pelo Lucas), depois a de odd igual e, se ainda sobrar mais de uma, a de stake próxima (até 3%).
// Se continuar mais de uma, o coletor cria a própria ficha com "conferir".
export function narrow(cands, odd, stake, status) {
  let c = cands;
  if (c.length > 1 && FINAL.has(status)) {
    const mesmo = c.filter((d) => d.result === status);
    if (mesmo.length) c = mesmo;
  }
  const sameOdd = c.filter((d) => Math.abs(Number(d.odd) - Number(odd)) < 0.005);
  if (sameOdd.length) c = sameOdd;
  if (c.length > 1 && stake > 0) {
    const near = c.filter((d) => Math.abs(Number(d.stake) - stake) <= stake * 0.03);
    if (near.length) c = near;
  }
  return c;
}
export const oddClose = (a, b) => Number(a) > 0 && Number(b) > 0 && Math.abs(Number(a) - Number(b)) / Number(b) <= 0.05;
// A ficha pode ser a aposta da casa: odd parecida com a odd paga ou com a odd antes do boost (oddOriginal, Stake), ou as
// duas devolvidas (aposta anulada ou retirada pela casa: na ficha do Lucas a odd costuma ficar 1).
export const oddCombina = (d, b) => oddClose(d.odd, b.odd) || (Number(b.oddOriginal) > 0 && oddClose(d.odd, b.oddOriginal)) ||
  (b.status === 'void' && d.result === 'void');

// Múltipla da casa × ficha existente: a ficha é múltipla (pelo tipo ou pelo texto, como vem do Pro Stake e do print)
// ou é de um dos jogos da múltipla. A odd e a data já foram conferidas antes.
const MULTI = /m[uú]ltipla|multiple|combinad|acumulad|parlay|accumulator|\bmulti\b/i;
export const fichaMultipla = (f) => f.kind === 'multipla' || MULTI.test(`${f.team1 || ''} ${f.teams || ''} ${f.market || ''}`);
export function pareceMultipla(ficha, b) {
  return fichaMultipla(ficha) || (b.legs || []).some((l) => sameEvent(ficha, splitEvent(l.event)));
}

// Várias candidatas e a regra "mais-parecida" (robô, para não duplicar na importação): fica a de odd, stake e data
// mais próximas; a ficha recebe o selo "conferir".
export function maisParecida(cands, odd, stake, date, date2 = date) {
  const dias = (d) => Math.min(Math.abs(dayDiff(d.date, date)), Math.abs(dayDiff(d.date, date2)));
  const nota = (d) => Math.abs(Number(d.odd) - odd) / odd + (stake > 0 ? Math.abs(Number(d.stake) - stake) / stake : 0) + 0.05 * dias(d);
  return cands.slice().sort((a, b) => nota(a) - nota(b) || (Number(a.createdAt) || 0) - (Number(b.createdAt) || 0))[0];
}

/* ------------------------------------------------------------------
   Execução comum a todos os coletores
   ------------------------------------------------------------------ */
// O estado guarda, por aposta da casa, o último status visto e (se não for o ID fixo) qual ficha é ela:
//   "win" ou "win|<id da ficha>"; "<status>|-" = ficha apagada pelo Lucas, não mexer mais.
export const enc = (status, id) => (id ? status + '|' + id : status);
export const dec = (v) => { const [s, id] = String(v || '').split('|'); return { s, id: id || '' }; };

// duvida: o que fazer quando várias fichas parecem ser a mesma aposta. 'nova' (padrão, Cloudbet): cria a ficha do
// coletor com "conferir". 'mais-parecida' (robô da Stake): liga à mais parecida com "conferir", sem criar ficha.
// extra: campos a mais guardados no estado da conta (ex.: 4casters guarda até onde já leu as liquidadas).
// Dois campos opcionais da aposta (4casters, exchange):
//   - marca: muda quando a aposta muda sem mudar de status (ordem casada aos pedaços: a stake cresce). Mudou a marca,
//     a ficha recebe a stake (e a odd, com oddExata) nova;
//   - oddExata: a odd da casa é a que dá o lucro exato (já desconta a comissão da exchange; Stake: odd com boost); vale
//     também na ficha casada.
//   - oddOriginal (Stake): odd antes do boost, só para achar a ficha do Lucas feita com ela.

// Cashout que devolveu exatamente a stake (na moeda da casa) = aposta cancelada pela casa: entra como devolvida
// (pedido do Lucas, 4/dez/2026). Vale para todas as casas; ficha já gravada como cashout passa a devolvida na próxima leitura.
export function cashoutCancelado(b) {
  if (!b || b.status !== 'cashout' || !(Number(b.stake) > 0)) return b;
  const st = Number(b.stake), p = Number(b.payout);
  if (!(Math.abs(p - st) <= Math.max(0.011, st * 0.005))) return b;
  return Object.assign({}, b, { status: 'void', payout: st });
}
const statusVisto = (b) => (b.marca != null && b.marca !== '' ? `${b.status}~${b.marca}` : b.status);
// conciliar (fase 6, conciliacao.mjs): conferência do saldo da conta com as apostas desta leitura; os coletores passam a
// função (o comum.mjs não importa o conciliacao.mjs, que usa funções daqui). abertasCompletas: esta leitura mostra a
// lista das apostas em aberto (true nas APIs; nas casas da extensão, o leitor diz; sem nada, deduz pelas apostas).
// O resultado vai em n.conciliacao e o resumo da conta fica no estado (state[key].conc). Falha na conferência nunca
// para a leitura: o resumo anterior continua.
// Aposta com semFicha (turfe) nunca vira ficha nem entra no estado: só vai para a conferência do saldo, junto com os
// movimentos (cassino e "outros" lidos das transações da casa; cassinoVisivel = a leitura trouxe a lista do cassino).
export async function runCollector({ key, account, bets, balance, store, rate, state, source = 'api', duvida = 'nova', now = Date.now(), extra = null,
  conciliar = null, abertasCompletas, movimentos = [], cassinoVisivel = false }) {
  // lidas e balance: para o resumo da casa no começo da mensagem do Telegram (avisos.mjs).
  const n = { lidas: (bets || []).length, novas: 0, casadas: 0, conferir: 0, atualizadas: 0, adiadas: 0, ignoradas: 0, mercados: 0, semMercado: 0, datas: 0,
    saldo: false, balance: null, eventos: [], datasJogo: {} };
  const semFicha = (bets || []).filter((b) => b && b.semFicha);
  bets = (bets || []).filter((b) => b && !b.semFicha).map(cashoutCancelado);
  state = state || await store.state();
  const prevSeen = (state[key] && state[key].seen) || {};
  const seen = Object.assign({}, prevSeen);
  // Fichas do coletor criadas sem mercado (Weiss: o mercado só chega quando a aposta é aberta na lista). Quando ele
  // aparecer numa leitura seguinte, entra na ficha, se ela ainda estiver sem mercado.
  const faltaMercado = Object.assign({}, (state[key] && state[key].faltaMercado) || {});
  // Fichas do coletor criadas sem a data do jogo (Weiss: só vem no detalhe da aposta): quando ela aparecer, a ficha
  // passa para a data do jogo, se o Lucas não tiver mudado a data.
  const faltaData = Object.assign({}, (state[key] && state[key].faltaData) || {});
  const fixedId = (extId) => idFixo(account.house, extId);
  const rateOrNull = async (b) => {
    try { return { r: await rate(b.currency, b.placedAt) }; }
    catch (e) { if (e instanceof TransientError) return null; throw e; }
  };

  // Só o que é novo ou mudou de status desde a última execução.
  const changed = bets.filter((b) => !seen[b.extId] || dec(seen[b.extId]).s !== statusVisto(b));
  const updates = []; // { b, id, doc? }
  let fresh = [];
  for (const b of changed) {
    if (seen[b.extId]) {
      const { id } = dec(seen[b.extId]);
      if (id === '-') { seen[b.extId] = enc(statusVisto(b), '-'); continue; }
      updates.push({ b, id: id || fixedId(b.extId) });
    } else fresh.push(b);
  }

  // Aposta que o estado não conhece, mas cuja ficha já existe (estado perdido): pelo ID fixo ou pelo extId.
  if (fresh.length) {
    const byId = await store.getBets(fresh.map((b) => fixedId(b.extId)));
    const rest = fresh.filter((b) => !byId.has(fixedId(b.extId)));
    const byExt = new Map();
    if (rest.length) (await store.findByExtIds(rest.map((b) => b.extId))).filter((d) => sameHouse(d.bookie, account.house)).forEach((d) => byExt.set(d.extId, d));
    fresh = fresh.filter((b) => {
      const d = byId.get(fixedId(b.extId)) || byExt.get(b.extId);
      if (d) { updates.push({ b, id: d.id, doc: d }); return false; }
      return true;
    });
  }
  // Ficha que o Lucas apagou de vez (tombstone) não volta.
  if (fresh.length) {
    const dead = await store.tombstoned(fresh.map((b) => fixedId(b.extId)));
    fresh = fresh.filter((b) => {
      if (!dead.has(fixedId(b.extId))) return true;
      seen[b.extId] = enc(statusVisto(b), '-'); n.ignoradas++;
      return false;
    });
  }

  // Mudança de status (liquidação) em ficha que já existe.
  const toRead = updates.filter((u) => !u.doc).map((u) => u.id);
  const docs = toRead.length ? await store.getBets(toRead) : new Map();
  for (const u of updates) {
    const { b, id } = u, d = u.doc || docs.get(id);
    const idInState = id === fixedId(b.extId) ? '' : id;
    if (!d) { seen[b.extId] = enc(statusVisto(b), '-'); n.ignoradas++; continue; } // apagada pelo Lucas
    // Casa ainda pendente, mas o Lucas já deu o resultado: não volta para pendente.
    const result = b.status === 'pendente' && FINAL.has(d.result) ? d.result : b.status;
    const rateFicha = d.orig && Number(d.orig.rate) > 0 ? Number(d.orig.rate) : null;
    // Aposta que cresceu (ordem da exchange casada aos pedaços): stake e odd novas, na cotação da ficha.
    const novaStake = b.marca != null && rateFicha && b.stake > 0 && Math.abs(Number(d.orig.stake) - b.stake) > 1e-9 ? b.stake * rateFicha : null;
    const novaOdd = b.oddExata && b.odd > 0 && Math.abs(Number(d.odd) - b.odd) > 1e-9 ? b.odd : null;
    if (result === d.result && novaStake === null && novaOdd === null) { seen[b.extId] = enc(statusVisto(b), idInState); continue; }
    let r = rateFicha;
    if (!r && result === 'cashout') {
      const got = await rateOrNull(b);
      if (!got) { n.adiadas++; continue; }
      r = got.r;
    }
    // Cashout da casa: valor da casa na cotação da ficha. Cashout que o Lucas já tinha dado (casa ainda pendente): fica o dele.
    const cashout = result !== 'cashout' ? undefined : b.status === 'cashout' ? (r ? b.payout * r : undefined) : d.cashout;
    const stake = novaStake ?? d.stake, odd = novaOdd ?? d.odd;
    const fields = {
      result,
      profit: calcProfit(stake, odd, result, cashout),
      orig: Object.assign({ currency: b.currency, stake: b.stake, rate: r }, d.orig || {}, { payout: b.payout }, novaStake !== null ? { stake: b.stake } : {}),
      updatedAt: now,
    };
    if (novaStake !== null) fields.stake = novaStake;
    if (novaOdd !== null) fields.odd = novaOdd;
    const remove = [];
    if (cashout !== undefined) fields.cashout = cashout;
    else if (d.cashout !== undefined) remove.push('cashout');
    if (result === 'cashout' && cashout === undefined) fields.review = 'conferir';
    store.update(id, fields, remove);
    seen[b.extId] = enc(statusVisto(b), idInState);
    n.atualizadas++;
    if (FINAL.has(result) && result !== d.result) {
      const ficha = Object.assign({}, d, fields, { id });
      remove.forEach((k) => delete ficha[k]);
      n.eventos.push({ tipo: 'liquidada', conferir: fields.review === 'conferir', ficha });
    }
  }

  // Apostas novas: casa com ficha existente ou cria a ficha do coletor.
  if (fresh.length) {
    fresh.sort((a, b) => a.placedAt - b.placedAt);
    // Só os dias que interessam (data da aposta e do jogo, ±1 dia), em faixas: apostas espalhadas (primeira leitura de
    // casa nova) não fazem ler todas as fichas do período entre a primeira e a última (cota de leituras do Firestore).
    const pool = (await fichasDosDias(store, fresh.flatMap((b) => [localDate(b.placedAt), dataDaFicha(b)])))
      .filter((d) => !d.extId && !d.deletedAt && !String(d.id).startsWith('ext-') && sameHouse(d.bookie, account.house));
    const claimed = new Set();
    for (const b of fresh) {
      const got = await rateOrNull(b);
      if (!got) { n.adiadas++; continue; } // cotação fora do ar agora: tenta de novo na próxima
      const r = got.r;
      // Data do jogo na ficha nova; o casamento aceita ficha com a data da aposta ou a do jogo (a até 1 dia).
      const date = dataDaFicha(b), datePlaced = localDate(b.placedAt), ev = splitEvent(b.event);
      const pertoNaData = (d) => Math.abs(dayDiff(d.date, datePlaced)) <= 1 || Math.abs(dayDiff(d.date, date)) <= 1;
      // Valor exato em R$ pela cotação da hora da aposta, sem arredondar.
      const stake = r ? b.stake * r : 0;
      const cashout = b.status === 'cashout' && r ? b.payout * r : undefined;
      const orig = { currency: b.currency, stake: b.stake, payout: b.payout, rate: r || null };
      const multi = b.kind === 'multipla';
      let parecidas = pool.filter((d) => !claimed.has(d.id) && pertoNaData(d) && oddCombina(d, b) &&
        (multi ? pareceMultipla(d, b) : sameEvent(d, ev)));
      // Múltipla: ficha que é múltipla ganha da ficha simples de um dos jogos.
      if (multi && parecidas.some(fichaMultipla)) parecidas = parecidas.filter(fichaMultipla);
      const cands = narrow(parecidas, b.odd, stake, b.status);
      const emDuvida = cands.length > 1;
      const escolhida = cands.length === 1 ? cands[0] : emDuvida && duvida === 'mais-parecida' ? maisParecida(cands, b.odd, stake, datePlaced, date) : null;

      if (escolhida) {
        const d = escolhida;
        claimed.add(d.id);
        const result = b.status === 'pendente' && FINAL.has(d.result) ? d.result : b.status;
        const useStake = r ? stake : d.stake;
        const co = result === 'cashout' ? (cashout !== undefined ? cashout : d.cashout) : undefined;
        const useOdd = b.oddExata && b.odd > 0 ? b.odd : d.odd;
        const fields = { extId: b.extId, account: account.name, orig, result, profit: calcProfit(useStake, useOdd, result, co), updatedAt: now };
        if (r) fields.stake = stake; // ficha casada também fica com a stake exata
        if (useOdd !== d.odd) fields.odd = useOdd; // exchange: a odd com a comissão descontada dá o lucro exato
        const remove = [];
        if (result === 'cashout' && cashout !== undefined) fields.cashout = cashout;
        if (result !== 'cashout' && d.cashout !== undefined) remove.push('cashout');
        if (!r || b.review || emDuvida) { fields.review = 'conferir'; n.conferir++; }
        store.update(d.id, fields, remove);
        seen[b.extId] = enc(statusVisto(b), d.id);
        n.casadas++;
        // Ficha que o Lucas já tinha: só vira aviso se a casa liquidou agora ou se ficou para conferir.
        const settled = FINAL.has(result) && result !== d.result;
        if (settled || fields.review) {
          const ficha = Object.assign({}, d, fields);
          remove.forEach((k) => delete ficha[k]);
          n.eventos.push({ tipo: settled ? 'liquidada' : 'casada', conferir: !!fields.review, ficha });
        }
        continue;
      }

      // notes fica vazio: a observação é só do Lucas (nenhuma automação escreve nela).
      const bet = {
        id: fixedId(b.extId), date, sport: b.sport || '', competition: b.competition || '', bookie: account.house,
        team1: ev.team1, team2: ev.team2, teams: ev.teams, market: b.market || '', tipster: '', notes: '',
        kind: multi ? 'multipla' : 'simples', result: b.status, stake, odd: b.odd, profit: calcProfit(stake, b.odd, b.status, cashout),
        // createdAt = hora da aposta: o app usa a unidade da banca que valia naquele momento (unitValueAt).
        createdAt: b.placedAt, updatedAt: now,
        account: account.name, source, extId: b.extId, orig,
      };
      if (account.bankId) bet.bankId = account.bankId;
      if (cashout !== undefined) bet.cashout = cashout;
      // Mais de uma ficha parecida, sem cotação ou leitor em dúvida: entra com o selo "conferir".
      if (cands.length > 1 || !r || b.review) { bet.review = 'conferir'; n.conferir++; }
      store.create(bet);
      if (!bet.market) faltaMercado[b.extId] = 1;
      if (b.dataDepois && !(b.eventAt > 0)) faltaData[b.extId] = 1; // o leitor avisa que a data do jogo pode vir depois
      seen[b.extId] = enc(statusVisto(b), '');
      n.novas++;
      n.eventos.push({ tipo: 'nova', conferir: !!bet.review, ficha: bet });
    }
  }

  // Mercado que faltava em ficha do coletor (não mexe se o Lucas já escreveu um).
  const completar = bets.filter((b) => b.market && faltaMercado[b.extId] && seen[b.extId]);
  if (completar.length) {
    const ids = completar.map((b) => { const { id } = dec(seen[b.extId]); return id === '-' ? null : id || fixedId(b.extId); });
    const docs = await store.getBets(ids.filter(Boolean));
    completar.forEach((b, i) => {
      const d = ids[i] && docs.get(ids[i]);
      if (d && !d.market && !d.deletedAt) { store.update(ids[i], { market: b.market, updatedAt: now }); n.mercados++; }
      if (!ids[i] || d) delete faltaMercado[b.extId];
    });
  }

  // Data do jogo que faltava em ficha do coletor: só se a ficha ainda está com a data da aposta (o Lucas não mexeu).
  const comData = bets.filter((b) => b.eventAt > 0 && faltaData[b.extId] && seen[b.extId]);
  if (comData.length) {
    const ids = comData.map((b) => { const { id } = dec(seen[b.extId]); return id === '-' ? null : id || fixedId(b.extId); });
    const docs = await store.getBets(ids.filter(Boolean));
    comData.forEach((b, i) => {
      const d = ids[i] && docs.get(ids[i]);
      const nova = dataDaFicha(b);
      if (d && !d.deletedAt && d.date === localDate(b.placedAt) && d.date !== nova) { store.update(ids[i], { date: nova, updatedAt: now }); n.datas++; }
      if (!ids[i] || d) delete faltaData[b.extId];
    });
  }

  // Datas dos jogos das fichas criadas pelo coletor (para a correção das fichas antigas, robo/corrigir-datas.ps1).
  for (const b of bets) {
    if (!(b.eventAt > 0) || !seen[b.extId]) continue;
    const { id } = dec(seen[b.extId]);
    if (!id) n.datasJogo[fixedId(b.extId)] = dataDaFicha(b);
  }

  // Saldo: grava só quando muda.
  if (balance && Number.isFinite(balance.amount)) {
    const old = await store.balance(account.id);
    if (!old || old.amount !== balance.amount || old.currency !== balance.currency) {
      store.setBalance(account.id, { amount: balance.amount, currency: balance.currency, at: now, source });
    }
    n.saldo = true;
    n.balance = { amount: balance.amount, currency: balance.currency };
  }

  // Conciliação de saldo (fase 6): só com as apostas desta leitura e o resumo do estado; não lê fichas.
  let conc = (state[key] && state[key].conc) || null;
  if (conciliar) {
    try {
      const r = await conciliar({ conc, bets: [...bets, ...semFicha], balance: balance && Number.isFinite(balance.amount) ? balance : null, prevSeen, account, store,
        rate, now, abertasCompletas, movimentos, cassinoVisivel });
      conc = r.conc;
      n.conciliacao = r.resultado;
    } catch (e) {
      n.conciliacao = { estado: 'erro' };
    }
  }

  n.semMercado = Object.keys(faltaMercado).length;
  // "at" também serve para o alerta de coletor parado (fase 3).
  store.saveState(key, Object.assign({}, extra || {}, { at: now, full: true, seen }, Object.keys(faltaMercado).length ? { faltaMercado } : {},
    Object.keys(faltaData).length ? { faltaData } : {}, conc ? { conc } : {}));
  await store.commit();
  return n;
}
