// Juntar fichas duplicadas (pedido do Lucas, 5/dez/2026). Coletor nenhum junta nem apaga ficha sozinho: quando a mesma
// aposta ficou em duas fichas (ex.: a dele e a "ext-…" que o coletor criou com "conferir" por não ter certeza, ou duas
// cópias de uma importação), a junção é feita por aqui, e só grava depois do OK dele.
//
//   node juntar-duplicadas.mjs --apagar <id>,<id> --manter <id>,<id>             → prévia (não grava nada)
//   node juntar-duplicadas.mjs --apagar <id>,<id> --manter <id>,<id> --aplicar   → grava
// (o robo/juntar-duplicadas.ps1 passa o login do app; os pares vão na ordem: 1º apagar com 1º manter…)
//
// Em cada par:
//  - Se a ficha que sai é a ligada à casa (tem extId) e a que fica não é, a que fica recebe o que veio da casa: extId,
//    conta, orig, stake exata, odd, resultado (se a casa ainda está pendente e o Lucas já deu o resultado, fica o dele)
//    e cashout, com o lucro refeito. Evento, mercado, data, banca, tipster e observação continuam os dela.
//  - Senão (duas cópias sem extId, ou a que fica já é a ligada à casa), a que fica não muda.
//  - A que fica perde o selo "conferir" (o Lucas conferiu ao aprovar).
//  - A que sai é EXCLUÍDA DE VEZ (não há lixeira), com o registro de exclusão (tombstones/{id}) para os aparelhos
//    apagarem também.
//  - O monitor/state passa a apontar a aposta da casa para a ficha que fica: a próxima leitura atualiza ela e não
//    recria a outra. (Rodar fora de uma leitura: a leitura grava o estado inteiro da conta no fim.)
// Recusa o par (e não grava nada) se uma das fichas não existe, se são a mesma, se são de casas diferentes ou se as
// duas estão ligadas a apostas diferentes na casa.
// Leituras: as fichas dos pares (pelo ID) e o monitor/state. Nunca lê o histórico inteiro.
import { pathToFileURL } from 'node:url';
import { signIn, openRestStore } from './firestore-rest.mjs';
import { describe } from './cloudbet.mjs';
import { FINAL, calcProfit, sameHouse, idFixo, enc, dec } from './comum.mjs';

const num = (v, d = 2) => (Number(v) || 0).toLocaleString('pt-BR', { minimumFractionDigits: d, maximumFractionDigits: d });
const RES = { pendente: 'pendente', win: 'green', loss: 'red', halfwin: 'meio green', halfloss: 'meio red', void: 'devolvida', cashout: 'cashout' };
const dataBR = (iso) => (iso ? String(iso).split('-').reverse().join('/') : '—');
const evento = (b) => b.teams || [b.team1, b.team2].filter(Boolean).join(' x ') || '—';
export const linhaFicha = (b) => `${b.id}  ${dataBR(b.date)} · ${b.bookie || '—'} · ${evento(b)} · ${b.market || '—'} · R$ ${num(b.stake)} @${num(b.odd)} · ${RES[b.result] || b.result}` +
  (b.extId ? ` · ligada à casa (${b.extId})` : '') + (b.review === 'conferir' ? ' · conferir' : '');

// Lê os pares da linha de comando: --apagar a,b --manter x,y (vírgulas ou argumentos repetidos).
export function lerPares(argv) {
  const lista = (flag) => argv.flatMap((a, i) => (argv[i - 1] === flag ? String(a).split(',') : [])).map((s) => s.trim()).filter(Boolean);
  const apagar = lista('--apagar'), manter = lista('--manter');
  if (!apagar.length || apagar.length !== manter.length) return null;
  return apagar.map((a, i) => ({ apagar: a, manter: manter[i] }));
}

// O que fazer em cada par (sem gravar). Devolve { pares: [{apagar, manter, campos, remover, erro?}], erros }.
export function planejar(pares, fichas, now = Date.now()) {
  const out = [];
  const usados = new Set();
  for (const p of pares) {
    const a = fichas.get(p.apagar), m = fichas.get(p.manter);
    const r = { apagar: a || { id: p.apagar }, manter: m || { id: p.manter }, campos: null, remover: [] };
    if (!a || !m) r.erro = `não existe: ${[!a && p.apagar, !m && p.manter].filter(Boolean).join(' e ')}`;
    else if (a.id === m.id) r.erro = 'a ficha que sai e a que fica são a mesma';
    else if (usados.has(a.id) || usados.has(m.id)) r.erro = 'ficha repetida em outro par';
    else if (!sameHouse(a.bookie, m.bookie)) r.erro = `casas diferentes (${a.bookie || '—'} e ${m.bookie || '—'})`;
    else if (a.extId && m.extId && String(a.extId) !== String(m.extId)) r.erro = 'as duas estão ligadas a apostas diferentes na casa';
    if (!r.erro) {
      usados.add(a.id); usados.add(m.id);
      const campos = { updatedAt: now };
      if (a.extId && !m.extId) {
        Object.assign(campos, { extId: a.extId });
        for (const k of ['account', 'orig', 'stake', 'odd']) if (a[k] !== undefined && a[k] !== null) campos[k] = a[k];
        // Casa ainda pendente e o Lucas já deu o resultado: fica o dele (igual ao coletor).
        const result = a.result === 'pendente' && FINAL.has(m.result) ? m.result : a.result;
        const cashout = result !== 'cashout' ? undefined : result === a.result && a.cashout !== undefined ? a.cashout : m.cashout;
        campos.result = result;
        if (cashout !== undefined) campos.cashout = cashout;
        else if (m.cashout !== undefined) r.remover.push('cashout');
        campos.profit = calcProfit(campos.stake ?? m.stake, campos.odd ?? m.odd, result, cashout);
      }
      if (m.review !== undefined) r.remover.push('review');
      r.campos = campos;
    }
    out.push(r);
  }
  return { pares: out, erros: out.filter((r) => r.erro).length };
}

// Estado do monitor: aposta da casa (extId da ficha que sai) que apontava para ela passa a apontar para a que fica.
// Devolve { chave: valorNovo } só das contas que mudam.
export function estadoNovo(state, pares) {
  const mudou = {};
  for (const { apagar: a, manter: m, erro } of pares) {
    if (erro || !a.extId) continue;
    for (const [chave, v] of Object.entries(state || {})) {
      const seen = v && typeof v === 'object' && v.seen;
      if (!seen || seen[a.extId] === undefined) continue;
      const { s, id } = dec(seen[a.extId]);
      const aponta = id ? id === a.id : idFixo(a.bookie, a.extId) === a.id;
      if (!aponta) continue;
      const atual = mudou[chave] || Object.assign({}, v, { seen: Object.assign({}, seen) });
      atual.seen[a.extId] = enc(s, m.id);
      mudou[chave] = atual;
    }
  }
  return mudou;
}

export async function main(argv = process.argv.slice(2), env = process.env, deps = {}) {
  const log = deps.log || console.log;
  const aplicar = argv.includes('--aplicar');
  const pares = lerPares(argv);
  if (!pares) { log('Use: --apagar <id>[,<id>…] --manter <id>[,<id>…] (mesma quantidade, na mesma ordem).'); return 2; }
  let store = deps.store;
  if (!store) {
    if (!(env.FIREBASE_EMAIL && env.FIREBASE_PASSWORD)) { log('Login do app não encontrado: rode pelo robo/juntar-duplicadas.ps1.'); return 1; }
    store = openRestStore(await signIn({ email: env.FIREBASE_EMAIL, password: env.FIREBASE_PASSWORD }));
  }
  const now = deps.now || Date.now();
  const fichas = await store.getBets(pares.flatMap((p) => [p.apagar, p.manter]));
  const plano = planejar(pares, fichas, now);
  plano.pares.forEach((r, i) => {
    log(`${i + 1}) ${r.erro ? 'NÃO DÁ: ' + r.erro : 'Juntar'}`);
    const mostra = (b) => (fichas.has(b.id) ? linhaFicha(b) : `${b.id} (não existe)`);
    log(`   fica: ${mostra(r.manter)}`);
    log(`   sai (excluída de vez): ${mostra(r.apagar)}`);
    if (!r.erro && r.campos.extId) {
      const c = r.campos;
      log(`   a que fica recebe da casa: ${[`ligação ${c.extId}`, c.account && `conta "${c.account}"`, c.stake !== undefined && `stake R$ ${num(c.stake)}`,
        c.odd !== undefined && `odd ${num(c.odd)}`, `resultado ${RES[c.result] || c.result}`, c.cashout !== undefined && `cashout R$ ${num(c.cashout)}`,
        `lucro R$ ${num(c.profit)}`].filter(Boolean).join(', ')}`);
    }
  });
  if (plano.erros) { log(`${plano.erros} par(es) com problema: nada foi gravado. Confira os IDs.`); return 1; }
  const state = plano.pares.some((r) => r.apagar.extId) ? await store.state() : {};
  const novo = estadoNovo(state, plano.pares);
  Object.keys(novo).forEach((k) => log(`   monitor/state: ${k} passa a apontar para a ficha que fica.`));
  if (!aplicar) { log('Prévia: nada foi gravado. Com o OK do Lucas, rode de novo com -Aplicar.'); return 0; }
  for (const r of plano.pares) {
    store.update(r.manter.id, r.campos, r.remover);
    store.deleteBet(r.apagar.id, { now });
  }
  Object.entries(novo).forEach(([k, v]) => store.saveState(k, v));
  await store.commit();
  log(`${plano.pares.length} par(es) juntado(s): ${plano.pares.length} ficha(s) excluída(s) de vez.`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then((code) => process.exit(code), (e) => { console.log('Falhou: ' + describe(e) + '.'); process.exit(1); });
}
