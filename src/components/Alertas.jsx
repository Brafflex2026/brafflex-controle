import { useCallback, useEffect, useState } from 'react';
import { TriangleAlert } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from '@/components/ui/card';
import { Textarea } from '@/components/ui/textarea';
import { api } from '@/api';
import { dia, quando, reais } from '@/lib/formatos';
import { plural } from '@/lib/plural';


function Resolver({ alerta, aoResolvido, aoCancelar }) {
  const [nota, setNota] = useState('');
  const [erro, setErro] = useState('');
  const [salvando, setSalvando] = useState(false);
  async function enviar(e) {
    e.preventDefault();
    setSalvando(true);
    setErro('');
    try {
      await api.resolverAlerta(alerta.id, nota);
      aoResolvido();
    } catch (x) {
      setErro(x.message);
      // Já resolvido por outra aba: a lista precisa recarregar.
      if (x.status === 409) aoResolvido();
    } finally {
      setSalvando(false);
    }
  }
  return (
    <form onSubmit={enviar} className="mt-2 space-y-2">
      <label htmlFor={`nota-${alerta.id}`} className="text-xs text-muted-foreground">O que foi feito? (obrigatório, até 500 caracteres; sem dados pessoais)</label>
      <Textarea id={`nota-${alerta.id}`} value={nota} onChange={(e) => setNota(e.target.value)} maxLength={500} aria-invalid={erro ? 'true' : undefined} />
      {erro && <p role="alert" className="text-xs text-destructive">{erro}</p>}
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={salvando || !nota.trim()}>{salvando ? 'Salvando…' : 'Resolver alerta'}</Button>
        <Button type="button" size="sm" variant="outline" onClick={aoCancelar}>Cancelar</Button>
      </div>
    </form>
  );
}

// Alertas de anúncios (gasto acima do previsto, sem resultado ou custo alto). `filtros` vai direto para GET /api/alertas.
export function Alertas({ filtros = {}, titulo = 'Alertas de anúncios', mostrarCliente = true, versao = 0 }) {
  const [resolvidos, setResolvidos] = useState(false);
  const [itens, setItens] = useState(null);
  const [erro, setErro] = useState(false);
  const [resolvendo, setResolvendo] = useState(null);
  const chave = JSON.stringify(filtros);

  const carregar = useCallback(async () => {
    try {
      setItens((await api.alertas({ ...JSON.parse(chave), estado: resolvidos ? 'todos' : 'abertos' })).itens);
      setErro(false);
    } catch {
      setErro(true);
    }
  }, [chave, resolvidos]);
  useEffect(() => { carregar(); }, [carregar, versao]);

  const abertos = itens?.filter((a) => !a.resolvidoEm) ?? [];
  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle className="flex items-center gap-2 text-lg">
            <TriangleAlert aria-hidden="true" className="size-5 text-destructive" />
            {titulo}
            {itens && abertos.length > 0 && <Badge variant="destructive">{plural(abertos.length, 'aberto', 'abertos')}</Badge>}
          </CardTitle>
          <Button variant="outline" size="sm" onClick={() => setResolvidos((v) => !v)}>{resolvidos ? 'Só os abertos' : 'Ver também os resolvidos'}</Button>
        </div>
        <CardDescription>Avaliados após cada coleta, nos últimos 7 dias, contra os parâmetros de autonomia. Um alerta aberto por campanha e tipo até você resolver.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {erro && <p role="alert" className="text-sm text-destructive">Não foi possível carregar os alertas. <button className="underline" onClick={carregar}>Tentar de novo</button></p>}
        {!erro && itens === null && <p role="status" className="text-sm text-muted-foreground">Carregando alertas…</p>}
        {!erro && itens?.length === 0 && <p className="text-sm text-muted-foreground">{resolvidos ? 'Nenhum alerta ainda.' : 'Nenhum alerta aberto.'}</p>}
        {itens?.map((a) => (
          <div key={a.id} className="rounded-lg border p-3 text-sm">
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant={a.resolvidoEm ? 'secondary' : 'destructive'}>{a.resolvidoEm ? 'Resolvido' : 'Aberto'}</Badge>
              <span className="font-medium">{a.rotulo}</span>
            </div>
            <p className="mt-1 break-words font-medium">
              {a.campanhaNome ?? a.campanhaId}
              {a.campanhaNome && <span className="ml-1 text-xs font-normal text-muted-foreground">({a.campanhaId})</span>}
            </p>
            <p className="break-words text-muted-foreground">
              {[mostrarCliente && a.cliente, a.marca !== a.cliente || !mostrarCliente ? a.marca : null].filter(Boolean).join(' · ')}
            </p>
            <p className="text-muted-foreground">
              {a.tipo === 'custo_acima_maximo' ? 'Custo por resultado' : 'Gasto'} {reais(a.valorCentavos)} · limite {reais(a.limiteCentavos)} · de {dia(a.janela.de)} a {dia(a.janela.ate)} · aberto em {quando(a.criadoEm)}
            </p>
            {a.resolvidoEm && <p className="mt-1">Resolvido por {a.resolvidoPor} em {quando(a.resolvidoEm)}: {a.notaResolucao}</p>}
            {!a.resolvidoEm && resolvendo !== a.id && <Button className="mt-2" size="sm" variant="outline" onClick={() => setResolvendo(a.id)}>Resolver</Button>}
            {!a.resolvidoEm && resolvendo === a.id && <Resolver alerta={a} aoResolvido={() => { setResolvendo(null); carregar(); }} aoCancelar={() => setResolvendo(null)} />}
          </div>
        ))}
      </CardContent>
    </Card>
  );
}
