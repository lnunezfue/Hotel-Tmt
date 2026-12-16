import { useState, type InputHTMLAttributes } from 'react';
import clsx from 'clsx';
import { Entrada } from '../../components/ui/form';

function Ojo({ abierto }: { abierto: boolean }) {
  return (
    <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z" />
      <circle cx="12" cy="12" r="3" />
      {!abierto && <path d="M3 3l18 18" />}
    </svg>
  );
}

/** Campo de contraseña oculto por defecto, con botón de ojo para verla (observaciones 09/12). */
export function EntradaClave({ className, ...p }: Omit<InputHTMLAttributes<HTMLInputElement>, 'type'>) {
  const [ver, setVer] = useState(false);
  return (
    <div className="relative flex-1">
      <Entrada {...p} type={ver ? 'text' : 'password'} autoComplete="new-password" className={clsx('w-full pr-10 font-mono', className)} />
      <button
        type="button"
        onClick={() => setVer(!ver)}
        className="absolute inset-y-0 right-0 flex w-10 items-center justify-center text-tinta-suave hover:text-tinta"
        aria-label={ver ? 'Ocultar contraseña' : 'Ver contraseña'}
        aria-pressed={ver}
        title={ver ? 'Ocultar contraseña' : 'Ver contraseña'}
      >
        <Ojo abierto={ver} />
      </button>
    </div>
  );
}

/** Contraseña temporal recién asignada, para entregarla: oculta, con «ver» y «copiar». Va dentro de un texto. */
export function ClaveEntregada({ clave }: { clave: string }) {
  const [ver, setVer] = useState(false);
  const [copiada, setCopiada] = useState(false);
  return (
    <span className="inline-flex items-center gap-1 align-middle">
      <span className="rounded bg-white/70 px-1.5 font-mono">{ver ? clave : '•'.repeat(clave.length)}</span>
      <button type="button" className="rounded px-1 opacity-70 hover:opacity-100" onClick={() => setVer(!ver)} aria-label={ver ? 'Ocultar contraseña' : 'Ver contraseña'} title={ver ? 'Ocultar' : 'Ver'}>
        <Ojo abierto={ver} />
      </button>
      <button
        type="button"
        className="rounded px-1 text-xs font-semibold underline underline-offset-2"
        onClick={() => navigator.clipboard?.writeText(clave).then(() => setCopiada(true), () => setVer(true))}
      >
        {copiada ? 'Copiada' : 'Copiar'}
      </button>
    </span>
  );
}
