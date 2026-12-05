// Partes comuns das leituras feitas no PC pela extensão do Chrome (stake.mjs) e pelo robô (fase 5 do docs/monitor.md):
// achar a conta da casa em Contas monitoradas (ou montar a que vai ser criada) e a simulação da primeira leitura.
import { localDate } from './comum.mjs';

// Conta da casa em settings/monitor: a do coletor pedido, senão qualquer conta daquela casa.
export function acharConta(settings, re, coletor) {
  const contas = ((settings && settings.accounts) || []).filter((a) => a && re.test(a.house || ''));
  return contas.find((a) => a.collector === coletor) || contas.find((a) => a.collector === 'extensao' || a.collector === 'robo') || contas[0] || null;
}

// Conta que o programa cria quando a casa ainda não está em Contas monitoradas (pedido do Lucas, dez/2026): mesmo
// formato do app (id "acc-…", nome "<Casa> principal"), banca das outras contas monitoradas (se todas usam a mesma),
// senão a banca ativa do app, senão a primeira. Devolve { conta, banca } (banca = nome, para a simulação).
export async function contaNova(store, settings, { nome, moeda, coletor, agora = Date.now() }) {
  const contas = (settings && settings.accounts) || [];
  const bancos = (await store.setting('banks')) || {};
  const lista = Array.isArray(bancos.list) ? bancos.list.filter((b) => b && b.id) : [];
  const usadas = new Set(contas.map((a) => a && a.bankId).filter(Boolean));
  let bankId = usadas.size === 1 ? [...usadas][0] : '';
  if (!lista.some((b) => b.id === bankId)) bankId = lista.some((b) => b.id === bancos.active) ? bancos.active : (lista[0] && lista[0].id) || '';
  const banca = (lista.find((b) => b.id === bankId) || {}).name || 'Principal';
  let name = `${nome} principal`;
  for (let i = 2; contas.some((a) => String((a && a.name) || '').toLowerCase() === name.toLowerCase()); i++) name = `${nome} ${i}`;
  return { conta: { id: 'acc-' + agora.toString(36), house: nome, name, bankId, currency: moeda, collector: coletor }, banca };
}

// No ensaio (simulação) nada é gravado: as gravações viram o plano mostrado ao Lucas.
export function soLeitura(store, plano) {
  return Object.assign({}, store, {
    create(bet) { plano.push({ tipo: 'nova', bet }); },
    update(id, fields) { plano.push({ tipo: 'liga', id, fields }); },
    setBalance() {}, saveState() {}, async commit() {}, async addMonitorAccount() {}, async setHouseTxs() {},
  });
}
const br = (iso) => (iso ? iso.slice(8, 10) + '/' + iso.slice(5, 7) : '');
const reais = (v) => 'R$ ' + (Number(v) || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export function linhasDoPlano(plano, bets) {
  const porExt = new Map(bets.map((b) => [b.extId, b]));
  const linhas = [];
  for (const p of plano) {
    if (p.tipo === 'nova') {
      const b = p.bet;
      linhas.push({ tipo: 'nova', conferir: !!b.review, texto: `${br(b.date)} · ${b.teams || b.team1 || ''} · odd ${b.odd} · ${reais(b.stake)} · ${b.result}` });
    } else if (p.fields.extId) {
      const b = porExt.get(p.fields.extId) || {};
      linhas.push({ tipo: 'liga', conferir: !!p.fields.review, ficha: p.id,
        texto: `${br(localDate(b.placedAt || 0))} · ${b.event || ''} · odd ${b.odd} · ${reais(p.fields.stake ?? b.stake)} · ${p.fields.result}` });
    }
  }
  return linhas;
}
