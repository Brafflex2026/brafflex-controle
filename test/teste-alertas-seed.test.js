import { env } from 'cloudflare:test';
import { it, expect } from 'vitest';
import sql from '../scripts/teste-alertas.sql?raw';
import { coletarTudo } from '../worker/coleta.js';

const AGORA = new Date('2026-12-19T15:00:00Z'); // 12:00 em Brasília; janela 2026-12-13 a 2026-12-19
const q = async (s, ...b) => (await env.DB.prepare(s).bind(...b).all()).results;
const proibido = () => {
  throw new Error('a coleta não pode chamar a rede com a conta de teste');
};

// O wrangler executa o arquivo comando a comando: aqui fazemos o mesmo (sem comentários, separando em ";" no fim de linha).
const comandos = () => sql.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n').split(/;\s*\n/).map((s) => s.trim()).filter(Boolean);
const rodarArquivo = async () => {
  for (const c of comandos()) await env.DB.prepare(c).run();
};
const contagem = async () => ({
  cliente: (await q("SELECT COUNT(*) n FROM cliente WHERE nome LIKE 'TESTE-%'"))[0].n,
  contrato: (await q("SELECT COUNT(*) n FROM contrato WHERE marca LIKE 'TESTE-%'"))[0].n,
  integracao: (await q("SELECT COUNT(*) n FROM integracao WHERE id_externo = 'act_TESTE0001'"))[0].n,
  parametros: (await q("SELECT COUNT(*) n FROM parametro_autonomia WHERE aprovado_por = 'TESTE-Seed'"))[0].n,
  metricas: (await q("SELECT COUNT(*) n FROM metrica_anuncio_dia WHERE campanha_nome LIKE 'TESTE-%'"))[0].n,
  auditoria: (await q("SELECT COUNT(*) n FROM auditoria_app WHERE usuario = 'seed:teste-alertas'"))[0].n,
});

it('o arquivo roda duas vezes sem mudar nada e a coleta ignora a conta fictícia', async () => {
  await rodarArquivo();
  const primeira = await contagem();
  expect(primeira).toEqual({ cliente: 1, contrato: 1, integracao: 1, parametros: 3, metricas: 15, auditoria: 6 });
  await rodarArquivo();
  expect(await contagem()).toEqual(primeira);
});

it('"Coletar agora" ignora a conta, preserva as métricas e abre exatamente 3 alertas, um de cada tipo', async () => {
  const antes = await q("SELECT * FROM metrica_anuncio_dia WHERE campanha_nome LIKE 'TESTE-%' ORDER BY campanha_id, dia");
  const r = await coletarTudo({ ...env, META_ADS_TOKEN: 'token-falso-de-teste' }, { fetchMeta: proibido, fetchGoogle: proibido, agora: AGORA });
  const conta = r.contas.find((c) => c.integracaoId === 'teste-alertas-integracao');
  expect(conta).toMatchObject({ plataforma: 'Meta', resultado: 'ignorada', motivo: 'integração não verificada' });
  expect(await q("SELECT * FROM metrica_anuncio_dia WHERE campanha_nome LIKE 'TESTE-%' ORDER BY campanha_id, dia")).toEqual(antes);
  expect(r.alertas).toMatchObject({ criados: 3 });

  const abertos = await q("SELECT tipo, campanha_id, campanha_nome, valor_centavos, limite_centavos, janela_de, janela_ate FROM alerta WHERE contrato_id = 'teste-alertas-contrato' AND resolvido_em IS NULL ORDER BY campanha_id");
  expect(abertos).toEqual([
    { tipo: 'gasto_acima_previsto', campanha_id: '990000000001', campanha_nome: 'TESTE-Campanha gasto alto', valor_centavos: 210000, limite_centavos: 150000, janela_de: '2026-12-13', janela_ate: '2026-12-19' },
    { tipo: 'gasto_sem_resultado', campanha_id: '990000000002', campanha_nome: 'TESTE-Campanha sem resultado', valor_centavos: 55000, limite_centavos: 20000, janela_de: '2026-12-13', janela_ate: '2026-12-19' },
    { tipo: 'custo_acima_maximo', campanha_id: '990000000003', campanha_nome: 'TESTE-Campanha custo alto', valor_centavos: 12000, limite_centavos: 5000, janela_de: '2026-12-13', janela_ate: '2026-12-19' },
  ]);
});

it('os alertas ainda disparam no último dia previsto (23/12) e só sobra o de custo em 24/12', async () => {
  const ultimo = await coletarTudo(env, { fetchMeta: proibido, fetchGoogle: proibido, agora: new Date('2026-12-23T15:00:00Z') });
  expect(ultimo.alertas).toMatchObject({ criados: 0, atualizados: 3 });
  const depois = await coletarTudo(env, { fetchMeta: proibido, fetchGoogle: proibido, agora: new Date('2026-12-24T15:00:00Z') });
  expect(depois.alertas).toMatchObject({ criados: 0, atualizados: 1 }); // só o de custo (campanha C) ainda passa do limite
});
