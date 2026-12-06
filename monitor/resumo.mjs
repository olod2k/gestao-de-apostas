// Aviso de coletor parado e resumo do dia (fase 3 do docs/monitor.md). Roda no GitHub Actions, então funciona
// mesmo com o PC desligado. O "parado" é chamado pelo cron-job.org (o agendamento do GitHub fica de reserva); o resumo
// das 23h saiu do agendamento em dez/2026 (o Lucas pede quando quer pelo /historico do bot.mjs) e só roda à mão.
// Só LÊ o Firestore; grava apenas monitor/state.parados (para não repetir o aviso).
// Os logs do Actions são públicos: este script só imprime contagens, nunca valores, eventos, nomes ou IDs.
//
//   node resumo.mjs resumo   → resumo do dia no Telegram (só à mão: aba Actions → Run workflow → resumo)
//   node resumo.mjs parado   → avisa coletor sem rodar há mais de 36 h (no máximo uma vez a cada 24 h por conta)
//
// Variáveis (GitHub Secrets): TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID, FIREBASE_SERVICE_ACCOUNT, FIREBASE_UID.
// Para testar no PC: FIREBASE_EMAIL e FIREBASE_PASSWORD no lugar da conta de serviço.
import { pathToFileURL } from 'node:url';
import { localDate } from './comum.mjs';
import { signIn, openRestStore } from './firestore-rest.mjs';
import { describe } from './cloudbet.mjs';
import { makeTelegram, TelegramError, describeTelegram, plural, weekStart } from './avisos.mjs';

// As contas e as mensagens ficam no relatorios.mjs (sem nada do Node), para a Central no Cloudflare usar as mesmas.
export { PARADO_MS, EXTENSAO, collectors, stopped, resumoMessage, paradoMessage } from './relatorios.mjs';
import { collectors, stopped, resumoMessage, paradoMessage } from './relatorios.mjs';
const H = 60 * 60 * 1000;
const REPETE_MS = 24 * H;

const describeAny = (e) => (e instanceof TelegramError ? describeTelegram(e) : describe(e));

async function openStore(env) {
  if (env.FIREBASE_EMAIL && env.FIREBASE_PASSWORD) return openRestStore(await signIn({ email: env.FIREBASE_EMAIL, password: env.FIREBASE_PASSWORD }));
  if (!(env.FIREBASE_SERVICE_ACCOUNT && env.FIREBASE_UID)) return null;
  let serviceAccount;
  try { serviceAccount = JSON.parse(env.FIREBASE_SERVICE_ACCOUNT); } catch (e) { return 'json'; }
  return (await import('./firestore.mjs')).openStore({ serviceAccount, uid: env.FIREBASE_UID });
}

export async function main(argv = process.argv.slice(2), env = process.env, deps = {}) {
  const log = deps.log || console.log;
  const modo = argv[0] || 'resumo';
  if (modo !== 'resumo' && modo !== 'parado') { log('Use: node resumo.mjs resumo | parado'); return 1; }
  const tg = deps.telegram || (env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHAT_ID
    ? makeTelegram({ token: env.TELEGRAM_BOT_TOKEN, chatId: env.TELEGRAM_CHAT_ID, fetchFn: deps.fetch }) : null);
  if (!tg) { log('Segredos do Telegram ainda não configurados (TELEGRAM_BOT_TOKEN e TELEGRAM_CHAT_ID). Nada a fazer.'); return 0; }
  const store = deps.store || await openStore(env);
  if (!store) { log('Segredos do Firebase ainda não configurados (FIREBASE_SERVICE_ACCOUNT e FIREBASE_UID). Nada a fazer.'); return 0; }
  if (store === 'json') { log('O segredo FIREBASE_SERVICE_ACCOUNT não é um JSON válido: cole o conteúdo inteiro do arquivo .json da conta de serviço.'); return 1; }

  const now = deps.now || Date.now();
  const [settings, state] = await Promise.all([store.monitorSettings(), store.state()]);
  const accounts = (settings && settings.accounts) || [];

  if (modo === 'parado') {
    const list = stopped(collectors(accounts, state), now);
    const parados = Object.assign({}, (state && state.parados) || {});
    // Avisa quando para; se continuar parado, repete a cada 24 h.
    const avisar = list.filter((c) => { const last = Number(parados[c.acc.id]) || 0; return !last || last < c.at || now - last >= REPETE_MS; });
    if (avisar.length) {
      await tg.send(paradoMessage(avisar, now));
      avisar.forEach((c) => { parados[c.acc.id] = now; });
      store.saveState('parados', parados);
      await store.commit();
    }
    log(`Coletores: ${list.length} sem rodar há mais de 36 h; ${avisar.length ? 'aviso enviado' : 'nenhum aviso novo'}.`);
    return 0;
  }

  // 23h de Brasília; se o GitHub atrasar e passar da meia-noite, continua sendo o resumo do dia que acabou.
  const dia = localDate(now - 3 * H);
  const [limits, banksDoc, review] = await Promise.all([store.setting('limits'), store.setting('banks'), store.betsToReview()]);
  const weekBets = await store.betsBetweenDates(weekStart(dia), '9999-12-31');
  const conferir = review.filter((b) => !b.deletedAt).length;
  await tg.send(resumoMessage({ dia, banksDoc, weekBets, limits, conferir, accounts, state, now }));
  log(`Resumo do dia enviado (${plural(weekBets.filter((b) => !b.deletedAt && b.date === dia).length, 'aposta', 'apostas')} no dia).`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then((code) => process.exit(code), (e) => { console.log('Falhou: ' + describeAny(e) + '.'); process.exit(1); });
}
