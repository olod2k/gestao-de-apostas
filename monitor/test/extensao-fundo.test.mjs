// Leitura automática da extensão (robo/extensao/fundo.js) com um Chrome falso: alarmes, uma única janela da leitura
// (popup minimizada, reaproveitada), as casas uma de cada vez na mesma aba, aviso de "sem login", casa que não responde
// a tempo, e o que a janelinha da extensão recebe. Nada de rede: o programa do PC é falso.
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

const PARADA = `chrome-extension://${ID}/leitura.html`;
const STAKE = 'https://stake.com/pt/my-bets/sports', DUEL = 'https://duel.com/sports?bt-path=%2Fbets#ler-apostas',
  WEISS = 'https://weiss.bet/pt-br/sport/betHistory#ler-apostas', BETREBELS = 'https://www.betrebels.com/sports?page=betHistory#ler-apostas';

function chromeFalso({ programa, normais = 1 } = {}) {
  const r = {
    alarmes: {}, janelas: [], janelasMudadas: [], abasFechadas: [], janelasFechadas: [], abasMudadas: [], abasNovas: [], nativas: [], selo: '', normais,
    sessao: armazem(), local: armazem(), ev: { msg: evento(), alarme: evento(), janelaFechada: evento(), instalou: evento(), abriu: evento() },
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
    windows: {
      create: async (o) => {
        const j = { id: proximoId++, state: 'normal', tabs: [].concat(o.url).map(() => ({ id: proximoId++ })), o: structuredClone(o) };
        r.janelas.push(j);
        return structuredClone(j);
      },
      remove: async (id) => { r.janelasFechadas.push(id); },
      getAll: async (o) => (o && o.windowTypes && o.windowTypes.join() === 'normal' ? Array.from({ length: r.normais }, (x, i) => ({ id: i + 1 })) : []),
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

// Endereço que a aba recebeu por último.
const urlDe = (r, aba) => (r.abasMudadas.filter(([id]) => id === aba).at(-1) || [])[1];
const esperar = async () => { for (let i = 0; i < 30; i++) await new Promise((ok) => setImmediate(ok)); };
// Mensagem de um leitor rodando na página da casa, na aba "aba".
function daPagina(r, aba, url, msg) {
  r.ev.msg.disparar(msg, { id: ID, tab: { id: aba }, frameId: 0, url }, () => {});
}
// Pedido da janelinha da extensão.
function doPopup(r, acao, extra = {}) {
  return new Promise((ok) => r.ev.msg.disparar(Object.assign({ tipo: 'popup', acao }, extra), { id: ID, url: POPUP }, (x) => ok(simples(x))));
}

// Próximas 22h45 no horário do PC (igual ao fundo.js), para conferir os alarmes.
function as22h45(depois) {
  const d = new Date(depois);
  d.setHours(22, 45, 0, 0);
  if (d.getTime() <= depois) d.setDate(d.getDate() + 1);
  return d.getTime();
}

test('fundo: agenda — 1 minuto depois de abrir o Chrome, de 3 em 3 horas e todo dia às 22h45', async () => {
  const r = chromeFalso();
  await esperar();
  assert.equal(r.alarmes.leitura.delayInMinutes, 180);
  assert.equal(r.alarmes.leitura.periodInMinutes, 180);
  const fixa = r.alarmes['leitura-22h45'].scheduledTime;
  assert.equal(new Date(fixa).getHours(), 22);
  assert.equal(new Date(fixa).getMinutes(), 45);
  assert.ok(fixa > Date.now() - 1000 && fixa - Date.now() <= 24 * 3600000, 'as próximas 22h45, hoje ou amanhã');
  assert.equal(r.alarmes['leitura-abrir'], undefined, 'o fundo acordou, mas o Chrome não acabou de abrir');

  r.ev.abriu.disparar(); // Chrome aberto
  await esperar();
  assert.equal(r.alarmes['leitura-abrir'].delayInMinutes, 1);
  assert.equal(r.alarmes.leitura.delayInMinutes, 180, 'as 3 horas contam a partir de agora');
  const e = await doPopup(r, 'estado');
  assert.equal(e.auto.proxima, r.alarmes['leitura-abrir'].scheduledTime, 'a próxima é a de 1 minuto');

  // desligada pela janelinha: os alarmes somem; religada: voltam (sem a de 1 minuto)
  assert.deepEqual(await doPopup(r, 'auto', { valor: false }), { ok: true });
  assert.deepEqual(Object.keys(r.alarmes), []);
  assert.equal((await doPopup(r, 'estado')).auto.ligada, false);
  assert.equal((await doPopup(r, 'estado')).auto.proxima, null);
  r.ev.abriu.disparar(); // Chrome aberto de novo: continua desligada
  await esperar();
  assert.deepEqual(Object.keys(r.alarmes), []);
  await doPopup(r, 'auto', { valor: true });
  assert.deepEqual(Object.keys(r.alarmes).sort(), ['leitura', 'leitura-22h45']);
});

test('fundo: ao abrir o Chrome e de 3 em 3 h pula se acabou de ler tudo; às 22h45 lê sempre e marca a de amanhã', async () => {
  const r = chromeFalso();
  await esperar();
  await r.local.set({ ultimaLeitura: Date.now() - 5 * 60000 }); // leitura completa há 5 minutos
  r.ev.alarme.disparar({ name: 'leitura' });
  r.ev.alarme.disparar({ name: 'leitura-abrir' });
  await esperar();
  assert.equal(r.janelas.length, 0);
  r.ev.alarme.disparar({ name: 'leitura-22h45' });
  await esperar();
  assert.equal(r.janelas.length, 1);
  assert.deepEqual(r.janelas[0].o, { url: PARADA, type: 'popup', focused: false, state: 'minimized' });
  assert.equal(urlDe(r, r.janelas[0].tabs[0].id), STAKE, 'começa pela Stake');
  const amanha = r.alarmes['leitura-22h45'].scheduledTime;
  assert.equal(amanha, as22h45(Date.now() + 60000), 'próxima: 22h45 depois desta');
  assert.ok(amanha - Date.now() > 60000);

  // 21 minutos depois da última completa, a de 3 em 3 h lê
  const r2 = chromeFalso();
  await esperar();
  await r2.local.set({ ultimaLeitura: Date.now() - 21 * 60000 });
  r2.ev.alarme.disparar({ name: 'leitura' });
  await esperar();
  assert.equal(r2.janelas.length, 1);
});

test('fundo: página aberta pelo Lucas — Duel e Weiss leem o que a página recebeu; Stake vazia não acende o "!"', async () => {
  const r = chromeFalso({ programa: () => ({ ok: true, lidas: 2, novas: 1 }) });
  await esperar();
  daPagina(r, 7, 'https://duel.com/sports?bt-path=%2Fbets', { tipo: 'duel-pagina', pagina: 'duel:abertas', respostas: [{ d: 1 }] });
  await esperar();
  assert.deepEqual(r.nativas.map((m) => m.casa), ['duel']);
  let e = await doPopup(r, 'estado');
  assert.equal(e.casas.duel.ultimo.como, 'pagina');
  assert.equal(e.casas.duel.ultimo.auto, false);
  assert.deepEqual(r.abasFechadas, [], 'a aba é do Lucas: fica aberta');
  assert.equal(r.janelas.length, 0);

  // Stake carregada inteira sem apostas (ex.: fora da conta): nada muda
  daPagina(r, 8, 'https://stake.com/pt/my-bets/sports', { tipo: 'stake-pagina', pagina: '/pt/my-bets/sports', respostas: [] });
  await esperar();
  e = await doPopup(r, 'estado');
  assert.equal(e.casas.stake.ultimo, null);
  assert.equal(r.nativas.length, 1);
  assert.notEqual(r.selo, '!');

  // Stake carregada inteira com apostas: lê direto
  daPagina(r, 8, 'https://stake.com/pt/my-bets/sports/settled', { tipo: 'stake-pagina', pagina: '/pt/my-bets/sports/settled', respostas: [{ s: 1 }] });
  await esperar();
  assert.deepEqual(r.nativas.map((m) => m.casa), ['duel', 'stake']);
  assert.deepEqual(r.abasMudadas, [], 'não mexe na aba do Lucas');
});

test('fundo: Stake aberta pelo menu do site — lê só a Stake na janela minimizada, no máximo uma vez a cada 2 minutos', async () => {
  const r = chromeFalso({ programa: () => ({ ok: true, lidas: 20 }) });
  await esperar();
  r.ev.msg.disparar({ tipo: 'stake-abriu' }, { id: ID, tab: { id: 9 }, frameId: 0, url: 'https://evil.example.com/' }, () => {});
  r.ev.msg.disparar({ tipo: 'stake-abriu' }, { id: ID, tab: { id: 9 }, frameId: 1, url: 'https://stake.com/pt/my-bets/sports' }, () => {});
  await esperar();
  assert.equal(r.janelas.length, 0, 'só a página principal da stake.com');
  r.ev.msg.disparar({ tipo: 'stake-abriu' }, { id: ID, tab: { id: 9 }, frameId: 0, url: 'https://stake.com/pt/my-bets/sports' }, () => {});
  r.ev.msg.disparar({ tipo: 'stake-abriu' }, { id: ID, tab: { id: 9 }, frameId: 0, url: 'https://stake.com/pt/my-bets/sports/settled' }, () => {});
  await esperar();
  assert.equal(r.janelas.length, 1, 'dois avisos juntos: uma leitura');
  const j = r.janelas[0];
  assert.deepEqual(j.o, { url: PARADA, type: 'popup', focused: false, state: 'minimized' });
  const aba = j.tabs[0].id;
  assert.deepEqual(r.abasMudadas, [[aba, STAKE]], 'a aba do Lucas (9) não é tocada');
  daPagina(r, aba, 'https://stake.com/pt/my-bets/sports', { tipo: 'stake-pagina', pagina: '/pt/my-bets/sports', respostas: [{ a: 1 }] });
  await esperar();
  assert.equal(urlDe(r, aba), 'https://stake.com/pt/my-bets/sports/settled');
  daPagina(r, aba, 'https://stake.com/pt/my-bets/sports/settled', { tipo: 'stake-pagina', pagina: '/pt/my-bets/sports/settled', respostas: [{ b: 1 }] });
  await esperar();
  assert.equal(urlDe(r, aba), PARADA, 'a janela volta para a página parada');
  assert.deepEqual(r.janelasFechadas, [], 'e continua aberta (minimizada) para a próxima');
  const e = await doPopup(r, 'estado');
  assert.equal(e.casas.stake.ultimo.como, 'pagina');
  assert.equal(e.auto.ultima, null, 'não conta como leitura completa');
  // logo depois: não lê de novo
  r.ev.msg.disparar({ tipo: 'stake-abriu' }, { id: ID, tab: { id: 9 }, frameId: 0, url: 'https://stake.com/pt/my-bets/sports' }, () => {});
  await esperar();
  assert.equal(r.janelas.length, 1);
  // 3 minutos depois: lê, na mesma janela
  await r.sessao.set({ stakePagina: Date.now() - 3 * 60000 });
  r.ev.msg.disparar({ tipo: 'stake-abriu' }, { id: ID, tab: { id: 9 }, frameId: 0, url: 'https://stake.com/pt/my-bets/sports' }, () => {});
  await esperar();
  assert.equal(r.janelas.length, 1, 'janela reaproveitada');
  assert.equal(urlDe(r, aba), STAKE);
});

test('fundo: leitura sozinha lê as casas uma de cada vez na janela da leitura, que fica aberta e minimizada', async () => {
  const r = chromeFalso({ programa: (m) => (m.casa === 'stake' && !m.confirmar ? { ok: true, ensaio: true, plano: [], lidas: 2 } : { ok: true, lidas: 3, novas: 1 }) });
  await esperar();
  r.ev.alarme.disparar({ name: 'leitura' });
  await esperar();
  assert.equal(r.janelas.length, 1);
  const j = r.janelas[0];
  assert.deepEqual(j.o, { url: PARADA, type: 'popup', focused: false, state: 'minimized' }, 'janelinha sem pegar o foco');
  assert.deepEqual(r.janelasMudadas, [[j.id, 'minimized']], 'nasceu normal: minimiza de novo');
  const aba = j.tabs[0].id;
  assert.deepEqual(r.abasMudadas, [[aba, STAKE]], 'uma casa por vez, na mesma aba');
  assert.ok(r.alarmes['fim-casa'], 'prazo da casa');
  assert.equal((await doPopup(r, 'estado')).auto.lendo, true);
  assert.equal((await doPopup(r, 'tudo')).ok, false, 'uma leitura por vez');

  // Stake: em aberto e depois a mesma aba vai para as encerradas
  daPagina(r, aba, 'https://stake.com/pt/my-bets/sports', { tipo: 'stake-pagina', pagina: '/pt/my-bets/sports', respostas: [{ a: 1 }] });
  await esperar();
  assert.equal(urlDe(r, aba), 'https://stake.com/pt/my-bets/sports/settled');
  daPagina(r, aba, 'https://stake.com/pt/my-bets/sports/settled', { tipo: 'stake-pagina', pagina: '/pt/my-bets/sports/settled', respostas: [{ b: 1 }] });
  await esperar();
  assert.equal(urlDe(r, aba), DUEL, 'Stake lida: vai para a Duel');
  assert.equal(r.nativas.length, 2);
  assert.deepEqual(r.nativas[1].paginas.map((p) => p.pagina), ['/pt/my-bets/sports', '/pt/my-bets/sports/settled'], 'simulação junta as duas páginas');

  // sobra da Stake chegando depois: ignorada (a casa da vez é a Duel)
  daPagina(r, aba, 'https://stake.com/pt/my-bets/sports/settled', { tipo: 'stake-pagina', pagina: '/pt/my-bets/sports/settled', respostas: [{ b: 2 }] });
  await esperar();
  assert.equal(r.nativas.length, 2);
  assert.equal(urlDe(r, aba), DUEL);

  // Duel sem login: não chama o programa, avisa e segue
  daPagina(r, aba, 'https://duel.com/sports?bt-path=%2Fbets#ler-apostas', { tipo: 'duel-pagina', pagina: 'duel:abertas', respostas: [], semLogin: true, diag: { motivo: 'sem-login' } });
  await esperar();
  assert.equal(r.nativas.length, 2);
  assert.equal(urlDe(r, aba), WEISS);

  // mensagem de outro site ou de outra extensão: ignorada
  daPagina(r, aba, 'https://evil.example.com/', { tipo: 'weiss-pagina', pagina: 'weiss:abertas', respostas: [{ x: 1 }] });
  r.ev.msg.disparar({ tipo: 'weiss-pagina', pagina: 'weiss:abertas', respostas: [{ x: 1 }] }, { id: 'outra', tab: { id: aba }, frameId: 0, url: 'https://weiss.bet/' }, () => {});
  await esperar();
  assert.equal(r.nativas.length, 2);

  daPagina(r, aba, 'https://weiss.bet/pt-br/sport/betHistory#ler-apostas', { tipo: 'weiss-pagina', pagina: 'weiss:processadas', respostas: [{ c: 1 }] });
  await esperar();
  assert.equal(urlDe(r, aba), BETREBELS);
  daPagina(r, aba, 'https://www.betrebels.com/sports?page=betHistory#ler-apostas', { tipo: 'betrebels-pagina', pagina: 'betrebels:processadas', respostas: [{ d: 1 }] });
  await esperar();
  assert.deepEqual(r.nativas.map((m) => [m.casa, m.confirmar]), [['stake', false], ['stake', false], ['weiss', false], ['betrebels', false]]);
  assert.equal(urlDe(r, aba), PARADA, 'fim: página parada');
  assert.deepEqual(r.janelasFechadas, [], 'a janela fica aberta e minimizada');
  assert.deepEqual(r.abasFechadas, []);
  assert.equal(r.alarmes['fim-casa'], undefined);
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

  // próxima leitura: mesma janela, nada novo na tela
  const antes = r.abasMudadas.length;
  await doPopup(r, 'tudo');
  await esperar();
  assert.equal(r.janelas.length, 1, 'janela reaproveitada');
  assert.deepEqual(r.abasMudadas.slice(antes), [[aba, STAKE]]);
  assert.deepEqual(r.janelasMudadas, [[j.id, 'minimized']], 'ninguém mexe no tamanho da janela');

  // o Lucas confirma a simulação da Stake: grava com as páginas guardadas e o selo volta ao normal
  const g = await doPopup(r, 'gravar', { casa: 'stake' });
  assert.equal(g.ok, true);
  assert.deepEqual(r.nativas.at(-1).confirmar, true);
  assert.equal(r.nativas.at(-1).paginas.length, 2);
  await esperar();
  assert.notEqual(r.selo, '?');
});

test('fundo: casa que não responde no prazo fica com o aviso e a leitura segue; janela fechada pelo Lucas é recriada', async () => {
  const r = chromeFalso();
  await esperar();
  assert.deepEqual(await doPopup(r, 'tudo'), { ok: true });
  const j = r.janelas[0], aba = j.tabs[0].id;
  r.ev.alarme.disparar({ name: 'fim-casa' }); // Stake não respondeu
  await esperar();
  assert.equal(urlDe(r, aba), DUEL);
  daPagina(r, aba, 'https://duel.com/sports', { tipo: 'duel-pagina', pagina: 'duel:todas', respostas: [{ d: 1 }] });
  await esperar();
  r.ev.alarme.disparar({ name: 'fim-casa' }); // Weiss
  await esperar();
  r.ev.alarme.disparar({ name: 'fim-casa' }); // Betrebels
  await esperar();
  assert.equal(urlDe(r, aba), PARADA);
  assert.deepEqual(r.janelasFechadas, []);
  const e = await doPopup(r, 'estado');
  assert.match(e.casas.stake.ultimo.r.erro, /não respondeu a tempo/);
  assert.match(e.casas.weiss.ultimo.r.erro, /não respondeu a tempo/);
  assert.match(e.casas.betrebels.ultimo.r.erro, /não respondeu a tempo/);
  assert.equal(e.casas.duel.ultimo.r.ok, true);
  assert.equal(e.auto.lendo, false);
  assert.equal(r.selo, '!');

  // nova leitura; o Lucas fecha a janela da leitura no meio: a próxima pode começar na hora, numa janela nova
  await doPopup(r, 'tudo');
  r.ev.janelaFechada.disparar(j.id);
  await esperar();
  assert.equal((await doPopup(r, 'estado')).auto.lendo, false);
  assert.deepEqual(await doPopup(r, 'tudo'), { ok: true });
  assert.equal(r.janelas.length, 2);
});

test('fundo: janela da leitura nasce quando o Chrome abre e fecha junto com a última janela normal', async () => {
  const r = chromeFalso();
  await esperar();
  assert.equal(r.janelas.length, 0, 'o fundo só acordou: não abre janela');
  r.ev.abriu.disparar();
  r.ev.instalou.disparar(); // os dois ao mesmo tempo: uma janela só
  await esperar();
  assert.equal(r.janelas.length, 1);
  const j = r.janelas[0];
  assert.equal(j.o.type, 'popup');
  // a leitura de 1 minuto usa a mesma janela
  r.ev.alarme.disparar({ name: 'leitura-abrir' });
  await esperar();
  assert.equal(r.janelas.length, 1);
  assert.equal(urlDe(r, j.tabs[0].id), STAKE);

  // outra janela normal fechada, ainda sobra uma: nada muda
  r.ev.janelaFechada.disparar(999);
  await esperar();
  assert.deepEqual(r.janelasFechadas, []);
  // o Lucas fechou a última janela normal: a da leitura fecha também (o Chrome pode fechar)
  r.normais = 0;
  r.ev.janelaFechada.disparar(1);
  await esperar();
  assert.deepEqual(r.janelasFechadas, [j.id]);
  assert.equal((await doPopup(r, 'estado')).auto.lendo, false);

  // Chrome em segundo plano, sem janela: não cria a janela ao abrir; a leitura cria e, no fim, fecha
  const r2 = chromeFalso({ normais: 0 });
  r2.ev.abriu.disparar();
  await esperar();
  assert.equal(r2.janelas.length, 0);
  await doPopup(r2, 'tudo');
  await esperar();
  for (let i = 0; i < 4; i++) { r2.ev.alarme.disparar({ name: 'fim-casa' }); await esperar(); }
  assert.deepEqual(r2.janelasFechadas, [r2.janelas[0].id]);

  // leitura sozinha desligada: não cria a janela ao abrir
  const r3 = chromeFalso();
  await r3.local.set({ auto: false });
  r3.ev.abriu.disparar();
  await esperar();
  assert.equal(r3.janelas.length, 0);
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
  assert.equal((await doPopup(r, 'estado')).casas.weiss.ultimo.como, 'botao');

  // botão da Duel e a página não achou nada: o aviso aparece (é leitura pedida por ele)
  await doPopup(r, 'ler', { casa: 'duel' });
  const duel = r.abasNovas.at(-1).id;
  daPagina(r, duel, 'https://duel.com/sports?bt-path=%2Fbets#ler-apostas', { tipo: 'duel-pagina', pagina: 'duel:abertas', respostas: [], diag: { motivo: 'nada' } });
  await esperar();
  assert.match((await doPopup(r, 'estado')).casas.duel.ultimo.r.erro, /Não achei a lista de apostas da Duel/);
  assert.equal(r.selo, '!');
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
  assert.deepEqual(v.enviados, [{ tipo: 'stake-abriu' }]);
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
  assert.deepEqual(x.enviados, [{ tipo: 'stake-abriu' }]);
});
