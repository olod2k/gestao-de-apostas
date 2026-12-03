// Leitor da Duel, parte que roda dentro da página (extensão do Gestão de Apostas, fase 5 do docs/monitor.md).
// A lista de apostas da Duel não vem no HTML (como na Stake): a página pede à BetBy, a empresa da parte de esportes,
// depois de abrir. Por isso este trecho roda no mesmo "mundo" da página, em duel.com (o site todo: da página inicial
// para Esportes o site não recarrega, então tem de estar lá desde o começo), e fica olhando as
// respostas que A PRÓPRIA PÁGINA recebe. Quando uma delas é a lista "My Bets" (…sptpub.com/api/vN/my_bets/list),
// ele copia o texto e entrega ao duel.js (a parte isolada da extensão), que passa ao programa do PC.
// SÓ LÊ: não faz nenhum pedido, não muda o pedido nem a resposta da página (a página recebe exatamente o que receberia).
(() => {
  'use strict';
  const LISTA = /^https:\/\/[a-z0-9.-]+\.sptpub\.com\/api\/v\d+\/my_bets\/list(\?|$)/;
  const MAX = 2 * 1024 * 1024;
  const entregar = (url, corpo) => {
    if (typeof corpo !== 'string' || corpo.length > MAX) return;
    window.postMessage({ gestaoApostas: 'duel-lista', url, corpo }, location.origin);
  };

  // Respostas pedidas pela página com fetch: copia o texto de um clone (a página continua com a resposta original).
  const fetchDaPagina = window.fetch;
  if (typeof fetchDaPagina === 'function') {
    window.fetch = function () {
      const resposta = Reflect.apply(fetchDaPagina, this, arguments);
      resposta.then((r) => {
        if (r && r.ok && LISTA.test(r.url || '')) r.clone().text().then((t) => entregar(r.url, t), () => {});
      }, () => {});
      return resposta;
    };
  }

  // Respostas pedidas pela página com XMLHttpRequest: só escuta o fim do pedido.
  const Pedido = window.XMLHttpRequest;
  if (Pedido && Pedido.prototype) {
    const abrir = Pedido.prototype.open;
    Pedido.prototype.open = function (metodo, url) {
      try {
        const u = new URL(String(url), location.href).href;
        if (LISTA.test(u)) {
          this.addEventListener('load', () => {
            if (this.status >= 200 && this.status < 300 && (this.responseType === '' || this.responseType === 'text')) entregar(u, this.responseText);
          });
        }
      } catch (e) { /* endereço estranho: segue sem olhar */ }
      return Reflect.apply(abrir, this, arguments);
    };
  }
})();
