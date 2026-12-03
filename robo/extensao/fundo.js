// Parte de fundo da extensão: recebe o que os leitores acharam nas páginas das casas (leitor.js na Stake, duel.js na
// Duel, weiss.js na Weiss) e passa ao programa do PC (native messaging "br.gestaoapostas.stake", instalado pelo robo/instalar-stake.ps1),
// que grava no app. A política da extensão (manifest.json) proíbe qualquer conexão de rede: daqui nada vai para as
// casas nem para a internet.
'use strict';
const HOST = 'br.gestaoapostas.stake';
const MAX_PENDENTES = 10;
const sessao = chrome.storage.session;

// Casas lidas pela extensão. "abrir" = página que o botão "Ler minhas apostas" abre.
const CASAS = {
  stake: {
    nome: 'Stake', origem: /^https:\/\/stake\.com\//, mensagem: 'stake-pagina',
    abrir: 'https://stake.com/pt/my-bets/sports', encerradas: 'https://stake.com/pt/my-bets/sports/settled',
    semApostas: 'Não achei apostas nesta página. Você está logado na Stake neste Chrome? Se estiver, recarregue a página (F5).',
  },
  duel: {
    nome: 'Duel', origem: /^https:\/\/duel\.com\//, mensagem: 'duel-pagina',
    abrir: 'https://duel.com/sports?bt-path=%2Fbets#ler-apostas',
    semApostas: 'Não achei a lista de apostas da Duel. Você está logado na Duel neste Chrome? Se estiver, clique de novo em "Ler minhas apostas da Duel".',
  },
  weiss: {
    nome: 'Weiss', origem: /^https:\/\/weiss\.bet\//, mensagem: 'weiss-pagina',
    abrir: 'https://weiss.bet/pt-br/sport/betHistory#ler-apostas',
    semApostas: 'Não achei a lista de apostas da Weiss. Você está logado na Weiss neste Chrome? Se estiver, clique de novo em "Ler minhas apostas da Weiss".',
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

function marcar(texto, cor) {
  chrome.action.setBadgeText({ text: texto });
  if (cor) chrome.action.setBadgeBackgroundColor({ color: cor });
}
function marcarResultado(r) {
  if (!r.ok) return marcar('!', '#c62828');
  if (r.ensaio) return marcar('?', '#f9a825');
  const n = (r.novas || 0) + (r.casadas || 0) + (r.atualizadas || 0);
  marcar(n ? String(Math.min(n, 99)) : '✓', '#2e7d32');
}

async function enviar(casa, paginas, confirmar) {
  marcar('…', '#546e7a');
  const r = await chamarPrograma({ tipo: 'apostas', casa, paginas, confirmar: !!confirmar });
  // Primeira vez: nada gravado ainda; as páginas ficam na memória até o Lucas confirmar a simulação.
  if (r.ok && r.ensaio) await sessao.set({ [chave('pendentes', casa)]: paginas.slice(-MAX_PENDENTES) });
  else if (r.ok) await sessao.remove(chave('pendentes', casa));
  marcarResultado(r);
  return r;
}

async function paginaLida(casa, msg, tabId) {
  const c = CASAS[casa];
  const pagina = { pagina: String(msg.pagina || ''), respostas: Array.isArray(msg.respostas) ? msg.respostas : [] };
  const em = Date.now();
  let r;
  if (!pagina.respostas.length) {
    r = { ok: false, semApostas: true, diag: msg.diag || null, erro: c.semApostas };
    marcarResultado(r);
  } else {
    const k = chave('pendentes', casa);
    const pendentes = (await sessao.get(k))[k] || [];
    r = await enviar(casa, [...pendentes.filter((p) => p.pagina !== pagina.pagina || casa !== 'stake'), pagina]);
  }
  await sessao.set({ [chave('ultimo', casa)]: { em, pagina: pagina.pagina, r } });

  // Stake pelo botão "Ler minhas apostas": depois das em aberto, a mesma aba vai para as encerradas.
  const { fluxo } = await sessao.get('fluxo');
  if (casa === 'stake' && fluxo && fluxo.tabId === tabId) {
    if (fluxo.passo === 'ativas' && !/\/settled/.test(pagina.pagina)) {
      await sessao.set({ fluxo: { tabId, passo: 'encerradas' } });
      chrome.tabs.update(tabId, { url: c.encerradas });
    } else await sessao.remove('fluxo');
  }
}

async function acaoDoPopup(msg) {
  if (msg.acao === 'estado') {
    const out = {};
    for (const casa of Object.keys(CASAS)) {
      const kp = chave('pendentes', casa), ku = chave('ultimo', casa);
      const s = await sessao.get([kp, ku]);
      out[casa] = { nome: CASAS[casa].nome, ultimo: s[ku] || null, pendentes: (s[kp] || []).length };
    }
    return out;
  }
  if (msg.acao === 'programa') return chamarPrograma({ tipo: 'ping' });
  const casa = msg.casa;
  const c = CASAS[casa];
  if (!c) return { ok: false, erro: 'Casa desconhecida.' };
  if (msg.acao === 'ler') {
    const tab = await chrome.tabs.create({ url: c.abrir, active: true });
    if (casa === 'stake') await sessao.set({ fluxo: { tabId: tab.id, passo: 'ativas' } });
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
    return r;
  }
  if (msg.acao === 'descartar') {
    await sessao.remove([chave('pendentes', casa), chave('ultimo', casa)]);
    marcar('', null);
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
