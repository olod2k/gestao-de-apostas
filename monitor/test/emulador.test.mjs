// Teste do firestore.mjs contra o emulador do Firestore (nada vai para o projeto de verdade).
// Rodar na raiz do repositório (precisa de Java):
//   firebase emulators:exec --only firestore --project demo-apostas "cd monitor && node --test test/"
// Sem o emulador, este teste é pulado.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';

const ON = !!process.env.FIRESTORE_EMULATOR_HOST;

test('Firestore (emulador): casa, cria, liquida, apaga campo e guarda o estado sem mexer no dos outros', { skip: !ON && 'rode com o emulador do Firestore' }, async () => {
  const { openStore } = await import('../firestore.mjs');
  const { runCollector } = await import('../comum.mjs');
  const { getFirestore } = await import('firebase-admin/firestore');
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
  const project = process.env.GCLOUD_PROJECT || 'demo-apostas';
  const store = openStore({ serviceAccount: { project_id: project, client_email: `teste@${project}.iam.gserviceaccount.com`, private_key: privateKey }, uid: 'lucas' });
  const db = getFirestore();
  const user = db.collection('users').doc('lucas');
  const T0 = Date.parse('2026-11-30T21:15:30Z'), RATE = 5.4321;

  await user.collection('bets').doc('m1').set({ id: 'm1', date: '2026-11-30', bookie: 'Cloudbet', team1: 'Man City', team2: 'Man Utd', teams: 'Man City x Man Utd', odd: 1.85, stake: 53, result: 'pendente', profit: 0, source: 'print', createdAt: T0, updatedAt: T0 });
  await db.collection('users').doc('outro').collection('bets').doc('z').set({ id: 'z', date: '2026-11-30', bookie: 'Cloudbet', team1: 'Arsenal', team2: 'Chelsea', odd: 2.1, stake: 10, result: 'pendente' });
  await user.collection('tombstones').doc('ext-cloudbet-r-dead').set({ deletedAt: T0 });
  await user.collection('monitor').doc('state').set({ 'robo:stake': { at: 123 } });

  const account = { id: 'acc1', house: 'Cloudbet', name: 'Cloudbet principal', bankId: 'cripto', currency: 'USDT', collector: 'api' };
  const rate = async () => RATE;
  const hb = (o) => Object.assign({ placedAt: T0, market: 'M', sport: 'Futebol', currency: 'USDT', stake: 9.8, payout: 0, status: 'pendente' }, o);
  const r1 = (o) => hb(Object.assign({ extId: 'r-1', event: 'Manchester City v Manchester United', odd: 1.86 }, o));
  const r2 = (o) => hb(Object.assign({ extId: 'r-2', event: 'Arsenal v Chelsea', odd: 2.1 }, o));
  const dead = hb({ extId: 'r-dead', event: 'X v Y', odd: 3 });
  const go = (bets, extra = {}) => runCollector(Object.assign({ key: 'cloudbet:acc1', account, bets, store, rate, now: T0 + 1000 }, extra));
  const bet = async (id) => (await user.collection('bets').doc(id).get()).data();

  let n = await go([r1(), r2(), dead], { balance: { amount: 50.25, currency: 'USDT' } });
  assert.deepEqual([n.novas, n.casadas, n.ignoradas], [1, 1, 1]);
  assert.equal((await bet('m1')).extId, 'r-1');
  assert.equal((await bet('m1')).stake, 9.8 * RATE);
  const b2 = await bet('ext-cloudbet-r-2');
  assert.equal(b2.stake, 9.8 * RATE);
  assert.equal(b2.createdAt, T0);
  assert.deepEqual(b2.orig, { currency: 'USDT', stake: 9.8, payout: 0, rate: RATE });
  assert.equal((await user.collection('bets').doc('ext-cloudbet-r-dead').get()).exists, false);
  assert.equal((await db.collection('users').doc('outro').collection('bets').doc('z').get()).data().extId, undefined, 'outro usuário intocado');
  assert.equal((await user.collection('balances').doc('acc1').get()).data().amount, 50.25);
  let st = (await user.collection('monitor').doc('state').get()).data();
  assert.deepEqual(st['robo:stake'], { at: 123 }, 'estado do outro coletor preservado');
  assert.equal(st['cloudbet:acc1'].seen['r-1'], 'pendente|m1');

  // cashout e depois green: o campo cashout é apagado
  await go([r1({ status: 'cashout', payout: 6 }), r2()], { now: T0 + 2000 });
  assert.equal((await bet('m1')).cashout, 6 * RATE);
  await go([r1({ status: 'win', payout: 18.2 }), r2()], { now: T0 + 3000 });
  const m1 = await bet('m1');
  assert.equal(m1.result, 'win');
  assert.equal('cashout' in m1, false);
  assert.equal(m1.updatedAt, T0 + 3000);

  // estado perdido: acha pelo extId (m1) e pelo ID fixo (r-2), sem duplicar
  await user.collection('monitor').doc('state').set({ 'robo:stake': { at: 123 } });
  n = await go([r1({ status: 'loss' }), r2({ status: 'win', payout: 20.58 })], { now: T0 + 4000 });
  assert.deepEqual([n.novas, n.atualizadas], [0, 2]);
  assert.equal((await user.collection('bets').get()).size, 2);
  assert.equal((await bet('m1')).result, 'loss');
  assert.equal((await bet('ext-cloudbet-r-2')).result, 'win');
  st = (await user.collection('monitor').doc('state').get()).data();
  assert.equal(st['cloudbet:acc1'].full, true);

  // fase 3 (resumo no GitHub): configurações, fichas para conferir e o aviso de parado guardado sem mexer no resto
  await user.collection('settings').doc('limits').set({ stopDay: 5, stopWeek: 0, maxStake: 0 });
  await user.collection('bets').doc('m9').set({ id: 'm9', date: '2026-11-30', bookie: 'Stake', odd: 2, stake: 10, result: 'pendente', review: 'conferir' });
  assert.deepEqual(await store.setting('limits'), { stopDay: 5, stopWeek: 0, maxStake: 0 });
  assert.equal(await store.setting('nada'), null);
  assert.deepEqual((await store.betsToReview()).map((b) => b.id), ['m9']);
  // sem lixeira (5/dez/2026): fichas antigas com deletedAt numa consulta; exclusão de vez com e sem o registro
  await user.collection('bets').doc('t1').set({ id: 't1', date: '2026-11-01', bookie: 'Stake', result: 'win', deletedAt: 5 });
  await user.collection('bets').doc('m8').set({ id: 'm8', date: '2026-11-01', bookie: 'Stake', result: 'win' });
  assert.deepEqual((await store.trashedBets()).map((b) => b.id), ['t1']);
  store.deleteBet('t1', { tombstone: false });
  store.deleteBet('m8', { now: T0 + 9 });
  await store.commit();
  assert.equal((await user.collection('bets').doc('t1').get()).exists, false);
  assert.equal((await user.collection('tombstones').doc('t1').get()).exists, false);
  assert.equal((await user.collection('bets').doc('m8').get()).exists, false);
  assert.deepEqual((await user.collection('tombstones').doc('m8').get()).data(), { deletedAt: T0 + 9 });
  await user.collection('settings').doc('monitor').set({ accounts: [account] });
  const { main: resumo } = await import('../resumo.mjs');
  const sent = [], logs = [];
  const tg = { async send(t) { sent.push(t); } };
  assert.equal(await resumo(['parado'], {}, { store, telegram: tg, log: (m) => logs.push(m), now: T0 + 40 * 3600e3 }), 0);
  assert.equal(sent.length, 1);
  st = (await user.collection('monitor').doc('state').get()).data();
  assert.equal(st.parados.acc1, T0 + 40 * 3600e3);
  assert.equal(st['cloudbet:acc1'].full, true, 'estado do coletor preservado');
  assert.equal(await resumo(['resumo'], {}, { store, telegram: tg, log: (m) => logs.push(m), now: T0 + 3600e3 }), 0);
  assert.match(sent[1], /1 ficha para conferir/);
});
