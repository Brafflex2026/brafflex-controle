import { useCallback, useEffect, useState } from 'react';
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ResourceState } from '@/components/resource-state';
import { Alertas } from '@/components/Alertas';
import { paraCentavos, deCentavos } from '@/lib/dinheiro';
import { api } from '@/api';

const reais = (c) => (c === null || c === undefined ? '—' : (c / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }));
const inteiro = (v) => (v === null || v === undefined ? '—' : v.toLocaleString('pt-BR'));
const dia = (iso) => (iso ? new Date(`${iso.slice(0, 10)}T12:00:00`).toLocaleDateString('pt-BR') : '—');
const quando = (iso) => (iso ? new Date(iso).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', dateStyle: 'short', timeStyle: 'short' }) : 'nunca');

const CAMPOS_DINHEIRO = [
  ['verbaSemanalCentavos', 'Verba semanal (R$)'],
  ['gastoMaxSemResultadoCentavos', 'Gasto máximo sem resultado (R$)'],
  ['custoMaxPorResultadoCentavos', 'Custo máximo por resultado (R$)'],
  ['tetoRemanejamentoCentavos', 'Teto de remanejamento (R$)'],
];
// Rótulo da plataforma (Meta ou Google) ao lado de cada conta e campanha.
function Plataforma({ nome }) {
  return <span className="mr-1 inline-block shrink-0 rounded border px-1 py-0.5 text-[10px] font-medium uppercase leading-none text-muted-foreground">{nome ?? 'Meta'}</span>;
}

const VAZIO = { campanhaId: '', verbaSemanalCentavos: '', gastoMaxSemResultadoCentavos: '', custoMaxPorResultadoCentavos: '', tetoRemanejamentoCentavos: '', metrica: '', meta: '' };

function Avisos({ contrato }) {
  const avisos = [];
  if (contrato.leituraRevogada) avisos.push('Leitura revogada: histórico oculto. Os números coletados antes continuam guardados, mas não são mostrados.');
  else if (!contrato.leituraAutorizada) avisos.push('Sem autorização de leitura dos anúncios: esta conta não é coletada. Registre a autorização no contrato.');
  for (const c of contrato.contas) {
    if (c.moedaNaoBrl && contrato.leituraAutorizada) {
      avisos.push(`A conta ${c.idExterno ?? '(sem identificador)'} não está em reais (BRL): a última coleta foi bloqueada para não misturar moedas, e nada novo foi gravado. Os números abaixo são de coletas anteriores.`);
    } else if (c.aviso && contrato.leituraAutorizada) {
      avisos.push(c.ultimoRegistro?.resultado === 'falha' ? `A última coleta da conta ${c.idExterno ?? '(sem identificador)'} falhou (${c.ultimoRegistro.motivo}). Os números abaixo são da última coleta que deu certo.` : `Conta ${c.idExterno ?? '(sem identificador)'}: ${c.aviso}.`);
    }
  }
  if (avisos.length === 0) return null;
  return (
    <ul role="status" className="space-y-1 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
      {avisos.map((a) => (
        <li key={a}>{a}</li>
      ))}
    </ul>
  );
}

function FormParametro({ contrato, inicial, aoSalvar, aoCancelar }) {
  const [f, setF] = useState(inicial);
  const [erro, setErro] = useState(null);
  const [salvando, setSalvando] = useState(false);
  const editando = Boolean(inicial.campanhaId) && contrato.parametros.some((p) => p.campanhaId === inicial.campanhaId);
  const mudar = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.value }));
  const id = (k) => `par-${contrato.contratoId}-${k}`;

  const enviar = async (e) => {
    e.preventDefault();
    setErro(null);
    const corpo = { metrica: f.metrica.trim() || null, meta: f.meta.trim() || null };
    for (const [campo, rotulo] of CAMPOS_DINHEIRO) {
      const v = paraCentavos(f[campo]);
      if (v === undefined) return setErro({ campo, mensagem: `${rotulo.replace(' (R$)', '')}: digite em reais, por exemplo 1.500,00.` });
      corpo[campo] = v;
    }
    if (!/^\d{1,30}$/.test(f.campanhaId.trim())) return setErro({ campo: 'campanhaId', mensagem: 'O identificador da campanha tem só números. Copie do Gerenciador de Anúncios.' });
    setSalvando(true);
    try {
      await api.salvarParametroAnuncio(contrato.contratoId, f.campanhaId.trim(), corpo);
      await aoSalvar();
    } catch (x) {
      setErro({ campo: x.campo, mensagem: x.message });
    } finally {
      setSalvando(false);
    }
  };

  const aria = (k) => (erro?.campo === k ? { 'aria-invalid': true, 'aria-describedby': 'par-erro' } : {});
  return (
    <form onSubmit={enviar} className="space-y-3 rounded-md border p-3">
      <p className="text-sm font-medium">{editando ? 'Editar parâmetros da campanha' : 'Novo parâmetro de campanha'}</p>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="space-y-1">
          <label htmlFor={id('camp')} className="text-xs text-muted-foreground">Campanha (identificador numérico)</label>
          <Input id={id('camp')} value={f.campanhaId} onChange={mudar('campanhaId')} list={id('lista')} inputMode="numeric" maxLength={30} readOnly={editando} {...aria('campanhaId')} />
          <datalist id={id('lista')}>
            {contrato.campanhas.map((c) => (
              <option key={c.campanhaId} value={c.campanhaId}>{c.campanhaNome}</option>
            ))}
          </datalist>
        </div>
        <div className="space-y-1">
          <label htmlFor={id('metrica')} className="text-xs text-muted-foreground">O que conta como resultado (Meta: nome da ação, ex.: lead; Google usa as conversões)</label>
          <Input id={id('metrica')} value={f.metrica} onChange={mudar('metrica')} maxLength={80} placeholder="a confirmar" {...aria('metrica')} />
        </div>
        {CAMPOS_DINHEIRO.map(([campo, rotulo]) => (
          <div key={campo} className="space-y-1">
            <label htmlFor={id(campo)} className="text-xs text-muted-foreground">{rotulo}</label>
            <Input id={id(campo)} value={f[campo]} onChange={mudar(campo)} inputMode="decimal" placeholder="a confirmar" {...aria(campo)} />
          </div>
        ))}
        <div className="space-y-1 sm:col-span-2">
          <label htmlFor={id('meta')} className="text-xs text-muted-foreground">Meta (texto livre, sem dado de pessoa)</label>
          <Input id={id('meta')} value={f.meta} onChange={mudar('meta')} maxLength={200} placeholder="a confirmar" {...aria('meta')} />
        </div>
      </div>
      {erro && <p id="par-erro" role="alert" className="text-sm text-destructive">{erro.mensagem}</p>}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={salvando}>{salvando ? 'Salvando…' : 'Salvar parâmetros'}</Button>
        <Button type="button" variant="outline" onClick={aoCancelar}>Cancelar</Button>
      </div>
    </form>
  );
}

function Parametros({ contrato, recarregar }) {
  const [form, setForm] = useState(null); // null = fechado; objeto = valores iniciais
  const [removendo, setRemovendo] = useState(null);
  const [erro, setErro] = useState(null);

  const abrirEdicao = (p) =>
    setForm({
      campanhaId: p.campanhaId,
      ...Object.fromEntries(CAMPOS_DINHEIRO.map(([k]) => [k, deCentavos(p[k])])),
      metrica: p.metrica ?? '',
      meta: p.meta ?? '',
    });
  const remover = async (p) => {
    setErro(null);
    try {
      await api.removerParametroAnuncio(contrato.contratoId, p.campanhaId);
      setRemovendo(null);
      await recarregar();
    } catch (x) {
      setErro(x.message);
    }
  };
  const nomeDe = (id) => contrato.campanhas.find((c) => c.campanhaId === id)?.campanhaNome;

  return (
    <div className="space-y-3">
      <h3 className="text-sm font-medium">Parâmetros de autonomia</h3>
      {contrato.parametros.length === 0 ? (
        <p className="text-sm text-muted-foreground">Nenhum parâmetro cadastrado. Sem a métrica de resultado, a campanha da Meta aparece sem resultados e sem custo por resultado (no Google o resultado são as conversões).</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-muted-foreground">
                <th className="py-1 pr-3">Campanha</th>
                <th className="pr-3">Resultado</th>
                <th className="pr-3">Verba semanal</th>
                <th className="pr-3">Gasto máx. sem resultado</th>
                <th className="pr-3">Custo máx./resultado</th>
                <th className="pr-3">Teto remanejamento</th>
                <th className="pr-3">Meta</th>
                <th className="pr-3">Aprovado</th>
                <th><span className="sr-only">Ações</span></th>
              </tr>
            </thead>
            <tbody>
              {contrato.parametros.map((p) => (
                <tr key={p.id} className="border-t align-top">
                  <td className="py-1 pr-3">
                    <span className="font-medium">{nomeDe(p.campanhaId) ?? 'Campanha'}</span>
                    <span className="block text-xs text-muted-foreground">{p.campanhaId}</span>
                  </td>
                  <td className="pr-3">{p.metrica ?? '—'}</td>
                  <td className="pr-3">{reais(p.verbaSemanalCentavos)}</td>
                  <td className="pr-3">{reais(p.gastoMaxSemResultadoCentavos)}</td>
                  <td className="pr-3">{reais(p.custoMaxPorResultadoCentavos)}</td>
                  <td className="pr-3">{reais(p.tetoRemanejamentoCentavos)}</td>
                  <td className="pr-3">{p.meta ?? '—'}</td>
                  <td className="pr-3 text-xs text-muted-foreground">{p.aprovadoPor}<br />{quando(p.aprovadoEm)}</td>
                  <td className="whitespace-nowrap">
                    <Button variant="ghost" size="sm" onClick={() => abrirEdicao(p)} aria-label={`Editar parâmetros da campanha ${p.campanhaId}`}>Editar</Button>
                    {removendo === p.campanhaId ? (
                      <>
                        <Button variant="destructive" size="sm" onClick={() => remover(p)}>Confirmar remoção</Button>
                        <Button variant="ghost" size="sm" onClick={() => setRemovendo(null)}>Não</Button>
                      </>
                    ) : (
                      <Button variant="ghost" size="sm" onClick={() => setRemovendo(p.campanhaId)} aria-label={`Remover parâmetros da campanha ${p.campanhaId}`}>Remover</Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {erro && <p role="alert" className="text-sm text-destructive">{erro}</p>}
      {form ? (
        <FormParametro key={form.campanhaId || 'novo'} contrato={contrato} inicial={form} aoCancelar={() => setForm(null)} aoSalvar={async () => { setForm(null); await recarregar(); }} />
      ) : (
        <Button variant="outline" onClick={() => setForm(VAZIO)}>Cadastrar parâmetro de campanha</Button>
      )}
    </div>
  );
}

function CartaoContrato({ contrato, recarregar }) {
  const ultimaOk = contrato.contas.map((c) => c.ultimaColetaOk).filter(Boolean).sort().at(-1) ?? null;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="break-words">{contrato.marca}</CardTitle>
        <CardDescription>
          Cliente: {contrato.cliente} · Última coleta com sucesso: {quando(ultimaOk)}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <Avisos contrato={contrato} />
        {contrato.contas.length > 0 && (
          <ul className="space-y-1 text-sm">
            {contrato.contas.map((c) => (
              <li key={c.integracaoId} className="text-muted-foreground">
                <Plataforma nome={c.plataforma} />
                Conta <span className="break-all text-foreground">{c.idExterno ?? 'a confirmar'}</span> · último registro:{' '}
                {c.ultimoRegistro ? `${quando(c.ultimoRegistro.quando)}, ${c.ultimoRegistro.resultado}${c.ultimoRegistro.motivo ? ` (${c.ultimoRegistro.motivo})` : ''}` : 'ainda não coletada'}
              </li>
            ))}
          </ul>
        )}
        {contrato.leituraRevogada ? (
          <p className="text-sm text-muted-foreground">Leitura revogada: histórico oculto.</p>
        ) : contrato.campanhas.length === 0 ? (
          <p className="text-sm text-muted-foreground">Nenhum número coletado neste período.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs text-muted-foreground">
                  <th className="py-1 pr-3">Campanha</th>
                  <th className="pr-3">Gasto</th>
                  <th className="pr-3">Resultados</th>
                  <th className="pr-3">Custo por resultado</th>
                  <th className="pr-3">Impressões</th>
                  <th className="pr-3">Cliques</th>
                  <th>Último dia</th>
                </tr>
              </thead>
              <tbody>
                {contrato.campanhas.map((c) => (
                  <tr key={c.campanhaId} className="border-t">
                    <td className="py-1 pr-3">
                      <span className="font-medium">{c.campanhaNome ?? 'Campanha'}</span>
                      <span className="block text-xs text-muted-foreground"><Plataforma nome={c.plataforma} />{c.campanhaId}</span>
                    </td>
                    <td className="pr-3">{reais(c.gastoCentavos)}</td>
                    <td className="pr-3">{c.resultados === null ? <span title="Cadastre o que conta como resultado nos parâmetros">sem parâmetro</span> : `${inteiro(c.resultados)}${c.tipoResultado ? ` (${c.tipoResultado})` : ''}`}</td>
                    <td className="pr-3">{reais(c.custoPorResultadoCentavos)}</td>
                    <td className="pr-3">{inteiro(c.impressoes)}</td>
                    <td className="pr-3">{inteiro(c.cliques)}</td>
                    <td>{dia(c.ultimoDia)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <Parametros contrato={contrato} recarregar={recarregar} />
      </CardContent>
    </Card>
  );
}

export function Anuncios() {
  const [f, setF] = useState({ de: '', ate: '', cliente: '' });
  const [dados, setDados] = useState(null);
  const [estado, setEstado] = useState('carregando');
  const [coleta, setColeta] = useState({ rodando: false, mensagem: null, erro: false });

  const [clienteAplicado, setClienteAplicado] = useState('');

  const carregar = useCallback(async (filtros) => {
    try {
      setDados(await api.painelAnuncios(filtros));
      setClienteAplicado((filtros.cliente ?? '').trim());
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
    setEstado('carregando');
    carregar(f);
  };
  const coletarAgora = async () => {
    setColeta({ rodando: true, mensagem: null, erro: false });
    try {
      const r = await api.coletarAgora();
      setColeta({ rodando: false, erro: r.falha > 0, mensagem: `Coleta feita: ${r.ok} conta(s) ok, ${r.falha} com falha, ${r.ignorada} ignorada(s).` });
      await carregar(f);
    } catch (e) {
      setColeta({ rodando: false, erro: true, mensagem: e.message });
    }
  };

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-xl font-semibold">Anúncios</h1>
        <p className="text-sm text-muted-foreground">Gasto e resultados por campanha, lidos da Meta e do Google todo dia de madrugada (só leitura). Sem período, mostra os últimos 7 dias.</p>
      </div>
      <form onSubmit={aplicar} className="grid grid-cols-1 gap-3 sm:flex sm:flex-wrap sm:items-end">
        <div className="space-y-1">
          <label htmlFor="ads-de" className="text-xs text-muted-foreground">De</label>
          <Input id="ads-de" type="date" value={f.de} onChange={mudar('de')} className="sm:w-40" />
        </div>
        <div className="space-y-1">
          <label htmlFor="ads-ate" className="text-xs text-muted-foreground">Até</label>
          <Input id="ads-ate" type="date" value={f.ate} onChange={mudar('ate')} className="sm:w-40" />
        </div>
        <div className="space-y-1">
          <label htmlFor="ads-cliente" className="text-xs text-muted-foreground">Cliente</label>
          <Input id="ads-cliente" value={f.cliente} onChange={mudar('cliente')} placeholder="Parte do nome" className="sm:w-52" />
        </div>
        <Button type="submit">Aplicar</Button>
        <Button type="button" variant="outline" onClick={coletarAgora} disabled={coleta.rodando}>{coleta.rodando ? 'Coletando…' : 'Coletar agora'}</Button>
      </form>
      {coleta.mensagem && <p role={coleta.erro ? 'alert' : 'status'} className={`text-sm ${coleta.erro ? 'text-destructive' : 'text-muted-foreground'}`}>{coleta.mensagem}</p>}

      <Alertas versao={coleta.mensagem} />

      {estado === 'carregando' && <ResourceState status="loading" title="Carregando anúncios…" />}
      {estado === 'erro' && <ResourceState status="error" title="Não foi possível carregar os anúncios" description="Confira a conexão e tente de novo." onRetry={() => { setEstado('carregando'); carregar(f); }} />}
      {estado === 'filtro' && <ResourceState status="empty" title="Confira o período" description={dados?.erroFiltro} />}
      {estado === 'pronto' && dados.vazio && clienteAplicado && (
        <ResourceState status="empty" title="Nenhum cliente com esse nome" description="Confira a grafia ou apague o filtro de cliente." />
      )}
      {estado === 'pronto' && dados.vazio && !clienteAplicado && (
        <ResourceState status="empty" title="Nenhuma conta de anúncios cadastrada" description="Cadastre uma integração do tipo conta Meta ou conta Google no contrato do cliente e registre a autorização de leitura dos anúncios." />
      )}
      {estado === 'pronto' && !dados.vazio && (
        <>
          <p className="text-sm text-muted-foreground">
            {dia(dados.periodo.de)} a {dia(dados.periodo.ate)}
            {dados.truncado ? ' · Lista cortada; refine o cliente ou o período.' : ''}
          </p>
          {dados.itens.map((k) => (
            <CartaoContrato key={k.contratoId} contrato={k} recarregar={() => carregar(f)} />
          ))}
        </>
      )}
    </div>
  );
}
