import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import clsx from 'clsx';
import { api, type SesionCaja } from '../../lib/api';
import { soles } from '../hospedaje/formato';
import { horaCorta, horaLima, hoyLima, sumarDias } from '../reservas/fechas';
import { Card } from '../../components/ui/Card';
import { Button } from '../../components/ui/Button';
import { Aviso, Campo, Entrada, Pildora } from '../../components/ui/form';

type Revision = 'PENDIENTE' | 'CONFORME' | 'OBSERVADA';
interface FilaSesion {
  id: number; caja: string; cajero: string; username: string; apertura: string; cierre: string | null; estado: 'ABIERTA' | 'CERRADA';
  comprobantes: number; esperado: string | null; declarado: string | null; diferencia: string | null; revision: Revision | null;
}
export interface DetalleDinero {
  ingresosPorConcepto: Array<{ concepto: string; monto: string }>;
  ventasPorRubro: Array<{ rubro: string; monto: string }>;
  egresos: Array<{ fecha: string; concepto: string; descripcion: string | null; documento: string | null; usuario: string; monto: string }>;
  comprobantesPorSerie: Array<{ serie: string; tipo: string; desde: string; hasta: string; cantidad: number; anulados: number; total: string }>;
}
export interface Liquidacion extends Omit<SesionCaja, 'cierre' | 'esperado' | 'declarado' | 'diferencia'>, DetalleDinero {
  numero: string; empresa: string; ruc: string; sucursal: string;
  cierre: string | null; esperado: string | null; declarado: string | null; diferencia: string | null; justificacion: string | null;
  resumenEfectivo: null | { fondo: string; ingresos: string; egresos: string; esperado: string | null };
  denominaciones: Array<{ denominacion: string; tipo: 'BILLETE' | 'MONEDA'; cantidad: number; subtotal: string }>;
  arqueo: Array<{ metodo: string; esperado: string; declarado: string; diferencia: string }>;
  comprobantes: Array<{ id: number; numero: string; tipo: string; cliente: string; total: string; estado: string; hora: string }>;
  revision: null | { estado: Revision; revisor: string | null; fecha: string | null; comentario: string | null; puedoRevisar: boolean };
}

/** Faltante en rojo, sobrante en ámbar, exacto en verde; el texto dice cuál es (no solo el color). */
export function Diferencia({ monto }: { monto: string | number | null }) {
  if (monto === null) return <span className="text-tinta-suave">—</span>;
  const n = Number(monto);
  if (Math.abs(n) < 0.005) return <span className="font-semibold text-desocupada">Cuadra</span>;
  return <span className={clsx('font-semibold tabular-nums', n < 0 ? 'text-ocupada' : 'text-limpieza')}>{n < 0 ? 'Falta' : 'Sobra'} {soles(Math.abs(n))}</span>;
}

export function PildoraRevision({ estado }: { estado: Revision | null }) {
  if (!estado) return <span className="text-xs text-tinta-suave">Turno abierto</span>;
  const estilo = { PENDIENTE: 'bg-limpieza/10 text-limpieza', CONFORME: 'bg-desocupada/10 text-desocupada', OBSERVADA: 'bg-ocupada/10 text-ocupada' }[estado];
  return <Pildora className={estilo}>{{ PENDIENTE: 'Por revisar', CONFORME: 'Conforme', OBSERVADA: 'Observada' }[estado]}</Pildora>;
}

/** Sección numerada del documento. */
export function Seccion({ n, titulo, children }: { n: string; titulo: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2 break-inside-avoid">
      <h3 className="border-b border-tinta/20 pb-1 text-sm font-bold tracking-wide uppercase">{n}. {titulo}</h3>
      {children}
    </section>
  );
}

export function Tabla({ cabeza, filas, pie }: { cabeza: Array<string | [string, 'derecha']>; filas: ReactNode[][]; pie?: ReactNode[] }) {
  const der = (i: number) => Array.isArray(cabeza[i]);
  return (
    <table className="w-full text-sm">
      <thead className="text-left text-xs tracking-wide text-tinta-suave uppercase">
        <tr>{cabeza.map((c, i) => <th key={i} className={clsx('py-1 pr-2', der(i) && 'text-right')}>{Array.isArray(c) ? c[0] : c}</th>)}</tr>
      </thead>
      <tbody>{filas.map((f, i) => <tr key={i} className="border-t border-borde">{f.map((x, j) => <td key={j} className={clsx('py-1 pr-2', der(j) && 'text-right tabular-nums')}>{x}</td>)}</tr>)}</tbody>
      {pie && <tfoot><tr className="border-t-2 border-tinta/20 font-semibold">{pie.map((x, j) => <td key={j} className={clsx('py-1 pr-2', der(j) && 'text-right tabular-nums')}>{x}</td>)}</tr></tfoot>}
    </table>
  );
}

const suma = (xs: Array<{ monto: string }>) => xs.reduce((a, x) => a + Math.round(Number(x.monto) * 100), 0) / 100;

/** Ingresos, ventas por rubro, egresos con sustento y comprobantes por serie: lo que justifica el dinero. */
export function SeccionesDinero({ d, desde }: { d: DetalleDinero; desde: number }) {
  const romano = (i: number) => ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X'][i];
  return (
    <>
      <Seccion n={romano(desde)} titulo="Ingresos por concepto">
        {d.ingresosPorConcepto.length === 0 ? <p className="text-sm text-tinta-suave">Sin ingresos.</p> : (
          <Tabla cabeza={['Concepto', ['Monto', 'derecha']]} filas={d.ingresosPorConcepto.map((x) => [x.concepto, soles(x.monto)])} pie={['Total ingresos', soles(suma(d.ingresosPorConcepto))]} />
        )}
        {d.ventasPorRubro.length > 0 && (
          <p className="text-xs text-tinta-suave">Ventas por rubro: {d.ventasPorRubro.map((x) => `${x.rubro} ${soles(x.monto)}`).join(' · ')}</p>
        )}
      </Seccion>
      <Seccion n={romano(desde + 1)} titulo="Egresos con su sustento">
        {d.egresos.length === 0 ? <p className="text-sm text-tinta-suave">Sin egresos.</p> : (
          <Tabla
            cabeza={['Hora', 'Concepto', 'Detalle', 'Documento', ['Monto', 'derecha']]}
            filas={d.egresos.map((e) => [horaCorta(e.fecha), e.concepto, e.descripcion ?? '', e.documento ? <span className="font-mono">{e.documento}</span> : <span className="text-ocupada">Sin sustento</span>, soles(e.monto)])}
            pie={['Total egresos', '', '', '', soles(suma(d.egresos))]}
          />
        )}
      </Seccion>
      <Seccion n={romano(desde + 2)} titulo="Comprobantes emitidos">
        {d.comprobantesPorSerie.length === 0 ? <p className="text-sm text-tinta-suave">No se emitieron comprobantes.</p> : (
          <Tabla
            cabeza={['Serie', 'Tipo', 'Del', 'Al', ['Cantidad', 'derecha'], ['Anulados', 'derecha'], ['Total', 'derecha']]}
            filas={d.comprobantesPorSerie.map((x) => [<b key="s" className="font-mono">{x.serie}</b>, x.tipo, <span key="d" className="font-mono">{x.desde}</span>, <span key="h" className="font-mono">{x.hasta}</span>, x.cantidad, x.anulados, soles(x.total)])}
            pie={['Total', '', '', '', d.comprobantesPorSerie.reduce((a, x) => a + x.cantidad, 0), d.comprobantesPorSerie.reduce((a, x) => a + x.anulados, 0), soles(d.comprobantesPorSerie.reduce((a, x) => a + Number(x.total), 0))]}
          />
        )}
      </Seccion>
    </>
  );
}

/** Revisión del supervisor (D12): conforme o con observación. */
function Revisar({ id }: { id: number }) {
  const qc = useQueryClient();
  const [comentario, setComentario] = useState('');
  const revisar = useMutation({
    mutationFn: (estado: 'CONFORME' | 'OBSERVADA') => api<Liquidacion>(`/caja/sesiones/${id}/revision`, { method: 'PATCH', body: JSON.stringify({ estado, comentario: comentario.trim() || null }) }),
    onSuccess: (l) => { qc.setQueryData(['caja', 'liquidacion', id], l); qc.invalidateQueries({ queryKey: ['caja', 'sesiones'] }); qc.invalidateQueries({ queryKey: ['caja', 'diaria'] }); setComentario(''); },
  });
  return (
    <div className="no-imprimir flex flex-col gap-2 rounded-lg border border-acento/40 bg-acento-suave/40 p-3">
      <span className="text-sm font-semibold">Revisión del supervisor</span>
      <textarea className="min-h-14 w-full rounded-lg border border-borde bg-white px-3 py-2 text-sm" maxLength={500} value={comentario} onChange={(e) => setComentario(e.target.value)} placeholder="Comentario (obligatorio para observar)" />
      {revisar.error && <Aviso>{revisar.error.message}</Aviso>}
      <div className="flex flex-wrap gap-2">
        <Button variante="primario" disabled={revisar.isPending} onClick={() => revisar.mutate('CONFORME')}>Dar conformidad</Button>
        <Button disabled={revisar.isPending || comentario.trim().length < 10} onClick={() => revisar.mutate('OBSERVADA')}>Observar</Button>
      </div>
      <span className="text-xs text-tinta-suave">La conformidad es definitiva: después la liquidación ya no se modifica.</span>
    </div>
  );
}

/** Liquidación de caja formal (D13): documento numerado con secciones, revisión y firmas. */
export function VistaLiquidacion({ id, onCerrar }: { id: number; onCerrar?: () => void }) {
  const q = useQuery({ queryKey: ['caja', 'liquidacion', id], queryFn: () => api<Liquidacion>(`/caja/sesiones/${id}/liquidacion`) });
  const ref = useRef<HTMLDivElement>(null);
  const cargada = !!q.data;
  // Se abre debajo de la lista: se lleva a la vista para que se note que apareció.
  useEffect(() => { if (cargada) ref.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }); }, [cargada, id]);
  if (q.error) return <Aviso>{q.error.message}</Aviso>;
  const l = q.data;
  if (!l) return <p className="text-sm text-tinta-suave">Cargando liquidación…</p>;
  const e = l.resumenEfectivo;

  return (
    <Card ref={ref} className="imprimible flex scroll-mt-4 flex-col gap-5 p-6">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b-2 border-tinta pb-3">
        <div>
          <div className="text-sm font-semibold">{l.empresa} · RUC {l.ruc}</div>
          <div className="text-xs text-tinta-suave">{l.sucursal}</div>
          <h2 className="mt-2 text-xl font-bold">Liquidación de caja N.º {l.numero}</h2>
          <p className="text-sm text-tinta-suave">{l.caja.nombre} · Cajero: {l.usuario}</p>
          <p className="text-sm text-tinta-suave">Apertura {horaLima(l.apertura)} · {l.cierre ? `Cierre ${horaLima(l.cierre)}` : 'Turno abierto'}</p>
        </div>
        <div className="flex flex-col items-end gap-2">
          <PildoraRevision estado={l.revision?.estado ?? null} />
          <div className="no-imprimir flex gap-2">
            <Button onClick={() => window.print()}>Imprimir / PDF</Button>
            {onCerrar && <Button variante="fantasma" onClick={onCerrar}>Cerrar</Button>}
          </div>
        </div>
      </div>

      <Seccion n="I" titulo="Resumen del efectivo">
        {e ? (
          <Tabla
            cabeza={['Concepto', ['Monto', 'derecha']]}
            filas={[
              ['Fondo de apertura', soles(e.fondo)],
              ['(+) Ingresos en efectivo', soles(e.ingresos)],
              ['(−) Egresos en efectivo', soles(e.egresos)],
              [<b key="e">Efectivo esperado</b>, <b key="v">{e.esperado ? soles(e.esperado) : '—'}</b>],
              ['Efectivo contado', l.declarado ? soles(l.declarado) : '—'],
            ]}
            pie={['Diferencia', <Diferencia key="d" monto={l.diferencia} />]}
          />
        ) : (
          <p className="text-sm text-tinta-suave">Turno abierto: el resumen se ve al cerrar la caja.</p>
        )}
      </Seccion>

      <Seccion n="II" titulo="Arqueo del efectivo por denominación">
        {l.denominaciones.length === 0 ? (
          <p className="text-sm text-tinta-suave">{l.cierre ? 'Turno cerrado antes del conteo por denominación.' : 'Se registra al cerrar la caja.'}</p>
        ) : (
          <Tabla
            cabeza={['Denominación', 'Tipo', ['Cantidad', 'derecha'], ['Subtotal', 'derecha']]}
            filas={l.denominaciones.map((x) => [soles(x.denominacion), x.tipo === 'BILLETE' ? 'Billete' : 'Moneda', x.cantidad, soles(x.subtotal)])}
            pie={['Total contado', '', l.denominaciones.reduce((a, x) => a + x.cantidad, 0), soles(l.denominaciones.reduce((a, x) => a + Number(x.subtotal), 0))]}
          />
        )}
      </Seccion>

      <Seccion n="III" titulo="Arqueo por medio de pago">
        {l.arqueo.length === 0 ? <p className="text-sm text-tinta-suave">Se registra al cerrar la caja.</p> : (
          <Tabla cabeza={['Medio', ['Esperado', 'derecha'], ['Declarado', 'derecha'], ['Diferencia', 'derecha']]} filas={l.arqueo.map((a) => [a.metodo, soles(a.esperado), soles(a.declarado), <Diferencia key="d" monto={a.diferencia} />])} />
        )}
      </Seccion>

      <SeccionesDinero d={l} desde={3} />

      <Seccion n="VII" titulo="Justificación de diferencias">
        <p className="text-sm">{l.justificacion ?? <span className="text-tinta-suave">{l.cierre ? 'Sin diferencias que justificar.' : '—'}</span>}</p>
      </Seccion>

      <Seccion n="VIII" titulo="Revisión">
        {!l.revision ? <p className="text-sm text-tinta-suave">El turno se revisa después del cierre.</p> : (
          <div className="flex flex-col gap-1 text-sm">
            <div className="flex items-center gap-2"><PildoraRevision estado={l.revision.estado} />{l.revision.revisor && <span>por {l.revision.revisor}{l.revision.fecha ? ` · ${horaLima(l.revision.fecha)}` : ''}</span>}</div>
            {l.revision.comentario && <p>«{l.revision.comentario}»</p>}
          </div>
        )}
        {l.revision?.puedoRevisar && <Revisar id={l.id} />}
      </Seccion>

      <div className="mt-8 grid grid-cols-2 gap-12 text-center text-xs text-tinta-suave">
        <div className="border-t border-tinta/50 pt-1">{l.usuario}<br />Cajero(a)</div>
        <div className="border-t border-tinta/50 pt-1">{l.revision?.revisor ?? ' '}<br />Supervisor(a)</div>
      </div>
    </Card>
  );
}

/** Turnos de caja de un rango de fechas. Sin reporte.ver ni supervisión, la API devuelve solo los propios. */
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
        <table className="w-full min-w-[820px] text-sm">
          <thead className="bg-fondo text-left text-xs tracking-wide text-tinta-suave uppercase">
            <tr><th className="px-4 py-2">N.º</th><th className="px-4 py-2">Apertura</th><th className="px-4 py-2">Cierre</th><th className="px-4 py-2">Caja</th><th className="px-4 py-2">Cajero</th><th className="px-4 py-2 text-right">Compr.</th><th className="px-4 py-2 text-right">Diferencia</th><th className="px-4 py-2">Revisión</th><th className="px-4 py-2" /></tr>
          </thead>
          <tbody>
            {q.data?.length === 0 && <tr><td colSpan={9} className="px-4 py-6 text-tinta-suave">No hay turnos de caja en esas fechas.</td></tr>}
            {q.data?.map((s) => (
              <tr key={s.id} className={clsx('border-t border-borde', ver === s.id && 'bg-acento-suave/50')}>
                <td className="px-4 py-2 font-mono text-xs">LIQ-{String(s.id).padStart(6, '0')}</td>
                <td className="px-4 py-2 whitespace-nowrap">{horaLima(s.apertura)}</td>
                <td className="px-4 py-2 whitespace-nowrap">{s.cierre ? horaLima(s.cierre) : <span className="text-desocupada">Abierta</span>}</td>
                <td className="px-4 py-2">{s.caja}</td>
                <td className="px-4 py-2">{s.cajero}</td>
                <td className="px-4 py-2 text-right tabular-nums">{s.comprobantes}</td>
                <td className="px-4 py-2 text-right"><Diferencia monto={s.diferencia} /></td>
                <td className="px-4 py-2"><PildoraRevision estado={s.revision} /></td>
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
