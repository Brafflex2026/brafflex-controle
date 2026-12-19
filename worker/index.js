import { Hono } from 'hono';
import { secureHeaders } from 'hono/secure-headers';
import { bodyLimit } from 'hono/body-limit';
import { exigirAcesso } from './acesso.js';
import { eu } from './rotas/eu.js';
import { clientes } from './rotas/clientes.js';
import { contratos } from './rotas/contratos.js';
import { briefings } from './rotas/briefings.js';
import { integracoes } from './rotas/integracoes.js';
import { auditoria } from './rotas/auditoria.js';
import { trilha } from './rotas/trilha.js';
import { demandas } from './rotas/demandas.js';
import { indicadores } from './rotas/indicadores.js';
import { alertas } from './rotas/alertas.js';
import { decisoes } from './rotas/decisoes.js';
import { leads } from './rotas/leads.js';
import { leadsImportacao } from './rotas/leads-importacao.js';
import { anuncios } from './rotas/anuncios.js';
import { aplicarRetencao } from './retencao.js';
import { coletarTudo } from './coleta.js';
import { CRON_DIARIO } from './coleta-meta.js';

export function criarApp(opcoes = {}) {
  const app = new Hono();

  // Erro inesperado: registra só o tipo (a mensagem de banco pode trazer o texto que a pessoa enviou) e responde genérico.
  app.onError((e, c) => {
    console.error('erro interno', e?.name ?? 'Erro');
    return c.json({ erro: 'erro interno; tente de novo' }, 500);
  });

  // Cabeçalhos de segurança em toda resposta da API (inclusive 401 e /api/saude): a API só devolve JSON,
  // então nada pode ser embutido em quadro, adivinhado como outro tipo ou guardado em cache.
  app.use('/api/*', secureHeaders({ xFrameOptions: 'DENY', referrerPolicy: 'strict-origin-when-cross-origin', contentSecurityPolicy: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] } }));
  app.use('/api/*', async (c, next) => {
    await next();
    c.res.headers.set('Cache-Control', 'no-store');
  });
  // Limite geral de corpo (1 MB), antes do login e de qualquer leitura; vale também sem Content-Length (corpo em pedaços).
  // As rotas mantêm os limites próprios por campo (a trilha tem o dela, 1 MB, em trilha.js).
  app.use('/api/*', bodyLimit({ maxSize: 1024 * 1024, onError: (c) => c.json({ erro: 'envio grande demais (limite de 1 MB)' }, 413) }));

  // Pública de propósito: só diz que o servidor está de pé, sem dado nenhum.
  app.get('/api/saude', (c) => c.json({ ok: true }));

  // Tudo o mais em /api exige o login do Access.
  app.use('/api/*', exigirAcesso(opcoes));
  // Só os testes informam `fetchMeta` e `fetchGoogle` (respostas gravadas); em produção a coleta usa o fetch do Worker.
  app.use('/api/*', async (c, next) => {
    if (opcoes.fetchMeta) c.set('fetchMeta', opcoes.fetchMeta);
    if (opcoes.fetchGoogle) c.set('fetchGoogle', opcoes.fetchGoogle);
    if (opcoes.agora) c.set('agora', opcoes.agora); // relógio dos testes; em produção vale a hora do Worker
    await next();
  });
  app.route('/api', eu);
  app.route('/api', clientes);
  app.route('/api', contratos);
  app.route('/api', briefings);
  app.route('/api', integracoes);
  app.route('/api', auditoria);
  app.route('/api', trilha);
  app.route('/api', demandas);
  app.route('/api', indicadores);
  app.route('/api', alertas);
  app.route('/api', decisoes);
  app.route('/api', leads);
  app.route('/api', leadsImportacao);
  app.route('/api', anuncios);

  return app;
}

const app = criarApp();

export default {
  fetch: (...args) => app.fetch(...args),
  // Dois Crons (wrangler.jsonc): o diário (04h de Brasília) coleta as métricas de anúncios (Meta e Google), só leitura;
  // o mensal apaga o contato de lead perdido há mais de 12 meses.
  async scheduled(evento, env, ctx) {
    if (evento.cron === CRON_DIARIO) {
      ctx.waitUntil(
        coletarTudo(env, { agora: new Date(evento.scheduledTime) }).catch((e) => {
          console.error('coleta de anúncios falhou', e?.name ?? 'Erro');
        }),
      );
      return;
    }
    ctx.waitUntil(aplicarRetencao(env.DB, { agora: new Date(evento.scheduledTime) }));
  },
};
