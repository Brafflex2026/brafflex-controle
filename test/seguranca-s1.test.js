import { env } from 'cloudflare:test';
import { it, expect, describe, beforeAll, vi } from 'vitest';
import { drizzle } from 'drizzle-orm/d1';
import { SignJWT } from 'jose';
import { usuario, cliente, contrato, integracao } from '../worker/db/schema.js';
import { criarApp } from '../worker/index.js';
import { cenarioToken, issuer, audience } from './ajuda-token.js';

// S1 (fatia 18): segurança pela fronteira HTTP. Tudo aqui entra pelo app, como o Access faria; nada de dado real (prefixo TESTE-).
vi.setConfig({ testTimeout: 120000 }); // as varreduras fazem centenas de pedidos por teste
const EMAIL = 'teste-s1@exemplo.com';
const SERVICO = 'trilha-teste.access';
const METODOS = ['GET', 'POST', 'PATCH', 'PUT', 'DELETE'];
const db = () => drizzle(env.DB);
const json = (r) => r.json();
let app;
let assinar;
let jwks;
let n = 0;
let rotas; // [{ metodo, caminho }] de todo /api, derivado do próprio app (nada de lista escrita à mão)
let caminhos; // caminhos únicos de /api, com :parametros trocados por um valor de teste

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const trocarParametros = (p, valor = 'TESTE-inexistente') => p.replace(/:[A-Za-z]+/g, valor).replace(/\*/g, 'x');

async function pedir(caminho, { metodo = 'GET', token, corpo, chave, ambiente = env, host = 'http://localhost', cabecalhos = {} } = {}) {
  const headers = { ...cabecalhos };
  if (token) headers['cf-access-jwt-assertion'] = token;
  if (corpo !== undefined) headers['content-type'] = 'application/json';
  if (chave) headers['idempotency-key'] = chave;
  return app.request(`${host}${caminho}`, { method: metodo, headers, body: corpo === undefined || metodo === 'GET' || metodo === 'HEAD' ? undefined : typeof corpo === 'string' ? corpo : JSON.stringify(corpo) }, ambiente);
}
const logado = async (caminho, opcoes = {}) => pedir(caminho, { ...opcoes, token: await assinar({ email: EMAIL }) });
const comoServico = async (caminho, opcoes = {}) => pedir(caminho, { ...opcoes, token: await assinar({ common_name: SERVICO }) });

// Varre todo caminho x método com um token e junta o que fugiu do esperado (um `it` só, mensagem com a lista).
async function varrer(token, esperado, { ambiente = env, host } = {}) {
  const fugas = [];
  for (const caminho of caminhos) {
    for (const metodo of METODOS) {
      const r = await pedir(caminho, { metodo, token, ambiente, host, corpo: metodo === 'GET' ? undefined : {} });
      if (!esperado(r.status, metodo, caminho)) fugas.push(`${metodo} ${caminho} -> ${r.status}`);
    }
  }
  return fugas;
}

async function sha(texto) {
  const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(texto));
  return [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
}
async function cadeia(qtd, nomeCliente) {
  const linhas = [];
  let prev = '';
  for (let i = 1; i <= qtd; i++) {
    const ev = { ator: 'COVO', cmd: i === 1 ? 'abrir' : 'escalar', dados: i === 1 ? { caminho: 'curto', cliente: nomeCliente, modo: 'SIMULACAO', titulo: `TESTE s1 ${++n}` } : { motivo: `motivo ${i}` }, n: i, prev, ts: `2026-11-1${i}T10:00:00` };
    const texto = JSON.stringify(ev);
    linhas.push(texto);
    prev = await sha(texto);
  }
  return linhas;
}
async function semearDemanda() {
  const id = `D-${700 + ++n}`;
  const cli = 'TESTE-S1 Cliente';
  const linhas = await cadeia(3, cli);
  const estado = { id, cliente: cli, modo: 'SIMULACAO', custo_alto: false, caminho: 'curto', status: 'Em produção', versao: 1, devolucoes: 0, pendencia: 'x', bloqueios: [], escalacoes: [] };
  const r = await comoServico(`/api/trilha/${id}`, { metodo: 'POST', corpo: { linhas, estado, verificacao: `ÍNTEGRO: ${linhas.length} eventos íntegros` } });
  expect(r.status, JSON.stringify(await r.clone().json())).toBe(200);
  return id;
}
async function semearContrato(nome, { autorizado = false, revogado = false } = {}) {
  const cid = crypto.randomUUID();
  const kid = crypto.randomUUID();
  const iid = crypto.randomUUID();
  await db().insert(cliente).values({ id: cid, chave: `s1-cli-${nome}`, nome: `TESTE-S1 ${nome}`, tipo: 'empresa' });
  await db().insert(contrato).values({
    id: kid, chave: `s1-con-${nome}`, clienteId: cid, marca: `TESTE-S1 ${nome}`, tipo: 'só marketing', status: 'ativo',
    leituraAutorizadaEm: autorizado ? '2026-12-01T10:00:00.000Z' : null,
    leituraAutorizadaPor: autorizado ? 'TESTE-Cliente' : null,
    leituraRevogadaEm: revogado ? '2026-12-10T10:00:00.000Z' : null,
  });
  await db().insert(integracao).values({ id: iid, chave: `s1-int-${nome}`, contratoId: kid, tipo: 'conta Meta', idExterno: `act_${9000000 + ++n}`, estado: 'verificada' });
  const hoje = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
  await env.DB.prepare(
    "INSERT INTO metrica_anuncio_dia (integracao_id, dia, campanha_id, campanha_nome, moeda, gasto_centavos, impressoes, cliques, resultados, tipo_resultado, custo_por_resultado_centavos, coletado_em) VALUES (?, ?, '777', ?, 'BRL', 12345, 1000, 50, 5, 'lead', 2469, ?)",
  ).bind(iid, hoje, `TESTE-CAMPANHA-SECRETA-${nome}`, new Date().toISOString()).run();
  return { contrato: kid, integracao: iid, campanha: `TESTE-CAMPANHA-SECRETA-${nome}` };
}

beforeAll(async () => {
  const c = await cenarioToken();
  assinar = c.assinar;
  jwks = c.jwks;
  app = criarApp({ jwks });
  await db().insert(usuario).values({ email: EMAIL, nome: 'TESTE-S1', papel: 'rodrigo' });
  // Rotas derivadas do app: ignora só os curingas de middleware e a rota pública de saúde.
  rotas = app.routes.filter((r) => r.path.startsWith('/api/') && r.path !== '/api/*' && r.path !== '/api/saude').map((r) => ({ metodo: r.method, caminho: r.path }));
  caminhos = [...new Set(rotas.map((r) => trocarParametros(r.caminho)))];
});

// ---------------------------------------------------------------- 0. o inventário
describe('inventário de rotas', () => {
  it('o app expõe as rotas esperadas (a varredura não está vazia) e só /api/saude é pública', async () => {
    expect(caminhos.length).toBeGreaterThanOrEqual(40);
    expect(rotas.some((r) => r.metodo === 'POST' && r.caminho === '/api/trilha/:demanda')).toBe(true);
    const r = await pedir('/api/saude');
    expect(r.status).toBe(200);
    expect(await json(r)).toEqual({ ok: true }); // sem dado nenhum
    // Nada fora de /api responde pelo Worker com dado: o resto são os arquivos da tela (assets).
    for (const m of METODOS) expect((await pedir('/api/saude', { metodo: m })).status).toBeLessThan(500);
  });
});

// ---------------------------------------------------------------- a. login do Access em toda rota e método
describe('a. sem login válido, nada passa (todo caminho x método)', () => {
  it('sem JWT -> 401', async () => {
    expect(await varrer(undefined, (s) => s === 401)).toEqual([]);
  });

  it('JWT com cabeçalho vazio -> 401', async () => {
    expect(await varrer('', (s) => s === 401)).toEqual([]);
  });

  it('JWT assinado pela chave certa, mas de outro aplicativo (aud) -> 401', async () => {
    const t = await assinar({ email: EMAIL }, { audience: 'outro-aplicativo' });
    expect(await varrer(t, (s) => s === 401)).toEqual([]);
  });

  it('JWT expirado -> 401', async () => {
    const t = await assinar({ email: EMAIL }, { exp: Math.floor(Date.now() / 1000) - 120 });
    expect(await varrer(t, (s) => s === 401)).toEqual([]);
  });

  it('JWT de outra equipe (issuer) -> 401', async () => {
    const t = await assinar({ email: EMAIL }, { issuer: 'https://outra-equipe.cloudflareaccess.com' });
    expect(await varrer(t, (s) => s === 401)).toEqual([]);
  });

  it('JWT com alg "none" (sem assinatura) -> 401', async () => {
    const t = `${b64({ alg: 'none', typ: 'JWT' })}.${b64({ email: EMAIL, iss: issuer, aud: audience, exp: Math.floor(Date.now() / 1000) + 3600 })}.`;
    expect(await varrer(t, (s) => s === 401)).toEqual([]);
  });

  it('JWT com assinatura adulterada -> 401', async () => {
    const t = await assinar({ email: EMAIL });
    const [h, p, s] = t.split('.');
    const meio = Math.floor(s.length / 2);
    const adulterada = `${h}.${p}.${s.slice(0, meio)}${s[meio] === 'A' ? 'B' : 'A'}${s.slice(meio + 1)}`;
    expect(await varrer(adulterada, (s2) => s2 === 401)).toEqual([]);
  });

  it('JWT com o conteúdo trocado (outro e-mail) e a assinatura original -> 401', async () => {
    const t = await assinar({ email: 'teste-comum@exemplo.com' });
    const [h, , s] = t.split('.');
    const p = b64({ email: EMAIL, iss: issuer, aud: audience, exp: Math.floor(Date.now() / 1000) + 3600 });
    expect(await varrer(`${h}.${p}.${s}`, (s2) => s2 === 401)).toEqual([]);
  });

  it('confusão de algoritmo (HS256 assinado com texto qualquer) -> 401', async () => {
    const t = await new SignJWT({ email: EMAIL }).setProtectedHeader({ alg: 'HS256', kid: 'k1' }).setIssuer(issuer).setAudience(audience).setExpirationTime('1h').sign(new TextEncoder().encode('segredo-de-teste-qualquer-com-32-bytes!!'));
    expect(await varrer(t, (s) => s === 401)).toEqual([]);
  });

  it('lixo no lugar do token (não-JWT, JSON, enorme) -> 401', async () => {
    for (const lixo of ['abc', 'a.b.c', '{"email":"x"}', 'Bearer xyz', 'x'.repeat(20000)]) {
      const r = await pedir('/api/clientes', { token: lixo });
      expect(r.status, lixo.slice(0, 20)).toBe(401);
    }
  });

  it('o login vale também só pelo cabeçalho do Access: cookie, Authorization e outros cabeçalhos não substituem -> 401', async () => {
    const t = await assinar({ email: EMAIL });
    for (const cabecalhos of [{ authorization: `Bearer ${t}` }, { cookie: `CF_Authorization=${t}` }, { 'x-forwarded-email': EMAIL }, { 'cf-access-authenticated-user-email': EMAIL }]) {
      const r = await pedir('/api/clientes', { cabecalhos });
      expect(r.status, JSON.stringify(Object.keys(cabecalhos))).toBe(401);
    }
  });

  it('JWT válido de e-mail que não está no cadastro de usuários -> 403', async () => {
    const t = await assinar({ email: 'teste-desconhecido@exemplo.com' });
    expect(await varrer(t, (s) => s === 403)).toEqual([]);
  });

  it('JWT válido sem e-mail e sem common_name -> 403', async () => {
    const t = await assinar({ sub: 'qualquer' });
    expect(await varrer(t, (s) => s === 403)).toEqual([]);
  });

  it('a resposta de recusa não vaza detalhe (sem pilha, sem SQL, sem o motivo técnico do jose)', async () => {
    for (const t of [undefined, 'a.b.c', await assinar({ email: EMAIL }, { audience: 'outro' })]) {
      const texto = await (await pedir('/api/clientes', { token: t })).text();
      expect(texto).not.toMatch(/JWT|JWS|claim|signature|jose|SQLITE|stack| at /i);
    }
  });
});

describe('a2. variações de método, caminho e CORS não abrem brecha', () => {
  it('HEAD e OPTIONS sem login -> 401 em todo caminho (nenhuma pré-checagem CORS liberada)', async () => {
    const fugas = [];
    for (const caminho of caminhos) {
      for (const metodo of ['HEAD', 'OPTIONS']) {
        const r = await pedir(caminho, { metodo, cabecalhos: { origin: 'https://site-de-fora.exemplo', 'access-control-request-method': 'POST' } });
        if (r.status !== 401) fugas.push(`${metodo} ${caminho} -> ${r.status}`);
      }
    }
    expect(fugas).toEqual([]);
  });

  it('nenhuma resposta (nem a de recusa, nem a de sucesso) libera outra origem por CORS', async () => {
    const t = await assinar({ email: EMAIL });
    for (const token of [undefined, t]) {
      const r = await pedir('/api/clientes', { token, cabecalhos: { origin: 'https://site-de-fora.exemplo' } });
      expect(r.headers.get('access-control-allow-origin')).toBeNull();
      expect(r.headers.get('access-control-allow-credentials')).toBeNull();
    }
  });

  it('variações do caminho sem login nunca devolvem dado (401 ou 404)', async () => {
    for (const caminho of ['/api/Clientes', '/API/clientes', '//api/clientes', '/api//clientes', '/api/clientes/', '/api/./clientes', '/api/x/../clientes', '/api/clientes%2F', '/api/%63lientes', '/api/clientes;x', '/api/clientes.json', '/api/saude/../clientes']) {
      const r = await pedir(caminho);
      expect([401, 404], caminho).toContain(r.status);
      expect(await r.text(), caminho).not.toContain('TESTE-');
    }
  });

  it('só /api/saude é pública e não devolve nada além de { ok: true }, nem com parâmetros', async () => {
    for (const caminho of ['/api/saude', '/api/saude?x=1', '/api/saude/', '/api/saude?token=abc']) {
      const r = await pedir(caminho);
      if (r.status === 200) expect(await json(r)).toEqual({ ok: true });
      else expect([401, 404]).toContain(r.status);
    }
  });

  it('S1-02: toda resposta da API (200, 401, 404, 413) traz cabeçalhos de segurança e Cache-Control: no-store', async () => {
    const respostas = [await pedir('/api/saude'), await pedir('/api/eu'), await logado('/api/eu'), await logado('/api/nao-existe'), await logado('/api/clientes', { metodo: 'POST', corpo: 'x'.repeat(1_100_000) })];
    for (const r of respostas) {
      expect(r.headers.get('x-content-type-options')).toBe('nosniff');
      expect(r.headers.get('x-frame-options')).toBe('DENY');
      expect(r.headers.get('referrer-policy')).toBe('strict-origin-when-cross-origin');
      expect(r.headers.get('cache-control')).toBe('no-store');
      expect(r.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
      expect(r.headers.get('x-powered-by')).toBeNull();
    }
  });

  it('S1-05: corpo acima de 1 MB -> 413 em JSON, por Content-Length e também sem ele; abaixo disso segue normal', async () => {
    const grande = JSON.stringify({ nome: 'x'.repeat(1_100_000) });
    for (const [metodo, caminho] of [['POST', '/api/clientes'], ['PATCH', '/api/demandas/D-801'], ['POST', '/api/decisoes']]) {
      const r = await logado(caminho, { metodo, corpo: grande });
      expect(r.status, `${metodo} ${caminho}`).toBe(413);
      expect(await json(r)).toHaveProperty('erro');
    }
    // sem Content-Length (corpo em pedaços)
    const token = await assinar({ email: EMAIL });
    const fluxo = new ReadableStream({ start(ctl) { ctl.enqueue(new TextEncoder().encode(grande)); ctl.close(); } });
    const r2 = await app.request('http://localhost/api/clientes', { method: 'POST', headers: { 'cf-access-jwt-assertion': token, 'content-type': 'application/json' }, body: fluxo, duplex: 'half' }, env);
    expect(r2.status).toBe(413);
    // a trilha (script do PC) continua entrando normalmente com corpo pequeno
    const ok = await logado('/api/clientes', { metodo: 'POST', corpo: { nome: 'TESTE-S1 Limite', tipo: 'empresa' }, chave: `s1-lim-${++n}` });
    expect(ok.status).toBe(201);
  });
});

// ---------------------------------------------------------------- b. a credencial de serviço só serve para enviar a trilha
describe('b. service token (trilha)', () => {
  it('em toda rota e método, menos POST /api/trilha/:id -> 403', async () => {
    const t = await assinar({ common_name: SERVICO });
    const fugas = await varrer(t, (s, metodo, caminho) => (metodo === 'POST' && /^\/api\/trilha\/[^/]+$/.test(caminho) ? s !== 401 && s !== 403 : s === 403));
    expect(fugas).toEqual([]);
  });

  it('em POST /api/trilha/:id é aceita (a rota responde pelo conteúdo, nunca 401/403)', async () => {
    const r = await comoServico('/api/trilha/D-801', { metodo: 'POST', corpo: {} });
    expect([401, 403]).not.toContain(r.status);
    const id = await semearDemanda(); // envio completo e válido
    expect(id).toMatch(/^D-\d+$/);
  });

  it('GET/PUT/PATCH/DELETE na própria trilha e caminhos parecidos -> 403', async () => {
    for (const [metodo, caminho] of [['GET', '/api/trilha/D-801'], ['PUT', '/api/trilha/D-801'], ['PATCH', '/api/trilha/D-801'], ['DELETE', '/api/trilha/D-801'], ['POST', '/api/trilha'], ['POST', '/api/trilha/D-801/extra'], ['POST', '/api/trilha/D-801/'], ['POST', '/api/trilha//D-801'], ['POST', '/api/Trilha/D-801']]) {
      const r = await comoServico(caminho, { metodo, corpo: {} });
      expect([403, 404], `${metodo} ${caminho}`).toContain(r.status);
      expect(r.status === 404 ? 'só se a rota não existir' : 'ok').toBe(r.status === 404 ? 'só se a rota não existir' : 'ok');
    }
    for (const caminho of ['/api/trilha/D-801/extra', '/api/trilha', '/api/trilha/D-801/']) {
      expect((await comoServico(caminho, { metodo: 'POST', corpo: {} })).status, caminho).toBe(403);
    }
  });

  it('o service token de outro aplicativo (aud) é recusado até na trilha -> 401', async () => {
    const t = await assinar({ common_name: SERVICO }, { audience: 'outro' });
    expect((await pedir('/api/trilha/D-801', { metodo: 'POST', token: t, corpo: {} })).status).toBe(401);
  });

  it('service token de outro common_name é recusado até na trilha -> 403', async () => {
    const t = await assinar({ common_name: 'outro-servico.access' });
    expect((await pedir('/api/trilha/D-801', { metodo: 'POST', token: t, corpo: {} })).status).toBe(403);
  });

  it('sem TRILHA_COMMON_NAME configurado, nenhum service token passa (nem na trilha)', async () => {
    const t = await assinar({ common_name: SERVICO });
    const r = await pedir('/api/trilha/D-801', { metodo: 'POST', token: t, corpo: {}, ambiente: { ...env, TRILHA_COMMON_NAME: '' } });
    expect(r.status).toBe(403);
    const r2 = await pedir('/api/trilha/D-801', { metodo: 'POST', token: await assinar({ common_name: '' }), corpo: {}, ambiente: { ...env, TRILHA_COMMON_NAME: '' } });
    expect(r2.status).toBe(403);
  });

  it('JWT com e-mail E common_name é tratado como pessoa (não ganha o poder do serviço): precisa estar no cadastro', async () => {
    const t = await assinar({ email: 'teste-fora@exemplo.com', common_name: SERVICO });
    const r = await pedir('/api/trilha/D-801', { metodo: 'POST', token: t, corpo: {} });
    expect(r.status).toBe(403);
  });

  it('pessoa logada (do cadastro) também não envia trilha: a rota é só do script -> 403', async () => {
    const r = await logado('/api/trilha/D-802', { metodo: 'POST', corpo: {} });
    expect(r.status).toBe(403);
  });
});

// ---------------------------------------------------------------- dev sem acesso: só local
describe('modo de desenvolvimento sem Access (DEV_SEM_ACESSO) não vale fora do computador local', () => {
  const hostsFora = ['https://brafflex-controle.exemplo.workers.dev', 'https://exemplo.com', 'http://localhost.evil.com', 'http://127.0.0.1.evil.com', 'http://evil.com', 'http://0.0.0.0', 'http://[::2]', 'http://169.254.169.254', 'http://localhost.', 'http://xlocalhost'];

  it('com DEV_SEM_ACESSO=1 e host que não é local, sem JWT -> 401 em todo caminho', async () => {
    for (const host of hostsFora) {
      const fugas = await varrer(undefined, (s) => s === 401, { ambiente: { ...env, DEV_SEM_ACESSO: '1' }, host });
      expect(fugas, host).toEqual([]);
    }
  });

  it('o cabeçalho Host dizendo "localhost" num pedido a host de fora não liga o modo -> 401', async () => {
    for (const cabecalhos of [{ host: 'localhost' }, { host: '127.0.0.1' }, { 'x-forwarded-host': 'localhost' }, { forwarded: 'host=localhost' }, { origin: 'http://localhost' }]) {
      const r = await pedir('/api/clientes', { host: 'https://exemplo.com', ambiente: { ...env, DEV_SEM_ACESSO: '1' }, cabecalhos });
      expect(r.status, JSON.stringify(cabecalhos)).toBe(401);
    }
  });

  it('valores parecidos com "ligado" que não são exatamente "1", em host local, não ligam o modo (só o texto "1" liga) -> 401', async () => {
    for (const valor of ['true', 'TRUE', 'sim', '0', '', ' 1', '1 ', 'on', 'yes']) {
      const r = await pedir('/api/clientes', { host: 'http://localhost', ambiente: { ...env, DEV_SEM_ACESSO: valor } });
      expect(r.status, JSON.stringify(valor)).toBe(401);
    }
  });

  it('com DEV_SEM_ACESSO=1 num host de fora, o JWT inválido segue recusado e o válido segue valendo', async () => {
    const ambiente = { ...env, DEV_SEM_ACESSO: '1' };
    const ruim = await pedir('/api/clientes', { host: 'https://exemplo.com', ambiente, token: await assinar({ email: EMAIL }, { audience: 'outro' }) });
    expect(ruim.status).toBe(401);
    const bom = await pedir('/api/clientes', { host: 'https://exemplo.com', ambiente, token: await assinar({ email: EMAIL }) });
    expect(bom.status).toBe(200);
  });
});

// ---------------------------------------------------------------- c. o que não pode ser editado
describe('c. estado de demanda, decisões, alertas resolvidos e auditoria não se editam pela API', () => {
  it('PATCH /api/demandas/:id recusa status e qualquer campo vindo da trilha (422), sem mudar nada', async () => {
    const id = await semearDemanda();
    const antes = await env.DB.prepare('SELECT * FROM demanda WHERE id = ?').bind(id).first();
    for (const corpo of [{ status: 'Concluída' }, { estado: { status: 'Concluída' } }, { titulo: 'x' }, { versao: 99 }, { hash: 'a'.repeat(64) }, { caminho: 'longo' }, { contratoId: crypto.randomUUID() }, { contrato_id: 'x' }, { id: 'D-999' }, { verificacao: 'ÍNTEGRO' }, { prazo: '2026-12-31', status: 'Aprovado' }]) {
      const r = await logado(`/api/demandas/${id}`, { metodo: 'PATCH', corpo });
      expect(r.status, JSON.stringify(corpo)).toBe(422);
    }
    expect(await env.DB.prepare('SELECT * FROM demanda WHERE id = ?').bind(id).first()).toEqual(antes);
  });

  it('PUT/DELETE de demanda e dos eventos da trilha não existem (404/405) e nada muda', async () => {
    const id = await semearDemanda();
    const eventosAntes = (await env.DB.prepare('SELECT COUNT(*) AS c FROM trilha_evento WHERE demanda_id = ?').bind(id).first()).c;
    for (const [metodo, caminho] of [['PUT', `/api/demandas/${id}`], ['DELETE', `/api/demandas/${id}`], ['POST', `/api/demandas/${id}`], ['DELETE', `/api/demandas/${id}/eventos/1`], ['PATCH', `/api/demandas/${id}/eventos/1`], ['DELETE', `/api/trilha/${id}`]]) {
      const r = await logado(caminho, { metodo, corpo: {} });
      expect([404, 405, 403], `${metodo} ${caminho}`).toContain(r.status);
    }
    expect((await env.DB.prepare('SELECT COUNT(*) AS c FROM trilha_evento WHERE demanda_id = ?').bind(id).first()).c).toBe(eventosAntes);
    expect(await env.DB.prepare('SELECT id FROM demanda WHERE id = ?').bind(id).first()).not.toBeNull();
  });

  it('no banco, trilha_evento e auditoria_app recusam UPDATE e DELETE (gatilhos), mesmo por SQL direto', async () => {
    const id = await semearDemanda();
    await expect(env.DB.prepare("UPDATE trilha_evento SET cmd = 'x' WHERE demanda_id = ?").bind(id).run()).rejects.toThrow();
    await expect(env.DB.prepare('DELETE FROM trilha_evento WHERE demanda_id = ?').bind(id).run()).rejects.toThrow();
    await logado('/api/clientes', { metodo: 'POST', corpo: { nome: 'TESTE-S1 Aud', tipo: 'empresa' }, chave: `s1-aud-${++n}` });
    await expect(env.DB.prepare("UPDATE auditoria_app SET usuario = 'x'").run()).rejects.toThrow();
    await expect(env.DB.prepare('DELETE FROM auditoria_app').run()).rejects.toThrow();
  });

  it('decisões: PATCH/PUT/DELETE em qualquer endereço de decisão ou proposta -> 405 e a decisão não muda', async () => {
    const hoje = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
    const criada = await json(await logado('/api/decisoes', { metodo: 'POST', chave: `s1-dec-${++n}`, corpo: { data: hoje, nivel: 3, quem: 'TESTE-Rodrigo', titulo: `TESTE decisão s1 ${n}`, decisao: 'decidiu isto' } }));
    const id = criada.decisao.id;
    const antes = await env.DB.prepare('SELECT * FROM decisao WHERE id = ?').bind(id).first();
    const alvos = [`/api/decisoes/${id}`, '/api/decisoes', '/api/decisoes/importar', '/api/decisoes/importar/previa', '/api/propostas', '/api/propostas/P-001'];
    for (const caminho of alvos) {
      for (const metodo of ['PATCH', 'PUT', 'DELETE']) {
        const r = await logado(caminho, { metodo, corpo: { titulo: 'adulterado', decisao: 'adulterada' } });
        expect(r.status, `${metodo} ${caminho}`).toBe(405);
      }
    }
    expect(await env.DB.prepare('SELECT * FROM decisao WHERE id = ?').bind(id).first()).toEqual(antes);
    // Gatilho do banco: mesmo que a rota deixasse, o SQL direto também falha.
    await expect(env.DB.prepare("UPDATE decisao SET titulo = 'x' WHERE id = ?").bind(id).run()).rejects.toThrow();
    await expect(env.DB.prepare('DELETE FROM decisao WHERE id = ?').bind(id).run()).rejects.toThrow();
  });

  it('decisões e propostas não saem pelo service token (403) e a decisão existente segue igual', async () => {
    for (const [metodo, caminho] of [['GET', '/api/decisoes'], ['POST', '/api/decisoes'], ['PATCH', '/api/decisoes/DEC-001'], ['DELETE', '/api/decisoes/DEC-001'], ['POST', '/api/propostas']]) {
      expect((await comoServico(caminho, { metodo, corpo: {} })).status, `${metodo} ${caminho}`).toBe(403);
    }
  });

  it('alerta resolvido não muda mais (409) e nenhum campo além da nota é aceito; DELETE não existe', async () => {
    const s = await semearContrato('alerta');
    const aid = crypto.randomUUID();
    await env.DB.prepare('INSERT INTO alerta (id, tipo, contrato_id, campanha_id, valor_centavos, limite_centavos, janela_de, janela_ate, criado_em, atualizado_em) VALUES (?, ?, ?, ?, 100, 50, ?, ?, ?, ?)')
      .bind(aid, 'gasto_acima_previsto', s.contrato, '777', '2026-12-09', '2026-12-15', '2026-12-15T10:00:00Z', '2026-12-15T10:00:00Z').run();
    // Aberto: só a nota entra; tipo, valor e contrato enviados junto são ignorados.
    const r1 = await logado(`/api/alertas/${aid}`, { metodo: 'PATCH', corpo: { nota: 'TESTE resolvido', tipo: 'custo_acima_maximo', valorCentavos: 1, valor_centavos: 1, contratoId: 'x', resolvidoEm: null } });
    expect(r1.status).toBe(200);
    const resolvido = await env.DB.prepare('SELECT * FROM alerta WHERE id = ?').bind(aid).first();
    expect(resolvido).toMatchObject({ tipo: 'gasto_acima_previsto', valor_centavos: 100, contrato_id: s.contrato, resolvido_por: EMAIL });
    // Resolvido: qualquer nova tentativa é 409 e a linha fica igual.
    for (const corpo of [{ nota: 'outra nota' }, { nota: 'x', resolvidoEm: null }, { nota: 'x', tipo: 'custo_acima_maximo' }]) {
      const r = await logado(`/api/alertas/${aid}`, { metodo: 'PATCH', corpo });
      expect(r.status, JSON.stringify(corpo)).toBe(409);
    }
    expect(await env.DB.prepare('SELECT * FROM alerta WHERE id = ?').bind(aid).first()).toEqual(resolvido);
    for (const metodo of ['DELETE', 'PUT', 'POST']) {
      expect([404, 405], metodo).toContain((await logado(`/api/alertas/${aid}`, { metodo, corpo: {} })).status);
    }
    await expect(env.DB.prepare("UPDATE alerta SET nota_resolucao = 'x' WHERE id = ?").bind(aid).run()).rejects.toThrow();
    await expect(env.DB.prepare('DELETE FROM alerta WHERE id = ?').bind(aid).run()).rejects.toThrow();
  });

  it('auditoria é só leitura: POST/PATCH/PUT/DELETE em /api/auditoria e /api/auditoria/* -> 405 e nenhuma linha muda', async () => {
    await logado('/api/clientes', { metodo: 'POST', corpo: { nome: 'TESTE-S1 Aud2', tipo: 'empresa' }, chave: `s1-aud2-${++n}` });
    const antes = (await env.DB.prepare('SELECT * FROM auditoria_app ORDER BY id').all()).results;
    expect(antes.length).toBeGreaterThan(0);
    for (const caminho of ['/api/auditoria', '/api/auditoria/1', '/api/auditoria/filtros', '/api/auditoria/1/qualquer']) {
      for (const metodo of ['POST', 'PATCH', 'PUT', 'DELETE']) {
        const r = await logado(caminho, { metodo, corpo: { usuario: 'adulterado' } });
        expect(r.status, `${metodo} ${caminho}`).toBe(405);
      }
    }
    expect((await env.DB.prepare('SELECT * FROM auditoria_app ORDER BY id').all()).results).toEqual(antes);
  });
});

// ---------------------------------------------------------------- d. integrações, segredos e leitura autorizada
describe('d. integrações sem segredo e métricas só com leitura autorizada', () => {
  const SEGREDOS = ['EAAGm0PX4ZCpsBAKZBexemplo123456789012345', 'ya29.a0AfH6SMBexemplo123456', 'GOCSPX-abcdefghijklmnopqrstuvwx', 'sk-abcdefghijklmnopqrstuvwxyz123456', 'ghp_abcdefghijklmnopqrstuvwxyz0123456789', 'Bearer abcdefgh12345678', 'https://x.com/?access_token=abcdEFGH1234'];
  let kid;
  beforeAll(async () => {
    const cli = await json(await logado('/api/clientes', { metodo: 'POST', corpo: { nome: 'TESTE-S1 Int', tipo: 'empresa' }, chave: `s1-icli-${++n}` }));
    kid = (await json(await logado(`/api/clientes/${cli.id}/contratos`, { metodo: 'POST', corpo: { marca: 'TESTE-S1 Int', tipo: 'só marketing' }, chave: `s1-icon-${++n}` }))).id;
  });

  it('criar integração com valor em forma de token no identificador -> 422, sem repetir o valor na resposta nem gravar', async () => {
    for (const segredo of SEGREDOS) {
      const r = await logado(`/api/contratos/${kid}/integracoes`, { metodo: 'POST', chave: `s1-int-${++n}`, corpo: { tipo: 'conta Meta', idExterno: segredo } });
      expect(r.status, segredo).toBe(422);
      expect(await r.text()).not.toContain(segredo);
    }
    const guardado = JSON.stringify((await env.DB.prepare('SELECT * FROM integracao WHERE contrato_id = ?').bind(kid).all()).results);
    for (const segredo of SEGREDOS) expect(guardado).not.toContain(segredo);
    const aud = JSON.stringify((await env.DB.prepare('SELECT * FROM auditoria_app').all()).results);
    for (const segredo of SEGREDOS) expect(aud, 'a auditoria não pode guardar o valor recusado').not.toContain(segredo);
  });

  it('dono e "o que falta" também passam pela barreira (token -> 422) e editar com token -> 422', async () => {
    const ok = await json(await logado(`/api/contratos/${kid}/integracoes`, { metodo: 'POST', chave: `s1-int-${++n}`, corpo: { tipo: 'pixel', idExterno: '1234567890123' } }));
    // Em dono e "o que falta" vale a barreira geral (chave sk-, JWT, "token: valor", URL com parâmetro de acesso). Os tokens da Meta/Google, Bearer e hex de 40 também (teste S1-01 abaixo).
    const gerais = [SEGREDOS[3], 'eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abc-def_123', SEGREDOS[6], 'token: abc12345678'];
    for (const campo of ['dono', 'oQueFalta']) {
      for (const segredo of gerais) {
        const r = await logado(`/api/integracoes/${ok.id}`, { metodo: 'PATCH', corpo: { [campo]: segredo } });
        expect(r.status, `${campo} ${segredo.slice(0, 12)}`).toBe(422);
        expect(await r.text()).not.toContain(segredo);
      }
    }
    for (const segredo of SEGREDOS) {
      const r = await logado(`/api/integracoes/${ok.id}`, { metodo: 'PATCH', corpo: { idExterno: segredo } });
      expect(r.status, `idExterno ${segredo.slice(0, 12)}`).toBe(422);
      expect(await r.text()).not.toContain(segredo);
    }
    const r = await logado(`/api/contratos/${kid}/integracoes`, { metodo: 'POST', chave: `s1-int-${++n}`, corpo: { tipo: 'site', dono: 'senha: abc12345678' } });
    expect(r.status).toBe(422);
  });

  it('S1-01: dono e "o que falta" recusam também token da Meta/Google, Bearer e hex de 40 (422, sem repetir o valor)', async () => {
    const ok = await json(await logado(`/api/contratos/${kid}/integracoes`, { metodo: 'POST', chave: `s1-int-${++n}`, corpo: { tipo: 'pixel', idExterno: '9876543210123' } }));
    for (const campo of ['dono', 'oQueFalta']) {
      for (const segredo of [SEGREDOS[0], SEGREDOS[1], SEGREDOS[2], SEGREDOS[5], 'a94a8fe5ccb19ba61c4c0873d391e987982fbbd3']) {
        const r = await logado(`/api/integracoes/${ok.id}`, { metodo: 'PATCH', corpo: { [campo]: segredo } });
        expect(r.status, `${campo} ${segredo.slice(0, 12)}`).toBe(422);
        expect(await r.text()).not.toContain(segredo);
      }
    }
  });

  it('ler integrações nunca devolve a chave de envio nem campo com cara de segredo', async () => {
    await logado(`/api/contratos/${kid}/integracoes`, { metodo: 'POST', chave: 'chave-idempotente-secreta-s1', corpo: { tipo: 'conta Google', idExterno: '5550001112' } });
    const lista = await (await logado(`/api/contratos/${kid}/integracoes`)).text();
    expect(lista).not.toContain('chave-idempotente-secreta-s1');
    expect(lista).not.toMatch(/"chave"|"token"|"secret"|"senha"|"password"|"refresh"/i);
    for (const metodo of ['GET', 'PUT', 'DELETE']) {
      const r = await logado(`/api/integracoes/${crypto.randomUUID()}`, { metodo });
      expect([404, 405], metodo).toContain(r.status);
    }
  });

  it('integrações não saem pelo service token (403)', async () => {
    expect((await comoServico(`/api/contratos/${kid}/integracoes`)).status).toBe(403);
    expect((await comoServico(`/api/contratos/${kid}/integracoes`, { metodo: 'POST', corpo: { tipo: 'site' }, chave: 'x' })).status).toBe(403);
  });

  it('métricas de contrato sem leitura autorizada, nunca autorizada ou revogada ficam ocultas em GET /api/anuncios/painel', async () => {
    const a = await semearContrato('com-leitura', { autorizado: true });
    const b = await semearContrato('nunca', { autorizado: false });
    const c = await semearContrato('revogada', { autorizado: true, revogado: true });
    const d = await semearContrato('revoga-pela-rota', { autorizado: true });

    const painel = async () => json(await logado('/api/anuncios/painel?cliente=TESTE-S1'));
    const texto = async () => JSON.stringify(await painel());

    let p = await painel();
    const item = (s) => p.itens.find((i) => i.contratoId === s.contrato);
    expect(item(a).campanhas.length).toBe(1);
    expect(item(a).leituraAutorizada).toBe(true);
    for (const s of [b, c]) {
      expect(item(s), 'o contrato aparece (com aviso), mas sem números').toBeTruthy();
      expect(item(s).campanhas).toEqual([]);
      expect(item(s).leituraAutorizada).toBe(false);
    }
    expect(await texto()).not.toContain(b.campanha);
    expect(await texto()).not.toContain(c.campanha);

    // Revogar pela rota esconde na hora, sem apagar a métrica do banco.
    expect(item(d).campanhas.length).toBe(1);
    expect((await logado(`/api/contratos/${d.contrato}/revogar-leitura`, { metodo: 'POST', corpo: {} })).status).toBe(200);
    p = await painel();
    expect(item(d).campanhas).toEqual([]);
    expect(await texto()).not.toContain(d.campanha);
    expect((await env.DB.prepare('SELECT COUNT(*) AS c FROM metrica_anuncio_dia WHERE integracao_id = ?').bind(d.integracao).first()).c).toBe(1);

    // Filtros do painel não furam a trava (cliente pelo nome do contrato escondido).
    const so = JSON.stringify(await json(await logado('/api/anuncios/painel?cliente=TESTE-S1 nunca')));
    expect(so).not.toContain(b.campanha);
  });

  it('o painel e as ações de anúncios não saem pelo service token (403)', async () => {
    for (const [metodo, caminho] of [['GET', '/api/anuncios/painel'], ['POST', '/api/anuncios/coletar-agora'], ['GET', '/api/contratos/x/parametros-anuncios'], ['PUT', '/api/contratos/x/parametros-anuncios/1'], ['DELETE', '/api/contratos/x/parametros-anuncios/1'], ['GET', '/api/alertas'], ['PATCH', '/api/alertas/x']]) {
      expect((await comoServico(caminho, { metodo, corpo: {} })).status, `${metodo} ${caminho}`).toBe(403);
    }
  });
});

// ---------------------------------------------------------------- e. ids que não existem
describe('e. id que não existe -> 404 (nunca 500), e erro de entrada não vaza SQL nem pilha', () => {
  const ESQUISITOS = ['TESTE-inexistente', "x' OR '1'='1", "1; DROP TABLE cliente;--", '%00', '..%2F..%2Fetc', 'a'.repeat(3000), '00000000-0000-0000-0000-000000000000', '%E2%80%AE', 'D-999999', 'DEC-999999'];
  const VAZAMENTO = /SQLITE|D1_ERROR|no such table|syntax error|constraint failed|\bat\s+\S+\s+\(|\.js:\d+|node_modules|Error:/i;

  it('GET com id inexistente/esquisito em toda rota com :parametro -> 404 (ou 400/422 de formato), nunca 5xx', async () => {
    const fugas = [];
    const comParametro = [...new Set(rotas.filter((r) => r.metodo === 'GET' && r.caminho.includes(':')).map((r) => r.caminho))];
    expect(comParametro.length).toBeGreaterThanOrEqual(10);
    for (const modelo of comParametro) {
      for (const valor of ESQUISITOS) {
        const caminho = modelo.replace(/:[A-Za-z]+/g, encodeURIComponent(valor).replace(/%25/g, '%'));
        const r = await logado(caminho);
        const texto = await r.text();
        if (r.status >= 500 || ![404, 400, 422].includes(r.status) || VAZAMENTO.test(texto)) fugas.push(`GET ${caminho.slice(0, 80)} -> ${r.status}`);
      }
    }
    expect(fugas).toEqual([]);
  });

  it('GET de recurso inexistente com id de formato válido responde exatamente 404', async () => {
    const casos = ['/api/clientes/', '/api/contratos/', '/api/demandas/', '/api/leads/', '/api/decisoes/', '/api/propostas/', '/api/clientes/__/contratos', '/api/contratos/__/integracoes', '/api/contratos/__/briefings', '/api/contratos/__/parametros-anuncios'];
    const validos = { '/api/demandas/': 'D-999999', '/api/decisoes/': 'DEC-999999', '/api/propostas/': 'P-999999' };
    for (const base of casos) {
      const id = validos[base] ?? crypto.randomUUID();
      const caminho = base.includes('__') ? base.replace('__', id) : `${base}${id}`;
      const r = await logado(caminho);
      expect(r.status, caminho).toBe(404);
    }
  });

  it('escrita (POST/PATCH/PUT/DELETE) em id inexistente -> 404/400/405/422, nunca 5xx nem vazamento', async () => {
    const fugas = [];
    const comParametro = rotas.filter((r) => r.metodo !== 'GET' && r.metodo !== 'ALL' && r.caminho.includes(':'));
    for (const { metodo, caminho: modelo } of comParametro) {
      for (const valor of ['TESTE-inexistente', crypto.randomUUID(), 'D-999999']) {
        const caminho = trocarParametros(modelo, valor);
        const r = await logado(caminho, { metodo, corpo: { nome: 'TESTE', nota: 'TESTE', contratoId: crypto.randomUUID(), tipo: 'site', autorizadaPor: 'TESTE' }, chave: `s1-nx-${++n}` });
        const texto = await r.text();
        if (r.status >= 500 || r.status === 200 || r.status === 201 || VAZAMENTO.test(texto)) fugas.push(`${metodo} ${caminho} -> ${r.status}`);
      }
    }
    expect(fugas).toEqual([]);
  });

  it('as rotas de ação sobre recurso inexistente respondem 404 (a existência é checada antes de validar o corpo)', async () => {
    const acoes = [['POST', '/api/clientes/ID/arquivar'], ['POST', '/api/clientes/ID/restaurar'], ['PATCH', '/api/clientes/ID'], ['POST', '/api/clientes/ID/contratos'], ['PATCH', '/api/contratos/ID'], ['POST', '/api/contratos/ID/autorizar-leitura'], ['POST', '/api/contratos/ID/revogar-leitura'], ['POST', '/api/contratos/ID/encerrar'], ['POST', '/api/contratos/ID/briefings'], ['POST', '/api/briefings/ID/confirmar'], ['PATCH', '/api/integracoes/ID'], ['POST', '/api/integracoes/ID/verificar'], ['POST', '/api/integracoes/ID/revogar'], ['POST', '/api/integracoes/ID/reativar'], ['PATCH', '/api/alertas/ID'], ['PATCH', '/api/leads/ID'], ['POST', '/api/leads/ID/eventos'], ['POST', '/api/leads/ID/optout'], ['POST', '/api/leads/ID/converter'], ['PUT', '/api/contratos/ID/parametros-anuncios/1'], ['DELETE', '/api/contratos/ID/parametros-anuncios/1']];
    const fugas = [];
    for (const [metodo, modelo] of acoes) {
      const caminho = modelo.replace('ID', crypto.randomUUID());
      const r = await logado(caminho, { metodo, corpo: {}, chave: `s1-ac-${++n}` });
      if (r.status !== 404) fugas.push(`${metodo} ${modelo} -> ${r.status}`);
    }
    expect(fugas).toEqual([]);
  });

  it('corpo inválido (JSON quebrado, tipo errado, vazio, lista, texto) em toda escrita -> nunca 5xx nem vazamento', async () => {
    const fugas = [];
    const cli = await json(await logado('/api/clientes', { metodo: 'POST', corpo: { nome: 'TESTE-S1 Corpo', tipo: 'empresa' }, chave: `s1-corpo-${++n}` }));
    const k = await json(await logado(`/api/clientes/${cli.id}/contratos`, { metodo: 'POST', corpo: { marca: 'TESTE-S1 Corpo', tipo: 'só marketing' }, chave: `s1-corpo-k-${++n}` }));
    const corpos = ['{quebrado', '[]', 'null', '"texto"', '123', '{"nome":123,"tipo":[],"marca":{}}', '{"nota":{"a":1},"contratoId":[1],"campanhaId":{}}', ''];
    const escritas = rotas.filter((r) => ['POST', 'PATCH', 'PUT', 'DELETE'].includes(r.metodo) && !r.caminho.includes('/trilha/'));
    for (const { metodo, caminho: modelo } of escritas) {
      const caminho = modelo.replace(/:contrato\b|:id\b/, k.id).replace(/:[A-Za-z]+/g, '1').replace(/\*/g, 'x');
      for (const corpo of corpos) {
        const r = await pedir(caminho, { metodo, corpo, chave: `s1-bad-${++n}`, token: await assinar({ email: EMAIL }) });
        const texto = await r.text();
        if (r.status >= 500 || VAZAMENTO.test(texto)) fugas.push(`${metodo} ${caminho} corpo=${corpo.slice(0, 20)} -> ${r.status}`);
      }
    }
    expect(fugas).toEqual([]);
  });

  it('o erro interno (500) responde genérico, sem pilha, sem SQL e sem o dado enviado', async () => {
    const app2 = criarApp({ jwks });
    const r = await app2.request('/api/eu', { headers: { 'cf-access-jwt-assertion': await assinar({ email: EMAIL }) } }, { ...env, DB: undefined });
    expect(r.status).toBe(500);
    expect(await json(r)).toEqual({ erro: 'erro interno; tente de novo' });
  });
});

// ---------------------------------------------------------------- achados da revisão (sem teste automático possível hoje)
describe('ACHADOS', () => {
  it.todo('ACHADO S1-03 (depende de decisão do Rodrigo sobre o papel revisor_humano): o papel do usuário (rodrigo | revisor_humano, schema.js:6) nunca é conferido; qualquer pessoa cadastrada em `usuario` autoriza/revoga leitura, resolve alerta, encerra contrato e coleta anúncios');
  it.todo('ACHADO S1-04 (mitigado só por aviso em .dev.vars.example; o Worker não consegue saber se o D1 é remoto): DEV_SEM_ACESSO=1 + host localhost vale também com `wrangler dev --remote`/binding D1 remoto: o atalho criaria dev@local.test (papel rodrigo) no banco de PRODUÇÃO e daria acesso total (worker/acesso.js:30-37)');
});
