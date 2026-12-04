// Leitor da Melbet, parte que roda dentro da página (extensão do Gestão de Apostas).
// A Melbet muda de endereço (espelhos); este trecho só roda no endereço que o Lucas escolheu na extensão ("Usar esta aba
// como Melbet"). A página "Histórico de apostas" (/office/history) pede a lista ao próprio site
// (…/bethistory-api/Web/GetBetInfoHistoryWithSummaryByDates) e o saldo (…/account-api/user/balance). Este trecho roda
// no mesmo "mundo" da página e fica olhando as respostas que A PRÓPRIA PÁGINA recebe desses dois endereços: copia o
// texto e entrega ao melbet.js (a parte isolada da extensão), que passa ao programa do PC.
// SÓ LÊ: não faz nenhum pedido, não muda o pedido nem a resposta da página (a página recebe exatamente o que receberia).
(() => {
  'use strict';
  const CAMINHO = /^\/(bethistory-api\/[A-Za-z0-9/]*GetBetInfo[A-Za-z0-9]*|account-api\/user\/balance)$/i;
  const MAX = 3 * 1024 * 1024;
  const daCasa = (url) => {
    try { const u = new URL(String(url), location.href); return u.origin === location.origin && CAMINHO.test(u.pathname) ? u.href : ''; } catch (e) { return ''; }
  };
  const entregar = (url, corpo) => {
    if (typeof corpo !== 'string' || corpo.length > MAX) return;
    window.postMessage({ gestaoApostas: 'melbet-resposta', url, corpo }, location.origin);
  };

  // Respostas pedidas pela página com fetch: copia o texto de um clone (a página continua com a resposta original).
  const fetchDaPagina = window.fetch;
  if (typeof fetchDaPagina === 'function') {
    window.fetch = function () {
      const resposta = Reflect.apply(fetchDaPagina, this, arguments);
      resposta.then((r) => {
        const u = r && r.ok ? daCasa(r.url || '') : '';
        if (u) r.clone().text().then((t) => entregar(u, t), () => {});
      }, () => {});
      return resposta;
    };
  }

  // Respostas pedidas pela página com XMLHttpRequest: só escuta o fim do pedido.
  const Pedido = window.XMLHttpRequest;
  if (Pedido && Pedido.prototype) {
    const abrir = Pedido.prototype.open;
    Pedido.prototype.open = function (metodo, url) {
      const u = daCasa(url);
      if (u) {
        this.addEventListener('load', () => {
          if (this.status >= 200 && this.status < 300 && (this.responseType === '' || this.responseType === 'text')) entregar(u, this.responseText);
        });
      }
      return Reflect.apply(abrir, this, arguments);
    };
  }
})();
