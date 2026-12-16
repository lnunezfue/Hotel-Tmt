import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api, type Cliente, type Reserva } from '../../lib/api';
import { soles } from '../hospedaje/formato';
import { esEmpresa, MOTIVOS_VIAJE } from '../estancias/libro';
import { ElegirHuesped } from './PanelNuevaReserva';
import { Button } from '../../components/ui/Button';
import { Aviso, Campo, Entrada, Selector } from '../../components/ui/form';

/**
 * Check-in de una reserva: los datos de quien reservó pasan a la habitación como titular (lo habitual). Se pueden
 * descartar y registrar a otra persona por su documento; la reserva sigue a nombre de quien reservó.
 */
export function CheckinReserva({ r, cobraAlIngreso, onHecho }: { r: Reserva; cobraAlIngreso: boolean; onHecho: (x: Reserva) => void }) {
  const qc = useQueryClient();
  const [procedencia, setProcedencia] = useState('');
  const [destino, setDestino] = useState('');
  const [motivoViaje, setMotivoViaje] = useState<string>('Turismo');
  // Una empresa reserva, pero no se aloja: con RUC de empresa siempre se indica quién se queda.
  const reservoEmpresa = esEmpresa(r.cliente.documento);
  const [usarReservante, setUsarReservante] = useState<Record<number, boolean>>({});
  const [titulares, setTitulares] = useState<Record<number, Cliente>>({});
  const [acomp, setAcomp] = useState<Record<number, Cliente[]>>({});
  const [eligiendo, setEligiendo] = useState<number | null>(null);
  const usa = (habId: number) => !reservoEmpresa && (usarReservante[habId] ?? true);
  const faltanTitulares = r.habitaciones.some((hab) => !usa(hab.id) && !titulares[hab.id]);

  const checkin = useMutation({
    mutationFn: () =>
      api<Reserva>(`/reservas/${r.id}/checkin`, {
        method: 'POST',
        body: JSON.stringify({
          procedencia,
          destino: destino || null,
          motivoViaje,
          huespedes: r.habitaciones.map((hab) => ({
            habitacionId: hab.id,
            titularId: usa(hab.id) ? undefined : titulares[hab.id]?.id,
            acompanantes: (acomp[hab.id] ?? []).map((a) => a.id),
          })),
        }),
      }),
    onSuccess: (x) => {
      qc.invalidateQueries({ queryKey: ['reservas'] });
      qc.invalidateQueries({ queryKey: ['tablero'] });
      qc.invalidateQueries({ queryKey: ['plano'] });
      onHecho(x);
    },
  });

  return (
    <div className="flex flex-col gap-3 rounded-lg bg-desocupada/8 p-3">
      <span className="text-sm font-semibold">Check-in: ¿quién se queda en cada habitación?</span>
      {r.habitaciones.map((hab) => (
        <div key={hab.id} className="flex flex-col gap-2 rounded-md bg-white p-2 text-sm">
          <b>Habitación {hab.numero} · {hab.tipo}</b>
          {reservoEmpresa ? (
            <span className="text-xs text-ocupada">Reservó {r.cliente.nombre} (empresa): indica quién se aloja.</span>
          ) : (
            <label className="flex items-start gap-2 text-xs">
              <input
                type="checkbox"
                className="mt-0.5"
                checked={usa(hab.id)}
                onChange={(ev) => setUsarReservante({ ...usarReservante, [hab.id]: ev.target.checked })}
              />
              <span>
                Usar los datos de quien reservó: <b>{r.cliente.nombre}</b> · {r.cliente.documento}
              </span>
            </label>
          )}
          {!usa(hab.id) &&
            (titulares[hab.id] ? (
              <span className="flex justify-between text-xs">
                Titular: {titulares[hab.id].nombre} · {titulares[hab.id].documento}
                <button className="text-tinta-suave" onClick={() => { const t = { ...titulares }; delete t[hab.id]; setTitulares(t); }}>Cambiar</button>
              </span>
            ) : (
              <div className="flex flex-col gap-1">
                <span className="text-xs text-tinta-suave">Busca o registra a quien se aloja por su DNI u otro documento. La reserva sigue a nombre de {r.cliente.nombre}.</span>
                <ElegirHuesped valor={null} onCambio={(c) => { if (c) setTitulares({ ...titulares, [hab.id]: c }); }} />
              </div>
            ))}
          {(acomp[hab.id] ?? []).map((a) => (
            <span key={a.id} className="flex justify-between text-xs">+ {a.nombre}<button className="text-tinta-suave" onClick={() => setAcomp({ ...acomp, [hab.id]: acomp[hab.id].filter((x) => x.id !== a.id) })}>Quitar</button></span>
          ))}
          {eligiendo === hab.id ? (
            <ElegirHuesped valor={null} onCambio={(c) => { if (c) setAcomp({ ...acomp, [hab.id]: [...(acomp[hab.id] ?? []), c] }); setEligiendo(null); }} />
          ) : (
            <button className="self-start text-xs font-medium text-acento hover:underline" onClick={() => setEligiendo(hab.id)}>+ Acompañante</button>
          )}
        </div>
      ))}
      <div className="grid grid-cols-2 gap-2">
        <Campo etiqueta="Procedencia"><Entrada value={procedencia} onChange={(e) => setProcedencia(e.target.value)} placeholder="Ciudad o país" /></Campo>
        <Campo etiqueta="Destino (opcional)"><Entrada value={destino} onChange={(e) => setDestino(e.target.value)} placeholder="A dónde sigue" /></Campo>
        <Campo etiqueta="Motivo del viaje" className="col-span-2">
          <Selector value={motivoViaje} onChange={(e) => setMotivoViaje(e.target.value)}>
            {MOTIVOS_VIAJE.map((m) => <option key={m}>{m}</option>)}
          </Selector>
        </Campo>
      </div>
      <span className="text-xs text-tinta-suave">Procedencia, destino y motivo van al libro de registro de huéspedes.</span>
      {cobraAlIngreso && (
        <div className="flex items-center justify-between rounded-md bg-white p-2 text-xs">
          <span className="text-tinta-suave">Pago adelantado al ingresar{Number(r.adelanto) > 0 ? ` (ya dejó ${soles(r.adelanto)})` : ''}</span>
          <b className="text-sm tabular-nums text-acento">{soles(r.saldo)}</b>
        </div>
      )}
      {checkin.error && <Aviso>{checkin.error.message}</Aviso>}
      <Button variante="primario" disabled={checkin.isPending || procedencia.trim().length < 2 || faltanTitulares} onClick={() => checkin.mutate()}>
        Hacer check-in{r.habitaciones.length > 1 ? ` de ${r.habitaciones.length} habitaciones` : ''}{cobraAlIngreso ? ' y cobrar' : ''}
      </Button>
    </div>
  );
}
