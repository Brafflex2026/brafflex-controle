import { Hono } from 'hono';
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
import { decisoes } from './rotas/decisoes.js';
import { leads } from './rotas/leads.js';
import { leadsImportacao } from './rotas/leads-importacao.js';
import { aplicarRetencao } from './retencao.js';

export function criarApp(opcoes = {}) {
  const app = new Hono();

  // Erro inesperado: registra só o tipo (a mensagem de banco pode trazer o texto que a pessoa enviou) e responde genérico.
  app.onError((e, c) => {
    console.error('erro interno', e?.name ?? 'Erro');
    return c.json({ erro: 'erro interno; tente de novo' }, 500);
  });

  // Pública de propósito: só diz que o servidor está de pé, sem dado nenhum.
  app.get('/api/saude', (c) => c.json({ ok: true }));

  // Tudo o mais em /api exige o login do Access.
  app.use('/api/*', exigirAcesso(opcoes));
  app.route('/api', eu);
  app.route('/api', clientes);
  app.route('/api', contratos);
  app.route('/api', briefings);
  app.route('/api', integracoes);
  app.route('/api', auditoria);
  app.route('/api', trilha);
  app.route('/api', demandas);
  app.route('/api', indicadores);
  app.route('/api', decisoes);
  app.route('/api', leads);
  app.route('/api', leadsImportacao);

  return app;
}

const app = criarApp();

export default {
  fetch: (...args) => app.fetch(...args),
  // Cron mensal (wrangler.jsonc): apaga o contato de lead perdido há mais de 12 meses.
  async scheduled(evento, env, ctx) {
    ctx.waitUntil(aplicarRetencao(env.DB, { agora: new Date(evento.scheduledTime) }));
  },
};
