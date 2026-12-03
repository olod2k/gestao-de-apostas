// Leitor da Weiss, parte isolada (extensão do Gestão de Apostas, fase 5 do docs/monitor.md).
// Roda em weiss.bet num mundo separado do site. Recebe do weiss-pagina.js as respostas de "Minhas apostas" que a
// página recebeu e entrega ao fundo.js, que passa ao programa do PC.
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
  const automatico = location.hash === '#ler-apostas';
  const recebidas = [];
  let menu = null, listas = 0, passo = 0, espera = null, enviou = false;

  // Abas do histórico da Altenar (ficam dentro de um shadow root aberto), na ordem dos cliques.
  const ABAS = [new Set(['Processado', 'Processadas', 'Liquidadas', 'Settled']), new Set(['Aberto', 'Abertas', 'Open'])];
  function acharAba(nomes) {
    const sombras = [...document.querySelectorAll('*')].filter((e) => e.shadowRoot).map((e) => e.shadowRoot);
    for (const s of sombras) {
      for (const e of s.querySelectorAll('button')) {
        if (!nomes.has((e.textContent || '').trim())) continue;
        // Confere que é a barra de abas do histórico: as abas juntas dizem Aberto/Processado/Ganhou/Perdida.
        const barra = e.parentElement && e.parentElement.parentElement;
        const t = (barra && barra.textContent) || '';
        if (/Aberto|Open/.test(t) && /Processado|Settled/.test(t) && /Ganhou|Won/.test(t) && /Perdida|Lost/.test(t)) return e;
      }
    }
    return null;
  }

  function enviar(motivo) {
    clearTimeout(espera);
    espera = null;
    const respostas = recebidas.splice(0);
    if (!respostas.length && enviou) return;
    if (!respostas.length) motivo = 'nada';
    enviou = true;
    chrome.runtime.sendMessage({
      tipo: 'weiss-pagina',
      pagina: 'weiss:' + (passo ? 'processadas' : 'abertas'),
      respostas: respostas.length && menu ? [menu, ...respostas] : respostas,
      diag: { motivo, respostas: respostas.length, listas, menu: !!menu, cliques: passo },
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
    if (HISTORICO.test(d.url)) listas++;
    if (automatico && !passo && HISTORICO.test(d.url)) { clicarAbas(0); return; }
    esperar(automatico && passo < ABAS.length ? 8000 : 2500); // junta as respostas que chegam em sequência
  });

  // Depois da primeira lista: "Processado" e, 3 segundos depois, "Aberto". As abas podem aparecer um pouco depois.
  function clicarAbas(n) {
    if (passo >= ABAS.length) return;
    const aba = acharAba(ABAS[passo]);
    if (aba) {
      passo++;
      aba.click();
      esperar(8000);
      if (passo < ABAS.length) setTimeout(() => clicarAbas(0), 3000);
      return;
    }
    if (n < 16) { esperar(9000); setTimeout(() => clicarAbas(n + 1), 500); }
  }

  if (automatico) {
    // Se a primeira lista não chegar (a Altenar às vezes demora), clica nas abas mesmo assim.
    setTimeout(() => { if (!passo && !listas) clicarAbas(0); }, 10000);
    // Sem login na Weiss neste Chrome: nada chega; avisa a extensão depois de um tempo.
    setTimeout(() => { if (!enviou && !recebidas.length) enviar('nada'); }, 30000);
  }
})();
