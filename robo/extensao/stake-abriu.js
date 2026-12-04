// Vigia da Stake (extensão do Gestão de Apostas). Roda nas páginas da stake.com, num mundo separado do site (o site não
// vê a extensão). SÓ OLHA O ENDEREÇO DA ABA: não lê a página, não clica, não faz pedido nenhum e não muda nada.
// Quando o Lucas abre "Minhas apostas → Esportes" pelo menu do site, a página não recarrega e o HTML não traz as
// apostas (o leitor.js só lê páginas carregadas inteiras). Este vigia percebe a troca de endereço e avisa o fundo.js,
// que recarrega a aba uma vez (como um F5): a página volta inteira, com as apostas, e o leitor.js lê.
(() => {
  'use strict';
  const MINHAS = /\/my-bets\/sports(\/|$)/;
  let antes = location.pathname; // página carregada inteira já em Minhas apostas: quem lê é o leitor.js
  function olhar() {
    const agora = location.pathname;
    if (agora === antes) return;
    antes = agora;
    if (MINHAS.test(agora)) chrome.runtime.sendMessage({ tipo: 'stake-abriu', caminho: agora }).catch(() => { /* extensão recarregada */ });
  }
  if (window.navigation && typeof window.navigation.addEventListener === 'function') window.navigation.addEventListener('currententrychange', olhar);
  window.addEventListener('popstate', olhar);
  setInterval(olhar, 1500);
})();
