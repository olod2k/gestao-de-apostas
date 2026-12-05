// Leitor da 1win, parte isolada (extensão do Gestão de Apostas). Roda em 1win.com num mundo separado do site. Recebe
// do onewin-pagina.js a lista de apostas e o saldo que a página recebeu e entrega ao fundo.js, que passa ao programa
// do PC.
// NÃO CLICA EM NADA: lê a lista que a página "Bet history" mostra (filtro "All", o que a página abre). A página tem
// botões de cash out; nenhum é tocado. Para apostas mais antigas, o Lucas rola a lista e o que chegar é lido também.
(() => {
  'use strict';
  const HISTORICO = /^https:\/\/api-gateway\.top-parser\.com\/bets\/history\/get-many$/i;
  const SALDO = /\/api\/USER-SERVICE-API\/api-v1-balances-get-activated$/i;
  // A leitura pedida abre com "?ler-apostas=1" (com "#ler-apostas" a 1win volta para /betting e não pede o histórico).
  const automatico = /[?&]ler-apostas(=|&|$)/.test(location.search || '') || location.hash === '#ler-apostas';
  const recebidas = [];
  let saldo = null, listas = 0, espera = null, enviou = false;

  function enviar(motivo) {
    clearTimeout(espera);
    espera = null;
    const respostas = recebidas.splice(0);
    if (!respostas.length && enviou) return;
    if (!respostas.length) motivo = 'nada';
    enviou = true;
    chrome.runtime.sendMessage({
      tipo: 'onewin-pagina',
      pagina: 'onewin:historico',
      respostas: respostas.length && saldo ? [...respostas, saldo] : respostas,
      diag: { motivo, respostas: respostas.length, listas, saldo: !!saldo, vis: document.visibilityState },
    }).catch(() => { /* extensão recarregada no meio: a próxima leitura pega de novo */ });
  }
  const esperar = (ms) => { clearTimeout(espera); espera = setTimeout(() => enviar('fim'), ms); };

  window.addEventListener('message', (ev) => {
    const d = ev.data;
    if (ev.source !== window || !d || d.gestaoApostas !== 'onewin-resposta' || typeof d.url !== 'string' || typeof d.corpo !== 'string') return;
    const url = d.url.replace(/[?#].*$/, '');
    if (SALDO.test(url) && url.startsWith(location.origin + '/')) { saldo = { url: d.url, corpo: d.corpo }; return; }
    if (!HISTORICO.test(url) || recebidas.length >= 40) return;
    recebidas.push({ url: d.url, corpo: d.corpo });
    listas++;
    esperar(3000); // junta as respostas que chegam em sequência (rolar a lista, trocar o filtro)
  });

  // Sem login na 1win neste Chrome: o histórico não chega e o topo mostra "Login"/"Registration". Avisa logo, para a
  // extensão dizer isso.
  const ENTRAR = /^(log ?in|entrar|sign ?in|registration|register|cadastr\w*)$/i;
  function semLogin() {
    if (saldo || listas) return false;
    return [...document.querySelectorAll('button, a')].some((e) => ENTRAR.test((e.textContent || '').trim()));
  }
  function olharLogin(n, seguidas = 0) {
    if (enviou || listas) return;
    const sem = semLogin();
    if (sem && seguidas >= 1) { // duas olhadas seguidas: não é só a página carregando
      enviou = true;
      clearTimeout(espera);
      chrome.runtime.sendMessage({ tipo: 'onewin-pagina', pagina: 'onewin:historico', respostas: [], semLogin: true,
        diag: { motivo: 'sem-login', respostas: 0, listas, saldo: !!saldo, vis: document.visibilityState } }).catch(() => {});
      return;
    }
    if (n < 10) setTimeout(() => olharLogin(n + 1, sem ? seguidas + 1 : 0), 2000);
  }

  if (automatico) {
    setTimeout(() => olharLogin(0), 8000);
    // Se nada chegar, avisa a extensão depois de um tempo.
    setTimeout(() => { if (!enviou && !recebidas.length) enviar('nada'); }, 40000);
  }
})();
