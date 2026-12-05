// Correção única (pedido do Lucas, dez/2026): as fichas criadas pelos coletores antes da mudança estão com a data em
// que a aposta foi feita; a regra nova é a data do jogo (na múltipla, a do último jogo). Este programa mostra quais
// datas mudariam e só grava quando o Lucas confirma.
//
//   node corrigir-datas.mjs             → só mostra o que mudaria (não grava nada no app)
//   node corrigir-datas.mjs --aplicar   → guarda um backup { id: data antiga } em MONITOR_BACKUP_ARQUIVO e grava só
//                                         date e updatedAt (os outros aparelhos recebem pela sincronização)
// Só mexe em ficha criada por coletor (ID "ext-…"), sem deletedAt (lixeira antiga). Fichas que o Lucas fez e que um coletor só ligou
// à aposta da casa ficam com a data que ele escreveu. O createdAt não muda (limites e unidade pela hora da aposta).
//
// De onde vêm as datas dos jogos:
//   - Cloudbet (CLOUDBET_API_KEY): o histórico dos últimos 90 dias e o feed de cada jogo, lidos de novo agora;
//   - 4casters (FOURCASTERS_API_KEY): todas as ordens desde a abertura da conta, lidas de novo agora;
//   - casas da extensão (Stake, Duel, Weiss, Betrebels, Melbet): o datas-jogos.json, que cada leitura vai enchendo.
//     Aposta que a página da casa não mostra mais (ex.: Weiss com mais de 10 dias) fica com a data que tem.
// Acesso: FIREBASE_EMAIL e FIREBASE_PASSWORD (login do app; o robo/corrigir-datas.ps1 tira do cofre do Windows).
// Roda só no PC (a saída mostra os jogos).
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { signIn, openRestStore } from './firestore-rest.mjs';
import { describe, makeClient as clienteCloudbet, datasDosJogos as datasCloudbet } from './cloudbet.mjs';
import { makeClient as cliente4casters, datasDosJogos as datas4casters } from './4casters.mjs';
import { arquivoDatas, lerDatasJogos, guardarDatasJogos } from './datas.mjs';

const pasta = (env) => env.MONITOR_PASTA || path.join(env.LOCALAPPDATA || '.', 'GestaoApostas');
const br = (iso) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;

export async function main(argv = process.argv.slice(2), env = process.env, deps = {}) {
  const log = deps.log || console.log;
  const aplicar = argv.includes('--aplicar');
  let store = deps.store;
  if (!store) {
    if (!(env.FIREBASE_EMAIL && env.FIREBASE_PASSWORD)) { log('Login do app não encontrado: rode pelo robo/corrigir-datas.ps1.'); return 1; }
    store = openRestStore(await signIn({ email: env.FIREBASE_EMAIL, password: env.FIREBASE_PASSWORD }));
  }
  const arquivo = deps.arquivo || arquivoDatas(pasta(env));
  const datas = lerDatasJogos(arquivo);
  const contas = ((await store.monitorSettings()) || {}).accounts || [];

  // Cloudbet e 4casters: lidas de novo agora (só leitura).
  const cloud = contas.find((a) => a && /cloud\s*bet/i.test(a.house || '') && a.collector === 'api');
  if (cloud && (env.CLOUDBET_API_KEY || deps.cloudbet)) {
    try {
      const fetchFn = env.MONITOR_DNS === '1' ? (await import('./rede.mjs')).makeFetch() : undefined;
      Object.assign(datas, await datasCloudbet(deps.cloudbet || clienteCloudbet(env.CLOUDBET_API_KEY, fetchFn), cloud.house));
    } catch (e) { log('Cloudbet não lida agora: ' + describe(e) + '. As fichas dela ficam de fora desta vez.'); }
  }
  const quatro = contas.find((a) => a && /4\s*casters/i.test(a.house || '') && a.collector === 'api');
  if (quatro && (env.FOURCASTERS_API_KEY || deps.fourcasters)) {
    try {
      Object.assign(datas, await datas4casters(deps.fourcasters || cliente4casters(env.FOURCASTERS_API_KEY), quatro.house));
    } catch (e) { log('4casters não lida agora: ' + describe(e) + '. As fichas dela ficam de fora desta vez.'); }
  }
  guardarDatasJogos(arquivo, datas);

  const ids = Object.keys(datas).filter((id) => /^ext-/.test(id));
  const docs = ids.length ? await store.getBets(ids) : new Map();
  const mudar = [...docs.values()]
    .filter((d) => d && /^ext-/.test(d.id) && !d.deletedAt && datas[d.id] && d.date !== datas[d.id])
    .map((d) => ({ id: d.id, antes: d.date || '', depois: datas[d.id], casa: d.bookie || '', jogo: d.teams || d.team1 || '', result: d.result }))
    .sort((a, b) => (a.antes < b.antes ? -1 : a.antes > b.antes ? 1 : a.casa.localeCompare(b.casa)));
  const total = [...docs.values()].filter((d) => d && !d.deletedAt).length;
  log(`${total} fichas de coletor com a data do jogo conhecida; ${mudar.length} mudariam de data.`);
  for (const m of mudar) log(`  ${m.casa} · ${m.jogo} · ${br(m.antes)} → ${br(m.depois)}${m.result === 'pendente' ? ' (em aberto)' : ''}`);
  if (!aplicar) { log('Prévia: nada foi gravado.'); return 0; }
  if (!mudar.length) { log('Nada a corrigir.'); return 0; }
  const backup = deps.backupFile || env.MONITOR_BACKUP_ARQUIVO;
  if (!backup) { log('Sem arquivo de backup (MONITOR_BACKUP_ARQUIVO): nada foi gravado.'); return 1; }
  fs.writeFileSync(backup, JSON.stringify(Object.fromEntries(mudar.map((m) => [m.id, m.antes])), null, 1));
  const now = deps.now || Date.now();
  mudar.forEach((m) => store.update(m.id, { date: m.depois, updatedAt: now }));
  await store.commit();
  log(`${mudar.length} datas corrigidas. Backup das antigas: ${backup}`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then((code) => process.exit(code), (e) => { console.log('Falhou: ' + describe(e) + '.'); process.exit(1); });
}
