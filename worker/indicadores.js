// Indicadores da agência, calculados só dos eventos da trilha (trilha_evento). Nada é digitado à mão.
// Regras espelham o trilha.py: devolução conta até o limite de 2; a 3ª necessidade de correção vira escalação.
const LIMITE_DEVOLUCOES = 2;

const lerJson = (t) => {
  try {
    return JSON.parse(t) ?? {};
  } catch {
    return {};
  }
};

// ts da trilha: 'AAAA-MM-DDTHH:MM:SS' (hora de Brasília, sem fuso). Só a diferença importa.
const ms = (ts) => Date.parse(`${ts}Z`);
const dia = (ts) => ts.slice(0, 10);

// Percorre a trilha de UMA demanda e devolve os fatos datados (cada um com o ts do evento).
export function analisarTrilha(eventos) {
  const f = { abertaEm: null, aprovadaEm: null, concluidaEm: null, canceladaEm: null, devolucoes: [], escalacoes: [], portao1: [] };
  let contador = 0;
  const devolver = (ts) => {
    if (contador >= LIMITE_DEVOLUCOES) f.escalacoes.push(ts);
    else {
      contador += 1;
      f.devolucoes.push(ts);
    }
  };
  for (const ev of eventos) {
    const d = typeof ev.dados === 'string' ? lerJson(ev.dados) : ev.dados ?? {};
    switch (ev.cmd) {
      case 'abrir':
        f.abertaEm ??= ev.ts;
        break;
      case 'conferencia-mecanica':
        if (d.resultado === 'reprovado') devolver(ev.ts);
        break;
      case 'pre-avaliacao':
        if (d.resultado === 'devolve') devolver(ev.ts);
        else if (d.resultado !== 'segue') f.escalacoes.push(ev.ts);
        break;
      case 'revisor':
        f.portao1.push({ ts: ev.ts, aprovado: d.resultado === 'APROVADO' });
        if (d.resultado === 'CORREÇÃO NECESSÁRIA' || d.resultado === 'BLOQUEADO') devolver(ev.ts);
        else if (d.resultado !== 'APROVADO') f.escalacoes.push(ev.ts);
        break;
      case 'humano':
        if (d.aprovado === false) devolver(ev.ts);
        break;
      case 'cliente':
        if (d.aprovado === false) devolver(ev.ts);
        else if (d.aprovado === true) f.aprovadaEm ??= ev.ts;
        break;
      case 'cobranca':
        devolver(ev.ts);
        break;
      case 'escalar':
        f.escalacoes.push(ev.ts);
        break;
      case 'decisao':
        if (d.acao === 'cancelar') f.canceladaEm ??= ev.ts;
        else if (d.acao !== 'excecao') contador = 0;
        break;
      case 'portao-zero-decisao':
        if (d.aprovado === false) f.canceladaEm ??= ev.ts;
        break;
      case 'cancelar':
        f.canceladaEm ??= ev.ts;
        break;
      case 'avaliar':
        f.concluidaEm ??= ev.ts;
        break;
      default:
    }
  }
  return f;
}

const dentro = (ts, de, ate) => ts != null && dia(ts) >= de && dia(ts) <= ate;
const arred = (x) => Math.round(x * 10) / 10;

function mediana(v) {
  const o = [...v].sort((a, b) => a - b);
  const m = Math.floor(o.length / 2);
  return o.length % 2 ? o[m] : (o[m - 1] + o[m]) / 2;
}

// Resumo de um conjunto de demandas já analisadas, para um período [de, ate] (datas AAAA-MM-DD, inclusivas).
export function resumir(lista, de, ate) {
  const noPeriodo = lista.filter((x) => x.eventosNoPeriodo > 0);
  const horas = lista
    .filter((x) => dentro(x.fatos.aprovadaEm, de, ate) && x.fatos.abertaEm)
    .map((x) => (ms(x.fatos.aprovadaEm) - ms(x.fatos.abertaEm)) / 3_600_000);
  const p1 = lista.flatMap((x) => x.fatos.portao1).filter((p) => dentro(p.ts, de, ate));
  const reprovadas = p1.filter((p) => !p.aprovado).length;
  const devolucoes = lista.reduce((s, x) => s + x.fatos.devolucoes.filter((t) => dentro(t, de, ate)).length, 0);
  return {
    demandasNoPeriodo: noPeriodo.length,
    abertas: lista.filter((x) => dentro(x.fatos.abertaEm, de, ate)).length,
    concluidas: lista.filter((x) => dentro(x.fatos.concluidaEm, de, ate)).length,
    canceladas: lista.filter((x) => dentro(x.fatos.canceladaEm, de, ate)).length,
    aprovadas: horas.length,
    tempoAprovacaoHoras: horas.length ? { n: horas.length, media: arred(horas.reduce((a, b) => a + b, 0) / horas.length), mediana: arred(mediana(horas)) } : { n: 0, media: null, mediana: null },
    devolucoes,
    devolucoesPorDemanda: noPeriodo.length ? arred(devolucoes / noPeriodo.length) : null,
    portao1: { avaliacoes: p1.length, reprovacoes: reprovadas, taxaReprovacao: p1.length ? arred((reprovadas / p1.length) * 100) : null },
    escalacoes: lista.reduce((s, x) => s + x.fatos.escalacoes.filter((t) => dentro(t, de, ate)).length, 0),
  };
}

export { dentro };
