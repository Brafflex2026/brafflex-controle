// Peças comuns da coleta de anúncios (Meta e Google): janela de datas, erro com código curto, gravação e registro.
// Nada aqui fala com a rede. As integrações de cada plataforma ficam em coleta-meta.js e coleta-google.js, só leitura.
export const DIAS = 7;
export const DIA = /^\d{4}-\d{2}-\d{2}$/;

export const hojeBrasilia = (agora) => new Date(agora.getTime() - 3 * 3600_000).toISOString().slice(0, 10);
export const somarDias = (s, n) => new Date(Date.parse(`${s}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

// Janela da coleta: os últimos DIAS dias, terminando hoje (Brasília).
export function janelaDe(agora) {
  const hoje = hojeBrasilia(agora);
  return { desde: somarDias(hoje, -(DIAS - 1)), hoje };
}

// Erro com código curto: é o único texto que vai para o registro. Nunca leva mensagem de rede ou corpo de resposta.
export class Erro extends Error {
  constructor(codigo) {
    super(codigo);
    this.codigo = codigo;
  }
}

export const UPSERT = `INSERT INTO metrica_anuncio_dia
  (integracao_id, dia, campanha_id, campanha_nome, moeda, gasto_centavos, impressoes, cliques, resultados, tipo_resultado, custo_por_resultado_centavos, coletado_em)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT (integracao_id, dia, campanha_id) DO UPDATE SET
    campanha_nome = excluded.campanha_nome, moeda = excluded.moeda, gasto_centavos = excluded.gasto_centavos, impressoes = excluded.impressoes,
    cliques = excluded.cliques, resultados = excluded.resultados, tipo_resultado = excluded.tipo_resultado,
    custo_por_resultado_centavos = excluded.custo_por_resultado_centavos, coletado_em = excluded.coletado_em`;

export const REGISTRO = 'INSERT INTO coleta_registro (integracao_id, quando, resultado, motivo) VALUES (?, ?, ?, ?)';

// Integrações de um tipo (ex.: 'conta Meta') com o que a coleta precisa saber do contrato.
export async function carregarContas(DB, tipo) {
  const { results } = await DB.prepare(
    `SELECT i.id, i.id_externo, i.estado, k.status AS contrato_status, k.leitura_autorizada_em, k.leitura_revogada_em
     FROM integracao i JOIN contrato k ON k.id = i.contrato_id
     WHERE i.tipo = ? ORDER BY i.id`,
  ).bind(tipo).all();
  return results;
}

// Regra de quem pode ser coletado, igual para toda plataforma. Devolve o motivo de "ignorada" ou null se pode coletar.
export function motivoIgnorada(conta) {
  const autorizada = conta.contrato_status === 'ativo' && conta.leitura_autorizada_em && !conta.leitura_revogada_em;
  if (!autorizada) return 'sem autorização';
  // Só integração verificada é coletada: pendente ainda não foi conferida e revogada foi desligada.
  if (conta.estado === 'revogada') return 'integração revogada';
  if (conta.estado !== 'verificada') return 'integração não verificada';
  return null;
}

// Parâmetros de autonomia do contrato da integração: campanha → métrica (ou null).
export async function metricasDoContrato(DB, integracaoId) {
  const { results } = await DB.prepare(
    'SELECT p.campanha_id, p.metrica FROM parametro_autonomia p JOIN integracao i ON i.contrato_id = p.contrato_id WHERE i.id = ?',
  ).bind(integracaoId).all();
  return new Map(results.map((p) => [p.campanha_id, p.metrica || null]));
}

// Grava as linhas de uma conta e o registro "ok" no mesmo lote: ou vai tudo ou não vai nada (o dado anterior fica).
export async function gravarLinhas(DB, conta, linhas, quando, desde, hoje) {
  const motivo = `${linhas.length} linha(s) de ${desde} a ${hoje}`;
  const comandos = linhas.map((m) =>
    DB.prepare(UPSERT).bind(conta.id, m.dia, m.campanhaId, m.campanhaNome, m.moeda, m.gastoCentavos, m.impressoes, m.cliques, m.resultados, m.tipoResultado, m.custoPorResultadoCentavos, quando),
  );
  comandos.push(DB.prepare(REGISTRO).bind(conta.id, quando, 'ok', motivo));
  await DB.batch(comandos);
  return motivo;
}

// Registra o resultado de uma conta e o devolve ao resumo.
export function criarRegistrador(DB, quando, resumo) {
  return async (conta, resultado, motivo) => {
    await DB.prepare(REGISTRO).bind(conta.id, quando, resultado, motivo).run();
    resumo.push({ integracaoId: conta.id, resultado, motivo });
  };
}
