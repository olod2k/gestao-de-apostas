// Parte de fundo da extensão: recebe o que os leitores acharam nas páginas das casas (leitor.js na Stake, duel.js na
// Duel, weiss.js na Weiss e na Betrebels) e passa ao programa do PC (native messaging "br.gestaoapostas.stake", instalado pelo
// robo/instalar-stake.ps1), que grava no app. A política da extensão (manifest.json) proíbe qualquer conexão de rede:
// daqui nada vai para as casas nem para a internet.
//
// Leitura sozinha (pedido do Lucas, dez/2026): 1 minuto depois de o Chrome abrir, depois a cada 3 horas e todo dia às
// 22h45 (antes do resumo das 23h no Telegram). Abre as páginas de apostas das casas, uma de cada vez, na "janela da
// leitura": uma janelinha só, minimizada, criada quando o Chrome abre e reaproveitada em todas as leituras (para nada
// piscar na tela; pedido do Lucas, dez/2026). Entre as leituras ela fica parada numa página da extensão (leitura.html).
// É do tipo popup: o Chrome não a guarda para "continuar de onde parou", e ela fecha sozinha quando o Lucas fecha a
// última janela normal do Chrome (senão o Chrome não fecharia). É o próprio Chrome do Lucas, com o login dele, abrindo
// a página como ele abriria: nenhum robô, nenhum disfarce.
// Além disso, quando o Lucas abre "Minhas apostas" de uma casa, o que a página mostra é lido na hora: na Duel, na Weiss e na Betrebels,
// pelo que a página recebe; na Stake, pelo HTML quando a página carrega inteira ou, se ele chegou pelo menu do site (a
// página não recarrega e o HTML não traz as apostas), por uma leitura só da Stake na janela minimizada.
// Na primeira vez de cada casa nada é gravado (simulação); ele confirma no botão da extensão.
'use strict';
const HOST = 'br.gestaoapostas.stake';
const MAX_PENDENTES = 10;
const A_CADA_MIN = 180;      // leitura sozinha a cada 3 horas
const HORA_FIXA = [22, 45];  // e todo dia às 22h45 (horário do PC), antes do resumo das 23h
const FOLGA_MIN = 20;        // ao abrir o Chrome e de 3 em 3 h: pula se uma leitura completa terminou há menos que isso
const STAKE_FOLGA_MIN = 2;   // Stake aberta pelo menu do site: no máximo uma leitura a cada 2 minutos
const LIMITE_CASA_MIN = 1.5; // tempo máximo de cada casa na janela da leitura; depois passa para a próxima
const PAGINA_PARADA = 'leitura.html'; // o que a janela da leitura mostra entre uma leitura e outra
const ALARMES = ['leitura', 'leitura-abrir', 'leitura-22h45'];
const sessao = chrome.storage.session;
const local = chrome.storage.local;

// Casas lidas pela extensão. "abrir" = página que o botão (ou a leitura sozinha) abre.
const CASAS = {
  stake: {
    nome: 'Stake', origem: /^https:\/\/stake\.com\//, mensagem: 'stake-pagina',
    abrir: 'https://stake.com/pt/my-bets/sports', encerradas: 'https://stake.com/pt/my-bets/sports/settled',
    semApostas: 'Não achei apostas nesta página. Você está logado na Stake neste Chrome? Se não estiver, entre uma vez na stake.com neste Chrome (ela lembra).',
  },
  duel: {
    nome: 'Duel', origem: /^https:\/\/duel\.com\//, mensagem: 'duel-pagina',
    abrir: 'https://duel.com/sports?bt-path=%2Fbets#ler-apostas',
    semApostas: 'Não achei a lista de apostas da Duel. Você está logado na Duel neste Chrome?',
    semLogin: 'Você não está logado na Duel neste Chrome. Entre uma vez na duel.com neste Chrome (ela lembra) e pronto.',
  },
  weiss: {
    nome: 'Weiss', origem: /^https:\/\/weiss\.bet\//, mensagem: 'weiss-pagina',
    abrir: 'https://weiss.bet/pt-br/sport/betHistory#ler-apostas',
    semApostas: 'Não achei a lista de apostas da Weiss. Você está logado na Weiss neste Chrome?',
    semLogin: 'Você não está logado na Weiss neste Chrome. Entre uma vez na weiss.bet neste Chrome (pelo Google, como sempre; ela lembra) e pronto.',
  },
  // Betrebels: mesma parte de esportes da Weiss (Altenar). O "Bet History" do menu da conta abre um endereço antigo
  // que não funciona mais; o histórico de verdade é este, dentro de Esportes.
  betrebels: {
    nome: 'Betrebels', origem: /^https:\/\/(www\.)?betrebels\.com\//, mensagem: 'betrebels-pagina',
    abrir: 'https://www.betrebels.com/sports?page=betHistory#ler-apostas',
    semApostas: 'Não achei a lista de apostas da Betrebels. Você está logado na Betrebels neste Chrome?',
    semLogin: 'Você não está logado na Betrebels neste Chrome. Entre uma vez na betrebels.com neste Chrome (ela lembra) e pronto.',
  },
};
const TODAS = Object.keys(CASAS);
const chave = (nome, casa) => `${nome}:${casa}`;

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

// Selo do ícone, olhando todas as casas: "?" simulação esperando confirmação, "!" alguma casa com problema,
// número = fichas mexidas na última leitura, nada = tudo certo.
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

// Uma página de casa mandou o que leu. Três jeitos de chegar aqui:
// - aba da janela minimizada (leitura sozinha, botão "Ler todas as casas agora" ou Stake aberta pelo menu do site);
// - aba aberta pelo botão "Abrir só a ..." da janelinha ("fluxo" da aba);
// - página que o próprio Lucas abriu.
async function paginaLida(casa, msg, tabId) {
  const c = CASAS[casa];
  const pagina = { pagina: String(msg.pagina || ''), respostas: Array.isArray(msg.respostas) ? msg.respostas : [] };
  const em = Date.now();
  const { leitura, janelaLeitura } = await sessao.get(['leitura', 'janelaLeitura']);
  // Aba da janela da leitura: só vale a casa que está sendo lida agora (o resto é sobra da página anterior).
  const naJanela = !!((leitura && leitura.aba === tabId) || (janelaLeitura && janelaLeitura.aba === tabId));
  const auto = !!(leitura && leitura.aba === tabId && leitura.atual === casa);
  if (naJanela && !auto) return;
  const fluxo = ((await sessao.get('fluxos')).fluxos || {})[tabId];
  // Página aberta pelo Lucas sem apostas (ex.: fora da conta): não muda nada nem acende o "!".
  if (!auto && !fluxo && !pagina.respostas.length) return;
  const como = auto ? leitura.origem : fluxo ? 'botao' : 'pagina';
  let r;
  if (msg.semLogin) r = { ok: false, semLogin: true, diag: msg.diag || null, erro: c.semLogin || c.semApostas };
  else if (!pagina.respostas.length) r = { ok: false, semApostas: true, diag: msg.diag || null, erro: c.semApostas };
  else {
    const k = chave('pendentes', casa);
    const pendentes = (await sessao.get(k))[k] || [];
    r = await enviar(casa, [...pendentes.filter((p) => p.pagina !== pagina.pagina || casa !== 'stake'), pagina]);
  }
  await sessao.set({ [chave('ultimo', casa)]: { em, pagina: pagina.pagina, r, auto, como } });
  await atualizarSelo();

  if (fluxo) {
    const { fluxos = {} } = await sessao.get('fluxos'); // de novo: outra aba pode ter mudado enquanto o programa respondia
    // Stake: depois das em aberto, a mesma aba vai para as encerradas.
    if (casa === 'stake' && fluxo === 'ativas' && !/\/settled/.test(pagina.pagina) && !r.semApostas && !r.semLogin) {
      fluxos[tabId] = 'encerradas';
      await sessao.set({ fluxos });
      chrome.tabs.update(tabId, { url: c.encerradas }).catch(() => {});
      if (auto) chrome.alarms.create('fim-casa', { delayInMinutes: LIMITE_CASA_MIN }); // mais uma página: o prazo recomeça
      return;
    }
    delete fluxos[tabId];
    await sessao.set({ fluxos });
  }
  if (auto) await emFila(() => terminouCasa(tabId, casa));
}

// As casas respondem quase juntas: as mudanças na leitura em andamento passam uma de cada vez.
let fila = Promise.resolve();
const emFila = (fn) => (fila = fila.then(fn, fn));

// A casa da vez respondeu: passa para a próxima na mesma aba.
async function terminouCasa(tabId, casa) {
  const { leitura } = await sessao.get('leitura');
  if (!leitura || leitura.aba !== tabId || leitura.atual !== casa) return;
  await seguir(leitura);
}

// Próxima casa da fila; sem mais casas, fim da leitura.
async function seguir(leitura) {
  if (!leitura.fila.length) return terminarLeitura(leitura);
  leitura.atual = leitura.fila.shift();
  leitura.desde = Date.now();
  await sessao.set({ leitura });
  await abrirCasa(leitura);
}

async function abrirCasa(leitura) {
  const { fluxos = {} } = await sessao.get('fluxos');
  if (leitura.atual === 'stake') fluxos[leitura.aba] = 'ativas'; // Stake: em aberto e depois encerradas
  else delete fluxos[leitura.aba];
  await sessao.set({ fluxos });
  chrome.alarms.create('fim-casa', { delayInMinutes: LIMITE_CASA_MIN });
  await chrome.tabs.update(leitura.aba, { url: CASAS[leitura.atual].abrir }).catch(() => {});
}

// Casa que não respondeu no prazo: fica com o aviso.
async function semResposta(casas, origem) {
  const em = Date.now();
  for (const casa of casas) {
    await sessao.set({ [chave('ultimo', casa)]: { em, pagina: '', auto: true, como: origem,
      r: { ok: false, erro: `A página da ${CASAS[casa].nome} não respondeu a tempo. Se você não está logado na ${CASAS[casa].nome} neste Chrome, entre uma vez (ela lembra); senão, a próxima leitura tenta de novo.` } } });
  }
}

// Fim da leitura: a janela volta para a página parada (as casas saem da memória) e continua minimizada para a próxima.
async function terminarLeitura(leitura) {
  await sessao.remove('leitura');
  await chrome.alarms.clear('fim-casa');
  const { fluxos = {} } = await sessao.get('fluxos');
  delete fluxos[leitura.aba];
  await sessao.set({ fluxos });
  if ((leitura.casas || TODAS).length === TODAS.length) await local.set({ ultimaLeitura: Date.now() });
  await atualizarSelo();
  await chrome.tabs.update(leitura.aba, { url: chrome.runtime.getURL(PAGINA_PARADA) }).catch(() => {});
  // Chrome sem nenhuma janela normal aberta (ex.: rodando em segundo plano): a janela da leitura não fica sobrando.
  if (!(await janelasNormais())) await chrome.windows.remove(leitura.janela).catch(() => {});
}

async function janelasNormais() {
  const todas = await chrome.windows.getAll({ windowTypes: ['normal'] }).catch(() => []);
  return todas.length;
}

// No Windows a janela nasce normal mesmo pedindo minimizada, e minimizar logo em seguida se perde enquanto ela abre:
// confere por alguns segundos e minimiza de novo. Minimizar não pega o foco.
async function minimizar(id) {
  for (let i = 0; i < 5; i++) {
    await new Promise((ok) => setTimeout(ok, 600));
    const w = await chrome.windows.get(id).catch(() => null);
    if (!w) return;
    if (w.state !== 'minimized') await chrome.windows.update(id, { state: 'minimized' }).catch(() => {});
  }
}

// A janela da leitura: a que já existe ou, se o Lucas a fechou (ou o Chrome acabou de abrir), uma nova. Só a criação
// pode aparecer por um instante; depois ela é só reaproveitada.
let criando = null; // Chrome abrindo e extensão instalada ao mesmo tempo: uma janela só
function janelaDaLeitura() {
  if (!criando) criando = acharOuCriarJanela().finally(() => { criando = null; });
  return criando;
}
async function acharOuCriarJanela() {
  const { janelaLeitura } = await sessao.get('janelaLeitura');
  if (janelaLeitura && await chrome.windows.get(janelaLeitura.id).catch(() => null)) return janelaLeitura;
  const w = await chrome.windows.create({ url: chrome.runtime.getURL(PAGINA_PARADA), type: 'popup', focused: false, state: 'minimized' });
  const nova = { id: w.id, aba: w.tabs[0].id };
  await sessao.set({ janelaLeitura: nova });
  minimizar(w.id);
  return nova;
}

// Lê as casas, uma de cada vez, na janela da leitura (o Lucas continua no que estava fazendo).
let abrindo = false; // dois pedidos no mesmo instante (ex.: dois cliques) começam uma leitura só
async function lerCasas(casas, origem) {
  if (abrindo) return { ok: false, erro: 'Já estou lendo as casas: espere um minuto.' };
  abrindo = true;
  try {
    const { leitura } = await sessao.get('leitura');
    if (leitura) {
      if (Date.now() - leitura.desde < (LIMITE_CASA_MIN + 0.5) * 60000) return { ok: false, erro: 'Já estou lendo as casas: espere um minuto.' };
      await emFila(() => terminarLeitura(leitura)); // leitura velha que ficou para trás (o Chrome dormiu no meio)
    }
    const j = await janelaDaLeitura();
    const nova = { janela: j.id, aba: j.aba, casas, atual: casas[0], fila: casas.slice(1), inicio: Date.now(), desde: Date.now(), origem };
    await sessao.set({ leitura: nova });
    await abrirCasa(nova);
    return { ok: true };
  } finally {
    abrindo = false;
  }
}

// Chrome acabou de abrir: a janela da leitura nasce junto com as janelas dele (se aparecer, é nessa hora), e não no
// meio do trabalho do Lucas. Chrome em segundo plano, sem janela nenhuma: fica para a primeira leitura.
async function prepararJanela() {
  const { auto = true } = await local.get('auto');
  if (auto && (await janelasNormais())) await janelaDaLeitura();
}

// Leitura sozinha. Ao abrir o Chrome e de 3 em 3 h, pula se acabou de haver uma leitura completa; às 22h45, lê sempre.
async function lerSozinha(origem) {
  if (origem !== '22h45') {
    const { ultimaLeitura = 0 } = await local.get('ultimaLeitura');
    if (Date.now() - ultimaLeitura < FOLGA_MIN * 60000) return;
  }
  await lerCasas(TODAS, origem);
}

// O Lucas abriu "Minhas apostas" pelo menu da Stake: a página não recarregou e o HTML não traz as apostas. Em vez de
// mexer na aba dele, lê a Stake na janela minimizada.
async function stakeAbriu() {
  const { leitura } = await sessao.get('leitura');
  if (leitura) return; // já há uma leitura em andamento
  const { stakePagina = 0 } = await sessao.get('stakePagina');
  if (Date.now() - stakePagina < STAKE_FOLGA_MIN * 60000) return;
  await sessao.set({ stakePagina: Date.now() });
  await lerCasas(['stake'], 'pagina');
}

// Próximas 22h45 (horário do PC) depois de "depois" (ms).
function proximaHoraFixa(depois) {
  const d = new Date(depois);
  d.setHours(HORA_FIXA[0], HORA_FIXA[1], 0, 0);
  if (d.getTime() <= depois) d.setDate(d.getDate() + 1);
  return d.getTime();
}

// abriuAgora = Chrome acabou de abrir (ou a extensão foi instalada/recarregada): lê em 1 minuto e conta as 3 h dali.
async function agendar(abriuAgora) {
  const { auto = true } = await local.get('auto');
  if (!auto) {
    for (const n of ALARMES) await chrome.alarms.clear(n);
    return;
  }
  if (abriuAgora) {
    chrome.alarms.create('leitura-abrir', { delayInMinutes: 1 });
    chrome.alarms.create('leitura', { delayInMinutes: A_CADA_MIN, periodInMinutes: A_CADA_MIN });
  } else if (!(await chrome.alarms.get('leitura'))) {
    chrome.alarms.create('leitura', { delayInMinutes: A_CADA_MIN, periodInMinutes: A_CADA_MIN });
  }
  if (abriuAgora || !(await chrome.alarms.get('leitura-22h45'))) {
    chrome.alarms.create('leitura-22h45', { when: proximaHoraFixa(Date.now()) });
  }
}

async function acaoDoPopup(msg) {
  if (msg.acao === 'estado') {
    const casas = {};
    for (const casa of TODAS) {
      const kp = chave('pendentes', casa), ku = chave('ultimo', casa);
      const s = await sessao.get([kp, ku]);
      casas[casa] = { nome: CASAS[casa].nome, ultimo: s[ku] || null, pendentes: (s[kp] || []).length };
    }
    const { auto = true, ultimaLeitura = null } = await local.get(['auto', 'ultimaLeitura']);
    const alarmes = (await Promise.all(ALARMES.map((n) => chrome.alarms.get(n)))).filter(Boolean);
    const proxima = alarmes.length ? Math.min(...alarmes.map((a) => a.scheduledTime)) : null;
    const { leitura } = await sessao.get('leitura');
    return { casas, auto: { ligada: auto, proxima, ultima: ultimaLeitura, lendo: !!leitura } };
  }
  if (msg.acao === 'programa') return chamarPrograma({ tipo: 'ping' });
  if (msg.acao === 'tudo') return lerCasas(TODAS, 'botao');
  if (msg.acao === 'auto') {
    await local.set({ auto: !!msg.valor });
    await agendar(false);
    return { ok: true };
  }
  const casa = msg.casa;
  const c = CASAS[casa];
  if (!c) return { ok: false, erro: 'Casa desconhecida.' };
  if (msg.acao === 'ler') {
    const tab = await chrome.tabs.create({ url: c.abrir, active: true });
    const { fluxos = {} } = await sessao.get('fluxos');
    fluxos[tab.id] = casa === 'stake' ? 'ativas' : 'botao';
    await sessao.set({ fluxos });
    return { ok: true };
  }
  if (msg.acao === 'mais' && casa === 'stake') {
    const k = chave('ultimo', casa);
    const ultimo = (await sessao.get(k))[k];
    const m = /[?&]page=(\d+)/.exec((ultimo && ultimo.pagina) || '');
    await chrome.tabs.create({ url: c.encerradas + '?page=' + (m ? Number(m[1]) + 1 : 1), active: true });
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

chrome.runtime.onMessage.addListener((msg, sender, responder) => {
  if (sender.id !== chrome.runtime.id || !msg || typeof msg !== 'object') return false;
  const casa = TODAS.find((k) => CASAS[k].mensagem === msg.tipo);
  // Só os leitores rodando na página principal do site da casa.
  const daCasa = (k) => !!sender.tab && sender.frameId === 0 && CASAS[k].origem.test(sender.url || '');
  if (casa) {
    if (daCasa(casa)) paginaLida(casa, msg, sender.tab.id);
    return false;
  }
  if (msg.tipo === 'stake-abriu') {
    if (daCasa('stake')) stakeAbriu();
    return false;
  }
  if (msg.tipo === 'popup' && sender.url === chrome.runtime.getURL('popup.html')) {
    acaoDoPopup(msg).then(responder, () => responder({ ok: false, erro: 'Erro inesperado na extensão.' }));
    return true;
  }
  return false;
});

chrome.alarms.onAlarm.addListener((a) => {
  if (a.name === 'leitura') lerSozinha('auto');
  else if (a.name === 'leitura-abrir') lerSozinha('abrir');
  else if (a.name === 'leitura-22h45') {
    chrome.alarms.create('leitura-22h45', { when: proximaHoraFixa(Date.now() + 60000) }); // amanhã
    lerSozinha('22h45');
  } else if (a.name === 'fim-casa') {
    emFila(async () => {
      const { leitura } = await sessao.get('leitura');
      if (!leitura) return;
      await semResposta([leitura.atual], leitura.origem);
      await atualizarSelo();
      await seguir(leitura);
    });
  }
});
chrome.windows.onRemoved.addListener((id) => emFila(async () => {
  const { leitura, janelaLeitura } = await sessao.get(['leitura', 'janelaLeitura']);
  // O Lucas fechou a janela da leitura: esquece a janela e a leitura (a próxima leitura cria outra).
  if (janelaLeitura && janelaLeitura.id === id) {
    await sessao.remove(['janelaLeitura', 'leitura']);
    await chrome.alarms.clear('fim-casa');
    return;
  }
  // Fechou a última janela normal: fecha a janela da leitura também, para o Chrome poder fechar.
  if (janelaLeitura && !(await janelasNormais())) {
    if (leitura) await sessao.remove('leitura');
    await chrome.alarms.clear('fim-casa');
    await sessao.remove('janelaLeitura');
    await chrome.windows.remove(janelaLeitura.id).catch(() => {});
  }
}));
// Ao abrir o Chrome e ao instalar/atualizar a extensão: lê em 1 minuto; depois de 3 em 3 h e às 22h45.
chrome.runtime.onInstalled.addListener(() => { agendar(true); prepararJanela(); });
chrome.runtime.onStartup.addListener(() => { agendar(true); prepararJanela(); });
chrome.alarms.clear('fim-leitura'); // alarme da versão 1.5 (uma janela nova por leitura)
agendar(false);
