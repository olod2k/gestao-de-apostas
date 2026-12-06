// Comandos do bot pela Central (webhook do Telegram): /historico, /abertas, /saldo, /resumo e os botões.
// Mesmas regras do bot que rodava no PC (monitor/bot.mjs): só responde ao chat do Lucas (conversa privada, mesmo
// remetente); qualquer outra pessoa é ignorada em silêncio. Mensagem com mais de 5 min (o Telegram reenvia o que não
// foi entregue) não é respondida, para não chegar resposta fora de hora.
import { PERIODOS } from '../../monitor/relatorios.mjs';
import { esc, plural } from '../../monitor/formato.mjs';
import { historico, abertas } from './dados.mjs';
import { saldoMensagem, semanalMensagem, tocarAviso, confirmarAviso, avisoDeTeste } from './saldo.mjs';
import { tarefaParado, resumoDoDia } from './agenda.mjs';
import { gravarConfig } from './kv.mjs';
import { descrever } from './firebase.mjs';

const MAX_ATRASO_S = 5 * 60;

export const TECLADO = {
  inline_keyboard: [
    [{ text: 'Hoje', callback_data: 'hist:hoje' }, { text: 'Semana', callback_data: 'hist:semana' }],
    [{ text: '30 dias', callback_data: 'hist:30d' }, { text: 'Tudo', callback_data: 'hist:tudo' }],
    [{ text: 'Em aberto', callback_data: 'abertas' }, { text: 'Saldo', callback_data: 'saldo' }],
  ],
};
// Menu "/" (só na conversa do Lucas: setMyCommands com scope chat, feito pelo /admin/ligar).
export const COMANDOS = [
  { command: 'historico', description: 'Resumo das apostas por período' },
  { command: 'abertas', description: 'Apostas em aberto e o total em jogo' },
  { command: 'saldo', description: 'Saldo de cada casa e se bate com as apostas' },
  { command: 'resumo', description: 'Resumo do dia (e o automático das 23h)' },
];
const AJUDA = 'Comandos:\n/historico — resumo das apostas por período (Hoje, Semana, 30 dias, Tudo)\n/abertas — apostas em aberto e o total em jogo\n' +
  '/saldo — saldo de cada casa, se bate com as apostas e os avisos sem resposta\n/resumo — resumo do dia (e ligar/desligar o automático das 23h)\n' +
  '/semanal — o relatório de saldo de domingo, agora\n/parado — última verificação de cada coletor do PC\n\n' +
  'Respondo mesmo com o PC desligado (Central no Cloudflare).';

const tecladoResumo = (ligado) => ({ inline_keyboard: [[ligado
  ? { text: 'Desligar o resumo das 23h', callback_data: 'cfg:resumo:off' }
  : { text: 'Ligar o resumo das 23h', callback_data: 'cfg:resumo:on' }]] });

// Teclado sem a linha dos botões de um aviso (já respondido), mantendo os outros.
const semLinha = (markup, id) => ({ inline_keyboard: ((markup && markup.inline_keyboard) || []).filter((r) => !r.some((b) => String(b.callback_data || '').endsWith(':' + id))) });

async function comFalha(ctx, nome, fazer) {
  try {
    return await fazer();
  } catch (e) {
    const motivo = descrever(e);
    ctx.log(`${nome}: não consegui ler o app (${motivo}).`);
    await ctx.enviar(`⚠️ Não consegui ler o app agora: ${esc(motivo)}. Tente de novo daqui a pouco.`, { reply_markup: TECLADO });
    return 'erro';
  }
}

async function mandarHistorico(ctx, chave) {
  return comFalha(ctx, 'Histórico', async () => {
    const r = await historico(ctx, chave);
    await ctx.enviar(r.texto, { reply_markup: TECLADO });
    ctx.log(`Histórico enviado (${PERIODOS[chave]}, ${plural(r.n || 0, 'aposta', 'apostas')}${r.doCache ? ', do cache' : ''}).`);
    return chave;
  });
}

async function mandarAbertas(ctx) {
  return comFalha(ctx, 'Em aberto', async () => {
    const r = await abertas(ctx);
    for (let i = 0; i < r.msgs.length; i++) await ctx.enviar(r.msgs[i], i === r.msgs.length - 1 ? { reply_markup: TECLADO } : {});
    ctx.log(`Em aberto enviado (${plural(r.n || 0, 'aposta', 'apostas')}${r.doCache ? ', do cache' : ''}).`);
    return 'abertas';
  });
}

async function mandarSaldo(ctx) {
  return comFalha(ctx, 'Saldo', async () => {
    const r = await saldoMensagem(ctx);
    await ctx.enviar(r.texto, { reply_markup: r.teclado || TECLADO });
    ctx.log(`Saldo enviado (${plural(r.n, 'conta', 'contas')}).`);
    return 'saldo';
  });
}

async function mandarResumo(ctx) {
  return comFalha(ctx, 'Resumo', async () => {
    const r = await resumoDoDia(ctx);
    const ligado = !!ctx.config.resumoDiario;
    await ctx.enviar(r.texto + `\n\n<i>Resumo automático das 23h: ${ligado ? 'ligado' : 'desligado'}.</i>`, { reply_markup: tecladoResumo(ligado) });
    return 'resumo';
  });
}

// Botões do aviso de saldo: sd = primeiro toque, sc = confirmar, sx = cancelar.
async function botaoSaldo(ctx, q, partes) {
  const [tipo, ...resto] = partes;
  const msg = q.message;
  const editar = (reply_markup) => ctx.tg.api('editMessageReplyMarkup', { chat_id: msg.chat.id, message_id: msg.message_id, reply_markup }).catch(() => {});
  if (tipo === 'sx') {
    await editar({ inline_keyboard: [] });
    await ctx.enviar('Cancelado. Nada foi gravado.');
    return 'saldo-cancelado';
  }
  const [acao, accId, id] = resto;
  return comFalha(ctx, 'Aviso de saldo', async () => {
    if (tipo === 'sd') {
      const r = await tocarAviso(ctx, acao, accId, id);
      if (r.resolvido) await editar(semLinha(msg.reply_markup, id));
      await ctx.enviar(r.texto, r.teclado ? { reply_markup: r.teclado } : {});
      ctx.log(`Aviso de saldo: ${acao}${r.teclado ? ' (pedindo confirmação)' : ''}.`);
      return 'saldo-' + acao;
    }
    const r = await confirmarAviso(ctx, acao, accId, id);
    await editar({ inline_keyboard: [] });
    await ctx.enviar(r.texto);
    ctx.log(`Aviso de saldo: ${acao} confirmado${ctx.modo === 'producao' ? '' : ' (teste, nada gravado)'}.`);
    return 'saldo-confirmado';
  });
}

// Devolve o que fez ('menu', 'hoje', 'abertas', 'saldo', 'ignorada', 'velha'…), para os testes e o registro.
export async function tratarUpdate(ctx, u) {
  const meu = (id) => id != null && String(id) === ctx.chatId;
  if (u.message) {
    const m = u.message;
    if (!m.chat || m.chat.type !== 'private' || !meu(m.chat.id) || !m.from || !meu(m.from.id)) return 'ignorada';
    if (ctx.now() / 1000 - Number(m.date || 0) > MAX_ATRASO_S) return 'velha';
    const cmd = String(m.text || '').trim().split(/\s+/)[0].toLowerCase().replace(/@\w+$/, '');
    if (cmd === '/historico' || cmd === '/histórico') {
      await ctx.enviar('📊 <b>Histórico</b>\nEscolha o período:', { reply_markup: TECLADO });
      return 'menu';
    }
    if (cmd === '/abertas') return mandarAbertas(ctx);
    if (cmd === '/saldo') return mandarSaldo(ctx);
    if (cmd === '/resumo') return mandarResumo(ctx);
    if (cmd === '/semanal') {
      return comFalha(ctx, 'Semanal', async () => { await ctx.enviar((await semanalMensagem(ctx)).texto, { reply_markup: TECLADO }); return 'semanal'; });
    }
    if (cmd === '/parado') return comFalha(ctx, 'Coletores', async () => { await tarefaParado(ctx, { manual: true }); return 'parado'; });
    if (cmd === '/teste_saldo') {
      if (ctx.modo === 'producao') return 'ignorada';
      const r = await avisoDeTeste(ctx);
      await ctx.enviar(r.texto, { reply_markup: r.teclado });
      return 'teste-saldo';
    }
    if (cmd === '/start' || cmd === '/ajuda' || cmd === '/help') {
      // Primeira conversa com o bot: o menu "/" só pode ser posto depois que o Lucas toca em Começar.
      if (cmd === '/start') await ctx.tg.api('setMyCommands', { commands: COMANDOS, scope: { type: 'chat', chat_id: ctx.chatId } }).catch(() => {});
      await ctx.enviar(AJUDA + (ctx.modo === 'producao' ? '' : '\n\n🧪 Modo de teste: os botões de saldo só simulam; /teste_saldo mostra um exemplo.'), { reply_markup: TECLADO });
      return 'ajuda';
    }
    return 'ignorada';
  }
  if (u.callback_query) {
    const q = u.callback_query;
    if (!q.from || !meu(q.from.id) || !q.message || !q.message.chat || !meu(q.message.chat.id)) return 'ignorada';
    const data = String(q.data || '');
    const partes = data.split(':');
    // Responder o toque tira o "carregando" do botão.
    try { await ctx.tg.api('answerCallbackQuery', { callback_query_id: q.id }); } catch (e) { /* toque antigo, já venceu */ }
    if (partes[0] === 'hist' && Object.prototype.hasOwnProperty.call(PERIODOS, partes[1])) return mandarHistorico(ctx, partes[1]);
    if (data === 'abertas') return mandarAbertas(ctx);
    if (data === 'saldo') return mandarSaldo(ctx);
    if (partes[0] === 'cfg' && partes[1] === 'resumo') {
      const ligado = partes[2] === 'on';
      ctx.config = await gravarConfig(ctx.kv, { resumoDiario: ligado });
      await ctx.tg.api('editMessageReplyMarkup', { chat_id: q.message.chat.id, message_id: q.message.message_id, reply_markup: tecladoResumo(ligado) }).catch(() => {});
      await ctx.enviar(ligado ? '🕚 Resumo do dia ligado: chega todo dia às 23h (horário de Brasília).' : 'Resumo das 23h desligado. O /resumo continua funcionando quando você pedir.');
      return ligado ? 'resumo-ligado' : 'resumo-desligado';
    }
    if ((partes[0] === 'sd' || partes[0] === 'sc') && partes.length === 4) return botaoSaldo(ctx, q, partes);
    if (partes[0] === 'sx') return botaoSaldo(ctx, q, partes);
    return 'ignorada';
  }
  return 'ignorada';
}
