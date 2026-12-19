import { Hono } from 'hono';
import { mudarComAuditoria } from '../db/transicao.js';
import { verificarTexto } from '../barreira.js';
import { TIPOS } from '../alertas.js';

export const alertas = new Hono();

const LIMITE = 200;

const item = (r) => ({
  id: r.id,
  tipo: r.tipo,
  rotulo: TIPOS[r.tipo] ?? r.tipo,
  contratoId: r.contrato_id,
  marca: r.marca,
  cliente: r.cliente,
  clienteId: r.cliente_id,
  campanhaId: r.campanha_id,
  campanhaNome: r.campanha_nome,
  valorCentavos: r.valor_centavos,
  limiteCentavos: r.limite_centavos,
  janela: { de: r.janela_de, ate: r.janela_ate },
  criadoEm: r.criado_em,
  atualizadoEm: r.atualizado_em,
  resolvidoEm: r.resolvido_em,
  resolvidoPor: r.resolvido_por,
  notaResolucao: r.nota_resolucao,
});

const SELECAO = `SELECT a.*, k.marca, k.cliente_id, cl.nome AS cliente FROM alerta a
  JOIN contrato k ON k.id = a.contrato_id JOIN cliente cl ON cl.id = k.cliente_id`;

// Só pessoa logada: a credencial da trilha não lê nem resolve alertas.
alertas.get('/alertas', async (c) => {
  if (c.get('servico')) return c.json({ erro: 'sem permissão' }, 403);
  const q = c.req.query();
  const estado = q.estado ?? 'abertos';
  if (!['abertos', 'resolvidos', 'todos'].includes(estado)) return c.json({ erro: 'estado deve ser abertos, resolvidos ou todos', campo: 'estado' }, 422);
  const onde = [];
  const binds = [];
  if (estado === 'abertos') onde.push('a.resolvido_em IS NULL');
  if (estado === 'resolvidos') onde.push('a.resolvido_em IS NOT NULL');
  if (q.contrato) {
    onde.push('a.contrato_id = ?');
    binds.push(q.contrato.slice(0, 100));
  }
  if (q.cliente) {
    onde.push('k.cliente_id = ?');
    binds.push(q.cliente.slice(0, 100));
  }
  const filtro = onde.length ? `WHERE ${onde.join(' AND ')}` : '';
  const { results } = await c.env.DB.prepare(`${SELECAO} ${filtro} ORDER BY a.criado_em DESC, a.id LIMIT ${LIMITE + 1}`).bind(...binds).all();
  return c.json({ itens: results.slice(0, LIMITE).map(item), truncado: results.length > LIMITE });
});

// Resolver exige nota. Um alerta resolvido não muda mais (gatilho no banco). Se o problema continuar, a próxima coleta abre outro.
alertas.patch('/alertas/:id', async (c) => {
  if (c.get('servico')) return c.json({ erro: 'sem permissão' }, 403);
  const id = c.req.param('id');
  const DB = c.env.DB;
  const atual = await DB.prepare(`${SELECAO} WHERE a.id = ?`).bind(id).first();
  if (!atual) return c.json({ erro: 'alerta não encontrado' }, 404);
  const corpo = (await c.req.json().catch(() => null)) ?? {};
  const nota = typeof corpo.nota === 'string' ? corpo.nota.trim() : '';
  if (!nota) return c.json({ erro: 'escreva uma nota dizendo o que foi feito', campo: 'nota' }, 422);
  if (nota.length > 500) return c.json({ erro: 'a nota passa de 500 caracteres', campo: 'nota' }, 422);
  const barrado = verificarTexto(nota);
  if (barrado) return c.json({ erro: `Dado sensível na nota: ${barrado.motivo}.`, campo: 'nota', motivo: barrado.motivo }, 422);
  if (atual.resolvido_em) return c.json({ erro: 'este alerta já foi resolvido', campo: 'estado' }, 409);

  const agora = new Date().toISOString();
  const usuario = c.get('usuario').email;
  const mudou = await mudarComAuditoria(DB, {
    tabela: 'alerta',
    id,
    mudanca: { resolvido_em: agora, resolvido_por: usuario, nota_resolucao: nota, atualizado_em: agora },
    condicao: 'resolvido_em IS NULL',
    usuario,
    acao: 'resolver',
    entidade: 'alerta',
    antes: { resolvido: false },
    depois: { resolvido: true },
  });
  if (!mudou) return c.json({ erro: 'este alerta já foi resolvido', campo: 'estado' }, 409);
  return c.json(item(await DB.prepare(`${SELECAO} WHERE a.id = ?`).bind(id).first()));
});
