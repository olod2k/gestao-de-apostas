// Limpeza única (pedido do Lucas, dez/2026): a observação é só dele, então sai das fichas o que automação escreveu.
//  1. Textos da skill do Smart Score ("Importada do Smart Score · HH:MM", "resultado conferido no Smart Score"):
//     sai só o texto; o resto da observação fica.
//  2. Observação inteira escrita por sessões de IA (conferências e importações: "Importada da Stake · HH:MM",
//     "Conferida na casa em…", "valores conferidos na Cloudbet", "tipster HH:MM", "pagou R$…", "#bilhete"…):
//     fica vazia. Observação sem nenhuma dessas marcas fica como está (a prévia lista as que ficam).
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
// Marcas das observações que as sessões de IA escreviam ao importar ou conferir apostas.
const MARCAS = /importada d[ao] |conferid[ao]s? n[ao] |valores conferidos|smart score (?:marcou|leu|registrou)|sportradar|tipster \d|(?:^|·\s*)tip do |a pedido do lucas|informado pelo lucas|(?:pagou|retorno|devolveu):? r\$|resolvida na |corrigida para |#\d{6,}|nº \d{6,}/i;

// Devolve a observação sem os textos automáticos do Smart Score (a mesma string, se não havia nenhum).
export function limparNota(notes) {
  const s = String(notes ?? '');
  if (!s.match(AUTO)) return s;
  const out = s.replace(AUTO, '\u0000').split(SPLIT).map((p) => p.trim()).filter(Boolean).join(' · ');
  return /^[\s.·•;,|\-–—]*$/.test(out) ? '' : out;
}

// Observação escrita por automação (fica vazia).
export const notaAutomatica = (notes) => MARCAS.test(String(notes ?? ''));

// Primeiro tira os textos do Smart Score (o que sobra pode ser do Lucas); se o resto ainda tem marca, esvazia.
export function novaNota(notes) {
  const s = limparNota(notes);
  return notaAutomatica(s) ? '' : s;
}

const mascara = (s) => s.replace(/\d+(?:[.,:/]\d+)*/g, '#');

export async function main(argv = process.argv.slice(2), env = process.env, deps = {}) {
  const log = deps.log || console.log;
  const aplicar = argv.includes('--aplicar');
  let store = deps.store;
  if (!store) {
    if (!(env.FIREBASE_EMAIL && env.FIREBASE_PASSWORD)) { log('Login do app não encontrado: rode pelo robo/limpar-observacoes.ps1.'); return 1; }
    store = openRestStore(await signIn({ email: env.FIREBASE_EMAIL, password: env.FIREBASE_PASSWORD }));
  }
  const all = await store.betsBetweenDates('0000-00-00', '9999-99-99');
  const comNota = all.filter((b) => typeof b.notes === 'string' && b.notes.trim());
  const mudar = comNota.filter((b) => novaNota(b.notes) !== b.notes).map((b) => ({ id: b.id, antes: b.notes, depois: novaNota(b.notes) }));
  log(`${all.length} fichas lidas; ${mudar.length} com observação automática.`);
  // Agrupadas com os números trocados por #, para conferir antes de gravar.
  const grupos = new Map();
  for (const m of mudar) {
    const k = `"${mascara(m.antes)}"  →  ${m.depois ? `"${mascara(m.depois)}"` : '(vazia)'}`;
    grupos.set(k, (grupos.get(k) || 0) + 1);
  }
  [...grupos].sort((a, b) => b[1] - a[1]).slice(0, 200).forEach(([k, n]) => log(`  ${n} ×  ${k}`));
  if (grupos.size > 200) log(`  … e mais ${grupos.size - 200} tipos.`);
  const ficam = comNota.filter((b) => novaNota(b.notes));
  if (ficam.length) {
    log(`Ficam ${ficam.length} observações (sem marca de automação):`);
    ficam.slice(0, 50).forEach((b) => log(`  ${b.deletedAt ? '[lixeira] ' : ''}"${novaNota(b.notes)}"`));
  }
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
