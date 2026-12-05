// Teste do firestore-rest.mjs (coletor no PC: login com e-mail e senha, regras do Firestore valendo)
// contra os emuladores do Firestore e do Auth. Nada vai para o projeto de verdade.
// Rodar na raiz do repositório (precisa de Java):
//   firebase emulators:exec --only firestore,auth --project demo-apostas "cd monitor && node --test test/"
// Sem os emuladores, este teste é pulado.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toFields, fromFields, signIn, openRestStore, FirestoreRestError, LoginError } from '../firestore-rest.mjs';
import { runCollector } from '../comum.mjs';
import { main } from '../cloudbet.mjs';

const FS = process.env.FIRESTORE_EMULATOR_HOST, AUTH = process.env.FIREBASE_AUTH_EMULATOR_HOST;
const PROJECT = process.env.GCLOUD_PROJECT || 'demo-apostas';
const DOCS = `http://${FS}/v1/projects/${PROJECT}/databases/(default)/documents`;
// "Bearer owner" é o acesso de administrador do emulador (passa por cima das regras), só para preparar e conferir.
const admin = { authorization: 'Bearer owner', 'content-type': 'application/json' };
const put = async (path, obj) => { const r = await fetch(`${DOCS}/${path}`, { method: 'PATCH', headers: admin, body: JSON.stringify({ fields: toFields(obj) }) }); assert.ok(r.ok, 'seed ' + r.status); };
const get = async (path) => { const r = await fetch(`${DOCS}/${path}`, { headers: admin }); return r.ok ? fromFields((await r.json()).fields) : null; };
const count = async (path) => { const r = await fetch(`${DOCS}/${path}?pageSize=300`, { headers: admin }); return ((await r.json()).documents || []).length; };

test('Firestore REST + login (emuladores): regras valem, casa, cria, liquida, apaga campo e guarda o estado', { skip: !(FS && AUTH) && 'rode com os emuladores do Firestore e do Auth' }, async () => {
  const email = 'lucas@teste.dev', password = 'senha-de-teste-123';
  const r = await fetch(`http://${AUTH}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=fake`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password, returnSecureToken: true }) });
  assert.ok(r.ok);
  await assert.rejects(signIn({ email, password: 'errada' }), (e) => e instanceof LoginError && /INVALID/.test(e.code));
  const session = await signIn({ email, password });
  const uid = session.uid;
  const store = openRestStore(session);

  // regras: com o login do Lucas, a pasta de outro usuário é proibida
  await assert.rejects(openRestStore({ uid: 'outro', idToken: session.idToken }).monitorSettings(), (e) => e instanceof FirestoreRestError && e.status === 403);

  const T0 = Date.parse('2026-11-30T21:15:30Z'), RATE = 5.4321;
  const U = `users/${uid}`;
  await put(`${U}/bets/m1`, { id: 'm1', date: '2026-11-30', bookie: 'Cloudbet', team1: 'Man City', team2: 'Man Utd', teams: 'Man City x Man Utd', odd: 1.85, stake: 53, result: 'pendente', profit: 0, source: 'print', createdAt: T0, updatedAt: T0 });
  await put('users/outro/bets/z', { id: 'z', date: '2026-11-30', bookie: 'Cloudbet', team1: 'Arsenal', team2: 'Chelsea', odd: 2.1, stake: 10, result: 'pendente' });
  await put(`${U}/tombstones/ext-cloudbet-r-dead`, { deletedAt: T0 });
  await put(`${U}/monitor/state`, { 'robo:stake': { at: 123 } });
  const account = { id: 'acc-1', house: 'Cloudbet', name: 'Cloudbet principal', bankId: 'cripto', currency: 'USDT', collector: 'api' };
  await put(`${U}/settings/monitor`, { accounts: [account] });

  const rate = async () => RATE;
  const hb = (o) => Object.assign({ placedAt: T0, market: 'M', sport: 'Futebol', currency: 'USDT', stake: 9.8, payout: 0, status: 'pendente' }, o);
  const r1 = (o) => hb(Object.assign({ extId: 'r-1', event: 'Manchester City v Manchester United', odd: 1.86 }, o));
  const r2 = (o) => hb(Object.assign({ extId: 'r-2', event: 'Arsenal v Chelsea', odd: 2.1 }, o));
  const dead = hb({ extId: 'r-dead', event: 'X v Y', odd: 3 });
  const go = (bets, extra = {}) => runCollector(Object.assign({ key: 'cloudbet:acc-1', account, bets, store, rate, now: T0 + 1000 }, extra));
  const bet = (id) => get(`${U}/bets/${id}`);

  let n = await go([r1(), r2(), dead], { balance: { amount: 50.25, currency: 'USDT' } });
  assert.deepEqual([n.novas, n.casadas, n.ignoradas], [1, 1, 1]);
  assert.equal((await bet('m1')).extId, 'r-1');
  assert.equal((await bet('m1')).stake, 9.8 * RATE);
  assert.equal((await bet('m1')).odd, 1.85, 'campos da ficha que o coletor não mexe ficam como estavam');
  const b2 = await bet('ext-cloudbet-r-2');
  assert.equal(b2.stake, 9.8 * RATE);
  assert.equal(b2.createdAt, T0);
  assert.deepEqual(b2.orig, { currency: 'USDT', stake: 9.8, payout: 0, rate: RATE });
  assert.equal(await bet('ext-cloudbet-r-dead'), null);
  assert.equal((await get('users/outro/bets/z')).extId, undefined, 'outro usuário intocado');
  assert.equal((await get(`${U}/balances/acc-1`)).amount, 50.25);
  let st = await get(`${U}/monitor/state`);
  assert.deepEqual(st['robo:stake'], { at: 123 }, 'estado do outro coletor preservado');
  assert.equal(st['cloudbet:acc-1'].seen['r-1'], 'pendente|m1');

  await go([r1({ status: 'cashout', payout: 6 }), r2()], { now: T0 + 2000 });
  assert.equal((await bet('m1')).cashout, 6 * RATE);
  await go([r1({ status: 'win', payout: 18.2 }), r2()], { now: T0 + 3000 });
  const m1 = await bet('m1');
  assert.equal(m1.result, 'win');
  assert.equal('cashout' in m1, false, 'campo cashout apagado');
  assert.equal(m1.updatedAt, T0 + 3000);

  // estado perdido: acha pelo extId (m1) e pelo ID fixo (r-2), sem duplicar
  await put(`${U}/monitor/state`, { 'robo:stake': { at: 123 } });
  n = await go([r1({ status: 'loss' }), r2({ status: 'win', payout: 20.58 })], { now: T0 + 4000 });
  assert.deepEqual([n.novas, n.atualizadas], [0, 2]);
  assert.equal(await count(`${U}/bets`), 2);
  assert.equal((await bet('m1')).result, 'loss');
  assert.equal((await bet('ext-cloudbet-r-2')).result, 'win');

  // o main() do PC: entra com e-mail e senha e só imprime contagens
  const logs = [];
  const client = {
    async bets() { return { items: [{ betType: 'STRAIGHT', betId: 'r-3', state: 'ACCEPTED', result: 'PENDING', currency: 'USDT', stake: '5', price: '1.5', createTime: '2026-11-30T21:00:00Z', selection: { eventId: '7', marketUrl: 'soccer.match_odds/home', price: '1.5' } }], hasNext: false }; },
    async betsByIds() { return { items: [], hasNext: false }; },
    async event() { return { home: { name: 'Time A' }, away: { name: 'Time B' }, sport: { key: 'soccer' }, competition: { name: 'Liga' } }; },
    async currencies() { return { currencies: ['USDT'] }; },
    async balance() { return { amount: '40' }; },
  };
  const code = await main({ CLOUDBET_API_KEY: 'k', FIREBASE_EMAIL: email, FIREBASE_PASSWORD: password }, { log: (m) => logs.push(m), client, rate, now: T0 + 5000 });
  assert.equal(code, 0);
  const text = logs.join('\n');
  assert.match(text, /Cloudbet: 1 lidas na casa · 1 novas/);
  for (const secret of [email, password, 'Time A', 'acc-1', uid]) assert.ok(!text.includes(secret), 'log sem dados: ' + secret);
  assert.equal(await count(`${U}/bets`), 3);
  assert.equal((await get(`${U}/balances/acc-1`)).amount, 40);

  // fase 3 (avisos no PC): configurações e fichas para conferir pela API REST, e o stop avisado no monitor/state
  await put(`${U}/settings/limits`, { stopDay: 5, stopWeek: 0, maxStake: 0 });
  await put(`${U}/bets/m9`, { id: 'm9', date: '2026-11-30', bookie: 'Stake', odd: 2, stake: 10, result: 'pendente', review: 'conferir' });
  assert.deepEqual(await store.setting('limits'), { stopDay: 5, stopWeek: 0, maxStake: 0 });
  assert.equal(await store.setting('nada'), null);
  assert.deepEqual((await store.betsToReview()).map((b) => b.id), ['m9']);
  // /abertas do bot: só as pendentes, numa consulta
  assert.deepEqual((await store.openBets()).map((b) => b.id).sort(), ['ext-cloudbet-r-3', 'm9']);
  // corrigir-mercados: só as fichas daquela casa (nome exato), numa consulta
  assert.deepEqual((await store.betsOfHouse('Stake')).map((b) => b.id), ['m9']);
  const daCloudbet = await store.betsOfHouse('Cloudbet');
  assert.ok(daCloudbet.some((b) => b.id === 'm1') && daCloudbet.every((b) => b.bookie === 'Cloudbet'));
  // cópia do bot (copia.mjs): só o que mudou desde um momento, e as exclusões de vez
  await put(`${U}/bets/m10`, { id: 'm10', date: '2026-12-01', bookie: 'Stake', result: 'win', updatedAt: 9e12 });
  await put(`${U}/tombstones/m11`, { deletedAt: 9e12 });
  await put(`${U}/tombstones/m12`, { deletedAt: 1 });
  assert.deepEqual((await store.betsUpdatedSince(9e12 - 1)).map((b) => b.id), ['m10']);
  assert.deepEqual(await store.tombstonesSince(9e12 - 1), ['m11']);
  // sem lixeira (5/dez/2026): só as fichas antigas com deletedAt numa consulta; exclusão de vez com e sem o registro
  await put(`${U}/bets/t1`, { id: 't1', date: '2026-11-01', bookie: 'Stake', result: 'win', deletedAt: 5 });
  assert.deepEqual((await store.trashedBets()).map((b) => b.id), ['t1']);
  store.deleteBet('t1', { tombstone: false });
  store.deleteBet('m10', { now: 9e12 + 5 });
  await store.commit();
  assert.equal(await bet('t1'), null);
  assert.equal(await get(`${U}/tombstones/t1`), null, 'lixeira antiga: sem registro de exclusão');
  assert.equal(await bet('m10'), null);
  assert.deepEqual(await get(`${U}/tombstones/m10`), { deletedAt: 9e12 + 5 });
  await assert.rejects(openRestStore({ uid: 'outro', idToken: session.idToken }).setting('limits'), (e) => e instanceof FirestoreRestError && e.status === 403);
  store.saveState('limites', { 'dia:b1': '2026-11-30' });
  await store.commit();
  st = await get(`${U}/monitor/state`);
  assert.deepEqual(st.limites, { 'dia:b1': '2026-11-30' });
  assert.equal(st['cloudbet:acc-1'].full, true, 'estado do coletor preservado');

  // fase 5: conta nova em Contas monitoradas (só o campo "accounts"; o resto do documento fica; sem duplicar)
  await put(`${U}/settings/monitor`, { accounts: [account], chatId: '123' });
  const duel = { id: 'acc-d', house: 'Duel', name: 'Duel principal', bankId: 'cripto', currency: 'USD', collector: 'extensao' };
  await store.addMonitorAccount(duel);
  await store.addMonitorAccount(duel);
  const mon = await get(`${U}/settings/monitor`);
  assert.deepEqual(mon.accounts, [account, duel]);
  assert.equal(mon.chatId, '123');
  await assert.rejects(openRestStore({ uid: 'outro', idToken: session.idToken }).addMonitorAccount(duel), (e) => e instanceof FirestoreRestError && e.status === 403);
});
