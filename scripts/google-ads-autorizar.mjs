// Autoriza o app de controle a LER o Google Ads e guarda as credenciais como segredos do Worker.
// Uso (na pasta do projeto): node scripts/google-ads-autorizar.mjs "<caminho do client_secret.json>"
//
// O que faz, em ordem:
//  1. Lê o id e a chave do cliente OAuth do arquivo informado (nada disso é impresso).
//  2. Abre o navegador na tela de autorização do Google, com o escopo adwords e a dica de login dados@brafflextech.com.br.
//  3. Recebe a resposta numa porta local temporária (127.0.0.1), confere o "state" e troca o código pelo token de renovação.
//  4. Guarda GOOGLE_ADS_CLIENT_ID, GOOGLE_ADS_CLIENT_SECRET e GOOGLE_ADS_REFRESH_TOKEN no Cloudflare (wrangler secret put).
// Nenhum valor secreto é impresso na tela nem gravado em arquivo.
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { randomBytes, createHash } from 'node:crypto';
import { spawn } from 'node:child_process';

const ESCOPO = 'https://www.googleapis.com/auth/adwords';
const CONTA_ESPERADA = 'dados@brafflextech.com.br';
const LIMITE_ESPERA_MS = 5 * 60 * 1000;

const caminho = process.argv[2];
if (!caminho) {
  console.error('Informe o caminho do arquivo client_secret.json.');
  process.exit(1);
}

let cliente;
try {
  cliente = JSON.parse(readFileSync(caminho, 'utf8')).installed;
} catch {
  console.error('Não consegui ler o arquivo. Confira o caminho e se ele é o JSON do cliente "App para computador".');
  process.exit(1);
}
const { client_id: clientId, client_secret: clientSecret, auth_uri: authUri, token_uri: tokenUri } = cliente ?? {};
if (!clientId || !clientSecret || !authUri || !tokenUri) {
  console.error('O arquivo não tem a estrutura esperada (chave "installed" com client_id e client_secret).');
  process.exit(1);
}

const b64 = (buf) => buf.toString('base64url');
const verificador = b64(randomBytes(32));
const desafio = b64(createHash('sha256').update(verificador).digest());
const estado = b64(randomBytes(16));

// Porta local livre; o Google aceita qualquer porta no endereço de retorno 127.0.0.1 para cliente de computador.
const servidor = createServer();
await new Promise((ok) => servidor.listen(0, '127.0.0.1', ok));
const retorno = `http://127.0.0.1:${servidor.address().port}`;

const url = new URL(authUri);
url.search = new URLSearchParams({
  client_id: clientId,
  redirect_uri: retorno,
  response_type: 'code',
  scope: ESCOPO,
  access_type: 'offline',
  prompt: 'consent',
  login_hint: CONTA_ESPERADA,
  state: estado,
  code_challenge: desafio,
  code_challenge_method: 'S256',
}).toString();

const codigo = new Promise((ok, falha) => {
  const prazo = setTimeout(() => falha(new Error('Tempo esgotado: a autorização não voltou em 5 minutos.')), LIMITE_ESPERA_MS);
  servidor.on('request', (req, res) => {
    const p = new URL(req.url, retorno).searchParams;
    if (!p.has('code') && !p.has('error')) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end('<p>Pode fechar esta aba e voltar ao terminal.</p>');
    clearTimeout(prazo);
    if (p.get('error')) return falha(new Error(`O Google recusou a autorização: ${p.get('error')}`));
    if (p.get('state') !== estado) return falha(new Error('Resposta com "state" diferente do enviado. Abortei por segurança.'));
    ok(p.get('code'));
  });
});

console.log(`Abrindo o navegador. Entre com a conta ${CONTA_ESPERADA} e aceite o acesso.`);
spawn('rundll32', ['url.dll,FileProtocolHandler', url.toString()], { stdio: 'ignore', detached: true }).unref();

let codigoRecebido;
try {
  codigoRecebido = await codigo;
} catch (e) {
  console.error(e.message);
  servidor.close();
  process.exit(1);
}
servidor.close();

const resposta = await fetch(tokenUri, {
  method: 'POST',
  headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams({
    code: codigoRecebido,
    client_id: clientId,
    client_secret: clientSecret,
    redirect_uri: retorno,
    grant_type: 'authorization_code',
    code_verifier: verificador,
  }),
});
const corpo = await resposta.json().catch(() => ({}));
if (!resposta.ok || !corpo.refresh_token) {
  console.error(`Não consegui o token de renovação (${corpo.error ?? resposta.status}). Nada foi guardado.`);
  process.exit(1);
}
if (!String(corpo.scope ?? '').includes(ESCOPO)) {
  console.error('O acesso concedido não inclui o escopo do Google Ads. Nada foi guardado.');
  process.exit(1);
}

// O valor segue por stdin: não aparece na tela nem na lista de processos.
const guardar = (nome, valor) =>
  new Promise((ok, falha) => {
    const filho = spawn(`npx wrangler secret put ${nome}`, { shell: true, stdio: ['pipe', 'inherit', 'inherit'] });
    filho.on('exit', (c) => (c === 0 ? ok() : falha(new Error(`Falha ao guardar ${nome} (código ${c}).`))));
    filho.stdin.end(valor);
  });

try {
  await guardar('GOOGLE_ADS_CLIENT_ID', clientId);
  await guardar('GOOGLE_ADS_CLIENT_SECRET', clientSecret);
  await guardar('GOOGLE_ADS_REFRESH_TOKEN', corpo.refresh_token);
} catch (e) {
  console.error(e.message);
  process.exit(1);
}
console.log('Pronto: os três segredos do Google Ads estão no Cloudflare. Nenhum valor foi mostrado.');
