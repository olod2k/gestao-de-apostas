// Transações das casas, parte isolada (extensão do Gestão de Apostas, ajustes da fase 6 do docs/monitor.md).
// Só age na página que a própria extensão abriu numa leitura que o Lucas pediu (endereço com "ler-transacoes"; página
// aberta por ele não é lida aqui). Junta a lista de depósitos, saques e cassino que a página mostrou e manda ao
// fundo.js, que entrega junto com as apostas da casa ao programa do PC.
//   - Stake: lê a tabela da página de depósitos/saques e a lista do cassino que vem no HTML de "Minhas apostas → Cassino";
//   - Duel, Weiss, MyStake e Cloudbet: as respostas que a página recebe (transacoes-pagina.js);
//   - Betrebels: clica na aba "Histórico de pagamentos" da conta (é ela que pede a lista);
//   - 1win: clica no perfil e em "Transaction history" do próprio menu (a lista abre numa janela da página).
// Esses são os únicos cliques: nada de depositar, sacar, apostar ou mudar configuração. Antes de mandar, tira os campos
// de carteira, endereço e cadastro (o app usa só data, tipo, valor, moeda, situação e o ID).
(() => {
  'use strict';
  if (window.top !== window || !/ler-transacoes/.test(location.href)) return;
  const host = location.hostname;
  const recebidas = [];
  const inicio = Date.now();
  let espera = null, enviou = false, cliques = 0;

  const PESSOAL = /^(wallet|walletAddress|address|txReference|txHash|hash|email|phone|cpf|document|player|login|username|user_?name|iban|pixKey|card|cardNumber|metadata)$/i;
  function limpar(v) {
    if (Array.isArray(v)) return v.map(limpar);
    if (!v || typeof v !== 'object') return v;
    const o = {};
    for (const [k, x] of Object.entries(v)) if (!PESSOAL.test(k)) o[k] = limpar(x);
    return o;
  }
  const semDadosPessoais = (corpo) => { try { return JSON.stringify(limpar(JSON.parse(corpo))); } catch (e) { return ''; } };

  function enviar(motivo) {
    if (enviou) return;
    enviou = true;
    clearTimeout(espera);
    chrome.runtime.sendMessage({ tipo: 'transacoes', pagina: location.pathname, respostas: recebidas.splice(0),
      diag: { motivo, cliques, ms: Date.now() - inicio } }).catch(() => { /* extensão recarregada no meio */ });
  }
  const esperar = (ms) => { clearTimeout(espera); espera = setTimeout(() => enviar('fim'), ms); };

  window.addEventListener('message', (ev) => {
    const d = ev.data;
    if (ev.source !== window || !d || d.gestaoApostas !== 'transacoes-resposta' || typeof d.url !== 'string' || typeof d.corpo !== 'string') return;
    if (recebidas.length >= 20) return;
    const corpo = semDadosPessoais(d.corpo);
    if (!corpo) return;
    recebidas.push({ url: d.url, corpo });
    esperar(3000); // junta as respostas que chegam em sequência
  });

  const pausa = (ms) => new Promise((ok) => setTimeout(ok, ms));
  async function achar(seletor, ms) {
    for (let t = 0; t < ms; t += 500) {
      const e = document.querySelector(seletor);
      if (e) return e;
      await pausa(500);
    }
    return null;
  }

  // Stake: tabela de depósitos ou saques (a página monta depois de abrir).
  async function tabelaStake(tipo) {
    for (let t = 0; t < 20000; t += 1000) {
      const tab = document.querySelector('table');
      const linhas = tab ? [...tab.querySelectorAll('tbody tr')] : [];
      const vazia = /nenhum|sem (resultado|transa)|no (results|transactions)/i.test(document.body ? document.body.innerText : '');
      if (linhas.length || (t >= 5000 && vazia)) {
        await pausa(500);
        const cabecalho = tab ? [...tab.querySelectorAll('thead th')].map((e) => e.textContent.trim()) : [];
        const dados = tab ? [...tab.querySelectorAll('tbody tr')].map((tr) => [...tr.querySelectorAll('td')].map((td) => td.textContent.trim())) : [];
        recebidas.push({ url: 'dom:stake-' + tipo, cabecalho, linhas: dados.slice(0, 100) });
        return enviar('tabela');
      }
      await pausa(1000);
    }
    enviar('sem-tabela');
  }

  // Stake: lista do cassino no HTML de "Minhas apostas → Cassino" (como o leitor.js faz com as apostas esportivas).
  function cassinoStake() {
    const SELETOR = 'script[data-sveltekit-fetched]';
    const achados = new Set();
    const guardar = (n) => {
      if (!n || n.nodeType !== 1) return;
      if (n.matches && n.matches(SELETOR)) achados.add(n);
      else if (n.querySelectorAll) n.querySelectorAll(SELETOR).forEach((s) => achados.add(s));
    };
    const obs = new MutationObserver((ms) => ms.forEach((m) => m.addedNodes.forEach(guardar)));
    obs.observe(document, { childList: true, subtree: true });
    const terminar = () => {
      obs.disconnect();
      document.querySelectorAll(SELETOR).forEach((s) => achados.add(s));
      for (const s of achados) {
        if (!/\/_api\/v1\/graphql(\?|$)/.test(s.getAttribute('data-url') || '')) continue;
        try {
          const env = JSON.parse(s.textContent || '');
          let corpo = env && env.body;
          if (env && env.b64) corpo = new TextDecoder().decode(Uint8Array.from(atob(corpo), (c) => c.charCodeAt(0)));
          const user = ((JSON.parse(corpo || 'null') || {}).data || {}).user;
          if (user && Array.isArray(user.houseBetList)) recebidas.push({ url: 'ssr:stake-cassino', corpo: JSON.stringify(limpar(user.houseBetList)) });
        } catch (e) { /* script estranho: segue */ }
      }
      enviar('cassino');
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', terminar, { once: true });
    else terminar();
  }

  async function comecar() {
    if (/(^|\.)stake\.com$/.test(host)) {
      if (/\/my-bets\/casino/.test(location.pathname)) return cassinoStake();
      const tipo = /\/transactions\/withdrawals/.test(location.pathname) ? 'saques' : /\/transactions\/deposits/.test(location.pathname) ? 'depositos' : '';
      if (tipo) return tabelaStake(tipo);
      return enviar('pagina-errada');
    }
    if (/(^|\.)betrebels\.com$/.test(host)) {
      const aba = await achar('#tabbankinghistory', 20000);
      if (aba && !recebidas.length) { cliques++; aba.click(); }
    }
    if (/(^|\.)1win\.com$/.test(host)) {
      const perfil = await achar('[data-testid="sidebar-profile-button"]', 20000);
      if (perfil) {
        cliques++; perfil.click();
        const item = await achar('[data-testid="profile-transactionHistoryButton"]', 8000);
        if (item) { cliques++; item.click(); }
      }
    }
  }

  // Stake (cassino) precisa começar já no document_start; o resto espera a página existir.
  if (/(^|\.)stake\.com$/.test(host) && /\/my-bets\/casino/.test(location.pathname)) comecar();
  else if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => comecar(), { once: true });
  else comecar();
  // Nada chegou (sem login, casa fora do ar): avisa o fundo.js mesmo assim, para a leitura seguir.
  setTimeout(() => enviar(recebidas.length ? 'fim' : 'nada'), 30000);
})();
