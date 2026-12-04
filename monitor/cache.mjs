// Cache das leituras do Firestore durante a simulação da primeira leitura de uma casa (stake.mjs), guardado só no PC
// (%LOCALAPPDATA%\GestaoApostas\cache-<casa>.json). Cada página que chega na simulação roda tudo de novo num processo
// novo; sem o cache, cada uma relia as mesmas fichas (4/dez/2026: a MyStake leu 10 vezes as fichas de duas semanas e
// ajudou a esgotar a cota grátis de leituras). Só a simulação usa (ela não grava nada); a leitura que grava lê tudo
// fresco e apaga o arquivo. Vale por 15 min.
import fs from 'node:fs';

const VALIDADE = 15 * 60000;
const diasEntre = (de, ate) => {
  const out = [];
  for (let d = new Date(de + 'T12:00:00Z'); d.toISOString().slice(0, 10) <= ate && out.length <= 62; d.setUTCDate(d.getUTCDate() + 1)) out.push(d.toISOString().slice(0, 10));
  return out;
};

export function lerCache(arquivo, now = Date.now()) {
  try {
    const c = JSON.parse(fs.readFileSync(arquivo, 'utf8'));
    if (c && now - c.at < VALIDADE) return c;
  } catch (e) { /* sem cache */ }
  return null;
}
export function apagarCache(arquivo) { try { fs.unlinkSync(arquivo); } catch (e) { /* não havia */ } }

// Devolve { store, salvar() }. Lembra: fichas por id (e as que não existem), fichas por dia, extIds e tombstones.
export function comCache(store, arquivo, now = Date.now()) {
  const c = lerCache(arquivo, now) || { at: now, fichas: {}, dias: {}, ext: {}, tomb: {} };
  const guardar = (d) => { if (d && d.id) c.fichas[d.id] = d; };
  return {
    salvar() { try { fs.writeFileSync(arquivo, JSON.stringify(c)); } catch (e) { /* sem cache, só lê de novo */ } },
    store: Object.assign({}, store, {
      async getBets(ids) {
        const faltam = [...new Set(ids)].filter((id) => !(id in c.fichas));
        if (faltam.length) {
          const lidas = await store.getBets(faltam);
          faltam.forEach((id) => { c.fichas[id] = lidas.get(id) || null; });
        }
        const out = new Map();
        ids.forEach((id) => { if (c.fichas[id]) out.set(id, c.fichas[id]); });
        return out;
      },
      async findByExtIds(extIds) {
        const faltam = [...new Set(extIds)].filter((e) => !(e in c.ext));
        if (faltam.length) {
          faltam.forEach((e) => { c.ext[e] = []; });
          (await store.findByExtIds(faltam)).forEach((d) => { guardar(d); if (c.ext[d.extId]) c.ext[d.extId].push(d.id); });
        }
        const ids = new Set(extIds.flatMap((e) => c.ext[e] || []));
        return [...ids].map((id) => c.fichas[id]).filter(Boolean);
      },
      async tombstoned(ids) {
        const faltam = [...new Set(ids)].filter((id) => !(id in c.tomb));
        if (faltam.length) {
          const mortas = await store.tombstoned(faltam);
          faltam.forEach((id) => { c.tomb[id] = mortas.has(id); });
        }
        return new Set(ids.filter((id) => c.tomb[id]));
      },
      async betsBetweenDates(de, ate) {
        const dias = diasEntre(de, ate);
        if (dias.length > 62) return store.betsBetweenDates(de, ate); // período grande (ex.: semana até 9999): sem cache
        if (!dias.every((d) => d in c.dias)) {
          const lidas = await store.betsBetweenDates(de, ate);
          dias.forEach((d) => { c.dias[d] = []; });
          lidas.forEach((f) => { guardar(f); if (c.dias[f.date]) c.dias[f.date].push(f.id); });
        }
        return dias.flatMap((d) => c.dias[d].map((id) => c.fichas[id]).filter(Boolean));
      },
    }),
  };
}
