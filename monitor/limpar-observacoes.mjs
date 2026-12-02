// Limpeza única (pedido do Lucas, dez/2026): tira das observações das fichas os textos que a skill do Smart Score
// escrevia sozinha ("Importada do Smart Score · HH:MM" e "resultado conferido no Smart Score"). O que o Lucas
// escreveu na observação fica como está.
//
//   node limpar-observacoes.mjs             → só mostra o que mudaria (não grava nada)
//   node limpar-observacoes.mjs --aplicar   → guarda um backup {id: observação antiga} em MONITOR_BACKUP_ARQUIVO
//                                             e grava só notes e updatedAt (para os outros aparelhos receberem)
// Acesso: FIREBASE_EMAIL e FIREBASE_PASSWORD (login do app; o robo/limpar-observacoes.ps1 tira do cofre do Windows).
// Roda só no PC (a saída mostra as observações), nunca no GitHub.
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { signIn, openRestStore } from './firestore-rest.mjs';
import { describe } from './cloudbet.mjs';

const AUTO = /importada do smart score(?:\s*[·•|,\-–—]?\s*(?:às\s*)?\d{1,2}[:h]\d{2})?|resultado conferido no smart score/gi;
const SEP = '[\\s·•;,|\\-–—]*';
const SPLIT = new RegExp(SEP + '\u0000' + SEP);

// Devolve a observação sem os textos automáticos (a mesma string, se não havia nenhum).
export function limparNota(notes) {
  const s = String(notes ?? '');
  if (!s.match(AUTO)) return s;
  const out = s.replace(AUTO, '\u0000').split(SPLIT).map((p) => p.trim()).filter(Boolean).join(' · ');
  return /^[\s.·•;,|\-–—]*$/.test(out) ? '' : out;
}

export async function main(argv = process.argv.slice(2), env = process.env, deps = {}) {
  const log = deps.log || console.log;
  const aplicar = argv.includes('--aplicar');
  let store = deps.store;
  if (!store) {
    if (!(env.FIREBASE_EMAIL && env.FIREBASE_PASSWORD)) { log('Login do app não encontrado: rode pelo robo/limpar-observacoes.ps1.'); return 1; }
    store = openRestStore(await signIn({ email: env.FIREBASE_EMAIL, password: env.FIREBASE_PASSWORD }));
  }
  const all = await store.betsBetweenDates('0000-00-00', '9999-99-99');
  const mudar = all.filter((b) => typeof b.notes === 'string' && b.notes && limparNota(b.notes) !== b.notes)
    .map((b) => ({ id: b.id, antes: b.notes, depois: limparNota(b.notes) }));
  log(`${all.length} fichas lidas; ${mudar.length} com observação automática do Smart Score.`);
  // Exemplos agrupados (hora trocada por HH:MM), para conferir antes de gravar.
  const grupos = new Map();
  for (const m of mudar) {
    const k = `"${m.antes.replace(/\d{1,2}[:h]\d{2}/g, 'HH:MM')}"  →  ${m.depois ? `"${m.depois}"` : '(vazia)'}`;
    grupos.set(k, (grupos.get(k) || 0) + 1);
  }
  [...grupos].sort((a, b) => b[1] - a[1]).slice(0, 25).forEach(([k, n]) => log(`  ${n} ×  ${k}`));
  if (grupos.size > 25) log(`  … e mais ${grupos.size - 25} tipos.`);
  if (!aplicar) { log('Prévia: nada foi gravado. Para limpar, rode de novo com -Aplicar.'); return 0; }
  if (!mudar.length) { log('Nada a limpar.'); return 0; }
  const backup = deps.backupFile || env.MONITOR_BACKUP_ARQUIVO;
  if (!backup) { log('Sem arquivo de backup (MONITOR_BACKUP_ARQUIVO): nada foi gravado.'); return 1; }
  fs.writeFileSync(backup, JSON.stringify(Object.fromEntries(mudar.map((m) => [m.id, m.antes])), null, 1));
  const now = deps.now || Date.now();
  mudar.forEach((m) => store.update(m.id, { notes: m.depois, updatedAt: now }));
  await store.commit();
  log(`${mudar.length} observações limpas. Backup das antigas: ${backup}`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then((code) => process.exit(code), (e) => { console.log('Falhou: ' + describe(e) + '.'); process.exit(1); });
}
