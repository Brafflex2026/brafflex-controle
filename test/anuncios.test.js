import { env } from 'cloudflare:test';
import { it, expect, beforeAll } from 'vitest';
import { drizzle } from 'drizzle-orm/d1';
import { usuario, cliente, contrato, integracao, parametroAutonomia } from '../worker/db/schema.js';
import { criarApp } from '../worker/index.js';
import mod from '../worker/index.js';
import { coletarMeta, decimalParaCentavos, CRON_DIARIO } from '../worker/coleta-meta.js';
import { cenarioToken } from './ajuda-token.js';
import fixtures from './fixtures/meta-insights.json';

const TOKEN = 'TOKEN-SECRETO-XYZ-123';
const AGORA = new Date('2026-12-15T10:00:00Z'); // 07h em Brasília: janela de 2026-12-09 a 2026-12-15
const EMAIL = 'teste-ads@exemplo.com';
const db = () => drizzle(env.DB);
const envComToken = () => ({ ...env, META_ADS_TOKEN: TOKEN });

let app;
let assinar;
let roteiro; // o que a "Meta" responde, trocado em cada teste
let relogio = new Date('2026-12-15T12:00:00Z'); // hora do app nas rotas (a trava de 10 minutos depende dela)
const ids = {};
let chamadasRota = [];

const json = (corpo, status = 200) => new Response(JSON.stringify(corpo), { status, headers: { 'content-type': 'application/json' } });
const proxima = (id, depois) => `https://graph.facebook.com/v27.0/act_${id}/insights?access_token=${TOKEN}&after=${depois}`;

// Meta de mentira: padrão devolve as fixtures. Registra toda chamada para os testes conferirem método, endereço e cabeçalho.
function criarMock(sobrescrever = {}) {
  const chamadas = [];
  const fetchFn = async (url, init = {}) => {
    const u = new URL(url);
    chamadas.push({ url: String(url), host: u.hostname, caminho: u.pathname, metodo: init.method, auth: init.headers?.authorization, redirect: init.redirect });
    const conta = u.pathname.match(/\/act_(\d+)\/insights$/)?.[1];
    if (sobrescrever[conta]) return sobrescrever[conta](u);
    if (conta === '1001001') {
      return u.searchParams.get('after') ? json({ data: fixtures.contaA_pagina2 }) : json({ data: fixtures.contaA_pagina1, paging: { next: proxima('1001001', 'P2') } });
    }
    if (conta === '2002002') return json({ data: fixtures.contaB });
    return json({ error: { code: 100, message: 'conta inesperada' } }, 400);
  };
  return { fetchFn, chamadas };
}

async function chamar(caminho, { metodo = 'GET', corpo } = {}) {
  const headers = { 'cf-access-jwt-assertion': await assinar({ email: EMAIL }) };
  if (corpo !== undefined) headers['content-type'] = 'application/json';
  return app.request(caminho, { method: metodo, headers, body: corpo === undefined ? undefined : JSON.stringify(corpo) }, envComToken());
}

async function semear(nome, { autorizado = true, revogado = false, status = 'ativo', idExterno, estado = 'verificada' }) {
  const cid = crypto.randomUUID();
  const kid = crypto.randomUUID();
  const iid = crypto.randomUUID();
  await db().insert(cliente).values({ id: cid, chave: `cli-${nome}`, nome: `TESTE-Ads ${nome}`, tipo: 'empresa' });
  await db().insert(contrato).values({
    id: kid, chave: `con-${nome}`, clienteId: cid, marca: `TESTE-Ads ${nome}`, tipo: 'só marketing', status,
    leituraAutorizadaEm: autorizado ? '2026-12-01T10:00:00.000Z' : null,
    leituraAutorizadaPor: autorizado ? 'Cliente Teste' : null,
    leituraRevogadaEm: revogado ? '2026-12-10T10:00:00.000Z' : null,
  });
  await db().insert(integracao).values({ id: iid, chave: `int-${nome}`, contratoId: kid, tipo: 'conta Meta', idExterno, estado });
  ids[nome] = { contrato: kid, integracao: iid };
}

const q = async (sql, ...binds) => (await env.DB.prepare(sql).bind(...binds).all()).results;
const metricas = (nome) => q('SELECT * FROM metrica_anuncio_dia WHERE integracao_id = ? ORDER BY dia, campanha_id', ids[nome].integracao);
const ultimoRegistro = async (nome) => (await q('SELECT resultado, motivo FROM coleta_registro WHERE integracao_id = ? ORDER BY id DESC LIMIT 1', ids[nome].integracao))[0];

beforeAll(async () => {
  const c = await cenarioToken();
  assinar = c.assinar;
  app = criarApp({ jwks: c.jwks, fetchMeta: (...a) => (roteiro ?? criarMock().fetchFn)(...a), agora: () => relogio });
  await db().insert(usuario).values({ email: EMAIL, nome: 'TESTE-ADS', papel: 'rodrigo' });
  await semear('A', { idExterno: 'act_1001001' });
  await semear('B', { idExterno: '2002002' });
  await semear('C', { autorizado: false, idExterno: '3003003' });
  await semear('D', { revogado: true, idExterno: '4004004' });
  await semear('E', { idExterno: '5005005', estado: 'revogada' });
  await semear('F', { status: 'encerrado', idExterno: '6006006' });
  await semear('G', { idExterno: null, estado: 'pendente' });
  // Parâmetro da campanha 1 da conta A: o resultado conta "lead". A campanha 2 fica sem parâmetro.
  await db().insert(parametroAutonomia).values({ id: crypto.randomUUID(), contratoId: ids.A.contrato, campanhaId: '23850000000001', metrica: 'lead', aprovadoPor: EMAIL, aprovadoEm: AGORA.toISOString() });
  await db().insert(parametroAutonomia).values({ id: crypto.randomUUID(), contratoId: ids.B.contrato, campanhaId: '23850000000009', metrica: 'lead', aprovadoPor: EMAIL, aprovadoEm: AGORA.toISOString() });
});

it('converte o decimal em texto da Meta para centavos sem float', () => {
  expect(decimalParaCentavos('150.50')).toBe(15050);
  expect(decimalParaCentavos('10')).toBe(1000);
  expect(decimalParaCentavos('0.1')).toBe(10);
  expect(decimalParaCentavos('99.999')).toBe(10000);
  expect(decimalParaCentavos('99.994')).toBe(9999);
  expect(decimalParaCentavos('1234567.89')).toBe(123456789);
  expect(() => decimalParaCentavos('abc')).toThrow();
  expect(() => decimalParaCentavos('-1')).toThrow();
  expect(() => decimalParaCentavos(undefined)).toThrow();
});

// ---------- J-ADS-01 ----------
it('J-ADS-01: a coleta grava as campanhas por dia, seguindo a paginação, e só lê', async () => {
  const m = criarMock();
  const r = await coletarMeta(envComToken(), { fetchFn: m.fetchFn, agora: AGORA });
  expect(r.janela).toEqual({ desde: '2026-12-09', ate: '2026-12-15' });

  const a = await metricas('A');
  expect(a).toHaveLength(3);
  const [d14, d15, rem] = a;
  expect(d14).toMatchObject({ dia: '2026-12-14', campanha_id: '23850000000001', campanha_nome: 'Campanha Teste Consultas', moeda: 'BRL', gasto_centavos: 15050, impressoes: 12000, cliques: 310, resultados: 6, tipo_resultado: 'lead', custo_por_resultado_centavos: 2508 });
  // Sem cost_per_action_type na resposta: custo = gasto ÷ resultados.
  expect(d15).toMatchObject({ dia: '2026-12-15', gasto_centavos: 10000, resultados: 4, tipo_resultado: 'lead', custo_por_resultado_centavos: 2500 });
  // Campanha sem parâmetro: resultados e custo nulos, nunca zero fingido.
  expect(rem).toMatchObject({ campanha_id: '23850000000002', gasto_centavos: 4010, resultados: null, tipo_resultado: null, custo_por_resultado_centavos: null });
  expect(await metricas('B')).toHaveLength(1);
  expect(await ultimoRegistro('A')).toMatchObject({ resultado: 'ok' });
  expect(await ultimoRegistro('B')).toMatchObject({ resultado: 'ok' });

  // A conta A leu 2 páginas, a B uma; mais nada foi chamado.
  expect(m.chamadas).toHaveLength(3);
  for (const ch of m.chamadas) {
    expect(ch.metodo).toBe('GET');
    expect(ch.host).toBe('graph.facebook.com');
    expect(ch.auth).toBe(`Bearer ${TOKEN}`);
    expect(ch.redirect).toBe('manual');
    expect(ch.caminho).toMatch(/^\/v27\.0\/act_\d+\/insights$/);
  }
  const primeira = new URL(m.chamadas[0].url);
  expect(primeira.searchParams.get('level')).toBe('campaign');
  expect(primeira.searchParams.get('time_increment')).toBe('1');
  expect(JSON.parse(primeira.searchParams.get('time_range'))).toEqual({ since: '2026-12-09', until: '2026-12-15' });
  expect(primeira.searchParams.get('fields')).toBe('campaign_id,campaign_name,account_currency,spend,impressions,clicks,actions,cost_per_action_type');
  expect(primeira.searchParams.has('access_token')).toBe(false);
});

it('J-ADS-01: coletar de novo reescreve os dias sem duplicar', async () => {
  const alterada = structuredClone(fixtures.contaA_pagina1);
  alterada[0].spend = '200.00';
  alterada[0].actions[1].value = '8';
  delete alterada[0].cost_per_action_type;
  const m = criarMock({
    1001001: (u) => (u.searchParams.get('after') ? json({ data: fixtures.contaA_pagina2 }) : json({ data: alterada, paging: { next: proxima('1001001', 'P2') } })),
  });
  await coletarMeta(envComToken(), { fetchFn: m.fetchFn, agora: AGORA });
  const a = await metricas('A');
  expect(a).toHaveLength(3);
  expect(a[0]).toMatchObject({ dia: '2026-12-14', gasto_centavos: 20000, resultados: 8, custo_por_resultado_centavos: 2500 });
});

it('J-ADS-01: resposta de redirecionamento (3xx) não é seguida e a coleta da conta falha com código curto', async () => {
  const antes = await metricas('A');
  const m = criarMock({
    1001001: () => new Response(null, { status: 302, headers: { location: 'https://exemplo.invalido/roubo' } }),
  });
  await coletarMeta(envComToken(), { fetchFn: m.fetchFn, agora: AGORA });
  expect(await ultimoRegistro('A')).toEqual({ resultado: 'falha', motivo: 'redirecionamento' });
  expect(await metricas('A')).toEqual(antes);
  expect(m.chamadas.every((c) => c.host === 'graph.facebook.com' && c.redirect === 'manual')).toBe(true);
});

it('J-ADS-01: a falha de uma conta é registrada, não afeta a outra e o dado anterior fica', async () => {
  const antes = await metricas('A');
  const m = criarMock({
    1001001: () => json({ error: { code: 190, message: `Invalid OAuth access token ${TOKEN}` } }, 500),
    2002002: () => json({ data: [{ ...fixtures.contaB[0], spend: '12.34' }] }),
  });
  await coletarMeta(envComToken(), { fetchFn: m.fetchFn, agora: AGORA });
  expect(await ultimoRegistro('A')).toEqual({ resultado: 'falha', motivo: 'http_500_meta190' });
  expect(await metricas('A')).toEqual(antes);
  expect(await ultimoRegistro('B')).toMatchObject({ resultado: 'ok' });
  expect((await metricas('B'))[0].gasto_centavos).toBe(1234);
});

it('falha por rede, resposta que não é JSON, resposta de formato errado e valor inválido: códigos curtos, nada gravado', async () => {
  const antes = await metricas('A');
  const casos = [
    [() => { throw new Error(`socket fechado com ${TOKEN}`); }, 'rede'],
    [() => new Response('<html>erro</html>', { status: 200 }), 'json_invalido'],
    [() => json({ coisa: 1 }), 'json_invalido'],
    [() => json({ data: [{ ...fixtures.contaA_pagina1[0], spend: 'muito' }] }), 'json_invalido'],
    [() => json({ data: [{ ...fixtures.contaA_pagina1[0], date_start: 'ontem' }] }), 'json_invalido'],
    [() => json({}, 429), 'http_429'],
  ];
  for (const [resposta, codigo] of casos) {
    const m = criarMock({ 1001001: resposta });
    await coletarMeta(envComToken(), { fetchFn: m.fetchFn, agora: AGORA });
    expect(await ultimoRegistro('A')).toEqual({ resultado: 'falha', motivo: codigo });
  }
  expect(await metricas('A')).toEqual(antes);
});

it('só segue a próxima página se for https no host graph.facebook.com', async () => {
  for (const next of ['https://evil.example.com/v27.0/act_1001001/insights?after=X', 'http://graph.facebook.com/x', 'https://graph.facebook.com.evil.example/x', 'https://graph.facebook.com:8443/x', 'nao-e-url']) {
    const m = criarMock({ 1001001: () => json({ data: fixtures.contaA_pagina1, paging: { next } }) });
    await coletarMeta(envComToken(), { fetchFn: m.fetchFn, agora: AGORA });
    expect(await ultimoRegistro('A'), next).toEqual({ resultado: 'falha', motivo: 'next_invalido' });
    expect(m.chamadas.filter((c) => c.host !== 'graph.facebook.com')).toEqual([]);
    expect(m.chamadas.filter((c) => c.caminho.includes('1001001'))).toHaveLength(1);
  }
});

it('paginação sem fim é cortada', async () => {
  const m = criarMock({ 1001001: () => json({ data: [], paging: { next: proxima('1001001', 'X') } }) });
  await coletarMeta(envComToken(), { fetchFn: m.fetchFn, agora: AGORA });
  expect(await ultimoRegistro('A')).toEqual({ resultado: 'falha', motivo: 'paginas_demais' });
  expect(m.chamadas.filter((c) => c.caminho.includes('1001001')).length).toBeLessThanOrEqual(20);
});

// ---------- J-ADS-02 ----------
it('J-ADS-02: conta sem autorização, revogada, de contrato encerrado, de integração revogada ou sem identificador não é coletada', async () => {
  const m = criarMock();
  await coletarMeta(envComToken(), { fetchFn: m.fetchFn, agora: AGORA });
  expect(await ultimoRegistro('C')).toEqual({ resultado: 'ignorada', motivo: 'sem autorização' });
  expect(await ultimoRegistro('D')).toEqual({ resultado: 'ignorada', motivo: 'sem autorização' });
  expect(await ultimoRegistro('F')).toEqual({ resultado: 'ignorada', motivo: 'sem autorização' });
  expect(await ultimoRegistro('E')).toEqual({ resultado: 'ignorada', motivo: 'integração revogada' });
  // G é pendente (nunca verificada): ignorada antes mesmo de olhar o identificador.
  expect(await ultimoRegistro('G')).toEqual({ resultado: 'ignorada', motivo: 'integração não verificada' });
  for (const nome of ['C', 'D', 'E', 'F', 'G']) expect(await metricas(nome)).toEqual([]);
  // Nenhuma chamada à API para elas: só as contas A e B.
  const contas = [...new Set(m.chamadas.map((c) => c.caminho.match(/act_(\d+)/)[1]))].sort();
  expect(contas).toEqual(['1001001', '2002002']);
});

it('só coleta integração verificada: pendente vira ignorada, mesmo com identificador e token', async () => {
  const m = criarMock();
  await env.DB.prepare("UPDATE integracao SET estado = 'pendente' WHERE id = ?").bind(ids.B.integracao).run();
  await coletarMeta(envComToken(), { fetchFn: m.fetchFn, agora: AGORA });
  expect(await ultimoRegistro('B')).toEqual({ resultado: 'ignorada', motivo: 'integração não verificada' });
  expect(m.chamadas.some((c) => c.caminho.includes('2002002'))).toBe(false);
  // Verificada sem identificador continua caindo em "sem identificador" (G sai do estado pendente só neste trecho).
  await env.DB.prepare("UPDATE integracao SET estado = 'verificada' WHERE id = ?").bind(ids.G.integracao).run();
  await coletarMeta(envComToken(), { fetchFn: criarMock().fetchFn, agora: AGORA });
  expect(await ultimoRegistro('G')).toEqual({ resultado: 'ignorada', motivo: 'sem identificador' });
  await env.DB.prepare("UPDATE integracao SET estado = 'pendente' WHERE id = ?").bind(ids.G.integracao).run();
  // Revogada segue com o motivo próprio.
  expect(await ultimoRegistro('E')).toEqual({ resultado: 'ignorada', motivo: 'integração revogada' });
  await env.DB.prepare("UPDATE integracao SET estado = 'verificada' WHERE id = ?").bind(ids.B.integracao).run();
  await coletarMeta(envComToken(), { fetchFn: criarMock().fetchFn, agora: AGORA });
  expect(await ultimoRegistro('B')).toMatchObject({ resultado: 'ok' });
});

it('sem token do Worker: ignorada, sem chamar a API', async () => {
  const m = criarMock();
  await coletarMeta({ DB: env.DB }, { fetchFn: m.fetchFn, agora: AGORA });
  expect(m.chamadas).toEqual([]);
  expect(await ultimoRegistro('A')).toEqual({ resultado: 'ignorada', motivo: 'sem token' });
  // Sem autorização continua valendo primeiro.
  expect(await ultimoRegistro('C')).toEqual({ resultado: 'ignorada', motivo: 'sem autorização' });
});

it('identificador que não é de conta de anúncios: falha sem chamar a API', async () => {
  await env.DB.prepare('UPDATE integracao SET id_externo = ? WHERE id = ?').bind('../../me?x=1', ids.B.integracao).run();
  const m = criarMock();
  await coletarMeta(envComToken(), { fetchFn: m.fetchFn, agora: AGORA });
  expect(await ultimoRegistro('B')).toEqual({ resultado: 'falha', motivo: 'identificador inválido' });
  expect(m.chamadas.some((c) => c.caminho.includes('..'))).toBe(false);
  await env.DB.prepare('UPDATE integracao SET id_externo = ? WHERE id = ?').bind('2002002', ids.B.integracao).run();
});

// ---------- rotas ----------
it('rotas só para pessoa logada: credencial de serviço da trilha leva 403', async () => {
  const servico = { 'cf-access-jwt-assertion': await assinar({ common_name: 'trilha-teste.access' }) };
  for (const [metodo, caminho] of [['GET', '/api/anuncios/painel'], ['POST', '/api/anuncios/coletar-agora'], ['GET', `/api/contratos/${ids.A.contrato}/parametros-anuncios`], ['PUT', `/api/contratos/${ids.A.contrato}/parametros-anuncios/123`], ['DELETE', `/api/contratos/${ids.A.contrato}/parametros-anuncios/123`]]) {
    const r = await app.request(caminho, { method: metodo, headers: servico }, envComToken());
    expect(r.status, `${metodo} ${caminho}`).toBe(403);
  }
  const semLogin = await app.request('/api/anuncios/painel', {}, envComToken());
  expect(semLogin.status).toBe(401);
});

it('parâmetros: cria, valida, audita, altera e remove', async () => {
  const base = `/api/contratos/${ids.B.contrato}/parametros-anuncios`;
  const corpo = { verbaSemanalCentavos: 70000, gastoMaxSemResultadoCentavos: 20000, custoMaxPorResultadoCentavos: 5000, tetoRemanejamentoCentavos: 10000, metrica: 'lead', meta: '10 consultas por semana' };

  const ruins = [
    [{ ...corpo, verbaSemanalCentavos: -1 }, 'verbaSemanalCentavos'],
    [{ ...corpo, custoMaxPorResultadoCentavos: 12.5 }, 'custoMaxPorResultadoCentavos'],
    [{ ...corpo, metrica: 'lead; DROP' }, 'metrica'],
    [{ ...corpo, meta: 'ligar para 11 98888-7777' }, 'meta'],
  ];
  for (const [c, campo] of ruins) {
    const r = await chamar(`${base}/23850000000077`, { metodo: 'PUT', corpo: c });
    expect(r.status, campo).toBe(422);
    expect((await r.json()).campo).toBe(campo);
  }
  expect((await chamar(`${base}/abc`, { metodo: 'PUT', corpo })).status).toBe(422);
  expect((await chamar(`/api/contratos/nao-existe/parametros-anuncios/1`, { metodo: 'PUT', corpo })).status).toBe(404);

  const criado = await chamar(`${base}/23850000000077`, { metodo: 'PUT', corpo });
  expect(criado.status).toBe(201);
  const p = await criado.json();
  expect(p).toMatchObject({ campanhaId: '23850000000077', verbaSemanalCentavos: 70000, metrica: 'lead', aprovadoPor: EMAIL });
  expect(p.aprovadoEm).toBeTruthy();

  const igual = await chamar(`${base}/23850000000077`, { metodo: 'PUT', corpo });
  expect(igual.status).toBe(200);
  const alterado = await chamar(`${base}/23850000000077`, { metodo: 'PUT', corpo: { ...corpo, custoMaxPorResultadoCentavos: 6000 } });
  expect(alterado.status).toBe(200);
  expect((await alterado.json()).custoMaxPorResultadoCentavos).toBe(6000);

  const lista = await (await chamar(base)).json();
  expect(lista.itens.map((i) => i.campanhaId)).toEqual(['23850000000009', '23850000000077']);

  const trilha = await q("SELECT usuario, acao, antes, depois FROM auditoria_app WHERE entidade = 'parametro_autonomia' AND entidade_id = ? ORDER BY id", p.id);
  expect(trilha.map((t) => t.acao)).toEqual(['criar', 'alterar']); // a repetição idêntica não gera registro
  expect(trilha.every((t) => t.usuario === EMAIL)).toBe(true);
  expect(JSON.parse(trilha[1].antes).custoMaxPorResultadoCentavos).toBe(5000);
  expect(JSON.parse(trilha[1].depois).custoMaxPorResultadoCentavos).toBe(6000);

  expect((await chamar(`${base}/23850000000077`, { metodo: 'DELETE' })).status).toBe(200);
  expect((await chamar(`${base}/23850000000077`, { metodo: 'DELETE' })).status).toBe(404);
  const rem = await q("SELECT acao FROM auditoria_app WHERE entidade = 'parametro_autonomia' AND entidade_id = ? ORDER BY id", p.id);
  expect(rem.map((t) => t.acao)).toEqual(['criar', 'alterar', 'remover']);
});

it('painel por cliente e campanha com a última coleta e os avisos', async () => {
  // Estado conhecido: A ok, e depois uma falha; C sem autorização.
  await coletarMeta(envComToken(), { fetchFn: criarMock().fetchFn, agora: new Date('2026-12-15T10:00:00Z') });
  await coletarMeta(envComToken(), { fetchFn: criarMock({ 1001001: () => json({}, 500) }).fetchFn, agora: new Date('2026-12-15T11:00:00Z') });

  const r = await chamar('/api/anuncios/painel?de=2026-12-09&ate=2026-12-15&cliente=TESTE-Ads');
  expect(r.status).toBe(200);
  const painel = await r.json();
  const por = Object.fromEntries(painel.itens.map((i) => [i.marca, i]));
  const a = por['TESTE-Ads A'];
  expect(a.leituraAutorizada).toBe(true);
  expect(a.contas[0].ultimaColetaOk).toBe('2026-12-15T10:00:00.000Z');
  expect(a.contas[0].ultimoRegistro).toEqual({ quando: '2026-12-15T11:00:00.000Z', resultado: 'falha', motivo: 'http_500' });
  expect(a.contas[0].aviso).toBe('falha: http_500');
  const c1 = a.campanhas.find((x) => x.campanhaId === '23850000000001');
  expect(c1).toMatchObject({ campanhaNome: 'Campanha Teste Consultas', gastoCentavos: 15050 + 10000, resultados: 10, tipoResultado: 'lead', impressoes: 20000, cliques: 510 });
  expect(c1.custoPorResultadoCentavos).toBe(2505);
  const c2 = a.campanhas.find((x) => x.campanhaId === '23850000000002');
  expect(c2).toMatchObject({ gastoCentavos: 4010, resultados: null, custoPorResultadoCentavos: null });
  expect(a.parametros.map((p) => p.campanhaId)).toEqual(['23850000000001']);

  expect(por['TESTE-Ads B'].contas[0].aviso).toBeNull();
  expect(por['TESTE-Ads C'].leituraAutorizada).toBe(false);
  expect(por['TESTE-Ads C'].contas[0].aviso).toBe('ignorada: sem autorização');
  expect(por['TESTE-Ads C'].campanhas).toEqual([]);
  expect(por['TESTE-Ads F']).toBeUndefined(); // contrato encerrado não aparece

  const sem = await (await chamar('/api/anuncios/painel?de=2025-01-01&ate=2025-01-07&cliente=TESTE-Ads A')).json();
  expect(sem.itens[0].campanhas).toEqual([]);
  expect((await chamar('/api/anuncios/painel?de=2026-12-10&ate=2026-12-01')).status).toBe(422);
  expect((await chamar('/api/anuncios/painel?ate=ontem')).status).toBe(422);
});

it('"coletar agora" usa a mesma coleta, devolve só o resumo e audita', async () => {
  roteiro = criarMock().fetchFn;
  const r = await chamar('/api/anuncios/coletar-agora', { metodo: 'POST' });
  expect(r.status).toBe(200);
  const j = await r.json();
  expect(j.ok).toBe(2);
  expect(j.ignorada).toBe(5);
  expect(j.falha).toBe(0);
  const aud = await q("SELECT usuario, depois FROM auditoria_app WHERE entidade = 'coleta_anuncios' ORDER BY id DESC LIMIT 1");
  expect(aud[0].usuario).toBe(EMAIL);
  expect(JSON.parse(aud[0].depois)).toEqual({ ok: 2, falha: 0, ignorada: 5 });
  roteiro = undefined;
});

it('o Cron diário coleta (sem token: só registra) e o mensal continua apagando lead', async () => {
  const antes = (await q('SELECT COUNT(*) AS n FROM coleta_registro'))[0].n;
  const esperas = [];
  await mod.scheduled({ cron: CRON_DIARIO, scheduledTime: AGORA.getTime() }, env, { waitUntil: (p) => esperas.push(p) });
  await Promise.all(esperas);
  const depois = (await q('SELECT COUNT(*) AS n FROM coleta_registro'))[0].n;
  expect(depois - antes).toBe(7); // uma linha por conta Meta cadastrada
  expect(await ultimoRegistro('A')).toEqual({ resultado: 'ignorada', motivo: 'sem token' });

  const mensais = [];
  await mod.scheduled({ cron: '0 6 1 * *', scheduledTime: AGORA.getTime() }, env, { waitUntil: (p) => mensais.push(p) });
  await Promise.all(mensais);
  expect((await q('SELECT COUNT(*) AS n FROM coleta_registro'))[0].n).toBe(depois); // o mensal não coleta
});

// ---------- moeda, paginação, limite, trava, revogação ----------
it('moeda diferente de BRL (ou ausente): a coleta da conta falha com moeda_nao_brl e nada é gravado', async () => {
  await coletarMeta(envComToken(), { fetchFn: criarMock().fetchFn, agora: AGORA });
  const antes = await metricas('A');
  expect(antes.length).toBeGreaterThan(0);
  expect(antes.every((l) => l.moeda === 'BRL')).toBe(true);

  const dolar = (l) => ({ ...l, account_currency: 'USD' });
  const semMoeda = (l) => { const { account_currency, ...resto } = l; return resto; };
  const casos = [
    () => json({ data: fixtures.contaA_pagina1.map(dolar) }),
    () => json({ data: fixtures.contaA_pagina1.map(semMoeda) }),
    // Moeda boa na primeira página e ruim na segunda: nada da conta é gravado, nem a primeira página.
    (u) => (u.searchParams.get('after') ? json({ data: fixtures.contaA_pagina2.map(dolar) }) : json({ data: fixtures.contaA_pagina1, paging: { next: proxima('1001001', 'P2') } })),
  ];
  for (const resposta of casos) {
    const alterada = structuredClone(fixtures.contaA_pagina1);
    alterada[0].spend = '999.00';
    const m = criarMock({ 1001001: resposta, 2002002: () => json({ data: fixtures.contaB }) });
    await coletarMeta(envComToken(), { fetchFn: m.fetchFn, agora: AGORA });
    expect(await ultimoRegistro('A')).toEqual({ resultado: 'falha', motivo: 'moeda_nao_brl' });
    expect(await metricas('A')).toEqual(antes);
    expect(await ultimoRegistro('B')).toMatchObject({ resultado: 'ok' }); // a outra conta segue
  }

  // O painel avisa e a tela mostra o aviso de moeda.
  const painel = await (await chamar('/api/anuncios/painel?de=2026-12-09&ate=2026-12-15&cliente=TESTE-Ads A')).json();
  expect(painel.itens[0].contas[0]).toMatchObject({ moedaNaoBrl: true, aviso: 'falha: moeda_nao_brl' });
  // Volta ao normal na coleta seguinte.
  await coletarMeta(envComToken(), { fetchFn: criarMock().fetchFn, agora: AGORA });
  expect(await ultimoRegistro('A')).toMatchObject({ resultado: 'ok' });
  const depois = await (await chamar('/api/anuncios/painel?de=2026-12-09&ate=2026-12-15&cliente=TESTE-Ads A')).json();
  expect(depois.itens[0].contas[0].moedaNaoBrl).toBe(false);
});

it('a próxima página precisa ser do mesmo caminho de insights da mesma conta e versão', async () => {
  const ruins = [
    'https://graph.facebook.com/v27.0/act_9999999/insights?after=X', // outra conta
    'https://graph.facebook.com/v26.0/act_1001001/insights?after=X', // outra versão
    'https://graph.facebook.com/v27.0/me/adaccounts?after=X', // outro endpoint
    'https://graph.facebook.com/v27.0/act_1001001/insights/../../me?after=X', // sobe de diretório
    'https://graph.facebook.com/v27.0/act_1001001/campaigns?after=X',
    'https://user:senha@graph.facebook.com/v27.0/act_1001001/insights?after=X',
  ];
  for (const next of ruins) {
    const m = criarMock({ 1001001: () => json({ data: fixtures.contaA_pagina1, paging: { next } }) });
    await coletarMeta(envComToken(), { fetchFn: m.fetchFn, agora: AGORA });
    expect(await ultimoRegistro('A'), next).toEqual({ resultado: 'falha', motivo: 'next_invalido' });
    expect(m.chamadas.filter((c) => c.caminho.includes('1001001'))).toHaveLength(1);
    expect(m.chamadas.some((c) => c.url.includes('9999999') || c.caminho.includes('adaccounts') || c.caminho.endsWith('/me'))).toBe(false);
  }
  // A página legítima (mesma conta, mesma versão) continua sendo seguida.
  const bom = criarMock();
  await coletarMeta(envComToken(), { fetchFn: bom.fetchFn, agora: AGORA });
  expect(bom.chamadas.filter((c) => c.caminho.includes('1001001'))).toHaveLength(2);
  expect(await ultimoRegistro('A')).toMatchObject({ resultado: 'ok' });
});

// Banco que confere quantos parâmetros cada consulta leva: o D1 aceita no máximo 100.
function bancoContandoParametros() {
  const info = { max: 0, consultas: 0 };
  const embrulhar = (st) =>
    new Proxy(st, {
      get(alvo, chave) {
        if (chave === 'bind') {
          return (...a) => {
            info.consultas += 1;
            info.max = Math.max(info.max, a.length);
            if (a.length > 100) throw new Error(`consulta com ${a.length} parâmetros (limite do D1: 100)`);
            return alvo.bind(...a);
          };
        }
        const v = alvo[chave];
        return typeof v === 'function' ? v.bind(alvo) : v;
      },
    });
  const DB = new Proxy(env.DB, {
    get(alvo, chave) {
      if (chave === 'prepare') return (sql) => embrulhar(alvo.prepare(sql));
      const v = alvo[chave];
      return typeof v === 'function' ? v.bind(alvo) : v;
    },
  });
  return { DB, info };
}

it('painel com 85 contratos de conta Meta: sem erro, corta em 80, avisa "truncado" e cada consulta fica abaixo de 100 parâmetros', async () => {
  try {
    for (let n = 0; n < 85; n++) {
      const sufixo = String(n).padStart(3, '0');
      await semear(`M${sufixo}`, { idExterno: `70${sufixo}0001` });
    }
    const { DB, info } = bancoContandoParametros();
    const headers = { 'cf-access-jwt-assertion': await assinar({ email: EMAIL }) };
    const r = await app.request('/api/anuncios/painel?de=2026-12-09&ate=2026-12-15', { headers }, { ...envComToken(), DB });
    expect(r.status).toBe(200);
    const painel = await r.json();
    expect(painel.itens).toHaveLength(80);
    expect(painel.truncado).toBe(true);
    expect(info.consultas).toBeGreaterThan(4);
    expect(info.max).toBeLessThan(100);
    expect(info.max).toBeGreaterThanOrEqual(80); // 80 ids nas consultas por contrato (até 82 com as 2 datas)
    expect(info.max).toBeLessThanOrEqual(82);

    // Filtrando para poucos clientes, não há corte.
    const filtrado = await (await chamar('/api/anuncios/painel?de=2026-12-09&ate=2026-12-15&cliente=TESTE-Ads M00')).json();
    expect(filtrado.itens.length).toBe(10);
    expect(filtrado.truncado).toBe(false);
  } finally {
    await env.DB.prepare("DELETE FROM integracao WHERE chave LIKE 'int-M%'").run();
    await env.DB.prepare("DELETE FROM contrato WHERE chave LIKE 'con-M%'").run();
    await env.DB.prepare("DELETE FROM cliente WHERE chave LIKE 'cli-M%'").run();
  }
});

it('"coletar agora" tem trava de 10 minutos e o Cron diário não é travado', async () => {
  roteiro = undefined;
  relogio = new Date('2026-12-15T13:00:00Z');
  const m1 = criarMock();
  roteiro = m1.fetchFn;
  const primeira = await chamar('/api/anuncios/coletar-agora', { metodo: 'POST' });
  expect(primeira.status).toBe(200);
  expect(m1.chamadas.length).toBeGreaterThan(0);

  // 5 minutos depois: barrado, sem chamar a Meta, com a hora em que libera (Brasília = UTC-3).
  relogio = new Date('2026-12-15T13:05:00Z');
  const m2 = criarMock();
  roteiro = m2.fetchFn;
  const barrada = await chamar('/api/anuncios/coletar-agora', { metodo: 'POST' });
  expect(barrada.status).toBe(429);
  expect(barrada.headers.get('retry-after')).toBe('300');
  const corpo = await barrada.json();
  expect(corpo.erro).toContain('10 minutos');
  expect(corpo.erro).toContain('10:10');
  expect(corpo.liberaEm).toBe('2026-12-15T13:10:00.000Z');
  expect(corpo.esperaSegundos).toBe(300);
  expect(m2.chamadas).toEqual([]);

  // O Cron diário roda mesmo durante a trava (e suas tentativas contam para a trava do botão).
  const antes = (await q('SELECT COUNT(*) AS n FROM coleta_registro'))[0].n;
  const esperas = [];
  await mod.scheduled({ cron: CRON_DIARIO, scheduledTime: Date.parse('2026-12-15T13:06:00Z') }, env, { waitUntil: (p) => esperas.push(p) });
  await Promise.all(esperas);
  expect((await q('SELECT COUNT(*) AS n FROM coleta_registro'))[0].n - antes).toBe(7);

  // O Cron de 13:06 conta como tentativa: às 13:12 o botão ainda está travado e às 13:17 já libera.
  relogio = new Date('2026-12-15T13:12:00Z');
  expect((await chamar('/api/anuncios/coletar-agora', { metodo: 'POST' })).status).toBe(429);
  relogio = new Date('2026-12-15T13:17:00Z');
  const liberada = await chamar('/api/anuncios/coletar-agora', { metodo: 'POST' });
  expect(liberada.status).toBe(200);

  // Tentativa que só falhou também trava.
  relogio = new Date('2026-12-15T13:20:00Z');
  roteiro = criarMock({ 1001001: () => json({}, 500) }).fetchFn;
  expect((await chamar('/api/anuncios/coletar-agora', { metodo: 'POST' })).status).toBe(429);
  roteiro = undefined;
});

it('leitura revogada: o painel não devolve métricas nem totais, mas os dados continuam no banco', async () => {
  await env.DB.prepare(
    `INSERT INTO metrica_anuncio_dia (integracao_id, dia, campanha_id, campanha_nome, gasto_centavos, impressoes, cliques, resultados, tipo_resultado, custo_por_resultado_centavos, coletado_em)
     VALUES (?, '2026-12-14', '23850000000555', 'Campanha Antiga Revogada', 55500, 900, 40, 3, 'lead', 18500, '2026-12-09T10:00:00.000Z')`,
  ).bind(ids.D.integracao).run();
  try {
    const r = await chamar('/api/anuncios/painel?de=2026-12-01&ate=2026-12-15&cliente=TESTE-Ads D');
    expect(r.status).toBe(200);
    const texto = await r.text();
    const d = JSON.parse(texto).itens[0];
    expect(d).toMatchObject({ marca: 'TESTE-Ads D', leituraAutorizada: false, leituraRevogada: true, campanhas: [] });
    expect(texto).not.toContain('Campanha Antiga Revogada');
    expect(texto).not.toContain('55500');
    expect(texto).not.toContain('23850000000555');
    // Os dados continuam guardados.
    expect(await metricas('D')).toHaveLength(1);
    // Quem tem leitura ativa continua vendo os seus números.
    const a = (await (await chamar('/api/anuncios/painel?de=2026-12-09&ate=2026-12-15&cliente=TESTE-Ads A')).json()).itens[0];
    expect(a).toMatchObject({ leituraAutorizada: true, leituraRevogada: false });
    expect(a.campanhas.length).toBeGreaterThan(0);
  } finally {
    await env.DB.prepare('DELETE FROM metrica_anuncio_dia WHERE integracao_id = ?').bind(ids.D.integracao).run();
  }
});

// ---------- segredo e só leitura ----------
it('o token nunca aparece no banco, nas respostas das rotas nem na auditoria', async () => {
  relogio = new Date('2026-12-15T14:00:00Z'); // depois de qualquer coleta anterior: a trava de 10 minutos não atrapalha
  roteiro = criarMock({ 1001001: () => json({ error: { code: 190, message: `token ${TOKEN} inválido` } }, 401) }).fetchFn;
  const respostas = [
    await (await chamar('/api/anuncios/coletar-agora', { metodo: 'POST' })).text(),
    await (await chamar('/api/anuncios/painel?de=2026-12-09&ate=2026-12-15')).text(),
    await (await chamar(`/api/contratos/${ids.A.contrato}/parametros-anuncios`)).text(),
  ];
  roteiro = undefined;
  for (const t of respostas) expect(t).not.toContain(TOKEN);
  for (const tabela of ['metrica_anuncio_dia', 'coleta_registro', 'auditoria_app', 'parametro_autonomia', 'integracao', 'contrato', 'cliente']) {
    const linhas = JSON.stringify(await q(`SELECT * FROM ${tabela}`));
    expect(linhas, tabela).not.toContain(TOKEN);
    expect(linhas, tabela).not.toContain('access_token');
  }
});

// Busca no código: a única porta para a Meta é worker/coleta-meta.js, e lá só existe GET.
const fontes = import.meta.glob('../worker/**/*.js', { eager: true, query: '?raw', import: 'default' });

it('no código do Worker não existe POST, PUT, PATCH ou DELETE contra a Meta', () => {
  const arquivos = Object.entries(fontes);
  expect(arquivos.length).toBeGreaterThan(10);
  for (const [caminho, texto] of arquivos) {
    const codigo = texto.replace(/(^|\s)\/\/.*$/gm, '$1');
    if (!caminho.endsWith('worker/coleta-meta.js')) {
      expect(codigo, caminho).not.toMatch(/graph\.facebook\.com|facebook\.com|graph\.instagram/i);
      // Fora dos dois coletores (Meta e Google) ninguém chama fetch.
      if (!caminho.endsWith('worker/coleta-google.js')) expect(codigo, caminho).not.toMatch(/(?<![.\w])fetch\s*\(/);
      expect(codigo, caminho).not.toContain('META_ADS_TOKEN');
    }
  }
  const coleta = fontes['../worker/coleta-meta.js'].replace(/(^|\s)\/\/.*$/gm, '$1');
  const metodos = [...coleta.matchAll(/method\s*:\s*['"`]([A-Za-z]+)['"`]/g)].map((m) => m[1]);
  expect(metodos).toEqual(['GET']);
  expect(coleta).not.toMatch(/\bbody\s*:/);
  expect(coleta).not.toMatch(/\bnew Request\b|\bXMLHttpRequest\b|\.post\(|\.put\(|\.delete\(/i);
  // O token só é lido da configuração do Worker e só vai no cabeçalho.
  expect([...coleta.matchAll(/META_ADS_TOKEN/g)]).toHaveLength(1);
  expect(coleta).not.toMatch(/console\.\w+\(/);
});
