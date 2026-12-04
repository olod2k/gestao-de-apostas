// Leitor da 1win, parte que roda dentro da página (extensão do Gestão de Apostas).
// A página "Bet history" da 1win (1win.com/betting/bets-history) pede a lista de apostas ao servidor de esportes que a
// 1win usa (POST https://api-gateway.top-parser.com/bets/history/get-many) e o saldo ao próprio site
// (/api/USER-SERVICE-API/api-v1-balances-get-activated). Este trecho roda no mesmo "mundo" da página e fica olhando
// só as respostas que A PRÓPRIA PÁGINA recebe desses dois endereços: copia o texto e entrega ao onewin.js (a parte
// isolada da extensão), que passa ao programa do PC.
// SÓ LÊ: não faz nenhum pedido, não muda o pedido nem a resposta da página (a página recebe exatamente o que receberia).
(() => {
  'use strict';
  const HISTORICO = /^https:\/\/api-gateway\.top-parser\.com\/bets\/history\/get-many$/i;
  const SALDO = /^\/api\/USER-SERVICE-API\/api-v1-balances-get-activated$/i;
  const MAX = 3 * 1024 * 1024;
  const vale = (url) => {
    try {
      const u = new URL(String(url), location.href);
      const sem = u.origin + u.pathname;
      if (HISTORICO.test(sem)) return u.href;
      return u.origin === location.origin && SALDO.test(u.pathname) ? u.href : '';
    } catch (e) { return ''; }
  };
  const entregar = (url, corpo) => {
    if (typeof corpo !== 'string' || corpo.length > MAX) return;
    window.postMessage({ gestaoApostas: 'onewin-resposta', url, corpo }, location.origin);
  };

  // Pedidos feitos com fetch (é o que a 1win usa): copia o texto de um clone (a página continua com a resposta original).
  const fetchDaPagina = window.fetch;
  if (typeof fetchDaPagina === 'function') {
    window.fetch = function () {
      const resposta = Reflect.apply(fetchDaPagina, this, arguments);
      resposta.then((r) => {
        const u = r && r.ok ? vale(r.url || '') : '';
        if (u) r.clone().text().then((t) => entregar(u, t), () => {});
      }, () => {});
      return resposta;
    };
  }

  // Pedidos feitos com XMLHttpRequest: só escuta o fim do pedido.
  const Pedido = window.XMLHttpRequest;
  if (Pedido && Pedido.prototype) {
    const abrir = Pedido.prototype.open;
    Pedido.prototype.open = function (metodo, url) {
      const u = vale(url);
      if (u) {
        this.addEventListener('load', () => {
          if (this.status >= 200 && this.status < 300 && (this.responseType === '' || this.responseType === 'text')) entregar(u, this.responseText);
        });
      }
      return Reflect.apply(abrir, this, arguments);
    };
  }
})();
