// "Aprendizado" de casa nova (Marathonbet; a MyStake passou por aqui até ganhar leitor), parte isolada (extensão do Gestão de Apostas).
// Junta as respostas que o aprender-pagina.js copiou e, se a página for de apostas/histórico, uma cópia do HTML dela
// (sem os scripts), e entrega ao fundo.js, que manda ao programa do PC: ele só guarda num arquivo local
// (%LOCALAPPDATA%\GestaoApostas\aprender-<casa>.json) para o leitor da casa ser escrito depois. Nada vai para o app.
// Antes de guardar, tira campos de cadastro e de acesso (e-mail, telefone, documento, endereço, tokens).
// NÃO CLICA EM NADA e não muda a página.
(() => {
  'use strict';
  const casa = /(^|\.)mystake\.com$/.test(location.hostname) ? 'mystake' : /(^|\.)marathonbet\.com$/.test(location.hostname) ? 'marathonbet' : '';
  if (!casa) return;
  const PAGINA_DE_APOSTAS = /histor|bet|apost|account|conta|my|sportsbook/i;
  const SENSIVEL = /token|senha|password|passwd|secret|session|cookie|auth|e-?mail|phone|telefone|mobile|cpf|document|passport|birth|nascimento|address|endereco|zip|cep|iban|card|cartao|ip$|^ip|login|username|first_?name|last_?name|surname|full_?name/i;
  const recebidas = [];
  let espera = null, tamanho = 0, mandouHtml = false;

  function limpar(v, fundo = 0) {
    if (fundo > 30 || v === null || typeof v !== 'object') return v;
    if (Array.isArray(v)) return v.slice(0, 300).map((x) => limpar(x, fundo + 1));
    const out = {};
    for (const [k, x] of Object.entries(v)) out[k] = SENSIVEL.test(k) && (typeof x !== 'object' || x === null) ? '…' : limpar(x, fundo + 1);
    return out;
  }
  // HTML da página sem scripts, estilos, imagens e campos de formulário (só o texto e a estrutura que mostram as apostas).
  function copiaDaPagina() {
    if (!document.body || !PAGINA_DE_APOSTAS.test(location.pathname + location.search)) return '';
    return document.body.outerHTML
      .replace(/<(script|style|noscript|svg|iframe|template)\b[\s\S]*?<\/\1>/gi, '')
      .replace(/<(img|input|link|meta|source)\b[^>]*>/gi, '')
      .replace(/\s(?:style|src|srcset|href|value)="[^"]*"/gi, '')
      .slice(0, 1500000);
  }

  function enviar() {
    clearTimeout(espera);
    espera = null;
    const respostas = recebidas.splice(0);
    const html = mandouHtml ? '' : copiaDaPagina();
    if (!respostas.length && !html) return;
    if (html) mandouHtml = true;
    tamanho = 0;
    chrome.runtime.sendMessage({ tipo: 'aprender', casa, pagina: location.pathname + (window.top === window ? '' : ' (quadro)'), respostas, html })
      .catch(() => { /* extensão recarregada */ });
  }
  const esperar = (ms) => { clearTimeout(espera); espera = setTimeout(enviar, ms); };

  window.addEventListener('message', (ev) => {
    const d = ev.data;
    if (ev.source !== window || !d || d.gestaoApostas !== 'aprender-resposta' || typeof d.url !== 'string' || typeof d.corpo !== 'string') return;
    if (recebidas.length >= 40 || tamanho > 6 * 1024 * 1024) return;
    let corpo;
    try { corpo = limpar(JSON.parse(d.corpo)); } catch (e) { return; }
    const url = d.url.replace(/([?&](?:token|auth|session|key|sig|signature)[^=]*=)[^&]*/gi, '$1…');
    recebidas.push({ url, corpo });
    tamanho += d.corpo.length;
    esperar(4000);
  });
  // Página de apostas que o site monta no servidor (sem respostas em JSON): a cópia do HTML vai uma vez, depois que a
  // página termina de abrir.
  setTimeout(() => { if (!mandouHtml && window.top === window) esperar(0); }, 8000);
})();
