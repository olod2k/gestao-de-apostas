// Leitor da Duel, parte isolada (extensão do Gestão de Apostas, fase 5 do docs/monitor.md).
// Roda em duel.com (o site todo; a lista só aparece em Esportes) num mundo separado do site. Recebe do duel-pagina.js as listas "My Bets" que a página
// recebeu e entrega ao fundo.js, que passa ao programa do PC.
// Quando a leitura começa pelo botão da extensão (endereço com #ler-apostas), a página abre a lista "Open" (só as em
// aberto); para vir também as encerradas, este leitor clica UMA vez no filtro "All" da própria lista de apostas.
// É o único clique, e só nesse filtro: nada de apostar, sacar ou mudar configuração.
(() => {
  'use strict';
  const LISTA = /^https:\/\/[a-z0-9.-]+\.sptpub\.com\/api\/v\d+\/my_bets\/list(\?|$)/;
  const automatico = location.hash === '#ler-apostas';
  const recebidas = [];
  let total = 0, filtroTodas = false, clicouTodas = false, espera = null, enviou = false;

  // Sobe a partir do elemento até achar a barra de filtros. Na página de verdade o texto "All" fica alguns níveis
  // abaixo da barra (no teste de 2/dez/2026, três), então não dá para olhar um nível fixo.
  function naBarra(e, teste) {
    let a = e.parentElement;
    for (let i = 0; i < 6 && a; i++, a = a.parentElement) {
      const t = a.textContent || '';
      if (t.length > 300) return false; // já é a lista inteira, não a barra
      if (teste(t)) return true;
    }
    return false;
  }
  const BARRA = (t) => /Open|Aberto|Abertas/.test(t) && /Won|Ganh/.test(t) && /Lost|Perd/.test(t);

  // Filtro "All" da lista de apostas da BetBy (fica dentro de um shadow root aberto, em #betby).
  const NOMES_TODAS = new Set(['All', 'Todas', 'Todos', 'Tudo']);
  function acharTodas() {
    const raiz = document.getElementById('betby');
    if (!raiz) return null;
    const sombras = [...raiz.querySelectorAll('*')].filter((e) => e.shadowRoot).map((e) => e.shadowRoot);
    for (const s of sombras) {
      for (const e of s.querySelectorAll('*')) {
        if (e.children.length || !NOMES_TODAS.has((e.textContent || '').trim())) continue;
        // Confere que é a barra de filtros da lista: os vizinhos dizem Open/Won/Lost (ou Em aberto/Ganhas/Perdidas).
        if (naBarra(e, BARRA)) return e;
      }
    }
    return null;
  }

  // Saldo do topo da página (a carteira; a Duel mostra em USDT, com o ícone verde do Tether). Só lê o número.
  function saldo() {
    try {
      const e = document.querySelector('button [data-testid="currency-amount"]');
      if (!e) return null;
      const valor = Number(String(e.textContent || '').replace(/[^\d.,]/g, '').replace(/,/g, ''));
      if (!Number.isFinite(valor) || !/\d/.test(e.textContent || '')) return null;
      const caixa = e.parentElement && e.parentElement.parentElement;
      const tinta = caixa && caixa.querySelector('svg path');
      const cor = tinta ? getComputedStyle(tinta).fill : '';
      return { valor, moeda: /80,\s*175,\s*149/.test(cor) ? 'USDT' : '' };
    } catch (x) { return null; }
  }

  function enviar(motivo) {
    clearTimeout(espera);
    espera = null;
    const respostas = recebidas.splice(0);
    if (!respostas.length && enviou) return;
    enviou = true;
    chrome.runtime.sendMessage({
      tipo: 'duel-pagina',
      pagina: 'duel:' + (filtroTodas ? 'todas' : 'abertas'),
      respostas,
      saldo: respostas.length ? saldo() : null,
      diag: { motivo, respostas: respostas.length, total, filtroTodas, clicouTodas, vis: document.visibilityState },
    }).catch(() => { /* extensão recarregada no meio: a próxima leitura pega de novo */ });
  }
  const esperar = (ms) => { clearTimeout(espera); espera = setTimeout(() => enviar('fim'), ms); };

  window.addEventListener('message', (ev) => {
    const d = ev.data;
    if (ev.source !== window || !d || d.gestaoApostas !== 'duel-lista' || typeof d.url !== 'string' || typeof d.corpo !== 'string') return;
    if (!LISTA.test(d.url) || recebidas.length >= 40) return;
    recebidas.push({ url: d.url, corpo: d.corpo });
    if (!/[?&]status=[a-z]/i.test(d.url)) {
      filtroTodas = true;
      try { total = Math.max(total, Number(JSON.parse(d.corpo).count) || 0); } catch (e) { /* corpo estranho: o programa do PC conta */ }
    }
    if (automatico && !filtroTodas && !clicouTodas) { tentarTodas(0); return; }
    esperar(2500); // junta as respostas que chegam em sequência (rolar a lista carrega mais 15)
  });

  // Primeira lista ("Open"): pede a lista completa no filtro "All". O filtro pode aparecer um pouco depois da resposta.
  function tentarTodas(n) {
    if (clicouTodas || filtroTodas) return;
    const todas = acharTodas();
    if (todas) { clicouTodas = true; todas.click(); esperar(8000); return; }
    if (n < 40) { esperar(12000); setTimeout(() => tentarTodas(n + 1), 500); } // a lista pode demorar a aparecer
  }

  // Sem login na Duel neste Chrome: a lista mostra "Log in to see your bets". Avisa logo, para a extensão dizer isso.
  const SEM_LOGIN = /Log ?in to see your bets|Fa[çc]a login para ver|Entre para ver suas apostas/i;
  function semLogin() {
    const raiz = document.getElementById('betby');
    if (!raiz) return false;
    return [...raiz.querySelectorAll('*')].some((e) => e.shadowRoot && SEM_LOGIN.test(e.shadowRoot.textContent || ''));
  }
  function olharLogin(n, seguidas = 0) {
    if (enviou || recebidas.length || filtroTodas) return;
    const sem = semLogin();
    if (sem && seguidas >= 1) { // duas olhadas seguidas: não é só a página carregando
      enviou = true;
      clearTimeout(espera);
      chrome.runtime.sendMessage({ tipo: 'duel-pagina', pagina: 'duel:abertas', respostas: [], semLogin: true,
        diag: { motivo: 'sem-login', respostas: 0, total, filtroTodas, clicouTodas, vis: document.visibilityState } }).catch(() => {});
      return;
    }
    if (n < 10) setTimeout(() => olharLogin(n + 1, sem ? seguidas + 1 : 0), 2000);
  }

  if (automatico) {
    setTimeout(() => olharLogin(0), 4000);
    // Se nada chegar, avisa a extensão depois de um tempo.
    setTimeout(() => { if (!enviou && !recebidas.length) enviar('nada'); }, 40000);
  }
})();
