// /saldo, relatório semanal de saldo e os botões do aviso "Saldo não bate" (docs/monitor.md, "Central no Cloudflare").
//
// Fonte: o que os coletores do PC já gravam. balances/{conta} = último saldo lido; monitor/state.<casa>:<conta>.conc =
// conferência do saldo (conciliacao.mjs): ultima = resultado da última leitura com saldo, aviso = último "Saldo não bate".
// Leituras: settings/monitor, monitor/state e os saldos das contas (uma ida só) — umas 12 leituras por /saldo.
//
// Botões do aviso: Depósito/Saque/Bônus pedem confirmação e só então gravam um lançamento em settings/houses.txs
// (Banca e dados → Saldo por casa), com cópia de segurança da lista anterior no KV (90 dias) e só se ninguém mexeu na
// lista no meio (senão lê de novo). Ignorar não grava nada no app. No modo de teste nada é gravado (só simula).
import { localDate, sameHouse, round2 } from '../../monitor/comum.mjs';
import { chaveMoeda } from '../../monitor/conciliacao.mjs';
import { esc, brl, brlS, uS, moedaS, plural, dataHora, makeBanks, weekStart, botoesSaldo } from '../../monitor/formato.mjs';
import { FirestoreRestError } from '../../monitor/firestore-rest.mjs';

const RESPOSTA_S = 120 * 864e2; // resposta a um aviso fica guardada 120 dias
const BACKUP_S = 90 * 864e2;
const MAX_AVISOS = 4; // avisos sem resposta com botões no /saldo
const ACOES = { dep: 'Depósito', saq: 'Saque', bon: 'Bônus', ign: 'Ignorar' };
const TIPO = { dep: 'dep', saq: 'saq', bon: 'bonus' };

const n0 = (v) => Number(v) || 0;
const quando = (ms, now) => { const d = dataHora(ms); return (localDate(ms) === localDate(now) ? 'hoje' : d.data) + ` às ${d.hora}`; };
const dm = (iso) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;

// Estado da conta no monitor: a chave "<casa>:<conta>" mais recente (sem as "fora:…", que são do cassino da Cloudbet).
export function estadoDaConta(state, accId) {
  let melhor = null;
  for (const [k, v] of Object.entries(state || {})) {
    if (!v || typeof v !== 'object' || k.startsWith('fora:') || !k.endsWith(':' + accId)) continue;
    if (!melhor || n0(v.at) > n0(melhor.at)) melhor = v;
  }
  return melhor;
}

export async function lerContas(store) {
  const [mon, state] = await Promise.all([store.monitorSettings(), store.state()]);
  const accounts = ((mon && mon.accounts) || []).filter((a) => a && a.id);
  const bals = accounts.length ? await store.balances(accounts.map((a) => a.id)) : new Map();
  return accounts.map((acc) => {
    const st = estadoDaConta(state, acc.id);
    return { acc, bal: bals.get(acc.id) || null, conc: (st && st.conc) || null, at: st ? n0(st.at) : 0 };
  });
}

// Cotação para R$ (Binance, a mesma dos coletores). Sem cotação: null (a linha fica só na moeda da casa).
async function taxaDe(rate, cur, now) {
  const c = chaveMoeda(cur);
  if (!c || c === 'BRL') return 1;
  try { const r = await rate(c === 'USD' ? 'USDT' : c, now - 60000); return n0(r) > 0 ? r : null; } catch (e) { return null; }
}
const emReais = (v, cur, taxa) => (chaveMoeda(cur) === 'BRL' || !taxa ? '' : ` (≈ ${brl(v * taxa)})`);

// Situação da conferência do saldo (conc.ultima), numa linha.
function linhaConferencia(conc, taxa, now) {
  const u = conc && conc.ultima;
  if (!u) return conc && conc.moeda ? '· conferência do saldo: sem resultado guardado ainda' : '· conferência do saldo: ainda não começou';
  const q = quando(n0(u.em), now);
  if (u.estado === 'confere' || u.estado === 'explicada') return `✅ confere com as apostas (leitura de ${q})`;
  if (u.estado === 'inicio') return `▶️ conferência começou na leitura de ${q}`;
  if (u.estado === 'espera') {
    return `⏳ diferença de ${moedaS(u.dif, u.moeda)}${emReais(n0(u.dif), u.moeda, taxa)} esperando a próxima leitura (${q})`;
  }
  if (u.estado === 'diferenca') return `💸 saldo não bateu na leitura de ${q}`;
  return '';
}

// Aviso "Saldo não bate" ainda sem resposta (o PC guarda o último de cada conta em conc.aviso).
const AVISO_VALE_MS = 30 * 864e5; // aviso sem resposta aparece no /saldo por 30 dias
async function avisoAberto(kv, conc, now) {
  const a = conc && conc.aviso;
  if (!a || !a.id || now - n0(a.em) > AVISO_VALE_MS) return null;
  return (await kv.get('sd:' + a.id)) ? null : a;
}
const textoAviso = (a, now) => `${n0(a.sobra) > 0 ? 'sobrou' : 'faltou'} ${moedaS(a.sobra, a.moeda)}` +
  (chaveMoeda(a.moeda) !== 'BRL' && n0(a.sobraBRL) ? ` (≈ ${brlS(a.sobraBRL)})` : '') + ` em ${quando(n0(a.em), now)}`;

// /saldo: saldo de cada conta, quando foi lido, se bate com as apostas e os avisos sem resposta (com os botões).
export async function saldoMensagem(ctx) {
  const store = await ctx.store();
  const now = ctx.now();
  const contas = await lerContas(store);
  if (!contas.length) return { texto: '💰 <b>Saldo das casas</b>\nNenhuma conta em Banca e dados → Contas monitoradas.', teclado: null, n: 0 };
  const linhas = ['💰 <b>Saldo das casas</b>'];
  const botoes = [];
  let total = 0, semTaxa = 0;
  for (const { acc, bal, conc } of contas) {
    const nome = esc(acc.name || acc.house || 'Conta');
    if (!bal || !Number.isFinite(Number(bal.amount))) { linhas.push('', `• <b>${nome}</b>: saldo não lido ainda`); continue; }
    const cur = String(bal.currency || acc.currency || 'BRL').toUpperCase();
    const taxa = await taxaDe(ctx.rate, cur, now);
    if (taxa) total += n0(bal.amount) * taxa; else semTaxa++;
    linhas.push('', `• <b>${nome}</b>: ${moedaS(bal.amount, cur)}${emReais(n0(bal.amount), cur, taxa)}` + (n0(bal.at) ? ` · lido ${quando(n0(bal.at), now)}` : ''));
    const conf = linhaConferencia(conc, taxa, now);
    if (conf) linhas.push('   ' + conf);
    const a = await avisoAberto(ctx.kv, conc, now);
    if (a) {
      linhas.push(`   ⚠️ "Saldo não bate" sem resposta: ${textoAviso(a, now)}`);
      const linha = botoes.length < MAX_AVISOS ? botoesSaldo(acc.id, a, String(acc.name || acc.house || '').split(' ')[0].slice(0, 12)) : null;
      if (linha) botoes.push(linha);
    }
  }
  linhas.push('', `<b>Total nas casas:</b> ≈ ${brl(total)}` + (semTaxa ? ` (sem ${plural(semTaxa, 'conta', 'contas')} fora de reais: cotação indisponível)` : '') +
    '\n<i>Moedas fora de reais pela cotação de agora.</i>');
  return { texto: linhas.join('\n'), teclado: botoes.length ? { inline_keyboard: botoes } : null, n: contas.length };
}

// Fichas e lançamentos da conta: a ficha do coletor leva o nome da conta; a feita à mão, só a casa (vale se a casa tem
// uma conta só).
function daConta(acc, contas) {
  const unica = contas.filter((c) => sameHouse(c.acc.house, acc.house)).length === 1;
  return (x) => (x.account ? x.account === acc.name : unica && sameHouse(x.bookie || x.house, acc.house));
}

// Relatório semanal (domingo às 21h): saldo de cada conta, quanto mudou desde o relatório anterior, lucro das apostas e
// depósitos/saques da semana (segunda a domingo) e a conferência. guardar = grava o saldo desta semana no KV (só o
// agendamento; o /semanal à mão não mexe na base de comparação).
export async function semanalMensagem(ctx, { guardar = false } = {}) {
  const store = await ctx.store();
  const now = ctx.now();
  const hoje = localDate(now), de = weekStart(hoje);
  const [contas, houses, banksDoc, bets] = await Promise.all([lerContas(store), store.setting('houses'), store.setting('banks'), store.betsBetweenDates(de, hoje)]);
  const banks = makeBanks(banksDoc);
  const vivas = bets.filter((b) => !b.deletedAt && b.result !== 'pendente');
  const txs = ((houses && houses.txs) || []).filter((t) => t && t.date >= de && t.date <= hoje);
  const antes = (await ctx.kv.get('semanal:saldos')) || null;
  const linhas = [`🗓️ <b>Saldo da semana</b>\n${dm(de)} a ${dm(hoje)}`];
  const guarda = { em: now, contas: {} };
  let total = 0, totalAntes = 0, comAntes = 0, avisos = 0;
  for (const { acc, bal, conc } of contas) {
    const nome = esc(acc.name || acc.house || 'Conta');
    const dela = daConta(acc, contas);
    const lucro = vivas.filter(dela).reduce((s, b) => s + n0(b.profit), 0);
    const dep = txs.filter(dela).filter((t) => t.type !== 'saq').reduce((s, t) => s + n0(t.amount), 0);
    const saq = txs.filter(dela).filter((t) => t.type === 'saq').reduce((s, t) => s + n0(t.amount), 0);
    const partes = [];
    if (vivas.some(dela)) partes.push(`apostas ${brlS(lucro)}`);
    if (dep) partes.push(`depósitos/bônus ${brlS(dep)}`);
    if (saq) partes.push(`saques ${brlS(-saq)}`);
    if (!bal || !Number.isFinite(Number(bal.amount))) {
      linhas.push('', `• <b>${nome}</b>: saldo não lido ainda` + (partes.length ? '\n   ' + partes.join(' · ') : ''));
      continue;
    }
    const cur = String(bal.currency || acc.currency || 'BRL').toUpperCase();
    const taxa = await taxaDe(ctx.rate, cur, now);
    const amount = n0(bal.amount);
    guarda.contas[acc.id] = { amount, currency: cur };
    const ant = antes && antes.contas && antes.contas[acc.id];
    let variacao = '';
    if (ant && chaveMoeda(ant.currency) === chaveMoeda(cur)) {
      const d = amount - n0(ant.amount);
      variacao = ` (${d >= 0 ? '+' : ''}${moedaS(d, cur)} desde ${dm(localDate(n0(antes.em)))})`;
      if (taxa) { totalAntes += n0(ant.amount) * taxa; comAntes++; }
    }
    if (taxa) total += amount * taxa;
    linhas.push('', `• <b>${nome}</b>: ${moedaS(amount, cur)}${emReais(amount, cur, taxa)}${variacao}`);
    if (partes.length) linhas.push('   ' + partes.join(' · '));
    const conf = linhaConferencia(conc, taxa, now);
    if (conf) linhas.push('   ' + conf);
    const a = await avisoAberto(ctx.kv, conc, now);
    if (a) { avisos++; linhas.push(`   ⚠️ "Saldo não bate" sem resposta: ${textoAviso(a, now)}`); }
  }
  const lucroSemana = vivas.reduce((s, b) => s + n0(b.profit), 0), lucroU = vivas.reduce((s, b) => s + banks.uOf(b, b.profit), 0);
  linhas.push('', `<b>Total nas casas:</b> ≈ ${brl(total)}` + (comAntes ? ` (${brlS(total - totalAntes)} nas contas comparadas, pela cotação de agora)` : ''),
    `<b>Lucro da semana nas apostas:</b> ${brlS(lucroSemana)} (${uS(lucroU)}) em ${plural(vivas.length, 'aposta liquidada', 'apostas liquidadas')}`);
  if (avisos) linhas.push(`⚠️ ${plural(avisos, 'aviso de saldo sem resposta', 'avisos de saldo sem resposta')}: responda pelo /saldo.`);
  if (guardar) await ctx.kv.put('semanal:saldos', guarda);
  return { texto: linhas.join('\n'), n: contas.length };
}

/* ------------------------------------------------------------------
   Botões do aviso "Saldo não bate"
   ------------------------------------------------------------------ */
// Conta e aviso pelo callback. accId "teste" = o exemplo do /teste_saldo (fica no KV, nunca no Firestore).
export async function acharAviso(ctx, accId, id) {
  if (accId === 'teste') {
    const t = await ctx.kv.get('teste:aviso');
    return t && t.aviso && t.aviso.id === id ? { acc: t.acc, aviso: t.aviso, teste: true } : null;
  }
  const store = await ctx.store();
  const [mon, state] = await Promise.all([store.monitorSettings(), store.state()]);
  const acc = ((mon && mon.accounts) || []).find((a) => a && a.id === accId);
  const st = estadoDaConta(state, accId);
  const aviso = st && st.conc && st.conc.aviso;
  return acc && aviso && aviso.id === id ? { acc, aviso, teste: false } : null;
}

const valida = (acao, aviso) => acao === 'ign' || (n0(aviso.sobra) > 0 ? acao === 'dep' || acao === 'bon' : acao === 'saq');

// Lançamento em Saldo por casa no formato do app (settings/houses.txs). Valor em R$ pela cotação usada no aviso.
export function lancamento(acao, acc, aviso) {
  const t = { id: `bot-${aviso.id}-${acao}`, house: String(acc.house || acc.name || ''), type: TIPO[acao], amount: round2(Math.abs(n0(aviso.sobraBRL) || n0(aviso.sobra))),
    date: localDate(n0(aviso.em)), account: String(acc.name || ''), source: 'bot' };
  if (chaveMoeda(aviso.moeda) !== 'BRL') t.orig = { currency: String(aviso.moeda), amount: Math.abs(n0(aviso.sobra)), rate: n0(aviso.taxa) };
  return t;
}
// Lançamento parecido já em Saldo por casa (lido da casa pelo monitor ou feito à mão): mesma casa, mesmo tipo, valor
// até 3% ou R$ 1 e data de até 3 dias antes do aviso (ele vem na leitura depois do depósito) a 1 dia depois.
export function parecido(txs, t) {
  const dia = (iso) => Date.parse(String(iso).slice(0, 10) + 'T12:00:00Z') / 864e5;
  return (txs || []).find((x) => x && x.id !== t.id && x.type === t.type && sameHouse(x.house, t.house) && x.date &&
    Math.abs(n0(x.amount) - t.amount) <= Math.max(1, t.amount * 0.03) &&
    dia(x.date) - dia(t.date) <= 1 && dia(t.date) - dia(x.date) <= 3) || null;
}
const textoLancamento = (t) => `${t.type === 'saq' ? '📤 Saque' : t.type === 'bonus' ? '🎁 Bônus' : '📥 Depósito'} de ${brl(t.amount)}` +
  (t.orig ? ` (${moedaS(t.orig.amount, t.orig.currency)})` : '') + ` na ${esc(t.house)} em ${dm(t.date)}`;

// Primeiro toque: Ignorar já resolve; Depósito/Saque/Bônus mostram o que vai ser gravado e pedem confirmação.
// Devolve { texto, teclado?, resolvido? }.
export async function tocarAviso(ctx, acao, accId, id) {
  if (!ACOES[acao]) return { texto: 'Botão desconhecido.' };
  const r = await acharAviso(ctx, accId, id);
  if (!r) return { texto: 'Não achei esse aviso: ele foi substituído por um aviso mais novo da mesma conta. Veja o /saldo.' };
  const feita = await ctx.kv.get('sd:' + id);
  if (feita) return { texto: `Esse aviso já foi respondido: ${ACOES[feita.acao] || feita.acao} (${quando(n0(feita.em), ctx.now())}).`, resolvido: true };
  if (!valida(acao, r.aviso)) return { texto: `"${ACOES[acao]}" não combina com esse aviso (${n0(r.aviso.sobra) > 0 ? 'sobrou' : 'faltou'} dinheiro).` };
  const nome = esc(r.acc.name || r.acc.house || 'Conta');
  if (acao === 'ign') {
    if (!r.teste) await ctx.kv.put('sd:' + id, { acao, em: ctx.now() }, RESPOSTA_S);
    return { texto: `${r.teste ? '🧪 Teste: ' : ''}Aviso de ${nome} ignorado. Nada foi gravado no app.`, resolvido: true };
  }
  const t = lancamento(acao, r.acc, r.aviso);
  const teste = r.teste || ctx.modo !== 'producao';
  // Já registrado (o monitor lê depósitos e saques das casas, e o Lucas lança à mão)? Avisa antes de gravar outro.
  let ja = null;
  if (!r.teste) {
    const houses = await (await ctx.store()).setting('houses');
    ja = parecido(houses && houses.txs, t);
  }
  return {
    texto: `Registrar em Banca e dados → Saldo por casa?\n${textoLancamento(t)}\n<i>Aviso "Saldo não bate" de ${nome}: ${textoAviso(r.aviso, ctx.now())}.</i>` +
      (ja ? `\n⚠️ Já existe um parecido: ${textoLancamento(ja)}${ja.extId ? ' (lido da casa)' : ''}. Se for o mesmo, toque em Cancelar.` : '') +
      (teste ? '\n🧪 Modo de teste: nada será gravado.' : ''),
    teclado: { inline_keyboard: [[{ text: ja ? 'Registrar mesmo assim' : '✅ Registrar', callback_data: `sc:${acao}:${accId}:${id}` },
      { text: 'Cancelar', callback_data: `sx:${accId}:${id}` }]] },
  };
}

// Confirmação: grava o lançamento (com cópia de segurança antes) ou, no modo de teste, só diz o que gravaria.
export async function confirmarAviso(ctx, acao, accId, id) {
  if (!TIPO[acao]) return { texto: 'Botão desconhecido.' };
  const r = await acharAviso(ctx, accId, id);
  if (!r) return { texto: 'Não achei esse aviso: ele foi substituído por um aviso mais novo da mesma conta. Veja o /saldo.' };
  const feita = await ctx.kv.get('sd:' + id);
  if (feita) return { texto: `Esse aviso já foi respondido: ${ACOES[feita.acao] || feita.acao}. Nada foi gravado de novo.`, resolvido: true };
  if (!valida(acao, r.aviso)) return { texto: 'Esse botão não combina com o aviso. Nada foi gravado.' };
  const t = lancamento(acao, r.acc, r.aviso);
  if (r.teste || ctx.modo !== 'producao') return { texto: `🧪 Teste: gravaria ${textoLancamento(t)} em Saldo por casa. Nada foi gravado.`, resolvido: true };
  const store = await ctx.store();
  for (let tentativa = 0; tentativa < 2; tentativa++) {
    const { data, updateTime } = await store.docWithTime('settings/houses');
    const txs = Array.isArray(data && data.txs) ? data.txs : [];
    if (txs.some((x) => x && x.id === t.id)) break; // já está lá (toque repetido)
    // Cópia de segurança da lista como estava, antes de mudar (regra do Lucas: backup antes de qualquer gravação).
    await ctx.kv.put(`backup:houses:${ctx.now()}`, { em: ctx.now(), motivo: t.id, txs }, BACKUP_S);
    try {
      await store.setHouseTxsIfUnchanged([...txs, t], updateTime);
      break;
    } catch (e) {
      // Alguém (o app, um coletor) gravou a lista no meio: lê de novo e tenta mais uma vez.
      if (!(e instanceof FirestoreRestError && (e.code === 'FAILED_PRECONDITION' || e.code === 'ABORTED' || e.status === 409)) || tentativa) throw e;
    }
  }
  await ctx.kv.put('sd:' + id, { acao, em: ctx.now() }, RESPOSTA_S);
  return { texto: `✅ ${textoLancamento(t)} registrado em Banca e dados → Saldo por casa. Se estiver errado, apague lá.`, resolvido: true };
}

// Exemplo para testar os botões (/teste_saldo, só no modo de teste): fica no KV por 1 dia, nunca no Firestore.
export async function avisoDeTeste(ctx) {
  const now = ctx.now();
  const aviso = { id: 't' + now.toString(36), em: now, sobra: 50, moeda: 'BRL', sobraBRL: 50, sobraU: 5, taxa: 1, antes: 100, depois: 150 };
  const acc = { id: 'teste', name: 'Conta de teste', house: 'Casa de teste' };
  await ctx.kv.put('teste:aviso', { acc, aviso }, 864e2);
  return {
    texto: '🧪 <b>Exemplo de aviso</b> (nada disso é real)\n📥 <b>Conta de teste</b>\n\n💸 <b>Saldo não bate: sobrou +R$ 50,00</b> (+5,00u)\n' +
      `Saldo em ${quando(now, now)}: R$ 100,00 → agora R$ 150,00 (+R$ 50,00)\nApostas explicam R$ 0,00 (0 apostas feitas, 0 liquidadas)\n` +
      'Foi depósito, bônus, cashout parcial ou prêmio de aposta que não está no app?',
    teclado: { inline_keyboard: [botoesSaldo('teste', aviso)] },
  };
}
