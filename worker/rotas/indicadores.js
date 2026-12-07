import { Hono } from 'hono';
import { analisarTrilha, resumir, dentro } from '../indicadores.js';

export const indicadores = new Hono();

const LIMITE_DEMANDAS = 500;
const DATA = /^\d{4}-\d{2}-\d{2}$/;

function dataValida(s) {
  if (typeof s !== 'string' || !DATA.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  const ano = Number(s.slice(0, 4));
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s && ano >= 2020 && ano <= 2100;
}

const hojeBrasilia = () => new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 10);
const somarDias = (s, n) => new Date(Date.parse(`${s}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const falha = (c, campo, erro) => c.json({ erro, campo }, 422);

// Só leitura: tudo sai de trilha_evento. Período em dias de Brasília, inclusivo. Padrão: últimos 30 dias.
indicadores.get('/indicadores', async (c) => {
  if (c.get('servico')) return c.json({ erro: 'sem permissão' }, 403);
  const q = c.req.query();
  const ate = q.ate ?? hojeBrasilia();
  if (!dataValida(ate)) return falha(c, 'ate', 'a data final deve ser AAAA-MM-DD');
  const de = q.de ?? somarDias(ate, -29);
  if (!dataValida(de)) return falha(c, 'de', 'a data inicial deve ser AAAA-MM-DD');
  if (de > ate) return falha(c, 'de', 'a data inicial não pode ser depois da final');

  const onde = ['EXISTS (SELECT 1 FROM trilha_evento x WHERE x.demanda_id = d.id AND x.ts >= ? AND x.ts <= ?)'];
  const binds = [`${de}T00:00:00`, `${ate}T23:59:59`];
  if (q.cliente) {
    onde.push("(instr(lower(coalesce(d.cliente_texto, '')), lower(?)) > 0 OR instr(lower(coalesce(k.marca, '')), lower(?)) > 0)");
    binds.push(q.cliente.slice(0, 100), q.cliente.slice(0, 100));
  }
  if (q.contrato) {
    onde.push('d.contrato_id = ?');
    binds.push(q.contrato.slice(0, 100));
  }
  const filtro = onde.join(' AND ');
  const DB = c.env.DB;
  const sub = `SELECT d.id FROM demanda d LEFT JOIN contrato k ON k.id = d.contrato_id WHERE ${filtro} ORDER BY d.id LIMIT ${LIMITE_DEMANDAS}`;

  const [dem, evs] = await Promise.all([
    DB.prepare(`SELECT d.id, d.titulo, d.status, d.cliente_texto, k.marca FROM demanda d LEFT JOIN contrato k ON k.id = d.contrato_id WHERE ${filtro} ORDER BY d.id LIMIT ${LIMITE_DEMANDAS}`).bind(...binds).all(),
    DB.prepare(`SELECT demanda_id, n, ts, cmd, dados FROM trilha_evento WHERE demanda_id IN (${sub}) ORDER BY demanda_id, n`).bind(...binds).all(),
  ]);

  const porDemanda = new Map();
  for (const e of evs.results) {
    if (!porDemanda.has(e.demanda_id)) porDemanda.set(e.demanda_id, []);
    porDemanda.get(e.demanda_id).push(e);
  }
  const lista = dem.results.map((d) => {
    const eventos = porDemanda.get(d.id) ?? [];
    return {
      id: d.id,
      titulo: d.titulo,
      status: d.status,
      cliente: d.marca ?? d.cliente_texto ?? '(sem cliente)',
      fatos: analisarTrilha(eventos),
      eventosNoPeriodo: eventos.filter((e) => dentro(e.ts, de, ate)).length,
    };
  });

  const grupos = new Map();
  for (const x of lista) {
    if (!grupos.has(x.cliente)) grupos.set(x.cliente, []);
    grupos.get(x.cliente).push(x);
  }
  const resumo = resumir(lista, de, ate);
  return c.json({
    periodo: { de, ate },
    vazio: resumo.demandasNoPeriodo === 0,
    truncado: dem.results.length >= LIMITE_DEMANDAS,
    resumo,
    porCliente: [...grupos.entries()].sort(([a], [b]) => a.localeCompare(b, 'pt-BR')).map(([cliente, itens]) => ({ cliente, resumo: resumir(itens, de, ate) })),
    demandas: lista.map((x) => ({
      id: x.id,
      titulo: x.titulo,
      status: x.status,
      cliente: x.cliente,
      abertaEm: x.fatos.abertaEm,
      aprovadaEm: x.fatos.aprovadaEm,
      concluidaEm: x.fatos.concluidaEm,
      canceladaEm: x.fatos.canceladaEm,
      devolucoes: x.fatos.devolucoes.filter((t) => dentro(t, de, ate)).length,
      escalacoes: x.fatos.escalacoes.filter((t) => dentro(t, de, ate)).length,
    })),
  });
});
