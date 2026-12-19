import { env } from 'cloudflare:test';
import { it, expect, beforeAll } from 'vitest';
import sql from '../scripts/dev-local-seed.sql?raw';
import { criarApp } from '../worker/index.js';
import { avaliarAlertas } from '../worker/alertas.js';

const q = async (s, ...b) => (await env.DB.prepare(s).bind(...b).all()).results;
// O wrangler executa o arquivo comando a comando: aqui fazemos o mesmo (sem comentários, separando em ";" no fim de linha).
const comandos = () => sql.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n').split(/;\s*\n/).map((s) => s.trim()).filter(Boolean);
const rodar = async () => {
  for (const c of comandos()) await env.DB.prepare(c).run();
};
const TABELAS = ['usuario', 'cliente', 'contrato', 'briefing', 'integracao', 'coleta_registro', 'parametro_autonomia', 'metrica_anuncio_dia', 'alerta', 'demanda', 'trilha_evento', 'decisao', 'proposta', 'lead', 'lead_evento', 'auditoria_app'];
const contagens = async () => Object.fromEntries(await Promise.all(TABELAS.map(async (t) => [t, (await q(`SELECT COUNT(*) n FROM ${t}`))[0].n])));

let app;
const ENV_LOCAL = { ...env, DEV_SEM_ACESSO: '1' };
const get = async (caminho) => {
  const r = await app.request(`http://127.0.0.1${caminho}`, {}, ENV_LOCAL);
  expect(r.status, caminho).toBe(200);
  return r.json();
};

beforeAll(() => {
  app = criarApp();
});

it('roda duas vezes sem mudar nada e deixa as tabelas principais com dados', async () => {
  await rodar();
  const primeira = await contagens();
  await rodar();
  expect(await contagens()).toEqual(primeira);
  for (const t of TABELAS.filter((x) => x !== 'usuario')) expect(primeira[t], t).toBeGreaterThan(0);
  expect((await q("SELECT COUNT(*) n FROM cliente WHERE nome NOT LIKE 'TESTE-%'"))[0].n).toBe(0);
});

it('as telas principais recebem itens', async () => {
  expect((await get('/api/eu')).email).toBe('dev@local.test');
  const clientes = await get('/api/clientes');
  expect(clientes.length).toBe(3); // o arquivado fica de fora
  expect((await get('/api/clientes?arquivados=1')).length).toBe(4);
  expect((await get('/api/clientes/teste-cli-1/contratos')).length).toBeGreaterThan(0);
  expect((await get('/api/contratos/teste-con-1/briefings')).length).toBe(2);
  expect((await get('/api/contratos/teste-con-1/integracoes')).itens.length).toBe(4);
  const dem = await get('/api/demandas');
  expect(dem.itens.length).toBe(9);
  expect(Object.keys(dem.contagens).length).toBeGreaterThan(5);
  expect((await get('/api/demandas/D-903')).eventos.length).toBe(8);
  expect((await get('/api/decisoes')).itens?.length ?? (await get('/api/decisoes')).length).toBeGreaterThan(0);
  expect((await get('/api/propostas')).itens?.length ?? (await get('/api/propostas')).length).toBeGreaterThan(0);
  expect((await get('/api/leads')).itens.length).toBe(10);
  expect((await get('/api/funis')).itens.length).toBe(3);
  expect((await get('/api/auditoria')).itens?.length ?? 1).toBeGreaterThan(0);
  const anuncios = await get('/api/anuncios/painel');
  expect(JSON.stringify(anuncios)).toContain('TESTE-');
});

it('Desempenho tem números (devoluções, escalação, aprovação)', async () => {
  const r = await get('/api/indicadores');
  expect(r.vazio).toBe(false);
  expect(r.resumo.devolucoes).toBeGreaterThan(0);
  expect(r.resumo.escalacoes).toBeGreaterThan(0);
  expect(r.resumo.aprovadas).toBeGreaterThan(0);
});

it('a avaliação abre alertas dos três tipos e o resolvido continua resolvido', async () => {
  await avaliarAlertas(env.DB, { agora: new Date() });
  const abertos = await q('SELECT tipo FROM alerta WHERE resolvido_em IS NULL ORDER BY tipo');
  expect(abertos.map((a) => a.tipo)).toEqual(['custo_acima_maximo', 'gasto_acima_previsto', 'gasto_sem_resultado']);
  expect((await q('SELECT COUNT(*) n FROM alerta WHERE resolvido_em IS NOT NULL'))[0].n).toBe(1);
  expect((await get('/api/alertas?estado=abertos')).itens.length).toBe(3);
});
