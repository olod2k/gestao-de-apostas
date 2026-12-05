// MyStake pela extensão (dez/2026): leitor do histórico (dados inventados no formato do site), as duas partes da
// extensão em documentos falsos e o programa do PC (conta criada sozinha, data do jogo, saldo). Sem internet.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { lerApostasMyStake, converter, resultado } from '../mystake-leitor.mjs';
import { atender, avisarSemLogin } from '../stake.mjs';

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const lerExt = (f) => fs.readFileSync(path.join(RAIZ, 'robo', 'extensao', f), 'utf8');
const ORIGEM = 'https://mystake.com';
const HIST = ORIGEM + '/api/game/p/messagetosport';
const PEDIDO = JSON.stringify({ name: 'gethistory', message: JSON.stringify({ countOnly: false, language: 0, from: '', to: '' }) });

/* ------------------------------------------------------------------
   Dados inventados no formato da MyStake (gethistory)
   ------------------------------------------------------------------ */
const T = 1795356000000; // 2026-11-22 11h de Brasília, ms
const JOGO = T + 2 * 86400000; // o jogo é dois dias depois (24/11)
const item = (o = {}) => Object.assign({ Result: 2, Value: 2.1, Deleted: false, ItemType: 0, Outright: false,
  Sport: { ID: 1, KeyName: 'Soccer', Name: 'Futebol' }, Champ: { KeyName: 'brasileirao', Name: 'Brasileirão' },
  Game: { ID: 501, StartTime: JOGO, Team1: { Name: 'Grêmio' }, Team2: { Name: 'Internacional' } },
  Market: { Name: 'Awayteam total cards' }, Position: { Name: 'Under' }, Team1Score: 1, Team2Score: 0 }, o);
const bilhete = (o = {}, itens = [item()]) => Object.assign({ ID: 312881933, ActionTime: T, Amount: 50, SystemBet: 50, Koef: 2.1, WinAmount: 105,
  WinKoef: 2.1, CurrencySTR: 'BRL', Currency: 21, Status: 10, Result: 2, TicketType: 0, IsSystem: false, CashOut: false, IsBonus: false,
  PossibleWin: 105, Player: { Login: 'fulano', Email: 'x@y' }, Items: itens }, o);
const lista = (tickets, count = tickets.length) => ({ url: HIST, corpo: JSON.stringify({ Error: null, Tickets: tickets, Count: count }) });

test('leitor: simples liquidada vira aposta do contrato (evento, mercado, odd, valores, esporte, data do jogo)', () => {
  const r = lerApostasMyStake([lista([bilhete()])]);
  assert.equal(r.lidas, 1);
  assert.deepEqual(r.bets, [{ extId: '312881933', placedAt: T, odd: 2.1, currency: 'BRL', stake: 50, payout: 105, status: 'win',
    sport: 'Futebol', competition: 'Brasileirão', eventAt: JOGO, event: 'Grêmio x Internacional', market: 'Awayteam total cards: Under' }]);
  assert.equal(r.maisPaginas, false);
  assert.deepEqual(r.saldos, []);
  // sem os nomes dos times: o nome do campeonato
  assert.equal(converter(bilhete({}, [item({ Game: { ID: 9, StartTime: JOGO }, Outright: true })])).event, 'Brasileirão');
});

test('leitor: resultado pelo Result e pelo retorno real', () => {
  const r = (result, ganho, cashout = false, stake = 50, odd = 2) => resultado({ result, stake, ganho, odd, cashout });
  assert.deepEqual(r(0, 0), { status: 'pendente', payout: 0 });
  assert.deepEqual(r(1, 0), { status: 'pendente', payout: 0 });
  assert.deepEqual(r(3, 0), { status: 'loss', payout: 0, review: false });
  assert.deepEqual(r(2, 100), { status: 'win', payout: 100, review: false });
  assert.deepEqual(r(2, 50, false, 50, 2.2), { status: 'void', payout: 50, review: false }, 'devolveu só a stake: devolvida');
  assert.deepEqual(r(2, 60, false, 50, 2.2), { status: 'win', payout: 110, review: false }, 'WinAmount só com o lucro: soma a stake');
  assert.deepEqual(r(4, 50), { status: 'void', payout: 50, review: true }, 'Result desconhecido: pelo retorno, para conferir');
  assert.deepEqual(r(2, 75), { status: 'halfwin', payout: 75, review: false });
  assert.deepEqual(r(3, 25), { status: 'halfloss', payout: 25, review: false });
  assert.deepEqual(r(2, 83), { status: 'cashout', payout: 83, review: true }, 'retorno estranho fica para conferir');
  assert.deepEqual(r(0, 70, true), { status: 'cashout', payout: 70 }, 'vendida');
  assert.equal(converter(bilhete({ CashOut: 70, WinAmount: 0, Result: 0 })).status, 'cashout');
  assert.equal(converter(bilhete({ CashOut: 70, WinAmount: 0, Result: 0 })).payout, 70);
});

test('leitor: múltipla (data do último jogo), criar aposta no mesmo jogo, sistema, bônus, turfe, repetidas e respostas estranhas', () => {
  const outro = item({ Game: { ID: 502, StartTime: JOGO + 86400000, Team1: { Name: 'Bahia' }, Team2: { Name: 'Vitória' } },
    Market: { Name: '1x2' }, Position: { Name: '1' }, Value: 1.5 });
  const mult = converter(bilhete({ ID: 2, Koef: 3.15, Result: 0, WinAmount: 0 }, [item(), outro]));
  assert.equal(mult.kind, 'multipla');
  assert.equal(mult.event, 'Múltipla');
  assert.equal(mult.status, 'pendente');
  assert.equal(mult.eventAt, JOGO + 86400000, 'múltipla: o último jogo');
  assert.deepEqual(mult.legs, [{ event: 'Grêmio x Internacional', market: 'Awayteam total cards: Under' }, { event: 'Bahia x Vitória', market: '1x2: 1' }]);
  assert.equal(mult.market, 'Awayteam total cards: Under (Grêmio x Internacional) + 1x2: 1 (Bahia x Vitória)');
  assert.equal(mult.review, undefined);
  const mesmo = converter(bilhete({ ID: 3 }, [item(), item({ Market: { Name: 'Both teams to score' }, Position: { Name: 'Yes' } })]));
  assert.equal(mesmo.kind, undefined);
  assert.equal(mesmo.event, 'Grêmio x Internacional');
  assert.equal(mesmo.market, 'Awayteam total cards: Under + Both teams to score: Yes');
  assert.equal(converter(bilhete({ ID: 4, IsSystem: true }, [item(), outro])).review, true, 'sistema: conferir');
  assert.equal(converter(bilhete({ ID: 5, IsBonus: true })).review, true, 'aposta de bônus: conferir');
  assert.deepEqual(converter(bilhete({ ID: 6 }, [item({ Sport: { KeyName: 'HorseRacing', Name: 'Horse Racing' } })])), { extId: 'turfe-6', placedAt: 1795356000000, odd: 2.1, currency: 'BRL', stake: 50, payout: 105, status: 'win', semFicha: 'turfe' });
  assert.deepEqual(converter({ ID: 7, ActionTime: T, Items: [] }), { ignorar: 'outras' });
  assert.deepEqual(converter({ ID: 8, Items: [item()] }), { ignorar: 'sem data' });

  // O mesmo bilhete em duas respostas (Active e depois All): conta uma vez, vale a mais recente.
  const r = lerApostasMyStake([
    lista([bilhete({ Result: 0, WinAmount: 0 }), bilhete({ ID: 6 }, [item({ Sport: { KeyName: 'Horse Racing' } })])]),
    lista([bilhete()], 30), // a lista tem mais bilhetes do que vieram
    { url: ORIGEM + '/api/outra', corpo: JSON.stringify({ Tickets: [bilhete({ ID: 9 })] }) }, // outro endereço: ignorado
    { url: HIST, corpo: 'não é json' },
    { url: HIST, corpo: JSON.stringify({ Error: 'x' }) },
    null,
  ]);
  assert.deepEqual(r.bets.map((b) => [b.extId, b.status]), [['312881933', 'win'], ['turfe-6', 'win']]); // turfe só para o saldo (semFicha)
  assert.equal(r.bets.filter((b) => b.semFicha).length, 1);
  assert.deepEqual(r.ignoradas, { turfe: 1 });
  assert.equal(r.lidas, 2);
  assert.equal(r.maisPaginas, true);
  assert.deepEqual(lerApostasMyStake(null).bets, []);
});

/* ------------------------------------------------------------------
   Extensão: mystake-pagina.js (dentro do quadro de esportes) num documento falso
   ------------------------------------------------------------------ */
function rodarPagina({ origem = ORIGEM } = {}) {
  const postados = [];
  class XHRFalso {
    constructor() { this.ouvintes = {}; this.status = 0; this.responseType = ''; this.responseText = ''; }
    addEventListener(ev, fn) { (this.ouvintes[ev] = this.ouvintes[ev] || []).push(fn); }
    terminar(status, texto) { this.status = status; this.responseText = texto; (this.ouvintes.load || []).forEach((fn) => fn()); }
  }
  const feitos = [];
  XHRFalso.prototype.open = function (metodo, url) { feitos.push(['open', metodo, url]); };
  XHRFalso.prototype.send = function (corpo) { feitos.push(['send', corpo]); };
  const respostas = new Map();
  const fetchOriginal = (url) => Promise.resolve(respostas.get(url) || { ok: true, url, clone() { return { text: async () => 'outra' }; } });
  const topo = { postMessage: (m, alvo) => postados.push({ m: JSON.parse(JSON.stringify(m)), alvo }) };
  const win = { fetch: fetchOriginal, XMLHttpRequest: XHRFalso, top: topo };
  vm.runInContext(lerExt('mystake-pagina.js'), vm.createContext({ window: win, location: { href: origem + '/sportsbookv4/index.html', origin: origem }, URL, Reflect, Promise, WeakMap }));
  return { win, postados, feitos, respostas };
}

test('extensão: mystake-pagina.js copia só a resposta do "gethistory" do próprio site e não muda o pedido', async () => {
  const { win, postados, feitos, respostas } = rodarPagina();
  const corpo = lista([bilhete()]).corpo;
  const x = new win.XMLHttpRequest();
  x.open('POST', '/api/game/p/messagetosport');
  x.send(PEDIDO);
  x.terminar(200, corpo);
  // outro pedido no mesmo endereço (ex.: saldo de bônus): não
  const y = new win.XMLHttpRequest();
  y.open('POST', '/api/game/p/messagetosport');
  y.send(JSON.stringify({ name: 'getbalance', message: '{}' }));
  y.terminar(200, '{"Balance":1}');
  // outro endereço com o mesmo pedido: não
  const z = new win.XMLHttpRequest();
  z.open('POST', 'https://evil.example.com/api/game/p/messagetosport');
  z.send(PEDIDO);
  z.terminar(200, corpo);
  // erro: não
  const w = new win.XMLHttpRequest();
  w.open('POST', HIST);
  w.send(PEDIDO);
  w.terminar(500, corpo);
  assert.deepEqual(feitos, [['open', 'POST', '/api/game/p/messagetosport'], ['send', PEDIDO], ['open', 'POST', '/api/game/p/messagetosport'],
    ['send', JSON.stringify({ name: 'getbalance', message: '{}' })], ['open', 'POST', 'https://evil.example.com/api/game/p/messagetosport'], ['send', PEDIDO],
    ['open', 'POST', HIST], ['send', PEDIDO]], 'o pedido da página segue igual');
  assert.deepEqual(postados, [{ m: { gestaoApostas: 'mystake-resposta', url: HIST, corpo }, alvo: ORIGEM }], 'vai para a janela principal, só no mesmo site');

  // pelo fetch também
  const resp = { ok: true, url: HIST, clone() { return { text: async () => corpo }; } };
  respostas.set(HIST, resp);
  assert.equal(await win.fetch(HIST, { method: 'POST', body: PEDIDO }), resp, 'a página recebe a mesma resposta');
  await win.fetch(HIST, { method: 'POST', body: '{"name":"other"}' });
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(postados.length, 2);
});

/* ------------------------------------------------------------------
   Extensão: mystake.js (parte isolada, janela principal) num documento falso
   ------------------------------------------------------------------ */
function rodarMyStake({ hash = '#ler-apostas', logado = true, quadro = false } = {}) {
  const enviados = [], timers = [], cliques = [];
  let ouvinte = null;
  const botoes = (logado ? ['Deposit', 'My Bets'] : ['Log in', 'Register', 'Sports']).map((t) => ({ textContent: t, click() { cliques.push(t); } }));
  const win = { addEventListener: (ev, fn) => { if (ev === 'message') ouvinte = fn; } };
  win.top = quadro ? {} : win;
  const saldo = logado ? { textContent: 'R$ 123.45' } : null;
  vm.runInContext(lerExt('mystake.js'), vm.createContext({
    window: win, location: { hash, origin: ORIGEM },
    document: { querySelectorAll: () => botoes, querySelector: (s) => (/header-balance/.test(s) ? saldo : null), visibilityState: 'hidden' },
    chrome: { runtime: { sendMessage: (m) => { enviados.push(JSON.parse(JSON.stringify(m))); return Promise.resolve(); } } },
    setTimeout: (fn, ms) => { const t = { fn, ms, ativo: true }; timers.push(t); return t; },
    clearTimeout: (t) => { if (t) t.ativo = false; },
  }));
  const mandar = (url, corpo, origin = ORIGEM) => ouvinte && ouvinte({ origin, data: { gestaoApostas: 'mystake-resposta', url, corpo } });
  const correr = (ms) => { for (const t of timers.splice(0)) if (t.ativo && t.ms <= ms) t.fn(); else if (t.ativo) timers.push(t); };
  return { enviados, mandar, correr, cliques, ouvindo: () => !!ouvinte };
}

test('extensão: mystake.js junta o histórico, tira os dados pessoais e manda com o saldo; sem login abre o formulário da casa', () => {
  const m = rodarMyStake();
  m.mandar(HIST, lista([bilhete()]).corpo);
  m.mandar('https://evil.example.com/api/game/p/messagetosport', lista([bilhete()]).corpo); // endereço de outro site
  m.mandar(HIST, lista([bilhete()]).corpo, 'https://evil.example.com'); // mensagem de outro site: ignorada
  m.mandar(HIST, 'não é json');
  assert.equal(m.enviados.length, 0, 'espera juntar');
  m.correr(3000);
  assert.equal(m.enviados.length, 1);
  const msg = m.enviados[0];
  assert.equal(msg.tipo, 'mystake-pagina');
  assert.equal(msg.pagina, 'mystake:historico');
  assert.equal(msg.respostas.length, 1);
  assert.equal(msg.respostas[0].url, HIST);
  assert.doesNotMatch(msg.respostas[0].corpo, /Player|fulano|x@y/, 'o Player não sai da página');
  assert.deepEqual(msg.saldo, { valor: 123.45, moeda: 'BRL' });
  assert.deepEqual(msg.diag, { motivo: 'fim', respostas: 1, listas: 1, saldo: true, vis: 'hidden' });
  assert.equal(lerApostasMyStake(msg.respostas).bets.length, 1, 'o programa do PC entende o que ela mandou');
  m.correr(8000); m.correr(2000); m.correr(40000);
  assert.equal(m.enviados.length, 1, 'logado e com a lista: nada de aviso nem de "nada"');
  assert.deepEqual(m.cliques, [], 'logado: nenhum clique');
  // o Lucas muda o filtro na lista: vai num novo envio
  m.mandar(HIST, lista([bilhete({ ID: 2 })]).corpo);
  m.correr(3000);
  assert.equal(m.enviados.length, 2);

  // sem login, na leitura pedida: duas olhadas seguidas, abre o formulário de login (só isso) e avisa
  const s = rodarMyStake({ logado: false });
  s.correr(8000);
  assert.equal(s.enviados.length, 0, 'primeira olhada: pode ser a página carregando');
  s.correr(2000);
  assert.equal(s.enviados.length, 1);
  assert.equal(s.enviados[0].semLogin, true);
  assert.equal(s.enviados[0].diag.abriuLogin, true);
  assert.deepEqual(s.cliques, ['Log in'], 'só o botão que abre o formulário; nunca o "Register"');
  s.correr(40000);
  assert.equal(s.enviados.length, 1);

  // logado, mas a lista não chegou: "nada" no fim do prazo
  const n = rodarMyStake();
  n.correr(8000); n.correr(2000); n.correr(40000);
  assert.equal(n.enviados.length, 1);
  assert.equal(n.enviados[0].diag.motivo, 'nada');

  // aberta pelo Lucas (sem #ler-apostas): não olha login, não clica e não avisa "nada"
  const h = rodarMyStake({ hash: '', logado: false });
  h.correr(8000); h.correr(2000); h.correr(40000);
  assert.equal(h.enviados.length, 0);
  assert.deepEqual(h.cliques, []);
  // dentro de um quadro, a parte isolada não faz nada (quem fala com a extensão é a janela principal)
  assert.equal(rodarMyStake({ quadro: true }).ouvindo(), false);
  // um único clique no código: o do botão de login
  assert.deepEqual(lerExt('mystake.js').replace(/\/\/.*$/gm, '').match(/\.click\s*\(/g), ['.click(']);
  assert.doesNotMatch(lerExt('mystake.js'), /\.value\b|type="password"|\.submit\s*\(/, 'nunca lê nem envia o formulário');
});

/* ------------------------------------------------------------------
   Programa do PC
   ------------------------------------------------------------------ */
function memStore({ bets = [], settings = null, state = {}, banks = null } = {}) {
  const db = { bets: new Map(bets.map((b) => [b.id, structuredClone(b)])), balances: new Map(), state: structuredClone(state), settings: structuredClone(settings) };
  const ops = [];
  const s = {
    db, writes: 0,
    async monitorSettings() { return structuredClone(db.settings); },
    async setting(n) { return n === 'banks' ? structuredClone(banks) : null; },
    async state() { return structuredClone(db.state); },
    async getBets(ids) { const m = new Map(); ids.forEach((id) => db.bets.has(id) && m.set(id, structuredClone(db.bets.get(id)))); return m; },
    async findByExtIds(ext) { return [...db.bets.values()].filter((b) => ext.includes(b.extId)).map((b) => structuredClone(b)); },
    async betsBetweenDates(a, z) { return [...db.bets.values()].filter((b) => b.date >= a && b.date <= z).map((b) => structuredClone(b)); },
    async betsToReview() { return []; },
    async tombstoned() { return new Set(); },
    async balance(id) { return db.balances.get(id) || null; },
    async addMonitorAccount(conta) { s.writes++; db.settings = db.settings || {}; db.settings.accounts = [...(db.settings.accounts || []), structuredClone(conta)]; },
    create(bet) { ops.push(() => db.bets.set(bet.id, structuredClone(bet))); },
    update(id, f, remove = []) { ops.push(() => { const d = Object.assign(db.bets.get(id), structuredClone(f)); remove.forEach((k) => delete d[k]); }); },
    setBalance(id, data) { ops.push(() => db.balances.set(id, data)); },
    saveState(key, value) { ops.push(() => { db.state[key] = structuredClone(value); }); },
    async commit() { const list = ops.splice(0); s.writes += list.length; list.forEach((fn) => fn()); },
  };
  return s;
}
const real = async (cur) => (cur === 'BRL' ? 1 : null);
const BANCAS = { list: [{ id: 'b1', name: 'Principal' }], active: 'b1' };
// Ficha múltipla que o Lucas já tinha (Pro Stake), com a data do último jogo; e a conta da Stake, que não é a MyStake.
const doLucas = { id: 'f_1', date: '2026-11-25', bookie: 'MyStake', kind: 'multipla', team1: 'Múltipla', team2: '', teams: 'Múltipla',
  market: 'Grêmio x Internacional + Bahia x Vitória', odd: 3.15, stake: 20, result: 'pendente', profit: 0, createdAt: T, notes: 'minha' };
const stake = { id: 'acc-s', house: 'Stake', name: 'Stake principal', bankId: 'b1', currency: 'BRL', collector: 'extensao' };

test('programa: MyStake sem conta — simulação, conta criada ao confirmar (não usa a da Stake), múltipla casada, saldo', async () => {
  const st = memStore({ settings: { accounts: [stake] }, banks: BANCAS, bets: [doLucas] });
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'mystake-'));
  const deps = { store: st, rate: real, now: JOGO + 3 * 86400000, avisos: null };
  const outro = item({ Game: { ID: 502, StartTime: JOGO + 86400000, Team1: { Name: 'Bahia' }, Team2: { Name: 'Vitória' } }, Market: { Name: '1x2' }, Position: { Name: '1' }, Value: 1.5 });
  const mult = bilhete({ ID: 7, Koef: 3.15, Amount: 20, WinAmount: 63 }, [item(), outro]);
  const msg = { tipo: 'apostas', casa: 'mystake', paginas: [{ pagina: 'mystake:historico', respostas: [lista([bilhete(), mult])], saldo: { valor: 123.45, moeda: 'BRL' } }] };

  const sim = await atender(msg, { MONITOR_PASTA: base }, deps);
  assert.equal(sim.ok, true, sim.erro);
  assert.equal(sim.ensaio, true);
  assert.deepEqual(sim.contaNova, { name: 'MyStake principal', currency: 'BRL', banca: 'Principal', criada: false });
  assert.equal(st.writes, 0, 'simulação não grava nada');
  assert.deepEqual(sim.plano.map((l) => [l.tipo, l.ficha || null]), [['nova', null], ['liga', 'f_1']]);

  const ok = await atender(Object.assign({ confirmar: true }, msg), { MONITOR_PASTA: base }, deps);
  assert.equal(ok.ok, true, ok.erro);
  assert.equal(ok.saldo, true);
  const conta = st.db.settings.accounts[1];
  assert.deepEqual({ ...conta, id: undefined }, { id: undefined, house: 'MyStake', name: 'MyStake principal', bankId: 'b1', currency: 'BRL', collector: 'extensao' });
  const ficha = st.db.bets.get('ext-mystake-312881933');
  assert.equal(ficha.date, '2026-11-24', 'data do jogo');
  assert.equal(ficha.createdAt, T);
  assert.equal(ficha.result, 'win');
  assert.equal(ficha.profit, 55);
  assert.equal(ficha.account, 'MyStake principal');
  assert.equal(ficha.notes, '');
  const lucas = st.db.bets.get('f_1');
  assert.equal(lucas.extId, '7');
  assert.equal(lucas.result, 'win');
  assert.equal(lucas.notes, 'minha', 'a observação é só do Lucas');
  assert.equal(st.db.bets.size, 2, 'sem duplicar');
  assert.deepEqual({ ...st.db.balances.get(conta.id), at: 0 }, { amount: 123.45, currency: 'BRL', at: 0, source: 'extensao' });
  assert.ok(st.db.state['mystake:' + conta.id]);
  assert.equal(st.db.state['stake:acc-s'], undefined, 'a Stake não foi mexida');
});

test('login caído da MyStake: o aviso diz para abrir só a MyStake', async () => {
  const enviadas = [];
  const r = await avisarSemLogin('mystake', { MONITOR_PASTA: fs.mkdtempSync(path.join(os.tmpdir(), 'mystake-')) },
    { telegram: { async send(t) { enviadas.push(t); } }, segredos: () => ({ TELEGRAM_BOT_TOKEN: 't', TELEGRAM_CHAT_ID: '1' }), now: T });
  assert.deepEqual(r, { ok: true, enviado: true });
  assert.equal(enviadas[0], '🔑 <b>MyStake</b>: entre de novo no Chrome. A extensão não achou o login na MyStake; toque em "Abrir só a MyStake" na extensão: a janela de login da casa abre, é só entrar.');
});
