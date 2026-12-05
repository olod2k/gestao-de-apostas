// Testes da fase 5 (Duel pela extensão do Chrome): leitor da BetBy (dados inventados no formato do site), as duas
// partes da extensão na página (duel-pagina.js e duel.js rodando em documentos falsos) e o programa do PC com a conta
// criada sozinha. Sem internet.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { lerApostasDuel, converter, resultado, moeda } from '../duel-leitor.mjs';
import { atender } from '../stake.mjs';
import { contaNova } from '../leitura.mjs';

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const EXT = path.join(RAIZ, 'robo', 'extensao');
const lerExt = (f) => fs.readFileSync(path.join(EXT, f), 'utf8');
const LISTA = 'https://api-a-1234.sptpub.com/api/v1/my_bets/list?currency=USD&lang=en&limit=15&skip=0';

/* ------------------------------------------------------------------
   Dados inventados no formato da BetBy (my_bets/list)
   ------------------------------------------------------------------ */
const T = 1795356000; // 2026-11-22 11h de Brasília, segundos
const sel = (o = {}) => Object.assign({ id: 's1', live: false, event_id: 'ev1', sport_id: '1', virtual: false, market_id: '18', outcome_id: '12',
  market_name: 'Total', outcome_name: 'over 2.5', specifiers: 'total=2.5', k: '1.9', status: 'won', is_bet_builder: false,
  desc: { id: 'ev1', type: 'match', scheduled: T + 3600, competitors: [{ id: 'c1', name: 'Grêmio' }, { id: 'c2', name: 'Internacional' }],
    sport: { id: '1', name: 'Soccer' }, category: { id: 'k', name: 'Brazil' }, tournament: { id: 't', name: 'Brasileiro Serie A' } } }, o);
const bet = (o = {}) => Object.assign({ id: '900000000000000001', type: '1/1', currency: '$', currency_details: { cents: 2 }, sum: '10.00', k: '1.9',
  result_sum: '19.00', result_k: '1.9', total_k: '1.9', status: 'won', timestamp: T + 0.5, is_bet_builder: false, selections: [sel()] }, o);
const lista = (results, url = LISTA + '&status=&timestamp_from&timestamp_to', count = results.length) => ({ url, corpo: JSON.stringify({ count, results }) });

test('leitor: simples encerrada vira aposta do contrato (evento, mercado, odd, valores em dólar, esporte, ID)', () => {
  const r = lerApostasDuel([lista([bet()])]);
  assert.equal(r.bets.length, 1);
  assert.equal(r.total, 1);
  const b = r.bets[0];
  assert.deepEqual(b, { extId: '900000000000000001', placedAt: (T + 0.5) * 1000, odd: 1.9, currency: 'USD', stake: 10, payout: 19, status: 'win',
    sport: 'Futebol', competition: 'Brasileiro Serie A', eventAt: (T + 3600) * 1000, event: 'Grêmio x Internacional', market: 'Total: over 2.5' });
});

test('leitor: resultado pelo status e pelo retorno real', () => {
  const r = (status, payout, stake = 10, odd = 2) => resultado({ status, stake, payout, odd });
  assert.deepEqual(r('open', 0), { status: 'pendente', payout: 0 });
  assert.deepEqual(r('lost', 0), { status: 'loss', payout: 0 });
  assert.deepEqual(r('won', 20), { status: 'win', payout: 20 });
  assert.deepEqual(r('won', 15), { status: 'halfwin', payout: 15 });
  assert.deepEqual(r('lost', 5), { status: 'halfloss', payout: 5 });
  assert.deepEqual(r('refund', 10), { status: 'void', payout: 10 });
  assert.deepEqual(r('canceled', 0), { status: 'void', payout: 10 }, 'cancelada devolve a stake');
  assert.deepEqual(r('cashed out', 13.4), { status: 'cashout', payout: 13.4 });
  assert.deepEqual(r('won', 17.3), { status: 'cashout', payout: 17.3, review: true }, 'retorno estranho fica para conferir');
  assert.deepEqual(r('rejected', 0), { recusada: true });
  assert.deepEqual(r('algo-novo', 0), { desconhecido: true });
  assert.equal(moeda('$'), 'USD');
  assert.equal(moeda('usdt'), 'USDT');
  assert.equal(moeda('', 'BRL'), 'BRL');
});

test('leitor: múltipla, criar aposta no mesmo jogo, sistema, outright e turfe', () => {
  const fla = sel({ id: 's2', event_id: 'ev2', market_name: '1x2', outcome_name: 'Flamengo', k: '2', desc: Object.assign({}, sel().desc, { id: 'ev2',
    competitors: [{ name: 'Flamengo' }, { name: 'Palmeiras' }] }) });
  const m = converter(bet({ id: 'm1', type: '2/2', k: '3.8', result_sum: '0', status: 'lost', selections: [sel(), fla] }));
  assert.equal(m.kind, 'multipla');
  assert.equal(m.event, 'Múltipla');
  assert.equal(m.market, 'Total: over 2.5 (Grêmio x Internacional) + 1x2: Flamengo (Flamengo x Palmeiras)');
  assert.deepEqual(m.legs, [{ event: 'Grêmio x Internacional', market: 'Total: over 2.5' }, { event: 'Flamengo x Palmeiras', market: '1x2: Flamengo' }]);
  assert.equal(m.status, 'loss');
  assert.equal(m.review, undefined);

  const bb = converter(bet({ id: 'b1', is_bet_builder: true, type: '1/1', k: '3.1', result_sum: '31',
    selections: [sel(), sel({ id: 's3', market_name: 'Both teams to score', outcome_name: 'yes' })] }));
  assert.equal(bb.kind, undefined);
  assert.equal(bb.event, 'Grêmio x Internacional');
  assert.equal(bb.market, 'Total: over 2.5 + Both teams to score: yes');
  assert.equal(bb.status, 'win');

  assert.equal(converter(bet({ id: 'x1', type: '2/3', selections: [sel(), fla, sel({ id: 's4', event_id: 'ev4' })] })).review, true, 'sistema fica para conferir');
  const outright = converter(bet({ id: 'o1', selections: [sel({ desc: { type: 'outright', name: 'Brasileiro Serie A 2026', competitors: [], sport: { name: 'Soccer' }, tournament: { name: 'Brasileiro Serie A' } } })] }));
  assert.equal(outright.event, 'Brasileiro Serie A 2026');
  assert.deepEqual(converter(bet({ id: 'h1', selections: [sel({ desc: Object.assign({}, sel().desc, { sport: { name: 'Horse Racing' } }) })] })), { extId: 'turfe-h1', placedAt: 1795356000500, odd: 1.9, currency: 'USD', stake: 10, payout: 19, status: 'win', semFicha: 'turfe' }, 'turfe não vira ficha: só o valor, para o saldo');
  assert.equal(converter(bet({ id: 'i1', selections: [sel({ desc: Object.assign({}, sel().desc, { sport: { name: 'Ice Hockey' } }) })] })).sport, 'Hóquei no Gelo');
});

test('leitor: só a lista de apostas; a mesma aposta em "Open" e "All" conta uma vez (fica a liquidada); recusada fora', () => {
  const aberta = bet({ status: 'open', result_sum: '0' });
  const r = lerApostasDuel([
    { url: 'https://api-a-1234.sptpub.com/api/v4/prematch/brand/1/en/0', corpo: JSON.stringify({ results: [bet({ id: 'nao' })] }) },
    lista([aberta], LISTA + '&status=open&timestamp_from&timestamp_to'),
    lista([bet(), bet({ id: 'r1', status: 'rejected' })], undefined, 40),
    { url: LISTA, corpo: '{quebrado' },
  ]);
  assert.equal(r.bets.length, 1);
  assert.equal(r.bets[0].status, 'win');
  assert.deepEqual(r.ignoradas, { recusadas: 1 });
  assert.equal(r.total, 40, 'quantas a casa diz ter no filtro All');
  assert.equal(r.lidas, 2);
});

/* ------------------------------------------------------------------
   Extensão: duel-pagina.js (dentro da página) num documento falso
   ------------------------------------------------------------------ */
function rodarPagina() {
  const postados = [];
  const respostasFalsas = new Map();
  class XHRFalso {
    constructor() { this.ouvintes = {}; this.status = 0; this.responseType = ''; this.responseText = ''; }
    addEventListener(ev, fn) { (this.ouvintes[ev] = this.ouvintes[ev] || []).push(fn); }
    terminar(status, texto) { this.status = status; this.responseText = texto; (this.ouvintes.load || []).forEach((fn) => fn()); }
  }
  const abertos = [];
  XHRFalso.prototype.open = function (metodo, url) { abertos.push([metodo, url]); this.aberto = url; };
  const original = (url) => Promise.resolve(respostasFalsas.get(url) || { ok: true, url, clone() { return { text: async () => 'outra' }; } });
  const win = {
    fetch: original, XMLHttpRequest: XHRFalso,
    postMessage: (m, origem) => postados.push({ m: JSON.parse(JSON.stringify(m)), origem }),
  };
  const ctx = vm.createContext({ window: win, location: { href: 'https://duel.com/sports?bt-path=/bets', origin: 'https://duel.com' }, URL, Reflect, Promise });
  vm.runInContext(lerExt('duel-pagina.js'), ctx);
  return { win, postados, respostasFalsas, abertos, XHRFalso };
}

test('extensão: duel-pagina.js copia só a lista "My Bets" que a página recebeu e devolve a resposta original', async () => {
  const { win, postados, respostasFalsas, abertos, XHRFalso } = rodarPagina();
  const corpo = JSON.stringify({ count: 1, results: [bet()] });
  const respostaLista = { ok: true, url: LISTA, clone() { return { text: async () => corpo }; } };
  respostasFalsas.set(LISTA, respostaLista);
  const r1 = await win.fetch(LISTA);
  assert.equal(r1, respostaLista, 'a página recebe a mesma resposta');
  await win.fetch('https://api-a-1234.sptpub.com/api/v4/prematch/brand/1/en/0');
  respostasFalsas.set(LISTA + '&x', { ok: false, url: LISTA + '&x', clone() { throw new Error('não devia ler'); } });
  await win.fetch(LISTA + '&x');
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(postados, [{ m: { gestaoApostas: 'duel-lista', url: LISTA, corpo }, origem: 'https://duel.com' }]);

  // pelo XMLHttpRequest
  const x = new win.XMLHttpRequest();
  x.open('GET', LISTA);
  x.terminar(200, corpo);
  const y = new win.XMLHttpRequest();
  y.open('GET', 'https://duel.com/api/v2/user/settings');
  y.terminar(200, '{"segredo":1}');
  assert.deepEqual(abertos, [['GET', LISTA], ['GET', 'https://duel.com/api/v2/user/settings']], 'o pedido da página segue igual');
  assert.equal(postados.length, 2);
  assert.equal(postados[1].m.url, LISTA);
  assert.ok(x instanceof XHRFalso);
});

/* ------------------------------------------------------------------
   Extensão: duel.js (parte isolada) num documento falso
   ------------------------------------------------------------------ */
function rodarDuel({ hash = '#ler-apostas', comFiltro = true, logado = true } = {}) {
  const enviados = [], timers = [];
  let ouvinte = null, clicou = 0;
  const el = (texto, filhos = []) => {
    const e = { textContent: texto ?? filhos.map((f) => f.textContent).join(''), children: filhos, parentElement: null };
    filhos.forEach((f) => { f.parentElement = e; });
    return e;
  };
  const todas = el('All');
  todas.click = () => { clicou++; };
  // Como na página de verdade (2/dez/2026): o texto "All" fica três níveis abaixo da barra de filtros.
  const chip = (folha) => el(null, [el(null, [folha])]);
  const barra = el(null, [chip(todas), chip(el('Open')), chip(el('Won')), chip(el('Lost')), chip(el('Cashed Out'))]);
  const lista = el('Recent Bets ' + 'x'.repeat(400)); // a lista inteira (texto grande) não conta como barra
  el(null, [barra, lista]);
  const descendentes = (e) => [e, ...e.children.flatMap(descendentes)];
  const todosNaSombra = comFiltro ? descendentes(barra) : [];
  const sombra = { querySelectorAll: () => todosNaSombra, textContent: logado ? 'My Bets Open Won Lost' : 'My Bets Log in to see your bets' };
  const hostSombra = { shadowRoot: sombra };
  const betby = { querySelectorAll: () => [{ shadowRoot: null }, hostSombra] };
  const win = { addEventListener: (ev, fn) => { if (ev === 'message') ouvinte = fn; } };
  const ctx = vm.createContext({
    window: win, location: { hash },
    document: { getElementById: (id) => (id === 'betby' ? betby : null) },
    chrome: { runtime: { sendMessage: (m) => { enviados.push(JSON.parse(JSON.stringify(m))); return Promise.resolve(); } } },
    setTimeout: (fn, ms) => { const t = { fn, ms, ativo: true }; timers.push(t); return t; },
    clearTimeout: (t) => { if (t) t.ativo = false; },
    JSON, Number, Math, Set,
  });
  vm.runInContext(lerExt('duel.js'), ctx);
  const mandar = (url, corpo, source = win) => ouvinte({ source, data: { gestaoApostas: 'duel-lista', url, corpo } });
  const correr = (ms) => { for (const t of timers.splice(0)) if (t.ativo && t.ms <= ms) t.fn(); else if (t.ativo) timers.push(t); };
  return { enviados, mandar, correr, win, cliques: () => clicou };
}

test('extensão: duel.js sem login na Duel avisa logo (duas olhadas seguidas), sem clicar', () => {
  const s = rodarDuel({ logado: false, comFiltro: false });
  s.correr(4000); // primeira olhada: pode ser a página ainda carregando
  assert.equal(s.enviados.length, 0);
  s.correr(2000); // segunda olhada
  assert.equal(s.enviados.length, 1);
  const m = s.enviados[0];
  assert.equal(m.semLogin, true);
  assert.deepEqual(m.respostas, []);
  assert.equal(m.diag.motivo, 'sem-login');
  s.correr(30000);
  assert.equal(s.enviados.length, 1, 'não manda "nada" depois');
  assert.equal(s.cliques(), 0);

  // logado: a lista chega e o aviso nunca sai
  const d = rodarDuel();
  d.correr(4000);
  d.mandar(LISTA + '&status=open', JSON.stringify({ count: 0, results: [] }));
  d.correr(9000); d.correr(9000);
  assert.ok(d.enviados.every((x) => !x.semLogin));

  // aberta à mão (sem o #ler-apostas): não olha login
  const h = rodarDuel({ hash: '', logado: false });
  h.correr(4000); h.correr(2000); h.correr(30000);
  assert.equal(h.enviados.length, 0);
});

test('extensão: duel.js pelo botão clica uma vez em "All" e manda as listas juntas', () => {
  const d = rodarDuel();
  d.mandar(LISTA + '&status=open', JSON.stringify({ count: 0, results: [] }));
  assert.equal(d.cliques(), 1, 'clicou no filtro All');
  d.mandar('https://evil.example.com/api/v1/my_bets/list', '{}'); // endereço estranho: ignorado
  d.mandar(LISTA + '&status=', JSON.stringify({ count: 3, results: [bet()] }), {}); // outra origem: ignorado
  d.mandar(LISTA + '&status=', JSON.stringify({ count: 3, results: [bet()] }));
  assert.equal(d.enviados.length, 0, 'espera juntar');
  d.correr(9000);
  assert.equal(d.enviados.length, 1);
  const m = d.enviados[0];
  assert.equal(m.tipo, 'duel-pagina');
  assert.equal(m.pagina, 'duel:todas');
  assert.equal(m.respostas.length, 2);
  assert.deepEqual(m.diag, { motivo: 'fim', respostas: 2, total: 3, filtroTodas: true, clicouTodas: true });
  assert.equal(lerApostasDuel(m.respostas).bets.length, 1, 'o programa do PC entende o que ela mandou');
  // mais respostas depois (rolar a lista): vão num novo envio, sem clicar de novo
  d.mandar(LISTA + '&status=&skip=15', JSON.stringify({ count: 3, results: [bet({ id: '2' })] }));
  d.correr(3000);
  assert.equal(d.enviados.length, 2);
  assert.equal(d.cliques(), 1);
});

test('extensão: duel.js aberto à mão não clica; sem login, pelo botão, avisa que nada chegou', () => {
  const d = rodarDuel({ hash: '' });
  d.mandar(LISTA + '&status=open', JSON.stringify({ count: 0, results: [] }));
  d.correr(3000);
  assert.equal(d.cliques(), 0);
  assert.equal(d.enviados[0].pagina, 'duel:abertas');

  const s = rodarDuel();
  s.correr(45000);
  assert.equal(s.enviados.length, 1);
  assert.deepEqual(s.enviados[0].respostas, []);
  assert.equal(s.enviados[0].diag.motivo, 'nada');
});

/* ------------------------------------------------------------------
   Programa do PC: Duel, com a conta criada sozinha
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
const dolar = async (cur) => (cur === 'USD' ? 5 : cur === 'BRL' ? 1 : null);
const pasta = () => fs.mkdtempSync(path.join(os.tmpdir(), 'duel-'));
const BANCAS = { list: [{ id: 'b1', name: 'Principal' }, { id: 'b2', name: 'Cripto' }], active: 'b1' };
const OUTRAS = [{ id: 'c', house: 'Cloudbet', name: 'Cloudbet principal', bankId: 'b2', collector: 'api' }, { id: 'st1', house: 'Stake', name: 'Stake principal', bankId: 'b2', collector: 'extensao' }];
const imp = (o = {}) => Object.assign({ id: 'imp_1', date: '2026-11-22', bookie: 'Duel', team1: 'Grêmio', team2: 'Internacional', teams: 'Grêmio x Internacional',
  market: 'Mais de 2.5', odd: 1.9, stake: 50, result: 'pendente', profit: 0, createdAt: 1, notes: '' }, o);

test('programa: Duel sem conta — a simulação mostra a conta que vai ser criada; confirmando, cria e grava', async () => {
  const st = memStore({ settings: { accounts: OUTRAS, chatId: 'x' }, banks: BANCAS, bets: [imp()] });
  const avisos = [];
  const deps = { store: st, rate: dolar, now: (T + 7200) * 1000, avisos: { async sucesso(t) { avisos.push(t); }, async falha() {} } };
  const nova = bet({ id: '2', status: 'open', result_sum: '0', k: '2.5', sum: '4', selections: [sel({ k: '2.5', desc: Object.assign({}, sel().desc, { competitors: [{ name: 'Bahia' }, { name: 'Vitória' }] }) })] });
  const msg = { tipo: 'apostas', casa: 'duel', paginas: [{ pagina: 'duel:todas', respostas: [lista([bet(), nova])] }] };
  const env = { MONITOR_PASTA: pasta() };

  const sim = await atender(msg, env, deps);
  assert.equal(sim.ok, true, sim.erro);
  assert.equal(sim.ensaio, true);
  assert.deepEqual(sim.contaNova, { name: 'Duel principal', currency: 'USD', banca: 'Cripto', criada: false }, 'banca das outras contas monitoradas');
  assert.equal(st.writes, 0, 'simulação não grava nada, nem a conta');
  assert.deepEqual(sim.plano.map((l) => [l.tipo, l.ficha || null]), [['liga', 'imp_1'], ['nova', null]]);
  assert.match(sim.plano[0].texto, /22\/11 · Grêmio x Internacional · odd 1\.9 · R\$ 50,00 · win/, 'stake exata em R$ (10 dólares × 5)');
  assert.match(sim.plano[1].texto, /Bahia x Vitória · odd 2\.5 · R\$ 20,00 · pendente/);

  const ok = await atender(Object.assign({ confirmar: true }, msg), env, deps);
  assert.equal(ok.ok, true, ok.erro);
  assert.equal(ok.ensaio, false);
  assert.equal(ok.contaNova.criada, true);
  const contas = st.db.settings.accounts;
  assert.equal(contas.length, 3, 'as outras contas continuam');
  const duel = contas[2];
  assert.deepEqual({ ...duel, id: undefined }, { id: undefined, house: 'Duel', name: 'Duel principal', bankId: 'b2', currency: 'USD', collector: 'extensao' });
  assert.match(duel.id, /^acc-/);
  assert.equal(st.db.settings.chatId, 'x');
  const casada = st.db.bets.get('imp_1');
  assert.equal(casada.extId, '900000000000000001');
  assert.equal(casada.account, 'Duel principal');
  assert.equal(casada.result, 'win');
  assert.deepEqual(casada.orig, { currency: 'USD', stake: 10, payout: 19, rate: 5 });
  const ficha = st.db.bets.get('ext-duel-2');
  assert.equal(ficha.source, 'extensao');
  assert.equal(ficha.bankId, 'b2');
  assert.equal(ficha.stake, 20);
  assert.equal(ficha.result, 'pendente');
  assert.equal(ficha.notes, '', 'observação é só do Lucas');
  assert.ok(st.db.state['duel:' + duel.id], 'estado da conta nova');
  assert.equal(avisos.length, 1);

  // segunda leitura: grava direto, sem criar outra conta; a aberta liquidou
  const depois = await atender({ tipo: 'apostas', casa: 'duel', paginas: [{ pagina: 'duel:todas', respostas: [lista([Object.assign({}, nova, { status: 'won', result_sum: '10' })])] }] }, env, deps);
  assert.equal(depois.ensaio, false);
  assert.equal(depois.atualizadas, 1);
  assert.equal(depois.contaNova, undefined);
  assert.equal(st.db.settings.accounts.length, 3);
  assert.equal(st.db.bets.get('ext-duel-2').result, 'win');
});

test('programa: Duel com conta já cadastrada usa a conta; lista "All" maior que o lido sugere rolar a lista', async () => {
  const conta = { id: 'acc-d', house: 'Duel', name: 'Duel principal', bankId: 'b1', currency: 'USD', collector: 'robo' };
  const st = memStore({ settings: { accounts: [conta] }, banks: BANCAS });
  const r = await atender({ tipo: 'apostas', casa: 'duel', confirmar: true, paginas: [{ pagina: 'duel:todas', respostas: [lista([bet()], undefined, 30)] }] },
    { MONITOR_PASTA: pasta() }, { store: st, rate: dolar, now: (T + 7200) * 1000, avisos: null });
  assert.equal(r.ok, true, r.erro);
  assert.equal(r.contaNova, undefined);
  assert.equal(r.maisAntigas, true);
  assert.equal(st.db.bets.get('ext-duel-900000000000000001').account, 'Duel principal');
  assert.ok(st.db.state['duel:acc-d']);
  // casa que o programa não conhece
  const x = await atender({ tipo: 'apostas', casa: 'constructor', paginas: [] }, { MONITOR_PASTA: pasta() }, { store: st });
  assert.equal(x.ok, false);
});

test('conta nova: banca ativa quando as contas usam bancas diferentes; nome sem repetir', async () => {
  const st = memStore({ banks: BANCAS });
  const settings = { accounts: [{ id: 'a', house: 'X', name: 'Duel principal', bankId: 'b1' }, { id: 'b', house: 'Y', name: 'Y', bankId: 'b2' }] };
  const { conta, banca } = await contaNova(st, settings, { nome: 'Duel', moeda: 'USD', coletor: 'extensao', agora: 1 });
  assert.deepEqual(conta, { id: 'acc-1', house: 'Duel', name: 'Duel 2', bankId: 'b1', currency: 'USD', collector: 'extensao' });
  assert.equal(banca, 'Principal');
  const sem = await contaNova(memStore(), null, { nome: 'Weiss', moeda: 'USDT', coletor: 'robo', agora: 2 });
  assert.equal(sem.conta.bankId, '', 'sem banca definida: a ficha vai para a primeira banca do app');
});
