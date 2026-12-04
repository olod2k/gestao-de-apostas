// Janela do botão da extensão. Só conversa com o fundo.js (sem rede: a política da extensão proíbe).
'use strict';
const $ = (id) => document.getElementById(id);
const pedir = (acao, casa, valor) => chrome.runtime.sendMessage({ tipo: 'popup', acao, casa, valor });
const plural = (n, um, varios) => `${n} ${n === 1 ? um : varios}`;

const COMO = {
  stake: 'Minhas apostas na stake.com (em aberto e depois encerradas).',
  duel: 'My Bets na duel.com/sports, todas (o filtro "All"). Para incluir apostas mais antigas, abra só a Duel e role a lista até o fim.',
  weiss: 'Minhas apostas na weiss.bet (Processado e Aberto, últimos 10 dias). Para apostas mais antigas, abra só a Weiss e mude a data inicial na própria lista; para o mercado entrar na ficha, abra a aposta na lista.',
  betrebels: 'My Bets na betrebels.com/sports (Settled e Open, últimos dias). Para apostas mais antigas, abra só a Betrebels e mude a data na própria lista; para o mercado entrar na ficha, abra a aposta na lista.',
  melbet: 'Histórico de apostas da Melbet (o período que a página mostra). Para apostas mais antigas, abra só a Melbet e mude as datas na própria lista.',
  mystake: 'My Bets de esportes na mystake.com (todas as apostas que a lista mostra). Sem login, a extensão abre a janela de login da casa: é só entrar.',
  onewin: 'Bet history na 1win.com (filtro "All", o que a página mostra). Para apostas mais antigas, abra só a 1win e role a lista até o fim.',
};
const DICA_MAIS = {
  stake: 'Se quiser incluir mais apostas antigas antes de gravar, use "Ler apostas mais antigas"; elas entram nesta mesma simulação.',
  duel: 'Se quiser incluir mais apostas antigas antes de gravar, role a lista da Duel até o fim; elas entram nesta mesma simulação.',
  weiss: 'Se quiser incluir mais apostas antigas antes de gravar, mude a data inicial na lista da Weiss (e passe as páginas); elas entram nesta mesma simulação. Aposta aberta na lista leva o mercado junto.',
  betrebels: 'Se quiser incluir mais apostas antigas antes de gravar, mude a data na lista da Betrebels (e passe as páginas); elas entram nesta mesma simulação. Aposta aberta na lista leva o mercado junto.',
  melbet: 'Se quiser incluir mais apostas antigas antes de gravar, mude as datas na lista da Melbet; elas entram nesta mesma simulação.',
  mystake: 'Se quiser incluir mais apostas antigas antes de gravar, mude as datas na lista da MyStake; elas entram nesta mesma simulação.',
  onewin: 'Se quiser incluir mais apostas antigas antes de gravar, role a lista da 1win até o fim; elas entram nesta mesma simulação.',
};
const APRENDER = 'Ainda sem leitor. Entre na casa neste Chrome e abra Minhas apostas (e a lista de apostas) uma vez: a extensão guarda o formato da página só no seu PC, para o leitor dela ser feito.';

// Como a leitura começou (fundo.js).
const COMO_LEU = { botao: ' (botão "Ler todas")', uma: '', pagina: ' (quando você abriu a página)' };

function quando(em) {
  const d = new Date(em);
  return d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' }) + ' às ' + d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
}
function nomePagina(casa, p) {
  if (casa === 'duel') return /todas/.test(p || '') ? 'todas as apostas' : 'em aberto';
  if (casa === 'weiss' || casa === 'betrebels') return /processadas/.test(p || '') ? 'em aberto e liquidadas' : 'em aberto';
  if (casa === 'melbet' || casa === 'mystake' || casa === 'onewin') return 'histórico';
  const m = /[?&]page=(\d+)/.exec(p || '');
  if (/\/settled/.test(p || '')) return 'encerradas' + (m ? `, página ${Number(m[1]) + 1}` : '');
  return 'em aberto';
}
function resumo(r) {
  const partes = [plural(r.lidas || 0, 'aposta lida', 'apostas lidas')];
  if (r.novas) partes.push(plural(r.novas, 'nova', 'novas'));
  if (r.casadas) partes.push(plural(r.casadas, 'ligada a ficha que você já tinha', 'ligadas a fichas que você já tinha'));
  if (r.atualizadas) partes.push(plural(r.atualizadas, 'atualizada', 'atualizadas'));
  if (r.conferir) partes.push(plural(r.conferir, 'para conferir', 'para conferir'));
  if (r.adiadas) partes.push(`${r.adiadas} sem cotação agora (entram na próxima leitura)`);
  const ign = Object.entries(r.ignoradas || {}).map(([k, v]) => `${v} ${k}`);
  if (ign.length) partes.push('ignoradas: ' + ign.join(', '));
  if (!r.novas && !r.casadas && !r.atualizadas) partes.push('nada mudou no app');
  if (r.saldo) partes.push('saldo lido');
  return partes.join(' · ');
}
function diagTexto(d) {
  if (!d) return '';
  if (d.scripts !== undefined) return `Detalhes técnicos: ${d.scripts} blocos, ${d.graphql} do site, ${d.comUsuario} da conta (${(d.campos || []).join(', ') || 'nenhum campo'})`;
  if (d.listas !== undefined && d.saldo !== undefined) return `Detalhes técnicos: ${d.respostas || 0} respostas, ${d.listas} listas, saldo ${d.saldo ? 'lido' : 'não lido'}, ${d.motivo || ''}`;
  if (d.listas !== undefined) return `Detalhes técnicos: ${d.respostas || 0} respostas, ${d.listas} listas, menu ${d.menu ? 'lido' : 'não lido'}, ${d.cliques || 0} de 2 abas clicadas, ${d.motivo || ''}`;
  return `Detalhes técnicos: ${d.respostas || 0} listas recebidas, filtro All ${d.filtroTodas ? 'lido' : 'não lido'}${d.clicouTodas ? ' (clicado)' : ''}, ${d.motivo || ''}`;
}

function mostrar(casa, el, { nome, ultimo, pendentes, endereco }) {
  const q = (c) => el.querySelector('.' + c);
  q('titulo').textContent = nome;
  q('ler').textContent = `Abrir só a ${nome}`;
  q('como').textContent = COMO[casa] || '';
  if (casa === 'melbet') {
    q('endereco').hidden = false;
    q('end-texto').textContent = endereco
      ? `Endereço da Melbet: ${endereco.replace(/^https:\/\//, '')}. Se a Melbet mudar de endereço, abra a nova numa aba e toque no botão abaixo.`
      : 'A Melbet muda de endereço. Abra a Melbet numa aba deste Chrome e toque no botão abaixo (o Chrome pede permissão só para esse endereço).';
    q('ler').hidden = !endereco;
  }
  q('ultimo').hidden = !ultimo;
  q('simulacao').hidden = true;
  if (!ultimo) return;
  const r = ultimo.r || {};
  q('quando').textContent = `Última leitura: ${quando(ultimo.em)}` + (ultimo.pagina ? ` · ${nomePagina(casa, ultimo.pagina)}` : '') + (COMO_LEU[ultimo.como] || '');
  q('erro').hidden = r.ok !== false;
  q('erro').textContent = r.erro || '';
  q('diag').hidden = !r.diag || !!r.semLogin;
  q('diag').textContent = diagTexto(r.diag);
  // Depois da primeira leitura, cada leitura já foi gravada sozinha no app.
  q('resumo').textContent = r.ok ? (r.ensaio ? 'Simulação pronta (veja abaixo).' : 'Gravado no app: ' + resumo(r)) : '';
  const mais = casa === 'stake' && r.ok && (r.maisAntigas || (r.ensaio && pendentes));
  q('mais').hidden = !mais;
  if (casa === 'duel' && r.ok && r.maisAntigas) q('resumo').textContent += ' · Há apostas mais antigas: role a lista da Duel até o fim para lê-las.';
  const altenar = casa === 'weiss' || casa === 'betrebels';
  if (altenar && r.ok && r.maisAntigas) q('resumo').textContent += ` · A lista da ${nome} tem mais páginas: passe para a próxima na própria lista para lê-las.`;
  if (casa === 'onewin' && r.ok && r.maisAntigas) q('resumo').textContent += ' · A 1win tem mais apostas do que chegaram: role a lista até o fim para lê-las.';
  if (casa === 'mystake' && r.ok && r.maisAntigas) q('resumo').textContent += ' · A MyStake tem mais apostas do que chegaram: role a lista ou mude as datas nela para lê-las.';
  if (altenar && r.ok && r.semMercado) q('resumo').textContent += ` · ${plural(r.semMercado, 'aposta ainda sem mercado', 'apostas ainda sem mercado')}: abra-as na lista da ${nome} para o mercado entrar na ficha.`;

  if (r.ok && r.ensaio && pendentes) {
    q('simulacao').hidden = false;
    q('sim-dica').textContent = DICA_MAIS[casa] || '';
    q('sim-conta').textContent = r.contaNova ? `A conta "${r.contaNova.name}" (${r.contaNova.currency}, banca "${r.contaNova.banca}") vai ser criada em Contas monitoradas.` : '';
    const ligadas = (r.plano || []).filter((l) => l.tipo === 'liga').length;
    const novas = (r.plano || []).filter((l) => l.tipo === 'nova').length;
    q('sim-resumo').textContent = `${plural(ligadas, 'aposta ligada a ficha que você já tem', 'apostas ligadas a fichas que você já tem')}, ` +
      `${plural(novas, 'ficha nova', 'fichas novas')}, ${plural(r.conferir || 0, 'para conferir', 'para conferir')}.`;
    const ul = q('sim-lista');
    ul.textContent = '';
    for (const l of r.plano || []) {
      const li = document.createElement('li');
      li.className = l.tipo;
      li.textContent = l.texto + (l.tipo === 'liga' ? ' → já estava no app' : ' → ficha nova');
      if (l.conferir) {
        const s = document.createElement('span');
        s.className = 'conferir';
        s.textContent = ' (conferir)';
        li.appendChild(s);
      }
      ul.appendChild(li);
    }
  }
}

function mostrarAprendendo(estado) {
  const lugar = $('aprendendo');
  for (const [casa, a] of Object.entries(estado.aprendendo || {})) {
    let el = lugar.querySelector(`[data-casa="${casa}"]`);
    if (!el) {
      el = $('modelo-aprender').content.firstElementChild.cloneNode(true);
      el.dataset.casa = casa;
      lugar.appendChild(el);
    }
    el.querySelector('.titulo').textContent = `${a.nome} (aprendendo)`;
    el.querySelector('.como').textContent = APRENDER;
    const u = a.ultimo;
    el.querySelector('.quando').textContent = !u ? '' : u.r && u.r.ok
      ? `Guardado no PC em ${quando(u.em)} (${plural(u.r.guardadas || 0, 'página guardada', 'páginas guardadas')} até agora). Pode me avisar que já abriu.`
      : `Não consegui guardar no PC: ${(u.r && u.r.erro) || 'sem resposta do programa do PC'}`;
  }
}

function mostrarLeitura(l) {
  $('tudo').disabled = !!l.lendo;
  $('tudo').textContent = l.lendo ? 'Lendo as casas...' : 'Ler todas as casas agora';
  const partes = [];
  if (l.lendo) partes.push(`Lendo${l.atual ? ' a ' + l.atual : ''} numa aba no fundo (ela fecha sozinha no fim): pode continuar usando o Chrome.`);
  else {
    partes.push('Abre as casas uma de cada vez numa aba no fundo e fecha a aba no fim.');
    if (l.ultima) partes.push(`Última leitura de todas: ${quando(l.ultima)}.`);
  }
  $('leitura-info').textContent = partes.join(' ');
}
function aviso(texto) {
  $('aviso').hidden = !texto;
  $('aviso').textContent = texto || '';
}

// "Usar esta aba como Melbet": endereço da aba da frente; o Chrome pergunta a permissão só para ele.
async function usarMelbet(el) {
  const erro = el.querySelector('.end-erro');
  erro.hidden = true;
  const [aba] = await chrome.tabs.query({ active: true, currentWindow: true });
  let origem = '';
  try { origem = new URL((aba && aba.url) || '').origin; } catch (e) { /* sem endereço */ }
  if (!/^https:\/\//.test(origem)) {
    erro.hidden = false;
    erro.textContent = 'Deixe a Melbet aberta na aba da frente e toque de novo.';
    return;
  }
  await pedir('candidatoMelbet', null, aba.url);
  const deu = await chrome.permissions.request({ origins: [origem + '/*'] }).catch(() => false);
  if (!deu) {
    erro.hidden = false;
    erro.textContent = 'Sem a permissão a extensão não consegue ler a Melbet nesse endereço.';
    return;
  }
  const r = await pedir('usarMelbet', null, aba.url);
  if (!r || !r.ok) { erro.hidden = false; erro.textContent = (r && r.erro) || 'Não consegui guardar o endereço.'; }
  else aviso('Pronto: recarregue a aba da Melbet (F5) e abra o Histórico de apostas, ou use "Abrir só a Melbet".');
  await atualizar();
}

let vigia = null;
async function atualizar() {
  const estado = await pedir('estado');
  // Arquivos novos com a parte de fundo antiga: acontece quando a extensão é atualizada e não foi recarregada.
  if (!estado || estado.versao !== 2 || !estado.casas) {
    aviso('A extensão foi atualizada: recarregue-a em chrome://extensions (seta circular no cartão dela) e abra esta janela de novo.');
    $('tudo').disabled = true;
    return;
  }
  mostrarLeitura(estado.leitura);
  // Enquanto a leitura roda, a janela vai se atualizando.
  if (estado.leitura.lendo && !vigia) vigia = setInterval(atualizar, 2000);
  if (!estado.leitura.lendo && vigia) { clearInterval(vigia); vigia = null; }
  const lugar = $('casas');
  for (const casa of Object.keys(estado.casas)) {
    let el = lugar.querySelector(`[data-casa="${casa}"]`);
    if (!el) {
      el = $('modelo').content.firstElementChild.cloneNode(true);
      el.dataset.casa = casa;
      lugar.appendChild(el);
      const q = (c) => el.querySelector('.' + c);
      q('ler').addEventListener('click', async () => {
        const r = await pedir('ler', casa);
        if (r && r.ok) window.close();
        else aviso((r && r.erro) || 'Não consegui abrir a casa.');
      });
      q('mais').addEventListener('click', async () => { await pedir('mais', casa); window.close(); });
      q('usar').addEventListener('click', () => usarMelbet(el));
      q('gravar').addEventListener('click', async () => {
        q('gravar').disabled = true;
        q('gravar').textContent = 'Gravando...';
        await pedir('gravar', casa);
        q('gravar').disabled = false;
        q('gravar').textContent = 'Está certo: gravar no app';
        await atualizar();
      });
      q('descartar').addEventListener('click', async () => { await pedir('descartar', casa); await atualizar(); });
    }
    mostrar(casa, el, estado.casas[casa]);
  }
  mostrarAprendendo(estado);
}

$('tudo').addEventListener('click', async () => {
  aviso('');
  $('tudo').disabled = true;
  const r = await pedir('tudo');
  if (!r || !r.ok) aviso((r && r.erro) || 'Não consegui começar a leitura.');
  await atualizar();
});

atualizar();
pedir('programa').then((r) => {
  // A versão 6 do programa é a que lê a 1win; a 5 lê até a MyStake.
  if (r && r.ok && !(Number(r.versao) >= 6)) $('programa').textContent = 'Programa do PC desatualizado: rode o instalador (instalar-stake.ps1) de novo para ler as casas novas.';
  else $('programa').textContent = r && r.ok ? 'Programa do PC: funcionando.' : 'Programa do PC: ' + ((r && r.erro) || 'não respondeu.');
});
