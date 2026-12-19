-- Dados FICTÍCIOS para ver os alertas na tela (J-ADS-03). Rodar uma vez na produção:
--   npx wrangler d1 execute brafflex-controle --remote --file=scripts/teste-alertas.sql
-- Depois, em Anúncios, clicar em "Coletar agora": abre 3 alertas (um de cada tipo) no cliente "TESTE-Alertas".
-- Pode rodar de novo sem efeito (ids fixos, INSERT OR IGNORE). Nenhum dado de pessoa, token ou segredo.
-- A conta fictícia fica em estado "pendente": a coleta a ignora (não chama a Meta, não apaga nem sobrescreve as métricas),
-- mas os alertas são avaliados do mesmo jeito. Dinheiro em centavos. Janela dos alertas = últimos 7 dias (Brasília).
-- Os dados valem até "Coletar agora" no dia 23/12/2026 (a janela então começa em 17/12, onde está a maior parte do gasto).

INSERT OR IGNORE INTO cliente (id, chave, nome, tipo, criado_em, atualizado_em)
VALUES ('teste-alertas-cliente', 'cli-teste-alertas', 'TESTE-Alertas', 'empresa', '2026-12-19T12:00:00.000Z', '2026-12-19T12:00:00.000Z');

INSERT OR IGNORE INTO contrato (id, chave, cliente_id, marca, tipo, status, leitura_autorizada_em, leitura_autorizada_por, criado_em, atualizado_em)
VALUES ('teste-alertas-contrato', 'con-teste-alertas', 'teste-alertas-cliente', 'TESTE-Alertas', 'só marketing', 'ativo', '2026-12-19T12:00:00.000Z', 'TESTE-Seed', '2026-12-19T12:00:00.000Z', '2026-12-19T12:00:00.000Z');

INSERT OR IGNORE INTO integracao (id, chave, contrato_id, tipo, id_externo, estado, o_que_falta, criado_em, atualizado_em)
VALUES ('teste-alertas-integracao', 'int-teste-alertas', 'teste-alertas-contrato', 'conta Meta', 'act_TESTE0001', 'pendente', 'Conta fictícia de teste: não é coletada', '2026-12-19T12:00:00.000Z', '2026-12-19T12:00:00.000Z');

-- Campanha A: verba semanal R$ 1.000,00 (limite de alerta R$ 1.500,00). Gasto na janela: R$ 2.100,00.
INSERT OR IGNORE INTO parametro_autonomia (id, contrato_id, campanha_id, verba_semanal_centavos, aprovado_por, aprovado_em)
VALUES ('teste-alertas-par-a', 'teste-alertas-contrato', '990000000001', 100000, 'TESTE-Seed', '2026-12-19T12:00:00.000Z');
-- Campanha B: gasto máximo sem resultado R$ 200,00. Gasto na janela: R$ 550,00, zero leads.
INSERT OR IGNORE INTO parametro_autonomia (id, contrato_id, campanha_id, gasto_max_sem_resultado_centavos, metrica, aprovado_por, aprovado_em)
VALUES ('teste-alertas-par-b', 'teste-alertas-contrato', '990000000002', 20000, 'lead', 'TESTE-Seed', '2026-12-19T12:00:00.000Z');
-- Campanha C: custo máximo por resultado R$ 50,00. Gasto R$ 600,00 em 5 leads = R$ 120,00 por lead.
INSERT OR IGNORE INTO parametro_autonomia (id, contrato_id, campanha_id, custo_max_por_resultado_centavos, metrica, aprovado_por, aprovado_em)
VALUES ('teste-alertas-par-c', 'teste-alertas-contrato', '990000000003', 5000, 'lead', 'TESTE-Seed', '2026-12-19T12:00:00.000Z');

-- Métricas por dia (14 a 18/12/2026). Colunas: integracao, dia, campanha, nome, moeda, gasto, impressões, cliques, resultados, tipo, custo por resultado, coletado_em.
INSERT OR IGNORE INTO metrica_anuncio_dia (integracao_id, dia, campanha_id, campanha_nome, moeda, gasto_centavos, impressoes, cliques, resultados, tipo_resultado, custo_por_resultado_centavos, coletado_em) VALUES
('teste-alertas-integracao', '2026-12-14', '990000000001', 'TESTE-Campanha gasto alto', 'BRL', 10000, 1000, 50, NULL, NULL, NULL, '2026-12-19T12:00:00.000Z'),
('teste-alertas-integracao', '2026-12-15', '990000000001', 'TESTE-Campanha gasto alto', 'BRL', 20000, 2000, 100, NULL, NULL, NULL, '2026-12-19T12:00:00.000Z'),
('teste-alertas-integracao', '2026-12-16', '990000000001', 'TESTE-Campanha gasto alto', 'BRL', 20000, 2000, 100, NULL, NULL, NULL, '2026-12-19T12:00:00.000Z'),
('teste-alertas-integracao', '2026-12-17', '990000000001', 'TESTE-Campanha gasto alto', 'BRL', 80000, 8000, 400, NULL, NULL, NULL, '2026-12-19T12:00:00.000Z'),
('teste-alertas-integracao', '2026-12-18', '990000000001', 'TESTE-Campanha gasto alto', 'BRL', 80000, 8000, 400, NULL, NULL, NULL, '2026-12-19T12:00:00.000Z'),
('teste-alertas-integracao', '2026-12-14', '990000000002', 'TESTE-Campanha sem resultado', 'BRL', 5000, 500, 20, 0, 'lead', NULL, '2026-12-19T12:00:00.000Z'),
('teste-alertas-integracao', '2026-12-15', '990000000002', 'TESTE-Campanha sem resultado', 'BRL', 5000, 500, 20, 0, 'lead', NULL, '2026-12-19T12:00:00.000Z'),
('teste-alertas-integracao', '2026-12-16', '990000000002', 'TESTE-Campanha sem resultado', 'BRL', 5000, 500, 20, 0, 'lead', NULL, '2026-12-19T12:00:00.000Z'),
('teste-alertas-integracao', '2026-12-17', '990000000002', 'TESTE-Campanha sem resultado', 'BRL', 20000, 2000, 80, 0, 'lead', NULL, '2026-12-19T12:00:00.000Z'),
('teste-alertas-integracao', '2026-12-18', '990000000002', 'TESTE-Campanha sem resultado', 'BRL', 20000, 2000, 80, 0, 'lead', NULL, '2026-12-19T12:00:00.000Z'),
('teste-alertas-integracao', '2026-12-14', '990000000003', 'TESTE-Campanha custo alto', 'BRL', 3000, 300, 15, 1, 'lead', 3000, '2026-12-19T12:00:00.000Z'),
('teste-alertas-integracao', '2026-12-15', '990000000003', 'TESTE-Campanha custo alto', 'BRL', 3000, 300, 15, 1, 'lead', 3000, '2026-12-19T12:00:00.000Z'),
('teste-alertas-integracao', '2026-12-16', '990000000003', 'TESTE-Campanha custo alto', 'BRL', 3000, 300, 15, 1, 'lead', 3000, '2026-12-19T12:00:00.000Z'),
('teste-alertas-integracao', '2026-12-17', '990000000003', 'TESTE-Campanha custo alto', 'BRL', 24000, 2400, 120, 1, 'lead', 24000, '2026-12-19T12:00:00.000Z'),
('teste-alertas-integracao', '2026-12-18', '990000000003', 'TESTE-Campanha custo alto', 'BRL', 27000, 2700, 135, 1, 'lead', 27000, '2026-12-19T12:00:00.000Z');

-- Auditoria da criação (como o app faz), uma linha por entidade, sem dado pessoal. Não repete se já existir.
INSERT INTO auditoria_app (ts, usuario, acao, entidade, entidade_id, antes, depois)
SELECT '2026-12-19T12:00:00.000Z', 'seed:teste-alertas', 'criar', 'cliente', 'teste-alertas-cliente', NULL, '{"nome":"TESTE-Alertas","tipo":"empresa"}'
WHERE NOT EXISTS (SELECT 1 FROM auditoria_app WHERE usuario = 'seed:teste-alertas' AND entidade = 'cliente' AND entidade_id = 'teste-alertas-cliente');

INSERT INTO auditoria_app (ts, usuario, acao, entidade, entidade_id, antes, depois)
SELECT '2026-12-19T12:00:00.000Z', 'seed:teste-alertas', 'criar', 'contrato', 'teste-alertas-contrato', NULL, '{"marca":"TESTE-Alertas","status":"ativo"}'
WHERE NOT EXISTS (SELECT 1 FROM auditoria_app WHERE usuario = 'seed:teste-alertas' AND entidade = 'contrato' AND entidade_id = 'teste-alertas-contrato');

INSERT INTO auditoria_app (ts, usuario, acao, entidade, entidade_id, antes, depois)
SELECT '2026-12-19T12:00:00.000Z', 'seed:teste-alertas', 'criar', 'integracao', 'teste-alertas-integracao', NULL, '{"contratoId":"teste-alertas-contrato","tipo":"conta Meta","estado":"pendente"}'
WHERE NOT EXISTS (SELECT 1 FROM auditoria_app WHERE usuario = 'seed:teste-alertas' AND entidade = 'integracao' AND entidade_id = 'teste-alertas-integracao');

INSERT INTO auditoria_app (ts, usuario, acao, entidade, entidade_id, antes, depois)
SELECT '2026-12-19T12:00:00.000Z', 'seed:teste-alertas', 'criar', 'parametro_autonomia', 'teste-alertas-par-a', NULL, '{"contratoId":"teste-alertas-contrato","campanhaId":"990000000001"}'
WHERE NOT EXISTS (SELECT 1 FROM auditoria_app WHERE usuario = 'seed:teste-alertas' AND entidade = 'parametro_autonomia' AND entidade_id = 'teste-alertas-par-a');

INSERT INTO auditoria_app (ts, usuario, acao, entidade, entidade_id, antes, depois)
SELECT '2026-12-19T12:00:00.000Z', 'seed:teste-alertas', 'criar', 'parametro_autonomia', 'teste-alertas-par-b', NULL, '{"contratoId":"teste-alertas-contrato","campanhaId":"990000000002"}'
WHERE NOT EXISTS (SELECT 1 FROM auditoria_app WHERE usuario = 'seed:teste-alertas' AND entidade = 'parametro_autonomia' AND entidade_id = 'teste-alertas-par-b');

INSERT INTO auditoria_app (ts, usuario, acao, entidade, entidade_id, antes, depois)
SELECT '2026-12-19T12:00:00.000Z', 'seed:teste-alertas', 'criar', 'parametro_autonomia', 'teste-alertas-par-c', NULL, '{"contratoId":"teste-alertas-contrato","campanhaId":"990000000003"}'
WHERE NOT EXISTS (SELECT 1 FROM auditoria_app WHERE usuario = 'seed:teste-alertas' AND entidade = 'parametro_autonomia' AND entidade_id = 'teste-alertas-par-c');
