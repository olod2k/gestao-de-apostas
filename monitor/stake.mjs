// Stake pelo Chrome (fase 4 do docs/monitor.md). A Stake barra navegador controlado por programa (anti-robô), então
// ela é lida pela extensão "Gestão de Apostas - Leitor da Stake" no Chrome do Lucas (robo/extensao): quando ele abre
// "Minhas apostas" na stake.com, a extensão copia as listas de apostas que a própria página já trouxe e manda para este
// programa pelo canal "native messaging" do Chrome. A extensão não faz nenhum pedido à Stake (a política dela bloqueia
// qualquer conexão), então é impossível apostar, sacar ou mudar configuração por ela. A senha da Stake nunca passa aqui.
//
// O Chrome abre este programa (stake-host.bat → node stake.mjs --extensao) a cada página lida, manda UMA mensagem e
// espera UMA resposta:
//   { tipo: 'ping' }                                   → { ok, versao }
//   { tipo: 'apostas', pagina, respostas, confirmar? } → { ok, contagens..., ensaio?, plano? } ou { ok: false, erro }
// Na primeira vez (a conta ainda não tem estado no monitor) nada é gravado: a resposta traz a simulação ("plano") e o
// Lucas confirma no botão da extensão, que manda as mesmas páginas de novo com confirmar: true.
//
// O login do app e o Telegram vêm do Gerenciador de Credenciais (robo/segredos.ps1, só para este processo).
// O registro (%LOCALAPPDATA%\GestaoApostas\stake.log) só tem contagens.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { runCollector, makeRates, localDate } from './comum.mjs';
import { signIn, openRestStore } from './firestore-rest.mjs';
import { openAvisos, avisosDaColeta } from './avisos.mjs';
import { describe as descreverComum } from './cloudbet.mjs';
import { lerApostasStake } from './stake-leitor.mjs';

export const VERSAO = 1;
export const HOST = 'br.gestaoapostas.stake';
const MAX_MENSAGEM = 32 * 1024 * 1024;
const POR_PAGINA = 20; // a Stake mostra 20 apostas encerradas por página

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
export class SemContaError extends Error { constructor() { super('conta da Stake não cadastrada'); } }
export class SemLoginError extends Error { constructor() { super('login do app não guardado'); } }

export function describe(e) {
  if (e instanceof SemContaError) return 'Cadastre a conta da Stake no app: Banca e dados → Contas monitoradas, coletor "Extensão do Chrome"';
  if (e instanceof SemLoginError) return 'O login do app não está guardado neste PC: rode o instalador da Stake de novo';
  if (e instanceof OcupadoError) return 'Outra página da Stake ainda está sendo lida: espere uns segundos e recarregue esta';
  return descreverComum(e);
}

// No ensaio nada é gravado: as gravações viram o plano mostrado na extensão.
function soLeitura(store, plano) {
  return Object.assign({}, store, {
    create(bet) { plano.push({ tipo: 'nova', bet }); },
    update(id, fields) { plano.push({ tipo: 'liga', id, fields }); },
    setBalance() {}, saveState() {}, async commit() {},
  });
}
const br = (iso) => (iso ? iso.slice(8, 10) + '/' + iso.slice(5, 7) : '');
const reais = (v) => 'R$ ' + (Number(v) || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
function linhasDoPlano(plano, bets) {
  const porExt = new Map(bets.map((b) => [b.extId, b]));
  const linhas = [];
  for (const p of plano) {
    if (p.tipo === 'nova') {
      const b = p.bet;
      linhas.push({ tipo: 'nova', conferir: !!b.review, texto: `${br(b.date)} · ${b.teams || b.team1 || ''} · odd ${b.odd} · ${reais(b.stake)} · ${b.result}` });
    } else if (p.fields.extId) {
      const b = porExt.get(p.fields.extId) || {};
      linhas.push({ tipo: 'liga', conferir: !!p.fields.review, ficha: p.id,
        texto: `${br(localDate(b.placedAt || 0))} · ${b.event || ''} · odd ${b.odd} · ${reais(p.fields.stake ?? b.stake)} · ${p.fields.result}` });
    }
  }
  return linhas;
}

// msg: { pagina, respostas, confirmar } ou { paginas: [{ pagina, respostas }], confirmar } (várias páginas juntas).
export async function receberApostas(msg, env = process.env, deps = {}) {
  const log = deps.log || (() => {});
  const paginas = Array.isArray(msg.paginas) ? msg.paginas : [{ pagina: msg.pagina, respostas: msg.respostas }];
  const respostas = paginas.flatMap((p) => (p && Array.isArray(p.respostas) ? p.respostas : []));
  const leitura = lerApostasStake(respostas);
  const encerradas = paginas.some((p) => /\/settled/.test(String((p && p.pagina) || '')));

  const base = pastaBase(env);
  fs.mkdirSync(base, { recursive: true });
  const soltar = await travar(path.join(base, 'stake.trava'), { esperarMs: deps.esperarMs ?? 60000 });
  try {
    let store = deps.store;
    let segredos = env;
    if (!store) {
      segredos = Object.assign({}, env, (deps.segredos || segredosDoCofre)(env));
      if (!segredos.FIREBASE_EMAIL || !segredos.FIREBASE_PASSWORD) throw new SemLoginError();
      store = openRestStore(await signIn({ email: segredos.FIREBASE_EMAIL, password: segredos.FIREBASE_PASSWORD, fetchFn: deps.fetch }));
    }
    const settings = await store.monitorSettings();
    const stake = ((settings && settings.accounts) || []).filter((a) => a && /stake/i.test(a.house || ''));
    const account = stake.find((a) => a.collector === 'extensao') || stake.find((a) => a.collector === 'robo');
    if (!account) throw new SemContaError();
    const key = 'stake:' + account.id;
    const state = await store.state();
    const prev = state[key] || {};
    const seen = prev.seen || {};
    // Página de encerradas cheia e só com apostas que o monitor ainda não conhecia: pode haver mais antigas.
    const naPagina = leitura.bets.filter((b) => b.status !== 'pendente');
    const maisAntigas = encerradas && leitura.encerradas >= POR_PAGINA && naPagina.length > 0 && naPagina.every((b) => !seen[b.extId]);
    const ensaio = !state[key] && !msg.confirmar;
    const plano = [];
    if (ensaio) store = soLeitura(store, plano);

    const moeda = String(account.currency || 'BRL').toUpperCase();
    const balance = leitura.saldos.find((s) => s.currency === moeda) || null;
    const n = await runCollector({ key, account, bets: leitura.bets, balance, store, state, rate: deps.rate || makeRates(deps.fetch),
      source: 'extensao', duvida: 'mais-parecida', now: deps.now });

    const resp = { ok: true, ensaio, primeira: !state[key], lidas: leitura.lidas, novas: n.novas, casadas: n.casadas, atualizadas: n.atualizadas,
      conferir: n.conferir, adiadas: n.adiadas, ignoradas: leitura.ignoradas, saldo: n.saldo, maisAntigas };
    const partes = [`${leitura.lidas} lidas`, `${n.novas} novas`, `${n.casadas} casadas com fichas existentes`, `${n.atualizadas} atualizadas`,
      `${n.conferir} para conferir`, `${n.adiadas} adiadas (sem cotação agora)`];
    Object.entries(leitura.ignoradas).forEach(([k, v]) => partes.push(`${v} ignoradas (${k})`));
    log(`${ensaio ? 'SIMULAÇÃO (nada gravado). ' : ''}Stake, ${paginas.length} ${paginas.length === 1 ? 'página' : 'páginas'}: ${partes.join(' · ')}.`);
    if (ensaio) { resp.plano = linhasDoPlano(plano, leitura.bets); return resp; }

    // Avisos no Telegram iguais aos da Cloudbet (aposta nova, green/red, conferir, limites).
    const avisos = deps.avisos !== undefined ? deps.avisos
      : openAvisos({ env: Object.assign({}, segredos, { MONITOR_AVISOS_ARQUIVO: path.join(base, 'avisos-stake.json') }), conta: 'Leitor da Stake', fetchFn: deps.telegramFetch, log });
    if (avisos) {
      try {
        const texto = await avisosDaColeta({ store, conta: account.name || account.house, n, primeira: !prev.full, state, now: deps.now || Date.now() });
        await avisos.sucesso(texto);
      } catch (e) {
        log('Avisos não enviados: ' + describe(e) + '.');
      }
    }
    return resp;
  } finally {
    soltar();
  }
}

export async function atender(msg, env = process.env, deps = {}) {
  const log = deps.log || (() => {});
  if (!msg || typeof msg !== 'object') return { ok: false, erro: 'Mensagem inválida.' };
  if (msg.tipo === 'ping') return { ok: true, versao: VERSAO };
  if (msg.tipo !== 'apostas') return { ok: false, erro: 'Pedido desconhecido.' };
  try {
    return await receberApostas(msg, env, deps);
  } catch (e) {
    const frase = describe(e);
    log('Falhou: ' + frase + '.');
    return { ok: false, erro: frase + '.' };
  }
}

// node stake.mjs --testar (fim do instalador): confere o login do app e a conta da Stake, mostrando na tela.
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
    const stake = ((settings && settings.accounts) || []).filter((a) => a && /stake/i.test(a.house || ''));
    const account = stake.find((a) => a.collector === 'extensao') || stake.find((a) => a.collector === 'robo');
    if (!account) throw new SemContaError();
    log(`     Conta da Stake no app: "${account.name || account.house}" (moeda ${account.currency || 'BRL'}).`);
    if (account.collector !== 'extensao') log('     Dica: no app, troque o coletor dessa conta para "Extensão do Chrome" (Banca e dados → Contas monitoradas).');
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
