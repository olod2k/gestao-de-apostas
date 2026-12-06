// Conciliação de saldo (fase 6 do docs/monitor.md), igual para todas as casas.
//
// A cada leitura que traz o saldo da conta, compara quanto o saldo mudou desde a leitura anterior com quanto as
// apostas explicam, na moeda da casa (sem cotação): a stake das apostas feitas no intervalo sai e o retorno das que
// liquidaram entra. Se sobrar mais de meia unidade e nenhum depósito/saque registrado no app (Banca e dados → Saldo por
// casa) explicar, o resultado vai para a mensagem do Telegram (avisos.mjs, blocoSaldo): depósito, saque ou aposta que
// ficou fora do app. Casas da extensão (só leem quando o Lucas pede): a comparação é entre uma leitura e a próxima.
//
// Cota do Firestore: a conta usa só as apostas que o coletor acabou de ler da casa e um resumo guardado no estado do
// monitor (monitor/state.<casa>:<conta>.conc). Não lê ficha nenhuma. Só quando sobra diferença lê settings/banks (meia
// unidade, guardada por 24 h) e settings/houses (depósitos e saques registrados). Na primeira vez de cada conta, se o
// estado tinha apostas em aberto que esta leitura não mostrou, lê só as fichas delas, pelo ID, para saber a stake.
//
// Leitura que não mostra tudo (a Stake manda as em aberto e as encerradas em duas leituras; a Weiss só mostra 10 dias):
// a comparação espera a próxima leitura em vez de dar alarme falso, e a conta continua somando desde o mesmo ponto.
//   - sobrou dinheiro, mas há apostas em aberto que esta leitura não mostrou e cujo retorno pode explicar → espera;
//   - faltou dinheiro, mas nenhuma leitura recente mostrou a lista das em aberto (aposta nova pode não ter aparecido) → espera.
// Passados 7 dias sem fechar a conta, avisa assim mesmo (com o motivo).
//
// conc = {
//   moeda, saldo, em,          ponto de partida: moeda (USD = USDT), saldo e hora da leitura em que foi lido
//   esperado, ap, liq,         quanto as apostas explicam desde "em" e quantas apostas feitas/liquidadas entraram nisso
//   abertas: { extId: { s, m, v, c } }   em aberto: stake, retorno máximo (stake × odd; null = não sei), hora da
//                                        última leitura que a mostrou em aberto (0 = nenhuma) e quando entrou na lista
//   feitas: [extId],           já liquidadas e contadas (para não contar de novo; atravessa o recomeço, até 300)
//   desde,                     "em" do ponto de partida anterior: aposta feita entre "desde" e "em" que nenhuma leitura
//                              mostrou (a página ainda não tinha a aposta que o Lucas acabou de fazer) já tinha a stake
//                              no saldo de partida; o retorno dela, quando aparecer liquidada, pode estar ou não ("talvez")
//   listaEm,                   última leitura que mostrou a lista das apostas em aberto (as novas aparecem nela)
//   tol, uv, taxa, tolEm,      meia unidade na moeda da casa, unidade da banca em R$, cotação e quando foi calculada
//   duvidas: { extId: 1 },     em aberto que não apareciam quando uma diferença foi avisada: o retorno delas pode já
//   talvez,                    estar no saldo avisado ou não. Quando liquidam, o retorno vai para "talvez" e a conta
//                              aceita os dois jeitos (sem aviso dobrado: "sobrou" agora e "faltou" na leitura seguinte).
//   fora: { turfe, cassino, outro }   quanto do "esperado" veio do que não vira ficha (ajustes da fase 6): apostas de
//                              turfe (o leitor manda com semFicha: 'turfe') e movimentos do cassino e "outros" (prêmios,
//                              gorjetas) lidos das páginas de transações (transacoes.mjs);
//   movs: { id: hora },        movimentos já somados desde "em" (a mesma lista volta em toda leitura).
//   ultima: { em, estado, dif, moeda }   resultado da última leitura com saldo (o /saldo da Central mostra);
//   aviso: { id, em, sobra, moeda, sobraBRL, sobraU, taxa, antes, depois }   o último "Saldo não bate" avisado (os
//                              botões Depósito/Saque/Bônus/Ignorar da Central respondem por este id; fica até o próximo).
// }
import { FINAL, localDate, sameHouse, idFixo } from './comum.mjs';

const RECENTE_MS = 15 * 60000;          // vista em aberto há menos de 15 min: continua em aberto (Stake: duas leituras seguidas)
export const ESPERA_MAX_MS = 7 * 864e5; // 7 dias sem fechar a conta: avisa assim mesmo
const ESQUECER_MS = 14 * 864e5;         // aposta em aberto que nenhuma leitura mostra há 14 dias sai da lista
const TOL_MS = 24 * 3600e3;             // meia unidade guardada por 24 h (settings/banks é lido no máximo 1 vez por dia)

const DOLAR = new Set(['USD', 'USDT', 'UST', 'USD₮', '$', 'US$']);
// Moeda para comparar: dólar e USDT valem o mesmo (Duel: apostas em "$", saldo do topo em USDT).
export const chaveMoeda = (c) => { const u = String(c || '').trim().toUpperCase(); return DOLAR.has(u) ? 'USD' : u; };

const num = (v) => { const x = Number(v); return Number.isFinite(x) ? x : 0; };
// Retorno que entrou no saldo: devolvida sem retorno informado = a stake de volta.
const retorno = (b) => (b.status === 'void' && !(num(b.payout) > 0) ? num(b.stake) : num(b.payout));
const maximo = (b) => (num(b.odd) > 0 && num(b.stake) > 0 ? num(b.stake) * num(b.odd) : null);
// Status guardado no monitor/state.seen ("win", "pendente|<ficha>", "pendente~<marca>|-").
const statusVisto = (v) => String(v || '').split('|')[0].split('~')[0];
const fichaVista = (v) => String(v || '').split('|')[1] || '';
// Diferença do tamanho de um arredondamento: confere sem ler nada.
const miudo = (a, b) => 1e-7 * Math.max(1, Math.abs(a), Math.abs(b));

// Apostas desta leitura na moeda do saldo, sem repetir.
function daMoeda(bets, moeda) {
  const porId = new Map();
  for (const b of bets || []) if (b && b.extId != null && chaveMoeda(b.currency) === moeda) porId.set(String(b.extId), b);
  return porId;
}
const temAberta = (porId) => [...porId.values()].some((b) => b.status === 'pendente');

/* ------------------------------------------------------------------
   Conta das apostas de uma leitura (sem ler nada)
   ------------------------------------------------------------------ */
export function aplicar(conc, bets, { now, abertasCompletas, movimentos = [] } = {}) {
  const c = Object.assign({}, conc, { abertas: Object.assign({}, conc.abertas || {}), duvidas: Object.assign({}, conc.duvidas || {}) });
  const feitas = new Set(conc.feitas || []);
  const fora = Object.assign({}, conc.fora || {}), movs = Object.assign({}, conc.movs || {});
  let esperado = num(conc.esperado), ap = num(conc.ap), liq = num(conc.liq), talvez = num(conc.talvez);
  const porId = daMoeda(bets, c.moeda);
  for (const [k, b] of porId) {
    const antes = esperado + talvez;
    const depois = num(b.placedAt) > num(c.em); // feita depois do ponto de partida (o saldo de partida não tinha essa stake)
    const fim = FINAL.has(b.status);
    const stake = num(b.stake);
    const a = c.abertas[k];
    if (a) {
      // Ordem da exchange casada aos pedaços (4casters): a stake cresceu enquanto estava em aberto.
      if (a.s != null && stake > 0 && Math.abs(stake - a.s) > 1e-9) esperado -= stake - a.s;
      if (fim) {
        if (c.duvidas[k]) { talvez += retorno(b); delete c.duvidas[k]; } else esperado += retorno(b);
        liq++;
        delete c.abertas[k];
        feitas.add(k);
      } else c.abertas[k] = { s: stake, m: maximo(b), v: now, c: a.c || now };
    } else if (feitas.has(k)) {
      // já contada nesta conta
    } else if (fim) {
      // Feita e liquidada depois do ponto de partida. (Feita antes e já liquidada: o saldo de partida já tinha o retorno.)
      if (depois) { esperado += retorno(b) - stake; ap++; liq++; feitas.add(k); }
      // Feita pouco antes do ponto de partida e que nenhuma leitura mostrou (MyStake, 5/dez/2026: aposta feita 7 s antes
      // da leitura): a stake já tinha saído do saldo de partida; o retorno pode ter entrado antes ou depois.
      else if (num(c.desde) > 0 && num(b.placedAt) > num(c.desde)) { talvez += retorno(b); liq++; feitas.add(k); }
    } else {
      // Em aberto que a conta ainda não conhecia: a stake sai do saldo, se foi feita depois do ponto de partida.
      if (depois) { esperado -= stake; ap++; }
      c.abertas[k] = { s: stake, m: maximo(b), v: now, c: now };
    }
    if (b.semFicha) fora[b.semFicha] = num(fora[b.semFicha]) + (esperado + talvez - antes);
  }
  // Cassino e "outros" (lidos das transações da casa): cada movimento depois do ponto de partida entra uma vez.
  for (const m of movimentos || []) {
    if (!m || !m.id || chaveMoeda(m.moeda) !== c.moeda || !(num(m.em) > num(c.em)) || movs[m.id] || !Number.isFinite(Number(m.valor))) continue;
    esperado += num(m.valor);
    movs[m.id] = num(m.em);
    const t = m.tipo || 'outro';
    fora[t] = num(fora[t]) + num(m.valor);
  }
  for (const [k, a] of Object.entries(c.abertas)) if (Math.max(num(a.v), num(a.c)) < now - ESQUECER_MS) delete c.abertas[k];
  for (const k of Object.keys(c.duvidas)) if (!c.abertas[k]) delete c.duvidas[k];
  if (abertasCompletas ?? temAberta(porId)) c.listaEm = now;
  return Object.assign(c, { esperado, ap, liq, talvez, feitas: [...feitas], fora, movs });
}

// Quanto o saldo mudou a mais (positivo) ou a menos (negativo) do que as apostas explicam. O retorno das apostas em
// dúvida (talvez) pode já estar no saldo de partida ou não: vale o jeito que deixa a diferença menor.
export function diferenca(c, saldo) {
  const d = (saldo - num(c.saldo)) - num(c.esperado), t = num(c.talvez);
  return t && Math.abs(d - t) < Math.abs(d) ? { valor: d - t, esperado: num(c.esperado) + t } : { valor: d, esperado: num(c.esperado) };
}

// Apostas em aberto que nenhuma leitura recente mostrou: podem ter liquidado sem a gente ver (retorno até m).
export function incerteza(c, now) {
  const ids = [];
  let max = 0;
  for (const [k, a] of Object.entries(c.abertas || {})) {
    if (num(a.v) >= now - RECENTE_MS) continue;
    ids.push(k);
    max += a.m == null ? Infinity : num(a.m);
  }
  return { n: ids.length, max, ids };
}

// Novo ponto de partida: o saldo de agora. em = depois da última aposta lida (relógio da casa um pouco adiantado).
function recomecar(c, saldo, now, bets) {
  const ultima = Math.max(now, ...[...daMoeda(bets, c.moeda).values()].map((b) => num(b.placedAt)));
  return Object.assign({}, c, { saldo, em: ultima, desde: num(c.em), esperado: 0, ap: 0, liq: 0, talvez: 0,
    feitas: (c.feitas || []).slice(-300), fora: {}, movs: {} });
}

/* ------------------------------------------------------------------
   Leituras do Firestore só quando precisa
   ------------------------------------------------------------------ */
// Unidade da banca da conta em R$ (como o app: amount ÷ units; sem banca, a primeira).
export function unidadeDaBanca(doc, bankId) {
  const list = doc && Array.isArray(doc.list) ? doc.list.filter(Boolean) : [];
  const b = list.find((x) => x.id === bankId) || list[0];
  const uv = b ? num(b.amount) / num(b.units) : 0;
  return Number.isFinite(uv) && uv > 0 ? uv : 1;
}

// Meia unidade na moeda da casa. Guardada por 24 h; se a cotação falhar, usa a guardada; sem nenhuma, null.
async function tolerancia(c, { store, account, rate, now }) {
  const guardada = num(c.tol) > 0 ? { tol: c.tol, uv: c.uv, taxa: c.taxa, tolEm: c.tolEm } : null;
  if (guardada && now - num(c.tolEm) < TOL_MS) return guardada;
  try {
    const uv = unidadeDaBanca(await store.setting('banks'), account.bankId);
    const taxa = c.moeda === 'BRL' ? 1 : await rate(c.moeda === 'USD' ? 'USDT' : c.moeda, now - 60000);
    if (!(num(taxa) > 0)) return guardada;
    return { tol: uv / 2 / taxa, uv, taxa, tolEm: now };
  } catch (e) {
    return guardada;
  }
}

// Depósitos e saques registrados no app (settings/houses) para esta casa, do dia do ponto de partida até hoje, na moeda
// da casa. estrito = sem os do dia do ponto de partida (o app guarda só a data: podem ter sido antes da leitura).
async function registrados(c, { store, account, now }) {
  const doc = await store.setting('houses');
  const de = localDate(num(c.em)), ate = localDate(now);
  let valor = 0, estrito = 0, n = 0;
  for (const t of (doc && Array.isArray(doc.txs) ? doc.txs : [])) {
    if (!t || !sameHouse(t.house, account.house)) continue;
    const d = String(t.date || '');
    if (!(d >= de && d <= ate)) continue;
    // Lido da casa na mesma moeda (transacoes.mjs): o valor exato; senão, R$ pela cotação de agora.
    const exato = t.orig && chaveMoeda(t.orig.currency) === c.moeda && num(t.orig.amount) > 0;
    const v = (exato ? num(t.orig.amount) : num(t.amount) / num(c.taxa)) * (t.type === 'saq' ? -1 : 1);
    valor += v; n++;
    if (d > de) estrito += v;
  }
  return { valor, estrito, n };
}

// Primeira vez da conta: o saldo de agora é o ponto de partida. As apostas em aberto desta leitura entram na lista;
// as que o estado tinha em aberto e esta leitura não mostrou também (stake lida da ficha, pelo ID; sem ficha = não sei).
async function inicio({ bets, saldo, moeda, prevSeen, account, store, now, abertasCompletas }) {
  const porId = daMoeda(bets, moeda);
  const c = { moeda, saldo, em: now, esperado: 0, ap: 0, liq: 0, abertas: {}, feitas: [] };
  c.em = recomecar(c, saldo, now, bets).em;
  for (const [k, b] of porId) if (b.status === 'pendente') c.abertas[k] = { s: num(b.stake), m: maximo(b), v: now, c: now };
  const lidas = new Set((bets || []).map((b) => String(b && b.extId)));
  const sumidas = Object.entries(prevSeen || {}).filter(([k, v]) => statusVisto(v) === 'pendente' && !lidas.has(k));
  if (sumidas.length) {
    const idDe = ([k, v]) => { const f = fichaVista(v); return f === '-' ? '' : f || idFixo(account.house, k); };
    let docs = new Map();
    try { docs = await store.getBets(sumidas.map(idDe).filter(Boolean)); } catch (e) { /* sem a ficha: stake desconhecida */ }
    for (const s of sumidas) {
      const d = docs.get(idDe(s));
      if (d && d.orig && d.orig.currency && chaveMoeda(d.orig.currency) !== moeda) continue; // aposta em outra moeda
      // Ficha já com resultado (a casa liquidou numa leitura que o estado não registrou, ou o Lucas deu o resultado):
      // conta como liquidada antes do ponto de partida (aposta antiga que a página não mostra mais não segura a conta).
      if (d && FINAL.has(d.result) && !d.deletedAt) continue;
      const st = d && d.orig && num(d.orig.stake) > 0 ? num(d.orig.stake) : null;
      c.abertas[s[0]] = { s: st, m: st != null && num(d.odd) > 0 ? st * num(d.odd) : null, v: 0, c: now };
    }
  }
  if (abertasCompletas ?? temAberta(porId)) c.listaEm = now;
  return c;
}

/* ------------------------------------------------------------------
   Uma leitura: soma as apostas e, se veio saldo, compara
   ------------------------------------------------------------------ */
// Devolve { conc (para guardar no estado), resultado }. resultado.estado:
//   'sem-saldo' (só somou), 'inicio' (ponto de partida guardado), 'confere', 'explicada' (bateu com depósito/saque
//   registrado no app), 'espera' (leitura incompleta: compara na próxima) ou 'diferenca' (vai para o Telegram).
// Valores em resultado: moeda da casa; sobraBRL e sobraU = a diferença em R$ (cotação de agora) e em unidades.
// movimentos: cassino e "outros" lidos das transações da casa ([{ id, tipo, em, valor (efeito no saldo), moeda }]).
// cassinoVisivel: esta leitura trouxe a lista do cassino da casa (senão o aviso diz que a diferença pode ser turfe ou
// cassino). resultado.fora = quanto turfe/cassino/outros explicam ({ turfe, cassino, outro }, só os que têm valor).
export async function conciliar({ conc, bets = [], balance = null, prevSeen = {}, account = {}, store, rate, now = Date.now(), abertasCompletas,
  movimentos = [], cassinoVisivel = false }) {
  const saldo = balance && balance.amount !== null && balance.amount !== '' && Number.isFinite(Number(balance.amount)) ? Number(balance.amount) : null;
  const moedaSaldo = saldo !== null ? chaveMoeda(balance.currency || account.currency) : '';
  if (!conc || !conc.moeda || (saldo !== null && moedaSaldo !== conc.moeda)) {
    if (saldo === null) return { conc: conc || null, resultado: { estado: 'sem-saldo' } };
    const novo = await inicio({ bets, saldo, moeda: moedaSaldo, prevSeen, account, store, now, abertasCompletas });
    novo.ultima = { em: now, estado: 'inicio', dif: 0, moeda: String(balance.currency || account.currency || moedaSaldo).toUpperCase() };
    return { conc: novo, resultado: { estado: 'inicio' } };
  }
  const c = aplicar(conc, bets, { now, abertasCompletas, movimentos });
  if (saldo === null) return { conc: c, resultado: { estado: 'sem-saldo' } };

  const dif = diferenca(c, saldo), D = dif.valor;
  const base = { moeda: String(balance.currency || account.currency || c.moeda).toUpperCase(), antes: num(c.saldo), depois: saldo,
    desde: num(c.em), esperado: dif.esperado, ap: num(c.ap), liq: num(c.liq), diferenca: D, cassinoVisivel: !!cassinoVisivel };
  const fora = Object.fromEntries(Object.entries(c.fora || {}).filter(([, v]) => Math.abs(num(v)) >= 1e-9));
  if (Object.keys(fora).length) base.fora = fora;
  const fechar = (estado, extra = {}, duvidas = []) => {
    const novo = recomecar(c, saldo, now, bets);
    if (duvidas.length) novo.duvidas = Object.assign({}, novo.duvidas, Object.fromEntries(duvidas.map((k) => [k, 1])));
    const resultado = Object.assign(base, { estado }, extra);
    novo.ultima = { em: now, estado, dif: D, moeda: base.moeda };
    // O aviso fica guardado para os botões da Central (Depósito/Saque/Bônus/Ignorar) acharem os valores.
    if (estado === 'diferenca') {
      novo.aviso = { id: Math.floor(now).toString(36), em: now, sobra: resultado.sobra, moeda: base.moeda, sobraBRL: resultado.sobraBRL,
        sobraU: resultado.sobraU, taxa: c.taxa, antes: base.antes, depois: saldo };
      resultado.avisoId = novo.aviso.id; // os botões da mensagem do PC apontam para este aviso
    }
    return { conc: novo, resultado };
  };
  const esperar = (extra = {}) => {
    c.ultima = { em: now, estado: 'espera', dif: D, moeda: base.moeda };
    return { conc: c, resultado: Object.assign(base, { estado: 'espera' }, extra) };
  };
  if (Math.abs(D) <= miudo(c.saldo, saldo)) return fechar('confere');

  const t = await tolerancia(c, { store, account, rate, now });
  if (!t) return esperar(); // sem a meia unidade (cotação fora do ar): soma e compara na próxima
  Object.assign(c, t);
  if (Math.abs(D) <= c.tol) return fechar('confere');

  // Depósitos e saques registrados no app: vale o jeito que deixa a diferença menor (com ou sem os do dia do ponto de
  // partida, que podem ter sido antes da leitura; ou nenhum, se já entraram numa conta anterior).
  let reg = { valor: 0, estrito: 0, n: 0 };
  try { reg = await registrados(c, { store, account, now }); } catch (e) { /* segue sem eles */ }
  const opcoes = [0];
  if (reg.n) opcoes.push(reg.valor, reg.estrito);
  const registrado = opcoes.reduce((m, x) => (Math.abs(D - x) < Math.abs(D - m) ? x : m), 0);
  const sobra = D - registrado;
  if (Math.abs(sobra) <= c.tol) return fechar(registrado ? 'explicada' : 'confere');

  const inc = incerteza(c, now);
  const listaRecente = num(c.listaEm) >= now - RECENTE_MS;
  const velha = now - num(c.em) > ESPERA_MAX_MS;
  const podeSerAberta = sobra > 0 && sobra <= inc.max + c.tol;
  const podeSerNova = sobra < 0 && !listaRecente;
  if (!velha && (podeSerAberta || podeSerNova)) return esperar({ emAberto: inc.n });

  // Sobrou com apostas em aberto que não apareceram: o retorno delas (até inc.max) pode ser parte disso. Elas viram
  // "dúvida" (quando liquidarem, a conta aceita o retorno dentro ou fora deste saldo).
  const comDuvida = sobra > 0 && inc.n > 0;
  return fechar('diferenca', { registrado, nRegistrados: registrado ? reg.n : 0, sobra, sobraBRL: sobra * c.taxa, sobraU: (sobra * c.taxa) / c.uv,
    forcado: velha && (podeSerAberta || podeSerNova), emAberto: inc.n, maxAberto: comDuvida && Number.isFinite(inc.max) ? inc.max : null },
  comDuvida ? inc.ids : []);
}

// Para o registro do PC (só palavras, nenhum valor).
export function textoConciliacao(r) {
  return ({
    inicio: 'saldo de partida guardado', confere: 'saldo confere', explicada: 'saldo confere com depósito/saque registrado',
    espera: 'conferência do saldo espera a próxima leitura', diferenca: 'diferença no saldo', erro: 'conferência do saldo falhou',
  })[r && r.estado] || '';
}
