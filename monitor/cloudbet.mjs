// Coletor da Cloudbet (fase 2 do docs/monitor.md). Roda a cada 30 min no PC do Lucas (plano B, robo/) ou no GitHub Actions.
// Só LÊ, pela API oficial (chave de Trading): histórico de apostas (simples e múltiplas) e saldo. Nunca chama o endpoint de apostar.
// Os logs do Actions são públicos: este script só imprime contagens, nunca valores, eventos, saldos ou IDs.
//
// Variáveis de ambiente:
// - CLOUDBET_API_KEY (sempre);
// - no PC: FIREBASE_EMAIL e FIREBASE_PASSWORD (login do app; vêm do Gerenciador de Credenciais do Windows) e MONITOR_DNS=1;
// - no GitHub: FIREBASE_SERVICE_ACCOUNT (JSON) e FIREBASE_UID (GitHub Secrets);
// - avisos no Telegram (só no PC, fase 3): TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID e MONITOR_AVISOS_ARQUIVO.
// A conta vem de Banca e dados → Contas monitoradas (casa "Cloudbet", coletor "API oficial").
import { pathToFileURL } from 'node:url';
import { runCollector, makeRates, splitEvent, FINAL, msDe, idFixo, localDate } from './comum.mjs';
import { LoginError, FirestoreRestError, signIn, openRestStore } from './firestore-rest.mjs';
import { openAvisos, avisosDaColeta } from './avisos.mjs';
import { conciliar, textoConciliacao } from './conciliacao.mjs';

const BASE = 'https://sports-api.cloudbet.com/pub';
const LIMIT = 50;
const MAX_PAGES = 200;
const GAP_MS = 600; // a Cloudbet aceita 2 chamadas por segundo no histórico

export class CloudbetError extends Error {
  constructor(status) { super('Cloudbet HTTP ' + status); this.status = status; }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// API v4 (www.cloudbet.com/api, "Trading - New"): GET /v4/bets lista as apostas do site, do celular e da API,
// da mais nova para a mais velha, dos últimos 90 dias (sem "from"). O nome do jogo vem do feed: /v2/odds/events/{id}.
export function makeClient(apiKey, fetchFn = globalThis.fetch, { gap = GAP_MS } = {}) {
  const headers = { 'X-API-Key': apiKey, accept: 'application/json' };
  let last = 0;
  async function call(path, retry = true) {
    const wait = last + gap - Date.now();
    if (wait > 0) await sleep(wait);
    last = Date.now();
    let res;
    try {
      res = await fetchFn(BASE + path, { method: 'GET', headers, signal: AbortSignal.timeout(20000) });
    } catch (e) {
      throw new CloudbetError(0);
    }
    if (res.status === 429 && retry) { await sleep(gap * 3); return call(path, false); }
    if (!res.ok) throw new CloudbetError(res.status);
    return res.json();
  }
  return {
    bets: (offset) => call(`/v4/bets?limit=${LIMIT}&offset=${offset}`),
    betsByIds: (ids) => call('/v4/bets?' + ids.map((id) => 'betIds=' + encodeURIComponent(id)).join('&')),
    async event(id, market) {
      const path = `/v2/odds/events/${encodeURIComponent(id)}`;
      try {
        return await call(market ? `${path}?markets=${encodeURIComponent(market)}` : path);
      } catch (e) {
        if (e instanceof CloudbetError && e.status === 400 && market) return call(path);
        throw e;
      }
    },
    currencies: () => call('/v1/account/currencies'),
    balance: (currency) => call(`/v1/account/currencies/${encodeURIComponent(currency)}/balance`),
  };
}

const statusOf = (v) => String(v || '').split('|')[0];

// Lê da mais nova para a mais velha. Depois da primeira importação, para quando chega numa página só com apostas
// liquidadas que já tinha visto; as pendentes que ficaram para trás (ou passaram dos 90 dias) são buscadas pelo ID.
export async function readHistory(client, seen = {}, full = false) {
  const pending = new Set(Object.keys(seen).filter((id) => statusOf(seen[id]) === 'pendente'));
  const all = [];
  for (let page = 0; page < MAX_PAGES; page++) {
    const r = await client.bets(all.length);
    const items = Array.isArray(r && r.items) ? r.items : [];
    all.push(...items);
    items.forEach((b) => pending.delete(String(b.betId)));
    if (!(r && r.hasNext) || !items.length) break;
    if (full && items.every((b) => FINAL.has(statusOf(seen[String(b.betId)])))) break;
  }
  const ids = [...pending];
  for (let i = 0; i < ids.length; i += 20) {
    const r = await client.betsByIds(ids.slice(i, i + 20));
    all.push(...(Array.isArray(r && r.items) ? r.items : []));
  }
  return all;
}

// Resultado da Cloudbet → resultado do app. PARTIAL (dead heat) entra como cashout com o retorno real.
const RESULT = {
  PENDING: 'pendente', WIN: 'win', LOSS: 'loss', PUSH: 'void', HALF_WIN: 'halfwin', HALF_LOSS: 'halfloss',
  PARTIAL: 'cashout', CASHED_OUT: 'cashout',
};

const SPORTS = {
  soccer: 'Futebol', basketball: 'Basquete', tennis: 'Tênis', 'american-football': 'Futebol Americano', volleyball: 'Vôlei',
  mma: 'MMA', 'ice-hockey': 'Hóquei no Gelo', baseball: 'Beisebol', 'table-tennis': 'Tênis de Mesa', handball: 'Handebol',
  boxing: 'Boxe', 'rugby-union': 'Rúgbi', 'rugby-league': 'Rúgbi', cricket: 'Críquete', darts: 'Dardos', snooker: 'Sinuca',
  futsal: 'Futsal', 'beach-volleyball': 'Vôlei de Praia', golf: 'Golfe', 'formula-1': 'Fórmula 1', motorsport: 'Automobilismo',
  cycling: 'Ciclismo', 'aussie-rules': 'Futebol Australiano',
};
const humanize = (s) => { const t = String(s || '').replace(/[_-]+/g, ' ').trim(); return t ? t[0].toUpperCase() + t.slice(1) : ''; };
export const sportLabel = (k) => { k = String(k || '').replace(/_/g, '-'); return /^esport/i.test(k) ? 'eSports' : SPORTS[k] || humanize(k); };

const MARKETS = {
  match_odds: 'Resultado final', moneyline: 'Vencedor', winner: 'Vencedor', match_winner: 'Vencedor', outright: 'Vencedor',
  total_goals: 'Total de gols', totals: 'Total', total_points: 'Total de pontos', total_games: 'Total de games', total_sets: 'Total de sets',
  total_runs: 'Total de corridas', total_corners: 'Total de escanteios', total_cards: 'Total de cartões', total_maps: 'Total de mapas',
  total_rounds: 'Total de rounds', team_total_goals: 'Total de gols do time', team_totals: 'Total do time',
  asian_handicap: 'Handicap asiático', handicap: 'Handicap', game_handicap: 'Handicap de games', set_handicap: 'Handicap de sets',
  map_handicap: 'Handicap de mapas', run_line: 'Handicap', puck_line: 'Handicap',
  both_teams_to_score: 'Ambas marcam', double_chance: 'Dupla chance', draw_no_bet: 'Empate anula', correct_score: 'Placar exato',
};
const OUTCOMES = { draw: 'Empate', over: 'Mais de', under: 'Menos de', yes: 'Sim', no: 'Não', odd: 'Ímpar', even: 'Par', or: 'ou' };
const PERIODS = { ht: '1º tempo', '1h': '1º tempo', '2h': '2º tempo', ot: 'com prorrogação', '1q': '1º quarto', '2q': '2º quarto',
  '3q': '3º quarto', '4q': '4º quarto', '1s': '1º set', '2s': '2º set', '3s': '3º set' };
const num = (v) => String(v).replace('.', ',');
const signed = (v) => { const x = Number(v); return Number.isFinite(x) ? (x > 0 ? '+' : '') + num(x) : num(v); };

// "soccer.total_goals/over?total=2.5" → "Total de gols: Mais de 2,5". O Lucas pode renomear em massa na Análise.
export function marketLabel(url, ev = {}) {
  const [path, query = ''] = String(url || '').split('?');
  const [key, outcome = ''] = path.split('/');
  const mk = key.includes('.') ? key.slice(key.indexOf('.') + 1) : key;
  const params = new URLSearchParams(query);
  const side = (w) => (w === 'home' ? ev.team1 || 'Casa' : w === 'away' ? ev.team2 || 'Fora' : OUTCOMES[w] || w);
  let text = outcome.split('_').filter(Boolean).map(side).join(' ');
  if (/^(home|away|draw)(_(home|away|draw))+$/.test(outcome)) text = outcome.split('_').map(side).join(' ou ');
  const extra = [];
  for (const [k, v] of params) {
    if (k === 'total') text += ' ' + num(v);
    else if (k === 'handicap') text += ' (' + signed(outcome === 'away' ? -Number(v) : v) + ')';
    else if (k === 'period') { if (v !== 'ft') extra.push(PERIODS[v] || v); }
    else extra.push(`${k} ${v}`);
  }
  const label = MARKETS[mk] || humanize(mk);
  return [label, text.trim()].filter(Boolean).join(': ') + (extra.length ? ` (${extra.join(', ')})` : '');
}

// Às vezes a Cloudbet manda o nome da seleção como um "molde" em código de endereço, em vez do texto pronto
// (visto em 4/dez/2026, MMA: outcomeName = "outcome=%7B%7Bhome%7D%7D%20by%20ko", ou seja "{{home}} by ko").
// nomeDaSelecao() troca {{home}}/{{away}} pelos times (mandante/visitante, como no feed) e outros {{x}} pelos
// parâmetros do marketUrl ou do próprio molde. Sem como completar (jogo desconhecido), devolve '' e o mercado sai do
// marketLabel(). Texto normal volta como veio.
const MOLDE = /%7B%7B|\{\{|(^|:\s*)outcome=/i;
export const temMolde = (s) => MOLDE.test(String(s || ''));
export function nomeDaSelecao(texto, ev = {}, marketUrl = '') {
  let s = String(texto || '').trim();
  if (!temMolde(s)) return s;
  const params = new URLSearchParams(String(marketUrl || '').split('?')[1] || '');
  if (/^[a-z_]+=/i.test(s)) {
    const q = new URLSearchParams(s); // "outcome=...&total=2.5": já tira o código de endereço (%20 etc.)
    for (const [k, v] of q) if (k !== 'outcome' && !params.has(k)) params.set(k, v);
    if (q.has('outcome')) s = q.get('outcome');
  } else {
    try { s = decodeURIComponent(s); } catch (e) { /* fica como veio */ }
  }
  // Só com os dois times: com um só, o "time" pode ser o nome inteiro do jogo (evento que não se separou em A x B).
  const lado = ev.team1 && ev.team2 ? { home: ev.team1, away: ev.team2 } : {};
  s = s.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (m, k) => {
    const v = lado[k.toLowerCase()] || params.get(k);
    return v ? String(v) : m;
  }).replace(/\s+/g, ' ').trim();
  return !s || /\{\{|%7B/i.test(s) ? '' : s;
}
// Mercado já gravado com o molde ("Winning method: outcome=%7B%7Bhome%7D%7D%20by%20ko") → texto certo pelos times da
// ficha ("Winning method: Magomed Tuchalov by ko"). null = não tem molde ou não dá para completar.
export function consertarMercado(market, ficha = {}) {
  const s = String(market || '');
  if (!temMolde(s)) return null;
  const i = s.indexOf(': ');
  const [nome, resto] = i > 0 && !temMolde(s.slice(0, i)) ? [s.slice(0, i), s.slice(i + 2)] : ['', s];
  const sel = nomeDaSelecao(resto, { team1: ficha.team1, team2: ficha.team2 });
  if (!sel) return null;
  return nome ? `${nome}: ${sel}` : sel;
}

// Jogo lido no feed (/v2/odds/events/{id}) → { event, team1, team2, sport, competition }, ou null.
export function eventInfo(j) {
  if (!j) return null;
  const h = j.home && j.home.name, a = j.away && j.away.name;
  const event = h && a ? `${h} x ${a}` : String(j.name || '').trim();
  if (!event) return null;
  const ev = splitEvent(event);
  const startAt = msDe(j.startTime || j.cutoffTime); // hora do jogo (cutoffTime = fim das apostas, o começo do jogo)
  return Object.assign({ event, team1: ev.team1, team2: ev.team2, sport: (j.sport && j.sport.key) || '', competition: (j.competition && j.competition.name) || '' },
    startAt ? { startAt } : {});
}

// Seleções da aposta: a simples traz "selection"; múltipla, criar aposta (SAME_GAME_PARLAY) e cashout trazem "selections".
export const selecoesDe = (b) => (b && b.selection ? [b.selection] : b && Array.isArray(b.selections) ? b.selections.filter(Boolean) : []);
const TIPOS = new Set(['STRAIGHT', 'MULTIPLE', 'SAME_GAME_PARLAY', 'CASHOUT']);

// Aposta da Cloudbet (API v4) → contrato comum (comum.mjs). "info" é o jogo (eventInfo): um só (simples) ou um Map
// eventId → jogo (múltipla); pode faltar. Devolve { skip } quando não vira ficha.
// Múltipla (jogos diferentes, pedido do Lucas em 5/dez/2026): ficha múltipla como no app ("Múltipla" no evento e
// "seleção (jogo) + seleção (jogo)" no mercado), com legs para casar com a ficha que ele já tenha. Criar aposta (várias
// seleções no mesmo jogo): simples com as seleções unidas por " + ".
export function mapBet(b, info = null) {
  if (b.state === 'REJECTED') return { skip: 'recusadas' };
  if (b.state === 'PENDING_ACCEPTANCE') return { skip: 'aguardando aceite' };
  if (/^PLAY_/i.test(b.currency || '')) return { skip: 'dinheiro de teste' };
  const tipo = b.betType || 'STRAIGHT';
  if (!TIPOS.has(tipo)) return { skip: 'tipo desconhecido' };
  const cashoutType = tipo === 'CASHOUT';
  const status = b.state === 'CANCELLED' ? 'void' : cashoutType ? 'cashout' : RESULT[b.result];
  if (!status) return { skip: 'status desconhecido', statusName: `${b.state}/${b.result}` };
  const sels = selecoesDe(b);
  const placedAt = Date.parse(b.createTime);
  const odd = Number(b.price || (sels.length === 1 && sels[0].price)), stake = Number(b.stake) || 0;
  // Cashout separado (só atualiza a ficha que já existe) pode vir sem odd: a da ficha continua.
  if (!b.betId || !sels.length || !Number.isFinite(placedAt) || (!cashoutType && (!(odd >= 1) || !(stake > 0)))) return { skip: 'incompletas' };
  // winLoss é o lucro líquido (green: stake×(odd−1); red: −stake; devolvida: 0). O contrato quer o retorno bruto.
  const payout = cashoutType ? Number(b.cashoutAmount) || 0 : 'winLoss' in b ? Number((stake + Number(b.winLoss)).toFixed(8)) : 0;
  const infoDe = (sel) => (info instanceof Map ? info.get(String(sel.eventId)) || null : info);
  const pernas = sels.map((sel) => {
    const inf = infoDe(sel);
    const ev = inf ? { team1: inf.team1, team2: inf.team2 } : {};
    // Nome da casa (em inglês) quando vier pronto ou com o molde completado; senão, o rótulo montado pelo marketUrl.
    const nomeMercado = nomeDaSelecao(sel.marketName, ev, sel.marketUrl), selecao = nomeDaSelecao(sel.outcomeName, ev, sel.marketUrl);
    return { inf, event: inf ? inf.event : '', market: nomeMercado && selecao ? `${nomeMercado}: ${selecao}` : marketLabel(sel.marketUrl, ev),
      sport: sportLabel((inf && inf.sport) || String(sel.marketUrl || '').split('.')[0]), competition: inf ? inf.competition : '', jogo: String(sel.eventId || '') };
  });
  const comum = (k) => { const v = new Set(pernas.map((l) => l[k]).filter(Boolean)); return v.size === 1 ? [...v][0] : ''; };
  const inicios = pernas.map((l) => l.inf && l.inf.startAt).filter((t) => t > 0);
  const out = {
    extId: String(b.betId), placedAt, odd: odd >= 1 ? odd : 0, currency: String(b.currency || '').toUpperCase(), stake, payout, status,
    sport: comum('sport'), competition: comum('competition'),
    eventAt: inicios.length ? Math.max(...inicios) : undefined,
    // Sem o nome do jogo: entra com "conferir". Registro de cashout separado só atualiza ficha que já existe.
    review: pernas.some((l) => !l.inf) || undefined, onlyUpdate: cashoutType || undefined,
  };
  if (pernas.length > 1 && new Set(pernas.map((l) => l.jogo)).size > 1) {
    out.kind = 'multipla';
    out.event = 'Múltipla';
    out.market = pernas.map((l) => (l.event ? `${l.market} (${l.event})` : l.market)).join(' + ');
    out.legs = pernas.map((l) => ({ event: l.event, market: l.market }));
    if (inicios.length < pernas.length) out.eventAt = undefined; // falta a data de um dos jogos: fica a da aposta
  } else {
    out.event = pernas[0].event;
    out.market = pernas.map((l) => l.market).join(' + ');
  }
  return out;
}

// Datas dos jogos de todas as apostas dos últimos 90 dias → { idDaFicha: 'AAAA-MM-DD' } (correção das fichas antigas,
// corrigir-datas.mjs). Só lê: uma consulta ao feed por jogo.
export async function datasDosJogos(client, house) {
  const raw = await readHistory(client, {}, false);
  const out = {}, jogos = new Map();
  for (const r of raw) {
    const sel = r.selection || (Array.isArray(r.selections) && r.selections.length === 1 ? r.selections[0] : null);
    if (!r.betId || !sel || !sel.eventId || r.betType === 'CASHOUT') continue;
    const eid = String(sel.eventId);
    if (!jogos.has(eid)) {
      let j = null;
      try { j = await client.event(eid, String(sel.marketUrl || '').split('/')[0]); } catch (e) {
        if (!(e instanceof CloudbetError) || e.status === 0 || e.status === 429 || e.status >= 500) throw e;
      }
      jogos.set(eid, eventInfo(j));
    }
    const info = jogos.get(eid);
    if (info && info.startAt) out[idFixo(house, r.betId)] = localDate(info.startAt);
  }
  return out;
}

async function readBalance(client, wanted) {
  const r = await client.currencies();
  const list = (Array.isArray(r && r.currencies) ? r.currencies : []).filter((c) => !/^PLAY_/i.test(c));
  const cur = list.includes(wanted) ? wanted : list[0];
  if (!cur) return null;
  const amount = Number((await client.balance(cur) || {}).amount);
  return Number.isFinite(amount) ? { amount, currency: cur } : null;
}

// Mensagem de erro sem nenhum valor, ID ou caminho (o log é público).
// HTTP 429 / RESOURCE_EXHAUSTED do Firestore: no plano grátis quase sempre é a cota diária de leituras (50 mil), que
// volta à meia-noite do Pacífico (5h de Brasília). Continua "não grave": passa sozinho.
const COTA = 'o Firestore recusou por limite de uso (HTTP 429): se continuar, a cota grátis do dia acabou e volta às 5h de Brasília';

export function describe(e) {
  if (e instanceof CloudbetError) {
    if (e.status === 0) return 'a Cloudbet não respondeu';
    if (e.status === 401) return 'a Cloudbet recusou a chave (HTTP 401): confira a chave de API (no PC: rode o instalador de novo; no GitHub: segredo CLOUDBET_API_KEY)';
    if (e.status === 403) return 'a Cloudbet recusou a chamada (HTTP 403): chave sem permissão ou acesso bloqueado nesta rede (o GitHub é bloqueado: plano B no docs/monitor.md)';
    if (e.status === 429) return 'a Cloudbet pediu para esperar (HTTP 429)';
    return `a Cloudbet respondeu HTTP ${e.status}`;
  }
  if (e instanceof LoginError) {
    if (e.status === 0) return 'o login no app não respondeu (sem internet?)';
    if (/INVALID|EMAIL_NOT_FOUND|MISSING_PASSWORD/.test(e.code)) return 'o login no app falhou: e-mail ou senha guardados no PC não conferem (rode o instalador de novo)';
    if (/TOO_MANY/.test(e.code)) return 'o login no app foi bloqueado por muitas tentativas: espere um pouco';
    return `o login no app falhou (HTTP ${e.status}${e.code ? ' ' + e.code : ''})`;
  }
  if (e instanceof FirestoreRestError) {
    if (e.status === 0) return 'o Firestore não respondeu (sem internet?)';
    if (e.status === 403) return 'o Firestore negou acesso (HTTP 403): confira as regras do Firestore';
    if (e.status === 429) return COTA;
    return `o Firestore respondeu HTTP ${e.status}`;
  }
  if (e && e.code === 8) return COTA;
  if (e && e.code === 7) return 'o Firestore negou acesso (código 7): confira os papéis da conta de serviço';
  if (e && e.code === 16) return 'o Firestore não aceitou a conta de serviço (código 16): confira o segredo FIREBASE_SERVICE_ACCOUNT';
  if (e && typeof e.code === 'number') return `erro do Firestore (código ${e.code})`;
  return (e && e.name) || 'erro desconhecido';
}

// Falha que só se resolve com o Lucas (chave, senha, regras): avisa na hora. O resto (rede, 429, 5xx) só depois de 2 h.
export function isGrave(e) {
  if (e instanceof CloudbetError) return e.status === 401 || e.status === 403;
  if (e instanceof LoginError) return e.status !== 0 && !/TOO_MANY/.test(e.code);
  if (e instanceof FirestoreRestError) return e.status === 401 || e.status === 403;
  return !!e && (e.code === 7 || e.code === 16);
}

export async function main(env = process.env, deps = {}) {
  const log = deps.log || console.log;
  const key = env.CLOUDBET_API_KEY, sa = env.FIREBASE_SERVICE_ACCOUNT, uid = env.FIREBASE_UID;
  const login = !!(env.FIREBASE_EMAIL && env.FIREBASE_PASSWORD);
  if (!key || !(login || (sa && uid))) {
    log('Segredos ainda não configurados (CLOUDBET_API_KEY e o acesso ao Firebase). Nada a fazer.');
    return 0;
  }
  // Avisos no Telegram: só quando o token e o chat estão no ambiente (no PC). O log continua só com contagens.
  const avisos = deps.avisos !== undefined ? deps.avisos
    : openAvisos({ env, conta: 'Coletor da Cloudbet', fetchFn: deps.telegramFetch, log, now: deps.now ? () => deps.now : undefined });
  try {
    return await collect(env, deps, { log, key, sa, uid, login, avisos });
  } catch (e) {
    if (avisos) {
      try { await avisos.falha(describe(e), isGrave(e)); } catch (x) { /* o erro que importa é o da coleta */ }
    }
    throw e;
  }
}

async function collect(env, deps, { log, key, sa, uid, login, avisos }) {
  let store = deps.store;
  if (!store && login) {
    // No PC: entra com o e-mail e a senha do app; as regras do Firestore valem (só users/{uid} do próprio Lucas).
    const session = await signIn({ email: env.FIREBASE_EMAIL, password: env.FIREBASE_PASSWORD });
    store = openRestStore(session);
  } else if (!store) {
    let serviceAccount;
    try { serviceAccount = JSON.parse(sa); } catch (e) {
      log('O segredo FIREBASE_SERVICE_ACCOUNT não é um JSON válido: cole o conteúdo inteiro do arquivo .json da conta de serviço.');
      return 1;
    }
    store = (await import('./firestore.mjs')).openStore({ serviceAccount, uid });
  }

  const settings = await store.monitorSettings();
  const accounts = ((settings && settings.accounts) || []).filter((a) => a && /cloud\s*bet/i.test(a.house || '') && a.collector === 'api');
  if (!accounts.length) {
    log('Nenhuma conta da Cloudbet com coletor "API oficial" em Banca e dados → Contas monitoradas. Nada a fazer.');
    return 0;
  }
  if (accounts.length > 1) log('Aviso: há mais de uma conta da Cloudbet com coletor API; usando a primeira (cada chave é de uma conta só).');
  const account = accounts[0];
  // No PC o DNS da operadora não acha a Cloudbet: MONITOR_DNS=1 usa DNS público (só para a Cloudbet).
  const cloudFetch = deps.fetch || (env.MONITOR_DNS === '1' ? (await import('./rede.mjs')).makeFetch() : undefined);
  const client = deps.client || makeClient(key, cloudFetch);
  const stateKey = 'cloudbet:' + account.id;
  const state = await store.state();
  const prev = state[stateKey] || {};

  const seen = prev.seen || {};
  const raw = await readHistory(client, seen, !!prev.full);
  const skipped = {}, unknown = new Set(), bets = [], events = new Map(), ids = new Set();
  for (const r of raw) {
    const id = String(r.betId || '');
    if (ids.has(id)) continue;
    ids.add(id);
    // Nome do jogo só para aposta que o coletor ainda não conhece (uma consulta por jogo; na múltipla, por jogo dela).
    if (!seen[id] && r.state !== 'REJECTED' && r.state !== 'PENDING_ACCEPTANCE' && !/^PLAY_/i.test(r.currency || '')) {
      for (const sel of selecoesDe(r)) {
        if (!sel.eventId) continue;
        const eid = String(sel.eventId);
        if (events.has(eid)) continue;
        let j = null;
        try { j = await client.event(eid, String(sel.marketUrl || '').split('/')[0]); } catch (e) {
          if (!(e instanceof CloudbetError) || e.status === 0 || e.status === 429 || e.status >= 500) throw e;
        }
        events.set(eid, eventInfo(j));
      }
    }
    const m = mapBet(r, events);
    if (!m.skip && m.onlyUpdate && !seen[m.extId]) m.skip = 'cashout sem a aposta original';
    if (m.skip) { skipped[m.skip] = (skipped[m.skip] || 0) + 1; if (m.skip === 'status desconhecido') unknown.add(String(m.statusName)); }
    else bets.push(m);
  }
  let balance = null;
  try { balance = await readBalance(client, account.currency); } catch (e) { log('Saldo não lido: ' + describe(e) + '.'); }

  const rate = deps.rate || makeRates(deps.fetch);
  // A API mostra todas as apostas em aberto (pendentes antigas pelo betIds): a lista das em aberto está completa.
  // Cassino da Cloudbet: a API não mostra; a extensão lê a página de transações do site na leitura que o Lucas pede e
  // guarda em monitor/state (fora:cloudbet:<conta>, stake.mjs). Vale como "a casa mostrou o cassino" por 24 h.
  const fora = state[`fora:${stateKey}`] || null;
  const agora = deps.now || Date.now();
  const n = await runCollector({ key: stateKey, account, bets, balance, store, state, rate, source: 'api', now: deps.now, conciliar, abertasCompletas: true,
    movimentos: (fora && Array.isArray(fora.movs) && fora.movs) || [], cassinoVisivel: !!(fora && fora.cassino && agora - Number(fora.em) < 864e5) });
  // No PC: datas dos jogos das fichas da Cloudbet, para a correção das fichas antigas (corrigir-datas.mjs).
  if (env.MONITOR_PASTA || env.LOCALAPPDATA) {
    const { arquivoDatas, guardarDatasJogos } = await import('./datas.mjs');
    guardarDatasJogos(arquivoDatas(env.MONITOR_PASTA || (await import('node:path')).join(env.LOCALAPPDATA, 'GestaoApostas')), n.datasJogo);
  }
  const parts = [`${raw.length} lidas na casa`, `${n.novas} novas`, `${n.casadas} casadas com fichas existentes`, `${n.atualizadas} atualizadas`,
    `${n.conferir} para conferir`, `${n.adiadas} adiadas (sem cotação agora)`, `saldo ${n.saldo ? 'lido' : 'não lido'}`];
  Object.entries(skipped).forEach(([k, v]) => parts.push(`${v} ignoradas (${k})`));
  if (textoConciliacao(n.conciliacao)) parts.push(textoConciliacao(n.conciliacao));
  log(`${prev.full ? '' : 'Primeira importação. '}Cloudbet: ${parts.join(' · ')}.`);
  if (unknown.size) log('Status que o coletor ainda não conhece: ' + [...unknown].join(', ') + '.');

  if (avisos) {
    let texto = null;
    try {
      texto = await avisosDaColeta({ store, conta: account.name || account.house, account, lidas: raw.length, rate,
        n, primeira: !prev.full, state, now: deps.now || Date.now() });
    } catch (e) {
      log('Avisos não montados: ' + describe(e) + '.');
    }
    await avisos.sucesso(texto);
  }
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then((code) => process.exit(code), (e) => { console.log('Falhou: ' + describe(e) + '.'); process.exit(1); });
}
