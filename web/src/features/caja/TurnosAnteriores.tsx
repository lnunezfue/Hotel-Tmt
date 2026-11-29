import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import clsx from 'clsx';
import { api, type SesionCaja } from '../../lib/api';
import { soles } from '../hospedaje/formato';
import { horaCorta, horaLima, hoyLima, sumarDias } from '../reservas/fechas';
import { Card } from '../../components/ui/Card';
import { Button } from '../../components/ui/Button';
import { Aviso, Campo, Entrada } from '../../components/ui/form';

interface FilaSesion {
  id: number; caja: string; cajero: string; username: string; apertura: string; cierre: string | null; estado: 'ABIERTA' | 'CERRADA';
  comprobantes: number; esperado: string | null; declarado: string | null; diferencia: string | null;
}
export interface Liquidacion extends Omit<SesionCaja, 'cierre' | 'esperado' | 'declarado' | 'diferencia'> {
  cierre: string | null; esperado: string | null; declarado: string | null; diferencia: string | null;
  arqueo: Array<{ metodo: string; esperado: string; declarado: string; diferencia: string }>;
  comprobantesPorTipo: Array<{ tipo: string; cantidad: number; total: string }>;
  comprobantes: Array<{ id: number; numero: string; tipo: string; cliente: string; total: string; hora: string }>;
}

/** Faltante en rojo, sobrante en ámbar, exacto en verde; el texto dice cuál es (no solo el color). */
export function Diferencia({ monto }: { monto: string | number | null }) {
  if (monto === null) return <span className="text-tinta-suave">—</span>;
  const n = Number(monto);
  if (Math.abs(n) < 0.005) return <span className="font-semibold text-desocupada">Cuadra</span>;
  return <span className={clsx('font-semibold tabular-nums', n < 0 ? 'text-ocupada' : 'text-limpieza')}>{n < 0 ? 'Falta' : 'Sobra'} {soles(Math.abs(n))}</span>;
}

/** Liquidación del cajero (RF-CAJ-07): resumen del turno, arqueo por método, comprobantes y movimientos. */
export function VistaLiquidacion({ id, onCerrar }: { id: number; onCerrar?: () => void }) {
  const q = useQuery({ queryKey: ['caja', 'liquidacion', id], queryFn: () => api<Liquidacion>(`/caja/sesiones/${id}/liquidacion`) });
  const ref = useRef<HTMLDivElement>(null);
  const cargada = !!q.data;
  // Se abre debajo de la lista: se lleva a la vista para que se note que apareció.
  useEffect(() => { if (cargada) ref.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }); }, [cargada, id]);
  if (q.error) return <Aviso>{q.error.message}</Aviso>;
  const l = q.data;
  if (!l) return <p className="text-sm text-tinta-suave">Cargando liquidación…</p>;
  const ingresos = l.porMetodo.reduce((a, m) => a + Number(m.ingresos), 0);
  const egresos = l.porMetodo.reduce((a, m) => a + Number(m.egresos), 0);
  return (
    <Card ref={ref} className="imprimible flex scroll-mt-4 flex-col gap-5 p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold">Liquidación de caja</h2>
          <p className="text-sm text-tinta-suave">{l.caja.nombre} · {l.usuario} · turno #{l.id}</p>
          <p className="text-sm text-tinta-suave">Apertura {horaLima(l.apertura)} · {l.cierre ? `Cierre ${horaLima(l.cierre)}` : 'Turno abierto'}</p>
        </div>
        <div className="no-imprimir flex gap-2">
          <Button onClick={() => window.print()}>Imprimir / PDF</Button>
          {onCerrar && <Button variante="fantasma" onClick={onCerrar}>Cerrar</Button>}
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <div><div className="text-xs text-tinta-suave">Fondo de apertura</div><b className="tabular-nums">{soles(l.montoApertura)}</b></div>
        <div><div className="text-xs text-tinta-suave">Ingresos del turno</div><b className="tabular-nums">{soles(ingresos)}</b></div>
        <div><div className="text-xs text-tinta-suave">Egresos del turno</div><b className="tabular-nums">{soles(egresos)}</b></div>
        <div><div className="text-xs text-tinta-suave">Efectivo: diferencia</div><Diferencia monto={l.diferencia} /></div>
      </div>

      <section className="flex flex-col gap-2">
        <h3 className="font-semibold">Arqueo por método de pago</h3>
        {l.arqueo.length === 0 ? (
          <p className="text-sm text-tinta-suave">{l.cierre ? 'Turno cerrado antes del arqueo por método: solo se registró el efectivo.' : 'El arqueo se registra al cerrar la caja.'}</p>
        ) : (
          <table className="w-full text-sm">
            <thead className="text-left text-xs tracking-wide text-tinta-suave uppercase"><tr><th className="py-1.5">Método</th><th className="py-1.5 text-right">Esperado</th><th className="py-1.5 text-right">Declarado</th><th className="py-1.5 text-right">Diferencia</th></tr></thead>
            <tbody>
              {l.arqueo.map((a) => (
                <tr key={a.metodo} className="border-t border-borde"><td className="py-1.5">{a.metodo}</td><td className="py-1.5 text-right tabular-nums">{soles(a.esperado)}</td><td className="py-1.5 text-right tabular-nums">{soles(a.declarado)}</td><td className="py-1.5 text-right"><Diferencia monto={a.diferencia} /></td></tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <section className="flex flex-col gap-2">
        <h3 className="font-semibold">Comprobantes emitidos ({l.comprobantes.length})</h3>
        {l.comprobantesPorTipo.length > 0 && (
          <p className="text-sm text-tinta-suave">{l.comprobantesPorTipo.map((t) => `${t.tipo}: ${t.cantidad} · ${soles(t.total)}`).join('  ·  ')}</p>
        )}
        {l.comprobantes.length > 0 && (
          <table className="w-full text-sm">
            <thead className="text-left text-xs tracking-wide text-tinta-suave uppercase"><tr><th className="py-1.5">Hora</th><th className="py-1.5">Número</th><th className="py-1.5">Cliente</th><th className="py-1.5 text-right">Total</th></tr></thead>
            <tbody>
              {l.comprobantes.map((c) => (
                <tr key={c.id} className="border-t border-borde"><td className="py-1.5 tabular-nums">{c.hora}</td><td className="py-1.5 font-mono">{c.numero}</td><td className="py-1.5">{c.cliente}</td><td className="py-1.5 text-right tabular-nums">{soles(c.total)}</td></tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <section className="flex flex-col gap-2">
        <h3 className="font-semibold">Movimientos ({l.movimientos.length})</h3>
        <table className="w-full text-sm">
          <thead className="text-left text-xs tracking-wide text-tinta-suave uppercase"><tr><th className="py-1.5">Hora</th><th className="py-1.5">Concepto</th><th className="py-1.5">Detalle</th><th className="py-1.5">Método</th><th className="py-1.5 text-right">Monto</th></tr></thead>
          <tbody>
            {l.movimientos.map((m) => (
              <tr key={m.id} className="border-t border-borde">
                <td className="py-1.5 tabular-nums">{horaCorta(m.fecha)}</td><td className="py-1.5">{m.concepto}</td><td className="py-1.5 text-tinta-suave">{m.descripcion ?? m.reserva ?? ''}</td><td className="py-1.5">{m.metodo}</td>
                <td className={clsx('py-1.5 text-right tabular-nums', m.tipo === 'EGRESO' ? 'text-ocupada' : 'text-desocupada')}>{m.tipo === 'EGRESO' ? '−' : '+'} {soles(m.monto)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <div className="mt-6 hidden grid-cols-2 gap-12 text-center text-xs text-tinta-suave print:grid">
        <div className="border-t border-tinta/40 pt-1">Firma del cajero</div>
        <div className="border-t border-tinta/40 pt-1">Firma de quien recibe</div>
      </div>
    </Card>
  );
}

/** Turnos de caja de un rango de fechas. Sin reporte.ver la API devuelve solo los propios. */
export function TurnosAnteriores() {
  const hoy = hoyLima();
  const [desde, setDesde] = useState(sumarDias(hoy, -6));
  const [hasta, setHasta] = useState(hoy);
  const [ver, setVer] = useState<number | null>(null);
  const valido = desde !== '' && hasta !== '' && desde <= hasta;
  const q = useQuery({ queryKey: ['caja', 'sesiones', desde, hasta], queryFn: () => api<FilaSesion[]>(`/caja/sesiones?desde=${desde}&hasta=${hasta}`), enabled: valido });

  return (
    <div className="flex flex-col gap-4">
      <div className="no-imprimir flex flex-wrap items-end gap-3">
        <Campo etiqueta="Desde" className="w-40"><Entrada type="date" value={desde} max={hasta} onChange={(e) => setDesde(e.target.value)} /></Campo>
        <Campo etiqueta="Hasta" className="w-40"><Entrada type="date" value={hasta} min={desde} onChange={(e) => setHasta(e.target.value)} /></Campo>
      </div>
      {q.error && <Aviso>{q.error.message}</Aviso>}
      <Card className="no-imprimir overflow-x-auto">
        <table className="w-full min-w-[720px] text-sm">
          <thead className="bg-fondo text-left text-xs tracking-wide text-tinta-suave uppercase">
            <tr><th className="px-4 py-2">Apertura</th><th className="px-4 py-2">Cierre</th><th className="px-4 py-2">Caja</th><th className="px-4 py-2">Cajero</th><th className="px-4 py-2 text-right">Compr.</th><th className="px-4 py-2 text-right">Efectivo esperado</th><th className="px-4 py-2 text-right">Diferencia</th><th className="px-4 py-2" /></tr>
          </thead>
          <tbody>
            {q.data?.length === 0 && <tr><td colSpan={8} className="px-4 py-6 text-tinta-suave">No hay turnos de caja en esas fechas.</td></tr>}
            {q.data?.map((s) => (
              <tr key={s.id} className={clsx('border-t border-borde', ver === s.id && 'bg-acento-suave/50')}>
                <td className="px-4 py-2 whitespace-nowrap">{horaLima(s.apertura)}</td>
                <td className="px-4 py-2 whitespace-nowrap">{s.cierre ? horaLima(s.cierre) : <span className="text-desocupada">Abierta</span>}</td>
                <td className="px-4 py-2">{s.caja}</td>
                <td className="px-4 py-2">{s.cajero}</td>
                <td className="px-4 py-2 text-right tabular-nums">{s.comprobantes}</td>
                <td className="px-4 py-2 text-right tabular-nums">{s.esperado ? soles(s.esperado) : '—'}</td>
                <td className="px-4 py-2 text-right"><Diferencia monto={s.diferencia} /></td>
                <td className="px-4 py-2 text-right"><Button variante="fantasma" onClick={() => setVer(s.id)}>Liquidación</Button></td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
      {ver !== null && <VistaLiquidacion id={ver} onCerrar={() => setVer(null)} />}
    </div>
  );
}
