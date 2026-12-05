import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { api } from '../../lib/api';
import { puede, useSesion } from '../auth/sesion';
import { horaLima } from '../reservas/fechas';
import { Button } from '../../components/ui/Button';
import { Aviso, Entrada } from '../../components/ui/form';
import { useRefrescarHotel } from './PanelEstancia';

interface UltimaSalida {
  id?: number;
  checkout: string;
  huespedes: Array<{ nombre: string; titular: boolean }>;
}

const MOTIVOS = ['Daño en la habitación', 'Consumo del frigobar sin cobrar', 'Objeto faltante'];

/**
 * Corregir un check-out (pendiente de gerencia 29/11): si al revisar la habitación aparece un incidente
 * (algo roto, un consumo sin cobrar), administración reabre la estadía hasta 24 h después para cargarlo y cobrarlo.
 */
export function CorregirSalida({ habitacionId, estado, onReabierta }: { habitacionId: number; estado: string; onReabierta: () => void }) {
  const { data: sesion } = useSesion();
  const refrescar = useRefrescarHotel();
  const puedeCorregir = puede(sesion, 'estancia.corregir');
  const visible = ['LIMPIEZA', 'DESOCUPADA'].includes(estado) && (puedeCorregir || puede(sesion, 'estancia.checkout'));
  const ultima = useQuery({
    queryKey: ['estancia', 'ultima', habitacionId],
    queryFn: async () => {
      const u = await api<UltimaSalida>(`/estancias/habitacion/${habitacionId}/ultima`);
      return u?.id ? u : null;
    },
    enabled: visible,
  });
  const [abierto, setAbierto] = useState(false);
  const [motivo, setMotivo] = useState('');
  const reabrir = useMutation({
    mutationFn: () => api(`/estancias/${ultima.data!.id}/reabrir`, { method: 'POST', body: JSON.stringify({ motivo: motivo.trim() }) }),
    onSuccess: () => { refrescar(); setAbierto(false); setMotivo(''); onReabierta(); },
  });
  const u = ultima.data;
  if (!visible || !u) return null;
  const titular = u.huespedes.find((h) => h.titular)?.nombre ?? u.huespedes[0]?.nombre ?? 'Huésped';

  return (
    <div className="flex flex-col gap-2 rounded-lg border border-borde p-3 text-sm">
      <div className="flex items-start justify-between gap-2">
        <div>
          <div className="text-xs tracking-widest text-tinta-suave uppercase">Último check-out</div>
          <div className="font-medium">{titular}</div>
          <div className="text-xs text-tinta-suave">Salió {horaLima(u.checkout)}</div>
        </div>
        {puedeCorregir && !abierto && <Button className="h-8 px-3 text-xs" onClick={() => setAbierto(true)}>Corregir check-out</Button>}
      </div>
      {!puedeCorregir && <span className="text-xs text-tinta-suave">¿Apareció un daño o un consumo sin cobrar? Administración puede reabrir esta estadía hasta 24 h después.</span>}
      {abierto && (
        <div className="flex flex-col gap-2 border-t border-borde pt-2">
          <span className="text-xs text-tinta-suave">La estadía vuelve a estar en curso para cargar el incidente y cobrarlo. Lo ya pagado no se vuelve a cobrar. Queda en la auditoría.</span>
          <div className="flex flex-wrap gap-1">
            {MOTIVOS.map((m) => (
              <button key={m} onClick={() => setMotivo(m)} className={`rounded-md border px-2 py-1 text-xs ${motivo === m ? 'border-acento bg-acento-suave font-semibold text-acento' : 'border-borde bg-white'}`}>{m}</button>
            ))}
          </div>
          <Entrada value={motivo} maxLength={250} onChange={(ev) => setMotivo(ev.target.value)} placeholder="Qué pasó (10 caracteres o más)" aria-label="Motivo de la corrección" />
          {reabrir.error && <Aviso>{reabrir.error.message}</Aviso>}
          <div className="flex gap-2">
            <Button variante="primario" disabled={reabrir.isPending || motivo.trim().length < 10} onClick={() => reabrir.mutate()}>{reabrir.isPending ? 'Reabriendo…' : 'Reabrir y cargar el incidente'}</Button>
            <Button variante="fantasma" onClick={() => setAbierto(false)}>Volver</Button>
          </div>
        </div>
      )}
    </div>
  );
}
