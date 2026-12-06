// Login da Central no Firestore (docs/monitor.md, "Central no Cloudflare").
//
// Regra do Lucas: login dele, nunca chave de administrador. O Worker guarda só o token de renovação do login do app
// (segredo FIREBASE_REFRESH_TOKEN, obtido uma vez pelo instalar-central.ps1 com o e-mail e a senha que já estão no
// Gerenciador de Credenciais do PC). Com ele pede ao Google um idToken de 1 hora e lê o Firestore pela API REST, com as
// regras de segurança valendo (só users/{uid}/** do Lucas). A senha nunca chega ao Cloudflare.
//
// O idToken fica só na memória do Worker (some quando o Cloudflare recicla o processo) e nunca vai para o KV.
// Feito para ser reaproveitado: os comandos do bot, os agendamentos e, na próxima etapa, o conector do Claude (no mesmo
// Worker) abrem o Firestore por abrirFirestore(env).
import { refreshLogin, openRestStore, LoginError, FirestoreRestError } from '../../monitor/firestore-rest.mjs';

const FOLGA_MS = 5 * 60000; // renova 5 min antes de vencer

let sessao = null; // { uid, idToken, expiresAt, de } — de = final do token de renovação usado (trocou o segredo: entra de novo)

export class SemLoginError extends Error {
  constructor() { super('login do app não configurado na Central'); }
}

export function esquecerSessao() { sessao = null; }

export async function abrirFirestore(env, { fetchFn = (...a) => fetch(...a), now = () => Date.now() } = {}) {
  const token = String(env.FIREBASE_REFRESH_TOKEN || '').trim();
  if (!token) throw new SemLoginError();
  const de = token.slice(-12);
  if (!sessao || sessao.de !== de || sessao.expiresAt - FOLGA_MS < now()) {
    const antes = now();
    const r = await refreshLogin({ refreshToken: token, fetchFn });
    // Validade pelo mesmo relógio que confere (o refreshLogin usa o do sistema): 1 h a partir do pedido.
    sessao = { uid: r.uid, idToken: r.idToken, expiresAt: antes + (r.expiresAt - Date.now()), de };
  }
  return openRestStore({ uid: sessao.uid, idToken: sessao.idToken, fetchFn });
}

// Frase curta para o Telegram (nunca valores, endereços nem tokens).
export function descrever(e) {
  if (e instanceof SemLoginError) return 'o login do app ainda não foi guardado na Central (rode o instalar-central.ps1)';
  if (e instanceof LoginError) {
    if (e.status === 0) return 'o login do Google não respondeu';
    if (/TOKEN_EXPIRED|INVALID_REFRESH_TOKEN|USER_DISABLED|USER_NOT_FOUND|INVALID_GRANT/.test(e.code || '')) {
      return 'o login do app guardado na Central não vale mais (a senha do app mudou?): rode o instalar-central.ps1 -TrocarLogin';
    }
    return `o login do Google recusou (HTTP ${e.status})`;
  }
  if (e instanceof FirestoreRestError) {
    if (e.status === 0) return 'o Firestore não respondeu';
    if (e.status === 429) return 'o Firestore pediu para esperar (limite de uso; se continuar, a cota grátis do dia acabou e volta às 5h de Brasília)';
    if (e.status === 400 && e.code === 'FAILED_PRECONDITION') return 'falta criar os índices do Firestore (firebase deploy --only firestore:indexes)';
    if (e.status === 401 || e.status === 403) return `o Firestore recusou o acesso (HTTP ${e.status})`;
    return `o Firestore respondeu HTTP ${e.status}`;
  }
  return (e && e.name) || 'erro desconhecido';
}
