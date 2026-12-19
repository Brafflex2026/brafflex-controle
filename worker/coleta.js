// Coleta diária de anúncios de todas as plataformas (Meta e Google), só leitura. É o que o Cron e o botão
// "Coletar agora" chamam. As plataformas são independentes: a falha de uma (inclusive de credencial) não impede a outra.
import { coletarMeta } from './coleta-meta.js';
import { coletarGoogle } from './coleta-google.js';
import { janelaDe } from './coleta-comum.js';
import { avaliarAlertas } from './alertas.js';

export async function coletarTudo(env, { fetchMeta, fetchGoogle, agora = new Date() } = {}) {
  const quando = agora.toISOString();
  const { desde, hoje } = janelaDe(agora);
  const contas = [];
  const etapas = [
    ['Meta', () => coletarMeta(env, { fetchFn: fetchMeta, agora })],
    ['Google', () => coletarGoogle(env, { fetchFn: fetchGoogle, agora })],
  ];
  for (const [plataforma, rodar] of etapas) {
    try {
      const r = await rodar();
      contas.push(...r.contas.map((c) => ({ ...c, plataforma })));
    } catch (e) {
      // Falha geral de uma plataforma (ex.: banco): registra só o tipo do erro e segue com a outra.
      console.error(`coleta ${plataforma} falhou`, e?.name ?? 'Erro');
    }
  }
  // Alertas avaliados depois de cada coleta, mesmo parcial. Falha aqui não derruba a coleta já gravada.
  let alertas = null;
  try {
    alertas = await avaliarAlertas(env.DB, { agora });
  } catch (e) {
    console.error('avaliação de alertas falhou', e?.name ?? 'Erro');
  }
  return { quando, janela: { desde, ate: hoje }, contas, alertas };
}
