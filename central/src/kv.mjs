// KV do Cloudflare (plano grátis: 100 mil leituras e 1.000 gravações por dia). Guarda só o que é da Central:
// configuração (modo, resumo diário), avisos de coletor parado já mandados, respostas aos avisos de saldo, cópia de
// segurança de settings/houses antes de gravar, o último relatório semanal e caches de mensagens. Nenhum token.
export function makeKV(ns) {
  return {
    async get(chave) {
      if (!ns) return null;
      const v = await ns.get(chave);
      if (v == null) return null;
      try { return JSON.parse(v); } catch (e) { return null; }
    },
    // ttlS: some sozinho depois de tantos segundos (mínimo do Cloudflare: 60).
    async put(chave, valor, ttlS) {
      if (!ns) return;
      await ns.put(chave, JSON.stringify(valor), ttlS ? { expirationTtl: Math.max(60, Math.round(ttlS)) } : undefined);
    },
    async del(chave) { if (ns) await ns.delete(chave); },
  };
}

// Configuração da Central (KV "config"): modo 'teste' (bot de teste, agendamentos com 🧪, botões de saldo só simulam)
// ou 'producao'; resumoDiario ligado/desligado (desligado de fábrica: o Lucas decide depois).
export const CONFIG_PADRAO = { modo: 'teste', resumoDiario: false };
export async function lerConfig(kv) {
  return Object.assign({}, CONFIG_PADRAO, (await kv.get('config')) || {});
}
export async function gravarConfig(kv, mudancas) {
  const c = Object.assign(await lerConfig(kv), mudancas);
  await kv.put('config', c);
  return c;
}
