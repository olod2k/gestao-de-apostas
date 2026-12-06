// "Tudo" do /historico pela soma e contagem do próprio Firestore (aggregation), sem ler as fichas
// (docs/monitor.md, "Central no Cloudflare"). Cada consulta de soma/contagem custa 1 leitura a cada 1.000 fichas
// (mínimo 1), então o "Tudo" custa umas 30 leituras, cresça o histórico quanto crescer.
//
// O que o Firestore deixa (testado em 6/dez/2026): contagem com filtro funciona sem nada; soma com filtro, ou duas somas
// na mesma consulta, pedem índice composto (firestore.indexes.json, publicado com firebase deploy --only firestore:indexes).
//
// Contas iguais às do app (stats): acerto = greens ÷ (greens + reds), meio green conta como green; ROI = lucro ÷ stake das
// liquidadas; unidades pela unidade que valia quando a ficha foi registrada (hist da banca, faixas de createdAt).
// As fichas em aberto e as "para conferir" são poucas: essas são lidas (openBets, betsToReview), como no /abertas.
//
// Limite do plano grátis do Worker: 50 pedidos para fora por execução. As casas (lista guardada no KV por 24 h, achada
// pulando de casa em casa no índice de "bookie", 1 leitura por casa) usam 1 consulta cada (+1 por troca de unidade);
// se não couber, as menores vão para "Outras casas" (a conta do total continua exata).
import { toValue } from '../../monitor/firestore-rest.mjs';
import { makeBanks, esc, num, brlS, uS, plural, cut } from '../../monitor/formato.mjs';
import { blocoGeral } from '../../monitor/relatorios.mjs';

export const LIMITE_PEDIDOS = 50;
const RESERVA = 6; // Telegram (resposta, botões) e folga
const CASAS_MS = 24 * 3600e3;
const MAX_CASAS = 45;

const COUNT = { count: {} };
const SUM = (f) => ({ sum: { field: { fieldPath: f } } });
const valores = (xs) => ({ arrayValue: { values: xs.map(toValue) } });
const n0 = (v) => Number(v) || 0;
const dma = (iso) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;
const pct = (v) => (v > 0.04 ? '+' : v < -0.04 ? '-' : '') + num(Math.abs(v), 1) + '%';
export const chaveCasa = (nome) => String(nome ?? '').trim().toLowerCase();

function filtros(store) {
  const e = (...fs) => {
    const x = fs.filter(Boolean);
    return !x.length ? null : x.length === 1 ? x[0] : { compositeFilter: { op: 'AND', filters: x } };
  };
  return { ff: store.fieldFilter, e };
}

// Lista das casas (nomes como estão nas fichas), pulando de uma para a próxima no índice de "bookie": 1 leitura por casa.
// Só nomes em texto; ficha sem casa entra no resto ("Outras casas").
export async function listarCasas(store, max = MAX_CASAS) {
  const nomes = [];
  let ultimo = null;
  for (let i = 0; i < max; i++) {
    const where = store.fieldFilter('bookie', ultimo === null ? 'GREATER_THAN_OR_EQUAL' : 'GREATER_THAN', toValue(ultimo === null ? '' : ultimo));
    const r = await store.queryOrdered({ where, orderBy: [{ field: { fieldPath: 'bookie' }, direction: 'ASCENDING' }], limit: 1, select: ['bookie'] });
    if (!r.length || typeof r[0].bookie !== 'string') break;
    ultimo = r[0].bookie;
    nomes.push(ultimo);
  }
  return nomes;
}

// Agrupa os nomes como o bot faz (sem diferença de maiúsculas e espaços): [{ chave, nomes }].
export function agruparCasas(nomes) {
  const g = new Map();
  for (const n of nomes) {
    const k = chaveCasa(n);
    if (!g.has(k)) g.set(k, { chave: k, nomes: [] });
    g.get(k).nomes.push(n);
  }
  return [...g.values()];
}

// Lista guardada no KV (24 h). Também usada pelo agendamento, que renova antes de vencer.
export async function casasGuardadas(kv) { return (await kv.get('casas')) || null; }
export async function renovarCasas(store, kv, now) {
  const grupos = agruparCasas(await listarCasas(store));
  const antes = (await casasGuardadas(kv)) || {};
  const n = Object.fromEntries((antes.grupos || []).map((g) => [g.chave, g.n || 0]));
  const salvo = { at: now, grupos: grupos.map((g) => ({ chave: g.chave, nomes: g.nomes, n: n[g.chave] || 0 })) };
  await kv.put('casas', salvo);
  return salvo;
}

// Unidade atual e trocas (hist) de uma banca, em ordem.
function faixas(banca) {
  const hist = ((banca && banca.hist) || []).filter((h) => Number(h.until) > 0).slice().sort((a, b) => a.until - b.until);
  const atual = (n0(banca && banca.amount) / n0(banca && banca.units)) || 1;
  return { hist, atual };
}
// Lucro em unidades de um recorte: lucro de cada faixa de createdAt ÷ a unidade daquela faixa.
function lucroEmU(p, cum, banca) {
  const { hist, atual } = faixas(banca);
  let u = 0, antes = 0;
  for (const h of hist) { const c = n0(cum[h.until]); u += (c - antes) / (n0(h.uv) || 1); antes = c; }
  return u + (p - antes) / atual;
}

// Contas de um recorte (todas as fichas ou uma banca): contagens, somas e o lucro por faixa de unidade.
async function somarRecorte(store, base, untils) {
  const { ff, e } = filtros(store);
  const pedidos = [
    store.aggregate(base, { n: COUNT }),
    store.aggregate(base, { p: SUM('profit') }),
    store.aggregate(base, { s: SUM('stake') }),
    store.aggregate(e(base, ff('result', 'IN', valores(['win', 'halfwin']))), { n: COUNT }),
    store.aggregate(e(base, ff('result', 'IN', valores(['loss', 'halfloss']))), { n: COUNT }),
    store.aggregate(e(base, ff('result', 'EQUAL', toValue('cashout'))), { n: COUNT }),
    ...untils.map((u) => store.aggregate(e(base, ff('createdAt', 'LESS_THAN', toValue(u))), { p: SUM('profit') })),
  ];
  const [n, p, s, g, r, c, ...cums] = await Promise.all(pedidos);
  return { n: n.n, p: p.p, s: s.s, g: g.n, r: r.n, c: c.n, cum: Object.fromEntries(untils.map((u, i) => [u, cums[i].p])) };
}
const menos = (a, b) => ({
  n: a.n - b.n, p: a.p - b.p, s: a.s - b.s, g: a.g - b.g, r: a.r - b.r, c: a.c - b.c,
  cum: Object.fromEntries(Object.keys(a.cum).map((u) => [u, n0(a.cum[u]) - n0(b.cum[u])])),
});

// Estatística no formato do contas() do relatorios.mjs (blocoGeral).
function estat(agg, { pend, rev, banca, banks }) {
  const abertoR = pend.reduce((t, b) => t + n0(b.stake), 0);
  const abertoU = pend.reduce((t, b) => t + banks.uOf(b, b.stake), 0);
  const pendP = pend.reduce((t, b) => t + n0(b.profit), 0);
  const pendPU = pend.reduce((t, b) => t + banks.uOf(b, b.profit), 0);
  const aberto = pend.length;
  const liquidadas = Math.max(0, agg.n - aberto);
  const lucro = agg.p - pendP;
  const stake = agg.s - abertoR;
  const lucroU = banca ? lucroEmU(agg.p, agg.cum, banca) - pendPU : null;
  const g = agg.g || 0, r = agg.r || 0;
  return {
    n: agg.n, green: g, red: r, cashout: agg.c || 0, devolvida: Math.max(0, liquidadas - g - r - (agg.c || 0)), aberto, abertoR, abertoU,
    stake, lucro, lucroU, conferir: rev.length, liquidadas,
    roi: stake > 0.004 ? lucro / stake * 100 : null, acerto: g + r ? g / (g + r) * 100 : null,
  };
}

function linhaCasaTudo(nome, s, comU) {
  const p = [plural(s.n, 'aposta', 'apostas')];
  if (s.liquidadas) p.push(comU && s.lucroU != null ? `${brlS(s.lucro)} (${uS(s.lucroU)})` : brlS(s.lucro));
  if (s.roi != null) p.push(`ROI ${pct(s.roi)}`);
  if (s.aberto) p.push(`${s.aberto} em aberto`);
  if (s.conferir) p.push(`${s.conferir} p/ conferir`);
  return `• <b>${esc(nome)}</b>: ${p.join(' · ')}`;
}

// Monta o "Tudo". contador = pedidos para fora já feitos nesta execução (limite do plano grátis).
// Devolve { texto, n, completo } (completo = todas as casas couberam; incompleto não vai para o cache).
export async function tudoTexto({ store, banksDoc, kv, contador = { n: 0 }, now = Date.now() }) {
  const banks = makeBanks(banksDoc);
  const { ff } = filtros(store);
  const untils = [...new Set(banks.list.flatMap((b) => faixas(b).hist.map((h) => Number(h.until))))].sort((a, b) => a - b);
  const outras = banks.list.slice(1);

  // Fichas em aberto e para conferir (poucas), a primeira data e as contas de cada banca.
  const [pendAll, revAll, primeira, total, ...porBanca] = await Promise.all([
    store.openBets(), store.betsToReview(),
    store.queryOrdered({ where: ff('date', 'GREATER_THAN_OR_EQUAL', toValue('0')), orderBy: [{ field: { fieldPath: 'date' }, direction: 'ASCENDING' }], limit: 1, select: ['date'] }),
    somarRecorte(store, null, untils),
    ...outras.map((b) => somarRecorte(store, ff('bankId', 'EQUAL', toValue(b.id)), untils)),
  ]);
  const pend = pendAll.filter((b) => !b.deletedAt && b.result === 'pendente');
  const rev = revAll.filter((b) => !b.deletedAt);
  const aggBanca = new Map(outras.map((b, i) => [b.id, porBanca[i]]));
  aggBanca.set(banks.list[0].id, porBanca.reduce((a, b) => menos(a, b), total)); // ficha sem banca = a primeira, como no app

  const desde = primeira[0] && primeira[0].date ? `desde ${dma(String(primeira[0].date))}` : '';
  const blocos = [`📊 <b>Histórico: Tudo</b>${desde ? '\n' + desde : ''}`];
  if (!total.n) blocos.push('Nenhuma aposta ainda.');
  const multi = banks.list.length > 1;
  for (const banca of banks.list) {
    const agg = aggBanca.get(banca.id);
    if (!agg || agg.n <= 0) continue;
    const s = estat(agg, { pend: pend.filter((b) => banks.bankOf(b) === banca.id), rev: rev.filter((b) => banks.bankOf(b) === banca.id), banca, banks });
    blocos.push((multi ? `🏦 <b>${esc(banks.name(banca.id))}</b>\n` : '') + blocoGeral(s));
  }

  // Por casa. Com várias bancas, as casas vêm juntas e só em R$ (cada banca tem a sua unidade).
  let completo = true;
  let casas = await casasGuardadas(kv);
  const sobra = () => LIMITE_PEDIDOS - RESERVA - contador.n;
  if ((!casas || now - n0(casas.at) > CASAS_MS) && sobra() > ((casas && casas.grupos.length) || 12) + 4) {
    casas = await renovarCasas(store, kv, now);
  }
  const linhas = [];
  if (total.n && casas && casas.grupos.length) {
    const custo = 1 + (multi ? 0 : untils.length);
    const ordem = casas.grupos.slice().sort((a, b) => n0(b.n) - n0(a.n));
    const cabem = Math.max(0, Math.floor(sobra() / custo));
    const feitas = ordem.slice(0, cabem);
    if (feitas.length < ordem.length) completo = false;
    const { e } = filtros(store);
    const res = await Promise.all(feitas.map(async (g) => {
      const base = g.nomes.length === 1 ? ff('bookie', 'EQUAL', toValue(g.nomes[0])) : ff('bookie', 'IN', valores(g.nomes.slice(0, 30)));
      const [a, ...cums] = await Promise.all([
        store.aggregate(base, { n: COUNT, s: SUM('stake'), p: SUM('profit') }),
        ...(multi ? [] : untils.map((u) => store.aggregate(e(base, ff('createdAt', 'LESS_THAN', toValue(u))), { p: SUM('profit') }))),
      ]);
      return { g, agg: { n: a.n, s: a.s, p: a.p, g: 0, r: 0, c: 0, cum: Object.fromEntries((multi ? [] : untils).map((u, i) => [u, cums[i].p])) } };
    }));
    let soma = { n: 0, s: 0, p: 0, g: 0, r: 0, c: 0, cum: Object.fromEntries(untils.map((u) => [u, 0])) };
    const stats = [];
    for (const { g, agg } of res) {
      if (agg.n <= 0) continue;
      const s = estat(agg, { pend: pend.filter((b) => chaveCasa(b.bookie) === g.chave), rev: rev.filter((b) => chaveCasa(b.bookie) === g.chave), banca: multi ? null : banks.list[0], banks });
      stats.push({ nome: g.chave ? g.nomes[0].trim() : 'Sem casa', s, k: g.chave });
      soma = { n: soma.n + agg.n, s: soma.s + agg.s, p: soma.p + agg.p, g: 0, r: 0, c: 0, cum: Object.fromEntries(untils.map((u) => [u, n0(soma.cum[u]) + n0(agg.cum[u])])) };
    }
    stats.sort((a, b) => b.s.n - a.s.n || a.nome.localeCompare(b.nome, 'pt-BR'));
    linhas.push(...stats.map((x) => linhaCasaTudo(x.nome, x.s, !multi)));
    // O resto (casas que não couberam e fichas sem casa) sai da conta do total, que é exata.
    const resto = menos(Object.assign({}, total, { g: 0, r: 0, c: 0 }), soma);
    if (resto.n > 0) {
      const feitasK = new Set(stats.map((x) => x.k));
      const s = estat(resto, { pend: pend.filter((b) => !feitasK.has(chaveCasa(b.bookie))), rev: rev.filter((b) => !feitasK.has(chaveCasa(b.bookie))), banca: multi ? null : banks.list[0], banks });
      const nOutras = ordem.length - feitas.length;
      linhas.push(linhaCasaTudo(nOutras ? `Outras ${plural(nOutras, 'casa', 'casas')}` : 'Outras / sem casa', s, !multi));
      // Sobrou ficha numa casa que não está na lista: a lista está velha (casa nova); a próxima vez procura de novo.
      if (!nOutras && now - n0(casas.at) > 3600e3) await kv.put('casas', Object.assign({}, casas, { at: 0 }));
    }
    // Guarda quantas apostas cada casa tem, para a ordem da próxima vez (as maiores primeiro, se não couber tudo).
    const nPor = Object.fromEntries(stats.map((x) => [x.k, x.s.n]));
    if (stats.some((x) => n0((casas.grupos.find((g) => g.chave === x.k) || {}).n) !== x.s.n)) {
      await kv.put('casas', Object.assign({}, casas, { grupos: casas.grupos.map((g) => Object.assign({}, g, { n: nPor[g.chave] ?? g.n ?? 0 })) }));
    }
  } else if (total.n) completo = false;
  if (linhas.length) blocos.push('<b>Por casa</b>\n' + linhas.join('\n') + (multi ? '\n<i>Com várias bancas, as casas vêm em R$ (cada banca tem a sua unidade).</i>' : ''));
  else if (total.n) blocos.push('<i>Por casa: não coube nesta vez; toque em Tudo de novo.</i>');
  blocos.push('<i>Acerto por casa: nos outros períodos.</i>');
  return { texto: cut(blocos.join('\n\n')), n: total.n, completo };
}
