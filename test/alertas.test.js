import { env } from 'cloudflare:test';
import { it, expect, beforeAll } from 'vitest';
import { drizzle } from 'drizzle-orm/d1';
import { usuario, cliente, contrato, integracao } from '../worker/db/schema.js';
import { criarApp } from '../worker/index.js';
import { avaliarAlertas, regras } from '../worker/alertas.js';
import { coletarTudo } from '../worker/coleta.js';
import { cenarioToken } from './ajuda-token.js';

const SERVICO = 'trilha-teste.access';
const EMAIL = 'teste-alr@exemplo.com';
const AGORA = new Date('2026-12-15T10:00:00Z'); // janela: 2026-12-09 a 2026-12-15
const db = () => drizzle(env.DB);
let app;
let assinar;
const ids = {};

const q = async (sql, ...b) => (await env.DB.prepare(sql).bind(...b).all()).results;

async function chamar(caminho, { metodo = 'GET', corpo } = {}) {
  const headers = { 'cf-access-jwt-assertion': await assinar({ email: EMAIL }) };
  if (corpo !== undefined) headers['content-type'] = 'application/json';
  return app.request(caminho, { method: metodo, headers, body: corpo === undefined ? undefined : JSON.stringify(corpo) }, env);
}

async function semear(nome, { status = 'ativo', autorizado = true, revogado = false } = {}) {
  const cid = crypto.randomUUID();
  const kid = crypto.randomUUID();
  const iid = crypto.randomUUID();
  await db().insert(cliente).values({ id: cid, chave: `cli-alr-${nome}`, nome: `TESTE-Alr ${nome}`, tipo: 'empresa' });
  await db().insert(contrato).values({
    id: kid, chave: `con-alr-${nome}`, clienteId: cid, marca: `TESTE-Alr ${nome}`, tipo: 'só marketing', status,
    leituraAutorizadaEm: autorizado ? '2026-12-01T10:00:00.000Z' : null,
    leituraAutorizadaPor: autorizado ? 'Cliente Teste' : null,
    leituraRevogadaEm: revogado ? '2026-12-10T10:00:00.000Z' : null,
  });
  await db().insert(integracao).values({ id: iid, chave: `int-alr-${nome}`, contratoId: kid, tipo: 'conta Meta', idExterno: `act_${Math.floor(Math.random() * 1e9)}`, estado: 'verificada' });
  ids[nome] = { cliente: cid, contrato: kid, integracao: iid };
}

const param = (nome, campanha, p) =>
  env.DB.prepare(
    `INSERT INTO parametro_autonomia (id, contrato_id, campanha_id, verba_semanal_centavos, gasto_max_sem_resultado_centavos, custo_max_por_resultado_centavos, metrica, aprovado_por, aprovado_em)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'teste', '2026-12-01T10:00:00.000Z')`,
  ).bind(crypto.randomUUID(), ids[nome].contrato, campanha, p.verba ?? null, p.gastoMax ?? null, p.custoMax ?? null, p.metrica ?? null).run();

const metrica = (nome, campanha, dia, gasto, resultados = null, tipo = null) =>
  env.DB.prepare(
    `INSERT INTO metrica_anuncio_dia (integracao_id, dia, campanha_id, campanha_nome, moeda, gasto_centavos, impressoes, cliques, resultados, tipo_resultado, custo_por_resultado_centavos, coletado_em)
     VALUES (?, ?, ?, ?, 'BRL', ?, 100, 10, ?, ?, NULL, '2026-12-15T09:00:00.000Z')`,
  ).bind(ids[nome].integracao, dia, campanha, `Campanha ${campanha}`, gasto, resultados, tipo).run();

const abertos = (nome) => q('SELECT * FROM alerta WHERE contrato_id = ? AND resolvido_em IS NULL ORDER BY campanha_id, tipo', ids[nome].contrato);

beforeAll(async () => {
  const c = await cenarioToken();
  assinar = c.assinar;
  app = criarApp({ jwks: c.jwks });
  await db().insert(usuario).values({ email: EMAIL, nome: 'TESTE-ALR', papel: 'rodrigo' });

  // K1: gasto acima de 1,5× a verba semanal (R$ 1.000 → limite R$ 1.500).
  await semear('K1');
  await param('K1', '111', { verba: 100000 });
  await metrica('K1', '111', '2026-12-10', 100000);
  await metrica('K1', '111', '2026-12-12', 60000); // total 160.000 > 150.000
  await metrica('K1', '111', '2026-12-08', 900000); // fora da janela: não conta
  await param('K1', '112', { verba: 100000 });
  await metrica('K1', '112', '2026-12-11', 150000); // exatamente 1,5×: não alerta

  // K2: gasto sem resultado acima do máximo.
  await semear('K2');
  await param('K2', '121', { gastoMax: 20000, metrica: 'lead' });
  await metrica('K2', '121', '2026-12-11', 30000, 0, 'lead');
  await param('K2', '122', { gastoMax: 20000 }); // sem métrica: sem dado de resultado, não alerta
  await metrica('K2', '122', '2026-12-11', 30000);

  // K3: custo por resultado acima do máximo (R$ 50).
  await semear('K3');
  await param('K3', '131', { custoMax: 5000, metrica: 'lead' });
  await metrica('K3', '131', '2026-12-11', 30000, 5, 'lead'); // 6.000 por resultado
  await param('K3', '132', { custoMax: 5000, metrica: 'lead' });
  await metrica('K3', '132', '2026-12-11', 30000, 6, 'lead'); // 5.000: no limite, não alerta

  // Contratos que nunca geram alerta.
  await semear('K4', { revogado: true });
  await param('K4', '141', { verba: 1000 });
  await metrica('K4', '141', '2026-12-11', 999999);
  await semear('K5', { status: 'encerrado' });
  await param('K5', '151', { verba: 1000 });
  await metrica('K5', '151', '2026-12-11', 999999);
  await semear('K6', { autorizado: false });
  await param('K6', '161', { verba: 1000 });
  await metrica('K6', '161', '2026-12-11', 999999);
});

it('regras puras: cada limite dispara só acima dele', () => {
  const base = { verba: 100, gasto_max: 50, custo_max: 10, metrica: 'lead', gasto: 150, resultados: 3, n_res: 1 };
  expect(regras(base).map((a) => a.tipo)).toEqual(['custo_acima_maximo']); // 150 não passa de 1,5×100; custo 50 > 10
  expect(regras({ ...base, gasto: 151 }).map((a) => a.tipo)).toEqual(['gasto_acima_previsto', 'custo_acima_maximo']);
  expect(regras({ ...base, resultados: 0 }).map((a) => a.tipo)).toEqual(['gasto_sem_resultado']);
  expect(regras({ ...base, verba: null, gasto_max: null, custo_max: null })).toEqual([]);
  expect(regras({ ...base, resultados: null, n_res: 0 })).toEqual([]);
});

it('avaliar cria um alerta de cada tipo, só onde passou do limite', async () => {
  const r = await avaliarAlertas(env.DB, { agora: AGORA });
  expect(r.criados).toBe(3);
  const a1 = await abertos('K1');
  expect(a1).toHaveLength(1);
  expect(a1[0]).toMatchObject({ tipo: 'gasto_acima_previsto', campanha_id: '111', valor_centavos: 160000, limite_centavos: 150000, janela_de: '2026-12-09', janela_ate: '2026-12-15' });
  expect((await abertos('K2')).map((a) => [a.campanha_id, a.tipo, a.valor_centavos, a.limite_centavos])).toEqual([['121', 'gasto_sem_resultado', 30000, 20000]]);
  expect((await abertos('K3')).map((a) => [a.campanha_id, a.tipo, a.valor_centavos, a.limite_centavos])).toEqual([['131', 'custo_acima_maximo', 6000, 5000]]);
  for (const k of ['K4', 'K5', 'K6']) expect(await abertos(k)).toHaveLength(0);
});

it('avaliar de novo não duplica: atualiza o alerta aberto', async () => {
  const antes = (await abertos('K1'))[0];
  await metrica('K1', '111', '2026-12-13', 40000); // total 200.000
  const r = await avaliarAlertas(env.DB, { agora: new Date('2026-12-15T22:00:00Z') });
  expect(r.criados).toBe(0);
  expect(r.atualizados).toBe(3);
  const depois = await abertos('K1');
  expect(depois).toHaveLength(1);
  expect(depois[0].id).toBe(antes.id);
  expect(depois[0].valor_centavos).toBe(200000);
  expect(depois[0].criado_em).toBe(antes.criado_em);
});

it('a criação é auditada pelo sistema, sem dado pessoal', async () => {
  const a = (await abertos('K2'))[0];
  const linhas = await q("SELECT * FROM auditoria_app WHERE entidade = 'alerta' AND entidade_id = ?", a.id);
  expect(linhas).toHaveLength(1);
  expect(linhas[0]).toMatchObject({ usuario: 'sistema:alertas', acao: 'alertar' });
});

it('GET lista abertos por padrão e filtra por cliente e contrato', async () => {
  const todos = await (await chamar('/api/alertas')).json();
  expect(todos.itens.filter((i) => i.marca.startsWith('TESTE-Alr')).length).toBe(3);
  const um = await (await chamar(`/api/alertas?cliente=${ids.K1.cliente}`)).json();
  expect(um.itens.map((i) => i.tipo)).toEqual(['gasto_acima_previsto']);
  expect(um.itens[0]).toMatchObject({ marca: 'TESTE-Alr K1', cliente: 'TESTE-Alr K1', campanhaId: '111', valorCentavos: 200000, limiteCentavos: 150000 });
  const porContrato = await (await chamar(`/api/alertas?contrato=${ids.K3.contrato}`)).json();
  expect(porContrato.itens).toHaveLength(1);
  expect((await chamar('/api/alertas?estado=qualquer')).status).toBe(422);
});

it('resolver exige nota, recusa dado sensível e grava quem e quando', async () => {
  const a = (await abertos('K3'))[0];
  expect((await chamar(`/api/alertas/${a.id}`, { metodo: 'PATCH', corpo: {} })).status).toBe(422);
  expect((await chamar(`/api/alertas/${a.id}`, { metodo: 'PATCH', corpo: { nota: '   ' } })).status).toBe(422);
  expect((await chamar(`/api/alertas/${a.id}`, { metodo: 'PATCH', corpo: { nota: 'x'.repeat(501) } })).status).toBe(422);
  expect((await chamar(`/api/alertas/${a.id}`, { metodo: 'PATCH', corpo: { nota: 'cliente CPF 529.982.247-25' } })).status).toBe(422);
  expect((await abertos('K3'))).toHaveLength(1);

  const r = await chamar(`/api/alertas/${a.id}`, { metodo: 'PATCH', corpo: { nota: 'Troquei o público e baixei o lance.' } });
  expect(r.status).toBe(200);
  const j = await r.json();
  expect(j).toMatchObject({ id: a.id, resolvidoPor: EMAIL, notaResolucao: 'Troquei o público e baixei o lance.' });
  expect(j.resolvidoEm).toBeTruthy();
  expect(await abertos('K3')).toHaveLength(0);
  const resolvidos = await (await chamar(`/api/alertas?estado=resolvidos&contrato=${ids.K3.contrato}`)).json();
  expect(resolvidos.itens).toHaveLength(1);
  // A nota fica no alerta; a auditoria só diz que foi resolvido.
  const aud = await q("SELECT * FROM auditoria_app WHERE entidade = 'alerta' AND entidade_id = ? AND acao = 'resolver'", a.id);
  expect(aud).toHaveLength(1);
  expect(JSON.stringify(aud[0])).not.toContain('público');
});

it('resolver duas vezes é recusado (409) e o alerta resolvido não muda mais', async () => {
  const a = (await q('SELECT * FROM alerta WHERE contrato_id = ? AND resolvido_em IS NOT NULL', ids.K3.contrato))[0];
  const r = await chamar(`/api/alertas/${a.id}`, { metodo: 'PATCH', corpo: { nota: 'de novo' } });
  expect(r.status).toBe(409);
  await expect(env.DB.prepare('UPDATE alerta SET nota_resolucao = ? WHERE id = ?').bind('trocada', a.id).run()).rejects.toThrow();
  expect((await chamar('/api/alertas/nao-existe', { metodo: 'PATCH', corpo: { nota: 'x' } })).status).toBe(404);
});

it('se o problema continua depois de resolvido, a próxima avaliação abre outro alerta', async () => {
  const r = await avaliarAlertas(env.DB, { agora: new Date('2026-12-16T10:00:00Z') }); // janela 10 a 16: o dado de K3 (dia 11) segue dentro
  expect(r.criados).toBe(1);
  expect(await abertos('K3')).toHaveLength(1);
  expect(await q('SELECT id FROM alerta WHERE contrato_id = ?', ids.K3.contrato)).toHaveLength(2);
});

it('o banco recusa apagar alerta e mudar a identidade dele', async () => {
  const a = (await abertos('K1'))[0];
  await expect(env.DB.prepare('DELETE FROM alerta WHERE id = ?').bind(a.id).run()).rejects.toThrow();
  await expect(env.DB.prepare("UPDATE alerta SET tipo = 'custo_acima_maximo' WHERE id = ?").bind(a.id).run()).rejects.toThrow();
  await expect(env.DB.prepare("UPDATE alerta SET campanha_id = '999' WHERE id = ?").bind(a.id).run()).rejects.toThrow();
  await expect(
    env.DB.prepare('INSERT INTO alerta (id, tipo, contrato_id, campanha_id, valor_centavos, limite_centavos, janela_de, janela_ate, criado_em, atualizado_em) VALUES (?, ?, ?, ?, 1, 1, ?, ?, ?, ?)')
      .bind(crypto.randomUUID(), 'gasto_acima_previsto', a.contrato_id, a.campanha_id, '2026-12-09', '2026-12-15', 'x', 'x').run(),
  ).rejects.toThrow(); // já existe um aberto igual
});

it('a credencial da trilha não lê nem resolve alertas', async () => {
  const h = { 'cf-access-jwt-assertion': await assinar({ common_name: SERVICO }) };
  expect((await app.request('/api/alertas', { headers: h }, env)).status).toBe(403);
  const a = (await abertos('K1'))[0];
  expect((await app.request(`/api/alertas/${a.id}`, { method: 'PATCH', headers: { ...h, 'content-type': 'application/json' }, body: JSON.stringify({ nota: 'x' }) }, env)).status).toBe(403);
});

it('só aceita GET e PATCH', async () => {
  const r = await chamar('/api/alertas', { metodo: 'POST', corpo: {} });
  expect([404, 405]).toContain(r.status);
  const a = (await abertos('K1'))[0];
  expect([404, 405]).toContain((await chamar(`/api/alertas/${a.id}`, { metodo: 'DELETE' })).status);
});

it('a coleta avalia os alertas ao terminar, mesmo sem nenhuma conta coletável', async () => {
  const r = await coletarTudo({ ...env }, { agora: new Date('2026-12-16T10:00:00Z') });
  expect(r.alertas).toMatchObject({ criados: 0 });
  expect(r.alertas.avaliadas).toBeGreaterThan(0);
});
