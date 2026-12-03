// Leitor da Weiss e da Betrebels, parte que roda dentro da página (extensão do Gestão de Apostas, fase 5 do docs/monitor.md).
// A parte de esportes das duas casas é da Altenar, que a página carrega e que pede o histórico de apostas a
// …biahosted.com depois de abrir. Este trecho roda no mesmo "mundo" da página, em weiss.bet e betrebels.com, e fica olhando as
// respostas que A PRÓPRIA PÁGINA recebe: a lista "Minhas apostas" (widgetBetHistory), o detalhe de uma aposta aberta
// na lista (WidgetGetBetDetails) e o menu de esportes (nomes dos esportes e campeonatos). Copia o texto e entrega ao
// weiss.js (a parte isolada da extensão), que passa ao programa do PC.
// SÓ LÊ: não faz nenhum pedido, não muda o pedido nem a resposta da página (a página recebe exatamente o que receberia).
(() => {
  'use strict';
  const RESPOSTA = /^https:\/\/[a-z0-9-]+\.biahosted\.com\/api\/(WidgetReports\/(widgetBetHistory|WidgetGetBetDetails)|widget\/(GetClickableSportMenu|GetTopSportMenu))(\?|$)/i;
  const MAX = 3 * 1024 * 1024;
  const entregar = (url, corpo) => {
    if (typeof corpo !== 'string' || corpo.length > MAX) return;
    window.postMessage({ gestaoApostas: 'weiss-resposta', url, corpo }, location.origin);
  };

  // Respostas pedidas pela página com fetch: copia o texto de um clone (a página continua com a resposta original).
  const fetchDaPagina = window.fetch;
  if (typeof fetchDaPagina === 'function') {
    window.fetch = function () {
      const resposta = Reflect.apply(fetchDaPagina, this, arguments);
      resposta.then((r) => {
        if (r && r.ok && RESPOSTA.test(r.url || '')) r.clone().text().then((t) => entregar(r.url, t), () => {});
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
        if (RESPOSTA.test(u)) {
          this.addEventListener('load', () => {
            if (this.status >= 200 && this.status < 300 && (this.responseType === '' || this.responseType === 'text')) entregar(u, this.responseText);
          });
        }
      } catch (e) { /* endereço estranho: segue sem olhar */ }
      return Reflect.apply(abrir, this, arguments);
    };
  }
})();
