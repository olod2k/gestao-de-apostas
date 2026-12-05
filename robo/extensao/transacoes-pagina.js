// Transações das casas, parte que roda dentro da página (extensão do Gestão de Apostas, ajustes da fase 6).
// Só age na página que a própria extensão abriu numa leitura que o Lucas pediu (endereço com "ler-transacoes"): fica
// olhando as respostas que A PRÓPRIA PÁGINA recebe com a lista de depósitos, saques e movimentos do cassino da conta e
// copia o texto para o transacoes.js (a parte isolada da extensão), que passa ao fundo.js.
// SÓ LÊ: não faz nenhum pedido, não muda o pedido nem a resposta da página (a página recebe exatamente o que receberia).
(() => {
  'use strict';
  if (!/ler-transacoes/.test(location.href)) return;
  const MAX = 3 * 1024 * 1024;
  const host = location.hostname;
  const mesmo = (u) => u.origin === location.origin;
  // Endereços das listas de cada casa (o resto é ignorado).
  const VALE = [
    [/(^|\.)duel\.com$/, (u) => mesmo(u) && /^\/api\/v\d+\/user\/transactions$/.test(u.pathname)],
    [/(^|\.)weiss\.bet$/, (u) => u.origin === 'https://api.pay-socket.services' && u.pathname === '/api/client/transactions'],
    [/(^|\.)betrebels\.com$/, (u) => mesmo(u) && /^\/service\/query\.php$/i.test(u.pathname)],
    [/(^|\.)mystake\.com$/, (u) => mesmo(u) && /^\/api\/profile\/p\/getTransactions$/i.test(u.pathname)],
    [/(^|\.)1win\.com$/, (u) => mesmo(u) && /^\/api\/v1\/banking\/GetAllTransactionsHistory$/i.test(u.pathname)],
    [/(^|\.)cloudbet\.com$/, (u) => /(^|\.)cloudbet\.com$/.test(u.hostname) && (/\/iam-payments\/v\d+\/history$/.test(u.pathname) || /\/my_casino\/activity$/.test(u.pathname))],
  ];
  const regra = (VALE.find(([h]) => h.test(host)) || [])[1];
  if (!regra) return;
  const vale = (url) => { try { const u = new URL(String(url), location.href); return regra(u) ? u.href : ''; } catch (e) { return ''; } };
  // Betrebels: o mesmo endereço serve para tudo; só a resposta com o histórico de depósitos/saques interessa.
  const conteudo = (corpo) => !/betrebels/.test(host) || /"histories"\s*:/.test(corpo);
  const entregar = (url, corpo) => {
    if (typeof corpo !== 'string' || corpo.length > MAX || !conteudo(corpo)) return;
    window.postMessage({ gestaoApostas: 'transacoes-resposta', url, corpo }, location.origin);
  };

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
