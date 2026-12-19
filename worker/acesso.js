import { jwtVerify, createRemoteJWKSet } from 'jose';
import { drizzle } from 'drizzle-orm/d1';
import { eq } from 'drizzle-orm';
import { usuario } from './db/schema.js';

// Confere o token que o Cloudflare Access coloca em cada pedido:
// assinatura (chaves públicas da equipe), equipe (issuer) e aplicativo (aud).
export async function verificarTokenAccess(token, { jwks, issuer, audience }) {
  const { payload } = await jwtVerify(token, jwks, { issuer, audience, algorithms: ['RS256'] });
  return { email: typeof payload.email === 'string' ? payload.email.toLowerCase() : null, commonName: payload.common_name ?? null };
}

let jwksRemoto;

// Só para ver as telas no próprio computador: vale quando a variável DEV_SEM_ACESSO é exatamente '1'
// (definida apenas no arquivo .dev.vars, que o git ignora; nunca no wrangler.jsonc) E o endereço do pedido
// é 127.0.0.1 ou localhost. Em qualquer outro caso o Access continua sendo exigido como sempre.
const EMAIL_DEV_LOCAL = 'dev@local.test';
function acessoLocalLiberado(c) {
  if (c.env.DEV_SEM_ACESSO !== '1') return false;
  let host;
  try {
    host = new URL(c.req.url).hostname;
  } catch {
    return false;
  }
  return host === '127.0.0.1' || host === 'localhost';
}

// `jwks` só é informado nos testes; em produção vem do endereço da equipe.
export function exigirAcesso({ jwks } = {}) {
  return async (c, next) => {
    if (acessoLocalLiberado(c)) {
      // Usuário comum da equipe (papel humano), nunca a credencial de serviço da trilha.
      const db = drizzle(c.env.DB);
      await db.insert(usuario).values({ email: EMAIL_DEV_LOCAL, nome: 'Dev Local', papel: 'rodrigo' }).onConflictDoNothing();
      const [dev] = await db.select().from(usuario).where(eq(usuario.email, EMAIL_DEV_LOCAL));
      c.set('usuario', dev);
      return next();
    }

    const token = c.req.header('cf-access-jwt-assertion');
    if (!token) return c.json({ erro: 'sem credencial' }, 401);

    const equipe = c.env.ACCESS_EQUIPE;
    // Sem equipe ou aplicativo configurados, não dá para validar o token: recusa em vez de deixar passar.
    if (!equipe || !c.env.ACCESS_AUD) return c.json({ erro: 'acesso não configurado' }, 503);
    let chaves = jwks;
    if (!chaves) {
      jwksRemoto ??= createRemoteJWKSet(new URL(`${equipe}/cdn-cgi/access/certs`));
      chaves = jwksRemoto;
    }

    let identidade;
    try {
      identidade = await verificarTokenAccess(token, { jwks: chaves, issuer: equipe, audience: c.env.ACCESS_AUD });
    } catch {
      return c.json({ erro: 'credencial inválida' }, 401);
    }
    if (!identidade.email) {
      // Credencial de serviço (sem e-mail): só vale o token do script da trilha, e só no envio da trilha.
      const configurado = c.env.TRILHA_COMMON_NAME;
      const ehEnvio = c.req.method === 'POST' && /^\/api\/trilha\/[^/]+$/.test(c.req.path);
      if (configurado && identidade.commonName === configurado && ehEnvio) {
        c.set('servico', identidade.commonName);
        return next();
      }
      return c.json({ erro: 'rota não permitida para esta credencial' }, 403);
    }

    const [u] = await drizzle(c.env.DB).select().from(usuario).where(eq(usuario.email, identidade.email));
    if (!u) return c.json({ erro: 'usuário não autorizado' }, 403);

    c.set('usuario', u);
    await next();
  };
}
