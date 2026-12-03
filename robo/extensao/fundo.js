// Parte de fundo da extensão: recebe o que os leitores acharam nas páginas das casas (leitor.js na Stake, duel.js na
// Duel, weiss.js na Weiss) e passa ao programa do PC (native messaging "br.gestaoapostas.stake", instalado pelo
// robo/instalar-stake.ps1), que grava no app. A política da extensão (manifest.json) proíbe qualquer conexão de rede:
// daqui nada vai para as casas nem para a internet.
//
// Leitura automática: a cada 30 minutos (e 1 minuto depois de o Chrome abrir), enquanto o Chrome estiver aberto, abre
// as páginas de apostas das casas numa janela minimizada, espera os leitores mandarem o que a página recebeu e fecha a
// janela. É o próprio Chrome do Lucas, com o login dele, abrindo a página como ele abriria: nenhum robô, nenhum
// disfarce. Na primeira vez de cada casa nada é gravado (simulação); ele confirma no botão da extensão.
'use strict';
const HOST = 'br.gestaoapostas.stake';
const MAX_PENDENTES = 10;
const A_CADA_MIN = 30;   // leitura automática
const LIMITE_MIN = 3;    // tempo máximo de uma leitura automática; depois disso a janela fecha
const sessao = chrome.storage.session;
const local = chrome.storage.local;

// Casas lidas pela extensão. "abrir" = página que o botão (ou a leitura automática) abre.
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
};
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
  const nomes = Object.keys(CASAS).flatMap((c) => [chave('pendentes', c), chave('ultimo', c)]);
  const s = await sessao.get(nomes);
  const casas = Object.keys(CASAS);
  const r = casas.map((c) => (s[chave('ultimo', c)] || {}).r).filter(Boolean);
  let texto = '', cor = '#2e7d32';
  if (casas.some((c) => (s[chave('pendentes', c)] || []).length)) { texto = '?'; cor = '#f9a825'; }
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

async function paginaLida(casa, msg, tabId) {
  const c = CASAS[casa];
  const pagina = { pagina: String(msg.pagina || ''), respostas: Array.isArray(msg.respostas) ? msg.respostas : [] };
  const em = Date.now();
  const { leitura } = await sessao.get('leitura');
  const auto = !!(leitura && leitura.abas && leitura.abas[tabId]);
  let r;
  if (msg.semLogin) r = { ok: false, semLogin: true, diag: msg.diag || null, erro: c.semLogin || c.semApostas };
  else if (!pagina.respostas.length) r = { ok: false, semApostas: true, diag: msg.diag || null, erro: c.semApostas };
  else {
    const k = chave('pendentes', casa);
    const pendentes = (await sessao.get(k))[k] || [];
    r = await enviar(casa, [...pendentes.filter((p) => p.pagina !== pagina.pagina || casa !== 'stake'), pagina]);
  }
  await sessao.set({ [chave('ultimo', casa)]: { em, pagina: pagina.pagina, r, auto } });
  await atualizarSelo();

  // Stake: depois das em aberto, a mesma aba vai para as encerradas (pelo botão ou na leitura automática).
  const { fluxos = {} } = await sessao.get('fluxos');
  if (casa === 'stake' && fluxos[tabId]) {
    if (fluxos[tabId] === 'ativas' && !/\/settled/.test(pagina.pagina) && !r.semApostas && !r.semLogin) {
      fluxos[tabId] = 'encerradas';
      await sessao.set({ fluxos });
      chrome.tabs.update(tabId, { url: c.encerradas }).catch(() => {});
      return;
    }
    delete fluxos[tabId];
    await sessao.set({ fluxos });
  }
  if (auto) await emFila(() => terminouAba(tabId));
}

// As casas respondem quase juntas: as mudanças na leitura automática passam uma de cada vez.
let fila = Promise.resolve();
const emFila = (fn) => (fila = fila.then(fn, fn));

async function terminouAba(tabId) {
  const { leitura } = await sessao.get('leitura');
  if (!leitura || !leitura.abas[tabId]) return;
  delete leitura.abas[tabId];
  if (Object.keys(leitura.abas).length) {
    await sessao.set({ leitura });
    chrome.tabs.remove(Number(tabId)).catch(() => {});
    return;
  }
  await fecharLeitura(leitura);
}

// Fim da leitura automática: fecha a janela; casa que não respondeu fica com o aviso.
async function fecharLeitura(leitura) {
  await sessao.remove('leitura');
  await chrome.alarms.clear('fim-leitura');
  const em = Date.now();
  for (const casa of Object.values(leitura.abas || {})) {
    await sessao.set({ [chave('ultimo', casa)]: { em, pagina: '', auto: true,
      r: { ok: false, erro: `A página da ${CASAS[casa].nome} não respondeu a tempo. Se você não está logado na ${CASAS[casa].nome} neste Chrome, entre uma vez (ela lembra); senão, a próxima leitura tenta de novo.` } } });
  }
  await local.set({ ultimaLeitura: em });
  await atualizarSelo();
  chrome.windows.remove(leitura.janela).catch(() => {});
}

// No Windows a janela nasce normal mesmo pedindo minimizada, e minimizar logo em seguida se perde enquanto ela abre:
// confere por alguns segundos e minimiza de novo.
async function minimizar(id) {
  for (let i = 0; i < 5; i++) {
    await new Promise((ok) => setTimeout(ok, 600));
    const w = await chrome.windows.get(id).catch(() => null);
    if (!w) return;
    if (w.state !== 'minimized') await chrome.windows.update(id, { state: 'minimized' }).catch(() => {});
  }
}

// Abre as casas numa janela minimizada (sem tirar o Lucas do que ele está fazendo).
async function lerTudo(origem) {
  const { leitura } = await sessao.get('leitura');
  if (leitura) {
    if (Date.now() - leitura.inicio < LIMITE_MIN * 60000) return { ok: false, erro: 'Já estou lendo as casas: espere um minuto.' };
    await emFila(() => fecharLeitura(leitura));
  }
  const casas = Object.keys(CASAS);
  const janela = await chrome.windows.create({ url: casas.map((c) => CASAS[c].abrir), focused: false, state: 'minimized' });
  minimizar(janela.id);
  const abas = {};
  const { fluxos = {} } = await sessao.get('fluxos');
  (janela.tabs || []).forEach((t, i) => {
    abas[t.id] = casas[i];
    if (casas[i] === 'stake') fluxos[t.id] = 'ativas';
  });
  await sessao.set({ leitura: { janela: janela.id, abas, inicio: Date.now(), origem }, fluxos });
  chrome.alarms.create('fim-leitura', { delayInMinutes: LIMITE_MIN });
  return { ok: true };
}

async function agendar(reiniciar) {
  const { auto = true } = await local.get('auto');
  if (!auto) return chrome.alarms.clear('leitura');
  const a = await chrome.alarms.get('leitura');
  if (!a || reiniciar) chrome.alarms.create('leitura', { delayInMinutes: 1, periodInMinutes: A_CADA_MIN });
}

async function acaoDoPopup(msg) {
  if (msg.acao === 'estado') {
    const casas = {};
    for (const casa of Object.keys(CASAS)) {
      const kp = chave('pendentes', casa), ku = chave('ultimo', casa);
      const s = await sessao.get([kp, ku]);
      casas[casa] = { nome: CASAS[casa].nome, ultimo: s[ku] || null, pendentes: (s[kp] || []).length };
    }
    const { auto = true, ultimaLeitura = null } = await local.get(['auto', 'ultimaLeitura']);
    const alarme = await chrome.alarms.get('leitura');
    const { leitura } = await sessao.get('leitura');
    return { casas, auto: { ligada: auto, proxima: alarme ? alarme.scheduledTime : null, ultima: ultimaLeitura, lendo: !!leitura } };
  }
  if (msg.acao === 'programa') return chamarPrograma({ tipo: 'ping' });
  if (msg.acao === 'tudo') return lerTudo('botao');
  if (msg.acao === 'auto') {
    await local.set({ auto: !!msg.valor });
    await agendar(true);
    return { ok: true };
  }
  const casa = msg.casa;
  const c = CASAS[casa];
  if (!c) return { ok: false, erro: 'Casa desconhecida.' };
  if (msg.acao === 'ler') {
    const tab = await chrome.tabs.create({ url: c.abrir, active: true });
    if (casa === 'stake') {
      const { fluxos = {} } = await sessao.get('fluxos');
      fluxos[tab.id] = 'ativas';
      await sessao.set({ fluxos });
    }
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
    await sessao.set({ [ku]: { em: Date.now(), pagina: (s[ku] && s[ku].pagina) || '', r } });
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
  const casa = Object.keys(CASAS).find((k) => CASAS[k].mensagem === msg.tipo);
  if (casa) {
    // Só o leitor rodando na página principal do site da casa.
    if (!sender.tab || sender.frameId !== 0 || !CASAS[casa].origem.test(sender.url || '')) return false;
    paginaLida(casa, msg, sender.tab.id);
    return false;
  }
  if (msg.tipo === 'popup' && sender.url === chrome.runtime.getURL('popup.html')) {
    acaoDoPopup(msg).then(responder, () => responder({ ok: false, erro: 'Erro inesperado na extensão.' }));
    return true;
  }
  return false;
});

chrome.alarms.onAlarm.addListener((a) => {
  if (a.name === 'leitura') lerTudo('auto');
  else if (a.name === 'fim-leitura') emFila(async () => { const { leitura } = await sessao.get('leitura'); if (leitura) await fecharLeitura(leitura); });
});
// O Lucas fechou a janela da leitura automática: esquece a leitura.
chrome.windows.onRemoved.addListener((id) => emFila(async () => {
  const { leitura } = await sessao.get('leitura');
  if (leitura && leitura.janela === id) { await sessao.remove('leitura'); await chrome.alarms.clear('fim-leitura'); }
}));
// Ao instalar/atualizar e ao abrir o Chrome: primeira leitura em 1 minuto, depois a cada 30.
chrome.runtime.onInstalled.addListener(() => agendar(true));
chrome.runtime.onStartup.addListener(() => agendar(true));
agendar(false);
