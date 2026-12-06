// A Central contra os emuladores do Firestore e do Auth (nada vai para o projeto de verdade): login só com o token de
// renovação, consultas de soma e contagem do "Tudo", ficha mais recente, e a gravação de Saldo por casa só quando
// ninguém mexeu na lista. Rodar na raiz do repositório (precisa de Java):
//   firebase emulators:exec --only firestore,auth --project demo-apostas "cd central && node --test test/"
// Sem os emuladores, este teste é pulado.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toFields, signIn, refreshLogin, toValue, FirestoreRestError } from '../../monitor/firestore-rest.mjs';
import { abrirFirestore, esquecerSessao } from '../src/firebase.mjs';
import { tudoTexto } from '../src/tudo.mjs';
import { marcaDosDados } from '../src/dados.mjs';
import { makeKV } from '../src/kv.mjs';

const FS = process.env.FIRESTORE_EMULATOR_HOST, AUTH = process.env.FIREBASE_AUTH_EMULATOR_HOST;
const PROJECT = process.env.GCLOUD_PROJECT || 'demo-apostas';
const DOCS = `http://${FS}/v1/projects/${PROJECT}/databases/(default)/documents`;
const admin = { authorization: 'Bearer owner', 'content-type': 'application/json' };
const put = async (path, obj) => { const r = await fetch(`${DOCS}/${path}`, { method: 'PATCH', headers: admin, body: JSON.stringify({ fields: toFields(obj) }) }); assert.ok(r.ok, 'seed ' + r.status); };
const memKV = () => { const m = new Map(); return { async get(k) { return m.get(k) ?? null; }, async put(k, v) { m.set(k, v); }, async delete(k) { m.delete(k); } }; };

test('Central (emuladores): token de renovação, soma e contagem, ficha mais recente e Saldo por casa sem atropelar', { skip: !(FS && AUTH) && 'rode com os emuladores do Firestore e do Auth' }, async () => {
  const email = 'central@teste.dev', password = 'senha-de-teste-456';
  const r = await fetch(`http://${AUTH}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=fake`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password, returnSecureToken: true }) });
  assert.ok(r.ok);
  const s = await signIn({ email, password });
  assert.ok(s.refreshToken, 'o login devolve o token de renovação (o instalador guarda só ele no Cloudflare)');
  const novo = await refreshLogin({ refreshToken: s.refreshToken });
  assert.equal(novo.uid, s.uid);
  assert.ok(novo.idToken && novo.expiresAt > Date.now());
  esquecerSessao();
  const store = await abrirFirestore({ FIREBASE_REFRESH_TOKEN: s.refreshToken });
  assert.equal(store.uid, s.uid);
  const U = `users/${s.uid}`;

  const T = Date.parse('2026-12-06T15:00:00Z');
  const b = (id, o) => put(`${U}/bets/${id}`, Object.assign({ id, date: '2026-12-06', bookie: 'Stake', stake: 50, odd: 2, result: 'pendente', profit: 0, bankId: 'b1', createdAt: T, updatedAt: T }, o));
  await b('a', { result: 'win', profit: 50.5, stake: 50.5 });
  await b('b', { result: 'loss', profit: -20, stake: 20, bookie: 'Cloudbet', updatedAt: T + 5 });
  await b('c', { result: 'halfwin', profit: 12.25, stake: 49, bookie: 'Stake' });
  await b('d', { result: 'pendente', stake: 30, review: 'conferir' });
  await put('users/outro/bets/z', { id: 'z', bookie: 'Stake', stake: 999, profit: 999, result: 'win', createdAt: T, updatedAt: T + 99 });
  await put(`${U}/tombstones/x`, { deletedAt: T + 7 });

  // Soma e contagem com filtro (o emulador não exige o índice composto; o teste sem internet confere o firestore.indexes.json)
  const ag = await store.aggregate(store.fieldFilter('bookie', 'EQUAL', toValue('Stake')),
    { n: { count: {} }, s: { sum: { field: { fieldPath: 'stake' } } }, p: { sum: { field: { fieldPath: 'profit' } } } });
  assert.deepEqual(ag, { n: 3, s: 129.5, p: 62.75 }, 'só as fichas do Lucas');
  assert.deepEqual(await store.aggregate(null, { n: { count: {} } }), { n: 4 });
  assert.deepEqual(await store.aggregate(store.fieldFilter('bookie', 'EQUAL', toValue('Nenhuma')), { n: { count: {} }, p: { sum: { field: { fieldPath: 'profit' } } } }), { n: 0, p: 0 });

  // A "marca" do cache: a ficha e o registro de exclusão mais recentes, com só um campo cada
  const marca = await marcaDosDados(store);
  assert.equal(marca, `${T + 5}-${T + 7}`, 'a do outro usuário (T + 99) não entra');

  // "Tudo" de ponta a ponta, pelas consultas de verdade
  const banksDoc = { list: [{ id: 'b1', name: 'Principal', amount: 1000, units: 100 }], active: 'b1' };
  const t = await tudoTexto({ store, banksDoc, kv: makeKV(memKV()), now: T + 3600e3 });
  assert.equal(t.n, 4);
  assert.match(t.texto, /<b>Stake<\/b>: 3 apostas · \+R\$ 62,75 \(\+6,28u\)/);
  assert.match(t.texto, /<b>Cloudbet<\/b>: 1 aposta · -R\$ 20,00 \(-2,00u\)/);

  // Saldo por casa: cria se não existe; recusa se alguém gravou no meio; com a hora certa grava só "txs"
  const vazio = await store.docWithTime('settings/houses');
  assert.deepEqual(vazio, { data: null, updateTime: null });
  await store.setHouseTxsIfUnchanged([{ id: 't1', house: 'Stake', type: 'dep', amount: 10, date: '2026-12-06' }], null);
  const lido = await store.docWithTime('settings/houses');
  assert.equal(lido.data.txs.length, 1);
  await assert.rejects(store.setHouseTxsIfUnchanged([], null), (e) => e instanceof FirestoreRestError && e.status === 409, 'já existe: recusa');
  // o app grava a lista inteira no meio (com "apagadas")
  await put(`${U}/settings/houses`, { txs: [{ id: 't1', house: 'Stake', type: 'dep', amount: 10, date: '2026-12-06' }], apagadas: ['ext-x'] });
  await assert.rejects(store.setHouseTxsIfUnchanged([], lido.updateTime), (e) => e instanceof FirestoreRestError && e.code === 'FAILED_PRECONDITION');
  const agora = await store.docWithTime('settings/houses');
  await store.setHouseTxsIfUnchanged([...agora.data.txs, { id: 'bot-k-dep', house: 'Stake', type: 'dep', amount: 300, date: '2026-12-06', source: 'bot' }], agora.updateTime);
  const fim = (await store.docWithTime('settings/houses')).data;
  assert.deepEqual(fim.txs.map((x) => x.id), ['t1', 'bot-k-dep']);
  assert.deepEqual(fim.apagadas, ['ext-x'], 'o resto do documento fica');

  // Saldos de várias contas numa ida só
  await put(`${U}/balances/acc-1`, { amount: 812.5, currency: 'BRL', at: T });
  const bals = await store.balances(['acc-1', 'acc-2']);
  assert.equal(bals.get('acc-1').amount, 812.5);
  assert.equal(bals.has('acc-2'), false);

  // Token de renovação inválido: erro claro, sem tentar de novo à toa
  esquecerSessao();
  await assert.rejects(abrirFirestore({ FIREBASE_REFRESH_TOKEN: 'invalido' }));
  esquecerSessao();
});
