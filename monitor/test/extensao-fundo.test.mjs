// Leitura automática da extensão (robo/extensao/fundo.js) com um Chrome falso: alarme a cada 30 minutos, janela
// minimizada com as três casas, cada aba fecha quando a casa responde, a janela fecha no fim, aviso de "sem login",
// casa que não responde a tempo, e o que a janelinha da extensão recebe. Nada de rede: o programa do PC é falso.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const FUNDO = fs.readFileSync(path.join(RAIZ, 'robo', 'extensao', 'fundo.js'), 'utf8');
const ID = 'jfjflagnjhkogndikbgfcodcfemgpdfb';
const POPUP = `chrome-extension://${ID}/popup.html`;
const simples = (x) => JSON.parse(JSON.stringify(x)); // objetos de outro "mundo" (vm) viram objetos comuns

function evento() {
  const fns = [];
  return { addListener: (fn) => fns.push(fn), disparar: (...a) => fns.map((fn) => fn(...a)) };
}
function armazem() {
  const dados = {};
  const pegar = (k) => (k === undefined ? Object.keys(dados) : [].concat(k));
  return {
    dados,
    async get(k) { const r = {}; for (const n of pegar(k)) if (n in dados) r[n] = structuredClone(dados[n]); return r; },
    async set(o) { for (const [k, v] of Object.entries(o)) dados[k] = structuredClone(v); },
    async remove(k) { for (const n of [].concat(k)) delete dados[n]; },
  };
}

function chromeFalso({ programa } = {}) {
  const r = {
    alarmes: {}, janelas: [], janelasMudadas: [], abasFechadas: [], janelasFechadas: [], abasMudadas: [], abasNovas: [], nativas: [], selo: '',
    sessao: armazem(), local: armazem(), ev: { msg: evento(), alarme: evento(), janelaFechada: evento(), instalou: evento(), abriu: evento() },
  };
  let proximoId = 100;
  r.chrome = {
    storage: { session: r.sessao, local: r.local },
    alarms: {
      create: async (nome, o) => { r.alarmes[nome] = Object.assign({ name: nome, scheduledTime: Date.now() + (o.delayInMinutes || 0) * 60000 }, o); },
      get: async (nome) => (r.alarmes[nome] ? structuredClone(r.alarmes[nome]) : undefined),
      clear: async (nome) => { const tinha = !!r.alarmes[nome]; delete r.alarmes[nome]; return tinha; },
      onAlarm: r.ev.alarme,
    },
    windows: {
      create: async (o) => {
        const j = { id: proximoId++, state: 'normal', tabs: o.url.map(() => ({ id: proximoId++ })), o: structuredClone(o) };
        r.janelas.push(j);
        return structuredClone(j);
      },
      remove: async (id) => { r.janelasFechadas.push(id); },
      update: async (id, o) => { r.janelasMudadas.push([id, o.state]); r.janelas.find((j) => j.id === id).state = o.state; },
      get: async (id) => { const j = r.janelas.find((x) => x.id === id && !r.janelasFechadas.includes(id)); if (!j) throw new Error('No window'); return { id, state: j.state }; },
      onRemoved: r.ev.janelaFechada,
    },
    tabs: {
      create: async (o) => { const t = { id: proximoId++ }; r.abasNovas.push(Object.assign({ id: t.id }, o)); return t; },
      update: async (id, o) => { r.abasMudadas.push([id, o.url]); },
      remove: async (id) => { r.abasFechadas.push(id); },
    },
    runtime: {
      id: ID,
      getURL: (f) => `chrome-extension://${ID}/${f}`,
      sendNativeMessage: async (host, msg) => { r.nativas.push(simples(msg)); return programa ? programa(msg) : { ok: true, lidas: 1 }; },
      onMessage: r.ev.msg, onInstalled: r.ev.instalou, onStartup: r.ev.abriu,
    },
    action: { setBadgeText: async ({ text }) => { r.selo = text; }, setBadgeBackgroundColor: async () => {} },
  };
  vm.runInContext(FUNDO, vm.createContext({ chrome: r.chrome, setTimeout: (fn) => setImmediate(fn) }));
  return r;
}

const esperar = async () => { for (let i = 0; i < 30; i++) await new Promise((ok) => setImmediate(ok)); };
// Mensagem de um leitor rodando na página da casa, na aba "aba".
function daPagina(r, aba, url, msg) {
  r.ev.msg.disparar(msg, { id: ID, tab: { id: aba }, frameId: 0, url }, () => {});
}
// Pedido da janelinha da extensão.
function doPopup(r, acao, extra = {}) {
  return new Promise((ok) => r.ev.msg.disparar(Object.assign({ tipo: 'popup', acao }, extra), { id: ID, url: POPUP }, (x) => ok(simples(x))));
}

test('fundo: liga sozinha — primeira leitura 1 minuto depois de abrir, depois a cada 30', async () => {
  const r = chromeFalso();
  await esperar();
  assert.equal(r.alarmes.leitura.delayInMinutes, 1);
  assert.equal(r.alarmes.leitura.periodInMinutes, 30);
  // desligada pela janelinha: o alarme some; religada: volta
  assert.deepEqual(await doPopup(r, 'auto', { valor: false }), { ok: true });
  assert.equal(r.alarmes.leitura, undefined);
  assert.equal((await doPopup(r, 'estado')).auto.ligada, false);
  r.ev.abriu.disparar(); // Chrome aberto de novo: continua desligada
  await esperar();
  assert.equal(r.alarmes.leitura, undefined);
  await doPopup(r, 'auto', { valor: true });
  assert.equal(r.alarmes.leitura.periodInMinutes, 30);
});

test('fundo: leitura sozinha abre as três casas numa janela minimizada, fecha cada aba e depois a janela', async () => {
  const r = chromeFalso({ programa: (m) => (m.casa === 'stake' && !m.confirmar ? { ok: true, ensaio: true, plano: [], lidas: 2 } : { ok: true, lidas: 3, novas: 1 }) });
  await esperar();
  r.ev.alarme.disparar({ name: 'leitura' });
  await esperar();
  assert.equal(r.janelas.length, 1);
  const j = r.janelas[0];
  assert.deepEqual(j.o, {
    url: ['https://stake.com/pt/my-bets/sports', 'https://duel.com/sports?bt-path=%2Fbets#ler-apostas', 'https://weiss.bet/pt-br/sport/betHistory#ler-apostas'],
    focused: false, state: 'minimized',
  }, 'só as páginas de apostas, sem tirar o Lucas do que ele está fazendo');
  assert.deepEqual(r.janelasMudadas, [[j.id, 'minimized']], 'nasceu normal: minimiza de novo');
  assert.ok(r.alarmes['fim-leitura'], 'limite de 3 minutos');
  const [stake, duel, weiss] = j.tabs.map((t) => t.id);
  assert.equal((await doPopup(r, 'estado')).auto.lendo, true);
  assert.equal((await doPopup(r, 'tudo')).ok, false, 'uma leitura por vez');

  // Stake: em aberto e depois a mesma aba vai para as encerradas
  daPagina(r, stake, 'https://stake.com/pt/my-bets/sports', { tipo: 'stake-pagina', pagina: '/pt/my-bets/sports', respostas: [{ a: 1 }] });
  await esperar();
  assert.deepEqual(r.abasMudadas, [[stake, 'https://stake.com/pt/my-bets/sports/settled']]);
  assert.deepEqual(r.abasFechadas, []);
  daPagina(r, stake, 'https://stake.com/pt/my-bets/sports/settled', { tipo: 'stake-pagina', pagina: '/pt/my-bets/sports/settled', respostas: [{ b: 1 }] });
  await esperar();
  assert.deepEqual(r.abasFechadas, [stake]);
  assert.equal(r.nativas.length, 2);
  assert.deepEqual(r.nativas[1].paginas.map((p) => p.pagina), ['/pt/my-bets/sports', '/pt/my-bets/sports/settled'], 'simulação junta as duas páginas');

  // Duel sem login: não chama o programa, avisa e fecha a aba
  daPagina(r, duel, 'https://duel.com/sports?bt-path=%2Fbets#ler-apostas', { tipo: 'duel-pagina', pagina: 'duel:abertas', respostas: [], semLogin: true, diag: { motivo: 'sem-login' } });
  await esperar();
  assert.equal(r.nativas.length, 2);
  assert.deepEqual(r.abasFechadas, [stake, duel]);
  assert.deepEqual(r.janelasFechadas, []);

  // mensagem de outro site ou de outra extensão: ignorada
  daPagina(r, weiss, 'https://evil.example.com/', { tipo: 'weiss-pagina', pagina: 'weiss:abertas', respostas: [{ x: 1 }] });
  r.ev.msg.disparar({ tipo: 'weiss-pagina', pagina: 'weiss:abertas', respostas: [{ x: 1 }] }, { id: 'outra', tab: { id: weiss }, frameId: 0, url: 'https://weiss.bet/' }, () => {});
  await esperar();
  assert.equal(r.nativas.length, 2);

  // Weiss responde por último: a janela fecha
  daPagina(r, weiss, 'https://weiss.bet/pt-br/sport/betHistory#ler-apostas', { tipo: 'weiss-pagina', pagina: 'weiss:processadas', respostas: [{ c: 1 }] });
  await esperar();
  assert.deepEqual(r.nativas.map((m) => [m.casa, m.confirmar]), [['stake', false], ['stake', false], ['weiss', false]]);
  assert.deepEqual(r.janelasFechadas, [j.id]);
  assert.equal(r.alarmes['fim-leitura'], undefined);
  assert.equal(r.selo, '?', 'simulação da Stake esperando confirmação');

  const e = await doPopup(r, 'estado');
  assert.equal(e.auto.lendo, false);
  assert.equal(e.auto.ligada, true);
  assert.ok(e.auto.ultima && e.auto.proxima);
  assert.equal(e.casas.stake.pendentes, 2);
  assert.equal(e.casas.stake.ultimo.auto, true);
  assert.equal(e.casas.duel.ultimo.r.semLogin, true);
  assert.match(e.casas.duel.ultimo.r.erro, /não está logado na Duel/);
  assert.equal(e.casas.weiss.ultimo.r.novas, 1);

  // o Lucas confirma a simulação da Stake: grava com as páginas guardadas e o selo volta ao normal
  const g = await doPopup(r, 'gravar', { casa: 'stake' });
  assert.equal(g.ok, true);
  assert.deepEqual(r.nativas.at(-1).confirmar, true);
  assert.equal(r.nativas.at(-1).paginas.length, 2);
  await esperar();
  assert.notEqual(r.selo, '?');
});

test('fundo: casa que não responde em 3 minutos fica com o aviso e a janela fecha; janela fechada pelo Lucas é esquecida', async () => {
  const r = chromeFalso();
  await esperar();
  assert.deepEqual(await doPopup(r, 'tudo'), { ok: true });
  const j = r.janelas[0];
  daPagina(r, j.tabs[1].id, 'https://duel.com/sports', { tipo: 'duel-pagina', pagina: 'duel:todas', respostas: [{ d: 1 }] });
  await esperar();
  r.ev.alarme.disparar({ name: 'fim-leitura' });
  await esperar();
  assert.deepEqual(r.janelasFechadas, [j.id]);
  const e = await doPopup(r, 'estado');
  assert.match(e.casas.stake.ultimo.r.erro, /não respondeu a tempo/);
  assert.match(e.casas.weiss.ultimo.r.erro, /não respondeu a tempo/);
  assert.equal(e.casas.duel.ultimo.r.ok, true);
  assert.equal(r.selo, '!');

  // nova leitura; o Lucas fecha a janela no meio: a próxima pode começar na hora
  await doPopup(r, 'tudo');
  r.ev.janelaFechada.disparar(r.janelas[1].id);
  await esperar();
  assert.equal((await doPopup(r, 'estado')).auto.lendo, false);
  assert.deepEqual(await doPopup(r, 'tudo'), { ok: true });
  assert.equal(r.janelas.length, 3);
});

test('fundo: abrir à mão (botão de uma casa) não entra na leitura sozinha e não fecha a aba', async () => {
  const r = chromeFalso();
  await esperar();
  await doPopup(r, 'ler', { casa: 'weiss' });
  assert.deepEqual(r.abasNovas.map((t) => [t.url, t.active]), [['https://weiss.bet/pt-br/sport/betHistory#ler-apostas', true]]);
  daPagina(r, r.abasNovas[0].id, 'https://weiss.bet/pt-br/sport/betHistory', { tipo: 'weiss-pagina', pagina: 'weiss:processadas', respostas: [{ c: 1 }] });
  await esperar();
  assert.equal(r.nativas.length, 1);
  assert.deepEqual(r.abasFechadas, []);
  assert.deepEqual(r.janelasFechadas, []);
  assert.equal((await doPopup(r, 'estado')).casas.weiss.ultimo.auto, false);
});
