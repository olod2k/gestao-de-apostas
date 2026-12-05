// Acesso ao Firestore dos coletores, pela conta de serviço (firebase-admin).
// Tudo dentro de users/{uid}/: bets, tombstones, settings/monitor, monitor/state, balances/{conta}.
// As gravações ficam numa fila e vão de uma vez no commit() (lotes de até 400).
import { initializeApp, cert } from 'firebase-admin/app';
import { getFirestore, FieldPath, FieldValue } from 'firebase-admin/firestore';

const chunks = (a, n) => { const out = []; for (let i = 0; i < a.length; i += n) out.push(a.slice(i, i + n)); return out; };

export function openStore({ serviceAccount, uid }) {
  const app = initializeApp({ credential: cert(serviceAccount) });
  const db = getFirestore(app);
  db.settings({ ignoreUndefinedProperties: true });
  const user = db.collection('users').doc(uid);
  const betsCol = user.collection('bets');
  const stateRef = user.collection('monitor').doc('state');
  const withId = (s) => Object.assign({}, s.data(), { id: s.id });
  const ops = [];

  return {
    async monitorSettings() { const s = await user.collection('settings').doc('monitor').get(); return s.exists ? s.data() : null; },
    // settings/limits, settings/banks… (avisos e resumo)
    async setting(name) { const s = await user.collection('settings').doc(name).get(); return s.exists ? s.data() : null; },
    async state() { const s = await stateRef.get(); return s.exists ? s.data() : {}; },
    async betsToReview() { return (await betsCol.where('review', '==', 'conferir').get()).docs.map(withId); },
    async allBets() { return (await betsCol.get()).docs.map(withId); },
    async openBets() { return (await betsCol.where('result', '==', 'pendente').get()).docs.map(withId); },
    // Fichas da lixeira antiga (com deletedAt; não há lixeira desde 5/dez/2026).
    async trashedBets() { return (await betsCol.where('deletedAt', '>', 0).get()).docs.map(withId); },
    async betsOfHouse(house) { return (await betsCol.where('bookie', '==', String(house)).get()).docs.map(withId); },
    async betsUpdatedSince(ms) { return (await betsCol.where('updatedAt', '>', Math.floor(ms)).get()).docs.map(withId); },
    async tombstonesSince(ms) { return (await user.collection('tombstones').where('deletedAt', '>', Math.floor(ms)).get()).docs.map((s) => s.id); },
    async getBets(ids) {
      const out = new Map();
      for (const part of chunks([...new Set(ids)], 300)) {
        (await db.getAll(...part.map((id) => betsCol.doc(id)))).forEach((s) => { if (s.exists) out.set(s.id, withId(s)); });
      }
      return out;
    },
    async findByExtIds(extIds) {
      const out = [];
      for (const part of chunks([...new Set(extIds)], 30)) (await betsCol.where('extId', 'in', part).get()).forEach((s) => out.push(withId(s)));
      return out;
    },
    async betsBetweenDates(from, to) { return (await betsCol.where('date', '>=', from).where('date', '<=', to).get()).docs.map(withId); },
    async tombstoned(ids) {
      const out = new Set();
      for (const part of chunks([...new Set(ids)], 300)) {
        (await db.getAll(...part.map((id) => user.collection('tombstones').doc(id)))).forEach((s) => { if (s.exists) out.add(s.id); });
      }
      return out;
    },
    async balance(accountId) { const s = await user.collection('balances').doc(accountId).get(); return s.exists ? s.data() : null; },
    // Depósitos e saques lidos das casas (transacoes.mjs): grava na hora só o campo "txs" de settings/houses.
    async setHouseTxs(txs) { await user.collection('settings').doc('houses').set({ txs }, { mergeFields: ['txs'] }); },

    create(bet) { ops.push((b) => b.set(betsCol.doc(bet.id), bet)); },
    update(id, fields, remove = []) {
      const f = Object.assign({}, fields);
      remove.forEach((k) => { f[k] = FieldValue.delete(); });
      ops.push((b) => b.update(betsCol.doc(id), f));
    },
    // Exclusão de vez, com o registro de exclusão (igual ao firestore-rest.mjs).
    deleteBet(id, { tombstone = true, now = Date.now() } = {}) {
      ops.push((b) => b.delete(betsCol.doc(id)));
      if (tombstone) ops.push((b) => b.set(user.collection('tombstones').doc(id), { deletedAt: Math.floor(now) }));
    },
    setBalance(accountId, data) { ops.push((b) => b.set(user.collection('balances').doc(accountId), data)); },
    // Cada coletor só troca o próprio campo do monitor/state.
    saveState(key, value) { ops.push((b) => b.set(stateRef, { [key]: value }, { mergeFields: [new FieldPath(key)] })); },
    async commit() {
      for (const part of chunks(ops.splice(0), 400)) {
        const batch = db.batch();
        part.forEach((fn) => fn(batch));
        await batch.commit();
      }
    },
  };
}
