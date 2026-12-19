import { env } from 'cloudflare:test';
import { it, expect, beforeAll } from 'vitest';
import { criarApp } from '../worker/index.js';
import { cenarioToken } from './ajuda-token.js';

let app;
const LOCAL = 'http://127.0.0.1/api/eu';
const PROD = 'https://brafflex-controle.rodrigo-guarinobackup.workers.dev/api/eu';
const chamar = (url, extra = {}) => app.request(url, {}, { ...env, ...extra });

beforeAll(async () => {
  const c = await cenarioToken();
  app = criarApp({ jwks: c.jwks });
});

it('DEV_SEM_ACESSO=1 em 127.0.0.1 → 200 como dev@local.test', async () => {
  const r = await chamar(LOCAL, { DEV_SEM_ACESSO: '1' });
  expect(r.status).toBe(200);
  expect((await r.json()).email).toBe('dev@local.test');
});

it('DEV_SEM_ACESSO=1 em localhost também vale', async () => {
  const r = await chamar('http://localhost:5173/api/eu', { DEV_SEM_ACESSO: '1' });
  expect(r.status).toBe(200);
});

it('com a variável, mas no endereço de produção → 401', async () => {
  expect((await chamar(PROD, { DEV_SEM_ACESSO: '1' })).status).toBe(401);
});

it('host que só começa com 127.0.0.1 não passa', async () => {
  expect((await chamar('http://127.0.0.1.evil.test/api/eu', { DEV_SEM_ACESSO: '1' })).status).toBe(401);
});

it('em 127.0.0.1 mas sem a variável → 401', async () => {
  expect((await chamar(LOCAL)).status).toBe(401);
});

it('variável com valor diferente de "1" → 401', async () => {
  for (const v of ['0', 'true', 'sim', '', ' 1', '11']) {
    expect((await chamar(LOCAL, { DEV_SEM_ACESSO: v })).status, `valor "${v}"`).toBe(401);
  }
});
