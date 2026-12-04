// Leitor da MyStake, parte isolada (extensão do Gestão de Apostas). Roda na janela principal da mystake.com, num mundo
// separado do site. Recebe do mystake-pagina.js (que roda no quadro de esportes) a lista de apostas que a página
// recebeu e entrega ao fundo.js, que passa ao programa do PC. Antes de mandar, tira o campo "Player" de cada bilhete
// (dados da conta, que o app não usa).
// NÃO CLICA NA LISTA: lê o que "My Bets" mostra (todas as apostas). O único clique é no botão "Log in" do topo, numa
// leitura que o Lucas pediu (#ler-apostas) e sem login: só abre o formulário de login da própria casa, para ele entrar
// (como na Betrebels). Nunca digita nem aperta o botão de entrar.
(() => {
  'use strict';
  if (window.top !== window) return; // só a janela principal fala com a extensão
  const HISTORICO = /^https:\/\/(www\.)?mystake\.com\/api\/game\/p\/messagetosport$/i;
  const automatico = location.hash === '#ler-apostas';
  const recebidas = [];
  let listas = 0, espera = null, enviou = false, abriuLogin = false;

  // Número escrito na página ("R$ 1,234.56", "1.234,56") → número. Só lê.
  function numero(t) {
    let s = String(t || '').replace(/[^\d.,-]/g, '');
    if (!/\d/.test(s)) return NaN;
    const v = s.lastIndexOf(','), p = s.lastIndexOf('.');
    if (v > -1 && p > -1) s = v > p ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
    else if (v > -1) s = s.split(',').length === 2 && /,\d{1,2}$/.test(s) ? s.replace(',', '.') : s.replace(/,/g, '');
    return Number(s);
  }
  // Saldo do topo da página (logado: "R$ 123.45").
  function saldo() {
    try {
      const e = document.querySelector('.header-balance .balance, .header-balance');
      const valor = e ? numero(e.textContent) : NaN;
      if (!Number.isFinite(valor)) return null;
      return { valor, moeda: /R\$|BRL/.test(e.textContent || '') ? 'BRL' : '' };
    } catch (x) { return null; }
  }
  // Tira o "Player" (e qualquer campo de cadastro) dos bilhetes.
  const PESSOAL = /^(player|login|user(name)?|e-?mail|phone|name)$/i;
  function semDadosPessoais(corpo) {
    try {
      const j = JSON.parse(corpo);
      if (j && Array.isArray(j.Tickets)) for (const t of j.Tickets) if (t && typeof t === 'object') for (const k of Object.keys(t)) if (PESSOAL.test(k)) delete t[k];
      return JSON.stringify(j);
    } catch (e) { return ''; }
  }

  function enviar(motivo) {
    clearTimeout(espera);
    espera = null;
    const respostas = recebidas.splice(0);
    if (!respostas.length && enviou) return;
    if (!respostas.length) motivo = 'nada';
    enviou = true;
    const s = respostas.length ? saldo() : null;
    chrome.runtime.sendMessage({
      tipo: 'mystake-pagina',
      pagina: 'mystake:historico',
      respostas,
      saldo: s,
      diag: { motivo, respostas: respostas.length, listas, saldo: !!s, vis: document.visibilityState },
    }).catch(() => { /* extensão recarregada no meio: a próxima leitura pega de novo */ });
  }
  const esperar = (ms) => { clearTimeout(espera); espera = setTimeout(() => enviar('fim'), ms); };

  window.addEventListener('message', (ev) => {
    const d = ev.data;
    if (ev.origin !== location.origin || !d || d.gestaoApostas !== 'mystake-resposta' || typeof d.url !== 'string' || typeof d.corpo !== 'string') return;
    if (!HISTORICO.test(d.url) || recebidas.length >= 40) return;
    const corpo = semDadosPessoais(d.corpo);
    if (!corpo) return;
    recebidas.push({ url: d.url, corpo });
    listas++;
    esperar(3000); // junta as respostas que chegam em sequência (filtros, datas)
  });

  // Sem login na MyStake neste Chrome: o topo não mostra o saldo e mostra "Log in".
  const ENTRAR = /^(log ?in|sign ?in|entrar)$/i;
  const botaoEntrar = () => [...document.querySelectorAll('button, a')].find((e) => ENTRAR.test((e.textContent || '').trim())) || null;
  function semLogin() {
    if (listas || saldo()) return false;
    return !!botaoEntrar();
  }
  function olharLogin(n, seguidas = 0) {
    if (enviou || listas) return;
    const sem = semLogin();
    if (sem && seguidas >= 1) { // duas olhadas seguidas: não é só a página carregando
      enviou = true;
      clearTimeout(espera);
      // Abre o formulário de login da casa (uma vez), para o Lucas só entrar.
      const b = botaoEntrar();
      if (b && !abriuLogin) { abriuLogin = true; b.click(); }
      chrome.runtime.sendMessage({ tipo: 'mystake-pagina', pagina: 'mystake:historico', respostas: [], semLogin: true,
        diag: { motivo: 'sem-login', respostas: 0, listas, saldo: false, abriuLogin, vis: document.visibilityState } }).catch(() => {});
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
