// Rótulo em cima, controle embaixo. Dentro de um <form className={FILTROS}>: uma coluna no celular, uma linha no computador.
export const FILTROS = 'grid grid-cols-1 gap-3 sm:flex sm:flex-wrap sm:items-end';

export function CampoFiltro({ id, rotulo, children }) {
  return (
    <div className="space-y-1 [&_[data-slot=native-select-wrapper]]:w-full sm:[&_[data-slot=native-select-wrapper]]:w-fit">
      <label htmlFor={id} className="text-xs font-medium">{rotulo}</label>
      {children}
    </div>
  );
}
