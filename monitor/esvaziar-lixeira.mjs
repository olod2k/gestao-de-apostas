// Limpeza única (pedido do Lucas, 5/dez/2026): o app não tem mais lixeira, então as fichas que estavam nela (campo
// deletedAt) são apagadas de vez do Firestore. Sem backup (ele não quis) e sem registro de exclusão: os aparelhos com
// o app novo tiram a lixeira guardada neles ao abrir, e os coletores já sabem dessas apostas pelo monitor/state (aposta
// cuja ficha sumiu fica marcada como apagada na próxima mudança e não volta).
//
//   node esvaziar-lixeira.mjs             → só mostra quantas são, por casa e por mês da exclusão (não apaga nada)
//   node esvaziar-lixeira.mjs --aplicar   → apaga de vez
// Leituras: só as fichas da lixeira (uma consulta por deletedAt), nunca o histórico inteiro.
// Acesso: FIREBASE_EMAIL e FIREBASE_PASSWORD (login do app; o robo/esvaziar-lixeira.ps1 tira do cofre do Windows).
import { pathToFileURL } from 'node:url';
import { signIn, openRestStore } from './firestore-rest.mjs';
import { describe } from './cloudbet.mjs';
import { localDate } from './comum.mjs';

const contar = (lista, chave) => {
  const m = new Map();
  lista.forEach((b) => { const k = chave(b); m.set(k, (m.get(k) || 0) + 1); });
  return [...m].sort((a, b) => b[1] - a[1]);
};

export async function main(argv = process.argv.slice(2), env = process.env, deps = {}) {
  const log = deps.log || console.log;
  const aplicar = argv.includes('--aplicar');
  let store = deps.store;
  if (!store) {
    if (!(env.FIREBASE_EMAIL && env.FIREBASE_PASSWORD)) { log('Login do app não encontrado: rode pelo robo/esvaziar-lixeira.ps1.'); return 1; }
    store = openRestStore(await signIn({ email: env.FIREBASE_EMAIL, password: env.FIREBASE_PASSWORD }));
  }
  const lixeira = (await store.trashedBets()).filter((b) => Number(b.deletedAt) > 0);
  log(`${lixeira.length} ficha(s) na lixeira.`);
  if (!lixeira.length) return 0;
  log('Por casa: ' + contar(lixeira, (b) => b.bookie || '(sem casa)').map(([k, n]) => `${k} ${n}`).join(' · '));
  log('Por mês da exclusão: ' + contar(lixeira, (b) => localDate(Number(b.deletedAt)).slice(0, 7)).sort((a, b) => a[0].localeCompare(b[0])).map(([k, n]) => `${k} ${n}`).join(' · '));
  const ext = lixeira.filter((b) => String(b.id).startsWith('ext-')).length;
  if (ext) log(`${ext} delas foram criadas por coletor (ID "ext-…").`);
  if (!aplicar) { log('Prévia: nada foi apagado. Para apagar de vez, rode de novo com -Aplicar.'); return 0; }
  lixeira.forEach((b) => store.deleteBet(b.id, { tombstone: false }));
  await store.commit();
  log(`${lixeira.length} ficha(s) apagada(s) de vez.`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then((code) => process.exit(code), (e) => { console.log('Falhou: ' + describe(e) + '.'); process.exit(1); });
}
