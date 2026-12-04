// Leitor da Weiss e da Betrebels, parte isolada (extensão do Gestão de Apostas, fase 5 do docs/monitor.md).
// As duas casas usam a parte de esportes da Altenar, com o mesmo histórico de apostas. Roda em weiss.bet e em
// betrebels.com num mundo separado do site. Recebe do weiss-pagina.js as respostas de "Minhas apostas" que a página
// recebeu e entrega ao fundo.js, que passa ao programa do PC. A casa vem do endereço da página.
// Quando a leitura começa pelo botão da extensão (endereço com #ler-apostas), a página abre "Minhas apostas" na última
// aba usada (a Weiss lembra), e clicar na aba que já está aberta não faz nada. Para virem as duas listas, este leitor
// clica nas abas da própria lista: primeiro "Processado" (liquidadas), depois "Aberto" (em aberto). São os únicos
// cliques, e só nessas abas: nada de apostar, sacar ou mudar configuração.
// Depois disso continua escutando: se o Lucas mudar as datas, passar de página ou abrir uma aposta (é aí que a
// Altenar manda o mercado), as respostas novas vão num novo envio.
(() => {
  'use strict';
  const RESPOSTA = /^https:\/\/[a-z0-9-]+\.biahosted\.com\/api\/(WidgetReports\/(widgetBetHistory|WidgetGetBetDetails)|widget\/(GetClickableSportMenu|GetTopSportMenu))(\?|$)/i;
  const HISTORICO = /\/widgetBetHistory/i;
  const MENU = /\/(GetClickableSportMenu|GetTopSportMenu)/i;
  const casa = /(^|\.)betrebels\.com$/.test(location.hostname) ? 'betrebels' : 'weiss';
  const automatico = location.hash === '#ler-apostas';
  const recebidas = [];
  let menu = null, listas = 0, passo = 0, espera = null, enviou = false, procurando = false, aposClique = null, entrar = '';

  // Abas do histórico da Altenar (ficam dentro de um shadow root aberto), na ordem dos cliques.
  const ABAS = [new Set(['Processado', 'Processadas', 'Liquidadas', 'Settled']), new Set(['Aberto', 'Abertas', 'Open'])];
  const BARRA = (t) => /Aberto|Open/.test(t) && /Processado|Settled/.test(t) && /Ganhou|Won/.test(t) && /Perdida|Lost/.test(t);
  // Sobe a partir da aba até achar a barra de abas (sem depender de quantos níveis a Altenar usa).
  function naBarra(e) {
    let a = e.parentElement;
    for (let i = 0; i < 6 && a; i++, a = a.parentElement) {
      const t = a.textContent || '';
      if (t.length > 300) return false; // já é a página inteira, não a barra
      if (BARRA(t)) return true;
    }
    return false;
  }
  function acharAba(nomes) {
    const sombras = [...document.querySelectorAll('*')].filter((e) => e.shadowRoot).map((e) => e.shadowRoot);
    for (const s of sombras) {
      for (const e of s.querySelectorAll('button')) {
        // Confere que é a barra de abas do histórico: as abas juntas dizem Aberto/Processado/Ganhou/Perdida.
        if (nomes.has((e.textContent || '').trim()) && naBarra(e)) return e;
      }
    }
    return null;
  }

  // Número escrito na página ("R$ 1.234,56", "0.00") → número. Só lê.
  function numero(t) {
    let s = String(t || '').replace(/[^\d.,-]/g, '');
    if (!/\d/.test(s)) return NaN;
    const v = s.lastIndexOf(','), p = s.lastIndexOf('.');
    if (v > -1 && p > -1) s = v > p ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
    else if (v > -1) s = s.split(',').length === 2 && /,\d{1,2}$/.test(s) ? s.replace(',', '.') : s.replace(/,/g, '');
    return Number(s);
  }
  // Saldo do topo da página. Weiss: carteira (moeda da conta); Betrebels: #UserBalance, em reais.
  function saldo() {
    try {
      const e = casa === 'betrebels' ? document.querySelector('#UserBalance') : document.querySelector('.auth-wallet__balance-amount');
      const valor = e ? numero(e.textContent) : NaN;
      if (!Number.isFinite(valor)) return null;
      return { valor, moeda: casa === 'betrebels' || /R\$/.test(e.textContent || '') ? 'BRL' : '' };
    } catch (x) { return null; }
  }

  function enviar(motivo) {
    clearTimeout(espera);
    espera = null;
    const respostas = recebidas.splice(0);
    if (!respostas.length && enviou) return;
    if (!respostas.length) motivo = 'nada';
    enviou = true;
    chrome.runtime.sendMessage({
      tipo: casa + '-pagina',
      pagina: casa + ':' + (passo ? 'processadas' : 'abertas'),
      respostas: respostas.length && menu ? [menu, ...respostas] : respostas,
      saldo: respostas.length ? saldo() : null,
      diag: { motivo, respostas: respostas.length, listas, menu: !!menu, cliques: passo, vis: document.visibilityState },
    }).catch(() => { /* extensão recarregada no meio: a próxima leitura pega de novo */ });
  }
  const esperar = (ms) => { clearTimeout(espera); espera = setTimeout(() => enviar('fim'), ms); };

  window.addEventListener('message', (ev) => {
    const d = ev.data;
    if (ev.source !== window || !d || d.gestaoApostas !== 'weiss-resposta' || typeof d.url !== 'string' || typeof d.corpo !== 'string') return;
    if (!RESPOSTA.test(d.url)) return;
    // Menu de esportes: só os nomes; vai junto com as apostas.
    if (MENU.test(d.url)) { menu = { url: d.url, corpo: d.corpo }; return; }
    if (recebidas.length >= 60) return;
    recebidas.push({ url: d.url, corpo: d.corpo });
    if (HISTORICO.test(d.url)) {
      listas++;
      if (automatico && !passo) { comecarCliques(); esperar(12000); return; } // primeira lista: a aba que a Weiss lembrou
      // chegou a lista da aba clicada: a próxima aba logo em seguida
      if (aposClique) { clearTimeout(aposClique); aposClique = setTimeout(proximaAba, 800); }
    }
    esperar(automatico && (passo < ABAS.length || aposClique) ? 12000 : 2500); // junta as respostas que chegam em sequência
  });

  // "Processado" e depois "Aberto". Depois de cada clique espera a lista daquela aba chegar (ou 6 s, se a aba já estava
  // aberta e não pediu nada). As abas podem demorar a aparecer: procura por até 20 s.
  function comecarCliques() {
    if (procurando || passo) return;
    procurando = true;
    clicarAbas(0);
  }
  function proximaAba() {
    aposClique = null;
    if (passo < ABAS.length) clicarAbas(0);
    else esperar(2500);
  }
  function clicarAbas(n) {
    if (passo >= ABAS.length || aposClique) return;
    const aba = acharAba(ABAS[passo]);
    if (aba) {
      passo++;
      aba.click();
      esperar(12000);
      aposClique = setTimeout(proximaAba, 6000);
      return;
    }
    if (n < 40) { esperar(12000); setTimeout(() => clicarAbas(n + 1), 500); }
  }

  // Sem login na Weiss neste Chrome: o histórico não abre (fica a página de esportes) e o topo mostra "Entrar" em vez
  // de "Depósito". Na Betrebels, logado o topo mostra o saldo (#UserBalance, com número). Avisa logo, para a extensão
  // dizer isso.
  function semLogin() {
    if (casa === 'betrebels') {
      const saldo = document.querySelector('#UserBalance');
      return !(saldo && /\d/.test(saldo.textContent || '')) && !!document.querySelector('.btnLogin, a.btnLogin');
    }
    if (document.querySelector('a[href*="/cashier/deposit"]')) return false;
    return [...document.querySelectorAll('button, a')].some((e) => /^(Entrar|Login|Log in|Sign in)$/i.test((e.textContent || '').trim()));
  }
  function avisarSemLogin(motivo) {
    chrome.runtime.sendMessage({ tipo: casa + '-pagina', pagina: casa + ':abertas', respostas: [], semLogin: true,
      diag: { motivo, respostas: 0, listas, menu: !!menu, cliques: passo, entrar, vis: document.visibilityState } }).catch(() => {});
  }

  // Betrebels (pedido do Lucas, 3/dez/2026). Testado de verdade no mesmo dia: o Chrome NÃO entrega a senha preenchida à
  // página antes de o Lucas mexer nela (proteção do Chrome; não contornar), então na prática a extensão só abre o
  // formulário já preenchido e o Lucas aperta Login. O Lucas pediu para deixar assim.
  // o Chrome dele guarda o usuário e a senha da Betrebels e preenche
  // o formulário de login da casa. Numa leitura que ele pediu (endereço com #ler-apostas), sem login, a extensão abre o
  // formulário da própria página ("Login" do topo) e aperta o "Login" dele, NO MÁXIMO UMA VEZ POR DIA, e só se o Chrome
  // já tiver preenchido os dois campos. Nunca digita nada e nunca lê a senha (só confere se o campo não está vazio);
  // com captcha no formulário, não aperta. Não deu: o aviso de sempre ("entre de novo no Chrome").
  const pausa = (ms) => new Promise((ok) => setTimeout(ok, ms));
  async function tentarEntrar() {
    const hoje = new Date().toLocaleDateString('sv'); // AAAA-MM-DD do PC
    const guardado = await chrome.storage.local.get('entrouBetrebels').catch(() => ({}));
    if (guardado.entrouBetrebels === hoje) { entrar = 'ja-tentou-hoje'; return false; }
    const abrir = document.querySelector('a.btnLogin, .btnLogin');
    if (!abrir) { entrar = 'sem-botao'; return false; }
    abrir.click();
    let form = null;
    for (let i = 0; i < 20 && !form; i++) {
      await pausa(250);
      const f = document.querySelector('#form-login');
      if (f && f.querySelector('input[type="password"]')) form = f;
    }
    if (!form) { entrar = 'sem-formulario'; return false; }
    await pausa(1500); // o Chrome preenche os campos
    const usuario = form.querySelector('#Username, input[name="Username"]');
    const senha = form.querySelector('input[type="password"]');
    const botao = form.querySelector('button[type="submit"]');
    if (form.querySelector('iframe, [class*="captcha"], [id*="captcha"], .cf-turnstile, .g-recaptcha')) { entrar = 'captcha'; return false; }
    if (!usuario || !senha || !botao || !usuario.value || !senha.value) { entrar = 'nao-preenchido'; return false; }
    await chrome.storage.local.set({ entrouBetrebels: hoje }).catch(() => {});
    entrar = 'apertou';
    botao.click();
    return true;
  }

  function olharLogin(n, seguidas = 0) {
    if (enviou || listas) return;
    const sem = semLogin();
    if (sem && seguidas >= 1) { // duas olhadas seguidas: não é só a página carregando
      enviou = true;
      clearTimeout(espera);
      if (casa === 'betrebels') {
        tentarEntrar().then((apertou) => {
          if (!apertou) return avisarSemLogin('sem-login');
          // A página costuma recarregar sozinha depois do login (e a leitura recomeça nela). Se em 20 s continuar sem
          // login, avisa; se entrou sem recarregar, segue a leitura aqui mesmo.
          setTimeout(() => {
            if (semLogin()) return avisarSemLogin('login-falhou');
            enviou = false;
            comecarCliques();
            esperar(12000);
          }, 20000);
        }, () => avisarSemLogin('sem-login'));
        return;
      }
      avisarSemLogin('sem-login');
      return;
    }
    if (n < 10) setTimeout(() => olharLogin(n + 1, sem ? seguidas + 1 : 0), 2000);
  }

  if (automatico) {
    setTimeout(() => olharLogin(0), 6000);
    // Se a primeira lista não chegar (a Altenar às vezes demora), clica nas abas mesmo assim.
    setTimeout(() => { if (!listas) comecarCliques(); }, 10000);
    // Se nada chegar, avisa a extensão depois de um tempo.
    setTimeout(() => { if (!enviou && !recebidas.length) enviar('nada'); }, 45000);
  }
})();
