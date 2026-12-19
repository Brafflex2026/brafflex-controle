import { useCallback, useEffect, useState } from 'react';
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ResourceState } from '@/components/resource-state';
import { CampoFiltro, FILTROS } from '@/components/campo-filtro';
import { api } from '@/api';
import { plural } from '@/lib/plural';

const num = (v, sufixo = '') => (v === null || v === undefined ? '—' : `${String(v).replace('.', ',')}${sufixo}`);
const dia = (iso) => (iso ? new Date(`${iso.slice(0, 10)}T12:00:00`).toLocaleDateString('pt-BR') : '—');
const horas = (h) => (h === null || h === undefined ? '—' : h >= 48 ? `${num(Math.round((h / 24) * 10) / 10)} dias` : `${num(h)} h`);

function Numero({ rotulo, valor, nota }) {
  return (
    <div className="rounded-lg border p-3">
      <dt className="text-xs text-muted-foreground">{rotulo}</dt>
      <dd className="text-2xl font-semibold">{valor}</dd>
      {nota && <p className="text-xs text-muted-foreground">{nota}</p>}
    </div>
  );
}

function Resumo({ r }) {
  return (
    <dl className="grid grid-cols-2 gap-3 md:grid-cols-4">
      <Numero rotulo="Demandas abertas" valor={r.abertas} nota="criadas no período" />
      <Numero rotulo="Demandas concluídas" valor={r.concluidas} nota={plural(r.canceladas, 'cancelada', 'canceladas')} />
      <Numero rotulo="Tempo até aprovação" valor={horas(r.tempoAprovacaoHoras.mediana)} nota={`mediana de ${plural(r.tempoAprovacaoHoras.n, 'aprovada', 'aprovadas')}; média ${horas(r.tempoAprovacaoHoras.media)}`} />
      <Numero rotulo="Devoluções por demanda" valor={num(r.devolucoesPorDemanda)} nota={`${plural(r.devolucoes, 'devolução', 'devoluções')} em ${plural(r.demandasNoPeriodo, 'demanda', 'demandas')}`} />
      <Numero rotulo="Reprovação no portão 1" valor={num(r.portao1.taxaReprovacao, '%')} nota={`${r.portao1.reprovacoes} de ${r.portao1.avaliacoes} avaliações do REVISOR`} />
      <Numero rotulo="Escalações" valor={r.escalacoes} nota="chamadas ao Rodrigo" />
    </dl>
  );
}

export function Desempenho() {
  const [f, setF] = useState({ de: '', ate: '', cliente: '' });
  const [dados, setDados] = useState(null);
  const [estado, setEstado] = useState('carregando');

  const carregar = useCallback(async (filtros) => {
    setEstado('carregando');
    try {
      setDados(await api.indicadores(filtros));
      setEstado('pronto');
    } catch (e) {
      setDados({ erroFiltro: e.status === 422 ? e.message : null });
      setEstado(e.status === 422 ? 'filtro' : 'erro');
    }
  }, []);

  useEffect(() => {
    carregar({});
  }, [carregar]);

  const mudar = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.value }));
  const aplicar = (e) => {
    e.preventDefault();
    carregar(f);
  };

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-xl font-semibold">Desempenho da agência</h1>
        <p className="text-sm text-muted-foreground">Números calculados da trilha de cada demanda. Sem período, mostra os últimos 30 dias.</p>
      </div>
      <form onSubmit={aplicar} className={FILTROS}>
        <CampoFiltro id="des-de" rotulo="De">
          <Input id="des-de" type="date" value={f.de} onChange={mudar('de')} className="sm:w-40" />
        </CampoFiltro>
        <CampoFiltro id="des-ate" rotulo="Até">
          <Input id="des-ate" type="date" value={f.ate} onChange={mudar('ate')} className="sm:w-40" />
        </CampoFiltro>
        <CampoFiltro id="des-cliente" rotulo="Cliente">
          <Input id="des-cliente" value={f.cliente} onChange={mudar('cliente')} placeholder="Parte do nome" className="sm:w-52" />
        </CampoFiltro>
        <Button type="submit">Aplicar</Button>
      </form>

      {estado === 'carregando' && <ResourceState status="loading" title="Calculando indicadores…" />}
      {estado === 'erro' && <ResourceState status="error" title="Não foi possível calcular os indicadores" description="Confira a conexão e tente de novo." onRetry={() => carregar(f)} />}
      {estado === 'filtro' && <ResourceState status="empty" title="Confira o período" description={dados?.erroFiltro} />}
      {estado === 'pronto' && dados.vazio && (
        <ResourceState status="empty" title="Sem dados neste período" description={`Nenhuma demanda teve movimento na trilha entre ${dia(dados.periodo.de)} e ${dia(dados.periodo.ate)}. Tente um período maior.`} />
      )}
      {estado === 'pronto' && !dados.vazio && (
        <>
          <Card>
            <CardHeader>
              <CardTitle>
                {dia(dados.periodo.de)} a {dia(dados.periodo.ate)}
              </CardTitle>
              <CardDescription>{dados.truncado ? 'Mostrando as primeiras 500 demandas; refine o período ou o cliente.' : 'Tudo que aconteceu na trilha dentro do período.'}</CardDescription>
            </CardHeader>
            <CardContent>
              <Resumo r={dados.resumo} />
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Por cliente</CardTitle>
            </CardHeader>
            <CardContent className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-xs text-muted-foreground">
                    <th className="py-1 pr-3">Cliente</th>
                    <th className="pr-3">Abertas</th>
                    <th className="pr-3">Concluídas</th>
                    <th className="pr-3">Tempo até aprovação</th>
                    <th className="pr-3">Devoluções/demanda</th>
                    <th className="pr-3">Reprovação portão 1</th>
                    <th>Escalações</th>
                  </tr>
                </thead>
                <tbody>
                  {dados.porCliente.map(({ cliente, resumo: r }) => (
                    <tr key={cliente} className="border-t">
                      <td className="py-1 pr-3 font-medium">
                        <button type="button" className="underline-offset-2 hover:underline" title="Filtrar por este cliente" onClick={() => { const nf = { ...f, cliente }; setF(nf); carregar(nf); }}>
                          {cliente}
                        </button>
                      </td>
                      <td className="pr-3">{r.abertas}</td>
                      <td className="pr-3">{r.concluidas}</td>
                      <td className="pr-3">{horas(r.tempoAprovacaoHoras.mediana)}</td>
                      <td className="pr-3">{num(r.devolucoesPorDemanda)}</td>
                      <td className="pr-3">{num(r.portao1.taxaReprovacao, '%')} <span className="text-xs text-muted-foreground">({r.portao1.reprovacoes} de {r.portao1.avaliacoes})</span></td>
                      <td>{r.escalacoes}</td>
                    </tr>
                  ))}
                  <tr className="border-t-2 font-semibold">
                    <td className="py-1 pr-3">Total</td>
                    <td className="pr-3">{dados.resumo.abertas}</td>
                    <td className="pr-3">{dados.resumo.concluidas}</td>
                    <td className="pr-3">{horas(dados.resumo.tempoAprovacaoHoras.mediana)}</td>
                    <td className="pr-3">{num(dados.resumo.devolucoesPorDemanda)}</td>
                    <td className="pr-3">{num(dados.resumo.portao1.taxaReprovacao, '%')} <span className="text-xs font-normal text-muted-foreground">({dados.resumo.portao1.reprovacoes} de {dados.resumo.portao1.avaliacoes})</span></td>
                    <td>{dados.resumo.escalacoes}</td>
                  </tr>
                </tbody>
              </table>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Demandas do período</CardTitle>
              <CardDescription>Para conferir os números com a contagem manual.</CardDescription>
            </CardHeader>
            <CardContent className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-xs text-muted-foreground">
                    <th className="py-1 pr-3">Demanda</th>
                    <th className="pr-3">Cliente</th>
                    <th className="pr-3">Status</th>
                    <th className="pr-3">Aberta</th>
                    <th className="pr-3">Aprovada</th>
                    <th className="pr-3">Devoluções</th>
                    <th>Escalações</th>
                  </tr>
                </thead>
                <tbody>
                  {dados.demandas.map((d) => (
                    <tr key={d.id} className="border-t">
                      <td className="py-1 pr-3">
                        <a className="font-medium underline-offset-2 hover:underline" href={`#/demandas/${d.id}`}>
                          {d.id}
                        </a>
                      </td>
                      <td className="pr-3">{d.cliente}</td>
                      <td className="pr-3">{d.status}</td>
                      <td className="pr-3">{dia(d.abertaEm)}</td>
                      <td className="pr-3">{dia(d.aprovadaEm)}</td>
                      <td className="pr-3">{d.devolucoes}</td>
                      <td>{d.escalacoes}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </CardContent>
          </Card>
        </>
      )}
    </div>
  );
}
