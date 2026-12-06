// Programa do PC da extensão do Chrome (fases 4 e 5 do docs/monitor.md): Stake, Duel, Weiss, Betrebels, Melbet, MyStake e 1win. Todas são lidas pela
// extensão "Gestão de Apostas - Leitor de apostas" no Chrome do Lucas (robo/extensao): a Stake barra navegador controlado
// por programa (anti-robô), a Duel o Lucas preferiu pela extensão (ela tem um antifraude que percebe robô) e a Weiss
// entra pelo Google, que costuma recusar login em navegador controlado por programa. Quando ele
// abre a página de apostas da casa, a extensão copia as listas de apostas que a própria página recebeu e manda para
// este programa pelo canal "native messaging" do Chrome. A extensão não faz nenhum pedido às casas (a política dela
// bloqueia qualquer conexão), então é impossível apostar, sacar ou mudar configuração por ela. A senha das casas nunca
// passa aqui. (O nome stake.mjs e o do canal, br.gestaoapostas.stake, ficaram da fase 4, para não mexer no instalado.)
//
// O Chrome abre este programa (stake-host.bat → node stake.mjs) a cada página lida, manda UMA mensagem e espera UMA
// resposta:
//   { tipo: 'ping' }                                                       → { ok, versao }
//   { tipo: 'apostas', casa?, paginas: [{ pagina, respostas, saldo?, extras? }], confirmar? } → { ok, contagens..., ensaio?, plano? } ou { ok: false, erro }
//   { tipo: 'semLogin', casa }                                             → { ok, enviado } (aviso no Telegram, no máximo 1 por dia e casa)
// casa = 'stake' (padrão), 'duel', 'weiss', 'betrebels', 'melbet', 'mystake', 'onewin' (1win) ou 'cloudbet' (só as transações
// do site; as apostas da Cloudbet vêm pela API, cloudbet.mjs). extras = páginas de transações da casa, lidas antes das
// apostas na leitura que o Lucas pediu (transacoes.mjs): depósitos e saques entram em Saldo por casa sem perguntar e o
// cassino/"outros" vão para a conferência do saldo. saldo = { valor, moeda } lido no topo da página
// (Duel, Weiss, Betrebels, MyStake; moeda vazia = a da conta). Só a PRIMEIRA leitura de cada casa é simulação (a conta ainda
// não tem estado no monitor): nada é gravado, a resposta traz o "plano" e o Lucas confirma no botão da extensão, que manda
// as mesmas páginas de novo com confirmar: true. Depois disso toda leitura grava sozinha, sem perguntar (pedido do Lucas,
// 4/dez/2026): o que fica em dúvida entra com o selo "conferir", e nenhuma leitura apaga ficha nem junta duas fichas numa
// (isso continua sendo só com o OK dele, por fora). Casa sem conta em Contas monitoradas: a simulação mostra a conta que
// vai ser criada (banca das outras contas monitoradas, moeda da casa), e ela é criada ao confirmar.
//
// O login do app e o Telegram vêm do Gerenciador de Credenciais (robo/segredos.ps1, só para este processo).
// O registro (%LOCALAPPDATA%\GestaoApostas\stake.log, de todas as casas) só tem contagens.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { runCollector, makeRates, localDate } from './comum.mjs';
import { signIn, openRestStore } from './firestore-rest.mjs';
import { openAvisos, avisosDaColeta, tecladoDaColeta } from './avisos.mjs';
import { describe as descreverComum } from './cloudbet.mjs';
import { comCache, apagarCache } from './cache.mjs';
import { lerApostasStake } from './stake-leitor.mjs';
import { lerApostasDuel } from './duel-leitor.mjs';
import { lerApostasWeiss } from './weiss-leitor.mjs';
import { lerApostasMelbet } from './melbet-leitor.mjs';
import { lerApostasMyStake } from './mystake-leitor.mjs';
import { lerApostasOneWin } from './onewin-leitor.mjs';
import { makeTelegram, describeTelegram, esc, blocoTransacoes } from './avisos.mjs';
import { arquivoDatas, guardarDatasJogos } from './datas.mjs';
import { acharConta, contaNova, soLeitura, linhasDoPlano } from './leitura.mjs';
import { conciliar, textoConciliacao } from './conciliacao.mjs';
import { lerMovimentos, registrarTransacoes, textoTransacoes } from './transacoes.mjs';

// 7 = depósitos/saques e cassino lidos das casas, Cloudbet pelo site, sem o aprendizado da Marathonbet; 6 = 1win;
// 5 = MyStake; 4 = Melbet, aviso de login caído, saldo do topo da página e data do jogo
export const VERSAO = 7;
export const HOST = 'br.gestaoapostas.stake';
const MAX_MENSAGEM = 32 * 1024 * 1024;
const POR_PAGINA = 20; // a Stake mostra 20 apostas encerradas por página

// Casas lidas pela extensão. moeda = moeda da conta criada sozinha (a de cada aposta vem da própria aposta).
export const CASAS = {
  // "MyStake" é outra casa: a Stake é a conta cujo nome tem "stake" sem "my" logo antes.
  stake: { nome: 'Stake', re: /^(?!.*my\s*stake).*stake/i, ler: lerApostasStake, moeda: 'BRL', trava: 'stake.trava', avisos: 'avisos-stake.json' },
  duel: { nome: 'Duel', re: /duel/i, ler: lerApostasDuel, moeda: 'USD', trava: 'duel.trava', avisos: 'avisos-duel.json' },
  weiss: { nome: 'Weiss', re: /weiss/i, ler: lerApostasWeiss, moeda: 'USDT', trava: 'weiss.trava', avisos: 'avisos-weiss.json' },
  // Betrebels: mesma parte de esportes da Weiss (Altenar), mesmo leitor; conta em reais.
  betrebels: { nome: 'Betrebels', re: /bet\s*rebels/i, ler: lerApostasWeiss, moeda: 'BRL', trava: 'betrebels.trava', avisos: 'avisos-betrebels.json' },
  // Melbet: o endereço muda (espelhos), mas o histórico e o saldo vêm nos mesmos caminhos; conta em reais.
  melbet: { nome: 'Melbet', re: /mel\s*bet/i, ler: lerApostasMelbet, moeda: 'BRL', trava: 'melbet.trava', avisos: 'avisos-melbet.json' },
  // MyStake: esportes próprios num quadro do site; conta em reais.
  mystake: { nome: 'MyStake', re: /my\s*stake/i, ler: lerApostasMyStake, moeda: 'BRL', trava: 'mystake.trava', avisos: 'avisos-mystake.json' },
  // 1win: histórico pelo servidor de esportes dela (top-parser.com) e saldo pelo próprio site; conta em reais.
  onewin: { nome: '1win', re: /1\s*win/i, ler: lerApostasOneWin, moeda: 'BRL', trava: 'onewin.trava', avisos: 'avisos-onewin.json' },
};

export const pastaBase = (env = process.env) => env.MONITOR_PASTA || path.join(env.LOCALAPPDATA || '.', 'GestaoApostas');

/* ------------------------------------------------------------------
   Native messaging: 4 bytes de tamanho (little-endian) + JSON em UTF-8
   ------------------------------------------------------------------ */
export function lerMensagem(entrada = process.stdin) {
  return new Promise((resolve, reject) => {
    let buf = Buffer.alloc(0);
    const fim = (fn, v) => { entrada.off('data', onData); entrada.off('end', onEnd); entrada.off('error', reject); fn(v); };
    const onData = (c) => {
      buf = Buffer.concat([buf, c]);
      if (buf.length < 4) return;
      const n = buf.readUInt32LE(0);
      if (n > MAX_MENSAGEM) return fim(reject, new Error('mensagem grande demais'));
      if (buf.length < 4 + n) return;
      try { fim(resolve, JSON.parse(buf.subarray(4, 4 + n).toString('utf8'))); } catch (e) { fim(reject, new Error('mensagem inválida')); }
    };
    const onEnd = () => fim(reject, new Error('o Chrome fechou o canal'));
    entrada.on('data', onData);
    entrada.on('end', onEnd);
    entrada.on('error', reject);
  });
}
export function empacotar(obj) {
  const corpo = Buffer.from(JSON.stringify(obj), 'utf8');
  const cab = Buffer.alloc(4);
  cab.writeUInt32LE(corpo.length, 0);
  return Buffer.concat([cab, corpo]);
}

/* ------------------------------------------------------------------
   Registro (só contagens), trava e segredos
   ------------------------------------------------------------------ */
export function makeLog(arquivo) {
  return (linha) => {
    try {
      if (fs.existsSync(arquivo) && fs.statSync(arquivo).size > 1024 * 1024) fs.renameSync(arquivo, arquivo + '.antigo');
      const d = new Date();
      const carimbo = `${localDate(d.getTime())} ${d.toLocaleTimeString('pt-BR', { timeZone: 'America/Sao_Paulo', hour12: false })}`;
      fs.appendFileSync(arquivo, `${carimbo}  ${linha}\n`, 'utf8');
    } catch (e) { /* sem registro não para a leitura */ }
  };
}

export class OcupadoError extends Error { constructor() { super('outra leitura em andamento'); } }
const vivo = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
// Uma leitura por vez (duas páginas abertas juntas não gravam o estado uma por cima da outra).
export async function travar(arquivo, { esperarMs = 0, intervaloMs = 500 } = {}) {
  const fim = Date.now() + esperarMs;
  for (;;) {
    try {
      fs.writeFileSync(arquivo, JSON.stringify({ pid: process.pid, desde: Date.now() }), { flag: 'wx' });
      return () => { try { fs.unlinkSync(arquivo); } catch (e) { /* já saiu */ } };
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      let dono = null;
      try { dono = JSON.parse(fs.readFileSync(arquivo, 'utf8')); } catch (x) { /* arquivo pela metade */ }
      if (dono && (!vivo(dono.pid) || Date.now() - dono.desde > 15 * 60000)) { try { fs.unlinkSync(arquivo); } catch (x) { /* outro tirou */ } continue; }
      if (Date.now() >= fim) throw new OcupadoError();
      await new Promise((r) => setTimeout(r, intervaloMs));
    }
  }
}

// Login do app e Telegram, lidos do Gerenciador de Credenciais pelo robo/segredos.ps1 (a saída fica só na memória).
export function segredosDoCofre(env = process.env) {
  const ps = path.join(env.WINDIR || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const script = path.join(pastaBase(env), 'robo', 'segredos.ps1');
  const out = execFileSync(ps, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script],
    { encoding: 'utf8', windowsHide: true, timeout: 60000, stdio: ['ignore', 'pipe', 'ignore'] });
  const j = JSON.parse(out.replace(/^\uFEFF/, '').trim() || '{}');
  return { FIREBASE_EMAIL: j.email || '', FIREBASE_PASSWORD: j.senha || '', TELEGRAM_BOT_TOKEN: j.telegramToken || '', TELEGRAM_CHAT_ID: j.telegramChat || '' };
}

/* ------------------------------------------------------------------
   Leitura de uma ou mais páginas
   ------------------------------------------------------------------ */
export class SemContaError extends Error { constructor(nome = 'Stake') { super(`conta da ${nome} não cadastrada`); this.nome = nome; } }
export class SemLoginError extends Error { constructor() { super('login do app não guardado'); } }
export class CasaDesconhecidaError extends Error { constructor() { super('casa desconhecida'); } }

export function describe(e) {
  if (e instanceof SemContaError) return `Cadastre a conta da ${e.nome} no app: Banca e dados → Contas monitoradas, coletor "Extensão do Chrome"`;
  if (e instanceof SemLoginError) return 'O login do app não está guardado neste PC: rode o instalador (instalar-stake.ps1) de novo';
  if (e instanceof OcupadoError) return 'Outra página dessa casa ainda está sendo lida: espere uns segundos e tente de novo';
  if (e instanceof CasaDesconhecidaError) return 'A extensão mandou apostas de uma casa que este programa não conhece: rode o instalador de novo';
  return descreverComum(e);
}

// Login do app (deps.store nos testes).
async function abrirLoja(env, deps) {
  if (deps.store) return { store: deps.store, segredos: env };
  const segredos = Object.assign({}, env, (deps.segredos || segredosDoCofre)(env));
  if (!segredos.FIREBASE_EMAIL || !segredos.FIREBASE_PASSWORD) throw new SemLoginError();
  return { store: openRestStore(await signIn({ email: segredos.FIREBASE_EMAIL, password: segredos.FIREBASE_PASSWORD, fetchFn: deps.fetch })), segredos };
}
const extrasDe = (paginas) => paginas.flatMap((p) => (p && Array.isArray(p.extras) ? p.extras : []));

// Depósitos/saques novos lidos da casa, para a mensagem do Telegram.
async function avisarTransacoes({ avisos, conta, novas, log }) {
  if (!avisos || !novas || !novas.length) return;
  try { await avisos.sucesso(blocoTransacoes(conta, novas)); } catch (e) { log('Avisos não enviados: ' + describe(e) + '.'); }
}

// Cloudbet: as apostas e o saldo vêm pela API (coletor do PC, cloudbet.mjs); a extensão lê só a página de transações do
// site (a API não tem depósitos nem saques). Registra os depósitos/saques e guarda o cassino em monitor/state
// (fora:cloudbet:<conta>), que o coletor da API passa para a conferência do saldo.
const FORA_DIAS = 30;
async function receberCloudbet(msg, env, deps) {
  const log = deps.log || (() => {});
  const paginas = Array.isArray(msg.paginas) ? msg.paginas : [];
  const movs = lerMovimentos('cloudbet', extrasDe(paginas));
  const base = pastaBase(env);
  fs.mkdirSync(base, { recursive: true });
  const soltar = await travar(path.join(base, 'cloudbet-site.trava'), { esperarMs: deps.esperarMs ?? 60000 });
  try {
    const { store, segredos } = await abrirLoja(env, deps);
    const account = acharConta(await store.monitorSettings(), /cloudbet/i, 'api');
    if (!account) throw new SemContaError('Cloudbet');
    const now = deps.now || Date.now();
    const rate = deps.rate || makeRates(deps.fetch);
    const tx = await registrarTransacoes({ transacoes: movs.transacoes, account, store, rate, source: 'extensao' });
    // Cassino da Cloudbet (só os últimos 30 dias; o coletor soma cada um uma vez).
    const k = `fora:cloudbet:${account.id}`;
    const antes = movs.fora.length ? ((await store.state())[k] || {}) : {};
    const lista = [...new Map([...(antes.movs || []), ...movs.fora].map((m) => [m.id, m])).values()].filter((m) => m.em > now - FORA_DIAS * 864e5);
    store.saveState(k, { em: now, cassino: movs.cassino, movs: lista });
    await store.commit();
    const partes = [`${movs.transacoes.length} depósitos/saques na página`];
    if (textoTransacoes(tx)) partes.push(textoTransacoes(tx));
    if (movs.fora.length) partes.push(`${movs.fora.length} movimentos do cassino (só para a conferência do saldo)`);
    log(`Cloudbet (site): ${partes.join(' · ')}.`);
    const avisos = deps.avisos !== undefined ? deps.avisos
      : openAvisos({ env: Object.assign({}, segredos, { MONITOR_AVISOS_ARQUIVO: path.join(base, 'avisos-cloudbet-site.json') }), conta: 'Leitor da Cloudbet', fetchFn: deps.telegramFetch, log });
    await avisarTransacoes({ avisos, conta: account.name || account.house, novas: tx.novas, log });
    return { ok: true, lidas: 0, novas: 0, casadas: 0, atualizadas: 0, conferir: 0, adiadas: 0, ignoradas: {}, transacoes: resumoTx(tx, movs) };
  } finally {
    soltar();
  }
}
const resumoTx = (tx, movs) => ({ lidas: movs.transacoes.length, novas: tx ? tx.novas.length : 0, ligadas: tx ? tx.ligadas : 0, adiadas: tx ? tx.adiadas : 0,
  previstas: tx ? tx.previstas : 0, cassino: movs.fora.length });

// msg: { casa, pagina, respostas, confirmar } ou { casa, paginas: [{ pagina, respostas }], confirmar } (várias juntas).
export async function receberApostas(msg, env = process.env, deps = {}) {
  const log = deps.log || (() => {});
  const casa = msg.casa || 'stake';
  if (casa === 'cloudbet') return receberCloudbet(msg, env, deps);
  const c = CASAS[casa];
  if (!c || !Object.prototype.hasOwnProperty.call(CASAS, casa)) throw new CasaDesconhecidaError();
  const paginas = Array.isArray(msg.paginas) ? msg.paginas : [{ pagina: msg.pagina, respostas: msg.respostas }];
  const respostas = paginas.flatMap((p) => (p && Array.isArray(p.respostas) ? p.respostas : []));
  const leitura = c.ler(respostas);
  const movs = lerMovimentos(casa, extrasDe(paginas));
  const encerradas = paginas.some((p) => /\/settled/.test(String((p && p.pagina) || '')));

  const base = pastaBase(env);
  fs.mkdirSync(base, { recursive: true });
  const soltar = await travar(path.join(base, c.trava), { esperarMs: deps.esperarMs ?? 60000 });
  try {
    let { store, segredos } = await abrirLoja(env, deps);
    const settings = await store.monitorSettings();
    let account = acharConta(settings, c.re, 'extensao');
    let criar = null;
    if (!account) {
      // Casa ainda sem conta: o programa cria (na simulação, só mostra a que vai criar).
      if (typeof store.addMonitorAccount !== 'function') throw new SemContaError(c.nome);
      criar = await contaNova(store, settings, { nome: c.nome, moeda: c.moeda, coletor: 'extensao', agora: deps.now || Date.now() });
      account = criar.conta;
    }
    const key = `${casa}:${account.id}`;
    const state = await store.state();
    const prev = state[key] || {};
    const seen = prev.seen || {};
    let maisAntigas = false;
    if (casa === 'stake') {
      // Página de encerradas cheia e só com apostas que o monitor ainda não conhecia: pode haver mais antigas.
      const naPagina = leitura.bets.filter((b) => b.status !== 'pendente' && !b.semFicha);
      maisAntigas = encerradas && leitura.encerradas >= POR_PAGINA && naPagina.length > 0 && naPagina.every((b) => !seen[b.extId]);
    } else if (casa === 'duel') {
      // Duel: a lista "All" diz quantas apostas a casa tem; se for mais do que chegou, rolar a lista traz as outras.
      maisAntigas = leitura.total > leitura.lidas;
    } else {
      // Weiss e Betrebels: a Altenar diz se a página da lista é a última. MyStake: o Count da lista é maior que o que veio. 1win: o total da lista é maior.
      maisAntigas = !!leitura.maisPaginas;
    }
    // Simulação só na primeira leitura da casa; com estado da conta no monitor, grava direto (confirmar não importa).
    const ensaio = !state[key] && !msg.confirmar;
    const plano = [];
    // Simulação: cada página nova roda tudo de novo; o cache do PC evita reler as mesmas fichas (cota de leituras).
    // A leitura que grava lê tudo fresco e apaga o cache.
    const arquivoCache = path.join(base, `cache-${casa}.json`);
    let cache = null;
    if (ensaio) { cache = comCache(store, arquivoCache, deps.now || Date.now()); store = soLeitura(cache.store, plano); }
    else { apagarCache(arquivoCache); if (criar) await store.addMonitorAccount(account); }

    const moeda = String(account.currency || c.moeda).toUpperCase();
    let balance = leitura.saldos.find((s) => s.currency === moeda) || null;
    // Saldo lido no topo da página (Duel, Weiss, Betrebels): moeda vazia = a da conta; dólar e USDT valem o mesmo.
    const doTopo = paginas.map((p) => p && p.saldo).filter((s) => s && Number.isFinite(Number(s.valor))).pop();
    if (!balance && doTopo) {
      const cur = String(doTopo.moeda || '').toUpperCase() || moeda;
      const dolar = (x) => x === 'USD' || x === 'USDT';
      if (cur === moeda || (dolar(cur) && dolar(moeda))) balance = { amount: Number(doTopo.valor), currency: cur };
    }
    const rate = deps.rate || makeRates(deps.fetch);
    // Depósitos e saques lidos da casa: entram em Saldo por casa antes da conferência do saldo (que lê settings/houses).
    let tx = null;
    if (movs.transacoes.length) {
      try { tx = await registrarTransacoes({ transacoes: movs.transacoes, account, store, rate, source: 'extensao', ensaio }); }
      catch (e) { log('Depósitos/saques não registrados: ' + describe(e) + '.'); }
    }
    // Conciliação de saldo (fase 6): entre esta leitura e a anterior da mesma conta. leitura.abertas = a página mostrou a
    // lista das apostas em aberto (Stake: "Minhas apostas" em aberto, não as encerradas; Duel: filtro All/Open). As outras
    // abrem numa lista que traz as apostas novas (Weiss/Betrebels: lembram a aba "Aberto", a última que a extensão clica;
    // Melbet: o período até hoje; MyStake e 1win: todas), então valem como completas — se trouxeram alguma aposta (página
    // que chegou vazia pode ser a lista ainda carregando: MyStake, 5/dez/2026).
    const n = await runCollector({ key, account, bets: leitura.bets, balance, store, state, rate,
      source: 'extensao', duvida: 'mais-parecida', now: deps.now, conciliar, abertasCompletas: leitura.abertas ?? (leitura.lidas > 0),
      movimentos: movs.fora, cassinoVisivel: movs.cassino });

    const resp = { ok: true, ensaio, primeira: !state[key], lidas: leitura.lidas, novas: n.novas, casadas: n.casadas, atualizadas: n.atualizadas,
      conferir: n.conferir, adiadas: n.adiadas, ignoradas: leitura.ignoradas, saldo: n.saldo, maisAntigas };
    if (n.semMercado) resp.semMercado = n.semMercado;
    if (extrasDe(paginas).length) resp.transacoes = resumoTx(tx, movs);
    if (!ensaio && n.conciliacao && n.conciliacao.estado !== 'sem-saldo') resp.conciliacao = n.conciliacao.estado;
    if (n.mercados) resp.mercados = n.mercados;
    if (criar) resp.contaNova = { name: account.name, currency: account.currency, banca: criar.banca, criada: !ensaio };
    const partes = [`${leitura.lidas} lidas`, `${n.novas} novas`, `${n.casadas} casadas com fichas existentes`, `${n.atualizadas} atualizadas`,
      `${n.conferir} para conferir`, `${n.adiadas} adiadas (sem cotação agora)`];
    Object.entries(leitura.ignoradas).forEach(([k, v]) => partes.push(`${v} ignoradas (${k})`));
    if (criar) partes.push(ensaio ? 'conta nova (criada ao confirmar)' : 'conta criada em Contas monitoradas');
    if (n.mercados) partes.push(`${n.mercados} com o mercado completado`);
    if (textoTransacoes(tx)) partes.push(textoTransacoes(tx));
    if (movs.fora.length) partes.push(`${movs.fora.length} movimentos do cassino/outros (só para a conferência do saldo)`);
    if (!ensaio && textoConciliacao(n.conciliacao)) partes.push(textoConciliacao(n.conciliacao));
    log(`${ensaio ? 'SIMULAÇÃO (nada gravado). ' : ''}${c.nome}, ${paginas.length} ${paginas.length === 1 ? 'página' : 'páginas'}: ${partes.join(' · ')}.`);
    if (ensaio) { cache.salvar(); resp.plano = linhasDoPlano(plano, leitura.bets); return resp; }
    if (n.datas) resp.datas = n.datas;
    guardarDatasJogos(arquivoDatas(base), n.datasJogo); // para a correção das fichas antigas (corrigir-datas.mjs)

    // Avisos no Telegram iguais aos da Cloudbet (aposta nova, green/red, conferir, limites).
    const avisos = deps.avisos !== undefined ? deps.avisos
      : openAvisos({ env: Object.assign({}, segredos, { MONITOR_AVISOS_ARQUIVO: path.join(base, c.avisos) }), conta: `Leitor da ${c.nome}`, fetchFn: deps.telegramFetch, log });
    if (avisos) {
      try {
        const texto = await avisosDaColeta({ store, conta: account.name || account.house, account, lidas: leitura.lidas, rate,
          n, primeira: !prev.full, state, now: deps.now || Date.now(), transacoes: tx && tx.novas });
        await avisos.sucesso(texto, tecladoDaColeta(account, n));
      } catch (e) {
        log('Avisos não enviados: ' + describe(e) + '.');
      }
    }
    return resp;
  } finally {
    soltar();
  }
}

// Casa da extensão sem login numa leitura que o Lucas pediu: aviso no Telegram, no máximo um por dia e casa
// (arquivo login-avisos.json = { casa: 'AAAA-MM-DD' }).
export async function avisarSemLogin(casa, env = process.env, deps = {}) {
  const log = deps.log || (() => {});
  if (casa !== 'cloudbet' && !Object.prototype.hasOwnProperty.call(CASAS, casa)) throw new CasaDesconhecidaError();
  const base = pastaBase(env);
  fs.mkdirSync(base, { recursive: true });
  const arquivo = path.join(base, 'login-avisos.json');
  let feitos = {};
  try { feitos = JSON.parse(fs.readFileSync(arquivo, 'utf8')) || {}; } catch (e) { /* primeira vez */ }
  const hoje = localDate(deps.now || Date.now());
  if (feitos[casa] === hoje) return { ok: true, enviado: false };
  const segredos = deps.segredos === undefined && env.TELEGRAM_BOT_TOKEN ? env : Object.assign({}, env, (deps.segredos || segredosDoCofre)(env));
  if (!segredos.TELEGRAM_BOT_TOKEN || !segredos.TELEGRAM_CHAT_ID) return { ok: true, enviado: false, semTelegram: true };
  const nome = casa === 'cloudbet' ? 'Cloudbet' : CASAS[casa].nome;
  const tg = deps.telegram || makeTelegram({ token: segredos.TELEGRAM_BOT_TOKEN, chatId: segredos.TELEGRAM_CHAT_ID, fetchFn: deps.telegramFetch });
  try {
    // Betrebels e MyStake: a extensão abre a janela de login da própria casa (a da Betrebels já preenchida pelo Chrome).
    const como = casa === 'betrebels'
      ? 'toque em "Abrir só a Betrebels" na extensão: a janela de login abre já preenchida, é só apertar Login.'
      : casa === 'mystake'
      ? 'toque em "Abrir só a MyStake" na extensão: a janela de login da casa abre, é só entrar.'
      : `depois de entrar, toque em "Ler todas as casas agora".`;
    await tg.send(`🔑 <b>${esc(nome)}</b>: entre de novo no Chrome. A extensão não achou o login na ${esc(nome)}; ${como}`);
  } catch (e) {
    log(`Aviso de login da ${nome} não enviado: ${describeTelegram(e)}.`);
    return { ok: false, erro: 'O Telegram não aceitou o aviso agora.' };
  }
  feitos[casa] = hoje;
  fs.writeFileSync(arquivo, JSON.stringify(feitos));
  log(`${nome}: sem login no Chrome (aviso enviado no Telegram).`);
  return { ok: true, enviado: true };
}

export async function atender(msg, env = process.env, deps = {}) {
  const log = deps.log || (() => {});
  if (!msg || typeof msg !== 'object') return { ok: false, erro: 'Mensagem inválida.' };
  if (msg.tipo === 'ping') return { ok: true, versao: VERSAO };
  if (msg.tipo === 'semLogin') {
    try { return await avisarSemLogin(msg.casa, env, deps); } catch (e) { log('Aviso de login não enviado: ' + describe(e) + '.'); return { ok: false, erro: describe(e) + '.' }; }
  }
  if (msg.tipo !== 'apostas') return { ok: false, erro: 'Pedido desconhecido.' };
  try {
    return await receberApostas(msg, env, deps);
  } catch (e) {
    const frase = describe(e);
    log('Falhou: ' + frase + '.');
    return { ok: false, erro: frase + '.' };
  }
}

// node stake.mjs --testar (fim do instalador): confere o login do app e as contas das casas, mostrando na tela.
export async function testar(env = process.env, deps = {}) {
  const log = deps.log || console.log;
  try {
    let store = deps.store;
    if (!store) {
      const s = (deps.segredos || segredosDoCofre)(env);
      if (!s.FIREBASE_EMAIL || !s.FIREBASE_PASSWORD) throw new SemLoginError();
      store = openRestStore(await signIn({ email: s.FIREBASE_EMAIL, password: s.FIREBASE_PASSWORD, fetchFn: deps.fetch }));
      log(`     Login do app: ok. Telegram: ${s.TELEGRAM_BOT_TOKEN && s.TELEGRAM_CHAT_ID ? 'ligado' : 'desligado'}.`);
    }
    const settings = await store.monitorSettings();
    for (const c of Object.values(CASAS)) {
      const account = acharConta(settings, c.re, 'extensao');
      if (!account) {
        log(`     Conta da ${c.nome}: ainda não existe; vai ser criada na primeira leitura, quando você confirmar a simulação.`);
        continue;
      }
      log(`     Conta da ${c.nome} no app: "${account.name || account.house}" (moeda ${account.currency || c.moeda}).`);
      if (account.collector !== 'extensao') log(`     Dica: no app, troque o coletor dessa conta para "Extensão do Chrome" (Banca e dados → Contas monitoradas).`);
    }
    return 0;
  } catch (e) {
    log('     ' + describe(e) + '.');
    return 1;
  }
}

export async function main(env = process.env, deps = {}) {
  const log = deps.log || makeLog(path.join(pastaBase(env), 'stake.log'));
  let resp;
  try {
    const msg = await lerMensagem(deps.entrada || process.stdin);
    resp = await atender(msg, env, Object.assign({}, deps, { log }));
  } catch (e) {
    resp = { ok: false, erro: 'Não entendi o que a extensão mandou.' };
  }
  // Espera a resposta sair inteira antes de terminar (no Windows a saída para o Chrome é assíncrona).
  await new Promise((r) => (deps.saida || process.stdout).write(empacotar(resp), () => r()));
  return resp;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.includes('--testar')) {
    testar().then((code) => process.exit(code), () => process.exit(1));
  } else {
    // Aberto pelo Chrome. Nada de console.log aqui: a saída padrão é o canal com a extensão.
    setTimeout(() => process.exit(1), 4 * 60000).unref();
    main().then(() => process.exit(0), () => process.exit(1));
  }
}
