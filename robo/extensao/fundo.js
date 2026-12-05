// Parte de fundo da extensão: recebe o que os leitores acharam nas páginas das casas (leitor.js na Stake, duel.js na
// Duel, weiss.js na Weiss e na Betrebels, mystake.js na MyStake, onewin.js na 1win) e passa ao programa do PC (native messaging
// "br.gestaoapostas.stake", instalado pelo robo/instalar-stake.ps1), que grava no app. A política da extensão
// (manifest.json) proíbe qualquer conexão de rede: daqui nada vai para as casas nem para a internet.
//
// Só lê quando o Lucas pede (versão 2.0, dez/2026; antes havia leitura sozinha numa janela minimizada):
// - quando ELE abre "Minhas apostas" de uma casa: o que a página mostra é lido em silêncio, sem nenhum clique. Na Stake
//   aberta pelo menu do site (a página não recarrega e o HTML não traz as apostas), a aba dele é recarregada uma vez,
//   como um F5;
// - no botão "Ler todas as casas agora": abre as casas uma de cada vez numa aba em segundo plano e fecha a aba no fim.
// - no botão "Abrir só a ...": abre a casa numa aba visível (para a primeira importação: rolar a lista, mudar datas).
// Nessas duas leituras pedidas pelo botão, antes das apostas a aba passa pelas páginas de transações da casa
// (depósitos, saques, cassino; transacoes.js): o que elas mostram vai junto com a primeira página de apostas
// ("extras"), e o programa do PC registra os depósitos/saques em Saldo por casa e usa o cassino só na conferência do
// saldo (ajustes da fase 6, versão 2.5.0). Cloudbet: só as transações (as apostas vêm pela API, no coletor do PC).
// Na primeira vez de cada casa nada é gravado (simulação); ele confirma no botão da extensão. Depois disso toda leitura
// grava sozinha no app (o que fica em dúvida leva o selo "conferir"; nenhuma leitura apaga ou junta fichas).
// Sem login numa leitura pedida por ele: "!" no ícone e aviso no Telegram (o programa do PC manda no máximo um por dia
// e por casa).
// A Melbet saiu na versão 2.4.3 (o Lucas não usa): ao atualizar, a extensão tira os leitores e a permissão do endereço
// dela que tinham ficado. O aprendizado da Marathonbet saiu na 2.5.0 (conta restrita a saques).
'use strict';
const HOST = 'br.gestaoapostas.stake';
const MAX_PENDENTES = 10;
const RECARGA_STAKE_MIN = 2;  // Stake aberta pelo menu do site: recarrega a mesma página no máximo a cada 2 minutos
const LIMITE_CASA_MIN = 1.5;  // tempo máximo de cada casa na leitura do botão; depois passa para a próxima
// Página aberta pelo Lucas e deixada aberta: algumas casas pedem a lista de novo sozinhas (a 1win, a cada 10 s, para
// atualizar o cash out). Cada envio ao PC gasta leituras e uma gravação no Firebase, então: a mesma lista de novo só
// depois de 30 min, e no máximo um envio por casa a cada 2 min (o que chegar no meio espera e vai junto).
const PAGINA_IGUAL_MIN = 30;
const PAGINA_INTERVALO_MIN = 2;
const sessao = chrome.storage.session;
const local = chrome.storage.local;

// Casas lidas pela extensão. "abrir" = página de apostas que o botão abre; "transacoes" = páginas de depósitos, saques e
// cassino que a leitura pedida abre antes (marcador "ler-transacoes" no endereço: só o transacoes.js age nelas).
const CASAS = {
  stake: {
    nome: 'Stake', origem: /^https:\/\/stake\.com\//, mensagem: 'stake-pagina',
    abrir: 'https://stake.com/pt/my-bets/sports', encerradas: 'https://stake.com/pt/my-bets/sports/settled',
    transacoes: ['https://stake.com/pt/transactions/deposits/banking#ler-transacoes', 'https://stake.com/pt/transactions/withdrawals/banking#ler-transacoes',
      'https://stake.com/pt/my-bets/casino#ler-transacoes'],
    semApostas: 'Não achei apostas nesta página. Você está logado na Stake neste Chrome? Se não estiver, entre uma vez na stake.com neste Chrome (ela lembra).',
    semLogin: 'Você não está logado na Stake neste Chrome. Entre uma vez na stake.com neste Chrome (ela lembra) e pronto.',
  },
  duel: {
    nome: 'Duel', origem: /^https:\/\/duel\.com\//, mensagem: 'duel-pagina',
    abrir: 'https://duel.com/sports?bt-path=%2Fbets#ler-apostas',
    transacoes: ['https://duel.com/transactions/deposits#ler-transacoes', 'https://duel.com/transactions/withdrawals#ler-transacoes',
      'https://duel.com/transactions/bets-casino#ler-transacoes', 'https://duel.com/transactions/other#ler-transacoes'],
    semApostas: 'Não achei a lista de apostas da Duel. Você está logado na Duel neste Chrome?',
    semLogin: 'Você não está logado na Duel neste Chrome. Entre uma vez na duel.com neste Chrome (ela lembra) e pronto.',
  },
  weiss: {
    nome: 'Weiss', origem: /^https:\/\/weiss\.bet\//, mensagem: 'weiss-pagina',
    abrir: 'https://weiss.bet/pt-br/sport/betHistory#ler-apostas',
    transacoes: ['https://weiss.bet/pt-br/account/transactions?cashier=cashier-history#ler-transacoes'],
    semApostas: 'Não achei a lista de apostas da Weiss. Você está logado na Weiss neste Chrome?',
    semLogin: 'Você não está logado na Weiss neste Chrome. Entre uma vez na weiss.bet neste Chrome (pelo Google, como sempre; ela lembra) e pronto.',
  },
  // Betrebels: mesma parte de esportes da Weiss (Altenar). O "Bet History" do menu da conta abre um endereço antigo
  // que não funciona mais; o histórico de verdade é este, dentro de Esportes.
  betrebels: {
    nome: 'Betrebels', origem: /^https:\/\/(www\.)?betrebels\.com\//, mensagem: 'betrebels-pagina',
    abrir: 'https://www.betrebels.com/sports?page=betHistory#ler-apostas',
    transacoes: ['https://www.betrebels.com/sports#ler-transacoes'],
    semApostas: 'Não achei a lista de apostas da Betrebels. Você está logado na Betrebels neste Chrome?',
    semLogin: 'Você não está logado na Betrebels neste Chrome. Entre uma vez na betrebels.com neste Chrome (ela lembra) e pronto.',
  },
  // MyStake: a lista vem do quadro de esportes do próprio site; quem fala com a extensão é a janela principal.
  mystake: {
    nome: 'MyStake', origem: /^https:\/\/(www\.)?mystake\.com\//, mensagem: 'mystake-pagina',
    abrir: 'https://mystake.com/sportsbook/mybets#ler-apostas',
    transacoes: ['https://mystake.com/user/transactions#ler-transacoes'],
    semApostas: 'Não achei a lista de apostas da MyStake. Você está logado na MyStake neste Chrome?',
    semLogin: 'Você não está logado na MyStake neste Chrome. Toque em "Abrir só a MyStake": a janela de login da casa abre, é só entrar.',
  },
  // 1win: a lista vem do servidor de esportes que ela usa (top-parser.com), pedido pela própria página.
  onewin: {
    nome: '1win', origem: /^https:\/\/(www\.)?1win\.com\//, mensagem: 'onewin-pagina',
    // Marcador no ?, não no #: com "#ler-apostas" a 1win joga a página para /betting e o histórico não é pedido.
    abrir: 'https://1win.com/betting/bets-history?ler-apostas=1',
    transacoes: ['https://1win.com/betting/bets-history?ler-transacoes=1'],
    semApostas: 'Não achei a lista de apostas da 1win. Você está logado na 1win neste Chrome?',
    semLogin: 'Você não está logado na 1win neste Chrome. Entre uma vez na 1win.com neste Chrome (ela lembra) e pronto.',
  },
  // Cloudbet: as apostas e o saldo vêm pela API (coletor do PC); a API não tem depósitos nem saques, então a extensão lê
  // só a página de transações do site.
  cloudbet: {
    nome: 'Cloudbet', origem: /^https:\/\/www\.cloudbet\.com\//, mensagem: '', soTransacoes: true,
    abrir: 'https://www.cloudbet.com/en/account/history',
    transacoes: ['https://www.cloudbet.com/en/account/history#ler-transacoes'],
    semApostas: 'Não achei as transações da Cloudbet. Você está logado na cloudbet.com neste Chrome?',
  },
};
// Páginas de uma casa na leitura pedida, na ordem: transações primeiro, depois as apostas (Stake: em aberto e encerradas).
function passosDe(casa) {
  const c = CASAS[casa];
  const apostas = c.soTransacoes ? [] : casa === 'stake' ? [c.abrir, c.encerradas] : [c.abrir];
  return [...(c.transacoes || []).map((url) => ({ url, tx: true })), ...apostas.map((url) => ({ url, tx: false }))];
}
const passoAtual = (leitura) => (leitura && leitura.atual ? passosDe(leitura.atual)[leitura.passo || 0] : null) || null;
const TODAS = Object.keys(CASAS);
const chave = (nome, casa) => `${nome}:${casa}`;
const SCRIPTS_MELBET = ['melbet-pagina', 'melbet']; // sobras da Melbet (até a 2.4.2), tiradas ao atualizar

function semPrograma(e) {
  const m = String((e && e.message) || e || '');
  if (/not found|não encontrado|forbidden|not allowed/i.test(m)) return 'O programa do PC não está instalado (ou é de outra versão): rode o instalador (instalar-stake.ps1).';
  if (/exited|disconnect|native host has exited/i.test(m)) return 'O programa do PC fechou sem responder. Veja o registro em %LOCALAPPDATA%\\GestaoApostas\\stake.log.';
  return 'Não consegui falar com o programa do PC.';
}

async function chamarPrograma(msg) {
  try {
    const r = await chrome.runtime.sendNativeMessage(HOST, msg);
    return r && typeof r === 'object' ? r : { ok: false, erro: 'Resposta vazia do programa do PC.' };
  } catch (e) {
    return { ok: false, erro: semPrograma(e) };
  }
}

const enderecoDe = (casa) => CASAS[casa].abrir;

/* ------------------------------------------------------------------
   Selo do ícone e envio ao programa do PC
   ------------------------------------------------------------------ */
// "?" simulação esperando confirmação, "!" alguma casa com problema, número = fichas mexidas na última leitura.
async function atualizarSelo() {
  const nomes = TODAS.flatMap((c) => [chave('pendentes', c), chave('ultimo', c)]);
  const s = await sessao.get(nomes);
  const r = TODAS.map((c) => (s[chave('ultimo', c)] || {}).r).filter(Boolean);
  let texto = '', cor = '#2e7d32';
  if (TODAS.some((c) => (s[chave('pendentes', c)] || []).length)) { texto = '?'; cor = '#f9a825'; }
  else if (r.some((x) => x.ok === false)) { texto = '!'; cor = '#c62828'; }
  else {
    const n = r.reduce((t, x) => t + (x.novas || 0) + (x.casadas || 0) + (x.atualizadas || 0), 0);
    texto = n ? String(Math.min(n, 99)) : '';
  }
  chrome.action.setBadgeText({ text: texto });
  chrome.action.setBadgeBackgroundColor({ color: cor });
}

async function enviar(casa, paginas, confirmar) {
  const r = await chamarPrograma({ tipo: 'apostas', casa, paginas, confirmar: !!confirmar });
  // Primeira vez: nada gravado ainda; as páginas ficam na memória até o Lucas confirmar a simulação.
  if (r.ok && r.ensaio) await sessao.set({ [chave('pendentes', casa)]: paginas.slice(-MAX_PENDENTES) });
  else if (r.ok) await sessao.remove(chave('pendentes', casa));
  return r;
}

// Página de uma casa mandou o que leu. Três jeitos de chegar aqui:
// - aba da leitura do botão ("Ler todas as casas agora" ou "Abrir só a ...");
// - aba aberta por "Ler apostas mais antigas" (Stake);
// - página que o próprio Lucas abriu.
async function paginaLida(casa, msg, tabId) {
  const pagina = { pagina: String(msg.pagina || ''), respostas: Array.isArray(msg.respostas) ? msg.respostas : [] };
  if (msg.saldo && typeof msg.saldo === 'object' && Number.isFinite(Number(msg.saldo.valor))) {
    pagina.saldo = { valor: Number(msg.saldo.valor), moeda: String(msg.saldo.moeda || '').slice(0, 10) };
  }
  const em = Date.now();
  const { leitura } = await sessao.get('leitura');
  const naLeitura = !!(leitura && leitura.aba === tabId);
  if (naLeitura && leitura.atual !== casa) return; // sobra da página anterior na mesma aba
  if (naLeitura && (passoAtual(leitura) || {}).tx) return; // página de transações: quem lê é o transacoes.js
  // Primeira página de apostas da leitura pedida: leva junto o que as páginas de transações mostraram.
  if (naLeitura && Array.isArray(leitura.extras) && leitura.extras.length && !msg.semLogin) {
    pagina.extras = leitura.extras;
    await emFila(async () => {
      const { leitura: atual } = await sessao.get('leitura');
      if (atual && atual.aba === tabId) { atual.extras = []; await sessao.set({ leitura: atual }); }
    });
  }
  const fluxo = ((await sessao.get('fluxos')).fluxos || {})[tabId];
  const pedida = naLeitura || !!fluxo;
  // Página aberta pelo Lucas sem apostas (ex.: fora da conta): não muda nada nem acende o "!".
  if (!pedida && !pagina.respostas.length) return;
  if (!pedida && !(await liberarPagina(casa, pagina, em))) return;
  await enviarPagina(casa, pagina, msg, { tabId, naLeitura, leitura, fluxo, pedida, em });
}

// Página aberta pelo Lucas: decide se manda agora (true), se é repetida (descarta) ou se espera o intervalo (guarda e
// marca um alarme). Uma decisão por vez, para duas respostas quase juntas não passarem as duas.
let filaPagina = Promise.resolve();
function liberarPagina(casa, pagina, em) {
  const pronto = filaPagina.then(async () => {
    const marca = assinatura(pagina);
    const ke = chave('paginaEnviada', casa), kw = chave('paginaEspera', casa);
    const s = await sessao.get([ke, kw]);
    const ant = s[ke] || { em: 0, marcas: {} };
    const marcas = Object.fromEntries(Object.entries(ant.marcas || {}).filter(([, t]) => em - t < PAGINA_IGUAL_MIN * 60000));
    if (marcas[marca]) return false; // a mesma lista há menos de 30 min: nada mudou
    if (em - ant.em < PAGINA_INTERVALO_MIN * 60000) {
      // Mandou há pouco: guarda (junto com o que já esperava) e manda quando o intervalo passar.
      const espera = s[kw] || { pagina: pagina.pagina, respostas: [] };
      espera.pagina = pagina.pagina;
      espera.respostas = [...espera.respostas, ...pagina.respostas].slice(-40);
      if (pagina.saldo) espera.saldo = pagina.saldo;
      await sessao.set({ [kw]: espera });
      chrome.alarms.create(chave('pagina', casa), { when: ant.em + PAGINA_INTERVALO_MIN * 60000 });
      return false;
    }
    marcas[marca] = em;
    await sessao.set({ [ke]: { em, marcas } });
    return true;
  });
  filaPagina = pronto.catch(() => {});
  return pronto;
}

// Resumo curto do conteúdo da página (para saber se é a mesma lista de antes).
function assinatura(pagina) {
  const texto = JSON.stringify([pagina.respostas, pagina.saldo || null]);
  let h1 = 5381, h2 = 52711;
  for (let i = 0; i < texto.length; i++) {
    const c = texto.charCodeAt(i);
    h1 = (h1 * 33) ^ c;
    h2 = (h2 * 33) ^ c;
  }
  return `${texto.length}:${(h1 >>> 0).toString(36)}${(h2 >>> 0).toString(36)}`;
}

// O intervalo passou: manda o que esperava da página aberta pelo Lucas.
async function mandarEspera(casa) {
  const kw = chave('paginaEspera', casa);
  const espera = (await sessao.get(kw))[kw];
  if (!espera || !CASAS[casa]) return;
  await sessao.remove(kw);
  const pagina = { pagina: espera.pagina, respostas: espera.respostas };
  if (espera.saldo) pagina.saldo = espera.saldo;
  const em = Date.now();
  if (!(await liberarPagina(casa, pagina, em))) return;
  await enviarPagina(casa, pagina, {}, { tabId: -1, naLeitura: false, leitura: null, fluxo: null, pedida: false, em });
}

async function enviarPagina(casa, pagina, msg, { tabId, naLeitura, leitura, fluxo, pedida, em }) {
  const c = CASAS[casa];
  const como = naLeitura ? leitura.origem : fluxo ? 'botao' : 'pagina';
  let r;
  if (msg.semLogin) r = { ok: false, semLogin: true, diag: msg.diag || null, erro: c.semLogin || c.semApostas };
  else if (!pagina.respostas.length) r = { ok: false, semApostas: true, diag: msg.diag || null, erro: c.semApostas };
  else {
    const k = chave('pendentes', casa);
    const pendentes = (await sessao.get(k))[k] || [];
    r = await enviar(casa, [...pendentes.filter((p) => p.pagina !== pagina.pagina || casa !== 'stake'), pagina]);
  }
  await sessao.set({ [chave('ultimo', casa)]: { em, pagina: pagina.pagina, r, como } });
  await atualizarSelo();
  // Sem login numa leitura que o Lucas pediu: o programa do PC avisa no Telegram (no máximo uma vez por dia e casa).
  if (r.semLogin && pedida) chamarPrograma({ tipo: 'semLogin', casa });

  if (naLeitura) await emFila(() => terminouPagina(tabId, casa, pagina, r));
}

// As casas respondem quase juntas: as mudanças na leitura em andamento passam uma de cada vez.
let fila = Promise.resolve();
const emFila = (fn) => (fila = fila.then(fn, fn));

/* ------------------------------------------------------------------
   Leitura do botão: uma aba, as casas uma de cada vez
   ------------------------------------------------------------------ */
async function terminouPagina(tabId, casa, pagina, r) {
  const { leitura } = await sessao.get('leitura');
  if (!leitura || leitura.aba !== tabId || leitura.atual !== casa) return;
  // Stake: depois das em aberto, a mesma aba vai para as encerradas (se as em aberto deram certo).
  if (r.ok !== false && !(casa === 'stake' && /\/settled/.test(pagina.pagina)) && await proximoPasso(leitura)) return;
  await seguir(leitura);
}

// Próxima página da mesma casa (true) ou nenhuma (false).
async function proximoPasso(leitura) {
  const passos = passosDe(leitura.atual);
  if ((leitura.passo || 0) + 1 >= passos.length) return false;
  leitura.passo = (leitura.passo || 0) + 1;
  leitura.desde = Date.now();
  await sessao.set({ leitura });
  chrome.alarms.create('fim-casa', { delayInMinutes: LIMITE_CASA_MIN }); // mais uma página: o prazo recomeça
  await chrome.tabs.update(leitura.aba, { url: passos[leitura.passo].url }).catch(() => {});
  return true;
}

// Página de transações lida (transacoes.js) ou que passou do prazo: guarda o que veio e vai para a próxima página.
// Cloudbet (só transações): no fim manda ao programa do PC.
async function transacoesLidas(tabId, casa, msg) {
  const { leitura } = await sessao.get('leitura');
  if (!leitura || leitura.aba !== tabId || leitura.atual !== casa || !(passoAtual(leitura) || {}).tx) return;
  const respostas = Array.isArray(msg && msg.respostas) ? msg.respostas.slice(0, 20) : [];
  leitura.extras = Array.isArray(leitura.extras) ? leitura.extras : [];
  if (respostas.length) leitura.extras.push({ pagina: String((msg && msg.pagina) || '').slice(0, 200), respostas });
  await sessao.set({ leitura });
  if (await proximoPasso(leitura)) return;
  if (CASAS[casa].soTransacoes) await enviarTransacoes(casa, leitura);
  await seguir(leitura);
}

// Casa só de transações (Cloudbet): manda ao PC o que as páginas mostraram.
async function enviarTransacoes(casa, leitura) {
  const extras = leitura.extras || [];
  const r = extras.length ? await enviar(casa, [{ pagina: casa + ':transacoes', respostas: [], extras }])
    : { ok: false, semApostas: true, erro: CASAS[casa].semApostas };
  leitura.extras = [];
  await sessao.set({ leitura, [chave('ultimo', casa)]: { em: Date.now(), pagina: casa + ':transacoes', r, como: leitura.origem } });
  await atualizarSelo();
}

// Próxima casa da fila; sem mais casas, fim da leitura.
async function seguir(leitura) {
  for (;;) {
    if (!leitura.fila.length) return terminarLeitura(leitura);
    leitura.atual = leitura.fila.shift();
    leitura.passo = 0;
    leitura.extras = [];
    leitura.desde = Date.now();
    await sessao.set({ leitura });
    chrome.alarms.create('fim-casa', { delayInMinutes: LIMITE_CASA_MIN });
    await chrome.tabs.update(leitura.aba, { url: passosDe(leitura.atual)[0].url }).catch(() => {});
    return;
  }
}

// Casa que não respondeu no prazo: fica com o aviso.
async function semResposta(casa, origem, erro) {
  const c = CASAS[casa];
  await sessao.set({ [chave('ultimo', casa)]: { em: Date.now(), pagina: '', como: origem,
    r: { ok: false, erro: erro || `A página da ${c.nome} não respondeu a tempo. Se você não está logado na ${c.nome} neste Chrome, entre uma vez (ela lembra); senão, tente de novo.` } } });
  await atualizarSelo();
}

// Fim da leitura: a aba do "Ler todas" fecha; a do "Abrir só a ..." fica para o Lucas.
async function terminarLeitura(leitura) {
  await sessao.remove('leitura');
  await chrome.alarms.clear('fim-casa');
  if (leitura.origem === 'botao') await local.set({ ultimaLeitura: Date.now() });
  await atualizarSelo();
  if (leitura.fechar) await chrome.tabs.remove(leitura.aba).catch(() => {});
}

// Lê as casas, uma de cada vez, numa aba. visivel = "Abrir só a ..." (aba na frente, continua aberta no fim).
let abrindo = false; // dois pedidos no mesmo instante (ex.: dois cliques) começam uma leitura só
async function lerCasas(casas, { visivel = false } = {}) {
  if (abrindo) return { ok: false, erro: 'Já estou lendo as casas: espere um minuto.' };
  abrindo = true;
  try {
    const { leitura } = await sessao.get('leitura');
    if (leitura) {
      if (Date.now() - leitura.desde < (LIMITE_CASA_MIN + 0.5) * 60000) return { ok: false, erro: 'Já estou lendo as casas: espere um minuto.' };
      await emFila(() => terminarLeitura(leitura)); // leitura velha que ficou para trás (o Chrome dormiu no meio)
    }
    const lista = casas.filter((casa) => CASAS[casa]);
    if (!lista.length) return { ok: false, erro: 'Nenhuma casa para ler.' };
    // A aba nasce vazia e só recebe o endereço depois que a leitura está guardada.
    const aba = await chrome.tabs.create({ url: 'about:blank', active: !!visivel });
    const nova = { aba: aba.id, casas: lista, atual: null, fila: lista.slice(), passo: 0, extras: [], inicio: Date.now(), desde: Date.now(),
      origem: visivel ? 'uma' : 'botao', fechar: !visivel };
    await sessao.set({ leitura: nova });
    await seguir(nova);
    return { ok: true };
  } finally {
    abrindo = false;
  }
}

// O Lucas abriu "Minhas apostas" pelo menu da Stake: a página não recarregou e o HTML não traz as apostas. Recarrega a
// aba dele uma vez (como um F5): a página volta inteira e o leitor.js lê. A mesma página, no máximo a cada 2 minutos.
async function stakeAbriu(tabId, caminho) {
  const { leitura } = await sessao.get('leitura');
  if (leitura && leitura.aba === tabId) return; // aba da leitura do botão: ela mesma abre as páginas
  const { stakeRecarga = {} } = await sessao.get('stakeRecarga');
  const k = `${tabId}${String(caminho || '').slice(0, 200)}`;
  if (Date.now() - (stakeRecarga[k] || 0) < RECARGA_STAKE_MIN * 60000) return;
  for (const [x, t] of Object.entries(stakeRecarga)) if (Date.now() - t > 60 * 60000) delete stakeRecarga[x];
  stakeRecarga[k] = Date.now();
  await sessao.set({ stakeRecarga });
  await chrome.tabs.reload(tabId).catch(() => {});
}

/* ------------------------------------------------------------------
   Janelinha da extensão
   ------------------------------------------------------------------ */
async function acaoDoPopup(msg) {
  if (msg.acao === 'estado') {
    const casas = {};
    for (const casa of TODAS) {
      const kp = chave('pendentes', casa), ku = chave('ultimo', casa);
      const s = await sessao.get([kp, ku]);
      casas[casa] = { nome: CASAS[casa].nome, ultimo: s[ku] || null, pendentes: (s[kp] || []).length };
    }
    const { ultimaLeitura = null } = await local.get('ultimaLeitura');
    const { leitura } = await sessao.get('leitura');
    return { versao: 2, casas, leitura: { ultima: ultimaLeitura, lendo: !!leitura, atual: leitura ? CASAS[leitura.atual] && CASAS[leitura.atual].nome : '' } };
  }
  if (msg.acao === 'programa') return chamarPrograma({ tipo: 'ping' });
  if (msg.acao === 'tudo') return lerCasas(TODAS);
  const casa = msg.casa;
  const c = CASAS[casa];
  if (!c) return { ok: false, erro: 'Casa desconhecida.' };
  if (msg.acao === 'ler') return lerCasas([casa], { visivel: true });
  if (msg.acao === 'mais' && casa === 'stake') {
    const k = chave('ultimo', casa);
    const ultimo = (await sessao.get(k))[k];
    const m = /[?&]page=(\d+)/.exec((ultimo && ultimo.pagina) || '');
    const tab = await chrome.tabs.create({ url: c.encerradas + '?page=' + (m ? Number(m[1]) + 1 : 1), active: true });
    const { fluxos = {} } = await sessao.get('fluxos');
    fluxos[tab.id] = 'botao';
    await sessao.set({ fluxos });
    return { ok: true };
  }
  if (msg.acao === 'gravar') {
    const kp = chave('pendentes', casa), ku = chave('ultimo', casa);
    const s = await sessao.get([kp, ku]);
    const pendentes = s[kp] || [];
    if (!pendentes.length) return { ok: false, erro: `Nada para gravar: leia as apostas da ${c.nome} de novo.` };
    const r = await enviar(casa, pendentes, true);
    await sessao.set({ [ku]: { em: Date.now(), pagina: (s[ku] && s[ku].pagina) || '', r, como: 'botao' } });
    await atualizarSelo();
    return r;
  }
  if (msg.acao === 'descartar') {
    await sessao.remove([chave('pendentes', casa), chave('ultimo', casa)]);
    await atualizarSelo();
    return { ok: true };
  }
  return { ok: false, erro: 'Ação desconhecida.' };
}

/* ------------------------------------------------------------------
   Mensagens, alarme do prazo e abas
   ------------------------------------------------------------------ */
// Só os leitores rodando na página principal do site da casa.
async function deQueCasa(msg, sender) {
  if (!sender.tab || sender.frameId !== 0) return null;
  const casa = TODAS.find((k) => CASAS[k].mensagem && CASAS[k].mensagem === msg.tipo);
  if (!casa) return null;
  return CASAS[casa].origem.test(sender.url || '') ? casa : null;
}

chrome.runtime.onMessage.addListener((msg, sender, responder) => {
  if (sender.id !== chrome.runtime.id || !msg || typeof msg !== 'object') return false;
  if (msg.tipo === 'popup') {
    if (sender.url !== chrome.runtime.getURL('popup.html')) return false;
    acaoDoPopup(msg).then(responder, () => responder({ ok: false, erro: 'Erro inesperado na extensão.' }));
    return true;
  }
  if (msg.tipo === 'stake-abriu') {
    if (sender.tab && sender.frameId === 0 && CASAS.stake.origem.test(sender.url || '')) stakeAbriu(sender.tab.id, msg.caminho);
    return false;
  }
  if (msg.tipo === 'transacoes') {
    const casa = sender.tab && sender.frameId === 0 ? TODAS.find((k) => CASAS[k].origem.test(sender.url || '')) : null;
    if (casa) emFila(() => transacoesLidas(sender.tab.id, casa, msg));
    return false;
  }
  deQueCasa(msg, sender).then((casa) => { if (casa) paginaLida(casa, msg, sender.tab.id); });
  return false;
});

chrome.alarms.onAlarm.addListener((a) => {
  if (a.name.startsWith('pagina:')) { mandarEspera(a.name.slice('pagina:'.length)); return; }
  if (a.name !== 'fim-casa') return;
  emFila(async () => {
    const { leitura } = await sessao.get('leitura');
    if (!leitura) return;
    // Página de transações que não respondeu: segue para a próxima página da casa sem aviso.
    if ((passoAtual(leitura) || {}).tx) return transacoesLidas(leitura.aba, leitura.atual, { respostas: [] });
    await semResposta(leitura.atual, leitura.origem);
    await seguir(leitura);
  });
});

// O Lucas fechou a aba da leitura no meio: a leitura acaba ali.
chrome.tabs.onRemoved.addListener((tabId) => emFila(async () => {
  const { leitura, fluxos = {} } = await sessao.get(['leitura', 'fluxos']);
  if (leitura && leitura.aba === tabId) {
    await sessao.remove('leitura');
    await chrome.alarms.clear('fim-casa');
  }
  if (fluxos[tabId]) { delete fluxos[tabId]; await sessao.set({ fluxos }); }
}));

// Versão 2.0: a leitura sozinha e a "janela da leitura" saíram. Versão 2.4.3: a Melbet saiu. Versão 2.5.0: o
// aprendizado da Marathonbet saiu. Ao instalar/atualizar, tira os alarmes, a opção e a janela antigos e as sobras da
// Melbet (leitores registrados no endereço dela, a permissão desse endereço e o que ficou guardado) e da Marathonbet.
async function arrumarVersaoAntiga() {
  for (const n of ['leitura', 'leitura-abrir', 'leitura-22h45', 'fim-leitura']) await chrome.alarms.clear(n);
  await local.remove('auto');
  const { janelaLeitura } = await sessao.get('janelaLeitura');
  if (janelaLeitura) {
    await sessao.remove(['janelaLeitura', 'leitura']);
    await chrome.windows.remove(janelaLeitura.id).catch(() => {});
  }
  const registrados = await chrome.scripting.getRegisteredContentScripts({ ids: SCRIPTS_MELBET }).catch(() => []);
  if (registrados.length) await chrome.scripting.unregisterContentScripts({ ids: SCRIPTS_MELBET }).catch(() => {});
  const { melbet } = await local.get('melbet');
  if (melbet && /^https:\/\/[a-z0-9.-]+$/i.test(melbet.origem || '')) await chrome.permissions.remove({ origins: [melbet.origem + '/*'] }).catch(() => {});
  await local.remove('melbet');
  await sessao.remove(['ultimo:melbet', 'pendentes:melbet', 'candidatoMelbet', 'paginaEnviada:melbet', 'paginaEspera:melbet', 'aprendido:marathonbet']);
}
chrome.runtime.onInstalled.addListener(() => { arrumarVersaoAntiga(); });
chrome.runtime.onStartup.addListener(() => { arrumarVersaoAntiga(); });
