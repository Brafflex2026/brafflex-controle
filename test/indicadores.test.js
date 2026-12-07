import { env } from 'cloudflare:test';
import { it, expect, beforeAll } from 'vitest';
import { drizzle } from 'drizzle-orm/d1';
import { usuario } from '../worker/db/schema.js';
import { criarApp } from '../worker/index.js';
import { cenarioToken } from './ajuda-token.js';

const SERVICO = 'trilha-teste.access';
let app;
let assinar;
let n = 0;
const db = () => drizzle(env.DB);

async function sha(texto) {
  const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(texto));
  return [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
}

// Monta a cadeia assinada por hash a partir de uma lista [ts, cmd, ator, dados].
async function cadeia(cliente, eventos) {
  const linhas = [];
  let prev = '';
  for (let i = 0; i < eventos.length; i++) {
    const [ts, cmd, ator, dados] = eventos[i];
    const ev = { ator, cmd, dados: i === 0 ? { caminho: 'curto', cliente, modo: 'SIMULACAO', titulo: `TESTE ind ${++n}` } : dados ?? {}, n: i + 1, prev, ts };
    const texto = JSON.stringify(ev);
    linhas.push(texto);
    prev = await sha(texto);
  }
  return linhas;
}

async function semear(id, cliente, status, eventos) {
  const linhas = await cadeia(cliente, eventos);
  const estado = { id, cliente, modo: 'SIMULACAO', custo_alto: false, caminho: 'curto', status, versao: 1, devolucoes: 0, pendencia: '', bloqueios: [], escalacoes: [] };
  const r = await app.request(
    `/api/trilha/${id}`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'cf-access-jwt-assertion': await assinar({ common_name: SERVICO }) },
      body: JSON.stringify({ linhas, estado, verificacao: `ÍNTEGRO: ${linhas.length} eventos íntegros` }),
    },
    env,
  );
  expect(r.status, JSON.stringify(await r.clone().json())).toBe(200);
}

async function chamar(caminho) {
  return app.request(caminho, { headers: { 'cf-access-jwt-assertion': await assinar({ email: 'teste-ind@exemplo.com' }) } }, env);
}
const ler = async (q) => {
  const r = await chamar(`/api/indicadores?${q}`);
  expect(r.status).toBe(200);
  return r.json();
};

beforeAll(async () => {
  const c = await cenarioToken();
  assinar = c.assinar;
  app = criarApp({ jwks: c.jwks });
  await db().insert(usuario).values({ email: 'teste-ind@exemplo.com', nome: 'TESTE-IND', papel: 'rodrigo' });

  // D-801 (cliente A): 1 devolução, aprovada em 96 h, concluída. Portão 1: 1 avaliação aprovada.
  await semear('D-801', 'TESTE-Ind A', 'Concluído', [
    ['2026-11-02T09:00:00', 'abrir', 'COVO'],
    ['2026-11-03T09:00:00', 'pre-avaliacao', 'COVO', { resultado: 'devolve' }],
    ['2026-11-04T09:00:00', 'revisor', 'REVISOR', { resultado: 'APROVADO' }],
    ['2026-11-05T09:00:00', 'humano', 'HUMANO', { aprovado: true }],
    ['2026-11-06T09:00:00', 'cliente', 'CLIENTE', { aprovado: true }],
    ['2026-11-10T09:00:00', 'avaliar', 'COVO', { resultado: 'ok' }],
  ]);
  // D-802 (cliente A): 2 devoluções + a 3ª vira escalação; aprovada em 180 h. Portão 1: 4 avaliações, 3 reprovadas.
  await semear('D-802', 'TESTE-Ind A', 'Aprovado', [
    ['2026-11-03T09:00:00', 'abrir', 'COVO'],
    ['2026-11-05T09:00:00', 'revisor', 'REVISOR', { resultado: 'CORREÇÃO NECESSÁRIA' }],
    ['2026-11-06T09:00:00', 'revisor', 'REVISOR', { resultado: 'CORREÇÃO NECESSÁRIA' }],
    ['2026-11-07T09:00:00', 'revisor', 'REVISOR', { resultado: 'BLOQUEADO' }],
    ['2026-11-08T09:00:00', 'decisao', 'RODRIGO', { acao: 'retomar' }],
    ['2026-11-09T09:00:00', 'revisor', 'REVISOR', { resultado: 'APROVADO' }],
    ['2026-11-10T21:00:00', 'cliente', 'CLIENTE', { aprovado: true }],
  ]);
  // D-803 (cliente B): 1 escalação e cancelada.
  await semear('D-803', 'TESTE-Ind B', 'Cancelado', [
    ['2026-11-20T09:00:00', 'abrir', 'COVO'],
    ['2026-11-21T09:00:00', 'escalar', 'COVO', { motivo: 'teste' }],
    ['2026-11-22T09:00:00', 'cancelar', 'RODRIGO', {}],
  ]);
});

it('cliente A em novembro: números iguais à contagem manual', async () => {
  const j = await ler('de=2026-11-01&ate=2026-11-30&cliente=TESTE-Ind A');
  const r = j.resumo;
  expect(j.vazio).toBe(false);
  expect(r.demandasNoPeriodo).toBe(2);
  expect(r.abertas).toBe(2);
  expect(r.concluidas).toBe(1);
  expect(r.canceladas).toBe(0);
  expect(r.aprovadas).toBe(2);
  expect(r.tempoAprovacaoHoras).toEqual({ n: 2, media: 138, mediana: 138 });
  expect(r.devolucoes).toBe(3);
  expect(r.devolucoesPorDemanda).toBe(1.5);
  expect(r.portao1).toEqual({ avaliacoes: 5, reprovacoes: 3, taxaReprovacao: 60 });
  expect(r.escalacoes).toBe(1);
  expect(j.demandas.map((d) => d.id).sort()).toEqual(['D-801', 'D-802']);
});

it('sem filtro de cliente separa por cliente e soma as 3 demandas', async () => {
  const j = await ler('de=2026-11-01&ate=2026-11-30&cliente=TESTE-Ind');
  expect(j.resumo.demandasNoPeriodo).toBe(3);
  expect(j.resumo.escalacoes).toBe(2);
  expect(j.resumo.canceladas).toBe(1);
  expect(j.resumo.devolucoesPorDemanda).toBe(1);
  const porCliente = Object.fromEntries(j.porCliente.map((c) => [c.cliente, c.resumo.demandasNoPeriodo]));
  expect(porCliente).toEqual({ 'TESTE-Ind A': 2, 'TESTE-Ind B': 1 });
});

it('só conta o que aconteceu dentro do período', async () => {
  const j = await ler('de=2026-11-05&ate=2026-11-07&cliente=TESTE-Ind A');
  const r = j.resumo;
  expect(r.abertas).toBe(0);
  expect(r.devolucoes).toBe(2);
  expect(r.escalacoes).toBe(1);
  expect(r.aprovadas).toBe(1);
  expect(r.tempoAprovacaoHoras.media).toBe(96);
  expect(r.portao1).toEqual({ avaliacoes: 3, reprovacoes: 3, taxaReprovacao: 100 });
});

it('período sem dados devolve estado vazio, sem números inventados', async () => {
  const j = await ler('de=2025-01-01&ate=2025-01-31');
  expect(j.vazio).toBe(true);
  expect(j.resumo.demandasNoPeriodo).toBe(0);
  expect(j.resumo.tempoAprovacaoHoras.media).toBeNull();
  expect(j.resumo.devolucoesPorDemanda).toBeNull();
  expect(j.resumo.portao1.taxaReprovacao).toBeNull();
  expect(j.demandas).toEqual([]);
});

it('sem período usa os últimos 30 dias e responde 200', async () => {
  const j = await ler('');
  expect(j.periodo.ate >= j.periodo.de).toBe(true);
});

it('recusa período inválido', async () => {
  for (const q of ['de=2026-13-01&ate=2026-11-30', 'de=2026-11-30&ate=2026-11-01', 'de=abc', 'ate=2026-02-30']) {
    const r = await chamar(`/api/indicadores?${q}`);
    expect(r.status, q).toBe(422);
  }
});

it('o service token da trilha não lê indicadores', async () => {
  const r = await app.request('/api/indicadores', { headers: { 'cf-access-jwt-assertion': await assinar({ common_name: SERVICO }) } }, env);
  expect(r.status).toBe(403);
});

it('só aceita GET', async () => {
  const r = await app.request('/api/indicadores', { method: 'POST', headers: { 'cf-access-jwt-assertion': await assinar({ email: 'teste-ind@exemplo.com' }) } }, env);
  expect([404, 405]).toContain(r.status);
});
