// Melbet pela extensão (dez/2026): leitor do histórico (dados inventados no formato do site), as duas partes da
// extensão em documentos falsos e o programa do PC (conta criada sozinha, data do jogo, saldo). Também o aviso de login
// caído no Telegram (uma vez por dia e casa), o saldo lido no topo da página e as casas em aprendizado. Sem internet.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { lerApostasMelbet, converter, resultado, esporteMelbet } from '../melbet-leitor.mjs';
import { atender, avisarSemLogin, aprender, VERSAO } from '../stake.mjs';
import { localDate } from '../comum.mjs';

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const lerExt = (f) => fs.readFileSync(path.join(RAIZ, 'robo', 'extensao', f), 'utf8');
const ORIGEM = 'https://melbet-03787.pro';
const HIST = ORIGEM + '/bethistory-api/Web/GetBetInfoHistoryWithSummaryByDates';
const SALDO = ORIGEM + '/account-api/user/balance';

/* ------------------------------------------------------------------
   Dados inventados no formato da Melbet (bethistory-api)
   ------------------------------------------------------------------ */
const T = 1795356000; // 2026-11-22 11h de Brasília, segundos
const JOGO = T + 2 * 86400; // o jogo é dois dias depois (24/11)
const ev = (o = {}) => Object.assign({ GameId: 701, MainGameId: 701, StartDate: JOGO, SportName: 'Football', ChampName: 'Brazil. Serie A',
  Opp1Name: 'Grêmio', Opp2Name: 'Internacional', GameName: 'Grêmio - Internacional', GameTypeName: '', PeriodName: '',
  EventTypeName: 'Total Over (2.5)', Coef: 2.14, EventStatus: 'Win', IsFinished: true }, o);
const aposta = (o = {}, evs = [ev()]) => Object.assign({ BetId: 91157765811, BetTypeId: 0, BetTypeName: 'Single', BetDate: T, BetSettlingDate: JOGO + 7200,
  BetStatus: 4, BetSum: 50, Coef: 2.14, CurrencyCode: 'BRL', PayoutSum: 107, UnixGameStartDate: JOGO, Events: evs }, o);
const lista = (bets, url = HIST) => ({ url, corpo: JSON.stringify({ BetInfos: bets, BetsSummaryInfo: { Count: bets.length } }) });
const saldo = (money = 812.5) => ({ url: SALDO, corpo: JSON.stringify({ balance: [{ money, kode: 'BRL', TypeAccount: 0, typ: 0 }, { money: 30, kode: 'BRL', TypeAccount: 1, typ: 1 }], bonus: [] }) });

test('leitor: simples liquidada vira aposta do contrato (evento, mercado, odd, valores, esporte, data do jogo)', () => {
  const r = lerApostasMelbet([lista([aposta()]), saldo()]);
  assert.equal(r.lidas, 1);
  assert.deepEqual(r.bets, [{ extId: '91157765811', placedAt: T * 1000, odd: 2.14, currency: 'BRL', stake: 50, payout: 107, status: 'win',
    sport: 'Futebol', competition: 'Brazil. Serie A', eventAt: JOGO * 1000, event: 'Grêmio x Internacional', market: 'Total Over (2.5)' }]);
  assert.deepEqual(r.saldos, [{ amount: 812.5, currency: 'BRL' }], 'só a conta principal (a de bônus fica de fora)');
  // estatística (faltas) com o período; jogo só com o nome
  const b = converter(aposta({}, [ev({ GameTypeName: 'Fouls', PeriodName: '1st half', EventTypeName: 'Total Under (21.5)', Opp1Name: '', Opp2Name: '' })]));
  assert.equal(b.market, 'Fouls 1st half: Total Under (21.5)');
  assert.equal(b.event, 'Grêmio x Internacional');
  // sem a hora de cada jogo: a do jogo da aposta
  assert.equal(converter(aposta({}, [ev({ StartDate: 0 })])).eventAt, JOGO * 1000);
  assert.equal(esporteMelbet('Ice Hockey'), esporteMelbet('ice hockey'));
  assert.equal(esporteMelbet('Football'), 'Futebol');
});

test('leitor: resultado pelo status e pelo retorno real', () => {
  const r = (status, payout, liquidada = true, stake = 50, odd = 2) => resultado({ status, stake, payout, odd, liquidada });
  assert.deepEqual(r(1, 0, false), { status: 'pendente', payout: 0, review: false });
  assert.deepEqual(r(2, 0), { status: 'loss', payout: 0, review: false });
  assert.deepEqual(r(4, 100), { status: 'win', payout: 100, review: false });
  assert.deepEqual(r(3, 50), { status: 'void', payout: 50, review: false });
  assert.deepEqual(r(4, 75), { status: 'halfwin', payout: 75, review: false });
  assert.deepEqual(r(2, 25), { status: 'halfloss', payout: 25, review: false });
  assert.deepEqual(r(5, 60), { status: 'cashout', payout: 60 }, 'vendida');
  assert.deepEqual(r(4, 83), { status: 'cashout', payout: 83, review: true }, 'retorno estranho fica para conferir');
  assert.deepEqual(r(9, 0, false), { status: 'pendente', payout: 0, review: true }, 'status novo, ainda sem liquidar');
  assert.deepEqual(r(9, 100), { status: 'win', payout: 100, review: true }, 'status novo liquidado: pelo retorno, para conferir');
});

test('leitor: múltipla (data do último jogo), criar aposta no mesmo jogo, sistema, turfe, repetidas e respostas estranhas', () => {
  const outro = ev({ GameId: 702, MainGameId: 702, StartDate: JOGO + 86400, Opp1Name: 'Bahia', Opp2Name: 'Vitória', EventTypeName: 'W1', Coef: 1.5 });
  const mult = converter(aposta({ BetId: 2, BetTypeName: 'Accumulator', Coef: 3.21, BetStatus: 1, BetSettlingDate: 0, PayoutSum: 0 }, [ev(), outro]));
  assert.equal(mult.kind, 'multipla');
  assert.equal(mult.event, 'Múltipla');
  assert.equal(mult.status, 'pendente');
  assert.equal(mult.eventAt, (JOGO + 86400) * 1000, 'múltipla: o último jogo');
  assert.deepEqual(mult.legs, [{ event: 'Grêmio x Internacional', market: 'Total Over (2.5)' }, { event: 'Bahia x Vitória', market: 'W1' }]);
  const mesmo = converter(aposta({ BetId: 3 }, [ev(), ev({ EventTypeName: 'Both Teams To Score - Yes', GameId: 7011 })]));
  assert.equal(mesmo.kind, undefined);
  assert.equal(mesmo.event, 'Grêmio x Internacional');
  assert.equal(mesmo.market, 'Total Over (2.5) + Both Teams To Score - Yes');
  assert.equal(converter(aposta({ BetId: 4, BetTypeName: 'System 2/3' }, [ev(), outro])).review, true, 'sistema: conferir');
  assert.deepEqual(converter(aposta({ BetId: 5 }, [ev({ SportName: 'Horse Racing' })])), { ignorar: 'turfe' });
  assert.deepEqual(converter({ BetId: 6, BetDate: T, Events: [] }), { ignorar: 'outras' });

  // A mesma aposta em duas respostas (em aberto e depois liquidada): conta uma vez, vale a mais recente.
  const r = lerApostasMelbet([
    lista([aposta({ BetStatus: 1, BetSettlingDate: 0, PayoutSum: 0 }), aposta({ BetId: 5 }, [ev({ SportName: 'Horse Racing' })])]),
    lista([aposta()]),
    { url: ORIGEM + '/outra-api/x', corpo: JSON.stringify({ BetInfos: [aposta({ BetId: 9 })] }) }, // outro endereço: ignorado
    { url: HIST, corpo: 'não é json' },
    null,
  ]);
  assert.deepEqual(r.bets.map((b) => [b.extId, b.status]), [['91157765811', 'win']]);
  assert.deepEqual(r.ignoradas, { turfe: 1 });
  assert.equal(r.lidas, 2);
  assert.deepEqual(lerApostasMelbet(null).bets, []);
});

/* ------------------------------------------------------------------
   Extensão: melbet-pagina.js (dentro da página) num documento falso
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
  XHRFalso.prototype.open = function (metodo, url) { abertos.push([metodo, url]); };
  const original = (url) => Promise.resolve(respostasFalsas.get(url) || { ok: true, url, clone() { return { text: async () => 'outra' }; } });
  const win = { fetch: original, XMLHttpRequest: XHRFalso, postMessage: (m, origem) => postados.push({ m: JSON.parse(JSON.stringify(m)), origem }) };
  vm.runInContext(lerExt('melbet-pagina.js'), vm.createContext({ window: win, location: { href: ORIGEM + '/en/office/history', origin: ORIGEM }, URL, Reflect, Promise }));
  return { win, postados, respostasFalsas, abertos };
}

test('extensão: melbet-pagina.js copia só o histórico e o saldo do próprio endereço e devolve a resposta original', async () => {
  const { win, postados, respostasFalsas, abertos } = rodarPagina();
  const corpo = lista([aposta()]).corpo;
  const resp = { ok: true, url: HIST, clone() { return { text: async () => corpo }; } };
  respostasFalsas.set(HIST, resp);
  assert.equal(await win.fetch(HIST, { method: 'POST' }), resp, 'a página recebe a mesma resposta');
  await win.fetch(ORIGEM + '/en/line/football'); // outra página do site: não
  const espelho = 'https://evil.example.com/bethistory-api/Web/GetBetInfoHistoryWithSummaryByDates';
  respostasFalsas.set(espelho, { ok: true, url: espelho, clone() { throw new Error('não devia ler'); } });
  await win.fetch(espelho); // outro site com o mesmo caminho: não
  respostasFalsas.set(HIST + '?x', { ok: false, url: HIST, clone() { throw new Error('não devia ler'); } });
  await win.fetch(HIST + '?x'); // resposta com erro: não
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(postados, [{ m: { gestaoApostas: 'melbet-resposta', url: HIST, corpo }, origem: ORIGEM }]);

  // saldo pelo XMLHttpRequest, com endereço relativo
  const x = new win.XMLHttpRequest();
  x.open('GET', '/account-api/user/balance');
  x.terminar(200, saldo().corpo);
  const y = new win.XMLHttpRequest();
  y.open('GET', '/account-api/user/profile');
  y.terminar(200, '{"email":"x"}');
  assert.deepEqual(abertos, [['GET', '/account-api/user/balance'], ['GET', '/account-api/user/profile']], 'o pedido da página segue igual');
  assert.equal(postados.length, 2);
  assert.equal(postados[1].m.url, SALDO);
});

/* ------------------------------------------------------------------
   Extensão: melbet.js (parte isolada) num documento falso
   ------------------------------------------------------------------ */
function rodarMelbet({ hash = '#ler-apostas', logado = true } = {}) {
  const enviados = [], timers = [];
  let ouvinte = null;
  const botoes = (logado ? ['Deposit', 'Bet history'] : ['Log in', 'Registration', 'Sports']).map((t) => ({ textContent: t }));
  const win = { addEventListener: (ev, fn) => { if (ev === 'message') ouvinte = fn; } };
  win.top = win;
  vm.runInContext(lerExt('melbet.js'), vm.createContext({
    window: win, location: { hash },
    document: { querySelectorAll: () => botoes, visibilityState: 'hidden' },
    chrome: { runtime: { sendMessage: (m) => { enviados.push(JSON.parse(JSON.stringify(m))); return Promise.resolve(); } } },
    setTimeout: (fn, ms) => { const t = { fn, ms, ativo: true }; timers.push(t); return t; },
    clearTimeout: (t) => { if (t) t.ativo = false; },
  }));
  const mandar = (url, corpo, source = win) => ouvinte({ source, data: { gestaoApostas: 'melbet-resposta', url, corpo } });
  const correr = (ms) => { for (const t of timers.splice(0)) if (t.ativo && t.ms <= ms) t.fn(); else if (t.ativo) timers.push(t); };
  return { enviados, mandar, correr };
}

test('extensão: melbet.js junta histórico e saldo e manda ao fundo; não clica; sem login (leitura pedida) avisa', () => {
  const m = rodarMelbet();
  m.mandar(SALDO, saldo().corpo);
  m.mandar(HIST, lista([aposta()]).corpo);
  m.mandar('https://evil.example.com/x', '{}');
  m.mandar(HIST, lista([aposta()]).corpo, {}); // de outra janela: ignorado
  assert.equal(m.enviados.length, 0, 'espera juntar');
  m.correr(3000);
  assert.equal(m.enviados.length, 1);
  const msg = m.enviados[0];
  assert.equal(msg.tipo, 'melbet-pagina');
  assert.equal(msg.pagina, 'melbet:historico');
  assert.deepEqual(msg.respostas.map((r) => r.url), [HIST, SALDO]);
  assert.deepEqual(msg.diag, { motivo: 'fim', respostas: 1, listas: 1, saldo: true, vis: 'hidden' });
  assert.equal(lerApostasMelbet(msg.respostas).bets.length, 1, 'o programa do PC entende o que ela mandou');
  m.correr(8000); m.correr(2000); m.correr(40000);
  assert.equal(m.enviados.length, 1, 'logado e com a lista: nada de aviso nem de "nada"');
  // o Lucas muda as datas na lista: vai num novo envio
  m.mandar(HIST, lista([aposta({ BetId: 2 })]).corpo);
  m.correr(3000);
  assert.equal(m.enviados.length, 2);

  // sem login, na leitura pedida: duas olhadas seguidas e avisa
  const s = rodarMelbet({ logado: false });
  s.correr(8000);
  assert.equal(s.enviados.length, 0, 'primeira olhada: pode ser a página carregando');
  s.correr(2000);
  assert.equal(s.enviados.length, 1);
  assert.equal(s.enviados[0].semLogin, true);
  assert.deepEqual(s.enviados[0].respostas, []);
  s.correr(40000);
  assert.equal(s.enviados.length, 1);

  // logado, mas a lista não chegou: "nada" no fim do prazo
  const n = rodarMelbet();
  n.correr(8000); n.correr(2000); n.correr(40000);
  assert.equal(n.enviados.length, 1);
  assert.equal(n.enviados[0].diag.motivo, 'nada');

  // aberta pelo Lucas (sem #ler-apostas): não olha login nem avisa "nada"
  const h = rodarMelbet({ hash: '', logado: false });
  h.correr(8000); h.correr(2000); h.correr(40000);
  assert.equal(h.enviados.length, 0);
  assert.doesNotMatch(lerExt('melbet.js').replace(/\/\/.*$/gm, ''), /\.click\s*\(/);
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
const real = async (cur) => (cur === 'BRL' ? 1 : cur === 'USD' || cur === 'USDT' ? 5 : null);
const pasta = () => fs.mkdtempSync(path.join(os.tmpdir(), 'melbet-'));
const BANCAS = { list: [{ id: 'b1', name: 'Principal' }, { id: 'b2', name: 'Cripto' }], active: 'b1' };
// Ficha que o Lucas fez com a data do jogo (24/11), não a da aposta (22/11)
const doLucas = { id: 'f_1', date: '2026-11-24', bookie: 'Melbet', team1: 'Bahia', team2: 'Vitória', teams: 'Bahia x Vitória', market: 'Bahia vence',
  odd: 1.8, stake: 30, result: 'pendente', profit: 0, createdAt: T * 1000, notes: 'minha' };

test('programa: Melbet sem conta — simulação, conta criada ao confirmar, ficha com a data do jogo, saldo gravado', async () => {
  const st = memStore({ settings: { accounts: [] }, banks: BANCAS, bets: [doLucas] });
  const base = pasta();
  const deps = { store: st, rate: real, now: (JOGO + 9000) * 1000, avisos: null };
  const casada = aposta({ BetId: 3, BetStatus: 1, BetSettlingDate: 0, PayoutSum: 0, Coef: 1.8, BetSum: 30 },
    [ev({ GameId: 9, MainGameId: 9, Opp1Name: 'Bahia', Opp2Name: 'Vitória', EventTypeName: 'W1', Coef: 1.8 })]);
  const msg = { tipo: 'apostas', casa: 'melbet', paginas: [{ pagina: 'melbet:historico', respostas: [lista([aposta(), casada]), saldo()] }] };

  const sim = await atender(msg, { MONITOR_PASTA: base }, deps);
  assert.equal(sim.ok, true, sim.erro);
  assert.equal(sim.ensaio, true);
  assert.deepEqual(sim.contaNova, { name: 'Melbet principal', currency: 'BRL', banca: 'Principal', criada: false });
  assert.equal(st.writes, 0, 'simulação não grava nada');
  assert.deepEqual(sim.plano.map((l) => [l.tipo, l.ficha || null]), [['nova', null], ['liga', 'f_1']]);

  const ok = await atender(Object.assign({ confirmar: true }, msg), { MONITOR_PASTA: base }, deps);
  assert.equal(ok.ok, true, ok.erro);
  assert.equal(ok.ensaio, false);
  assert.equal(ok.saldo, true);
  const conta = st.db.settings.accounts[0];
  assert.deepEqual({ ...conta, id: undefined }, { id: undefined, house: 'Melbet', name: 'Melbet principal', bankId: 'b1', currency: 'BRL', collector: 'extensao' });
  const ficha = st.db.bets.get('ext-melbet-91157765811');
  assert.equal(ficha.date, '2026-11-24', 'data do jogo');
  assert.equal(ficha.createdAt, T * 1000, 'createdAt = hora da aposta (unidade e limites)');
  assert.equal(ficha.result, 'win');
  assert.equal(ficha.profit, 57);
  assert.equal(ficha.source, 'extensao');
  assert.equal(ficha.notes, '');
  const lucas = st.db.bets.get('f_1');
  assert.equal(lucas.extId, '3', 'casou pela data do jogo');
  assert.equal(lucas.notes, 'minha', 'a observação é só do Lucas');
  assert.equal(st.db.bets.size, 2, 'sem duplicar');
  assert.deepEqual({ ...st.db.balances.get(conta.id), at: 0 }, { amount: 812.5, currency: 'BRL', at: 0, source: 'extensao' });
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(base, 'datas-jogos.json'), 'utf8')), { 'ext-melbet-91157765811': '2026-11-24' },
    'data do jogo guardada no PC (só fichas criadas pelo coletor)');
  assert.ok(st.db.state['melbet:' + conta.id]);
});

test('programa: saldo lido no topo da página (Duel em USDT numa conta em dólar); moeda diferente não entra', async () => {
  const conta = { id: 'acc-d', house: 'Duel', name: 'Duel principal', bankId: 'b1', currency: 'USD', collector: 'extensao' };
  const LISTA = 'https://api-a-1234.sptpub.com/api/v1/my_bets/list?currency=USD&status=';
  const vazia = { url: LISTA, corpo: JSON.stringify({ count: 0, results: [] }) };
  const st = memStore({ settings: { accounts: [conta] }, banks: BANCAS, state: { 'duel:acc-d': { at: 1, full: true, seen: {} } } });
  const deps = { store: st, rate: real, now: T * 1000, avisos: null };
  let r = await atender({ tipo: 'apostas', casa: 'duel', paginas: [{ pagina: 'duel:todas', respostas: [vazia], saldo: { valor: 5.8242892, moeda: 'USDT' } }] }, { MONITOR_PASTA: pasta() }, deps);
  assert.equal(r.ok, true, r.erro);
  assert.equal(r.saldo, true);
  assert.deepEqual(st.db.balances.get('acc-d'), { amount: 5.8242892, currency: 'USDT', at: T * 1000, source: 'extensao' });
  const st2 = memStore({ settings: { accounts: [conta] }, banks: BANCAS, state: { 'duel:acc-d': { at: 1, full: true, seen: {} } } });
  r = await atender({ tipo: 'apostas', casa: 'duel', paginas: [{ pagina: 'duel:todas', respostas: [vazia], saldo: { valor: 30, moeda: 'BRL' } }] }, { MONITOR_PASTA: pasta() }, Object.assign({}, deps, { store: st2 }));
  assert.equal(r.saldo, false);
  assert.equal(st2.db.balances.size, 0);
  // Weiss: a moeda só aparece como ícone (vazia) = a da conta
  const w = { id: 'acc-w', house: 'Weiss', name: 'Weiss principal', bankId: 'b2', currency: 'USDT', collector: 'extensao' };
  const st3 = memStore({ settings: { accounts: [w] }, banks: BANCAS, state: { 'weiss:acc-w': { at: 1, full: true, seen: {} } } });
  r = await atender({ tipo: 'apostas', casa: 'weiss', paginas: [{ pagina: 'weiss:processadas', respostas: [], saldo: { valor: 12.4, moeda: '' } }] }, { MONITOR_PASTA: pasta() }, Object.assign({}, deps, { store: st3 }));
  assert.equal(r.ok, true, r.erro);
  assert.equal(st3.db.balances.get('acc-w').currency, 'USDT');
});

test('login caído: aviso no Telegram no máximo uma vez por dia e casa; falha do Telegram tenta de novo depois', async () => {
  const base = pasta();
  const enviadas = [];
  const tg = { falhar: false, async send(t) { if (tg.falhar) throw new Error('fora do ar'); enviadas.push(t); return {}; } };
  const deps = (now) => ({ telegram: tg, segredos: () => ({ TELEGRAM_BOT_TOKEN: 't', TELEGRAM_CHAT_ID: '1' }), now });
  const dia1 = Date.parse('2026-12-03T15:00:00Z'), dia2 = Date.parse('2026-12-04T15:00:00Z');
  assert.deepEqual(await avisarSemLogin('betrebels', { MONITOR_PASTA: base }, deps(dia1)), { ok: true, enviado: true });
  assert.equal(enviadas[0], '🔑 <b>Betrebels</b>: entre de novo no Chrome. A extensão não achou o login na Betrebels; toque em "Abrir só a Betrebels" na extensão: a janela de login abre já preenchida, é só apertar Login.');
  assert.deepEqual(await avisarSemLogin('betrebels', { MONITOR_PASTA: base }, deps(dia1 + 3600e3)), { ok: true, enviado: false }, 'mesmo dia: não repete');
  tg.falhar = true;
  assert.equal((await avisarSemLogin('duel', { MONITOR_PASTA: base }, deps(dia1))).ok, false);
  tg.falhar = false;
  assert.deepEqual(await avisarSemLogin('duel', { MONITOR_PASTA: base }, deps(dia1)), { ok: true, enviado: true }, 'a falha não contou como avisado');
  assert.deepEqual(await avisarSemLogin('betrebels', { MONITOR_PASTA: base }, deps(dia2)), { ok: true, enviado: true }, 'outro dia: avisa de novo');
  assert.equal(enviadas.length, 3);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(base, 'login-avisos.json'), 'utf8')), { betrebels: localDate(dia2), duel: localDate(dia1) });
  // sem Telegram configurado: não avisa e não marca
  assert.deepEqual(await avisarSemLogin('weiss', { MONITOR_PASTA: base }, { segredos: () => ({}), now: dia1 }), { ok: true, enviado: false, semTelegram: true });
  // pelo programa (mensagem da extensão); casa estranha é recusada
  assert.deepEqual(await atender({ tipo: 'semLogin', casa: 'stake' }, { MONITOR_PASTA: base }, deps(dia1)), { ok: true, enviado: true });
  assert.equal((await atender({ tipo: 'semLogin', casa: 'constructor' }, { MONITOR_PASTA: base }, deps(dia1))).ok, false);
  assert.deepEqual(await atender({ tipo: 'ping' }), { ok: true, versao: VERSAO });
  assert.equal(VERSAO, 5);
});

test('aprendizado (Marathonbet): guarda só no PC, num arquivo por casa que não passa de 8 MB', () => {
  const base = pasta();
  const r = aprender({ casa: 'marathonbet', pagina: '/su/quadro (quadro)', respostas: [{ url: 'https://x/bets', corpo: { a: 1 } }], html: '<div>Minhas apostas</div>' }, { MONITOR_PASTA: base });
  assert.deepEqual(r, { ok: true, guardadas: 1 });
  const j = JSON.parse(fs.readFileSync(path.join(base, 'aprender-marathonbet.json'), 'utf8'));
  assert.equal(j.casa, 'marathonbet');
  assert.deepEqual(j.entradas[0].respostas, [{ url: 'https://x/bets', corpo: { a: 1 } }]);
  assert.match(fs.readFileSync(path.join(base, 'stake.log'), 'utf8'), /Marathonbet \(aprendizado\): página guardada no PC \(1 no arquivo\)/);
  for (let i = 0; i < 6; i++) aprender({ casa: 'marathonbet', pagina: '/en/myaccount', respostas: [], html: 'x'.repeat(1500000) }, { MONITOR_PASTA: base });
  const m = JSON.parse(fs.readFileSync(path.join(base, 'aprender-marathonbet.json'), 'utf8'));
  assert.equal(m.entradas.length, 5, 'as mais antigas saem');
  assert.ok(fs.statSync(path.join(base, 'aprender-marathonbet.json')).size <= 8 * 1024 * 1024);
  assert.deepEqual(aprender({ casa: 'mystake' }, { MONITOR_PASTA: base }), { ok: false, erro: 'Casa desconhecida.' }, 'a MyStake já tem leitor');
  assert.deepEqual(aprender({ casa: '__proto__' }, { MONITOR_PASTA: base }), { ok: false, erro: 'Casa desconhecida.' });
  assert.deepEqual(aprender({ casa: 'stake' }, { MONITOR_PASTA: base }), { ok: false, erro: 'Casa desconhecida.' });
});
