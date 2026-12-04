// "Aprendizado" de casa nova (Marathonbet; a MyStake passou por aqui até ganhar leitor), parte que roda dentro da página (extensão do Gestão de Apostas).
// Enquanto o leitor da casa não existe, a extensão guarda no PC do Lucas (arquivo local, nada vai para o app nem para a
// internet) as respostas que a página de apostas recebe, para o leitor ser escrito a partir delas.
// Este trecho roda no mesmo "mundo" da página e só olha as respostas em JSON que A PRÓPRIA PÁGINA recebe de endereços
// que parecem de apostas, histórico ou saldo. Copia o texto e entrega ao aprender.js (parte isolada).
// SÓ LÊ: não faz nenhum pedido, não muda o pedido nem a resposta da página (a página recebe exatamente o que receberia).
(() => {
  'use strict';
  const PARECE = /bet|histor|coupon|ticket|wager|slip|balance|wallet|account|my|apost|user|player|stake/i;
  const NAO = /\.(js|css|png|jpe?g|gif|svg|webp|woff2?|ttf|ico|mp4|webm)(\?|$)|google-analytics|googletagmanager|doubleclick|facebook|hotjar|sentry|clarity|translations?|i18n|locale/i;
  const MAX = 1024 * 1024;
  const vale = (url) => { const u = String(url || ''); return /^https:\/\//.test(u) && PARECE.test(u.split('?')[0]) && !NAO.test(u); };
  const entregar = (url, corpo) => {
    if (typeof corpo !== 'string' || corpo.length > MAX || !/^\s*[[{]/.test(corpo)) return; // só JSON
    window.postMessage({ gestaoApostas: 'aprender-resposta', url, corpo }, location.origin);
  };

  // Respostas pedidas pela página com fetch: copia o texto de um clone (a página continua com a resposta original).
  const fetchDaPagina = window.fetch;
  if (typeof fetchDaPagina === 'function') {
    window.fetch = function () {
      const resposta = Reflect.apply(fetchDaPagina, this, arguments);
      resposta.then((r) => {
        if (r && r.ok && vale(r.url)) r.clone().text().then((t) => entregar(r.url, t), () => {});
      }, () => {});
      return resposta;
    };
  }

  // Respostas pedidas pela página com XMLHttpRequest: só escuta o fim do pedido.
  const Pedido = window.XMLHttpRequest;
  if (Pedido && Pedido.prototype) {
    const abrir = Pedido.prototype.open;
    Pedido.prototype.open = function (metodo, url) {
      let u = '';
      try { u = new URL(String(url), location.href).href; } catch (e) { /* endereço estranho: segue sem olhar */ }
      if (vale(u)) {
        this.addEventListener('load', () => {
          if (this.status >= 200 && this.status < 300 && (this.responseType === '' || this.responseType === 'text')) entregar(u, this.responseText);
        });
      }
      return Reflect.apply(abrir, this, arguments);
    };
  }
})();
