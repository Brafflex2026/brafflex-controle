// Avaliação de alertas de anúncios: roda após cada coleta, só lê métricas e parâmetros já gravados.
// Janela = a mesma da coleta (últimos 7 dias, Brasília). Um alerta aberto por (contrato, campanha, tipo) até alguém resolver.
import { janelaDe } from './coleta-comum.js';

export const TIPOS = {
  gasto_acima_previsto: 'Gasto acima de 1,5× a verba semanal',
  gasto_sem_resultado: 'Gasto sem resultado acima do máximo',
  custo_acima_maximo: 'Custo por resultado acima do máximo',
};

const SOMAS = `SELECT p.contrato_id, p.campanha_id, p.verba_semanal_centavos AS verba, p.gasto_max_sem_resultado_centavos AS gasto_max,
    p.custo_max_por_resultado_centavos AS custo_max, p.metrica,
    SUM(m.gasto_centavos) AS gasto, SUM(m.resultados) AS resultados, COUNT(m.resultados) AS n_res, MAX(m.campanha_nome) AS nome
  FROM parametro_autonomia p
  JOIN contrato k ON k.id = p.contrato_id AND k.status = 'ativo' AND k.leitura_autorizada_em IS NOT NULL AND k.leitura_revogada_em IS NULL
  JOIN integracao i ON i.contrato_id = p.contrato_id
  JOIN metrica_anuncio_dia m ON m.integracao_id = i.id AND m.campanha_id = p.campanha_id AND m.dia >= ? AND m.dia <= ?
  GROUP BY p.id`;

// Quais alertas a campanha dispara. Valores em centavos, sem decimal: comparações por multiplicação.
export function regras(r) {
  const achados = [];
  if (r.verba !== null && r.gasto * 2 > r.verba * 3) achados.push({ tipo: 'gasto_acima_previsto', valor: r.gasto, limite: Math.round(r.verba * 1.5) });
  // Sem parâmetro de métrica não há resultado: nunca se alerta por "sem resultado" com dado ausente.
  if (r.metrica && r.n_res > 0) {
    if (r.resultados === 0 && r.gasto_max !== null && r.gasto > r.gasto_max) achados.push({ tipo: 'gasto_sem_resultado', valor: r.gasto, limite: r.gasto_max });
    if (r.resultados > 0 && r.custo_max !== null && r.gasto > r.custo_max * r.resultados) {
      achados.push({ tipo: 'custo_acima_maximo', valor: Math.round(r.gasto / r.resultados), limite: r.custo_max });
    }
  }
  return achados;
}

export async function avaliarAlertas(DB, { agora = new Date() } = {}) {
  const { desde, hoje } = janelaDe(agora);
  const quando = agora.toISOString();
  const { results } = await DB.prepare(SOMAS).bind(desde, hoje).all();
  let criados = 0;
  let atualizados = 0;
  for (const r of results) {
    for (const a of regras(r)) {
      const aberto = await DB.prepare('SELECT id FROM alerta WHERE contrato_id = ? AND campanha_id = ? AND tipo = ? AND resolvido_em IS NULL').bind(r.contrato_id, r.campanha_id, a.tipo).first();
      if (aberto) {
        await DB.prepare('UPDATE alerta SET valor_centavos = ?, limite_centavos = ?, campanha_nome = ?, janela_de = ?, janela_ate = ?, atualizado_em = ? WHERE id = ? AND resolvido_em IS NULL')
          .bind(a.valor, a.limite, r.nome, desde, hoje, quando, aberto.id).run();
        atualizados += 1;
        continue;
      }
      const id = crypto.randomUUID();
      try {
        await DB.batch([
          DB.prepare('INSERT INTO alerta (id, tipo, contrato_id, campanha_id, campanha_nome, valor_centavos, limite_centavos, janela_de, janela_ate, criado_em, atualizado_em) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
            .bind(id, a.tipo, r.contrato_id, r.campanha_id, r.nome, a.valor, a.limite, desde, hoje, quando, quando),
          DB.prepare('INSERT INTO auditoria_app (ts, usuario, acao, entidade, entidade_id, antes, depois) VALUES (?, ?, ?, ?, ?, ?, ?)')
            .bind(quando, 'sistema:alertas', 'alertar', 'alerta', id, null, JSON.stringify({ tipo: a.tipo, contratoId: r.contrato_id, campanhaId: r.campanha_id })),
        ]);
        criados += 1;
      } catch {
        // Outra avaliação criou o mesmo alerta aberto no mesmo instante: o índice único deixa só um.
      }
    }
  }
  return { avaliadas: results.length, criados, atualizados };
}
