// Cópia das fichas guardada no PC (%LOCALAPPDATA%\GestaoApostas\fichas-bot.json) para o bot do Telegram (bot.mjs).
// Por quê (4/dez/2026): a cota grátis do Firestore é de 50 mil leituras por dia e o histórico inteiro tem ~4,3 mil
// fichas (com a lixeira): cada "Tudo" do /historico lia todas. Com a cópia, o bot busca só o que mudou desde a última
// vez (fichas com updatedAt maior e exclusões de vez) e responde a partir dela: cada pedido custa poucas leituras.
// A cópia nasce no primeiro "Tudo" (ou relê inteira depois de 7 dias, para não acumular diferença); antes disso, os
// outros botões usam as consultas filtradas de sempre. Só leitura: nada volta para o app.
import fs from 'node:fs';

export const REFAZER_MS = 7 * 24 * 3600e3; // relê tudo uma vez por semana
export const FOLGA_MS = 10 * 60000; // relógios de aparelhos diferentes: pede de novo os 10 min antes da última busca

export function lerCopia(arquivo) {
  try {
    const c = JSON.parse(fs.readFileSync(arquivo, 'utf8'));
    if (c && c.bets && Number.isFinite(c.at) && Number.isFinite(c.full)) return c;
  } catch (e) { /* sem cópia */ }
  return null;
}
function gravar(arquivo, c) {
  try { fs.writeFileSync(arquivo + '.novo', JSON.stringify(c)); fs.renameSync(arquivo + '.novo', arquivo); } catch (e) { /* fica a anterior */ }
}

// store com allBets/betsBetweenDates/openBets/betsToReview respondidos pela cópia (quando há); o resto passa direto.
// info.leitura diz o que foi lido nesta vez: 'cópia' (só o que mudou), 'inteira' ou 'direto' (sem cópia).
export function comCopia(store, arquivo, { now = () => Date.now() } = {}) {
  const info = { leitura: 'direto' };
  async function carregar(forcar) {
    const c = lerCopia(arquivo), agora = now();
    if (c && agora - c.full < REFAZER_MS && typeof store.betsUpdatedSince === 'function') {
      const desde = c.at - FOLGA_MS;
      const [mudou, apagadas] = await Promise.all([store.betsUpdatedSince(desde), store.tombstonesSince(desde)]);
      mudou.forEach((d) => { c.bets[d.id] = d; });
      apagadas.forEach((id) => { delete c.bets[id]; });
      c.at = agora;
      gravar(arquivo, c);
      info.leitura = 'cópia';
      return c;
    }
    if (!forcar) return null;
    const todas = await store.allBets();
    const nova = { at: agora, full: agora, bets: Object.fromEntries(todas.map((d) => [d.id, d])) };
    gravar(arquivo, nova);
    info.leitura = 'inteira';
    return nova;
  }
  // Uma busca por pedido, mesmo com várias consultas juntas; "Tudo" (forcar) sem cópia lê inteira uma vez.
  let promessa = null, forcada = false;
  function atualizar(forcar) {
    if (!promessa || (forcar && !forcada)) {
      const antes = promessa;
      forcada = forcada || forcar;
      promessa = (async () => (antes && (await antes)) || carregar(forcar))();
    }
    return promessa;
  }
  const lista = (c) => Object.values(c.bets);
  return {
    info,
    store: Object.assign({}, store, {
      async allBets() { return lista(await atualizar(true)); },
      async betsBetweenDates(de, ate) {
        const c = await atualizar(false);
        return c ? lista(c).filter((b) => b.date >= de && b.date <= ate) : store.betsBetweenDates(de, ate);
      },
      async openBets() {
        const c = await atualizar(false);
        return c ? lista(c).filter((b) => b.result === 'pendente') : store.openBets();
      },
      async betsToReview() {
        const c = await atualizar(false);
        return c ? lista(c).filter((b) => b.review === 'conferir') : store.betsToReview();
      },
    }),
  };
}
