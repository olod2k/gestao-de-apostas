// Leituras do /historico e do /abertas com cache no KV (cota grátis do Firestore: 50 mil leituras por dia).
//
// "Marca" dos dados = a ficha mudada por último (updatedAt) + a exclusão mais recente (tombstones) + a banca: 3 leituras.
// Se nada mudou desde a última resposta igual (mesmo período, mesmo dia), a mensagem sai do KV sem ler as fichas.
// O cache vence em 10 min de qualquer jeito (aparelho com relógio atrasado pode gravar um updatedAt "do passado").
import { localDate } from '../../monitor/comum.mjs';
import { historicoTexto, abertasTexto } from '../../monitor/relatorios.mjs';
import { tudoTexto } from './tudo.mjs';

const CACHE_S = 10 * 60;
const DESC = (f) => [{ field: { fieldPath: f }, direction: 'DESCENDING' }];

export async function marcaDosDados(store) {
  const [u, t] = await Promise.all([
    store.queryOrdered({ orderBy: DESC('updatedAt'), limit: 1, select: ['updatedAt'] }),
    store.queryOrdered({ collectionId: 'tombstones', orderBy: DESC('deletedAt'), limit: 1, select: ['deletedAt'] }),
  ]);
  return `${u[0] ? Number(u[0].updatedAt) || 0 : 0}-${t[0] ? Number(t[0].deletedAt) || 0 : 0}`;
}

// Resumo curto de um objeto (para a marca mudar quando a banca muda: unidade nova muda as contas em u).
export function resumoJSON(o) {
  const s = JSON.stringify(o ?? null);
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 0).toString(36);
}

// gerar() devolve o valor a guardar; valor com completo === false não vai para o cache.
export async function comCache(kv, chave, marca, gerar) {
  const c = await kv.get('cache:' + chave);
  if (c && c.marca === marca) return Object.assign({}, c.valor, { doCache: true });
  const valor = await gerar();
  if (valor && valor.completo !== false) await kv.put('cache:' + chave, { marca, valor }, CACHE_S);
  return valor;
}

// store com settings/banks já lido (o relatorios.mjs lê de novo; aqui não gasta outra leitura).
const comBanca = (store, banksDoc) => Object.assign({}, store, { setting: (n) => (n === 'banks' ? banksDoc : store.setting(n)) });

// /historico: Hoje, Semana e 30 dias pelas fichas do período (consulta por data); Tudo pela soma do Firestore.
export async function historico(ctx, chave) {
  const store = await ctx.store();
  const now = ctx.now();
  const [banksDoc, marca] = await Promise.all([store.setting('banks'), marcaDosDados(store)]);
  return comCache(ctx.kv, `hist:${chave}:${localDate(now)}`, `${marca}|${resumoJSON(banksDoc)}`, () => (chave === 'tudo'
    ? tudoTexto({ store, banksDoc, kv: ctx.kv, contador: ctx.contador, now })
    : historicoTexto({ store: comBanca(store, banksDoc), chave, now })));
}

// /abertas: só as fichas pendentes (uma consulta).
export async function abertas(ctx) {
  const store = await ctx.store();
  const now = ctx.now();
  const [banksDoc, marca] = await Promise.all([store.setting('banks'), marcaDosDados(store)]);
  return comCache(ctx.kv, `abertas:${localDate(now)}`, `${marca}|${resumoJSON(banksDoc)}`,
    () => abertasTexto({ store: comBanca(store, banksDoc), now }));
}
