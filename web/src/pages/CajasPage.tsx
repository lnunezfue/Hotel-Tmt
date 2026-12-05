import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import clsx from 'clsx';
import { api } from '../lib/api';
import { Card } from '../components/ui/Card';
import { Button } from '../components/ui/Button';
import { Aviso, Entrada, Pildora } from '../components/ui/form';

interface Caja { id: number; nombre: string; fondoFijo: string; activo: boolean; abierta: boolean; turnos: number }
const json = (method: string, cuerpo: unknown) => ({ method, body: JSON.stringify(cuerpo) });

function FilaCaja({ c, onAviso }: { c: Caja; onAviso: (m: string) => void }) {
  const qc = useQueryClient();
  const [nombre, setNombre] = useState(c.nombre);
  const [fondo, setFondo] = useState(c.fondoFijo);
  const editar = useMutation({
    mutationFn: (d: { nombre?: string; activo?: boolean; fondoFijo?: number }) => api<Caja>(`/caja/cajas/${c.id}`, json('PATCH', d)),
    onSuccess: (r, d) => {
      qc.invalidateQueries({ queryKey: ['cajas'] });
      qc.invalidateQueries({ queryKey: ['caja'] });
      onAviso(d.fondoFijo !== undefined ? `${r.nombre}: el fondo fijo es S/ ${r.fondoFijo} desde el próximo turno.` : d.activo === undefined ? `Caja renombrada a «${r.nombre}».` : `${r.nombre} ${r.activo ? 'activada' : 'desactivada'}.`);
    },
  });
  const cambiado = nombre.trim() !== c.nombre;
  const fondoValido = fondo !== '' && Number(fondo) >= 0 && Number(fondo) <= 10_000;
  const fondoCambiado = fondoValido && Number(fondo).toFixed(2) !== c.fondoFijo;
  return (
    <li className="flex flex-col gap-2 border-t border-borde px-4 py-3 first:border-t-0">
      <div className="flex flex-wrap items-center gap-3">
        <Entrada aria-label={`Nombre de ${c.nombre}`} value={nombre} maxLength={60} onChange={(e) => setNombre(e.target.value)} className={clsx('max-w-64', !c.activo && 'text-tinta-suave')} />
        {cambiado && <Button disabled={nombre.trim().length < 2 || editar.isPending} onClick={() => editar.mutate({ nombre })}>Guardar nombre</Button>}
        <Pildora className={c.activo ? 'bg-desocupada/10 text-desocupada' : 'bg-fondo text-tinta-suave'}>{c.activo ? 'Activa' : 'Inactiva'}</Pildora>
        {c.abierta && <Pildora className="bg-acento-suave text-acento">Turno abierto</Pildora>}
        <span className="text-xs text-tinta-suave">{c.turnos} {c.turnos === 1 ? 'turno' : 'turnos'} registrados</span>
        <label className="flex items-center gap-2 text-sm">
          <span className="text-xs font-medium text-tinta-suave">Fondo fijo S/</span>
          <span className="w-24"><Entrada aria-label={`Fondo fijo de ${c.nombre}`} type="number" min={0} max={10000} step="0.10" value={fondo} onChange={(e) => setFondo(e.target.value)} /></span>
        </label>
        {fondoCambiado && <Button disabled={editar.isPending} onClick={() => editar.mutate({ fondoFijo: Number(fondo) })}>Guardar fondo</Button>}
        <Button variante="fantasma" className="ml-auto" disabled={editar.isPending || (c.activo && c.abierta)} title={c.activo && c.abierta ? 'Cierra el turno antes de desactivarla' : undefined} onClick={() => editar.mutate({ activo: !c.activo })}>
          {c.activo ? 'Desactivar' : 'Activar'}
        </Button>
      </div>
      {editar.error && <Aviso>{editar.error.message}</Aviso>}
    </li>
  );
}

/** Cajas físicas de la sucursal (RF-CAJ-01): cada cajón de dinero lleva sus propios turnos y arqueos. */
export function CajasPage() {
  const qc = useQueryClient();
  const cajas = useQuery({ queryKey: ['cajas'], queryFn: () => api<Caja[]>('/caja/cajas') });
  const [nueva, setNueva] = useState('');
  const [aviso, setAviso] = useState('');
  const crear = useMutation({
    mutationFn: () => api<Caja>('/caja/cajas', json('POST', { nombre: nueva })),
    onSuccess: (c) => { setNueva(''); setAviso(`Caja «${c.nombre}» creada.`); qc.invalidateQueries({ queryKey: ['cajas'] }); qc.invalidateQueries({ queryKey: ['caja'] }); },
  });

  return (
    <div className="flex max-w-3xl flex-col gap-6">
      <header>
        <div className="text-xs text-tinta-suave">Configuración / Cajas</div>
        <h1 className="text-2xl font-bold">Cajas</h1>
        <p className="mt-1 text-sm text-tinta-suave">Una caja por cada cajón de dinero de la recepción. El <b>fondo fijo</b> es el efectivo con que abre cada turno: recepción no lo escribe, solo administración lo cambia aquí (rige desde el próximo turno). El turno de caja y su arqueo se llevan por separado en cada una. Una caja con turnos no se borra: se desactiva.</p>
      </header>
      {aviso && <Aviso tipo="ok">{aviso}</Aviso>}
      {cajas.error && <Aviso>{cajas.error.message}</Aviso>}
      <Card>
        <ul>{cajas.data?.map((c) => <FilaCaja key={`${c.id}-${c.nombre}-${c.fondoFijo}`} c={c} onAviso={setAviso} />)}</ul>
      </Card>
      <Card className="flex flex-col gap-3 p-4">
        <h2 className="font-semibold">Nueva caja</h2>
        <div className="flex gap-2">
          <Entrada aria-label="Nombre de la nueva caja" placeholder="Ej. Recepción 2" value={nueva} maxLength={60} onChange={(e) => setNueva(e.target.value)} className="max-w-64" />
          <Button variante="primario" disabled={nueva.trim().length < 2 || crear.isPending} onClick={() => crear.mutate()}>Crear caja</Button>
        </div>
        {crear.error && <Aviso>{crear.error.message}</Aviso>}
      </Card>
    </div>
  );
}
