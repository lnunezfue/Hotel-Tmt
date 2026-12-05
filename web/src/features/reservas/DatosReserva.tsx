import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { api, type ReservaTablero } from '../../lib/api';
import { puede, useSesion } from '../auth/sesion';
import { soles } from '../hospedaje/formato';
import { horaLima } from './fechas';
import { Button } from '../../components/ui/Button';
import { Aviso, Campo, Entrada } from '../../components/ui/form';

/** Datos de la reserva de hoy en el panel del tablero, con edición de contacto y observaciones (gerencia 29/11, D3–D4). */
export function DatosReserva({ r }: { r: ReservaTablero }) {
  const qc = useQueryClient();
  const { data: sesion } = useSesion();
  const [editando, setEditando] = useState(false);
  const [d, setD] = useState({ telefono: r.telefono ?? '', codigoExterno: r.codigoExterno ?? '', observaciones: r.observaciones ?? '' });
  const guardar = useMutation({
    mutationFn: () => api(`/reservas/${r.id}/datos`, { method: 'PATCH', body: JSON.stringify(d) }),
    onSuccess: () => { setEditando(false); qc.invalidateQueries({ queryKey: ['tablero'] }); qc.invalidateQueries({ queryKey: ['reservas'] }); },
  });
  const fila = (etiqueta: string, valor: string | null | undefined) => (
    <div className="grid grid-cols-[96px_1fr] gap-2"><dt className="text-tinta-suave">{etiqueta}</dt><dd className="min-w-0 break-words">{valor || <span className="text-tinta-suave">—</span>}</dd></div>
  );

  return (
    <div className="flex flex-col gap-3 rounded-lg border border-reservada/30 bg-reservada/5 p-3 text-sm">
      <div className="flex items-baseline justify-between gap-2">
        <span className="font-semibold">Reserva {r.codigo}</span>
        <span className="text-xs text-tinta-suave">{r.estado === 'CONFIRMADA' ? 'Confirmada' : 'Pendiente'}</span>
      </div>
      {!editando ? (
        <>
          <dl className="flex flex-col gap-1">
            {fila('Titular', r.titular)}
            {fila('Documento', r.documento)}
            {fila('Teléfono', r.telefono)}
            {fila('Llegada', horaLima(r.llegada))}
            {fila('Salida', horaLima(r.salida))}
            {fila('Personas', String(r.personas))}
            {fila('Canal', r.codigoExterno ? `${r.canal} · ${r.codigoExterno}` : r.canal)}
            {fila('Adelanto', Number(r.adelanto) > 0 ? soles(r.adelanto) : 'Sin adelanto')}
            {fila('Notas', r.observaciones)}
          </dl>
          <div className="flex flex-wrap gap-2">
            {puede(sesion, 'reserva.crear') && <Button onClick={() => setEditando(true)}>Completar datos</Button>}
            <Link to="/reservas" className="inline-flex h-9 items-center px-2 text-sm font-medium text-acento hover:underline">Ver en Reservas</Link>
          </div>
        </>
      ) : (
        <div className="flex flex-col gap-3">
          <Campo etiqueta="Teléfono del titular"><Entrada value={d.telefono} maxLength={20} inputMode="tel" onChange={(e) => setD({ ...d, telefono: e.target.value })} /></Campo>
          <Campo etiqueta="Código en el canal (Booking, etc.)"><Entrada value={d.codigoExterno} maxLength={50} onChange={(e) => setD({ ...d, codigoExterno: e.target.value })} /></Campo>
          <Campo etiqueta="Observaciones" ayuda="Hora real de llegada, pedidos especiales, cama extra…">
            <textarea className="min-h-20 w-full rounded-lg border border-borde bg-white px-3 py-2 text-sm" maxLength={500} value={d.observaciones} onChange={(e) => setD({ ...d, observaciones: e.target.value })} />
          </Campo>
          {guardar.error && <Aviso>{guardar.error.message}</Aviso>}
          <div className="flex gap-2">
            <Button variante="primario" disabled={guardar.isPending} onClick={() => guardar.mutate()}>Guardar datos</Button>
            <Button variante="fantasma" onClick={() => setEditando(false)}>Cancelar</Button>
          </div>
        </div>
      )}
    </div>
  );
}
