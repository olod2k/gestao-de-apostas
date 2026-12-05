// Parte de fundo da extensão (robo/extensao/fundo.js, versão 2.0) com um Chrome falso: só lê quando o Lucas pede
// (página que ele abre ou botão), "Ler todas as casas agora" numa aba no fundo que fecha no fim, Stake aberta pelo menu
// do site (recarrega a aba dele uma vez), aviso de login caído (a Melbet saiu na 2.4.3; o aprendizado da Marathonbet
// na 2.5.0) e as páginas de transações (depósitos, saques, cassino) antes das apostas na leitura pedida (2.5.0).
// Nada de rede: o programa do PC é falso.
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

const STAKE = 'https://stake.com/pt/my-bets/sports', STAKE_ENC = 'https://stake.com/pt/my-bets/sports/settled',
  DUEL = 'https://duel.com/sports?bt-path=%2Fbets#ler-apostas', WEISS = 'https://weiss.bet/pt-br/sport/betHistory#ler-apostas',
  BETREBELS = 'https://www.betrebels.com/sports?page=betHistory#ler-apostas';
const MYSTAKE = 'https://mystake.com/sportsbook/mybets#ler-apostas', ONEWIN = 'https://1win.com/betting/bets-history?ler-apostas=1';
const MELBET = 'https://melbet-03787.pro'; // só para conferir que as sobras da Melbet saem

function chromeFalso({ programa, permitidas = [] } = {}) {
  const r = {
    alarmes: {}, abasNovas: [], abasMudadas: [], abasFechadas: [], recarregadas: [], janelasFechadas: [], nativas: [], selo: '',
    registrados: [], permissoes: new Set(permitidas), devolvidas: [],
    sessao: armazem(), local: armazem(),
    ev: { msg: evento(), alarme: evento(), abaFechada: evento(), instalou: evento(), abriu: evento(), permissao: evento() },
  };
  let proximoId = 100;
  r.chrome = {
    storage: { session: r.sessao, local: r.local },
    alarms: {
      create: async (nome, o) => { r.alarmes[nome] = Object.assign({ name: nome, scheduledTime: o.when ?? Date.now() + (o.delayInMinutes || 0) * 60000 }, o); },
      get: async (nome) => (r.alarmes[nome] ? structuredClone(r.alarmes[nome]) : undefined),
      clear: async (nome) => { const tinha = !!r.alarmes[nome]; delete r.alarmes[nome]; return tinha; },
      onAlarm: r.ev.alarme,
    },
    windows: { remove: async (id) => { r.janelasFechadas.push(id); } },
    tabs: {
      create: async (o) => { const t = { id: proximoId++ }; r.abasNovas.push(Object.assign({ id: t.id }, o)); return t; },
      update: async (id, o) => { r.abasMudadas.push([id, o.url]); },
      remove: async (id) => { r.abasFechadas.push(id); },
      reload: async (id) => { r.recarregadas.push(id); },
      onRemoved: r.ev.abaFechada,
    },
    scripting: {
      registerContentScripts: async (lista) => { r.registrados = r.registrados.filter((x) => !lista.some((n) => n.id === x.id)).concat(simples(lista)); },
      unregisterContentScripts: async (f) => { r.registrados = r.registrados.filter((x) => !(f && f.ids || []).includes(x.id)); },
      getRegisteredContentScripts: async (f) => r.registrados.filter((x) => !f || !f.ids || f.ids.includes(x.id)),
    },
    permissions: {
      contains: async (p) => p.origins.every((o) => r.permissoes.has(o)),
      remove: async (p) => { p.origins.forEach((o) => { r.permissoes.delete(o); r.devolvidas.push(o); }); return true; },
      onAdded: r.ev.permissao,
    },
    runtime: {
      id: ID,
      getURL: (f) => `chrome-extension://${ID}/${f}`,
      sendNativeMessage: async (host, msg) => { r.nativas.push(simples(msg)); return programa ? programa(msg) : { ok: true, lidas: 1 }; },
      onMessage: r.ev.msg, onInstalled: r.ev.instalou, onStartup: r.ev.abriu,
    },
    action: { setBadgeText: async ({ text }) => { r.selo = text; }, setBadgeBackgroundColor: async () => {} },
  };
  vm.runInContext(FUNDO, vm.createContext({ chrome: r.chrome, setTimeout: (fn) => setImmediate(fn), URL }));
  return r;
}

// Endereço que a aba recebeu por último.
const urlDe = (r, aba) => (r.abasMudadas.filter(([id]) => id === aba).at(-1) || [])[1];
const esperar = async () => { for (let i = 0; i < 40; i++) await new Promise((ok) => setImmediate(ok)); };
// Mensagem de um leitor rodando na página da casa, na aba "aba".
function daPagina(r, aba, url, msg, frameId = 0) {
  r.ev.msg.disparar(msg, { id: ID, tab: { id: aba }, frameId, url }, () => {});
}
// Pedido da janelinha da extensão.
function doPopup(r, acao, extra = {}) {
  return new Promise((ok) => r.ev.msg.disparar(Object.assign({ tipo: 'popup', acao }, extra), { id: ID, url: POPUP }, (x) => ok(simples(x))));
}
const apostas = (r) => r.nativas.filter((m) => m.tipo === 'apostas');
// Leitura pedida: a aba passa primeiro pelas páginas de transações da casa; o transacoes.js de cada uma responde.
async function passarTransacoes(r, aba, respostas = []) {
  for (let i = 0; i < 10 && /ler-transacoes/.test(urlDe(r, aba) || ''); i++) {
    const url = urlDe(r, aba);
    daPagina(r, aba, url, { tipo: 'transacoes', pagina: new URL(url).pathname, respostas: i === 0 ? respostas : [] });
    await esperar();
  }
}

test('fundo: nada é lido sozinho — sem alarmes de leitura; a versão antiga perde os alarmes, a opção e a janela da leitura', async () => {
  const r = chromeFalso();
  r.alarmes.leitura = { name: 'leitura' };
  r.alarmes['leitura-22h45'] = { name: 'leitura-22h45' };
  r.alarmes['leitura-abrir'] = { name: 'leitura-abrir' };
  await r.local.set({ auto: true, ultimaLeitura: 5 });
  await r.sessao.set({ janelaLeitura: { id: 77, aba: 78 } });
  r.ev.instalou.disparar({ reason: 'update' });
  await esperar();
  assert.deepEqual(Object.keys(r.alarmes), [], 'nenhum alarme de leitura');
  assert.deepEqual(r.janelasFechadas, [77], 'a janela "Leitura de apostas" da versão 1.6 fecha');
  assert.equal(r.local.dados.auto, undefined);
  assert.equal(r.local.dados.ultimaLeitura, 5);
  r.ev.abriu.disparar();
  await esperar();
  assert.deepEqual(r.abasNovas, [], 'abrir o Chrome não abre nada');
  assert.deepEqual(r.nativas, []);
  const e = await doPopup(r, 'estado');
  assert.equal(e.versao, 2);
  assert.equal(e.leitura.lendo, false);
  assert.deepEqual(Object.keys(e.casas), ['stake', 'duel', 'weiss', 'betrebels', 'mystake', 'onewin', 'cloudbet']);
  assert.equal(e.aprendendo, undefined, 'o aprendizado (Marathonbet) saiu na 2.5.0');
});

test('fundo: página aberta pelo Lucas — lê em silêncio o que a página recebeu (com o saldo); sem apostas não acende o "!"', async () => {
  const r = chromeFalso({ programa: () => ({ ok: true, lidas: 2, novas: 1 }) });
  daPagina(r, 7, 'https://duel.com/sports?bt-path=%2Fbets', { tipo: 'duel-pagina', pagina: 'duel:abertas', respostas: [{ d: 1 }], saldo: { valor: 5.82, moeda: 'USDT' } });
  await esperar();
  assert.deepEqual(apostas(r).map((m) => m.casa), ['duel']);
  assert.deepEqual(apostas(r)[0].paginas, [{ pagina: 'duel:abertas', respostas: [{ d: 1 }], saldo: { valor: 5.82, moeda: 'USDT' } }]);
  let e = await doPopup(r, 'estado');
  assert.equal(e.casas.duel.ultimo.como, 'pagina');
  assert.deepEqual(r.abasFechadas, [], 'a aba é do Lucas: fica aberta');
  assert.deepEqual(r.abasMudadas, [], 'e ninguém mexe nela');

  // Stake carregada inteira sem apostas (ex.: fora da conta): nada muda
  daPagina(r, 8, STAKE, { tipo: 'stake-pagina', pagina: '/pt/my-bets/sports', respostas: [] });
  // Página do Lucas sem login: também não (nem aviso no Telegram)
  daPagina(r, 9, 'https://weiss.bet/pt-br/sport', { tipo: 'weiss-pagina', pagina: 'weiss:abertas', respostas: [], semLogin: true });
  await esperar();
  e = await doPopup(r, 'estado');
  assert.equal(e.casas.stake.ultimo, null);
  assert.equal(e.casas.weiss.ultimo, null);
  assert.equal(r.nativas.length, 1);
  assert.notEqual(r.selo, '!');

  // Mensagem de outro site, de um quadro ou com o nome de outra casa: ignorada
  daPagina(r, 8, 'https://evil.example.com/', { tipo: 'stake-pagina', pagina: '/x', respostas: [{ s: 1 }] });
  daPagina(r, 8, STAKE, { tipo: 'stake-pagina', pagina: '/x', respostas: [{ s: 1 }] }, 2);
  daPagina(r, 8, STAKE, { tipo: 'duel-pagina', pagina: 'duel:todas', respostas: [{ s: 1 }] });
  await esperar();
  assert.equal(r.nativas.length, 1);

  // Stake carregada inteira com apostas: lê direto
  daPagina(r, 8, STAKE_ENC, { tipo: 'stake-pagina', pagina: '/pt/my-bets/sports/settled', respostas: [{ s: 1 }] });
  await esperar();
  assert.deepEqual(apostas(r).map((m) => m.casa), ['duel', 'stake']);
});

test('fundo: página deixada aberta (1win pede a lista a cada 10 s) — mesma lista só depois de 30 min, no máximo um envio a cada 2 min', async () => {
  const r = chromeFalso({ programa: () => ({ ok: true, lidas: 17 }) });
  const W = 'https://1win.com/betting/bets-history';
  const lista = (x) => ({ tipo: 'onewin-pagina', pagina: 'onewin:historico', respostas: [{ url: 'h', corpo: x }] });
  const voltar = async (min) => { // o tempo passa: tudo o que foi guardado fica "min" minutos mais velho
    const k = 'paginaEnviada:onewin', e = r.sessao.dados[k];
    e.em -= min * 60000;
    for (const m of Object.keys(e.marcas)) e.marcas[m] -= min * 60000;
  };
  daPagina(r, 7, W, lista('A'));
  await esperar();
  assert.equal(apostas(r).length, 1, 'a primeira vai na hora');

  for (let i = 0; i < 5; i++) daPagina(r, 7, W, lista('A')); // a página repete a mesma lista
  await esperar();
  assert.equal(apostas(r).length, 1, 'lista igual: não vai de novo');

  daPagina(r, 7, W, lista('B')); // mudou, mas mandou há pouco: espera
  daPagina(r, 7, W, lista('C'));
  await esperar();
  assert.equal(apostas(r).length, 1);
  assert.ok(r.alarmes['pagina:onewin'], 'alarme para quando os 2 minutos passarem');
  await voltar(2.5);
  r.ev.alarme.disparar({ name: 'pagina:onewin' });
  await esperar();
  assert.equal(apostas(r).length, 2, 'o que esperava vai junto, num envio só');
  assert.deepEqual(apostas(r)[1].paginas[0].respostas.map((x) => x.corpo), ['B', 'C']);

  await voltar(5);
  daPagina(r, 7, W, lista('A'));
  await esperar();
  assert.equal(apostas(r).length, 2, 'a lista A de novo em menos de 30 min: não vai');
  await voltar(30);
  daPagina(r, 7, W, lista('A'));
  await esperar();
  assert.equal(apostas(r).length, 3, 'depois de 30 min vai de novo');

  // Leitura pedida pelo Lucas (botão) não espera nada: vai sempre.
  await doPopup(r, 'ler', { casa: 'onewin' });
  await esperar();
  const aba = r.abasNovas.at(-1).id;
  await passarTransacoes(r, aba);
  daPagina(r, aba, ONEWIN, lista('A'));
  await esperar();
  assert.equal(apostas(r).length, 4);
});

test('fundo: Stake aberta pelo menu do site — recarrega a aba do Lucas uma vez (F5), a mesma página no máximo a cada 2 minutos', async () => {
  const r = chromeFalso();
  r.ev.msg.disparar({ tipo: 'stake-abriu', caminho: '/pt/my-bets/sports' }, { id: ID, tab: { id: 9 }, frameId: 0, url: 'https://evil.example.com/' }, () => {});
  r.ev.msg.disparar({ tipo: 'stake-abriu', caminho: '/pt/my-bets/sports' }, { id: ID, tab: { id: 9 }, frameId: 1, url: STAKE }, () => {});
  await esperar();
  assert.deepEqual(r.recarregadas, [], 'só a página principal da stake.com');
  r.ev.msg.disparar({ tipo: 'stake-abriu', caminho: '/pt/my-bets/sports' }, { id: ID, tab: { id: 9 }, frameId: 0, url: STAKE }, () => {});
  await esperar();
  assert.deepEqual(r.recarregadas, [9]);
  assert.deepEqual(r.abasNovas, [], 'sem janela nem aba nova');
  // a mesma página logo depois: não recarrega de novo (nada de ficar recarregando)
  r.ev.msg.disparar({ tipo: 'stake-abriu', caminho: '/pt/my-bets/sports' }, { id: ID, tab: { id: 9 }, frameId: 0, url: STAKE }, () => {});
  await esperar();
  assert.deepEqual(r.recarregadas, [9]);
  // aba Encerradas pelo menu: outra página, recarrega
  r.ev.msg.disparar({ tipo: 'stake-abriu', caminho: '/pt/my-bets/sports/settled' }, { id: ID, tab: { id: 9 }, frameId: 0, url: STAKE_ENC }, () => {});
  await esperar();
  assert.deepEqual(r.recarregadas, [9, 9]);
  // 3 minutos depois, a primeira de novo: recarrega
  const { stakeRecarga } = await r.sessao.get('stakeRecarga');
  for (const k of Object.keys(stakeRecarga)) stakeRecarga[k] -= 3 * 60000;
  await r.sessao.set({ stakeRecarga });
  r.ev.msg.disparar({ tipo: 'stake-abriu', caminho: '/pt/my-bets/sports' }, { id: ID, tab: { id: 9 }, frameId: 0, url: STAKE }, () => {});
  await esperar();
  assert.deepEqual(r.recarregadas, [9, 9, 9]);
});

test('fundo: "Ler todas as casas agora" — uma aba no fundo, as casas uma de cada vez, a aba fecha no fim', async () => {
  const r = chromeFalso({ programa: (m) => (m.casa === 'stake' && !m.confirmar ? { ok: true, ensaio: true, plano: [], lidas: 2 } : { ok: true, lidas: 3, novas: 1 }) });
  const resp = await doPopup(r, 'tudo');
  assert.deepEqual(resp, { ok: true });
  await esperar();
  assert.equal(r.abasNovas.length, 1);
  assert.equal(r.abasNovas[0].active, false, 'aba no fundo: o Lucas continua no que estava');
  const aba = r.abasNovas[0].id;
  assert.equal(urlDe(r, aba), 'https://stake.com/pt/transactions/deposits/banking#ler-transacoes', 'primeiro os depósitos');
  assert.ok(r.alarmes['fim-casa'], 'prazo de cada casa');
  let e = await doPopup(r, 'estado');
  assert.equal(e.leitura.lendo, true);
  assert.equal(e.leitura.atual, 'Stake');
  assert.deepEqual(await doPopup(r, 'tudo'), { ok: false, erro: 'Já estou lendo as casas: espere um minuto.' });
  await passarTransacoes(r, aba);
  assert.equal(urlDe(r, aba), STAKE, 'depósitos, saques e cassino; depois as apostas');

  // Stake: em aberto e depois encerradas, na mesma aba
  daPagina(r, aba, STAKE, { tipo: 'stake-pagina', pagina: '/pt/my-bets/sports', respostas: [{ a: 1 }] });
  await esperar();
  assert.equal(urlDe(r, aba), STAKE_ENC);
  // sobra da Stake chegando depois que a aba já foi para outra casa: ignorada
  daPagina(r, aba, STAKE_ENC, { tipo: 'stake-pagina', pagina: '/pt/my-bets/sports/settled', respostas: [{ b: 1 }] });
  await esperar();
  assert.equal(urlDe(r, aba), 'https://duel.com/transactions/deposits#ler-transacoes');
  await passarTransacoes(r, aba);
  assert.equal(urlDe(r, aba), DUEL);
  daPagina(r, aba, STAKE_ENC, { tipo: 'stake-pagina', pagina: '/pt/my-bets/sports/settled', respostas: [{ c: 1 }] });
  daPagina(r, aba, 'https://duel.com/sports?bt-path=%2Fbets#ler-apostas', { tipo: 'duel-pagina', pagina: 'duel:todas', respostas: [{ d: 1 }] });
  await esperar();
  await passarTransacoes(r, aba);
  assert.equal(urlDe(r, aba), WEISS);
  daPagina(r, aba, 'https://weiss.bet/pt-br/sport/betHistory#ler-apostas', { tipo: 'weiss-pagina', pagina: 'weiss:processadas', respostas: [{ w: 1 }] });
  await esperar();
  await passarTransacoes(r, aba);
  assert.equal(urlDe(r, aba), BETREBELS);
  daPagina(r, aba, 'https://www.betrebels.com/sports?page=betHistory#ler-apostas', { tipo: 'betrebels-pagina', pagina: 'betrebels:processadas', respostas: [{ x: 1 }] });
  await esperar();
  await passarTransacoes(r, aba);
  // depois a MyStake
  assert.equal(urlDe(r, aba), MYSTAKE);
  assert.deepEqual(r.abasFechadas, []);
  // a lista vem do quadro de esportes, mas quem manda é a janela principal; mensagem de um quadro é ignorada
  daPagina(r, aba, 'https://mystake.com/sportsbookv4/index.html', { tipo: 'mystake-pagina', pagina: 'mystake:historico', respostas: [{ q: 1 }] }, 3);
  daPagina(r, aba, MYSTAKE, { tipo: 'mystake-pagina', pagina: 'mystake:historico', respostas: [{ m: 1 }], saldo: { valor: 12.5, moeda: 'BRL' } });
  await esperar();
  // depois a 1win
  await passarTransacoes(r, aba);
  assert.equal(urlDe(r, aba), ONEWIN);
  daPagina(r, aba, 'https://1win.com/betting/bets-history', { tipo: 'onewin-pagina', pagina: 'onewin:historico', respostas: [{ o: 1 }] });
  await esperar();
  // e a Cloudbet, só as transações (sem nada na página: aviso, sem mandar ao PC)
  assert.equal(urlDe(r, aba), 'https://www.cloudbet.com/en/account/history#ler-transacoes');
  await passarTransacoes(r, aba);
  assert.deepEqual(r.abasFechadas, [aba], 'fim: a aba fecha sozinha');
  assert.equal(r.alarmes['fim-casa'], undefined);
  assert.deepEqual(apostas(r).map((m) => m.casa), ['stake', 'stake', 'duel', 'weiss', 'betrebels', 'mystake', 'onewin']);
  assert.match((await doPopup(r, 'estado')).casas.cloudbet.ultimo.r.erro, /transações da Cloudbet/);
  assert.deepEqual(apostas(r)[5].paginas, [{ pagina: 'mystake:historico', respostas: [{ m: 1 }], saldo: { valor: 12.5, moeda: 'BRL' } }]);
  assert.deepEqual(apostas(r)[1].paginas.map((p) => p.pagina), ['/pt/my-bets/sports', '/pt/my-bets/sports/settled'], 'simulação da Stake junta as páginas');
  e = await doPopup(r, 'estado');
  assert.equal(e.leitura.lendo, false);
  assert.ok(e.leitura.ultima > 0);
  assert.equal(e.casas.duel.ultimo.como, 'botao');
  assert.equal(e.casas.stake.pendentes, 2);
  assert.equal(r.selo, '?', 'simulação esperando confirmação');
});

test('fundo: casa que não responde no prazo fica com o aviso e a leitura segue; aba fechada pelo Lucas encerra a leitura', async () => {
  const r = chromeFalso();
  await doPopup(r, 'tudo');
  await esperar();
  const aba = r.abasNovas[0].id;
  // Stake sem login volta para a página inicial: nada chega. As páginas de transações passam sem aviso; a de apostas avisa.
  for (let i = 0; i < 4; i++) {
    assert.ok(/stake\.com/.test(urlDe(r, aba)));
    r.ev.alarme.disparar({ name: 'fim-casa' });
    await esperar();
  }
  assert.equal(urlDe(r, aba), 'https://duel.com/transactions/deposits#ler-transacoes');
  const e = await doPopup(r, 'estado');
  assert.match(e.casas.stake.ultimo.r.erro, /não respondeu a tempo/);
  assert.equal(r.selo, '!');
  r.ev.abaFechada.disparar(aba);
  await esperar();
  assert.equal((await doPopup(r, 'estado')).leitura.lendo, false);
  assert.equal(r.alarmes['fim-casa'], undefined);
  // dá para começar outra logo em seguida
  assert.deepEqual(await doPopup(r, 'tudo'), { ok: true });
});

test('fundo: sem login numa leitura pedida — "!" no ícone e aviso para o programa do PC mandar no Telegram', async () => {
  const r = chromeFalso({ programa: (m) => (m.tipo === 'semLogin' ? { ok: true, enviado: true } : { ok: true, lidas: 1 }) });
  await doPopup(r, 'tudo');
  await esperar();
  const aba = r.abasNovas[0].id;
  await passarTransacoes(r, aba);
  daPagina(r, aba, STAKE, { tipo: 'stake-pagina', pagina: '/pt/my-bets/sports', respostas: [{ a: 1 }] });
  await esperar();
  daPagina(r, aba, STAKE_ENC, { tipo: 'stake-pagina', pagina: '/pt/my-bets/sports/settled', respostas: [{ b: 1 }] });
  await esperar();
  await passarTransacoes(r, aba, [{ url: 'https://duel.com/api/v2/user/transactions?type=deposits', corpo: '{}' }]);
  daPagina(r, aba, 'https://duel.com/sports?bt-path=%2Fbets#ler-apostas', { tipo: 'duel-pagina', pagina: 'duel:abertas', respostas: [], semLogin: true, diag: { motivo: 'sem-login' } });
  await esperar();
  assert.deepEqual(r.nativas.filter((m) => m.tipo === 'semLogin'), [{ tipo: 'semLogin', casa: 'duel' }]);
  assert.deepEqual(apostas(r).map((m) => m.casa), ['stake', 'stake'], 'sem login: as transações da Duel não vão sozinhas');
  const e = await doPopup(r, 'estado');
  assert.match(e.casas.duel.ultimo.r.erro, /não está logado na Duel/);
  assert.equal(r.selo, '!');
  assert.equal(urlDe(r, aba), 'https://weiss.bet/pt-br/account/transactions?cashier=cashier-history#ler-transacoes', 'a leitura segue para a próxima casa');
});

test('fundo: "Abrir só a ..." — aba na frente, continua aberta no fim', async () => {
  const r = chromeFalso({ programa: () => ({ ok: true, lidas: 1 }) });
  await doPopup(r, 'ler', { casa: 'weiss' });
  await esperar();
  assert.equal(r.abasNovas[0].active, true);
  const aba = r.abasNovas[0].id;
  await passarTransacoes(r, aba);
  assert.equal(urlDe(r, aba), WEISS);
  daPagina(r, aba, 'https://weiss.bet/pt-br/sport/betHistory#ler-apostas', { tipo: 'weiss-pagina', pagina: 'weiss:processadas', respostas: [{ w: 1 }] });
  await esperar();
  assert.deepEqual(r.abasFechadas, [], 'a aba fica para o Lucas mudar as datas ou abrir apostas');
  assert.equal((await doPopup(r, 'estado')).casas.weiss.ultimo.como, 'uma');
  // depois o Lucas muda as datas na lista: a página manda de novo e é lido também
  daPagina(r, aba, 'https://weiss.bet/pt-br/sport/betHistory#ler-apostas', { tipo: 'weiss-pagina', pagina: 'weiss:processadas', respostas: [{ w: 2 }] });
  await esperar();
  assert.equal(apostas(r).length, 2);
});

test('fundo: sobras da Melbet (até a 2.4.2) saem ao atualizar — leitores registrados, permissão do espelho e dados guardados', async () => {
  const r = chromeFalso({ permitidas: [MELBET + '/*'] });
  r.registrados = [
    { id: 'melbet-pagina', matches: [MELBET + '/*'], js: ['melbet-pagina.js'], world: 'MAIN', runAt: 'document_start' },
    { id: 'melbet', matches: [MELBET + '/*'], js: ['melbet.js'], runAt: 'document_start' },
  ];
  await r.local.set({ melbet: { origem: MELBET } });
  await r.sessao.set({ 'ultimo:melbet': { em: 1 }, 'pendentes:melbet': [1], candidatoMelbet: MELBET });
  r.ev.instalou.disparar({ reason: 'update' });
  await esperar();
  assert.deepEqual(r.registrados, []);
  assert.deepEqual(r.devolvidas, [MELBET + '/*']);
  assert.equal(r.local.dados.melbet, undefined);
  assert.deepEqual(Object.keys(r.sessao.dados).filter((k) => /melbet/i.test(k)), []);
  const e = await doPopup(r, 'estado');
  assert.equal(e.casas.melbet, undefined, 'a Melbet não aparece mais na janelinha');
  assert.deepEqual(await doPopup(r, 'ler', { casa: 'melbet' }), { ok: false, erro: 'Casa desconhecida.' });
  // página de um espelho da Melbet que ainda mande mensagem: ignorada
  daPagina(r, 5, MELBET + '/en/office/history', { tipo: 'melbet-pagina', pagina: 'melbet:historico', respostas: [{ m: 1 }] });
  await esperar();
  assert.equal(apostas(r).length, 0);
});

test('fundo: transações na leitura pedida — vão junto com a primeira página de apostas; Cloudbet manda só as transações', async () => {
  const r = chromeFalso({ programa: () => ({ ok: true, lidas: 1, transacoes: { novas: 1 } }) });
  await doPopup(r, 'ler', { casa: 'stake' });
  await esperar();
  const aba = r.abasNovas[0].id;
  // página de apostas chegando enquanto a aba está numa página de transações: ignorada (quem lê ali é o transacoes.js)
  daPagina(r, aba, STAKE, { tipo: 'stake-pagina', pagina: '/pt/my-bets/sports', respostas: [{ cedo: 1 }] });
  // transações de outra aba ou de outro site: ignoradas
  daPagina(r, 99, 'https://stake.com/pt/transactions/deposits/banking#ler-transacoes', { tipo: 'transacoes', pagina: '/x', respostas: [{ url: 'dom:stake-depositos' }] });
  daPagina(r, aba, 'https://evil.example.com/', { tipo: 'transacoes', pagina: '/x', respostas: [{ url: 'dom:stake-depositos' }] });
  await esperar();
  assert.equal(urlDe(r, aba), 'https://stake.com/pt/transactions/deposits/banking#ler-transacoes');
  const dep = { url: 'dom:stake-depositos', cabecalho: ['Data', 'Valor', 'Status', 'ID'], linhas: [['01/12/2026', 'R$50.00', 'Bem-Sucedido', '1']] };
  daPagina(r, aba, urlDe(r, aba), { tipo: 'transacoes', pagina: '/pt/transactions/deposits/banking', respostas: [dep] });
  await esperar();
  assert.equal(urlDe(r, aba), 'https://stake.com/pt/transactions/withdrawals/banking#ler-transacoes');
  r.ev.alarme.disparar({ name: 'fim-casa' }); // saques sem resposta: segue sem aviso
  await esperar();
  assert.equal(urlDe(r, aba), 'https://stake.com/pt/my-bets/casino#ler-transacoes');
  daPagina(r, aba, urlDe(r, aba), { tipo: 'transacoes', pagina: '/pt/my-bets/casino', respostas: [{ url: 'ssr:stake-cassino', corpo: '[]' }] });
  await esperar();
  assert.equal(urlDe(r, aba), STAKE);
  assert.equal(apostas(r).length, 0, 'nada foi ao PC ainda');
  daPagina(r, aba, STAKE, { tipo: 'stake-pagina', pagina: '/pt/my-bets/sports', respostas: [{ a: 1 }] });
  await esperar();
  assert.deepEqual(apostas(r)[0].paginas, [{ pagina: '/pt/my-bets/sports', respostas: [{ a: 1 }], extras: [
    { pagina: '/pt/transactions/deposits/banking', respostas: [dep] },
    { pagina: '/pt/my-bets/casino', respostas: [{ url: 'ssr:stake-cassino', corpo: '[]' }] },
  ] }], 'as transações vão junto com a primeira página de apostas');
  daPagina(r, aba, STAKE_ENC, { tipo: 'stake-pagina', pagina: '/pt/my-bets/sports/settled', respostas: [{ b: 1 }] });
  await esperar();
  assert.equal(apostas(r)[1].paginas.at(-1).extras, undefined, 'só uma vez');

  // Página que o próprio Lucas abriu: transações não são lidas (o transacoes.js nem roda sem o marcador)
  daPagina(r, 55, 'https://duel.com/transactions/deposits', { tipo: 'transacoes', pagina: '/transactions/deposits', respostas: [{ url: 'x' }] });
  await esperar();
  assert.equal(apostas(r).length, 2);

  // Cloudbet: só as transações, mandadas ao PC no fim
  await doPopup(r, 'ler', { casa: 'cloudbet' });
  await esperar();
  const aba2 = r.abasNovas.at(-1).id;
  const tx = { url: 'https://www.cloudbet.com/iam-payments/v2/history?page=1', corpo: '{"transactions":[]}' };
  await passarTransacoes(r, aba2, [tx]);
  assert.deepEqual(apostas(r).at(-1), { tipo: 'apostas', casa: 'cloudbet', paginas: [{ pagina: 'cloudbet:transacoes', respostas: [],
    extras: [{ pagina: '/en/account/history', respostas: [tx] }] }], confirmar: false });
  const e = await doPopup(r, 'estado');
  assert.equal(e.casas.cloudbet.ultimo.r.ok, true);
  assert.equal(e.leitura.lendo, false);
});

/* ------------------------------------------------------------------
   stake-abriu.js: o vigia da Stake num documento falso
   ------------------------------------------------------------------ */
function rodarVigia(inicio, { comNavegacao = true } = {}) {
  const enviados = [], ouvintes = {}, nav = {};
  let relogio = null;
  const location = { pathname: inicio };
  const window = {
    addEventListener: (ev, fn) => { ouvintes[ev] = fn; },
    navigation: comNavegacao ? { addEventListener: (ev, fn) => { nav[ev] = fn; } } : undefined,
  };
  vm.runInContext(fs.readFileSync(path.join(RAIZ, 'robo', 'extensao', 'stake-abriu.js'), 'utf8'), vm.createContext({
    window, location,
    setInterval: (fn, ms) => { relogio = { fn, ms }; return 1; },
    chrome: { runtime: { sendMessage: (m) => { enviados.push(simples(m)); return Promise.resolve(); } } },
  }));
  // o site troca o endereço sem recarregar (menu do site)
  const ir = (p, como = 'nav') => {
    location.pathname = p;
    if (como === 'nav' && nav.currententrychange) nav.currententrychange();
    else if (como === 'voltar') ouvintes.popstate();
    else relogio.fn();
  };
  return { enviados, ir, relogio: () => relogio };
}

test('stake-abriu.js: avisa quando o Lucas chega a Minhas apostas pelo menu do site, uma vez por troca', () => {
  const v = rodarVigia('/pt/casino/home');
  assert.equal(v.relogio().ms, 1500);
  v.ir('/pt/sports/home');
  assert.deepEqual(v.enviados, []);
  v.ir('/pt/my-bets/sports');
  assert.deepEqual(v.enviados, [{ tipo: 'stake-abriu', caminho: '/pt/my-bets/sports' }]);
  v.relogio().fn(); // o relógio vê o mesmo endereço: não repete
  assert.equal(v.enviados.length, 1);
  v.ir('/pt/my-bets/sports/settled', 'relogio'); // aba Encerradas
  v.ir('/pt/sports/home', 'voltar');
  v.ir('/pt/my-bets/sports', 'voltar');
  assert.equal(v.enviados.length, 3);
  v.ir('/pt/my-bets/casino');
  assert.equal(v.enviados.length, 3, 'cassino nunca');

  // página carregada inteira já em Minhas apostas: quem lê é o leitor.js, o vigia não avisa
  const w = rodarVigia('/pt/my-bets/sports');
  w.relogio().fn();
  assert.deepEqual(w.enviados, []);

  // Chrome sem a API de navegação: o relógio basta
  const x = rodarVigia('/pt/sports/home', { comNavegacao: false });
  x.ir('/pt/my-bets/sports', 'relogio');
  assert.deepEqual(x.enviados, [{ tipo: 'stake-abriu', caminho: '/pt/my-bets/sports' }]);
});
