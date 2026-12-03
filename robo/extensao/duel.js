// Leitor da Duel, parte isolada (extensão do Gestão de Apostas, fase 5 do docs/monitor.md).
// Roda em duel.com/sports num mundo separado do site. Recebe do duel-pagina.js as listas "My Bets" que a página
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

  // Filtro "All" da lista de apostas da BetBy (fica dentro de um shadow root aberto, em #betby).
  const NOMES_TODAS = new Set(['All', 'Todas', 'Todos', 'Tudo']);
  function acharTodas() {
    const raiz = document.getElementById('betby');
    if (!raiz) return null;
    const sombras = [...raiz.querySelectorAll('*')].filter((e) => e.shadowRoot).map((e) => e.shadowRoot);
    for (const s of sombras) {
      for (const e of s.querySelectorAll('*')) {
        if (e.children.length || !NOMES_TODAS.has((e.textContent || '').trim())) continue;
        // Confere que é a barra de filtros da lista: os irmãos dizem Open/Won/Lost (ou Em aberto/Ganhas/Perdidas).
        const barra = e.parentElement && e.parentElement.parentElement;
        const t = (barra && barra.textContent) || '';
        if (/Open|Aberto|Abertas/.test(t) && /Won|Ganh/.test(t) && /Lost|Perd/.test(t)) return e;
      }
    }
    return null;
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
      diag: { motivo, respostas: respostas.length, total, filtroTodas, clicouTodas },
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
    if (n < 16) { esperar(9000); setTimeout(() => tentarTodas(n + 1), 500); }
  }

  // Pelo botão: se nada chegar (sem login na Duel neste Chrome), avisa a extensão depois de um tempo.
  if (automatico) setTimeout(() => { if (!enviou && !recebidas.length) enviar('nada'); }, 25000);
})();
