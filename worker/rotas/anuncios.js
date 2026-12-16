import { Hono } from 'hono';
import { drizzle } from 'drizzle-orm/d1';
import { eq, and } from 'drizzle-orm';
import { contrato, parametroAutonomia, auditoriaApp } from '../db/schema.js';
import { gravarComAuditoria } from '../db/auditoria.js';
import { verificarTexto } from '../barreira.js';
import { coletarTudo } from '../coleta.js';

export const anuncios = new Hono();

const VALOR_MAXIMO = 100_000_000_00; // R$ 100 milhões, em centavos
const DINHEIRO = ['verbaSemanalCentavos', 'gastoMaxSemResultadoCentavos', 'custoMaxPorResultadoCentavos', 'tetoRemanejamentoCentavos'];
const ROTULOS = {
  verbaSemanalCentavos: 'verba semanal',
  gastoMaxSemResultadoCentavos: 'gasto máximo sem resultado',
  custoMaxPorResultadoCentavos: 'custo máximo por resultado',
  tetoRemanejamentoCentavos: 'teto de remanejamento',
};
const CAMPOS = [...DINHEIRO, 'metrica', 'meta'];
const DATA = /^\d{4}-\d{2}-\d{2}$/;

const hojeBrasilia = () => new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 10);
const somarDias = (s, n) => new Date(Date.parse(`${s}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const dataValida = (s) => typeof s === 'string' && DATA.test(s) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;
const falha = (c, campo, erro, motivo) => c.json({ erro, campo, ...(motivo ? { motivo } : {}) }, 422);
const bloqueiaServico = (c) => (c.get('servico') ? c.json({ erro: 'sem permissão' }, 403) : null);
const publico = (p) => ({
  id: p.id,
  contratoId: p.contratoId,
  campanhaId: p.campanhaId,
  verbaSemanalCentavos: p.verbaSemanalCentavos,
  gastoMaxSemResultadoCentavos: p.gastoMaxSemResultadoCentavos,
  custoMaxPorResultadoCentavos: p.custoMaxPorResultadoCentavos,
  tetoRemanejamentoCentavos: p.tetoRemanejamentoCentavos,
  metrica: p.metrica,
  meta: p.meta,
  aprovadoPor: p.aprovadoPor,
  aprovadoEm: p.aprovadoEm,
});

// Valor ausente ou vazio = "a confirmar" (null). Substitui o parâmetro inteiro (PUT).
function validar(corpo) {
  const dados = {};
  for (const campo of DINHEIRO) {
    const v = corpo[campo];
    if (v === undefined || v === null) {
      dados[campo] = null;
      continue;
    }
    if (!Number.isInteger(v) || v < 0 || v > VALOR_MAXIMO) return { falha: [campo, `${ROTULOS[campo]}: informe um valor em reais, sem negativo`] };
    dados[campo] = v;
  }
  const m = corpo.metrica;
  if (m === undefined || m === null || m === '') dados.metrica = null;
  else if (typeof m !== 'string' || !/^[A-Za-z0-9_.:-]{1,80}$/.test(m.trim())) return { falha: ['metrica', 'métrica: use o nome técnico da Meta (ex.: lead), até 80 letras, números, _ . : -'] };
  else dados.metrica = m.trim();
  const t = corpo.meta;
  if (t === undefined || t === null || t === '') dados.meta = null;
  else {
    if (typeof t !== 'string' || t.trim().length > 200) return { falha: ['meta', 'meta: use até 200 caracteres'] };
    const barrado = verificarTexto(t.trim());
    if (barrado) return { falha: ['meta', `Dado sensível em "meta": ${barrado.motivo}.`, barrado.motivo] };
    dados.meta = t.trim() || null;
  }
  return { dados };
}

async function carregarContrato(c) {
  return (await drizzle(c.env.DB).select().from(contrato).where(eq(contrato.id, c.req.param('id'))))[0];
}
const buscarParametro = async (db, contratoId, campanhaId) =>
  (await db.select().from(parametroAutonomia).where(and(eq(parametroAutonomia.contratoId, contratoId), eq(parametroAutonomia.campanhaId, campanhaId))))[0];

anuncios.get('/contratos/:id/parametros-anuncios', async (c) => {
  const barrado = bloqueiaServico(c);
  if (barrado) return barrado;
  const k = await carregarContrato(c);
  if (!k) return c.json({ erro: 'contrato não encontrado' }, 404);
  const itens = await drizzle(c.env.DB).select().from(parametroAutonomia).where(eq(parametroAutonomia.contratoId, k.id));
  return c.json({ itens: itens.map(publico).sort((a, b) => a.campanhaId.localeCompare(b.campanhaId)) });
});

anuncios.put('/contratos/:id/parametros-anuncios/:campanhaId', async (c) => {
  const barrado = bloqueiaServico(c);
  if (barrado) return barrado;
  const k = await carregarContrato(c);
  if (!k) return c.json({ erro: 'contrato não encontrado' }, 404);
  if (k.status === 'encerrado') return c.json({ erro: 'contrato encerrado não recebe parâmetros' }, 409);
  const campanhaId = c.req.param('campanhaId');
  if (!/^\d{1,30}$/.test(campanhaId)) return falha(c, 'campanhaId', 'o identificador da campanha tem só números (copie do Gerenciador de Anúncios)');
  const corpo = (await c.req.json().catch(() => null)) ?? {};
  const v = validar(corpo);
  if (v.falha) return falha(c, ...v.falha);

  const db = drizzle(c.env.DB);
  const atual = await buscarParametro(db, k.id, campanhaId);
  const antes = atual ? Object.fromEntries(CAMPOS.map((f) => [f, atual[f]])) : null;
  if (atual && CAMPOS.every((f) => atual[f] === v.dados[f])) return c.json(publico(atual));

  const usuario = c.get('usuario').email;
  const quando = new Date().toISOString();
  const id = atual?.id ?? crypto.randomUUID();
  const linha = { id, contratoId: k.id, campanhaId, ...v.dados, aprovadoPor: usuario, aprovadoEm: quando };
  await gravarComAuditoria(
    db,
    { usuario, acao: atual ? 'alterar' : 'criar', entidade: 'parametro_autonomia', entidadeId: id, antes, depois: { contratoId: k.id, campanhaId, ...v.dados } },
    db
      .insert(parametroAutonomia)
      .values(linha)
      .onConflictDoUpdate({
        target: [parametroAutonomia.contratoId, parametroAutonomia.campanhaId],
        set: { ...v.dados, aprovadoPor: usuario, aprovadoEm: quando },
      }),
  );
  const gravado = await buscarParametro(db, k.id, campanhaId);
  return c.json(publico(gravado), atual ? 200 : 201);
});

anuncios.delete('/contratos/:id/parametros-anuncios/:campanhaId', async (c) => {
  const barrado = bloqueiaServico(c);
  if (barrado) return barrado;
  const k = await carregarContrato(c);
  if (!k) return c.json({ erro: 'contrato não encontrado' }, 404);
  const db = drizzle(c.env.DB);
  const atual = await buscarParametro(db, k.id, c.req.param('campanhaId'));
  if (!atual) return c.json({ erro: 'parâmetro não encontrado' }, 404);
  await gravarComAuditoria(
    db,
    { usuario: c.get('usuario').email, acao: 'remover', entidade: 'parametro_autonomia', entidadeId: atual.id, antes: { campanhaId: atual.campanhaId, ...Object.fromEntries(CAMPOS.map((f) => [f, atual[f]])) }, depois: null },
    db.delete(parametroAutonomia).where(eq(parametroAutonomia.id, atual.id)),
  );
  return c.json({ ok: true });
});

// O D1 aceita no máximo 100 parâmetros por consulta. A pior consulta do painel leva um id por contrato + 2 datas;
// com 80 contratos são 82 parâmetros. A consulta de contratos leva só os 2 do filtro de cliente.
const LIMITE_CONTRATOS = 80;
const plataformaDe = (tipo) => (tipo === 'conta Google' ? 'Google' : 'Meta');
const LIMITE_LINHAS = 20000;
const INTERVALO_COLETA_MS = 10 * 60_000;

// Painel por cliente (contrato) e campanha, dos últimos 7 dias por padrão. Só leitura do que já foi coletado.
anuncios.get('/anuncios/painel', async (c) => {
  const barrado = bloqueiaServico(c);
  if (barrado) return barrado;
  const q = c.req.query();
  const ate = q.ate ?? hojeBrasilia();
  if (!dataValida(ate)) return falha(c, 'ate', 'a data final deve ser AAAA-MM-DD');
  const de = q.de ?? somarDias(ate, -6);
  if (!dataValida(de)) return falha(c, 'de', 'a data inicial deve ser AAAA-MM-DD');
  if (de > ate) return falha(c, 'de', 'a data inicial não pode ser depois da final');
  const DB = c.env.DB;

  const filtroCliente = q.cliente ? 'AND (instr(lower(cl.nome), lower(?)) > 0 OR instr(lower(k.marca), lower(?)) > 0)' : '';
  const bindsCliente = q.cliente ? [q.cliente.slice(0, 100), q.cliente.slice(0, 100)] : [];
  // Pede um a mais só para saber se há mais contratos do que cabem.
  const { results: todos } = await DB.prepare(
    `SELECT k.id, k.marca, k.leitura_autorizada_em, k.leitura_revogada_em, cl.nome AS cliente
     FROM contrato k JOIN cliente cl ON cl.id = k.cliente_id
     WHERE k.status = 'ativo' AND EXISTS (SELECT 1 FROM integracao i WHERE i.contrato_id = k.id AND i.tipo IN ('conta Meta', 'conta Google')) ${filtroCliente}
     ORDER BY cl.nome, k.marca LIMIT ${LIMITE_CONTRATOS + 1}`,
  ).bind(...bindsCliente).all();
  const contratosCortados = todos.length > LIMITE_CONTRATOS;
  const contratos = todos.slice(0, LIMITE_CONTRATOS);

  const ids = contratos.map((k) => k.id);
  const marcas = ids.map(() => '?').join(',');
  // Leitura revogada (ou nunca autorizada): as métricas nem são consultadas. Ficam guardadas no banco, mas ocultas.
  const leituraOk = (k) => Boolean(k.leitura_autorizada_em) && !k.leitura_revogada_em;
  const idsComLeitura = contratos.filter(leituraOk).map((k) => k.id);
  const marcasLeitura = idsComLeitura.map(() => '?').join(',');
  const vazio = { results: [] };
  const [contas, parametros, ultimos, oks, metricas] = ids.length
    ? await Promise.all([
        DB.prepare(`SELECT id, contrato_id, tipo, id_externo, estado FROM integracao WHERE tipo IN ('conta Meta', 'conta Google') AND contrato_id IN (${marcas}) ORDER BY criado_em`).bind(...ids).all(),
        DB.prepare(`SELECT * FROM parametro_autonomia WHERE contrato_id IN (${marcas})`).bind(...ids).all(),
        DB.prepare(
          `SELECT r.integracao_id, r.quando, r.resultado, r.motivo FROM coleta_registro r
           WHERE r.id = (SELECT MAX(id) FROM coleta_registro WHERE integracao_id = r.integracao_id)
             AND r.integracao_id IN (SELECT id FROM integracao WHERE contrato_id IN (${marcas}))`,
        ).bind(...ids).all(),
        DB.prepare(
          `SELECT integracao_id, MAX(quando) AS quando FROM coleta_registro WHERE resultado = 'ok'
             AND integracao_id IN (SELECT id FROM integracao WHERE contrato_id IN (${marcas})) GROUP BY integracao_id`,
        ).bind(...ids).all(),
        idsComLeitura.length
          ? DB.prepare(
              `SELECT i.contrato_id, i.tipo, m.integracao_id, m.dia, m.campanha_id, m.campanha_nome, m.gasto_centavos, m.impressoes, m.cliques, m.resultados, m.tipo_resultado
               FROM metrica_anuncio_dia m JOIN integracao i ON i.id = m.integracao_id
               WHERE i.contrato_id IN (${marcasLeitura}) AND m.dia >= ? AND m.dia <= ? ORDER BY m.dia LIMIT ${LIMITE_LINHAS}`,
            ).bind(...idsComLeitura, de, ate).all()
          : vazio,
      ])
    : [vazio, vazio, vazio, vazio, vazio];

  const ultimoPorConta = new Map(ultimos.results.map((r) => [r.integracao_id, r]));
  const okPorConta = new Map(oks.results.map((r) => [r.integracao_id, r.quando]));

  const itens = contratos.map((k) => {
    const contasK = contas.results
      .filter((i) => i.contrato_id === k.id)
      .map((i) => {
        const ultimo = ultimoPorConta.get(i.id) ?? null;
        return {
          integracaoId: i.id,
          plataforma: plataformaDe(i.tipo),
          idExterno: i.id_externo,
          estado: i.estado,
          ultimaColetaOk: okPorConta.get(i.id) ?? null,
          ultimoRegistro: ultimo && { quando: ultimo.quando, resultado: ultimo.resultado, motivo: ultimo.motivo },
          moedaNaoBrl: ultimo?.resultado === 'falha' && ultimo.motivo === 'moeda_nao_brl',
          aviso: !ultimo ? 'ainda não coletada' : ultimo.resultado === 'ok' ? null : `${ultimo.resultado}: ${ultimo.motivo ?? 'sem motivo'}`,
        };
      });

    const porCampanha = new Map();
    for (const m of metricas.results.filter((x) => x.contrato_id === k.id)) {
      const chave = `${m.integracao_id}|${m.campanha_id}`;
      const a = porCampanha.get(chave) ?? { campanhaId: m.campanha_id, plataforma: plataformaDe(m.tipo), campanhaNome: null, gastoCentavos: 0, impressoes: 0, cliques: 0, resultados: null, tipoResultado: null, ultimoDia: null };
      a.campanhaNome = m.campanha_nome ?? a.campanhaNome; // linhas vêm em ordem de dia: fica o nome mais recente
      a.gastoCentavos += m.gasto_centavos;
      a.impressoes += m.impressoes;
      a.cliques += m.cliques;
      if (m.resultados !== null) {
        a.resultados = (a.resultados ?? 0) + m.resultados;
        a.tipoResultado = m.tipo_resultado;
      }
      a.ultimoDia = m.dia;
      porCampanha.set(chave, a);
    }
    const campanhas = [...porCampanha.values()]
      .map((a) => ({
        ...a,
        // Sem parâmetro de métrica não há resultado: mostra "sem dado", nunca zero fingido.
        custoPorResultadoCentavos: a.resultados ? Math.round(a.gastoCentavos / a.resultados) : null,
      }))
      .sort((x, y) => y.gastoCentavos - x.gastoCentavos);

    return {
      contratoId: k.id,
      marca: k.marca,
      cliente: k.cliente,
      leituraAutorizada: leituraOk(k),
      leituraRevogada: Boolean(k.leitura_revogada_em),
      contas: contasK,
      campanhas,
      parametros: parametros.results
        .filter((p) => p.contrato_id === k.id)
        .map((p) =>
          publico({
            id: p.id, contratoId: p.contrato_id, campanhaId: p.campanha_id, verbaSemanalCentavos: p.verba_semanal_centavos,
            gastoMaxSemResultadoCentavos: p.gasto_max_sem_resultado_centavos, custoMaxPorResultadoCentavos: p.custo_max_por_resultado_centavos,
            tetoRemanejamentoCentavos: p.teto_remanejamento_centavos, metrica: p.metrica, meta: p.meta, aprovadoPor: p.aprovado_por, aprovadoEm: p.aprovado_em,
          }),
        ),
    };
  });
  return c.json({ periodo: { de, ate }, vazio: itens.length === 0, truncado: contratosCortados || metricas.results.length >= LIMITE_LINHAS, itens });
});

// "Coletar agora": a mesma função do Cron diário (Meta e Google), só para pessoa logada. Só leitura nas duas.
anuncios.post('/anuncios/coletar-agora', async (c) => {
  const barrado = bloqueiaServico(c);
  if (barrado) return barrado;
  const agora = c.get('agora')?.() ?? new Date();

  // Trava de frequência: qualquer tentativa de coleta (ok, falha ou ignorada) nos últimos 10 minutos segura o botão.
  // Só vale para este botão; o Cron diário chama coletarTudo direto e não passa por aqui.
  const ultima = (await c.env.DB.prepare('SELECT MAX(quando) AS quando FROM coleta_registro').first())?.quando;
  const desde = ultima ? agora.getTime() - Date.parse(ultima) : null;
  if (desde !== null && desde >= 0 && desde < INTERVALO_COLETA_MS) {
    const liberaEm = new Date(Date.parse(ultima) + INTERVALO_COLETA_MS);
    const hora = new Date(liberaEm.getTime() - 3 * 3600_000).toISOString().slice(11, 16);
    const espera = Math.ceil((liberaEm.getTime() - agora.getTime()) / 1000);
    c.header('Retry-After', String(espera));
    return c.json({ erro: `Já houve uma coleta há menos de 10 minutos. Tente de novo a partir das ${hora} (horário de Brasília).`, liberaEm: liberaEm.toISOString(), esperaSegundos: espera }, 429);
  }

  const r = await coletarTudo(c.env, { fetchMeta: c.get('fetchMeta'), fetchGoogle: c.get('fetchGoogle'), agora });
  const contagem = (x) => r.contas.filter((i) => i.resultado === x).length;
  await drizzle(c.env.DB).insert(auditoriaApp).values({
    usuario: c.get('usuario').email,
    acao: 'coletar_agora',
    entidade: 'coleta_anuncios',
    entidadeId: 'manual',
    antes: null,
    depois: JSON.stringify({ ok: contagem('ok'), falha: contagem('falha'), ignorada: contagem('ignorada') }),
  });
  return c.json({ quando: r.quando, janela: r.janela, ok: contagem('ok'), falha: contagem('falha'), ignorada: contagem('ignorada'), contas: r.contas });
});
