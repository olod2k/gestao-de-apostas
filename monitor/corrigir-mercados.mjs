// Correção única (pedido do Lucas, 4/dez/2026): fichas da Cloudbet gravadas com o nome da seleção em "molde"
// (ex.: "Winning method: outcome=%7B%7Bhome%7D%7D%20by%20ko") passam a ter o texto certo pelos times da própria ficha
// ("Winning method: Magomed Tuchalov by ko"). O leitor da Cloudbet já monta certo daqui para frente (nomeDaSelecao).
//
//   node corrigir-mercados.mjs             → só mostra o que mudaria (não grava nada no app)
//   node corrigir-mercados.mjs --aplicar   → guarda um backup { id: mercado antigo } em MONITOR_BACKUP_ARQUIVO e grava
//                                            só market e updatedAt (os outros aparelhos recebem pela sincronização)
// Só mexe em ficha da Cloudbet sem deletedAt (lixeira antiga) cujo mercado ainda está com o molde (se o Lucas já reescreveu, fica).
// Ficha sem os dois times (não dá para saber quem é {{home}}) fica como está e aparece na lista.
// Acesso: FIREBASE_EMAIL e FIREBASE_PASSWORD (login do app; o robo/corrigir-mercados.ps1 tira do cofre do Windows).
// Roda só no PC (a saída mostra os jogos). Lê só as fichas com o nome da casa das contas da Cloudbet (o coletor grava
// bookie = nome da casa da conta), não o histórico inteiro: gasta pouco da cota grátis de leituras do Firestore.
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { signIn, openRestStore } from './firestore-rest.mjs';
import { describe, temMolde, consertarMercado } from './cloudbet.mjs';

const br = (iso) => (iso ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}` : 'sem data');

export async function main(argv = process.argv.slice(2), env = process.env, deps = {}) {
  const log = deps.log || console.log;
  const aplicar = argv.includes('--aplicar');
  let store = deps.store;
  if (!store) {
    if (!(env.FIREBASE_EMAIL && env.FIREBASE_PASSWORD)) { log('Login do app não encontrado: rode pelo robo/corrigir-mercados.ps1.'); return 1; }
    store = openRestStore(await signIn({ email: env.FIREBASE_EMAIL, password: env.FIREBASE_PASSWORD }));
  }
  const contas = ((await store.monitorSettings()) || {}).accounts || [];
  const casas = [...new Set(['Cloudbet', ...contas.filter((a) => a && /cloud\s*bet/i.test(a.house || '')).map((a) => String(a.house))])];
  const lidas = new Map();
  for (const casa of casas) (await store.betsOfHouse(casa)).forEach((d) => lidas.set(d.id, d));
  const comMolde = [...lidas.values()]
    .filter((d) => d && !d.deletedAt && /cloud\s*bet/i.test(d.bookie || '') && temMolde(d.market))
    .map((d) => ({ id: d.id, antes: d.market, depois: consertarMercado(d.market, d), date: d.date || '', jogo: d.teams || d.team1 || '', result: d.result }))
    .sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
  const mudar = comMolde.filter((m) => m.depois && m.depois !== m.antes);
  const ficam = comMolde.filter((m) => !(m.depois && m.depois !== m.antes));
  log(`${comMolde.length} fichas da Cloudbet com o mercado em código; ${mudar.length} podem ser corrigidas.`);
  for (const m of mudar) log(`  ${br(m.date)} · ${m.jogo}${m.result === 'pendente' ? ' (em aberto)' : ''}\n      "${m.antes}"\n    → "${m.depois}"`);
  for (const m of ficam) log(`  Fica como está (sem os dois times na ficha): ${br(m.date)} · ${m.jogo} · "${m.antes}"`);
  if (!aplicar) { log('Prévia: nada foi gravado.'); return 0; }
  if (!mudar.length) { log('Nada a corrigir.'); return 0; }
  const backup = deps.backupFile || env.MONITOR_BACKUP_ARQUIVO;
  if (!backup) { log('Sem arquivo de backup (MONITOR_BACKUP_ARQUIVO): nada foi gravado.'); return 1; }
  fs.writeFileSync(backup, JSON.stringify(Object.fromEntries(mudar.map((m) => [m.id, m.antes])), null, 1));
  const now = deps.now || Date.now();
  mudar.forEach((m) => store.update(m.id, { market: m.depois, updatedAt: now }));
  await store.commit();
  log(`${mudar.length} ${mudar.length === 1 ? 'mercado corrigido' : 'mercados corrigidos'}. Backup dos antigos: ${backup}`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then((code) => process.exit(code), (e) => { console.log('Falhou: ' + describe(e) + '.'); process.exit(1); });
}
