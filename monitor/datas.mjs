// Datas dos jogos das fichas criadas pelos coletores, guardadas só no PC do Lucas
// (%LOCALAPPDATA%\GestaoApostas\datas-jogos.json = { "ext-stake-sport-123": "2026-12-05", ... }).
// Desde dez/2026 a ficha nova de um coletor leva a data do jogo (comum.mjs). As fichas criadas antes continuam com a
// data da aposta até o Lucas conferir a prévia e confirmar (corrigir-datas.mjs). Cada leitura de casa acrescenta aqui
// as datas dos jogos que viu; a Cloudbet e a 4casters são lidas de novo inteiras na hora da correção.
import fs from 'node:fs';
import path from 'node:path';

export const arquivoDatas = (base) => path.join(base, 'datas-jogos.json');

export function lerDatasJogos(arquivo) {
  try {
    const j = JSON.parse(fs.readFileSync(arquivo, 'utf8'));
    return j && typeof j === 'object' && !Array.isArray(j) ? j : {};
  } catch (e) {
    return {};
  }
}

// Junta as datas novas às guardadas (a mais recente vale). Nunca para a leitura: arquivo com problema é só ignorado.
export function guardarDatasJogos(arquivo, mapa) {
  const novas = Object.entries(mapa || {}).filter(([id, d]) => /^ext-/.test(id) && /^\d{4}-\d{2}-\d{2}$/.test(d));
  if (!novas.length) return 0;
  try {
    const tudo = lerDatasJogos(arquivo);
    let mudou = 0;
    for (const [id, d] of novas) if (tudo[id] !== d) { tudo[id] = d; mudou++; }
    if (mudou) fs.writeFileSync(arquivo, JSON.stringify(tudo));
    return mudou;
  } catch (e) {
    return 0;
  }
}
