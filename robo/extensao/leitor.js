// Leitor da Stake (extensão do Gestão de Apostas, fase 4 do docs/monitor.md).
// Roda só nas páginas "Minhas apostas → Esportes" da stake.com, num mundo separado do site (o site não vê a extensão).
// SÓ LÊ: não faz nenhum pedido à Stake, não clica, não preenche nada e não muda a página.
// O site já monta essa página no servidor e deixa no HTML o que buscou (<script type="application/json"
// data-sveltekit-fetched>). Este leitor copia dali só as listas de apostas esportivas (e o saldo, se vier) e entrega
// ao fundo.js, que passa ao programa do PC.
(() => {
  'use strict';
  const LISTAS = ['sportBetList', 'activeSportBets', 'activeSwishBetList', 'activeSportsbookXMultiBetList', 'activeRacingBets'];
  const SELETOR = 'script[data-sveltekit-fetched]';
  const achados = new Set();

  // O site apaga esses <script> depois de usar; por isso eles são guardados assim que aparecem.
  const guardar = (n) => {
    if (!n || n.nodeType !== 1) return;
    if (n.matches && n.matches(SELETOR)) achados.add(n);
    else if (n.querySelectorAll) n.querySelectorAll(SELETOR).forEach((s) => achados.add(s));
  };
  const observador = new MutationObserver((mudancas) => {
    for (const m of mudancas) m.addedNodes.forEach(guardar);
  });
  observador.observe(document, { childList: true, subtree: true });

  function corpoDe(env) {
    if (!env || typeof env.body !== 'string') return null;
    if (!env.b64) return env.body;
    const bin = atob(env.body);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder().decode(bytes);
  }

  function extrair() {
    const respostas = [];
    const diag = { scripts: achados.size, graphql: 0, comUsuario: 0, campos: [] };
    for (const s of achados) {
      const url = s.getAttribute('data-url') || '';
      if (!/\/_api\/v1\/graphql(\?|$)/.test(url)) continue;
      diag.graphql++;
      let user = null;
      try {
        const env = JSON.parse(s.textContent || '');
        if (env && env.status === 200) user = ((JSON.parse(corpoDe(env) || 'null') || {}).data || {}).user || null;
      } catch (e) { continue; }
      if (!user || typeof user !== 'object') continue;
      diag.comUsuario++;
      Object.keys(user).forEach((k) => { if (!diag.campos.includes(k) && diag.campos.length < 30) diag.campos.push(k); });
      const r = {};
      for (const k of LISTAS) if (Array.isArray(user[k])) r[k] = user[k];
      if (Array.isArray(user.balances)) r.balances = user.balances;
      if (Object.keys(r).length) respostas.push(r);
    }
    return { respostas, diag };
  }

  function terminar() {
    observador.disconnect();
    document.querySelectorAll(SELETOR).forEach((s) => achados.add(s));
    const { respostas, diag } = extrair();
    const pagina = new URLSearchParams(location.search).get('page');
    chrome.runtime.sendMessage({
      tipo: 'stake-pagina',
      pagina: location.pathname + (pagina && /^\d+$/.test(pagina) ? '?page=' + pagina : ''),
      respostas,
      diag,
    }).catch(() => { /* extensão recarregada no meio: a próxima página lê de novo */ });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', terminar, { once: true });
  else terminar();
})();
