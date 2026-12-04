// Leitor da MyStake, parte que roda dentro da página (extensão do Gestão de Apostas).
// A parte de esportes da MyStake fica num quadro do próprio site (mystake.com/sportsbookv4/index.html). Em "My Bets" o
// quadro pede a lista de apostas ao site (POST /api/game/p/messagetosport com o pedido "gethistory"). Este trecho roda
// no mesmo "mundo" da página, em todos os quadros da mystake.com, e fica olhando só as respostas desse pedido: copia o
// texto e entrega à janela principal do site, onde o mystake.js (a parte isolada da extensão) passa ao programa do PC.
// SÓ LÊ: não faz nenhum pedido, não muda o pedido nem a resposta da página (a página recebe exatamente o que receberia).
(() => {
  'use strict';
  const CAMINHO = /^\/api\/game\/p\/messagetosport$/i;
  const PEDIDO = /"name"\s*:\s*"gethistory"/i;
  const MAX = 3 * 1024 * 1024;
  const daCasa = (url) => {
    try { const u = new URL(String(url), location.href); return u.origin === location.origin && CAMINHO.test(u.pathname) ? u.href : ''; } catch (e) { return ''; }
  };
  const ehHistorico = (corpo) => typeof corpo === 'string' && PEDIDO.test(corpo);
  // A janela principal (o quadro é do mesmo site): só ela fala com a extensão.
  const entregar = (url, corpo) => {
    if (typeof corpo !== 'string' || corpo.length > MAX) return;
    try { window.top.postMessage({ gestaoApostas: 'mystake-resposta', url, corpo }, location.origin); } catch (e) { /* janela de outro site */ }
  };

  // Pedidos feitos com fetch: copia o texto de um clone (a página continua com a resposta original).
  const fetchDaPagina = window.fetch;
  if (typeof fetchDaPagina === 'function') {
    window.fetch = function (recurso, opcoes) {
      const resposta = Reflect.apply(fetchDaPagina, this, arguments);
      const corpo = opcoes && opcoes.body;
      if (ehHistorico(corpo)) {
        resposta.then((r) => {
          const u = r && r.ok ? daCasa(r.url || (recurso && recurso.url) || recurso) : '';
          if (u) r.clone().text().then((t) => entregar(u, t), () => {});
        }, () => {});
      }
      return resposta;
    };
  }

  // Pedidos feitos com XMLHttpRequest (é o que a MyStake usa): guarda o endereço na abertura e, se o corpo for o
  // "gethistory", só escuta o fim do pedido.
  const Pedido = window.XMLHttpRequest;
  if (Pedido && Pedido.prototype) {
    const abrir = Pedido.prototype.open;
    const enviar = Pedido.prototype.send;
    const enderecos = new WeakMap();
    Pedido.prototype.open = function (metodo, url) {
      const u = daCasa(url);
      if (u) enderecos.set(this, u); else enderecos.delete(this);
      return Reflect.apply(abrir, this, arguments);
    };
    Pedido.prototype.send = function (corpo) {
      const u = enderecos.get(this);
      if (u && ehHistorico(corpo)) {
        this.addEventListener('load', () => {
          if (this.status >= 200 && this.status < 300 && (this.responseType === '' || this.responseType === 'text')) entregar(u, this.responseText);
        });
      }
      return Reflect.apply(enviar, this, arguments);
    };
  }
})();
