// Testes da fase 5 (Weiss pela extensão do Chrome): leitor da Altenar (dados inventados no formato do site), as duas
// partes da extensão na página (weiss-pagina.js e weiss.js rodando em documentos falsos) e o programa do PC com a conta
// criada sozinha e o mercado completado depois. Sem internet.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { lerApostasWeiss, converter, resultado, evento, moeda } from '../weiss-leitor.mjs';
import { atender } from '../stake.mjs';

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const lerExt = (f) => fs.readFileSync(path.join(RAIZ, 'robo', 'extensao', f), 'utf8');
const HIST = 'https://sb2bethistory-gateway-altenar2.biahosted.com/api/WidgetReports/widgetBetHistory';
const DET = 'https://sb2bethistory-gateway-altenar2.biahosted.com/api/WidgetReports/WidgetGetBetDetails';
const MENU = 'https://sb2frontend-altenar2.biahosted.com/api/widget/GetClickableSportMenu?culture=pt-BR&integration=weiss';

/* ------------------------------------------------------------------
   Dados inventados no formato da Altenar
   ------------------------------------------------------------------ */
const QUANDO = '2026-11-22T14:00:00.5Z'; // 11h de Brasília
const resumo = (o = {}) => Object.assign({ id: 7000000001, type: 0, status: 1, totalStake: 10, totalWin: 19, totalOdds: 1.9, createdDate: QUANDO,
  currency: 'UST', eventName: 'Grêmio vs. Internacional', bonusPart: 0, selectionsCount: null }, o);
const selecao = (o = {}) => Object.assign({ eventId: 901, eventName: 'Grêmio vs. Internacional', marketName: 'Total', name: 'Mais de', spec: '2.5',
  sportId: 66, champId: 4001, price: 1.9, status: 1 }, o);
const detalhe = (o = {}, sels = [selecao()]) => ({ bet: Object.assign(resumo(), { selections: sels }, o) });
const lista = (bets, isLastPage = true) => ({ url: HIST, corpo: JSON.stringify({ isLastPage, bets }) });
const det = (d) => ({ url: DET, corpo: JSON.stringify(d) });
const menu = { url: MENU, corpo: JSON.stringify({ sports: [{ id: 66, iconName: 'soccer' }, { id: 145, iconName: 'e-sports-+' }], champs: [{ id: 4001, name: 'Brasileirão Série A' }] }) };

test('leitor: aposta só com o resumo da lista (sem mercado) e com o detalhe (mercado, esporte e campeonato)', () => {
  const so = lerApostasWeiss([lista([resumo()])]);
  assert.deepEqual(so.bets, [{ extId: '7000000001', placedAt: Date.parse(QUANDO), odd: 1.9, currency: 'USDT', stake: 10, payout: 19, status: 'win',
    sport: '', competition: '', dataDepois: true, event: 'Grêmio x Internacional', market: '' }]);
  assert.deepEqual(so.semDetalhe, ['7000000001']);
  assert.equal(so.maisPaginas, false);

  const com = lerApostasWeiss([menu, lista([resumo()], false), det(detalhe())]);
  assert.deepEqual(com.bets[0], { extId: '7000000001', placedAt: Date.parse(QUANDO), odd: 1.9, currency: 'USDT', stake: 10, payout: 19, status: 'win',
    sport: 'Futebol', competition: 'Brasileirão Série A', event: 'Grêmio x Internacional', market: 'Total: Mais de 2.5' });
  assert.deepEqual(com.semDetalhe, []);
  assert.equal(com.maisPaginas, true, 'a Altenar avisa que há mais páginas');
});

test('leitor: status e retorno, nomes de jogo, moeda', () => {
  const r = (status, payout, stake = 10, odd = 2) => resultado({ status, stake, payout, odd });
  for (const s of [0, 3, 10, 17, 20]) assert.equal(r(s, 0).status, 'pendente');
  assert.deepEqual(r(2, 0), { status: 'loss', payout: 0 });
  assert.deepEqual(r(1, 20), { status: 'win', payout: 20 });
  assert.deepEqual(r(8, 10), { status: 'void', payout: 10 });
  assert.deepEqual(r(21, 15), { status: 'halfwin', payout: 15 });
  assert.deepEqual(r(2, 5), { status: 'halfloss', payout: 5 });
  assert.deepEqual(r(4, 12.5), { status: 'cashout', payout: 12.5, review: false });
  assert.deepEqual(r(18, 7), { status: 'cashout', payout: 7, review: true });
  assert.deepEqual(r(99, 7), { desconhecido: true });
  assert.equal(evento('Lakers @ Celtics'), 'Celtics x Lakers', 'esportes americanos: mandante primeiro');
  assert.equal(evento('Grêmio vs. Internacional'), 'Grêmio x Internacional');
  assert.equal(moeda('UST'), 'USDT');
  assert.equal(moeda('btc'), 'BTC');
});

test('leitor: múltipla com e sem detalhe, turfe, bônus e cashout parcial', () => {
  const pernas = [selecao(), selecao({ eventId: 902, eventName: 'Flamengo vs. Palmeiras', marketName: 'Resultado', name: 'Flamengo', spec: '', price: 2 })];
  const m = converter(resumo({ id: 7000000002, type: 1, totalOdds: 3.8, status: 2, totalWin: 0, selectionsCount: 2 }), detalhe({ id: 7000000002, type: 1, totalOdds: 3.8, status: 2, totalWin: 0, selectionsCount: 2 }, pernas).bet);
  assert.equal(m.kind, 'multipla');
  assert.equal(m.event, 'Múltipla');
  assert.equal(m.market, 'Total: Mais de 2.5 (Grêmio x Internacional) + Resultado: Flamengo (Flamengo x Palmeiras)');
  assert.equal(m.status, 'loss');
  assert.equal(m.review, undefined);
  const semDet = converter(resumo({ id: 7000000003, type: 1, selectionsCount: 3 }));
  assert.equal(semDet.kind, 'multipla');
  assert.equal(semDet.review, true, 'múltipla sem as pernas fica para conferir');
  assert.deepEqual(converter(resumo(), detalhe({}, [selecao({ sportId: 165 })]).bet), { extId: 'turfe-7000000001', placedAt: 1795356000500, odd: 1.9, currency: 'USDT', stake: 10, payout: 19, status: 'win', semFicha: 'turfe' });
  assert.equal(converter(resumo({ bonusPart: 2 })).review, true);
  assert.equal(converter(resumo({ partialCashouts: [{ amount: 3 }] })).review, true);
  const r = lerApostasWeiss([lista([resumo(), resumo({ id: 7000000009, status: 77 })]), { url: HIST, corpo: '{quebrado' }]);
  assert.equal(r.bets.length, 1);
  assert.deepEqual(r.ignoradas, { 'status desconhecido': 1 });
  assert.equal(r.lidas, 2);
});

/* ------------------------------------------------------------------
   Extensão: weiss-pagina.js (dentro da página) num documento falso
   ------------------------------------------------------------------ */
test('extensão: weiss-pagina.js copia só histórico, detalhe e menu que a página recebeu e devolve a resposta original', async () => {
  const postados = [];
  const respostas = new Map();
  const win = {
    fetch: (url) => Promise.resolve(respostas.get(url) || { ok: true, url, clone() { return { text: async () => 'outra' }; } }),
    XMLHttpRequest: class { addEventListener() {} },
    postMessage: (m, origem) => postados.push({ m: JSON.parse(JSON.stringify(m)), origem }),
  };
  win.XMLHttpRequest.prototype.open = function () {};
  vm.runInContext(lerExt('weiss-pagina.js'), vm.createContext({ window: win, location: { href: 'https://weiss.bet/pt-br/sport/betHistory', origin: 'https://weiss.bet' }, URL, Reflect, Promise }));
  const corpo = JSON.stringify({ isLastPage: true, bets: [resumo()] });
  const resp = (url, texto) => ({ ok: true, url, clone() { return { text: async () => texto }; } });
  respostas.set(HIST, resp(HIST, corpo));
  respostas.set(DET, resp(DET, '{"bet":{}}'));
  respostas.set(MENU, resp(MENU, '{"sports":[]}'));
  const outra = 'https://sb2auth-altenar2.biahosted.com/api/WidgetAuth/GetDefaultSystemParams';
  respostas.set(outra, resp(outra, '{"token":"segredo"}'));
  const r = await win.fetch(HIST);
  assert.equal(r, respostas.get(HIST), 'a página recebe a mesma resposta');
  await win.fetch(DET);
  await win.fetch(MENU);
  await win.fetch(outra);
  await win.fetch('https://weiss.bet/api/user/balance');
  await new Promise((ok) => setTimeout(ok, 0));
  assert.deepEqual(postados.map((p) => [p.m.gestaoApostas, p.m.url, p.origem]), [
    ['weiss-resposta', HIST, 'https://weiss.bet'], ['weiss-resposta', DET, 'https://weiss.bet'], ['weiss-resposta', MENU, 'https://weiss.bet']]);
  assert.equal(postados[0].m.corpo, corpo);
});

/* ------------------------------------------------------------------
   Extensão: weiss.js (parte isolada) num documento falso
   ------------------------------------------------------------------ */
function rodarWeiss({ hash = '#ler-apostas', comAbas = true, logado = true } = {}) {
  const enviados = [], timers = [], cliques = [];
  let ouvinte = null;
  const botao = (texto) => ({ textContent: texto, parentElement: null, click() { cliques.push(texto); } });
  const abas = ['Aberto', 'Processado', 'Ganhou', 'Perdida', 'Cashout'].map(botao);
  const barra = { textContent: abas.map((a) => a.textContent).join(''), parentElement: null };
  abas.forEach((a) => { a.parentElement = { textContent: a.textContent, parentElement: barra }; });
  // outro botão "Processado" fora do histórico (ex.: depósitos): não pode ser clicado
  const outro = { textContent: 'Processado', parentElement: { parentElement: { textContent: 'Processado Depósitos Saques' } }, click() { throw new Error('clique errado'); } };
  const sombra = { querySelectorAll: (sel) => (sel === 'button' && comAbas ? [outro, ...abas] : []) };
  const topo = logado ? [{ textContent: 'Depósito' }, { textContent: 'Minha conta' }] : [{ textContent: 'Entrar' }, { textContent: 'Inscreva-Se' }];
  const doc = {
    querySelector: (sel) => (logado && sel.includes('/cashier/deposit') ? { textContent: 'Depósito' } : null),
    querySelectorAll: (sel) => (sel === 'button, a' ? topo : [{ shadowRoot: null }, { shadowRoot: sombra }]),
  };
  const win = { addEventListener: (ev, fn) => { if (ev === 'message') ouvinte = fn; } };
  vm.runInContext(lerExt('weiss.js'), vm.createContext({
    window: win, location: { hash }, document: doc,
    chrome: { runtime: { sendMessage: (m) => { enviados.push(JSON.parse(JSON.stringify(m))); return Promise.resolve(); } } },
    setTimeout: (fn, ms) => { const t = { fn, ms, ativo: true }; timers.push(t); return t; },
    clearTimeout: (t) => { if (t) t.ativo = false; },
    Set,
  }));
  const mandar = ({ url, corpo }, source = win) => ouvinte({ source, data: { gestaoApostas: 'weiss-resposta', url, corpo } });
  // roda os relógios até "ms" (os que os próprios relógios criam também, se couberem)
  const correr = (ms) => { for (let i = 0; i < 20; i++) { const ag = timers.splice(0); let rodou = false;
    for (const t of ag) if (t.ativo && t.ms <= ms) { t.ativo = false; t.fn(); rodou = true; } else if (t.ativo) timers.push(t); if (!rodou) break; } };
  // uma rodada só: os relógios criados agora ficam para a próxima
  const umPasso = (ms) => { for (const t of timers.splice(0)) if (t.ativo && t.ms <= ms) { t.ativo = false; t.fn(); } else if (t.ativo) timers.push(t); };
  return { enviados, mandar, correr, umPasso, cliques };
}

test('extensão: weiss.js pelo botão clica em "Processado" e depois em "Aberto" e manda tudo junto, com o menu', () => {
  const w = rodarWeiss();
  w.mandar(menu);
  w.mandar(lista([resumo({ id: 1, status: 0 })])); // primeira lista: a aba que a Weiss lembrou
  assert.deepEqual(w.cliques, ['Processado'], 'clicou na aba Processado do histórico');
  w.mandar({ url: 'https://evil.example.com/api/WidgetReports/widgetBetHistory', corpo: '{}' });
  w.mandar(lista([resumo()]), {}); // outra origem: ignorado
  w.mandar(lista([resumo()])); // lista "Processado"
  assert.equal(w.enviados.length, 0, 'espera juntar');
  w.correr(3000);
  assert.deepEqual(w.cliques, ['Processado', 'Aberto'], '3 segundos depois, a aba Aberto');
  w.mandar(lista([resumo({ id: 1, status: 0 })])); // lista "Aberto"
  assert.equal(w.enviados.length, 0);
  w.correr(9000);
  assert.equal(w.enviados.length, 1);
  const m = w.enviados[0];
  assert.equal(m.tipo, 'weiss-pagina');
  assert.equal(m.pagina, 'weiss:processadas');
  assert.deepEqual(m.respostas.map((r) => r.url), [MENU, HIST, HIST, HIST]);
  assert.deepEqual(m.diag, { motivo: 'fim', respostas: 3, listas: 3, menu: true, cliques: 2 });
  assert.equal(lerApostasWeiss(m.respostas).bets.length, 2, 'o programa do PC entende o que ela mandou');
  // o Lucas abre uma aposta na lista: o detalhe vai num novo envio, sem clicar de novo
  w.mandar(det(detalhe()));
  w.correr(3000);
  assert.equal(w.enviados.length, 2);
  assert.deepEqual(w.enviados[1].respostas.map((r) => r.url), [MENU, DET]);
  assert.equal(w.cliques.length, 2);
});

test('extensão: weiss.js aberto à mão não clica; pelo botão, clica mesmo se a primeira lista não vier; sem login avisa', () => {
  const w = rodarWeiss({ hash: '' });
  w.mandar(lista([]));
  w.correr(3000);
  assert.deepEqual(w.cliques, []);
  assert.equal(w.enviados[0].pagina, 'weiss:abertas');

  const d = rodarWeiss();
  d.correr(10000); // a primeira lista não chegou: clica assim mesmo
  assert.deepEqual(d.cliques, ['Processado', 'Aberto']);

  const s = rodarWeiss({ comAbas: false });
  s.mandar(menu); // o menu chega mesmo sem login
  s.correr(50000);
  assert.deepEqual(s.cliques, []);
  assert.equal(s.enviados.length, 1);
  assert.deepEqual(s.enviados[0].respostas, []);
  assert.equal(s.enviados[0].diag.motivo, 'nada');
});

test('extensão: weiss.js — aba "Processado" já aberta não pede nada: 6 s depois clica em "Aberto" mesmo assim', () => {
  const w = rodarWeiss();
  w.mandar(lista([resumo()])); // a Weiss lembrou "Processado"
  assert.deepEqual(w.cliques, ['Processado']);
  w.correr(5000);
  assert.deepEqual(w.cliques, ['Processado'], 'espera a lista da aba clicada');
  w.umPasso(6000);
  assert.deepEqual(w.cliques, ['Processado', 'Aberto']);
  assert.equal(w.enviados.length, 0);
  w.mandar(lista([resumo({ id: 1, status: 0 })]));
  w.correr(3000);
  assert.equal(w.enviados.length, 1);
  assert.equal(w.enviados[0].respostas.length, 2);
  assert.equal(w.enviados[0].diag.cliques, 2);
});

test('extensão: weiss.js sem login na Weiss avisa logo (duas olhadas seguidas), sem clicar', () => {
  const s = rodarWeiss({ comAbas: false, logado: false });
  s.mandar(menu); // o menu de esportes chega mesmo sem login
  s.correr(5000); // a página ainda carregando: não olha
  assert.equal(s.enviados.length, 0);
  s.correr(6000); // olha aos 6 s e de novo 2 s depois (este relógio de teste roda os dois)
  assert.equal(s.enviados.length, 1);
  const m = s.enviados[0];
  assert.equal(m.semLogin, true);
  assert.deepEqual(m.respostas, []);
  assert.equal(m.diag.motivo, 'sem-login');
  s.correr(40000);
  assert.equal(s.enviados.length, 1, 'não manda "nada" depois');
  assert.deepEqual(s.cliques, []);

  // logado, mas a lista demora: não confunde com falta de login
  const d = rodarWeiss({ comAbas: false });
  d.correr(9000);
  assert.ok(d.enviados.every((x) => !x.semLogin));

  // aberta à mão: não olha login
  const h = rodarWeiss({ hash: '', logado: false });
  h.correr(40000);
  assert.equal(h.enviados.length, 0);
});

/* ------------------------------------------------------------------
   Programa do PC: Weiss, com a conta criada sozinha
   ------------------------------------------------------------------ */
function memStore({ bets = [], settings = null, banks = null } = {}) {
  const db = { bets: new Map(bets.map((b) => [b.id, structuredClone(b)])), balances: new Map(), state: {}, settings: structuredClone(settings) };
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
const cotacao = async (cur) => (cur === 'USDT' ? 5.5 : null);
const BANCAS = { list: [{ id: 'b1', name: 'Principal' }, { id: 'b2', name: 'Cripto' }], active: 'b1' };

test('programa: Weiss sem conta — simulação, conta criada ao confirmar (USDT), mercado completado depois', async () => {
  const st = memStore({ settings: { accounts: [{ id: 'c', house: 'Cloudbet', name: 'Cloudbet principal', bankId: 'b2', collector: 'api' }] }, banks: BANCAS,
    bets: [{ id: 'imp_1', date: '2026-11-22', bookie: 'Weiss', team1: 'Grêmio', team2: 'Internacional', teams: 'Grêmio x Internacional',
      market: 'Over 2.5', odd: 1.9, stake: 50, result: 'win', profit: 45, createdAt: 1, notes: 'minha' }] });
  const deps = { store: st, rate: cotacao, now: Date.parse(QUANDO) + 3600000, avisos: null };
  const env = { MONITOR_PASTA: fs.mkdtempSync(path.join(os.tmpdir(), 'weiss-')) };
  const aberta = resumo({ id: 7000000005, status: 0, totalWin: 0, totalOdds: 2.5, totalStake: 4, eventName: 'Lakers @ Celtics', createdDate: '2026-11-22T20:00:00Z' });
  const msg = { tipo: 'apostas', casa: 'weiss', paginas: [{ pagina: 'weiss:processadas', respostas: [menu, lista([aberta]), lista([resumo()], false)] }] };

  const sim = await atender(msg, env, deps);
  assert.equal(sim.ok, true, sim.erro);
  assert.equal(sim.ensaio, true);
  assert.deepEqual(sim.contaNova, { name: 'Weiss principal', currency: 'USDT', banca: 'Cripto', criada: false });
  assert.equal(sim.maisAntigas, true, 'a lista tem mais páginas');
  assert.equal(st.writes, 0);
  assert.deepEqual(sim.plano.map((l) => [l.tipo, l.ficha || null]), [['liga', 'imp_1'], ['nova', null]]);
  assert.match(sim.plano[1].texto, /22\/11 · Celtics x Lakers · odd 2\.5 · R\$ 22,00 · pendente/);

  const ok = await atender(Object.assign({ confirmar: true }, msg), env, deps);
  assert.equal(ok.ok, true, ok.erro);
  assert.equal(ok.contaNova.criada, true);
  const conta = st.db.settings.accounts[1];
  assert.deepEqual([conta.house, conta.name, conta.currency, conta.bankId, conta.collector], ['Weiss', 'Weiss principal', 'USDT', 'b2', 'extensao']);
  assert.equal(ok.semMercado, 1, 'a ficha nova ainda está sem mercado');
  const casada = st.db.bets.get('imp_1');
  assert.equal(casada.extId, '7000000001');
  assert.equal(casada.market, 'Over 2.5', 'ficha do Lucas fica com o mercado dele');
  assert.equal(casada.notes, 'minha');
  const nova = st.db.bets.get('ext-weiss-7000000005');
  assert.equal(nova.market, '');
  assert.equal(nova.source, 'extensao');
  assert.equal(nova.notes, '');
  assert.equal(nova.stake, 22);

  // O Lucas abre a aposta na lista: o detalhe traz o mercado, que entra na ficha (e só nela).
  const detAberta = detalhe({ id: 7000000005, status: 0, totalWin: 0, totalOdds: 2.5, totalStake: 4, eventName: 'Lakers @ Celtics', createdDate: '2026-11-22T20:00:00Z' },
    [selecao({ eventId: 903, eventName: 'Lakers @ Celtics', marketName: 'Vencedor', name: 'Celtics', spec: '', sportId: 67, price: 2.5 })]);
  const depois = await atender({ tipo: 'apostas', casa: 'weiss', paginas: [{ pagina: 'weiss:abertas', respostas: [det(detAberta), det(detalhe())] }] }, env, deps);
  assert.equal(depois.ok, true, depois.erro);
  assert.equal(depois.mercados, 1);
  assert.equal(depois.semMercado, undefined);
  assert.equal(st.db.bets.get('ext-weiss-7000000005').market, 'Vencedor: Celtics');
  assert.equal(st.db.bets.get('imp_1').market, 'Over 2.5');
  assert.equal(st.db.state['weiss:' + conta.id].faltaMercado, undefined, 'nada mais faltando');

  // Se o Lucas já tivesse escrito um mercado, ele fica.
  st.db.bets.get('ext-weiss-7000000005').market = '';
  st.db.state['weiss:' + conta.id].faltaMercado = { 7000000005: 1 };
  st.db.bets.get('ext-weiss-7000000005').market = 'Celtics ML';
  await atender({ tipo: 'apostas', casa: 'weiss', paginas: [{ pagina: 'weiss:abertas', respostas: [det(detAberta)] }] }, env, deps);
  assert.equal(st.db.bets.get('ext-weiss-7000000005').market, 'Celtics ML');
});

/* ------------------------------------------------------------------
   Betrebels: "Login" com o usuário e a senha que o Chrome já preencheu (pedido do Lucas, 3/dez/2026, em teste)
   ------------------------------------------------------------------ */
function rodarBetrebels({ preenchido = true, captcha = false, guardado = null, entraDepois = true, hash = '#ler-apostas' } = {}) {
  const enviados = [], timers = [], cliques = [];
  const local = guardado ? { entrouBetrebels: guardado } : {};
  let logado = false, formAberto = false;
  const campo = (v) => ({ value: preenchido ? v : '' });
  const usuario = campo('olod'), senha = campo('x');
  const form = {
    querySelector: (sel) => {
      if (sel.includes('Username')) return usuario;
      if (sel.includes('password')) return senha;
      if (sel.includes('submit')) return { click() { cliques.push('login'); if (entraDepois) logado = true; } };
      if (sel.includes('captcha')) return captcha ? {} : null;
      return null;
    },
  };
  const abrir = { click() { cliques.push('abrir'); formAberto = true; } };
  const doc = {
    visibilityState: 'visible',
    querySelector: (sel) => {
      if (sel === '#UserBalance') return { textContent: logado ? 'R$ 36,21' : '' };
      if (sel.includes('btnLogin')) return logado ? null : abrir;
      if (sel === '#form-login') return formAberto ? form : null;
      return null;
    },
    querySelectorAll: () => [],
  };
  const win = { addEventListener: () => {} };
  vm.runInContext(lerExt('weiss.js'), vm.createContext({
    window: win, location: { hash, hostname: 'www.betrebels.com' }, document: doc,
    chrome: {
      runtime: { sendMessage: (m) => { enviados.push(JSON.parse(JSON.stringify(m))); return Promise.resolve(); } },
      storage: { local: { get: async (k) => ({ [k]: local[k] }), set: async (o) => { Object.assign(local, o); } } },
    },
    setTimeout: (fn, ms) => { const t = { fn, ms, ativo: true }; timers.push(t); return t; },
    clearTimeout: (t) => { if (t) t.ativo = false; },
    Set,
  }));
  const folga = () => new Promise((ok) => setImmediate(ok));
  // roda os relógios até "ms", deixando as promessas andarem entre eles
  const correr = async (ms) => {
    for (let i = 0; i < 80; i++) {
      await folga(); await folga();
      const ag = timers.splice(0);
      let rodou = false;
      for (const t of ag) if (t.ativo && t.ms <= ms) { t.ativo = false; t.fn(); rodou = true; } else if (t.ativo) timers.push(t);
      if (!rodou) { await folga(); if (!timers.some((t) => t.ativo && t.ms <= ms)) break; }
    }
  };
  return { enviados, cliques, local, correr, logado: () => logado };
}
const hojePC = new Date().toLocaleDateString('sv');

test('extensão: Betrebels sem login na leitura pedida aperta "Login" uma vez por dia, só com o formulário já preenchido', async () => {
  const b = rodarBetrebels();
  await b.correr(8000);
  assert.deepEqual(b.cliques, ['abrir', 'login']);
  assert.equal(b.local.entrouBetrebels, hojePC, 'marca a tentativa do dia');
  assert.equal(b.logado(), true);
  await b.correr(20000);
  assert.ok(b.enviados.every((m) => !m.semLogin), 'entrou: sem aviso');

  // já tentou hoje: não aperta de novo, avisa como antes
  const j = rodarBetrebels({ guardado: hojePC });
  await j.correr(8000);
  assert.deepEqual(j.cliques, []);
  assert.equal(j.enviados.length, 1);
  assert.equal(j.enviados[0].semLogin, true);
  assert.equal(j.enviados[0].diag.entrar, 'ja-tentou-hoje');

  // o Chrome não preencheu (ou não entregou a senha à página): abre o formulário, não aperta, avisa e não gasta o dia
  const v = rodarBetrebels({ preenchido: false });
  await v.correr(8000);
  assert.deepEqual(v.cliques, ['abrir']);
  assert.equal(v.enviados[0].diag.entrar, 'nao-preenchido');
  assert.equal(v.local.entrouBetrebels, undefined);

  // captcha no formulário: não aperta
  const c = rodarBetrebels({ captcha: true });
  await c.correr(8000);
  assert.deepEqual(c.cliques, ['abrir']);
  assert.equal(c.enviados[0].diag.entrar, 'captcha');

  // apertou e continuou sem login: avisa 20 s depois
  const f = rodarBetrebels({ entraDepois: false });
  await f.correr(8000);
  assert.deepEqual(f.cliques, ['abrir', 'login']);
  assert.equal(f.enviados.length, 0);
  await f.correr(20000);
  assert.equal(f.enviados.length, 1);
  assert.equal(f.enviados[0].diag.motivo, 'login-falhou');

  // aberta pelo Lucas (sem #ler-apostas): nunca tenta
  const h = rodarBetrebels({ hash: '' });
  await h.correr(45000);
  assert.deepEqual(h.cliques, []);
});
