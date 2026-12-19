import { useEffect, useState } from 'react';
import { Pencil, CircleCheck } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from '@/components/ui/card';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter, DialogClose } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { ResourceState } from '@/components/resource-state';
import { api } from '@/api';

const papeis = { rodrigo: 'Rodrigo', revisor_humano: 'Revisor humano' };

// Estados da trilha que dependem do Rodrigo (ou de informação que ele precisa buscar).
const ESPERANDO_VOCE = ['Aguardando Rodrigo', 'Portão 2 — Revisão humana', 'Aguardando info'];

// Cada linha busca o seu número; uma que falha mostra "—" e não derruba as outras.
const LINHAS = [
  {
    id: 'alertas', href: '#/anuncios',
    buscar: async () => { const r = await api.alertas({ estado: 'abertos' }); return { n: r.itens.length, mais: r.truncado }; },
    rotulo: ['Alerta de anúncios aberto', 'Alertas de anúncios abertos'],
  },
  {
    id: 'leads', href: '#/funil',
    buscar: async () => ({ n: (await api.leads({})).vencidos }),
    rotulo: ['Lead com próximo passo vencido', 'Leads com próximo passo vencido'],
  },
  {
    id: 'demandas', href: '#/demandas',
    buscar: async () => { const { contagens } = await api.demandas({}); return { n: ESPERANDO_VOCE.reduce((t, e) => t + (contagens[e] ?? 0), 0) }; },
    rotulo: ['Demanda esperando você', 'Demandas esperando você'],
  },
  {
    id: 'clientes', href: '#/clientes',
    buscar: async () => ({ n: (await api.clientes()).filter((c) => c.totalPendencias > 0).length }),
    rotulo: ['Cliente com dados a confirmar', 'Clientes com dados a confirmar'],
  },
];

function ParaHoje() {
  const [res, setRes] = useState({});
  useEffect(() => {
    let vivo = true;
    LINHAS.forEach((l) => {
      l.buscar().then(
        (v) => vivo && setRes((r) => ({ ...r, [l.id]: v })),
        () => vivo && setRes((r) => ({ ...r, [l.id]: { erro: true } })),
      );
    });
    return () => { vivo = false; };
  }, []);

  const carregando = LINHAS.some((l) => !res[l.id]);
  const visiveis = LINHAS.filter((l) => res[l.id] && (res[l.id].erro || res[l.id].n > 0));
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-lg">Para hoje</CardTitle>
        <CardDescription>O que está esperando por você, com atalho para cada tela.</CardDescription>
      </CardHeader>
      <CardContent>
        {visiveis.length > 0 && (
          <ul className="divide-y">
            {visiveis.map((l) => {
              const r = res[l.id];
              return (
                <li key={l.id}>
                  <a href={l.href} className="flex items-center justify-between gap-3 py-3 hover:text-brand-700">
                    {r.erro ? (
                      <>
                        <span className="text-muted-foreground">{l.rotulo[1]}</span>
                        <span className="text-xs text-muted-foreground">— não foi possível contar agora</span>
                      </>
                    ) : (
                      <>
                        <span className="font-medium">{l.rotulo[r.n === 1 ? 0 : 1]}</span>
                        <Badge variant="secondary">{r.n.toLocaleString('pt-BR')}{r.mais ? '+' : ''}</Badge>
                      </>
                    )}
                  </a>
                </li>
              );
            })}
          </ul>
        )}
        {carregando && <p role="status" className="text-muted-foreground">Conferindo pendências…</p>}
        {!carregando && visiveis.length === 0 && <p className="text-muted-foreground">Nada pendente agora.</p>}
      </CardContent>
    </Card>
  );
}

export function Inicio({ estado, usuario, aoTentarDeNovo, aoAlterado }) {
  const [aberto, setAberto] = useState(false);
  const [nome, setNome] = useState('');
  const [erro, setErro] = useState('');
  const [salvando, setSalvando] = useState(false);
  const [aviso, setAviso] = useState('');

  function abrir() {
    setNome(usuario.nome);
    setErro('');
    setAberto(true);
  }

  async function salvar(evento) {
    evento.preventDefault();
    setSalvando(true);
    setErro('');
    try {
      const novo = await api.alterarNome(nome);
      aoAlterado(novo);
      setAberto(false);
      setAviso('Nome atualizado.');
    } catch (e) {
      setErro(e.message);
    } finally {
      setSalvando(false);
    }
  }

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold tracking-tight">Início</h1>

      {estado === 'carregando' && (
        <div role="status" aria-live="polite" aria-label="Carregando" className="space-y-3">
          {[0, 1, 2].map((i) => (
            <div key={i} className="h-10 rounded-md bg-muted motion-safe:animate-pulse" />
          ))}
        </div>
      )}
      {estado === 'erro' && (
        <ResourceState
          status="error"
          title="Não foi possível carregar seus dados"
          description="Confira a conexão e tente de novo."
          onRetry={aoTentarDeNovo}
        />
      )}

      {estado === 'pronto' && usuario && (
        <>
          <Card className="py-4">
            <CardContent className="flex flex-wrap items-center gap-x-3 gap-y-2">
              <div className="mr-auto min-w-0">
                <p className="text-lg font-semibold leading-tight">Olá, {usuario.nome}</p>
                <p className="truncate text-muted-foreground">Você entrou como {usuario.email}.</p>
              </div>
              <Badge variant="secondary">{papeis[usuario.papel] ?? usuario.papel}</Badge>
              <Button variant="outline" size="sm" onClick={abrir}>
                <Pencil aria-hidden="true" />
                Editar nome
              </Button>
              <p role="status" aria-live="polite" className="flex min-h-5 items-center gap-1 text-muted-foreground">
                {aviso && (
                  <>
                    <CircleCheck aria-hidden="true" className="size-4" />
                    {aviso}
                  </>
                )}
              </p>
            </CardContent>
          </Card>

          <ParaHoje />
        </>
      )}

      <Dialog open={aberto} onOpenChange={setAberto}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Editar nome</DialogTitle>
            <DialogDescription>Este é o nome que aparece para você no app e na auditoria.</DialogDescription>
          </DialogHeader>
          <form onSubmit={salvar} className="space-y-4" noValidate>
            <div className="space-y-2">
              <label htmlFor="nome" className="text-sm font-medium">
                Nome <span aria-hidden="true">*</span>
              </label>
              <Input
                id="nome"
                name="nome"
                value={nome}
                onChange={(e) => setNome(e.target.value)}
                maxLength={120}
                required
                aria-required="true"
                aria-invalid={erro ? 'true' : undefined}
                aria-describedby={erro ? 'nome-erro' : undefined}
                autoComplete="name"
              />
              {erro && (
                <p id="nome-erro" role="alert" className="text-xs text-destructive">
                  {erro}
                </p>
              )}
            </div>
            <DialogFooter>
              <DialogClose asChild>
                <Button type="button" variant="outline">Cancelar</Button>
              </DialogClose>
              <Button type="submit" disabled={salvando}>
                {salvando ? 'Salvando…' : 'Salvar alterações'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
