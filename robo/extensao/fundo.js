// Parte de fundo da extensão: recebe o que o leitor.js achou na página da Stake e passa ao programa do PC
// (native messaging "br.gestaoapostas.stake", instalado pelo robo/instalar-stake.ps1), que grava no app.
// A política da extensão (manifest.json) proíbe qualquer conexão de rede: daqui nada vai para a Stake nem para a internet.
'use strict';
const HOST = 'br.gestaoapostas.stake';
const SITE = 'https://stake.com';
const ATIVAS = SITE + '/pt/my-bets/sports';
const ENCERRADAS = SITE + '/pt/my-bets/sports/settled';
const MAX_PENDENTES = 10;
const sessao = chrome.storage.session;

function semPrograma(e) {
  const m = String((e && e.message) || e || '');
  if (/not found|não encontrado|forbidden|not allowed/i.test(m)) return 'O programa do PC não está instalado (ou é de outra versão): rode o instalador da Stake (instalar-stake.ps1).';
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

async function enviar(paginas, confirmar) {
  marcar('…', '#546e7a');
  const r = await chamarPrograma({ tipo: 'apostas', paginas, confirmar: !!confirmar });
  // Primeira vez: nada gravado ainda; as páginas ficam na memória até o Lucas confirmar a simulação.
  if (r.ok && r.ensaio) await sessao.set({ pendentes: paginas.slice(-MAX_PENDENTES) });
  else if (r.ok) await sessao.remove('pendentes');
  marcarResultado(r);
  return r;
}

async function paginaLida(msg, tabId) {
  const pagina = { pagina: String(msg.pagina || ''), respostas: Array.isArray(msg.respostas) ? msg.respostas : [] };
  const em = Date.now();
  let r;
  if (!pagina.respostas.length) {
    r = { ok: false, semApostas: true, diag: msg.diag || null,
      erro: 'Não achei apostas nesta página. Você está logado na Stake neste Chrome? Se estiver, recarregue a página (F5).' };
    marcarResultado(r);
  } else {
    const { pendentes = [] } = await sessao.get('pendentes');
    r = await enviar([...pendentes.filter((p) => p.pagina !== pagina.pagina), pagina]);
  }
  await sessao.set({ ultimo: { em, pagina: pagina.pagina, r } });

  // Botão "Ler minhas apostas": depois das em aberto, a mesma aba vai para as encerradas.
  const { fluxo } = await sessao.get('fluxo');
  if (fluxo && fluxo.tabId === tabId) {
    if (fluxo.passo === 'ativas' && !/\/settled/.test(pagina.pagina)) {
      await sessao.set({ fluxo: { tabId, passo: 'encerradas' } });
      chrome.tabs.update(tabId, { url: ENCERRADAS });
    } else await sessao.remove('fluxo');
  }
}

async function acaoDoPopup(msg) {
  if (msg.acao === 'estado') {
    const { ultimo = null, pendentes = [] } = await sessao.get(['ultimo', 'pendentes']);
    return { ultimo, pendentes: pendentes.length };
  }
  if (msg.acao === 'programa') return chamarPrograma({ tipo: 'ping' });
  if (msg.acao === 'ler') {
    const tab = await chrome.tabs.create({ url: ATIVAS, active: true });
    await sessao.set({ fluxo: { tabId: tab.id, passo: 'ativas' } });
    return { ok: true };
  }
  if (msg.acao === 'mais') {
    const { ultimo } = await sessao.get('ultimo');
    const m = /[?&]page=(\d+)/.exec((ultimo && ultimo.pagina) || '');
    await chrome.tabs.create({ url: ENCERRADAS + '?page=' + (m ? Number(m[1]) + 1 : 1), active: true });
    return { ok: true };
  }
  if (msg.acao === 'gravar') {
    const { pendentes = [], ultimo = null } = await sessao.get(['pendentes', 'ultimo']);
    if (!pendentes.length) return { ok: false, erro: 'Nada para gravar: abra Minhas apostas na Stake de novo.' };
    const r = await enviar(pendentes, true);
    await sessao.set({ ultimo: { em: Date.now(), pagina: (ultimo && ultimo.pagina) || '', r } });
    return r;
  }
  if (msg.acao === 'descartar') {
    await sessao.remove(['pendentes', 'ultimo']);
    marcar('', null);
    return { ok: true };
  }
  return { ok: false, erro: 'Ação desconhecida.' };
}

chrome.runtime.onMessage.addListener((msg, sender, responder) => {
  if (sender.id !== chrome.runtime.id || !msg || typeof msg !== 'object') return false;
  if (msg.tipo === 'stake-pagina') {
    // Só o leitor rodando na página principal da stake.com.
    if (!sender.tab || sender.frameId !== 0 || !/^https:\/\/stake\.com\//.test(sender.url || '')) return false;
    paginaLida(msg, sender.tab.id);
    return false;
  }
  if (msg.tipo === 'popup' && sender.url === chrome.runtime.getURL('popup.html')) {
    acaoDoPopup(msg).then(responder, () => responder({ ok: false, erro: 'Erro inesperado na extensão.' }));
    return true;
  }
  return false;
});
