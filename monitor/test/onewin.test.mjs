// 1win pela extensão (dez/2026): leitor do histórico (dados inventados no formato do site), as duas partes da extensão
// em documentos falsos e o programa do PC (conta criada sozinha, data do jogo, saldo). Sem internet.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { lerApostasOneWin, converter, resultado, STATUS } from '../onewin-leitor.mjs';
import { atender } from '../stake.mjs';

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const lerExt = (f) => fs.readFileSync(path.join(RAIZ, 'robo', 'extensao', f), 'utf8');
const ORIGEM = 'https://1win.com';
const HIST = 'https://api-gateway.top-parser.com/bets/history/get-many';
const SALDO = ORIGEM + '/api/USER-SERVICE-API/api-v1-balances-get-activated';

/* ------------------------------------------------------------------
   Dados inventados no formato da 1win (bets/history/get-many)
   ------------------------------------------------------------------ */
const T = Date.parse('2026-11-22T14:00:00Z'); // hora da aposta
const JOGO = T + 2 * 86400000; // o jogo é dois dias depois (24/11)
const sel = (o = {}) => Object.assign({ status: 2, isHalfReturn: false,
  match: { id: 44231175, matchId: 44231175, service: 'PREMATCH', homeTeam: { id: 1, name: 'Uniao Corinthians' }, awayTeam: { id: 2, name: 'Unifacisa' },
    competitors: [{ id: 1, name: 'Uniao Corinthians' }, { id: 2, name: 'Unifacisa' }], startAt: JOGO / 1000, status: 'Ended' },
  odd: { id: 'x', cf: 1.63, name: 'Unifacisa', groupName: 'Winner (incl. OT)' }, oddGroup: { id: '9448', name: 'Winner (incl. OT)' },
  sport: { id: 23, name: 'Basketball', slug: 'basketball' }, category: { name: 'Brazil' }, tournament: { id: 3510, name: 'NBB', isEsport: false } }, o);
const item = (o = {}, sels = [sel()]) => ({ bet: Object.assign({ betType: 'ordinary', bonusPercent: 0, createdAt: new Date(T).toISOString(), currencyCode: 'BRL',
  id: '429510395', status: 2, amount: 100, profitAmount: 163, bonusAmount: 0, possibleProfitAmount: 163, cf: 1.63, freebetAmount: 0, wallet: 'real' }, o), selections: sels });
const lista = (itens, total = itens.length) => ({ url: HIST, corpo: JSON.stringify({ result: { items: itens, meta: { total } } }) });
const saldo = (brl = 50) => ({ url: SALDO, corpo: JSON.stringify([{ amount: 0.0001, balance: 0.0001, currency: 'BTC', timestamp: 1 }, { amount: brl, balance: brl, currency: 'BRL', timestamp: 1 }]) });

test('leitor: simples liquidada vira aposta do contrato (evento, mercado, odd, valores, esporte, data do jogo) e saldo em reais', () => {
  const r = lerApostasOneWin([lista([item()]), saldo()]);
  assert.equal(r.lidas, 1);
  assert.deepEqual(r.bets, [{ extId: '429510395', placedAt: T, odd: 1.63, currency: 'BRL', stake: 100, payout: 163, status: 'win',
    sport: 'Basquete', competition: 'NBB', eventAt: JOGO, event: 'Uniao Corinthians x Unifacisa', market: 'Winner (incl. OT): Unifacisa' }]);
  assert.equal(r.maisPaginas, false);
  assert.deepEqual(r.saldos.find((s) => s.currency === 'BRL'), { amount: 50, currency: 'BRL' });
  // escanteios: o mercado da casa + a seleção
  const b = converter(item({}, [sel({ odd: { cf: 2.28, name: 'Over 10.5' }, oddGroup: { name: 'Corners. Total' } })]));
  assert.equal(b.market, 'Corners. Total: Over 10.5');
});

test('leitor: resultado pelo status da 1win (0 aberto, 1 red, 2 green, 3 devolvida, 4 cash out) e pelo retorno real', () => {
  assert.deepEqual(STATUS, { aberto: 0, perdida: 1, ganhou: 2, devolvida: 3, vendida: 4 });
  const r = (status, retorno, stake = 100, odd = 2) => resultado({ status, stake, retorno, odd });
  assert.deepEqual(r(0, 200), { status: 'pendente', payout: 0 }, 'em aberto: o retorno é só o possível');
  assert.deepEqual(r(1, 0), { status: 'loss', payout: 0, review: false });
  assert.deepEqual(r(1, 200), { status: 'loss', payout: 0, review: false }, 'red com o retorno possível no campo: red');
  assert.deepEqual(r(2, 200), { status: 'win', payout: 200, review: false });
  assert.deepEqual(r(2, 150), { status: 'halfwin', payout: 150, review: false });
  assert.deepEqual(r(1, 50), { status: 'halfloss', payout: 50, review: false }, 'meio red');
  assert.deepEqual(r(3, 100), { status: 'void', payout: 100, review: false });
  assert.deepEqual(r(3, 0), { status: 'void', payout: 100, review: false }, 'devolvida sem valor: a stake');
  assert.deepEqual(r(4, 150, 150, 1.63), { status: 'cashout', payout: 150 }, 'cash out');
  assert.deepEqual(r(2, 183), { status: 'cashout', payout: 183, review: true }, 'retorno estranho fica para conferir');
  assert.deepEqual(r(7, 200), { status: 'win', payout: 200, review: true }, 'status novo: pelo retorno, para conferir');
});

test('leitor: múltipla (data do último jogo), mesmo jogo, sistema, aposta grátis, turfe, repetidas e respostas estranhas', () => {
  const outro = sel({ match: { id: 9, homeTeam: { name: 'Charlton Athletic' }, awayTeam: { name: 'Birmingham' }, startAt: (JOGO + 86400000) / 1000 },
    odd: { cf: 2, name: 'Over 10.5' }, oddGroup: { name: 'Corners. Total' }, sport: { name: 'Football', slug: 'football' }, tournament: { name: 'Championship' } });
  const mult = converter(item({ id: '2', betType: 'express', cf: 3.26, status: 0, profitAmount: 326 }, [sel(), outro]));
  assert.equal(mult.kind, 'multipla');
  assert.equal(mult.event, 'Múltipla');
  assert.equal(mult.status, 'pendente');
  assert.equal(mult.eventAt, JOGO + 86400000, 'múltipla: o último jogo');
  assert.deepEqual(mult.legs, [{ event: 'Uniao Corinthians x Unifacisa', market: 'Winner (incl. OT): Unifacisa' }, { event: 'Charlton Athletic x Birmingham', market: 'Corners. Total: Over 10.5' }]);
  assert.equal(mult.sport, '', 'esportes diferentes: sem esporte único');
  const mesmo = converter(item({ id: '3' }, [sel(), sel({ odd: { cf: 1.9, name: 'Over 160.5' }, oddGroup: { name: 'Total (incl. OT)' } })]));
  assert.equal(mesmo.kind, undefined);
  assert.equal(mesmo.market, 'Winner (incl. OT): Unifacisa + Total (incl. OT): Over 160.5');
  assert.equal(converter(item({ id: '4', betType: 'system' }, [sel(), outro])).review, true, 'sistema: conferir');
  assert.equal(converter(item({ id: '5', freebetAmount: 100 })).review, true, 'aposta grátis: conferir');
  assert.equal(converter(item({ id: '6', wallet: 'bonus' })).review, true, 'saldo de bônus: conferir');
  assert.deepEqual(converter(item({ id: '7' }, [sel({ sport: { name: 'Horse Racing', slug: 'horse-racing' } })])), { extId: 'turfe-7', placedAt: 1795356000000, odd: 1.63, currency: 'BRL', stake: 100, payout: 163, status: 'win', semFicha: 'turfe' });
  assert.deepEqual(converter({ bet: { id: '8', createdAt: new Date(T).toISOString() }, selections: [] }), { ignorar: 'outras' });
  assert.deepEqual(converter({ bet: { id: '9' }, selections: [sel()] }), { ignorar: 'sem data' });

  // A mesma aposta na lista e depois na atualização das em aberto: conta uma vez, vale a mais recente.
  const r = lerApostasOneWin([
    lista([item({ status: 0, profitAmount: 163 }), item({ id: '7' }, [sel({ sport: { name: 'Horse Racing' } })])], 40), // a lista tem mais
    { url: HIST, corpo: JSON.stringify({ result: { items: [item()], meta: { total: 1 } } }) },
    { url: 'https://evil.example.com/bets/history/get-many', corpo: lista([item({ id: '10' })]).corpo }, // outro endereço
    { url: HIST, corpo: 'não é json' },
    null,
  ]);
  assert.deepEqual(r.bets.map((b) => [b.extId, b.status]), [['429510395', 'win'], ['turfe-7', 'win']]); // turfe só para o saldo (semFicha)
  assert.equal(r.bets.filter((b) => b.semFicha).length, 1);
  assert.deepEqual(r.ignoradas, { turfe: 1 });
  assert.equal(r.lidas, 2);
  assert.equal(r.maisPaginas, true);
  assert.deepEqual(lerApostasOneWin(null).bets, []);
});

/* ------------------------------------------------------------------
   Extensão: onewin-pagina.js (dentro da página) num documento falso
   ------------------------------------------------------------------ */
function rodarPagina() {
  const postados = [];
  const respostas = new Map();
  class XHRFalso {
    constructor() { this.ouvintes = {}; this.status = 0; this.responseType = ''; this.responseText = ''; }
    addEventListener(ev, fn) { (this.ouvintes[ev] = this.ouvintes[ev] || []).push(fn); }
    terminar(status, texto) { this.status = status; this.responseText = texto; (this.ouvintes.load || []).forEach((fn) => fn()); }
  }
  const abertos = [];
  XHRFalso.prototype.open = function (metodo, url) { abertos.push([metodo, url]); };
  const original = (url) => Promise.resolve(respostas.get(url) || { ok: true, url, clone() { return { text: async () => 'outra' }; } });
  const win = { fetch: original, XMLHttpRequest: XHRFalso, postMessage: (m, origem) => postados.push({ m: JSON.parse(JSON.stringify(m)), origem }) };
  vm.runInContext(lerExt('onewin-pagina.js'), vm.createContext({ window: win, location: { href: ORIGEM + '/betting/bets-history', origin: ORIGEM }, URL, Reflect, Promise }));
  return { win, postados, respostas, abertos };
}

test('extensão: onewin-pagina.js copia só o histórico (servidor de esportes) e o saldo (próprio site) e devolve a resposta original', async () => {
  const { win, postados, respostas, abertos } = rodarPagina();
  const corpo = lista([item()]).corpo;
  const resp = { ok: true, url: HIST, clone() { return { text: async () => corpo }; } };
  respostas.set(HIST, resp);
  assert.equal(await win.fetch(HIST, { method: 'POST', body: '{"limit":150}' }), resp, 'a página recebe a mesma resposta');
  const s = { ok: true, url: SALDO, clone() { return { text: async () => saldo().corpo }; } };
  respostas.set(SALDO, s);
  await win.fetch(SALDO);
  const outroSaldo = 'https://evil.example.com/api/USER-SERVICE-API/api-v1-balances-get-activated';
  respostas.set(outroSaldo, { ok: true, url: outroSaldo, clone() { throw new Error('não devia ler'); } });
  await win.fetch(outroSaldo); // saldo de outro site: não
  const outra = 'https://api-gateway.top-parser.com/bets/place';
  respostas.set(outra, { ok: true, url: outra, clone() { throw new Error('não devia ler'); } });
  await win.fetch(outra); // outro endereço do servidor de esportes: não
  respostas.set(HIST + '?x', { ok: false, url: HIST, clone() { throw new Error('não devia ler'); } });
  await win.fetch(HIST + '?x'); // resposta com erro: não
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(postados.map((p) => [p.m.gestaoApostas, p.m.url, p.origem]), [['onewin-resposta', HIST, ORIGEM], ['onewin-resposta', SALDO, ORIGEM]]);
  assert.equal(postados[0].m.corpo, corpo);
  // pelo XMLHttpRequest também
  const x = new win.XMLHttpRequest();
  x.open('POST', HIST);
  x.terminar(200, corpo);
  assert.deepEqual(abertos, [['POST', HIST]], 'o pedido da página segue igual');
  assert.equal(postados.length, 3);
});

/* ------------------------------------------------------------------
   Extensão: onewin.js (parte isolada) num documento falso
   ------------------------------------------------------------------ */
function rodarOneWin({ hash = '', search = '?ler-apostas=1', logado = true } = {}) {
  const enviados = [], timers = [];
  let ouvinte = null;
  const botoes = (logado ? ['Deposit', 'Cash out for BRL 50.00'] : ['Login', 'Registration', 'Sports']).map((t) => ({ textContent: t }));
  const win = { addEventListener: (ev, fn) => { if (ev === 'message') ouvinte = fn; } };
  vm.runInContext(lerExt('onewin.js'), vm.createContext({
    window: win, location: { hash, search, origin: ORIGEM },
    document: { querySelectorAll: () => botoes, visibilityState: 'hidden' },
    chrome: { runtime: { sendMessage: (m) => { enviados.push(JSON.parse(JSON.stringify(m))); return Promise.resolve(); } } },
    setTimeout: (fn, ms) => { const t = { fn, ms, ativo: true }; timers.push(t); return t; },
    clearTimeout: (t) => { if (t) t.ativo = false; },
  }));
  const mandar = (url, corpo, source = win) => ouvinte({ source, data: { gestaoApostas: 'onewin-resposta', url, corpo } });
  const correr = (ms) => { for (const t of timers.splice(0)) if (t.ativo && t.ms <= ms) t.fn(); else if (t.ativo) timers.push(t); };
  return { enviados, mandar, correr };
}

test('extensão: onewin.js junta histórico e saldo e manda ao fundo; não clica; sem login (leitura pedida) avisa', () => {
  const m = rodarOneWin();
  m.mandar(SALDO, saldo().corpo);
  m.mandar(HIST, lista([item()]).corpo);
  m.mandar('https://evil.example.com/bets/history/get-many', '{}');
  m.mandar('https://evil.example.com/api/USER-SERVICE-API/api-v1-balances-get-activated', '[]'); // saldo de outro site: não
  m.mandar(HIST, lista([item()]).corpo, {}); // de outra janela: ignorado
  assert.equal(m.enviados.length, 0, 'espera juntar');
  m.correr(3000);
  assert.equal(m.enviados.length, 1);
  const msg = m.enviados[0];
  assert.equal(msg.tipo, 'onewin-pagina');
  assert.equal(msg.pagina, 'onewin:historico');
  assert.deepEqual(msg.respostas.map((r) => r.url), [HIST, SALDO]);
  assert.deepEqual(msg.diag, { motivo: 'fim', respostas: 1, listas: 1, saldo: true, vis: 'hidden' });
  assert.equal(lerApostasOneWin(msg.respostas).bets.length, 1, 'o programa do PC entende o que ela mandou');
  m.correr(8000); m.correr(2000); m.correr(40000);
  assert.equal(m.enviados.length, 1, 'logado e com a lista: nada de aviso nem de "nada"');
  m.mandar(HIST, lista([item({ id: '2' })]).corpo); // o Lucas rola a lista
  m.correr(3000);
  assert.equal(m.enviados.length, 2);

  const s = rodarOneWin({ logado: false });
  s.correr(8000);
  assert.equal(s.enviados.length, 0, 'primeira olhada: pode ser a página carregando');
  s.correr(2000);
  assert.equal(s.enviados.length, 1);
  assert.equal(s.enviados[0].semLogin, true);
  s.correr(40000);
  assert.equal(s.enviados.length, 1);

  const n = rodarOneWin();
  n.correr(8000); n.correr(2000); n.correr(40000);
  assert.equal(n.enviados[0].diag.motivo, 'nada');

  const v = rodarOneWin({ hash: '#ler-apostas', search: '', logado: false }); // marcador antigo continua valendo
  v.correr(8000); v.correr(2000);
  assert.equal(v.enviados[0].semLogin, true);

  const h = rodarOneWin({ hash: '', search: '', logado: false });
  h.correr(8000); h.correr(2000); h.correr(40000);
  assert.equal(h.enviados.length, 0, 'aberta pelo Lucas: não olha login nem avisa "nada"');
  assert.doesNotMatch(lerExt('onewin.js').replace(/\/\/.*$/gm, ''), /\.click\s*\(/, 'nenhum clique (a página tem botões de cash out)');
  // Com "#ler-apostas" a 1win joga a página para /betting e o histórico não é pedido (visto em 5/dez/2026).
  assert.match(lerExt('fundo.js'), /abrir: 'https:\/\/1win\.com\/betting\/bets-history\?ler-apostas=1'/);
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
// Ficha que o Lucas fez à mão (data do jogo), com a odd e a stake da aposta.
const doLucas = { id: 'f_1', date: '2026-11-24', bookie: '1win', team1: 'Uniao Corinthians', team2: 'Unifacisa', teams: 'Uniao Corinthians x Unifacisa',
  market: 'Unifacisa', odd: 1.63, stake: 100, result: 'pendente', profit: 0, createdAt: T, notes: 'minha' };

test('programa: 1win sem conta — simulação, conta criada ao confirmar, casada com a ficha do Lucas, ficha nova com a data do jogo, saldo', async () => {
  const st = memStore({ settings: { accounts: [] }, banks: BANCAS, bets: [doLucas] });
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'onewin-'));
  const deps = { store: st, rate: real, now: JOGO + 86400000, avisos: null };
  const outra = item({ id: '429516056', amount: 50, cf: 2.28, status: 0, profitAmount: 114 },
    [sel({ match: { id: 7, homeTeam: { name: 'Charlton Athletic' }, awayTeam: { name: 'Birmingham' }, startAt: JOGO / 1000 }, odd: { cf: 2.28, name: 'Over 10.5' },
      oddGroup: { name: 'Corners. Total' }, sport: { name: 'Football', slug: 'football' }, tournament: { name: 'Championship' } })]);
  const msg = { tipo: 'apostas', casa: 'onewin', paginas: [{ pagina: 'onewin:historico', respostas: [lista([item(), outra]), saldo(812.5)] }] };

  const sim = await atender(msg, { MONITOR_PASTA: base }, deps);
  assert.equal(sim.ok, true, sim.erro);
  assert.equal(sim.ensaio, true);
  assert.deepEqual(sim.contaNova, { name: '1win principal', currency: 'BRL', banca: 'Principal', criada: false });
  assert.equal(st.writes, 0, 'simulação não grava nada');
  assert.deepEqual(sim.plano.map((l) => [l.tipo, l.ficha || null]).sort(), [['liga', 'f_1'], ['nova', null]]);

  const ok = await atender(Object.assign({ confirmar: true }, msg), { MONITOR_PASTA: base }, deps);
  assert.equal(ok.ok, true, ok.erro);
  assert.equal(ok.saldo, true);
  const conta = st.db.settings.accounts[0];
  assert.deepEqual({ ...conta, id: undefined }, { id: undefined, house: '1win', name: '1win principal', bankId: 'b1', currency: 'BRL', collector: 'extensao' });
  const lucas = st.db.bets.get('f_1');
  assert.equal(lucas.extId, '429510395');
  assert.equal(lucas.result, 'win');
  assert.equal(lucas.notes, 'minha', 'a observação é só do Lucas');
  const nova = st.db.bets.get('ext-1win-429516056');
  assert.equal(nova.date, '2026-11-24', 'data do jogo');
  assert.equal(nova.result, 'pendente');
  assert.equal(nova.account, '1win principal');
  assert.equal(nova.notes, '');
  assert.equal(st.db.bets.size, 2, 'sem duplicar');
  assert.deepEqual({ ...st.db.balances.get(conta.id), at: 0 }, { amount: 812.5, currency: 'BRL', at: 0, source: 'extensao' });
  assert.ok(st.db.state['onewin:' + conta.id]);
});
