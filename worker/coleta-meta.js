// Coleta diária das métricas de anúncios da Meta. SÓ LEITURA: uma única forma de chamada, GET para
// graph.facebook.com/<versão>/act_<id>/insights. Nada aqui cria, altera ou apaga coisa alguma na Meta.
// O token vem de env.META_ADS_TOKEN (segredo do Worker) e só viaja no cabeçalho Authorization: nunca é gravado,
// escrito em log nem devolvido. Dados guardados: agregados por campanha e dia, nenhum dado de pessoa.
import { DIA, Erro, janelaDe, carregarContas, motivoIgnorada, metricasDoContrato, gravarLinhas, criarRegistrador } from './coleta-comum.js';

const HOST = 'graph.facebook.com';
const VERSAO = 'v27.0';
const MOEDA = 'BRL';
const CAMPOS = 'campaign_id,campaign_name,account_currency,spend,impressions,clicks,actions,cost_per_action_type';
const MAX_PAGINAS = 20;
const TEMPO_LIMITE_MS = 20_000;

export const CRON_DIARIO = '0 7 * * *'; // 04h de Brasília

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

// Coleta todas as contas Meta cadastradas. Cada conta é independente: o que falha numa não afeta as outras,
// e quando uma conta falha nada dela é gravado (os dados anteriores permanecem).
// Devolve um resumo por conta, sem nenhum segredo.
export async function coletarMeta(env, { fetchFn = (...a) => fetch(...a), agora = new Date() } = {}) {
  const DB = env.DB;
  const quando = agora.toISOString();
  const { desde, hoje } = janelaDe(agora);
  const contas = await carregarContas(DB, 'conta Meta');

  const resumo = [];
  const registrar = criarRegistrador(DB, quando, resumo);
  for (const conta of contas) {
    try {
      const ignorada = motivoIgnorada(conta);
      if (ignorada) {
        await registrar(conta, 'ignorada', ignorada);
        continue;
      }
      const idConta = String(conta.id_externo ?? '').trim().replace(/^act_/i, '');
      if (!conta.id_externo) {
        await registrar(conta, 'ignorada', 'sem identificador');
        continue;
      }
      if (!/^\d{5,20}$/.test(idConta)) {
        await registrar(conta, 'falha', 'identificador inválido');
        continue;
      }
      const token = env.META_ADS_TOKEN;
      if (typeof token !== 'string' || token === '') {
        await registrar(conta, 'ignorada', 'sem token');
        continue;
      }

      const brutas = await lerPaginas(fetchFn, token, urlInsights(idConta, desde, hoje), idConta);
      // Valor sem moeda confirmada em reais não é gravado como se fosse real: a coleta da conta inteira falha.
      if (brutas.some((l) => l?.account_currency !== MOEDA)) throw new Erro('moeda_nao_brl');

      const metricas = await metricasDoContrato(DB, conta.id);
      const linhas = brutas.map((l) => normalizarLinha(l, metricas.get(String(l?.campaign_id))));
      const motivo = await gravarLinhas(DB, conta, linhas, quando, desde, hoje);
      resumo.push({ integracaoId: conta.id, resultado: 'ok', motivo });
    } catch (e) {
      // Só o código curto entra no registro; a mensagem do erro pode ter detalhe de rede ou do banco.
      const codigo = e instanceof Erro ? e.codigo : 'erro_interno';
      try {
        await registrar(conta, 'falha', codigo);
      } catch {
        resumo.push({ integracaoId: conta.id, resultado: 'falha', motivo: codigo });
      }
    }
  }
  return { quando, janela: { desde, ate: hoje }, contas: resumo };
}
