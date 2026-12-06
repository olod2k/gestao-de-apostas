// Coletor da 4casters (exchange de apostas, 4casters.io), pela API oficial (docs.4casters.io), no PC do Lucas, como o
// da Cloudbet: o Agendador de Tarefas do Windows roda este arquivo a cada 30 min (robo/rodar-4casters.ps1).
// Só LÊ: saldo (GET /user/getMe), apostas casadas em aberto (GET /user/getMatchedBets) e liquidadas
// (GET /user/v2/getGradedSince). A chave da 4casters também deixa apostar (não existe chave "só leitura"), mas este
// coletor nunca chama nenhum endereço de apostar, editar ou cancelar ordem.
// O registro (%LOCALAPPDATA%\GestaoApostas\4casters.log) só tem contagens, nunca valores, eventos ou IDs.
//
// Como a exchange funciona, e como vira ficha:
// - Cada linha da API é um pedaço casado ("fill", txID) de uma ordem (id). Uma ordem pode casar aos pedaços, com
//   várias pessoas, então a ficha é por ORDEM: soma dos pedaços. Enquanto a ordem está em aberto ela pode crescer; a
//   "marca" (pedaços e valor) avisa o runCollector, que atualiza a stake da ficha.
// - Odds americanas. A comissão (1% de quem pega a ordem) entra no risco e sai do ganho: risk = stake + comissão,
//   win = ganho já sem a comissão, result = lucro líquido. A ficha usa stake = risk e odd = 1 + win/risk, a única odd
//   que dá o lucro exato no calcProfit do app (green: +win; red: −risk). Por isso oddExata: vale também na ficha que o
//   Lucas já tinha feito à mão.
// - Valores em dólar (a 4casters não manda moeda; o site mostra $): conversão para R$ pela cotação USDT do minuto.
//
// Variáveis de ambiente: FOURCASTERS_API_KEY, FIREBASE_EMAIL e FIREBASE_PASSWORD (Gerenciador de Credenciais do
// Windows, via rodar-4casters.ps1), TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID e MONITOR_AVISOS_ARQUIVO (avisos), e
// MONITOR_MODO: vazio (tarefa agendada), "simular" (instalador: mostra o que faria, sem gravar) ou "confirmar"
// (instalador: o Lucas conferiu a simulação; grava). Na primeira vez a tarefa agendada também só simula.
import { pathToFileURL } from 'node:url';
import { runCollector, makeRates, msDe, idFixo, localDate } from './comum.mjs';
import { signIn, openRestStore } from './firestore-rest.mjs';
import { openAvisos, avisosDaColeta, tecladoDaColeta } from './avisos.mjs';
import { sportLabel, describe as descreverComum, isGrave as graveComum } from './cloudbet.mjs';
import { contaNova, soLeitura, linhasDoPlano } from './leitura.mjs';
import { conciliar, textoConciliacao } from './conciliacao.mjs';

export const CASA = '4casters';
const BASE = 'https://api.4casters.io';
const GAP_MS = 600;            // getGradedSince aceita 10 chamadas a cada 5 s
const MAX_PAGINAS = 300;       // 100 liquidadas por página
const MARGEM_MS = 3 * 864e5;   // relê as liquidadas dos 3 dias antes do ponto salvo (regrade, atraso da casa)
const DESDE_PADRAO = '2018-01-01T00:00:00.000Z';
const MOEDA = 'USD';
// Saída de "simular" no instalador: o Lucas vê a simulação. No modo da tarefa o registro só leva contagens.
export const SIMULACAO_PRECISA_CONFIRMAR = 10;

export class FourcastersError extends Error {
  constructor(status, codigo = '') { super('4casters HTTP ' + status); this.status = status; this.codigo = codigo; }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Cliente só de leitura. A chave vai no cabeçalho Authorization (sem "Bearer", que é opcional).
export function makeClient(chave, fetchFn = globalThis.fetch, { gap = GAP_MS } = {}) {
  const headers = { Authorization: chave, accept: 'application/json' };
  let ultima = 0;
  async function call(caminho, retry = true) {
    const espera = ultima + gap - Date.now();
    if (espera > 0) await sleep(espera);
    ultima = Date.now();
    let res;
    try {
      res = await fetchFn(BASE + caminho, { method: 'GET', headers, signal: AbortSignal.timeout(20000) });
    } catch (e) {
      throw new FourcastersError(0);
    }
    if (res.status === 429 && retry) {
      const depois = Number(res.headers && res.headers.get && res.headers.get('retry-after'));
      await sleep(Number.isFinite(depois) && depois > 0 && depois <= 30 ? depois * 1000 : gap * 5);
      return call(caminho, false);
    }
    let j = null;
    try { j = await res.json(); } catch (e) { j = null; }
    if (!res.ok) {
      // Só o nome do erro (ex.: ApiKeyExpired), nunca a mensagem inteira.
      const c = j && (j.error || j.code || j.errorCode || (j.data && j.data.error));
      throw new FourcastersError(res.status, typeof c === 'string' && /^[A-Za-z]{3,40}$/.test(c) ? c : '');
    }
    return j && typeof j === 'object' && 'data' in j ? j.data : j;
  }
  return {
    me: () => call('/user/getMe'),
    casadas: () => call('/user/getMatchedBets'),
    liquidadas: ({ desde, cursor }) => call('/user/v2/getGradedSince?' + (cursor ? 'cursor=' + encodeURIComponent(cursor) : 'since=' + encodeURIComponent(desde))),
  };
}

// Liquidadas desde "desde" (ISO), da mais velha para a mais nova, seguindo o cursor.
export async function lerLiquidadas(client, desde) {
  const linhas = [];
  let cursor = null, ate = null;
  for (let p = 0; p < MAX_PAGINAS; p++) {
    const r = (await client.liquidadas(cursor ? { cursor } : { desde })) || {};
    if (Array.isArray(r.graded)) linhas.push(...r.graded);
    if (r.settledThrough) ate = r.settledThrough;
    if (!r.hasMore || !r.cursor) break;
    cursor = r.cursor;
  }
  return { linhas, ate };
}

/* ------------------------------------------------------------------
   Pedaços da API → apostas do contrato comum (comum.mjs)
   ------------------------------------------------------------------ */
const num = (v) => { const x = Number(v); return Number.isFinite(x) ? x : 0; };
const txt = (v) => String(v ?? '').replace(/\s+/g, ' ').trim();
const idTxt = (v) => (v && typeof v === 'object' ? '' : txt(v));
const br = (v) => String(v).replace('.', ',');
const comSinal = (v) => { const x = Number(v); return Number.isFinite(x) ? (x > 0 ? '+' : '') + br(x) : br(v); };

export function decimalDaAmericana(o) {
  const x = Number(o);
  if (!Number.isFinite(x) || x === 0) return 0;
  return x > 0 ? 1 + x / 100 : 1 + 100 / Math.abs(x);
}

const RESULTADO = { winner: 'win', loser: 'loss', 'half-win': 'halfwin', 'half-loss': 'halfloss', refunded: 'void', refund: 'void', push: 'void' };

// Um pedaço → { ordem, tx, risco, ganho, retorno, status, ... } (ou { quebrado }).
export function pedaco(f) {
  const tx = idTxt(f && f.txID);
  const ordem = idTxt(f && f.id) || tx;
  const jogo = f && f.game && typeof f.game === 'object' && !f.game.error ? f.game : null;
  if (!ordem) return { quebrado: true };
  const valor = num(f.bet);
  const risco = num(f.risk) || valor;
  const ganho = f.win != null && f.win !== '' ? num(f.win) : valor * Math.max(0, decimalDaAmericana(f.odds) - 1);
  let status = 'pendente', retorno = 0;
  if (f.cancelled || f.adminRefund) { status = 'void'; retorno = risco; }
  else if (f.graded) {
    status = RESULTADO[txt(f.outcome).toLowerCase()] || (f.result != null && f.result !== '' ? 'outro' : 'pendente');
    // result = lucro líquido assinado; o retorno é o risco mais ele.
    if (f.result != null && f.result !== '') retorno = Math.max(0, risco + num(f.result));
    else if (status === 'win') retorno = risco + ganho;
    else if (status === 'void') retorno = risco;
    else if (status === 'halfwin') retorno = risco + ganho / 2;
    else if (status === 'halfloss') retorno = risco / 2;
  }
  const quando = Date.parse(f.createdAt || f.matchedTime);
  return { ordem, tx, valor, risco, ganho, retorno, status, quando, jogo, f, quebrado: !jogo || !(risco > 0) };
}

function nomeDe(jogo, id) {
  const p = ((jogo && jogo.participants) || []).find((x) => x && idTxt(x.id) === idTxt(id));
  return p ? txt(p.longName || p.shortName) : '';
}
// "Mandante x Visitante", como no resto do app (a 4casters manda o visitante primeiro).
export function eventoDe(jogo) {
  if (!jogo) return '';
  const ps = (jogo.participants || []).filter(Boolean);
  const casa = ps.find((p) => p.homeAway === 'home'), fora = ps.find((p) => p.homeAway === 'away');
  const nome = (p) => txt(p.longName || p.shortName);
  if (casa && fora && nome(casa) && nome(fora)) return `${nome(casa)} x ${nome(fora)}`;
  if (ps.length === 2 && nome(ps[0]) && nome(ps[1])) return `${nome(ps[1])} x ${nome(ps[0])}`;
  return txt(jogo.eventName) || txt(jogo.tournamentName) || ps.map(nome).filter(Boolean).join(' x ');
}
const UM_X_DOIS = { home: 'casa', away: 'fora', draw: 'Empate', tie: 'Empate' };
export function mercadoDe(f, jogo) {
  const tipo = txt(f.type).toLowerCase();
  const time = nomeDe(jogo, f.participantID);
  let m;
  if (tipo === 'moneyline' || tipo === 'outright') m = `Vencedor: ${time || txt(jogo && jogo.eventName)}`;
  else if (tipo === 'spread') m = `Handicap: ${time}${f.spread != null && f.spread !== '' ? ` (${comSinal(f.spread)})` : ''}`;
  else if (tipo === 'total') m = `Total: ${/under/i.test(f.OU || f.side) ? 'Menos de' : 'Mais de'} ${br(f.total)}`;
  else if (tipo === 'moneyline1x2') {
    const alvo = txt(f.market);
    const ps = (jogo && jogo.participants) || [];
    const lado = UM_X_DOIS[alvo.toLowerCase()];
    const nome = lado === 'casa' ? txt((ps.find((p) => p && p.homeAway === 'home') || {}).longName)
      : lado === 'fora' ? txt((ps.find((p) => p && p.homeAway === 'away') || {}).longName) : lado || nomeDe(jogo, alvo) || alvo;
    m = `Resultado final: ${nome || alvo}${f.side === 'no' ? ' (contra)' : ''}`;
  } else m = [txt(f.type), time].filter(Boolean).join(': ');
  const periodo = txt(jogo && jogo.periodName);
  if (periodo && !/^(full ?game|game|match|ft|full time)$/i.test(periodo)) m += ` (${periodo})`;
  return m;
}

// Pedaços da mesma ordem → uma aposta. Devolve { bets, ignoradas, lidas }.
export function montarApostas(linhas) {
  const porTx = new Map();
  for (const f of linhas) {
    if (!f || typeof f !== 'object') continue;
    const p = pedaco(f);
    const k = p.tx || p.ordem || Math.random().toString(36);
    const antes = porTx.get(k);
    if (!antes || (!antes.f.graded && f.graded)) porTx.set(k, p); // a linha liquidada vale mais que a em aberto
  }
  const ordens = new Map();
  for (const p of porTx.values()) {
    const k = p.ordem || p.tx;
    if (!ordens.has(k)) ordens.set(k, []);
    ordens.get(k).push(p);
  }
  const bets = [], ignoradas = {};
  const ignorar = (m) => { ignoradas[m] = (ignoradas[m] || 0) + 1; };
  for (const [ordem, ps] of ordens) {
    if (!ordem || ps.every((p) => !(p.risco > 0))) { ignorar('incompletas'); continue; }
    const risco = ps.reduce((s, p) => s + p.risco, 0);
    const ganho = ps.reduce((s, p) => s + p.ganho, 0);
    const valor = ps.reduce((s, p) => s + p.valor, 0);
    const quando = Math.min(...ps.map((p) => p.quando).filter(Number.isFinite));
    if (!Number.isFinite(quando)) { ignorar('sem data'); continue; }
    const base = ps.find((p) => p.jogo) || ps[0];
    const jogo = base.jogo;
    const statuses = new Set(ps.map((p) => p.status));
    let status, revisar = ps.some((p) => p.quebrado);
    if (statuses.has('pendente')) status = 'pendente';
    else if (statuses.size === 1 && !statuses.has('outro')) status = [...statuses][0];
    else { status = 'cashout'; revisar = true; } // pedaços com resultados diferentes: entra com o retorno real, para conferir
    const odd = Number((1 + ganho / risco).toFixed(8));
    const retorno = status === 'pendente' ? 0 : Number(ps.reduce((s, p) => s + p.retorno, 0).toFixed(8));
    const event = eventoDe(jogo);
    bets.push({
      extId: ordem, placedAt: quando, event, market: jogo ? mercadoDe(base.f, jogo) : '',
      sport: jogo && jogo.sport ? sportLabel(txt(jogo.sport).toLowerCase().replace(/\s+/g, '-')) : '',
      competition: txt(jogo && jogo.league), odd, currency: MOEDA, stake: Number(risco.toFixed(8)), payout: retorno, status,
      marca: `${ps.length}p${valor.toFixed(2)}`, oddExata: true,
      eventAt: (jogo && msDe(jogo.start || jogo.startTime || jogo.gameStart || jogo.startDate || jogo.date)) || undefined, // hora do jogo
      review: revisar || !event || undefined,
    });
  }
  return { bets, ignoradas, lidas: bets.length + Object.values(ignoradas).reduce((s, v) => s + v, 0) };
}

// Datas dos jogos de todas as ordens desde a abertura da conta → { idDaFicha: 'AAAA-MM-DD' } (correção das fichas
// antigas, corrigir-datas.mjs). Só lê.
export async function datasDosJogos(client, house) {
  const me = (await client.me()) || {};
  const user = me.user || me;
  const desde = Number.isFinite(Date.parse(user.createdAt)) ? new Date(Date.parse(user.createdAt) - 864e5).toISOString() : DESDE_PADRAO;
  const { linhas } = await lerLiquidadas(client, desde);
  const abertas = (await client.casadas()) || {};
  const { bets } = montarApostas([...(Array.isArray(abertas.matchedBets) ? abertas.matchedBets : []), ...linhas]);
  return Object.fromEntries(bets.filter((b) => b.eventAt > 0).map((b) => [idFixo(house, b.extId), localDate(b.eventAt)]));
}

/* ------------------------------------------------------------------
   Erros (frases sem valores nem IDs) e execução
   ------------------------------------------------------------------ */
export function describe(e) {
  if (e instanceof FourcastersError) {
    if (e.status === 0) return 'a 4casters não respondeu';
    if (e.codigo === 'ApiKeyExpired') return 'a chave de API da 4casters venceu: crie outra em 4casters.io (My Account → Security → API Keys) e rode o instalar-4casters.ps1 -TrocarChave';
    if (e.codigo === 'ApiKeyIpNotAllowed') return 'a chave da 4casters não aceita esta internet (restrição de IP na chave): crie uma chave sem restrição de IP e rode o instalar-4casters.ps1 -TrocarChave';
    if (e.codigo === 'AccountFrozen') return 'a 4casters diz que a conta está congelada (HTTP 403)';
    if (e.status === 401) return 'a 4casters recusou a chave (HTTP 401): confira a chave e rode o instalar-4casters.ps1 -TrocarChave';
    if (e.status === 403) return 'a 4casters recusou a chamada (HTTP 403)' + (e.codigo ? ' ' + e.codigo : '');
    if (e.status === 429) return 'a 4casters pediu para esperar (HTTP 429)';
    return `a 4casters respondeu HTTP ${e.status}`;
  }
  return descreverComum(e);
}
export function isGrave(e) {
  if (e instanceof FourcastersError) return e.status === 401 || e.status === 403;
  return graveComum(e);
}

const contaDa4casters = (settings) => ((settings && settings.accounts) || []).filter((a) => a && /4\s*casters/i.test(a.house || ''))
  .sort((a, b) => (b.collector === 'api') - (a.collector === 'api'))[0] || null;

export async function main(env = process.env, deps = {}) {
  const log = deps.log || console.log;
  const modo = String(env.MONITOR_MODO || '').toLowerCase();
  if (!env.FOURCASTERS_API_KEY || !env.FIREBASE_EMAIL || !env.FIREBASE_PASSWORD) {
    log('Chaves não configuradas (FOURCASTERS_API_KEY e o login do app): rode o instalar-4casters.ps1. Nada a fazer.');
    return 0;
  }
  const avisos = deps.avisos !== undefined ? deps.avisos
    : openAvisos({ env, conta: 'Coletor da 4casters', fetchFn: deps.telegramFetch, log, now: deps.now ? () => deps.now : undefined });
  try {
    return await coletar(env, deps, { log, modo, avisos });
  } catch (e) {
    // Na simulação do instalador o Lucas está olhando a tela: não precisa do Telegram.
    if (avisos && modo !== 'simular') {
      try { await avisos.falha(describe(e), isGrave(e)); } catch (x) { /* o erro que importa é o da coleta */ }
    }
    throw e;
  }
}

async function coletar(env, deps, { log, modo, avisos }) {
  const client = deps.client || makeClient(env.FOURCASTERS_API_KEY, deps.fetch);
  // Primeiro a casa: chave errada aparece antes de mexer no app.
  const me = (await client.me()) || {};
  const user = me.user || me;
  let store = deps.store || openRestStore(await signIn({ email: env.FIREBASE_EMAIL, password: env.FIREBASE_PASSWORD, fetchFn: deps.firebaseFetch }));

  const settings = await store.monitorSettings();
  let account = contaDa4casters(settings);
  let criar = null;
  if (!account) {
    criar = await contaNova(store, settings, { nome: '4casters', moeda: MOEDA, coletor: 'api', agora: deps.now || Date.now() });
    account = criar.conta;
  }
  const key = `${CASA}:${account.id}`;
  const state = await store.state();
  const prev = state[key] || {};
  const primeira = !state[key];
  const ensaio = modo === 'simular' || (primeira && modo !== 'confirmar');
  const plano = [];
  if (ensaio) store = soLeitura(store, plano);
  else if (criar) await store.addMonitorAccount(account);

  const desde = prev.desde ? new Date(Date.parse(prev.desde) - MARGEM_MS).toISOString()
    : (Number.isFinite(Date.parse(user.createdAt)) ? new Date(Date.parse(user.createdAt) - 864e5).toISOString() : DESDE_PADRAO);
  const { linhas, ate } = await lerLiquidadas(client, desde);
  const abertas = (await client.casadas()) || {};
  const casadas = Array.isArray(abertas.matchedBets) ? abertas.matchedBets : [];
  const leitura = montarApostas([...casadas, ...linhas]);
  const saldo = Number(user.displayBalance);
  const balance = Number.isFinite(saldo) ? { amount: saldo, currency: MOEDA } : null;

  const rate = deps.rate || makeRates(deps.fetch);
  const n = await runCollector({ key, account, bets: leitura.bets, balance, store, state, rate,
    source: 'api', now: deps.now, extra: { desde: ate || prev.desde || null }, conciliar, abertasCompletas: true,
    cassinoVisivel: true }); // exchange só de esportes: não tem cassino nem turfe

  const partes = [`${leitura.lidas} apostas lidas na casa`, `${n.novas} novas`, `${n.casadas} casadas com fichas existentes`, `${n.atualizadas} atualizadas`,
    `${n.conferir} para conferir`, `${n.adiadas} adiadas (sem cotação agora)`, `saldo ${n.saldo ? 'lido' : 'não lido'}`];
  Object.entries(leitura.ignoradas).forEach(([k, v]) => partes.push(`${v} ignoradas (${k})`));
  if (!ensaio && textoConciliacao(n.conciliacao)) partes.push(textoConciliacao(n.conciliacao));
  if (criar) partes.push(ensaio ? 'conta "4casters principal" criada ao confirmar' : 'conta criada em Contas monitoradas');

  if (ensaio) {
    log(`SIMULAÇÃO (nada gravado). 4casters: ${partes.join(' · ')}.`);
    if (modo === 'simular') {
      // Só no instalador, na tela do Lucas (nunca no registro).
      const linhasPlano = linhasDoPlano(plano, leitura.bets);
      const mostrar = linhasPlano.slice(0, 40);
      if (criar) log(`Conta que vai ser criada: "${account.name}" (dólar), na banca "${criar.banca}".`);
      for (const l of mostrar) log(`  ${l.tipo === 'nova' ? 'ficha nova' : 'liga à sua ficha'}${l.conferir ? ' (conferir)' : ''}: ${l.texto}`);
      if (linhasPlano.length > mostrar.length) log(`  … e mais ${linhasPlano.length - mostrar.length}.`);
      return primeira ? SIMULACAO_PRECISA_CONFIRMAR : 0;
    }
    log('Primeira leitura: só simulação. Para conferir e gravar, rode o instalar-4casters.ps1.');
    return 0;
  }
  log(`${primeira ? 'Primeira importação. ' : ''}4casters: ${partes.join(' · ')}.`);
  // Datas dos jogos das fichas da 4casters, para a correção das fichas antigas (corrigir-datas.mjs).
  if (env.MONITOR_PASTA || env.LOCALAPPDATA) {
    const { arquivoDatas, guardarDatasJogos } = await import('./datas.mjs');
    guardarDatasJogos(arquivoDatas(env.MONITOR_PASTA || (await import('node:path')).join(env.LOCALAPPDATA, 'GestaoApostas')), n.datasJogo);
  }

  if (avisos) {
    let texto = null;
    try {
      texto = await avisosDaColeta({ store, conta: account.name || account.house, account, lidas: leitura.lidas, rate,
        n, primeira, state, now: deps.now || Date.now() });
    } catch (e) {
      log('Avisos não montados: ' + describe(e) + '.');
    }
    await avisos.sucesso(texto, tecladoDaColeta(account, n));
  }
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then((code) => process.exit(code), (e) => { console.log('Falhou: ' + describe(e) + '.'); process.exit(1); });
}
