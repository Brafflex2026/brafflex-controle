import { env } from 'cloudflare:test';
import { it, expect, beforeAll } from 'vitest';
import { drizzle } from 'drizzle-orm/d1';
import { usuario, cliente, contrato, integracao } from '../worker/db/schema.js';
import { criarApp } from '../worker/index.js';
import mod from '../worker/index.js';
import { coletarGoogle, microsParaCentavos } from '../worker/coleta-google.js';
import { coletarTudo } from '../worker/coleta.js';
import { CRON_DIARIO } from '../worker/coleta-meta.js';
import { verificarIdentificador } from '../worker/barreira.js';
import { cenarioToken } from './ajuda-token.js';

const CLIENT_ID = 'CLIENT-ID-TESTE-111';
const CLIENT_SECRET = 'CLIENT-SECRET-TESTE-222';
const REFRESH = 'REFRESH-TESTE-333';
const ACCESS = 'ACCESS-TESTE-444';
const META_TOKEN = 'META-TOKEN-TESTE-555';
const MCC = '5006068829';
const SEGREDOS = [CLIENT_ID, CLIENT_SECRET, REFRESH, ACCESS, META_TOKEN];
const AGORA = new Date('2026-12-15T10:00:00Z'); // janela de 2026-12-09 a 2026-12-15
const EMAIL = 'teste-goo@exemplo.com';
const db = () => drizzle(env.DB);
const envGoogle = (extra = {}) => ({
  ...env,
  GOOGLE_ADS_CLIENT_ID: CLIENT_ID,
  GOOGLE_ADS_CLIENT_SECRET: CLIENT_SECRET,
  GOOGLE_ADS_REFRESH_TOKEN: REFRESH,
  GOOGLE_ADS_LOGIN_CUSTOMER_ID: MCC,
  META_ADS_TOKEN: META_TOKEN,
  ...extra,
});

let app;
let assinar;
let roteiroGoogle;
let roteiroMeta;
let relogio = new Date('2026-12-15T12:00:00Z');
const ids = {};

const json = (corpo, status = 200) => new Response(JSON.stringify(corpo), { status, headers: { 'content-type': 'application/json' } });
const URL_TOKEN = 'https://oauth2.googleapis.com/token';

// Respostas gravadas (sem dado de pessoa): dois lotes, como o searchStream devolve.
const linha = (id, nome, dia, micros, impr, cliques, conv, moeda = 'BRL') => ({
  campaign: { id, name: nome, resourceName: `customers/x/campaigns/${id}` },
  segments: { date: dia },
  metrics: { costMicros: micros, impressions: impr, clicks: cliques, conversions: conv },
  customer: { currencyCode: moeda },
});
const lotes = () => [
  { results: [linha('111', 'Campanha Google Consultas', '2026-12-14', '150500000', '12000', '310', 6.4), linha('111', 'Campanha Google Consultas', '2026-12-15', '10000000', '800', '20', 0)] },
  { results: [linha('222', 'Campanha Google Marca', '2026-12-15', '4005000', '300', '9', 1.5)] },
];

// Google de mentira: registra método, endereço, cabeçalhos e corpo de toda chamada.
function criarMockGoogle(sobrescrever = {}) {
  const chamadas = [];
  const fetchFn = async (url, init = {}) => {
    const u = new URL(url);
    const h = Object.fromEntries(Object.entries(init.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
    const conta = u.pathname.match(/\/customers\/(\d+)\/googleAds:searchStream$/)?.[1] ?? null;
    chamadas.push({ url: String(url), host: u.hostname, caminho: u.pathname, metodo: init.method, cabecalhos: h, corpo: init.body, redirect: init.redirect, conta });
    if (u.hostname === 'oauth2.googleapis.com') return sobrescrever.token ? sobrescrever.token() : json({ access_token: ACCESS, expires_in: 3600, token_type: 'Bearer' });
    if (conta && sobrescrever[conta]) return sobrescrever[conta](u, init);
    if (conta === '1234567890') return json(lotes());
    if (conta === '9876543210') return json([{ results: [linha('333', 'Campanha B', '2026-12-14', '2000000', '100', '4', 1)] }]);
    return json([{ error: { code: 404, message: 'conta inesperada', status: 'NOT_FOUND' } }], 404);
  };
  return { fetchFn, chamadas };
}

const metaMock = () => async () =>
  json({ data: [{ campaign_id: '555', campaign_name: 'Campanha Meta', date_start: '2026-12-14', account_currency: 'BRL', spend: '10.00', impressions: '100', clicks: '5' }] });

async function chamar(caminho, { metodo = 'GET' } = {}) {
  const headers = { 'cf-access-jwt-assertion': await assinar({ email: EMAIL }) };
  return app.request(caminho, { method: metodo, headers }, envGoogle());
}

async function semear(nome, { tipo = 'conta Google', autorizado = true, revogado = false, status = 'ativo', idExterno, estado = 'verificada' }) {
  const cid = crypto.randomUUID();
  const kid = crypto.randomUUID();
  const iid = crypto.randomUUID();
  await db().insert(cliente).values({ id: cid, chave: `cli-goo-${nome}`, nome: `TESTE-Goo ${nome}`, tipo: 'empresa' });
  await db().insert(contrato).values({
    id: kid, chave: `con-goo-${nome}`, clienteId: cid, marca: `TESTE-Goo ${nome}`, tipo: 'só marketing', status,
    leituraAutorizadaEm: autorizado ? '2026-12-01T10:00:00.000Z' : null,
    leituraAutorizadaPor: autorizado ? 'Cliente Teste' : null,
    leituraRevogadaEm: revogado ? '2026-12-10T10:00:00.000Z' : null,
  });
  await db().insert(integracao).values({ id: iid, chave: `int-goo-${nome}`, contratoId: kid, tipo, idExterno, estado });
  ids[nome] = { contrato: kid, integracao: iid };
}

const q = async (sql, ...binds) => (await env.DB.prepare(sql).bind(...binds).all()).results;
const metricas = (nome) => q('SELECT * FROM metrica_anuncio_dia WHERE integracao_id = ? ORDER BY dia, campanha_id', ids[nome].integracao);
const ultimoRegistro = async (nome) => (await q('SELECT resultado, motivo FROM coleta_registro WHERE integracao_id = ? ORDER BY id DESC LIMIT 1', ids[nome].integracao))[0];
const buscas = (m) => m.chamadas.filter((c) => c.conta);
const trocas = (m) => m.chamadas.filter((c) => c.host === 'oauth2.googleapis.com');

beforeAll(async () => {
  const c = await cenarioToken();
  assinar = c.assinar;
  app = criarApp({
    jwks: c.jwks,
    fetchGoogle: (...a) => (roteiroGoogle ?? criarMockGoogle().fetchFn)(...a),
    fetchMeta: (...a) => (roteiroMeta ?? metaMock())(...a),
    agora: () => relogio,
  });
  await db().insert(usuario).values({ email: EMAIL, nome: 'TESTE-GOO', papel: 'rodrigo' });
  await semear('A', { idExterno: '123-456-7890' }); // com hífens
  await semear('B', { idExterno: '9876543210' }); // sem hífens
  await semear('C', { autorizado: false, idExterno: '1111111111' });
  await semear('D', { revogado: true, idExterno: '2222222222' });
  await semear('E', { idExterno: '3333333333', estado: 'revogada' });
  await semear('F', { idExterno: '4444444444', estado: 'pendente' });
  await semear('G', { idExterno: 'abc' });
  await semear('H', { idExterno: null });
  await semear('M', { tipo: 'conta Meta', idExterno: '1001001' });
});

it('micros viram centavos em inteiros, arredondando meio para cima', () => {
  expect(microsParaCentavos('150500000')).toBe(15050);
  expect(microsParaCentavos('10000000')).toBe(1000);
  expect(microsParaCentavos('5000')).toBe(1);
  expect(microsParaCentavos('4999')).toBe(0);
  expect(microsParaCentavos('15000')).toBe(2);
  expect(microsParaCentavos('0')).toBe(0);
  expect(microsParaCentavos(undefined)).toBe(0);
  expect(() => microsParaCentavos('-1')).toThrow();
  expect(() => microsParaCentavos('abc')).toThrow();
});

it('o identificador com hífens (123-456-7890) passa pela barreira de dado sensível', () => {
  expect(verificarIdentificador('123-456-7890')).toBeNull();
});

// ---------- J-ADS-01 ----------
it('J-ADS-01: grava as campanhas por dia, converte micros e conversões, e só pede o searchStream', async () => {
  const m = criarMockGoogle();
  const r = await coletarGoogle(envGoogle(), { fetchFn: m.fetchFn, agora: AGORA });
  expect(r.janela).toEqual({ desde: '2026-12-09', ate: '2026-12-15' });

  const a = await metricas('A');
  expect(a).toHaveLength(3);
  expect(a[0]).toMatchObject({ dia: '2026-12-14', campanha_id: '111', campanha_nome: 'Campanha Google Consultas', moeda: 'BRL', gasto_centavos: 15050, impressoes: 12000, cliques: 310, resultados: 6, tipo_resultado: 'conversões', custo_por_resultado_centavos: 2508 });
  // Sem conversão no dia: 0 resultado e custo indefinido.
  expect(a[1]).toMatchObject({ dia: '2026-12-15', campanha_id: '111', gasto_centavos: 1000, resultados: 0, custo_por_resultado_centavos: null });
  expect(a[2]).toMatchObject({ campanha_id: '222', gasto_centavos: 401, resultados: 2, custo_por_resultado_centavos: 201 });
  expect(await ultimoRegistro('A')).toEqual({ resultado: 'ok', motivo: '3 linha(s) de 2026-12-09 a 2026-12-15' });
  expect(await ultimoRegistro('B')).toMatchObject({ resultado: 'ok' });

  // Uma troca de token e uma consulta por conta (A e B), nada mais.
  expect(m.chamadas).toHaveLength(3);
  expect(buscas(m).map((c) => c.conta).sort()).toEqual(['1234567890', '9876543210']);
  const busca = buscas(m).find((c) => c.conta === '1234567890'); // a ordem das contas na coleta não é promessa do produto
  expect(busca.metodo).toBe('POST');
  expect(busca.host).toBe('googleads.googleapis.com');
  expect(busca.caminho).toBe('/v26/customers/1234567890/googleAds:searchStream');
  expect(busca.redirect).toBe('manual');
  expect(busca.cabecalhos.authorization).toBe(`Bearer ${ACCESS}`);
  expect(busca.cabecalhos['content-type']).toBe('application/json');
  const gaql = JSON.parse(busca.corpo).query;
  expect(gaql).toMatch(/^SELECT /);
  expect(gaql).toContain("FROM campaign WHERE segments.date BETWEEN '2026-12-09' AND '2026-12-15'");
  expect(gaql).toContain('metrics.cost_micros');
  expect(gaql).toContain('customer.currency_code');
  expect(Object.keys(JSON.parse(busca.corpo))).toEqual(['query']);
});

it('envia login-customer-id com o ID da MCC (sem hífens) e nunca o cabeçalho do developer token', async () => {
  const m = criarMockGoogle();
  await coletarGoogle(envGoogle({ GOOGLE_ADS_LOGIN_CUSTOMER_ID: '500-606-8829' }), { fetchFn: m.fetchFn, agora: AGORA });
  expect(buscas(m).length).toBeGreaterThan(0);
  for (const c of m.chamadas) {
    expect(Object.keys(c.cabecalhos).some((k) => k.includes('developer'))).toBe(false);
  }
  for (const c of buscas(m)) expect(c.cabecalhos['login-customer-id']).toBe(MCC);
});

it('o access token é trocado uma só vez por coleta e reaproveitado em todas as contas', async () => {
  const m = criarMockGoogle();
  await coletarGoogle(envGoogle(), { fetchFn: m.fetchFn, agora: AGORA });
  expect(trocas(m)).toHaveLength(1);
  const t = trocas(m)[0];
  expect(t.metodo).toBe('POST');
  expect(t.url).toBe(URL_TOKEN);
  expect(t.cabecalhos['content-type']).toBe('application/x-www-form-urlencoded');
  const form = new URLSearchParams(t.corpo);
  expect(Object.fromEntries(form)).toEqual({ grant_type: 'refresh_token', client_id: CLIENT_ID, client_secret: CLIENT_SECRET, refresh_token: REFRESH });
  expect(buscas(m).every((c) => c.cabecalhos.authorization === `Bearer ${ACCESS}`)).toBe(true);
});

it('J-ADS-01: coletar de novo reescreve os dias sem duplicar', async () => {
  const alterado = lotes();
  alterado[0].results[0].metrics.costMicros = '200000000';
  alterado[0].results[0].metrics.conversions = 8;
  const m = criarMockGoogle({ 1234567890: () => json(alterado) });
  await coletarGoogle(envGoogle(), { fetchFn: m.fetchFn, agora: AGORA });
  const a = await metricas('A');
  expect(a).toHaveLength(3);
  expect(a[0]).toMatchObject({ gasto_centavos: 20000, resultados: 8, custo_por_resultado_centavos: 2500 });
});

it('ok com resposta vazia (0 linhas): registra ok e não grava nada novo', async () => {
  const antes = await metricas('B');
  const m = criarMockGoogle({ 9876543210: () => json([{}]) });
  await coletarGoogle(envGoogle(), { fetchFn: m.fetchFn, agora: AGORA });
  expect(await ultimoRegistro('B')).toEqual({ resultado: 'ok', motivo: '0 linha(s) de 2026-12-09 a 2026-12-15' });
  expect(await metricas('B')).toEqual(antes);
  // Também vale a resposta [] (nenhum lote).
  await coletarGoogle(envGoogle(), { fetchFn: criarMockGoogle({ 9876543210: () => json([]) }).fetchFn, agora: AGORA });
  expect(await ultimoRegistro('B')).toMatchObject({ resultado: 'ok' });
});

it('moeda diferente de BRL (ou ausente): a conta falha com moeda_nao_brl e nada é gravado; a outra segue', async () => {
  await coletarGoogle(envGoogle(), { fetchFn: criarMockGoogle().fetchFn, agora: AGORA });
  const antes = await metricas('A');
  const dolar = lotes();
  dolar[1].results[0].customer.currencyCode = 'USD';
  const semMoeda = lotes();
  delete semMoeda[0].results[0].customer;
  for (const corpo of [dolar, semMoeda]) {
    const m = criarMockGoogle({ 1234567890: () => json(corpo) });
    await coletarGoogle(envGoogle(), { fetchFn: m.fetchFn, agora: AGORA });
    expect(await ultimoRegistro('A')).toEqual({ resultado: 'falha', motivo: 'moeda_nao_brl' });
    expect(await metricas('A')).toEqual(antes);
    expect(await ultimoRegistro('B')).toMatchObject({ resultado: 'ok' });
  }
  const painel = await (await chamar('/api/anuncios/painel?de=2026-12-09&ate=2026-12-15&cliente=TESTE-Goo A')).json();
  expect(painel.itens[0].contas[0]).toMatchObject({ moedaNaoBrl: true, plataforma: 'Google' });
  await coletarGoogle(envGoogle(), { fetchFn: criarMockGoogle().fetchFn, agora: AGORA });
  expect(await ultimoRegistro('A')).toMatchObject({ resultado: 'ok' });
});

it('refresh token inválido (invalid_grant): falha clara em todas as contas, sem consultar o Google Ads e sem vazar nada', async () => {
  const antesA = await metricas('A');
  const m = criarMockGoogle({ token: () => json({ error: 'invalid_grant', error_description: `Token has been expired or revoked ${REFRESH}` }, 400) });
  const r = await coletarGoogle(envGoogle(), { fetchFn: m.fetchFn, agora: AGORA });
  expect(await ultimoRegistro('A')).toEqual({ resultado: 'falha', motivo: 'google_token_invalido' });
  expect(await ultimoRegistro('B')).toEqual({ resultado: 'falha', motivo: 'google_token_invalido' });
  expect(await metricas('A')).toEqual(antesA); // dado anterior mantido
  expect(buscas(m)).toEqual([]);
  expect(trocas(m)).toHaveLength(1); // tenta uma vez só
  expect(JSON.stringify(r)).not.toContain(REFRESH);
  // As ignoradas continuam ignoradas, com o motivo delas.
  expect(await ultimoRegistro('C')).toEqual({ resultado: 'ignorada', motivo: 'sem autorização' });
});

it('outras falhas na troca do token: códigos curtos', async () => {
  const casos = [
    [() => json({ error: 'invalid_client' }, 401), 'google_token_http_401'],
    [() => new Response(null, { status: 302, headers: { location: 'https://exemplo.invalido/' } }), 'google_token_redirecionamento'],
    [() => json({ token_type: 'Bearer' }), 'google_token_resposta'],
    [() => { throw new Error(`socket com ${CLIENT_SECRET}`); }, 'google_token_rede'],
  ];
  for (const [token, codigo] of casos) {
    await coletarGoogle(envGoogle(), { fetchFn: criarMockGoogle({ token }).fetchFn, agora: AGORA });
    expect(await ultimoRegistro('A')).toEqual({ resultado: 'falha', motivo: codigo });
  }
});

it('403 do Google: falha com código curto (sem a mensagem), dado anterior mantido, outra conta segue', async () => {
  const antes = await metricas('A');
  const m = criarMockGoogle({
    1234567890: () => json([{ error: { code: 403, message: `The caller does not have permission ${ACCESS}`, status: 'PERMISSION_DENIED' } }], 403),
  });
  await coletarGoogle(envGoogle(), { fetchFn: m.fetchFn, agora: AGORA });
  expect(await ultimoRegistro('A')).toEqual({ resultado: 'falha', motivo: 'http_403_PERMISSION_DENIED' });
  expect(await metricas('A')).toEqual(antes);
  expect(await ultimoRegistro('B')).toMatchObject({ resultado: 'ok' });
  // Corpo de erro estranho: só o código HTTP.
  await coletarGoogle(envGoogle(), { fetchFn: criarMockGoogle({ 1234567890: () => new Response('<html>nope</html>', { status: 503 }) }).fetchFn, agora: AGORA });
  expect(await ultimoRegistro('A')).toEqual({ resultado: 'falha', motivo: 'http_503' });
});

it('resposta 3xx não é seguida e a conta falha; rede, JSON e formato errados também têm código curto', async () => {
  const antes = await metricas('A');
  const m = criarMockGoogle({ 1234567890: () => new Response(null, { status: 302, headers: { location: 'https://exemplo.invalido/roubo' } }) });
  await coletarGoogle(envGoogle(), { fetchFn: m.fetchFn, agora: AGORA });
  expect(await ultimoRegistro('A')).toEqual({ resultado: 'falha', motivo: 'redirecionamento' });
  expect(m.chamadas.every((c) => ['googleads.googleapis.com', 'oauth2.googleapis.com'].includes(c.host) && c.redirect === 'manual')).toBe(true);

  const casos = [
    [() => { throw new Error(`socket com ${ACCESS}`); }, 'rede'],
    [() => new Response('<html>x</html>', { status: 200 }), 'json_invalido'],
    [() => json({ results: [] }), 'json_invalido'], // não é array de lotes
    [() => json([{ results: [linha('111', 'x', 'ontem', '1', '1', '1', 0)] }]), 'json_invalido'],
    [() => json([{ results: [linha('111', 'x', '2026-12-14', 'muito', '1', '1', 0)] }]), 'json_invalido'],
  ];
  for (const [resposta, codigo] of casos) {
    await coletarGoogle(envGoogle(), { fetchFn: criarMockGoogle({ 1234567890: resposta }).fetchFn, agora: AGORA });
    expect(await ultimoRegistro('A'), codigo).toEqual({ resultado: 'falha', motivo: codigo });
  }
  expect(await metricas('A')).toEqual(antes);
});

it('uma conta falha e a outra segue (a falha de A não derruba B)', async () => {
  const m = criarMockGoogle({
    1234567890: () => json([{ error: { code: 500, status: 'INTERNAL' } }], 500),
    9876543210: () => json([{ results: [linha('333', 'Campanha B', '2026-12-14', '12340000', '100', '4', 1)] }]),
  });
  await coletarGoogle(envGoogle(), { fetchFn: m.fetchFn, agora: AGORA });
  expect(await ultimoRegistro('A')).toEqual({ resultado: 'falha', motivo: 'http_500_INTERNAL' });
  expect(await ultimoRegistro('B')).toMatchObject({ resultado: 'ok' });
  expect((await metricas('B')).find((l) => l.campanha_id === '333').gasto_centavos).toBe(1234);
});

// ---------- J-ADS-02 ----------
it('J-ADS-02: sem autorização, leitura revogada, integração revogada ou pendente: não coleta, só registra "ignorada"', async () => {
  const m = criarMockGoogle();
  await coletarGoogle(envGoogle(), { fetchFn: m.fetchFn, agora: AGORA });
  expect(await ultimoRegistro('C')).toEqual({ resultado: 'ignorada', motivo: 'sem autorização' });
  expect(await ultimoRegistro('D')).toEqual({ resultado: 'ignorada', motivo: 'sem autorização' });
  expect(await ultimoRegistro('E')).toEqual({ resultado: 'ignorada', motivo: 'integração revogada' });
  expect(await ultimoRegistro('F')).toEqual({ resultado: 'ignorada', motivo: 'integração não verificada' });
  expect(await ultimoRegistro('H')).toEqual({ resultado: 'ignorada', motivo: 'sem identificador' });
  expect(await ultimoRegistro('G')).toEqual({ resultado: 'falha', motivo: 'identificador inválido' });
  for (const nome of ['C', 'D', 'E', 'F', 'G', 'H']) expect(await metricas(nome)).toEqual([]);
  expect([...new Set(buscas(m).map((c) => c.conta))].sort()).toEqual(['1234567890', '9876543210']);
});

it('sem credencial do Worker: ignorada, sem nenhuma chamada de rede', async () => {
  const m = criarMockGoogle();
  await coletarGoogle({ DB: env.DB }, { fetchFn: m.fetchFn, agora: AGORA });
  expect(m.chamadas).toEqual([]);
  expect(await ultimoRegistro('A')).toEqual({ resultado: 'ignorada', motivo: 'sem credencial' });
  expect(await ultimoRegistro('C')).toEqual({ resultado: 'ignorada', motivo: 'sem autorização' });
  // MCC inválida: falha clara, sem chamada.
  const m2 = criarMockGoogle();
  await coletarGoogle(envGoogle({ GOOGLE_ADS_LOGIN_CUSTOMER_ID: '' }), { fetchFn: m2.fetchFn, agora: AGORA });
  expect(m2.chamadas).toEqual([]);
  expect(await ultimoRegistro('A')).toEqual({ resultado: 'falha', motivo: 'conta de administrador inválida' });
});

// ---------- Meta e Google juntos ----------
it('a falha de credencial do Google não impede a coleta da Meta, e vice-versa', async () => {
  const googleRuim = criarMockGoogle({ token: () => json({ error: 'invalid_grant' }, 400) });
  const r1 = await coletarTudo(envGoogle(), { fetchMeta: metaMock(), fetchGoogle: googleRuim.fetchFn, agora: AGORA });
  expect(await ultimoRegistro('M')).toMatchObject({ resultado: 'ok' });
  expect(await ultimoRegistro('A')).toEqual({ resultado: 'falha', motivo: 'google_token_invalido' });
  expect(r1.contas.find((c) => c.integracaoId === ids.M.integracao)).toMatchObject({ plataforma: 'Meta', resultado: 'ok' });
  expect(r1.contas.find((c) => c.integracaoId === ids.A.integracao)).toMatchObject({ plataforma: 'Google', resultado: 'falha' });

  const metaRuim = async () => json({ error: { code: 190, message: 'x' } }, 401);
  const r2 = await coletarTudo(envGoogle(), { fetchMeta: metaRuim, fetchGoogle: criarMockGoogle().fetchFn, agora: AGORA });
  expect(await ultimoRegistro('M')).toEqual({ resultado: 'falha', motivo: 'http_401_meta190' });
  expect(await ultimoRegistro('A')).toMatchObject({ resultado: 'ok' });
  expect(r2.contas.filter((c) => c.plataforma === 'Google' && c.resultado === 'ok')).toHaveLength(2);
});

it('"coletar agora" coleta Meta e Google, soma as duas no resumo, audita e respeita a trava de 10 minutos', async () => {
  relogio = new Date('2026-12-15T13:00:00Z');
  roteiroGoogle = criarMockGoogle().fetchFn;
  roteiroMeta = metaMock();
  const r = await chamar('/api/anuncios/coletar-agora', { metodo: 'POST' });
  expect(r.status).toBe(200);
  const j = await r.json();
  expect(j.ok).toBe(3); // Meta M + Google A e B
  expect(j.falha).toBe(1); // Google G (identificador inválido)
  expect(j.ignorada).toBe(5); // Google C, D, E, F, H
  expect(j.contas.map((c) => c.plataforma)).toEqual(expect.arrayContaining(['Meta', 'Google']));
  const aud = await q("SELECT usuario, depois FROM auditoria_app WHERE entidade = 'coleta_anuncios' ORDER BY id DESC LIMIT 1");
  expect(aud[0].usuario).toBe(EMAIL);
  expect(JSON.parse(aud[0].depois)).toEqual({ ok: 3, falha: 1, ignorada: 5 });

  relogio = new Date('2026-12-15T13:05:00Z');
  const g2 = criarMockGoogle();
  roteiroGoogle = g2.fetchFn;
  const barrada = await chamar('/api/anuncios/coletar-agora', { metodo: 'POST' });
  expect(barrada.status).toBe(429);
  expect(g2.chamadas).toEqual([]);
  roteiroGoogle = undefined;
  roteiroMeta = undefined;
});

it('o Cron diário coleta Meta e Google (sem credenciais: só registra "ignorada")', async () => {
  const antes = (await q('SELECT COUNT(*) AS n FROM coleta_registro'))[0].n;
  const esperas = [];
  const semCredenciais = { ...env, GOOGLE_ADS_CLIENT_ID: undefined, GOOGLE_ADS_CLIENT_SECRET: undefined, GOOGLE_ADS_REFRESH_TOKEN: undefined, META_ADS_TOKEN: undefined };
  await mod.scheduled({ cron: CRON_DIARIO, scheduledTime: AGORA.getTime() }, semCredenciais, { waitUntil: (p) => esperas.push(p) });
  await Promise.all(esperas);
  const depois = (await q('SELECT COUNT(*) AS n FROM coleta_registro'))[0].n;
  expect(depois - antes).toBe(9); // 1 conta Meta + 8 contas Google
  expect(await ultimoRegistro('A')).toEqual({ resultado: 'ignorada', motivo: 'sem credencial' });
  expect(await ultimoRegistro('M')).toEqual({ resultado: 'ignorada', motivo: 'sem token' });
});

// ---------- painel ----------
it('o painel mostra as contas e campanhas do Google com a plataforma, junto das da Meta', async () => {
  await coletarTudo(envGoogle(), { fetchMeta: metaMock(), fetchGoogle: criarMockGoogle().fetchFn, agora: AGORA });
  const a = (await (await chamar('/api/anuncios/painel?de=2026-12-09&ate=2026-12-15&cliente=TESTE-Goo A')).json()).itens[0];
  expect(a.contas[0]).toMatchObject({ plataforma: 'Google', idExterno: '123-456-7890', aviso: null });
  const c111 = a.campanhas.find((x) => x.campanhaId === '111');
  expect(c111).toMatchObject({ plataforma: 'Google', campanhaNome: 'Campanha Google Consultas', gastoCentavos: 16050, resultados: 6, tipoResultado: 'conversões', impressoes: 12800, cliques: 330 });
  expect(c111.custoPorResultadoCentavos).toBe(2675);

  const m = (await (await chamar('/api/anuncios/painel?de=2026-12-09&ate=2026-12-15&cliente=TESTE-Goo M')).json()).itens[0];
  expect(m.contas[0].plataforma).toBe('Meta');
  expect(m.campanhas[0]).toMatchObject({ plataforma: 'Meta', campanhaId: '555' });

  // Contas sem autorização aparecem com o aviso de "ignorada".
  const c = (await (await chamar('/api/anuncios/painel?de=2026-12-09&ate=2026-12-15&cliente=TESTE-Goo C')).json()).itens[0];
  expect(c.contas[0]).toMatchObject({ plataforma: 'Google', aviso: 'ignorada: sem autorização' });
  expect(c.campanhas).toEqual([]);
});

it('leitura revogada: o painel do Google também oculta o histórico, que continua no banco', async () => {
  await env.DB.prepare(
    `INSERT INTO metrica_anuncio_dia (integracao_id, dia, campanha_id, campanha_nome, gasto_centavos, impressoes, cliques, resultados, tipo_resultado, custo_por_resultado_centavos, coletado_em)
     VALUES (?, '2026-12-14', '777', 'Campanha Google Antiga', 77700, 900, 40, 3, 'conversões', 25900, '2026-12-09T10:00:00.000Z')`,
  ).bind(ids.D.integracao).run();
  try {
    const texto = await (await chamar('/api/anuncios/painel?de=2026-12-01&ate=2026-12-15&cliente=TESTE-Goo D')).text();
    expect(JSON.parse(texto).itens[0]).toMatchObject({ leituraRevogada: true, campanhas: [] });
    expect(texto).not.toContain('Campanha Google Antiga');
    expect(texto).not.toContain('77700');
    expect(await metricas('D')).toHaveLength(1);
  } finally {
    await env.DB.prepare('DELETE FROM metrica_anuncio_dia WHERE integracao_id = ?').bind(ids.D.integracao).run();
  }
});

it('nenhuma credencial aparece no banco nem nas respostas das rotas', async () => {
  relogio = new Date('2026-12-15T15:00:00Z');
  roteiroGoogle = criarMockGoogle({ 1234567890: () => json([{ error: { code: 401, message: `token ${ACCESS} ${CLIENT_SECRET} ${REFRESH}`, status: 'UNAUTHENTICATED' } }], 401) }).fetchFn;
  const respostas = [
    await (await chamar('/api/anuncios/coletar-agora', { metodo: 'POST' })).text(),
    await (await chamar('/api/anuncios/painel?de=2026-12-09&ate=2026-12-15')).text(),
  ];
  roteiroGoogle = undefined;
  for (const t of respostas) for (const s of SEGREDOS) expect(t).not.toContain(s);
  for (const tabela of ['metrica_anuncio_dia', 'coleta_registro', 'auditoria_app', 'integracao', 'contrato', 'cliente']) {
    const linhas = JSON.stringify(await q(`SELECT * FROM ${tabela}`));
    for (const s of SEGREDOS) expect(linhas, `${tabela} ${s}`).not.toContain(s);
  }
});

// ---------- só leitura ----------
const fontes = import.meta.glob('../worker/**/*.js', { eager: true, query: '?raw', import: 'default' });
const semComentarios = (t) => t.replace(/(^|\s)\/\/.*$/gm, '$1');

it('o código do Google só faz as duas requisições permitidas e nunca muta nada', () => {
  const arquivos = Object.entries(fontes);
  expect(arquivos.length).toBeGreaterThan(10);
  for (const [caminho, texto] of arquivos) {
    // Nenhum arquivo do Worker (comentários incluídos) fala em mutate nem manda o developer token.
    expect(texto, caminho).not.toMatch(/mutate/i);
    expect(texto, caminho).not.toMatch(/developer[-_ ]?token/i);
    if (!caminho.endsWith('worker/coleta-google.js')) {
      expect(semComentarios(texto), caminho).not.toMatch(/googleads\.googleapis|oauth2\.googleapis|GOOGLE_ADS_(CLIENT|REFRESH)/);
    }
  }
  const coleta = semComentarios(fontes['../worker/coleta-google.js']);
  // Endereços: só o do token e o do searchStream.
  const enderecos = [...coleta.matchAll(/https?:\/\/[^\s'"`)]+/g)].map((m) => m[0]);
  expect(enderecos.sort()).toEqual(['https://${HOST}/${VERSAO}/customers/${idConta}/googleAds:searchStream', 'https://oauth2.googleapis.com/token'].sort());
  expect(coleta).toContain("const HOST = 'googleads.googleapis.com'");
  expect(coleta).not.toMatch(/googleAds:(?!searchStream)/);
  // Só duas chamadas de rede (o token e o searchStream), ambas POST; nenhum outro método nem outro fetch.
  expect([...coleta.matchAll(/method\s*:\s*['"`]([A-Za-z]+)['"`]/g)].map((m) => m[1])).toEqual(['POST', 'POST']);
  expect([...coleta.matchAll(/(?<![.\w])fetchFn\s*\(/g)]).toHaveLength(2);
  expect([...coleta.matchAll(/(?<![.\w])fetch\s*\(/g)]).toHaveLength(1); // só o padrão de fetchFn
  expect(coleta).not.toMatch(/\bnew Request\b|\bXMLHttpRequest\b|\.post\(|\.put\(|\.delete\(|\.patch\(/i);
  expect(coleta).not.toMatch(/console\.\w+\(/);
  // O corpo da consulta é só SELECT.
  expect(coleta).toMatch(/'SELECT campaign\.id/);
  expect(coleta).not.toMatch(/\b(INSERT|UPDATE|DELETE|CREATE|REMOVE)\b/);
  // Credenciais lidas uma vez cada, só da configuração do Worker.
  for (const nome of ['GOOGLE_ADS_CLIENT_ID', 'GOOGLE_ADS_CLIENT_SECRET', 'GOOGLE_ADS_REFRESH_TOKEN', 'GOOGLE_ADS_LOGIN_CUSTOMER_ID']) {
    expect([...coleta.matchAll(new RegExp(nome, 'g'))], nome).toHaveLength(1);
  }
});
