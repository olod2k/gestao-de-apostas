// Coletor da Cloudbet (fase 2 do docs/monitor.md). Roda a cada 15 min: no PC do Lucas (plano B, robo/) ou no GitHub Actions.
// Só LÊ, pela API oficial (chave de Trading): histórico de apostas e saldo. Nunca chama o endpoint de apostar.
// Os logs do Actions são públicos: este script só imprime contagens, nunca valores, eventos, saldos ou IDs.
//
// Variáveis de ambiente:
// - CLOUDBET_API_KEY (sempre);
// - no PC: FIREBASE_EMAIL e FIREBASE_PASSWORD (login do app; vêm do Gerenciador de Credenciais do Windows) e MONITOR_DNS=1;
// - no GitHub: FIREBASE_SERVICE_ACCOUNT (JSON) e FIREBASE_UID (GitHub Secrets).
// A conta vem de Banca e dados → Contas monitoradas (casa "Cloudbet", coletor "API oficial").
import { pathToFileURL } from 'node:url';
import { runCollector, makeRates, splitEvent, FINAL } from './comum.mjs';
import { LoginError, FirestoreRestError, signIn, openRestStore } from './firestore-rest.mjs';

const BASE = 'https://sports-api.cloudbet.com/pub';
const LIMIT = 50;
const MAX_PAGES = 200;

export class CloudbetError extends Error {
  constructor(status) { super('Cloudbet HTTP ' + status); this.status = status; }
}

export function makeClient(apiKey, fetchFn = globalThis.fetch) {
  const headers = { 'X-API-Key': apiKey, accept: 'application/json' };
  async function call(method, path, body) {
    let res;
    try {
      res = await fetchFn(BASE + path, {
        method,
        headers: body ? Object.assign({ 'content-type': 'application/json' }, headers) : headers,
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(20000),
      });
    } catch (e) {
      throw new CloudbetError(0);
    }
    if (!res.ok) throw new CloudbetError(res.status);
    return res.json();
  }
  // O cliente de referência da Cloudbet usa GET /v4; a wiki mostra /v3 (GET e POST). Tenta nessa ordem e guarda o que respondeu.
  const VARIANTS = [['GET', '/v4/bets/history'], ['GET', '/v3/bets/history'], ['POST', '/v3/bets/history']];
  let variant = null;
  return {
    async history(offset) {
      const q = `?limit=${LIMIT}&offset=${offset}`;
      let last;
      for (const v of variant ? [variant] : VARIANTS) {
        try {
          const r = await call(v[0], v[1] + q, v[0] === 'POST' ? {} : undefined);
          variant = v;
          return r;
        } catch (e) {
          last = e;
          if (!(e instanceof CloudbetError) || ![404, 405].includes(e.status)) throw e;
        }
      }
      throw last;
    },
    currencies: () => call('GET', '/v1/account/currencies'),
    balance: (currency) => call('GET', `/v1/account/currencies/${encodeURIComponent(currency)}/balance`),
  };
}

const statusOf = (v) => String(v || '').split('|')[0];
const isDescending = (bets) => {
  const t = bets.map((b) => Date.parse(b.createTime)).filter(Number.isFinite);
  for (let i = 1; i < t.length; i++) if (t[i] > t[i - 1]) return false;
  return true;
};

// Lê o histórico da mais recente para a mais antiga. Depois da primeira importação completa, para quando
// já achou todas as pendentes e chegou numa página só com apostas liquidadas que já tinha visto.
export async function readHistory(client, seen = {}, full = false) {
  const pending = new Set(Object.keys(seen).filter((id) => statusOf(seen[id]) === 'pendente'));
  const all = [];
  let desc = null;
  for (let page = 0, offset = 0; page < MAX_PAGES; page++, offset += LIMIT) {
    const r = await client.history(offset);
    const bets = Array.isArray(r && r.bets) ? r.bets : [];
    all.push(...bets);
    bets.forEach((b) => pending.delete(String(b.referenceId)));
    const total = Number(r && r.totalBets);
    if (bets.length < LIMIT || (Number.isFinite(total) && offset + bets.length >= total)) break;
    if (desc === null) desc = isDescending(all);
    if (full && desc && !pending.size && bets.every((b) => FINAL.has(statusOf(seen[String(b.referenceId)])))) break;
  }
  return all;
}

// Status da Cloudbet → resultado do app. PARTIAL (dead heat) entra como cashout com o retorno real.
const STATUS = {
  ACCEPTED: 'pendente', WIN: 'win', LOSS: 'loss', PUSH: 'void', HALF_WIN: 'halfwin', HALF_LOSS: 'halfloss',
  PARTIAL: 'cashout', CASHED_OUT: 'cashout', CASHOUT: 'cashout', VOID: 'void', CANCELLED: 'void', CANCELED: 'void',
};
// Recusadas ou ainda em processamento: não viram ficha (PENDING_ACCEPTANCE é relido na próxima execução).
const NOT_A_BET = new Set(['PENDING_ACCEPTANCE', 'INTERNAL_SERVER_ERROR', 'DUPLICATE_REQUEST', 'MALFORMED_REQUEST', 'PRICE_ABOVE_MARKET',
  'INSUFFICIENT_FUNDS', 'STAKE_ABOVE_MAX', 'STAKE_BELOW_MIN', 'LIABILITY_LIMIT_EXCEEDED', 'MARKET_SUSPENDED', 'RESTRICTED',
  'VERIFICATION_REQUIRED', 'REJECTED']);

const SPORTS = {
  soccer: 'Futebol', basketball: 'Basquete', tennis: 'Tênis', 'american-football': 'Futebol Americano', volleyball: 'Vôlei',
  mma: 'MMA', 'ice-hockey': 'Hóquei no Gelo', baseball: 'Beisebol', 'table-tennis': 'Tênis de Mesa', handball: 'Handebol',
  boxing: 'Boxe', 'rugby-union': 'Rúgbi', 'rugby-league': 'Rúgbi', cricket: 'Críquete', darts: 'Dardos', snooker: 'Sinuca',
  futsal: 'Futsal', 'beach-volleyball': 'Vôlei de Praia', golf: 'Golfe', 'formula-1': 'Fórmula 1', motorsport: 'Automobilismo',
  cycling: 'Ciclismo', 'aussie-rules': 'Futebol Australiano',
};
const humanize = (s) => { const t = String(s || '').replace(/[_-]+/g, ' ').trim(); return t ? t[0].toUpperCase() + t.slice(1) : ''; };
export const sportLabel = (k) => (/^esport/i.test(k || '') ? 'eSports' : SPORTS[k] || humanize(k));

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

// Aposta da Cloudbet → contrato comum (comum.mjs). Devolve { skip } quando não vira ficha.
export function mapBet(b) {
  const status = STATUS[b.status];
  if (!status) return { skip: NOT_A_BET.has(b.status) ? 'recusadas' : 'status desconhecido', statusName: b.status };
  if (/^PLAY_/i.test(b.currency || '')) return { skip: 'dinheiro de teste' };
  const placedAt = Date.parse(b.createTime);
  const odd = Number(b.price), stake = Number(b.stake);
  if (!b.referenceId || !Number.isFinite(placedAt) || !(odd >= 1) || !(stake > 0)) return { skip: 'incompletas' };
  const ev = splitEvent(b.eventName);
  const lay = String(b.side || '').toUpperCase() === 'LAY';
  return {
    extId: String(b.referenceId), placedAt, event: String(b.eventName || ''),
    market: (lay ? 'Contra: ' : '') + marketLabel(b.marketUrl, ev), sport: sportLabel(b.sportsKey),
    odd, currency: String(b.currency || '').toUpperCase(), stake, payout: Number(b.returnAmount) || 0, status,
    review: lay || undefined,
  };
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
    return `o Firestore respondeu HTTP ${e.status}`;
  }
  if (e && e.code === 7) return 'o Firestore negou acesso (código 7): confira os papéis da conta de serviço';
  if (e && e.code === 16) return 'o Firestore não aceitou a conta de serviço (código 16): confira o segredo FIREBASE_SERVICE_ACCOUNT';
  if (e && typeof e.code === 'number') return `erro do Firestore (código ${e.code})`;
  return (e && e.name) || 'erro desconhecido';
}

export async function main(env = process.env, deps = {}) {
  const log = deps.log || console.log;
  const key = env.CLOUDBET_API_KEY, sa = env.FIREBASE_SERVICE_ACCOUNT, uid = env.FIREBASE_UID;
  const login = !!(env.FIREBASE_EMAIL && env.FIREBASE_PASSWORD);
  if (!key || !(login || (sa && uid))) {
    log('Segredos ainda não configurados (CLOUDBET_API_KEY e o acesso ao Firebase). Nada a fazer.');
    return 0;
  }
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

  const raw = await readHistory(client, prev.seen || {}, !!prev.full);
  const skipped = {}, unknown = new Set(), bets = [];
  for (const r of raw) {
    const m = mapBet(r);
    if (m.skip) { skipped[m.skip] = (skipped[m.skip] || 0) + 1; if (m.skip === 'status desconhecido') unknown.add(String(m.statusName)); }
    else bets.push(m);
  }
  let balance = null;
  try { balance = await readBalance(client, account.currency); } catch (e) { log('Saldo não lido: ' + describe(e) + '.'); }

  const n = await runCollector({ key: stateKey, account, bets, balance, store, state, rate: deps.rate || makeRates(deps.fetch), source: 'api', now: deps.now });
  const parts = [`${raw.length} lidas na casa`, `${n.novas} novas`, `${n.casadas} casadas com fichas existentes`, `${n.atualizadas} atualizadas`,
    `${n.conferir} para conferir`, `${n.adiadas} adiadas (sem cotação agora)`, `saldo ${n.saldo ? 'lido' : 'não lido'}`];
  Object.entries(skipped).forEach(([k, v]) => parts.push(`${v} ignoradas (${k})`));
  log(`${prev.full ? '' : 'Primeira importação. '}Cloudbet: ${parts.join(' · ')}.`);
  if (unknown.size) log('Status que o coletor ainda não conhece: ' + [...unknown].join(', ') + '.');
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then((code) => process.exit(code), (e) => { console.log('Falhou: ' + describe(e) + '.'); process.exit(1); });
}
