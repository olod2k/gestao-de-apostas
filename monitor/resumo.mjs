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
import { localDate, diaDoLimite } from './comum.mjs';
import { signIn, openRestStore } from './firestore-rest.mjs';
import { describe } from './cloudbet.mjs';
import {
  makeTelegram, TelegramError, describeTelegram, esc, num, brlS, uS, uA, plural, makeBanks, lossU, weekStart, dataHora,
} from './avisos.mjs';

const H = 60 * 60 * 1000;
export const PARADO_MS = 36 * H;
const REPETE_MS = 24 * H;

const SEMANA = ['domingo', 'segunda-feira', 'terça-feira', 'quarta-feira', 'quinta-feira', 'sexta-feira', 'sábado'];
const diaTxt = (iso) => `${SEMANA[new Date(iso + 'T12:00:00Z').getUTCDay()]}, ${iso.slice(8, 10)}/${iso.slice(5, 7)}`;
const quando = (at, now) => { const d = dataHora(at); return (localDate(at) === localDate(now) ? '' : `em ${d.data} `) + `às ${d.hora}`; };

// Casas da extensão do Chrome (chave do estado "<casa>:<conta>").
export const EXTENSAO = new Set(['stake', 'duel', 'weiss', 'betrebels', 'melbet', 'mystake', 'onewin', 'marathonbet']);
// Contas com coletor automático e a última verificação de cada uma (monitor/state["<casa>:<conta>"].at).
export function collectors(accounts, state) {
  const out = [];
  for (const acc of accounts || []) {
    if (!acc || !(acc.collector === 'api' || acc.collector === 'robo')) continue;
    // Casas lidas pela extensão do Chrome só são lidas quando o Lucas pede: nunca contam como "parado", mesmo numa
    // conta antiga com coletor "robo" (Stake da fase 4).
    const at = Math.max(0, ...Object.entries(state || {})
      .filter(([k, v]) => k.endsWith(':' + acc.id) && !EXTENSAO.has(k.split(':')[0]) && v && Number(v.at) > 0).map(([, v]) => Number(v.at)));
    if (at > 0) out.push({ acc, at }); // conta que nunca rodou não entra (ex.: casa do robô antes da fase 4)
  }
  return out;
}
export const stopped = (list, now) => list.filter((c) => now - c.at > PARADO_MS);
const contaNome = (acc) => esc(acc.name || acc.house || 'Conta');

function bancaBloco({ banks, bank, weekBets, dia, limits, multi }) {
  const ws = weekStart(dia);
  const mine = weekBets.filter((b) => !b.deletedAt && banks.bankOf(b) === bank);
  const hoje = mine.filter((b) => b.date === dia);
  const done = hoje.filter((b) => b.result !== 'pendente');
  const linhas = [];
  if (multi) linhas.push(`<b>${esc(banks.name(bank))}</b>`);
  if (!hoje.length) linhas.push('Nenhuma aposta hoje.');
  else {
    const c = (rs) => hoje.filter((b) => rs.includes(b.result)).length;
    const partes = [[c(['win', 'halfwin']), 'green', 'green'], [c(['loss', 'halfloss']), 'red', 'red'], [c(['void']), 'devolvida', 'devolvidas'],
      [c(['cashout']), 'cashout', 'cashouts'], [c(['pendente']), 'em aberto', 'em aberto']].filter((p) => p[0]).map(([n, a, b]) => plural(n, a, b));
    linhas.push(`${plural(hoje.length, 'aposta', 'apostas')}: ${partes.join(', ')}`);
    if (done.length) {
      const p = done.reduce((s, b) => s + (Number(b.profit) || 0), 0), pu = done.reduce((s, b) => s + banks.uOf(b, b.profit), 0);
      const st = done.reduce((s, b) => s + (Number(b.stake) || 0), 0);
      linhas.push(`Lucro do dia: ${brlS(p)} (${uS(pu)})` + (st > 0 ? ` · ROI ${(p > 0.004 ? '+' : '') + num(p / st * 100, 1)}%` : ''));
    }
  }
  const semana = mine.filter((b) => b.date >= ws && b.date <= dia && b.result !== 'pendente');
  if (semana.length) {
    const p = semana.reduce((s, b) => s + (Number(b.profit) || 0), 0), pu = semana.reduce((s, b) => s + banks.uOf(b, b.profit), 0);
    linhas.push(`Semana: ${brlS(p)} (${uS(pu)}) em ${plural(semana.length, 'aposta liquidada', 'apostas liquidadas')}`);
  }
  const L = limits || {}, stops = [];
  // Limites pela hora da aposta (a ficha do coletor leva a data do jogo).
  if (Number(L.stopDay) > 0) stops.push(`stop do dia ${uA(lossU(banks, mine.filter((b) => diaDoLimite(b) === dia)))} de ${uA(L.stopDay)}`);
  if (Number(L.stopWeek) > 0) stops.push(`da semana ${uA(lossU(banks, mine.filter((b) => diaDoLimite(b) >= ws && diaDoLimite(b) <= dia)))} de ${uA(L.stopWeek)}`);
  if (stops.length) linhas.push('Perdas: ' + stops.join(' · '));
  return linhas.join('\n');
}

export function resumoMessage({ dia, banksDoc, weekBets = [], limits, conferir = 0, accounts = [], state = {}, now }) {
  const banks = makeBanks(banksDoc);
  const multi = banks.list.length > 1;
  const used = banks.list.map((b) => b.id).filter((id) => weekBets.some((x) => !x.deletedAt && banks.bankOf(x) === id));
  const show = multi ? used : [banks.list[0].id];
  const blocos = [`📊 <b>Resumo de ${esc(diaTxt(dia))}</b>`];
  if (!show.length) blocos.push('Nenhuma aposta hoje.');
  for (const bank of show) blocos.push(bancaBloco({ banks, bank, weekBets, dia, limits, multi }));
  const rodape = [];
  if (conferir > 0) rodape.push(`⚠️ ${plural(conferir, 'ficha para conferir', 'fichas para conferir')} no app.`);
  for (const c of collectors(accounts, state)) {
    rodape.push(`🤖 ${contaNome(c.acc)}: última verificação ${quando(c.at, now)}${now - c.at > PARADO_MS ? ' ⚠️ parado' : ''}.`);
  }
  if (rodape.length) blocos.push(rodape.join('\n'));
  return blocos.join('\n\n');
}

export function paradoMessage(list, now) {
  const linhas = list.map((c) => `⏸️ <b>${contaNome(c.acc)}</b>: o coletor não roda há ${Math.floor((now - c.at) / H)} h ` +
    `(última verificação ${quando(c.at, now)}).`);
  linhas.push('', 'O PC está desligado? Se estiver ligado, confira a tarefa no Agendador de Tarefas do Windows. Enquanto isso, as apostas dessa casa podem entrar pelo print.');
  return linhas.join('\n');
}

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
