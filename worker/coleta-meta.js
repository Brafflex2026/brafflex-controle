// Coleta diária das métricas de anúncios da Meta. SÓ LEITURA: uma única forma de chamada, GET para
// graph.facebook.com/<versão>/act_<id>/insights. Nada aqui cria, altera ou apaga coisa alguma na Meta.
// O token vem de env.META_ADS_TOKEN (segredo do Worker) e só viaja no cabeçalho Authorization: nunca é gravado,
// escrito em log nem devolvido. Dados guardados: agregados por campanha e dia, nenhum dado de pessoa.
const HOST = 'graph.facebook.com';
const VERSAO = 'v27.0';
const MOEDA = 'BRL';
const CAMPOS = 'campaign_id,campaign_name,account_currency,spend,impressions,clicks,actions,cost_per_action_type';
const DIAS = 7;
const MAX_PAGINAS = 20;
const TEMPO_LIMITE_MS = 20_000;

export const CRON_DIARIO = '0 7 * * *'; // 04h de Brasília

const hojeBrasilia = (agora) => new Date(agora.getTime() - 3 * 3600_000).toISOString().slice(0, 10);
const somarDias = (s, n) => new Date(Date.parse(`${s}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const DIA = /^\d{4}-\d{2}-\d{2}$/;

// "123.456" (texto da Meta) → 12346 centavos, sem float: separa em texto e arredonda pela 3ª casa (meio para cima).
export function decimalParaCentavos(texto) {
  const t = typeof texto === 'number' && Number.isFinite(texto) ? String(texto) : texto;
  if (typeof t !== 'string' || !/^\d{1,15}(\.\d{1,10})?$/.test(t)) throw new Erro('json_invalido');
  const [inteiro, frac = ''] = t.split('.');
  const base = Number(inteiro) * 100 + Number(frac.padEnd(2, '0').slice(0, 2));
  return base + (Number(frac.charAt(2) || '0') >= 5 ? 1 : 0);
}

function inteiro(v) {
  const t = typeof v === 'number' ? String(v) : v;
  if (typeof t !== 'string' || !/^\d{1,15}(\.\d+)?$/.test(t)) throw new Erro('json_invalido');
  return Math.round(Number(t));
}

// Erro com código curto: é o único texto que vai para o registro. Nunca leva mensagem de rede ou corpo de resposta.
class Erro extends Error {
  constructor(codigo) {
    super(codigo);
    this.codigo = codigo;
  }
}

function urlInsights(idConta, desde, ate) {
  const u = new URL(`https://${HOST}/${VERSAO}/act_${idConta}/insights`);
  u.searchParams.set('level', 'campaign');
  u.searchParams.set('time_increment', '1');
  u.searchParams.set('time_range', JSON.stringify({ since: desde, until: ate }));
  u.searchParams.set('fields', CAMPOS);
  u.searchParams.set('limit', '500');
  return u;
}

// Só aceita seguir para uma próxima página se for https, no mesmo host e no mesmo caminho de insights da mesma conta
// (mesma versão e mesmo act_<id>). Qualquer outra coisa encerra a coleta da conta.
function proximaValida(texto, idConta) {
  let u;
  try {
    u = new URL(texto);
  } catch {
    throw new Erro('next_invalido');
  }
  if (u.protocol !== 'https:' || u.hostname !== HOST || u.port !== '' || u.username || u.password) throw new Erro('next_invalido');
  if (u.pathname !== `/${VERSAO}/act_${idConta}/insights`) throw new Erro('next_invalido');
  return u;
}

// Lê todas as páginas. Só GET; redirecionamento não é seguido (o token não pode ir parar em outro endereço).
async function lerPaginas(fetchFn, token, url0, idConta) {
  const linhas = [];
  let url = url0;
  for (let n = 0; n < MAX_PAGINAS; n++) {
    let resposta;
    try {
      resposta = await fetchFn(url.toString(), {
        method: 'GET',
        headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
        redirect: 'manual', // o Workers não implementa 'error': com 'manual' o 3xx volta como está e é tratado como falha abaixo
        signal: AbortSignal.timeout(TEMPO_LIMITE_MS),
      });
    } catch {
      throw new Erro('rede');
    }
    if (resposta.status >= 300 && resposta.status < 400) throw new Erro('redirecionamento');
    if (!resposta.ok) {
      // Do corpo de erro só sai o código numérico da Meta (ex.: 190 = token inválido), nunca a mensagem.
      const corpo = await resposta.json().catch(() => null);
      const codigo = Number.isInteger(corpo?.error?.code) ? `_meta${corpo.error.code}` : '';
      throw new Erro(`http_${resposta.status}${codigo}`);
    }
    let corpo;
    try {
      corpo = await resposta.json();
    } catch {
      throw new Erro('json_invalido');
    }
    if (!corpo || !Array.isArray(corpo.data)) throw new Erro('json_invalido');
    linhas.push(...corpo.data);
    const proxima = corpo.paging?.next;
    if (!proxima) return linhas;
    url = proximaValida(proxima, idConta);
  }
  throw new Erro('paginas_demais');
}

function acao(lista, tipo) {
  return Array.isArray(lista) ? lista.find((a) => a && a.action_type === tipo) : undefined;
}

// Transforma uma linha da Meta numa linha do banco. `metrica` = action_type definido no parâmetro da campanha.
export function normalizarLinha(l, metrica) {
  if (!l || typeof l !== 'object') throw new Erro('json_invalido');
  const campanhaId = String(l.campaign_id ?? '');
  if (!/^\d{1,30}$/.test(campanhaId) || !DIA.test(String(l.date_start ?? ''))) throw new Erro('json_invalido');
  const gasto = decimalParaCentavos(l.spend ?? '0');
  const linha = {
    dia: l.date_start,
    campanhaId,
    campanhaNome: typeof l.campaign_name === 'string' ? l.campaign_name.slice(0, 200) : null,
    moeda: MOEDA, // a coleta só chega aqui depois de conferir que a conta é em reais
    gastoCentavos: gasto,
    impressoes: inteiro(l.impressions ?? '0'),
    cliques: inteiro(l.clicks ?? '0'),
    resultados: null,
    tipoResultado: null,
    custoPorResultadoCentavos: null,
  };
  if (metrica) {
    // Parâmetro definido: sem a ação no dia, são 0 resultados (e custo indefinido), não "desconhecido".
    const a = acao(l.actions, metrica);
    const resultados = a ? inteiro(a.value) : 0;
    linha.tipoResultado = metrica;
    linha.resultados = resultados;
    const c = acao(l.cost_per_action_type, metrica);
    if (c) linha.custoPorResultadoCentavos = decimalParaCentavos(c.value);
    else if (resultados > 0) linha.custoPorResultadoCentavos = Math.round(gasto / resultados);
  }
  return linha;
}

const UPSERT = `INSERT INTO metrica_anuncio_dia
  (integracao_id, dia, campanha_id, campanha_nome, moeda, gasto_centavos, impressoes, cliques, resultados, tipo_resultado, custo_por_resultado_centavos, coletado_em)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT (integracao_id, dia, campanha_id) DO UPDATE SET
    campanha_nome = excluded.campanha_nome, moeda = excluded.moeda, gasto_centavos = excluded.gasto_centavos, impressoes = excluded.impressoes,
    cliques = excluded.cliques, resultados = excluded.resultados, tipo_resultado = excluded.tipo_resultado,
    custo_por_resultado_centavos = excluded.custo_por_resultado_centavos, coletado_em = excluded.coletado_em`;

const REGISTRO = 'INSERT INTO coleta_registro (integracao_id, quando, resultado, motivo) VALUES (?, ?, ?, ?)';

// Coleta todas as contas Meta cadastradas. Cada conta é independente: o que falha numa não afeta as outras,
// e quando uma conta falha nada dela é gravado (os dados anteriores permanecem).
// Devolve um resumo por conta, sem nenhum segredo.
export async function coletarMeta(env, { fetchFn = (...a) => fetch(...a), agora = new Date() } = {}) {
  const DB = env.DB;
  const quando = agora.toISOString();
  const hoje = hojeBrasilia(agora);
  const desde = somarDias(hoje, -(DIAS - 1));

  const { results: contas } = await DB.prepare(
    `SELECT i.id, i.id_externo, i.estado, k.status AS contrato_status, k.leitura_autorizada_em, k.leitura_revogada_em
     FROM integracao i JOIN contrato k ON k.id = i.contrato_id
     WHERE i.tipo = 'conta Meta' ORDER BY i.id`,
  ).all();

  const resumo = [];
  for (const conta of contas) {
    const registrar = async (resultado, motivo) => {
      await DB.prepare(REGISTRO).bind(conta.id, quando, resultado, motivo).run();
      resumo.push({ integracaoId: conta.id, resultado, motivo });
    };
    try {
      const autorizada = conta.contrato_status === 'ativo' && conta.leitura_autorizada_em && !conta.leitura_revogada_em;
      if (!autorizada) {
        await registrar('ignorada', 'sem autorização');
        continue;
      }
      // Só integração verificada é coletada: pendente ainda não foi conferida e revogada foi desligada.
      if (conta.estado === 'revogada') {
        await registrar('ignorada', 'integração revogada');
        continue;
      }
      if (conta.estado !== 'verificada') {
        await registrar('ignorada', 'integração não verificada');
        continue;
      }
      const idConta = String(conta.id_externo ?? '').trim().replace(/^act_/i, '');
      if (!conta.id_externo) {
        await registrar('ignorada', 'sem identificador');
        continue;
      }
      if (!/^\d{5,20}$/.test(idConta)) {
        await registrar('falha', 'identificador inválido');
        continue;
      }
      const token = env.META_ADS_TOKEN;
      if (typeof token !== 'string' || token === '') {
        await registrar('ignorada', 'sem token');
        continue;
      }

      const brutas = await lerPaginas(fetchFn, token, urlInsights(idConta, desde, hoje), idConta);
      // Valor sem moeda confirmada em reais não é gravado como se fosse real: a coleta da conta inteira falha.
      if (brutas.some((l) => l?.account_currency !== MOEDA)) throw new Erro('moeda_nao_brl');

      const { results: params } = await DB.prepare(
        'SELECT p.campanha_id, p.metrica FROM parametro_autonomia p JOIN integracao i ON i.contrato_id = p.contrato_id WHERE i.id = ?',
      ).bind(conta.id).all();
      const metricas = new Map(params.map((p) => [p.campanha_id, p.metrica || null]));

      const linhas = brutas.map((l) => normalizarLinha(l, metricas.get(String(l?.campaign_id))));
      const comandos = linhas.map((m) =>
        DB.prepare(UPSERT).bind(conta.id, m.dia, m.campanhaId, m.campanhaNome, m.moeda, m.gastoCentavos, m.impressoes, m.cliques, m.resultados, m.tipoResultado, m.custoPorResultadoCentavos, quando),
      );
      comandos.push(DB.prepare(REGISTRO).bind(conta.id, quando, 'ok', `${linhas.length} linha(s) de ${desde} a ${hoje}`));
      await DB.batch(comandos);
      resumo.push({ integracaoId: conta.id, resultado: 'ok', motivo: `${linhas.length} linha(s) de ${desde} a ${hoje}` });
    } catch (e) {
      // Só o código curto entra no registro; a mensagem do erro pode ter detalhe de rede ou do banco.
      const codigo = e instanceof Erro ? e.codigo : 'erro_interno';
      try {
        await registrar('falha', codigo);
      } catch {
        resumo.push({ integracaoId: conta.id, resultado: 'falha', motivo: codigo });
      }
    }
  }
  return { quando, janela: { desde, ate: hoje }, contas: resumo };
}
