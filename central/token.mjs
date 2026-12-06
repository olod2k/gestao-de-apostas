// Usado só pelo instalar-central.ps1 (não vai para o Cloudflare): entra com o e-mail e a senha do app, que o instalador
// lê do Gerenciador de Credenciais e passa só a este processo, e escreve na saída padrão o token de renovação do
// Firebase. O instalador manda esse token direto ao Cloudflare (wrangler secret bulk); nada vai para a tela ou arquivo.
// A Central entra com ele como o Lucas (as regras do Firestore valem), sem guardar a senha em lugar nenhum.
import { signIn, LoginError } from '../monitor/firestore-rest.mjs';

try {
  const s = await signIn({ email: process.env.FIREBASE_EMAIL || '', password: process.env.FIREBASE_PASSWORD || '' });
  if (!s.refreshToken) throw new LoginError(0);
  process.stdout.write(s.refreshToken);
} catch (e) {
  const code = e instanceof LoginError ? e.code || 'HTTP ' + e.status : 'erro';
  process.stderr.write(/INVALID|PASSWORD|EMAIL/.test(code) ? 'O Firebase recusou o e-mail ou a senha do app.\n' : `Não consegui entrar no app (${code}).\n`);
  process.exit(1);
}
