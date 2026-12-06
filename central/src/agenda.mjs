// Agendamentos da Central (Cron Triggers do Cloudflare, horário em UTC; Brasília = UTC−3, sem horário de verão):
//   41 0,12,18 * * *  → coletor parado (9h41, 15h41 e 21h41 de Brasília), antes no GitHub Actions + cron-job.org
//   0 0 * * MON       → relatório semanal de saldo (domingo às 21h de Brasília)
//   0 2 * * *         → resumo do dia (23h de Brasília), DESLIGADO de fábrica: o Lucas liga com /resumo → "Ligar"
// O plano grátis do Cloudflare permite 5 agendamentos por conta; a Central usa 3.
import { localDate } from '../../monitor/comum.mjs';
import { collectors, stopped, paradoMessage, resumoMessage, REPETE_MS } from '../../monitor/relatorios.mjs';
import { weekStart, plural, dataHora } from '../../monitor/formato.mjs';
import { semanalMensagem } from './saldo.mjs';
import { casasGuardadas, renovarCasas } from './tudo.mjs';

export const AGENDA = {
  '41 0,12,18 * * *': 'parado',
  '0 0 * * MON': 'semanal',
  '0 2 * * *': 'resumo',
};
const H = 3600e3;

// Coletor parado há mais de 36 h (Cloudbet e 4casters; as casas da extensão só leem quando o Lucas pede).
// Avisa quando para e repete a cada 24 h enquanto continuar parado; quem já foi avisado fica no KV (parados:<modo>),
// não mais em monitor/state (nenhuma gravação no Firestore). manual = /parado: responde mesmo sem nada parado.
export async function tarefaParado(ctx, { manual = false } = {}) {
  const store = await ctx.store();
  const now = ctx.now();
  const [settings, state] = await Promise.all([store.monitorSettings(), store.state()]);
  const lista = collectors((settings && settings.accounts) || [], state);
  const parados = stopped(lista, now);
  const chave = 'parados:' + ctx.modo;
  const ja = (await ctx.kv.get(chave)) || {};
  const avisar = parados.filter((c) => { const last = Number(ja[c.acc.id]) || 0; return !last || last < c.at || now - last >= REPETE_MS; });
  if (avisar.length && !manual) {
    await ctx.enviar(paradoMessage(avisar, now));
    for (const c of avisar) ja[c.acc.id] = now;
    await ctx.kv.put(chave, ja);
  } else if (manual) {
    const linhas = lista.map((c) => { const d = dataHora(c.at); return `• ${c.acc.name || c.acc.house}: última verificação ${localDate(c.at) === localDate(now) ? '' : 'em ' + d.data + ' '}às ${d.hora}${now - c.at > 36 * H ? ' ⚠️ parado' : ''}`; });
    await ctx.enviar(parados.length ? paradoMessage(parados, now) : `🤖 <b>Coletores</b>\n${linhas.join('\n') || 'Nenhum coletor automático (Cloudbet, 4casters) rodou ainda.'}`);
  }
  // Aproveita para renovar a lista de casas do "Tudo" uma vez por dia (umas 15 leituras), fora da hora do pedido.
  try {
    const c = await casasGuardadas(ctx.kv);
    if (!c || now - (Number(c.at) || 0) > 20 * H) await renovarCasas(store, ctx.kv, now);
  } catch (e) { /* fica para a próxima */ }
  return { parados: parados.length, avisados: manual ? 0 : avisar.length };
}

// Resumo do dia (o de antes, das 23h). dia = o dia que acabou de terminar no agendamento; hoje no /resumo.
export async function resumoDoDia(ctx, { agendado = false } = {}) {
  const store = await ctx.store();
  const now = ctx.now();
  const dia = localDate(agendado ? now - 3 * H : now);
  const [settings, state, limits, banksDoc, review] = await Promise.all([
    store.monitorSettings(), store.state(), store.setting('limits'), store.setting('banks'), store.betsToReview(),
  ]);
  const weekBets = await store.betsBetweenDates(weekStart(dia), '9999-12-31');
  const conferir = review.filter((b) => !b.deletedAt).length;
  const texto = resumoMessage({ dia, banksDoc, weekBets, limits, conferir, accounts: (settings && settings.accounts) || [], state, now });
  return { texto, n: weekBets.filter((b) => !b.deletedAt && b.date === dia).length };
}

// Chamado pelo Cloudflare no horário (ou por /admin/rodar, para testar). Devolve o que fez (só contagens).
// manual (instalar-central.ps1 -Rodar): sempre manda a mensagem e não guarda nada (nem a base do semanal, nem quem já
// foi avisado de coletor parado), para o teste não mexer no que o agendamento de verdade compara.
export async function rodarTarefa(ctx, tarefa, { manual = false } = {}) {
  if (tarefa === 'parado') return tarefaParado(ctx, { manual });
  if (tarefa === 'semanal') {
    const { texto, n } = await semanalMensagem(ctx, { guardar: !manual });
    await ctx.enviar(texto);
    return { contas: n };
  }
  if (tarefa === 'resumo') {
    if (!ctx.config.resumoDiario && !manual) return { desligado: true };
    const { texto, n } = await resumoDoDia(ctx, { agendado: !manual });
    await ctx.enviar(texto + (ctx.config.resumoDiario ? '' : '\n\n<i>O resumo automático das 23h está desligado (liga pelo /resumo).</i>'));
    return { apostas: n };
  }
  return { desconhecida: true };
}

export const descreverTarefa = (t, r) => (t === 'parado' ? `coletor parado: ${plural(r.parados || 0, 'parado', 'parados')}, ${r.avisados || 0} avisado(s)`
  : t === 'semanal' ? `relatório semanal (${plural(r.contas || 0, 'conta', 'contas')})`
    : t === 'resumo' ? (r.desligado ? 'resumo do dia desligado' : `resumo do dia (${plural(r.apostas || 0, 'aposta', 'apostas')})`) : 'tarefa desconhecida');
