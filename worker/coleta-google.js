// Coleta diária das métricas de anúncios do Google Ads. SÓ LEITURA: as duas únicas chamadas de rede deste arquivo são
//   1) POST https://oauth2.googleapis.com/token (troca do refresh token por um access token, uma vez por coleta) e
//   2) POST https://googleads.googleapis.com/<versão>/customers/<id>/googleAds:searchStream (consulta GAQL, só SELECT).
// O POST do item 2 é o formato de leitura da API (a consulta vai no corpo); nada aqui cria, altera ou apaga coisa alguma
// no Google Ads. Credenciais: segredos do Worker GOOGLE_ADS_CLIENT_ID, GOOGLE_ADS_CLIENT_SECRET e GOOGLE_ADS_REFRESH_TOKEN;
// o ID de login da conta de administrador (MCC) é variável simples (GOOGLE_ADS_LOGIN_CUSTOMER_ID) em wrangler.jsonc.
// Nenhum valor secreto é gravado, escrito em log ou devolvido. Dados guardados: agregados por campanha e dia.
import { DIA, Erro, janelaDe, carregarContas, motivoIgnorada, gravarLinhas, criarRegistrador } from './coleta-comum.js';

const HOST = 'googleads.googleapis.com';
const VERSAO = 'v26';
const URL_TOKEN = 'https://oauth2.googleapis.com/token';
const MOEDA = 'BRL';
const TIPO_RESULTADO = 'conversões';
const TEMPO_LIMITE_MS = 20_000;

const GAQL = (desde, ate) =>
  'SELECT campaign.id, campaign.name, segments.date, metrics.cost_micros, metrics.impressions, metrics.clicks, metrics.conversions, customer.currency_code ' +
  `FROM campaign WHERE segments.date BETWEEN '${desde}' AND '${ate}'`;

// Texto/número inteiro não negativo (o Google manda inteiros grandes como string) → Number. Ausente = 0.
function inteiro(v) {
  if (v === undefined || v === null) return 0;
  const t = typeof v === 'number' ? String(v) : v;
  if (typeof t !== 'string' || !/^\d{1,15}$/.test(t)) throw new Erro('json_invalido');
  return Number(t);
}

// micros (1 real = 1.000.000) → centavos, em inteiros (BigInt, sem float), arredondando meio para cima.
export function microsParaCentavos(v) {
  if (v === undefined || v === null) return 0;
  const t = typeof v === 'number' && Number.isSafeInteger(v) ? String(v) : v;
  if (typeof t !== 'string' || !/^\d{1,18}$/.test(t)) throw new Erro('json_invalido');
  return Number((BigInt(t) + 5000n) / 10000n);
}

// Conversões podem ser fracionadas (1.5): o resultado do app é inteiro, arredondado.
function conversoes(v) {
  if (v === undefined || v === null) return 0;
  const n = typeof v === 'string' && /^\d{1,15}(\.\d+)?$/.test(v) ? Number(v) : v;
  if (typeof n !== 'number' || !Number.isFinite(n) || n < 0 || n > 1e15) throw new Erro('json_invalido');
  return Math.round(n);
}

// Transforma uma linha do searchStream numa linha do banco.
export function normalizarLinha(l) {
  if (!l || typeof l !== 'object') throw new Erro('json_invalido');
  const campanhaId = String(l.campaign?.id ?? '');
  const dia = l.segments?.date;
  if (!/^\d{1,30}$/.test(campanhaId) || typeof dia !== 'string' || !DIA.test(dia)) throw new Erro('json_invalido');
  const gasto = microsParaCentavos(l.metrics?.costMicros);
  const resultados = conversoes(l.metrics?.conversions);
  return {
    dia,
    campanhaId,
    campanhaNome: typeof l.campaign?.name === 'string' ? l.campaign.name.slice(0, 200) : null,
    moeda: MOEDA, // a coleta só chega aqui depois de conferir que a conta é em reais
    gastoCentavos: gasto,
    impressoes: inteiro(l.metrics?.impressions),
    cliques: inteiro(l.metrics?.clicks),
    resultados,
    tipoResultado: TIPO_RESULTADO,
    custoPorResultadoCentavos: resultados > 0 ? Math.round(gasto / resultados) : null,
  };
}

// Do corpo de erro só sai o status em maiúsculas da API (ex.: PERMISSION_DENIED), nunca a mensagem.
async function statusDoErro(resposta) {
  const corpo = await resposta.json().catch(() => null);
  const erro = Array.isArray(corpo) ? corpo[0]?.error : corpo?.error;
  return typeof erro?.status === 'string' && /^[A-Z_]{3,40}$/.test(erro.status) ? `_${erro.status}` : '';
}

// Troca o refresh token por um access token. invalid_grant = token expirado ou revogado.
async function trocarToken(fetchFn, cred) {
  let resposta;
  try {
    resposta = await fetchFn(URL_TOKEN, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: new URLSearchParams({ grant_type: 'refresh_token', client_id: cred.clientId, client_secret: cred.clientSecret, refresh_token: cred.refreshToken }).toString(),
      redirect: 'manual', // o Workers não implementa 'error': com 'manual' o 3xx volta como está e é tratado como falha abaixo
      signal: AbortSignal.timeout(TEMPO_LIMITE_MS),
    });
  } catch {
    throw new Erro('google_token_rede');
  }
  if (resposta.status >= 300 && resposta.status < 400) throw new Erro('google_token_redirecionamento');
  if (!resposta.ok) {
    const corpo = await resposta.json().catch(() => null);
    if (corpo?.error === 'invalid_grant') throw new Erro('google_token_invalido');
    throw new Erro(`google_token_http_${resposta.status}`);
  }
  const corpo = await resposta.json().catch(() => null);
  if (typeof corpo?.access_token !== 'string' || corpo.access_token === '') throw new Erro('google_token_resposta');
  return corpo.access_token;
}

// Uma consulta searchStream de uma conta. Devolve as linhas de todos os lotes da resposta.
async function consultar(fetchFn, accessToken, loginCustomerId, idConta, desde, ate) {
  let resposta;
  try {
    resposta = await fetchFn(`https://${HOST}/${VERSAO}/customers/${idConta}/googleAds:searchStream`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${accessToken}`, 'login-customer-id': loginCustomerId, accept: 'application/json' },
      body: JSON.stringify({ query: GAQL(desde, ate) }),
      redirect: 'manual',
      signal: AbortSignal.timeout(TEMPO_LIMITE_MS),
    });
  } catch {
    throw new Erro('rede');
  }
  if (resposta.status >= 300 && resposta.status < 400) throw new Erro('redirecionamento');
  if (!resposta.ok) throw new Erro(`http_${resposta.status}${await statusDoErro(resposta)}`);
  let corpo;
  try {
    corpo = await resposta.json();
  } catch {
    throw new Erro('json_invalido');
  }
  if (!Array.isArray(corpo)) throw new Erro('json_invalido');
  const linhas = [];
  for (const lote of corpo) {
    if (!lote || typeof lote !== 'object' || (lote.results !== undefined && !Array.isArray(lote.results))) throw new Erro('json_invalido');
    linhas.push(...(lote.results ?? []));
  }
  return linhas;
}

// Coleta todas as contas Google cadastradas (integração 'conta Google'). Cada conta é independente: o que falha numa
// não afeta as outras, e quando uma conta falha nada dela é gravado (os dados anteriores permanecem).
// Devolve um resumo por conta, sem nenhum segredo.
export async function coletarGoogle(env, { fetchFn = (...a) => fetch(...a), agora = new Date() } = {}) {
  const DB = env.DB;
  const quando = agora.toISOString();
  const { desde, hoje } = janelaDe(agora);
  const contas = await carregarContas(DB, 'conta Google');

  const resumo = [];
  const registrar = criarRegistrador(DB, quando, resumo);
  const cred = { clientId: env.GOOGLE_ADS_CLIENT_ID, clientSecret: env.GOOGLE_ADS_CLIENT_SECRET, refreshToken: env.GOOGLE_ADS_REFRESH_TOKEN };
  const temCredencial = [cred.clientId, cred.clientSecret, cred.refreshToken].every((v) => typeof v === 'string' && v !== '');
  const login = String(env.GOOGLE_ADS_LOGIN_CUSTOMER_ID ?? '').replace(/-/g, '').trim();

  // O access token é trocado só na primeira conta que precisa e reaproveitado nas demais (uma troca por coleta).
  // Se a troca falha, a falha vale para todas as contas que seriam coletadas, sem tentar de novo.
  let tokenPromessa = null;
  const obterToken = () => (tokenPromessa ??= trocarToken(fetchFn, cred));

  for (const conta of contas) {
    try {
      const ignorada = motivoIgnorada(conta);
      if (ignorada) {
        await registrar(conta, 'ignorada', ignorada);
        continue;
      }
      if (!conta.id_externo) {
        await registrar(conta, 'ignorada', 'sem identificador');
        continue;
      }
      const idConta = String(conta.id_externo).trim().replace(/-/g, '');
      if (!/^\d{10}$/.test(idConta)) {
        await registrar(conta, 'falha', 'identificador inválido');
        continue;
      }
      if (!temCredencial) {
        await registrar(conta, 'ignorada', 'sem credencial');
        continue;
      }
      if (!/^\d{10}$/.test(login)) {
        await registrar(conta, 'falha', 'conta de administrador inválida');
        continue;
      }

      const accessToken = await obterToken();
      const brutas = await consultar(fetchFn, accessToken, login, idConta, desde, hoje);
      // Valor sem moeda confirmada em reais não é gravado como se fosse real: a coleta da conta inteira falha.
      if (brutas.some((l) => l?.customer?.currencyCode !== MOEDA)) throw new Erro('moeda_nao_brl');

      const linhas = brutas.map(normalizarLinha);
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
