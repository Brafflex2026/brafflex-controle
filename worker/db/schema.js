import { sqliteTable, text, integer, uniqueIndex, primaryKey } from 'drizzle-orm/sqlite-core';

export const usuario = sqliteTable('usuario', {
  email: text('email').primaryKey(),
  nome: text('nome').notNull(),
  papel: text('papel', { enum: ['rodrigo', 'revisor_humano'] }).notNull(),
  criadoEm: text('criado_em')
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
});

// Campo desconhecido = NULL ("a confirmar"). Texto vazio = "não se aplica".
export const cliente = sqliteTable('cliente', {
  id: text('id').primaryKey(),
  chave: text('chave').notNull().unique(),
  nome: text('nome').notNull(),
  tipo: text('tipo', { enum: ['pessoa', 'empresa'] }).notNull(),
  profissao: text('profissao'),
  conselho: text('conselho'),
  registroUf: text('registro_uf'),
  registroNumero: text('registro_numero'),
  rqe: text('rqe'),
  saude: text('saude', { enum: ['sim', 'nao'] }),
  desde: text('desde'),
  arquivadoEm: text('arquivado_em'),
  criadoEm: text('criado_em')
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
  atualizadoEm: text('atualizado_em')
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
});

// Cada marca de um cliente é um contrato. Vazio (NULL) = "a confirmar". Dinheiro em centavos.
export const contrato = sqliteTable('contrato', {
  id: text('id').primaryKey(),
  chave: text('chave').notNull().unique(),
  clienteId: text('cliente_id')
    .notNull()
    .references(() => cliente.id),
  marca: text('marca').notNull(),
  tipo: text('tipo', { enum: ['só marketing', 'só produto', 'produto + marketing'] }).notNull(),
  escopo: text('escopo'),
  verbaCentavos: integer('verba_centavos'),
  periodoInicio: text('periodo_inicio'),
  periodoFim: text('periodo_fim'),
  status: text('status', { enum: ['ativo', 'encerrado'] }).notNull(),
  encerradoEm: text('encerrado_em'),
  contatoAprovador: text('contato_aprovador'),
  leituraAutorizadaEm: text('leitura_autorizada_em'),
  leituraAutorizadaPor: text('leitura_autorizada_por'),
  leituraRevogadaEm: text('leitura_revogada_em'),
  criadoEm: text('criado_em')
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
  atualizadoEm: text('atualizado_em')
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
});

// Versões do briefing de entrada. Nunca se edita uma versão: cada mudança é a versão seguinte.
export const briefing = sqliteTable(
  'briefing',
  {
    id: text('id').primaryKey(),
    chave: text('chave').notNull().unique(),
    contratoId: text('contrato_id')
      .notNull()
      .references(() => contrato.id),
    versao: integer('versao').notNull(),
    conteudo: text('conteudo').notNull(),
    criadoPor: text('criado_por').notNull(),
    criadoEm: text('criado_em')
      .notNull()
      .$defaultFn(() => new Date().toISOString()),
    confirmadoEm: text('confirmado_em'),
    confirmadoPor: text('confirmado_por'),
  },
  (t) => [uniqueIndex('briefing_contrato_versao').on(t.contratoId, t.versao)],
);

// Ligação de um contrato com um sistema externo. Guarda só o identificador público, nunca senha nem token.
export const TIPOS_INTEGRACAO = ['conta Meta', 'conta Google', 'pixel', 'página/IG', 'site', 'CRM do cliente'];
export const integracao = sqliteTable(
  'integracao',
  {
    id: text('id').primaryKey(),
    chave: text('chave').notNull().unique(),
    contratoId: text('contrato_id')
      .notNull()
      .references(() => contrato.id),
    tipo: text('tipo', { enum: TIPOS_INTEGRACAO }).notNull(),
    idExterno: text('id_externo'),
    dono: text('dono'),
    estado: text('estado', { enum: ['pendente', 'verificada', 'revogada'] }).notNull(),
    oQueFalta: text('o_que_falta'),
    verificadaEm: text('verificada_em'),
    revogadaEm: text('revogada_em'),
    criadoEm: text('criado_em')
      .notNull()
      .$defaultFn(() => new Date().toISOString()),
    atualizadoEm: text('atualizado_em')
      .notNull()
      .$defaultFn(() => new Date().toISOString()),
  },
  (t) => [uniqueIndex('integracao_contrato_tipo_id').on(t.contratoId, t.tipo, t.idExterno)],
);

// Demanda: o estado vem calculado pelo trilha.py no PC e é guardado como chegou. O app não recalcula.
export const demanda = sqliteTable('demanda', {
  id: text('id').primaryKey(), // D-NNN
  contratoId: text('contrato_id').references(() => contrato.id), // nulo = "sem contrato"
  clienteTexto: text('cliente_texto'),
  titulo: text('titulo'),
  modo: text('modo'),
  custoAlto: integer('custo_alto'),
  caminho: text('caminho'),
  status: text('status').notNull(),
  versao: integer('versao').notNull(),
  devolucoes: integer('devolucoes').notNull(),
  estado: text('estado').notNull(), // JSON do trilha.py
  nEventos: integer('n_eventos').notNull(),
  trilhaHead: text('trilha_head').notNull(), // sha256 do texto da última linha
  ultimoEventoEm: text('ultimo_evento_em'),
  verificacao: text('verificacao'),
  // Anotações do app (a trilha não as conhece). Vazio = "a confirmar".
  prazo: text('prazo'),
  responsavel: text('responsavel'),
  pendenciaNota: text('pendencia_nota'),
  proximoPasso: text('proximo_passo'),
  recebidoEm: text('recebido_em').notNull(),
  atualizadoEm: text('atualizado_em').notNull(),
});

// Eventos da trilha. Só acréscimo. `linha` é o texto exato (é ele que entra no hash da linha seguinte).
export const trilhaEvento = sqliteTable(
  'trilha_evento',
  {
    demandaId: text('demanda_id')
      .notNull()
      .references(() => demanda.id),
    n: integer('n').notNull(),
    ts: text('ts').notNull(),
    cmd: text('cmd').notNull(),
    ator: text('ator').notNull(),
    dados: text('dados').notNull(), // JSON
    prev: text('prev').notNull(),
    hash: text('hash').notNull(),
    assinatura: text('assinatura'),
    linha: text('linha').notNull(),
    recebidoEm: text('recebido_em').notNull(),
  },
  (t) => [primaryKey({ columns: [t.demandaId, t.n] })],
);

// Decisões e propostas: só acréscimo (a API responde 405 e o banco recusa UPDATE/DELETE por gatilho).
export const decisao = sqliteTable('decisao', {
  id: text('id').primaryKey(), // DEC-NNN
  chave: text('chave'),
  data: text('data').notNull(),
  demandaRef: text('demanda_ref'), // D-NNN ou texto livre
  nivel: integer('nivel').notNull(), // 2 (COVO) ou 3 (Rodrigo)
  quem: text('quem').notNull(),
  titulo: text('titulo').notNull(),
  decisao: text('decisao').notNull(),
  motivo: text('motivo'),
  comoDesfazer: text('como_desfazer'),
  observacoes: text('observacoes'),
  corrigeId: text('corrige_id'),
  propostaId: text('proposta_id'),
  origem: text('origem', { enum: ['app', 'importada'] }).notNull(),
  criadoEm: text('criado_em').notNull(),
  criadoPor: text('criado_por').notNull(),
});

export const proposta = sqliteTable('proposta', {
  id: text('id').primaryKey(), // P-NNN
  chave: text('chave'),
  titulo: text('titulo').notNull(),
  texto: text('texto').notNull(),
  decisaoId: text('decisao_id'),
  origem: text('origem', { enum: ['app', 'importada'] }).notNull(),
  criadoEm: text('criado_em').notNull(),
  criadoPor: text('criado_por').notNull(),
});

export const auditoriaApp =sqliteTable('auditoria_app', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  ts: text('ts')
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
  usuario: text('usuario').notNull(),
  acao: text('acao').notNull(),
  entidade: text('entidade').notNull(),
  entidadeId: text('entidade_id').notNull(),
  antes: text('antes'),
  depois: text('depois'),
});

// Parâmetros de autonomia de uma campanha de anúncios: os limites que o Rodrigo aprovou. Dinheiro em centavos.
// Vazio (NULL) = "a confirmar". `metrica` é o action_type da Meta que conta como resultado (ex.: lead).
export const parametroAutonomia = sqliteTable(
  'parametro_autonomia',
  {
    id: text('id').primaryKey(),
    contratoId: text('contrato_id')
      .notNull()
      .references(() => contrato.id),
    campanhaId: text('campanha_id').notNull(),
    verbaSemanalCentavos: integer('verba_semanal_centavos'),
    gastoMaxSemResultadoCentavos: integer('gasto_max_sem_resultado_centavos'),
    custoMaxPorResultadoCentavos: integer('custo_max_por_resultado_centavos'),
    tetoRemanejamentoCentavos: integer('teto_remanejamento_centavos'),
    metrica: text('metrica'),
    meta: text('meta'),
    aprovadoPor: text('aprovado_por').notNull(),
    aprovadoEm: text('aprovado_em').notNull(),
  },
  (t) => [uniqueIndex('parametro_autonomia_contrato_campanha').on(t.contratoId, t.campanhaId)],
);

// Números diários por campanha, só agregados (nenhum dado de pessoa). Os últimos 7 dias são reescritos a cada coleta.
export const metricaAnuncioDia = sqliteTable(
  'metrica_anuncio_dia',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    integracaoId: text('integracao_id')
      .notNull()
      .references(() => integracao.id),
    dia: text('dia').notNull(), // AAAA-MM-DD, no fuso da conta de anúncios
    campanhaId: text('campanha_id').notNull(),
    campanhaNome: text('campanha_nome'),
    moeda: text('moeda').notNull().default('BRL'), // só BRL é gravado; outra moeda faz a coleta falhar (moeda_nao_brl)
    gastoCentavos: integer('gasto_centavos').notNull(),
    impressoes: integer('impressoes').notNull(),
    cliques: integer('cliques').notNull(),
    resultados: integer('resultados'), // nulo = sem parâmetro de métrica para a campanha
    tipoResultado: text('tipo_resultado'),
    custoPorResultadoCentavos: integer('custo_por_resultado_centavos'),
    coletadoEm: text('coletado_em').notNull(),
  },
  (t) => [uniqueIndex('metrica_anuncio_dia_chave').on(t.integracaoId, t.dia, t.campanhaId)],
);

// Uma linha por tentativa de coleta de cada conta. Guarda só o resultado e um motivo curto, nunca o corpo da resposta.
export const RESULTADOS_COLETA = ['ok', 'falha', 'ignorada'];
export const coletaRegistro = sqliteTable('coleta_registro', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  integracaoId: text('integracao_id')
    .notNull()
    .references(() => integracao.id),
  quando: text('quando').notNull(),
  resultado: text('resultado', { enum: RESULTADOS_COLETA }).notNull(),
  motivo: text('motivo'),
});
