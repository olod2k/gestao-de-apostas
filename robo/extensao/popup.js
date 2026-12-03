// Janela do botão da extensão. Só conversa com o fundo.js (sem rede: a política da extensão proíbe).
'use strict';
const $ = (id) => document.getElementById(id);
const pedir = (acao) => chrome.runtime.sendMessage({ tipo: 'popup', acao });
const plural = (n, um, varios) => `${n} ${n === 1 ? um : varios}`;

function quando(em) {
  const d = new Date(em);
  return d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' }) + ' às ' + d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
}
function nomePagina(p) {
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
  return partes.join(' · ');
}

function mostrar({ ultimo, pendentes }) {
  $('ultimo').hidden = !ultimo;
  $('simulacao').hidden = true;
  if (!ultimo) return;
  const r = ultimo.r || {};
  $('quando').textContent = `${quando(ultimo.em)} · ${nomePagina(ultimo.pagina)}`;
  $('erro').hidden = r.ok !== false;
  $('erro').textContent = r.erro || '';
  $('diag').hidden = !r.diag;
  $('diag').textContent = r.diag ? `Detalhes técnicos: ${r.diag.scripts} blocos, ${r.diag.graphql} do site, ${r.diag.comUsuario} da conta (${(r.diag.campos || []).join(', ') || 'nenhum campo'})` : '';
  $('resumo').textContent = r.ok ? (r.ensaio ? 'Simulação pronta (veja abaixo).' : resumo(r)) : '';
  $('mais').hidden = !(r.ok && r.maisAntigas);
  if (r.ok && r.maisAntigas) $('mais').textContent = 'Ler apostas mais antigas (próxima página)';

  if (r.ok && r.ensaio && pendentes) {
    $('simulacao').hidden = false;
    $('mais').hidden = false;
    const ligadas = (r.plano || []).filter((l) => l.tipo === 'liga').length;
    const novas = (r.plano || []).filter((l) => l.tipo === 'nova').length;
    $('sim-resumo').textContent = `${plural(ligadas, 'aposta ligada a ficha que você já tem', 'apostas ligadas a fichas que você já tem')}, ` +
      `${plural(novas, 'ficha nova', 'fichas novas')}, ${plural(r.conferir || 0, 'para conferir', 'para conferir')}.`;
    const ul = $('sim-lista');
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

async function atualizar() { mostrar(await pedir('estado')); }

$('ler').addEventListener('click', async () => { await pedir('ler'); window.close(); });
$('mais').addEventListener('click', async () => { await pedir('mais'); window.close(); });
$('gravar').addEventListener('click', async () => {
  $('gravar').disabled = true;
  $('gravar').textContent = 'Gravando...';
  await pedir('gravar');
  $('gravar').disabled = false;
  $('gravar').textContent = 'Está certo: gravar no app';
  await atualizar();
});
$('descartar').addEventListener('click', async () => { await pedir('descartar'); await atualizar(); });

atualizar();
pedir('programa').then((r) => {
  $('programa').textContent = r && r.ok ? 'Programa do PC: funcionando.' : 'Programa do PC: ' + ((r && r.erro) || 'não respondeu.');
});
