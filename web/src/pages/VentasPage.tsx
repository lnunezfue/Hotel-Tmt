import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import clsx from 'clsx';
import { api } from '../lib/api';
import { Card } from '../components/ui/Card';
import { Button } from '../components/ui/Button';
import { Aviso, Entrada, PanelLateral, Pildora, Selector } from '../components/ui/form';
import { VistaComprobante } from '../features/estancias/VistaComprobante';
import { fechaCorta, soles } from '../features/hospedaje/formato';
import { hoyLima, sumarDias } from '../features/reservas/fechas';
import { PanelNota } from '../features/facturacion/PanelNota';
import { puede, useSesion } from '../features/auth/sesion';
import type { Comprobante } from '../lib/api';

interface Venta {
  id: number; tipo: string; tipoNombre: string; numero: string; fecha: string; hora: string; cliente: string; documento: string;
  total: string; estadoSunat: string; metodos: string[]; usuario: string;
}
interface Ventas {
  filas: Venta[];
  truncado: boolean;
  resumen: { cantidad: number; total: string; anulados: number; porTipo: Array<{ codigo: string; nombre: string; cantidad: number; total: string }> };
}

const ESTADOS: Record<string, { texto: string; clase: string }> = {
  PENDIENTE: { texto: 'Pendiente de envío', clase: 'bg-reservada/10 text-reservada' },
  ENVIADO: { texto: 'Enviado', clase: 'bg-confirmada/10 text-confirmada' },
  ACEPTADO: { texto: 'Aceptado', clase: 'bg-desocupada/10 text-desocupada' },
  OBSERVADO: { texto: 'Observado', clase: 'bg-limpieza/10 text-limpieza' },
  RECHAZADO: { texto: 'Rechazado', clase: 'bg-ocupada/10 text-ocupada' },
  ANULADO: { texto: 'Anulado', clase: 'bg-mantenimiento/10 text-mantenimiento' },
  POR_ANULAR: { texto: 'Por anular', clase: 'bg-mantenimiento/10 text-mantenimiento' },
  NO_APLICA: { texto: 'Interno', clase: 'bg-fondo text-tinta-suave' },
};
const TIPO_CORTO: Record<string, string> = { BOLETA: 'Boleta', FACTURA: 'Factura', INTERNO: 'Nota interna', NOTA_CREDITO: 'Nota de crédito', NOTA_DEBITO: 'Nota de débito' };

const RAPIDOS = [
  { texto: 'Hoy', dias: 0 },
  { texto: '7 días', dias: 6 },
  { texto: '30 días', dias: 29 },
];

function exportar(v: Ventas, desde: string, hasta: string) {
  const filas = [
    ['Fecha', 'Hora', 'Tipo', 'Número', 'Cliente', 'Documento', 'Pago', 'Total (S/)', 'Estado SUNAT', 'Usuario'],
    ...v.filas.map((f) => [f.fecha, f.hora, TIPO_CORTO[f.tipo] ?? f.tipo, f.numero, f.cliente, f.documento, f.metodos.join(' + '), f.total, ESTADOS[f.estadoSunat]?.texto ?? f.estadoSunat, f.usuario]),
  ];
  const csv = '﻿' + filas.map((f) => f.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(';')).join('\r\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  a.download = `ventas_${desde}_${hasta}.csv`;
  a.click();
  URL.revokeObjectURL(a.href);
}

/** Notas emitidas sobre el comprobante (o el comprobante que modifica) y, con permiso, la emisión de una nueva. */
function Relacionados({ id, onVer }: { id: number; onVer: (id: number) => void }) {
  const { data: sesion } = useSesion();
  const q = useQuery({ queryKey: ['comprobantes', id], queryFn: () => api<Comprobante>(`/comprobantes/${id}`) });
  const c = q.data;
  if (!c) return null;
  return (
    <div className="no-imprimir flex flex-col gap-2">
      {c.referencia && <Button variante="fantasma" onClick={() => onVer(c.referencia!.id)}>Ver {TIPO_CORTO[c.referencia.tipo]?.toLowerCase()} {c.referencia.numero}</Button>}
      {c.notas.length > 0 && (
        <div className="flex flex-col gap-1 text-sm">
          <span className="text-xs font-medium text-tinta-suave">Notas emitidas</span>
          {c.notas.map((n) => (
            <button key={n.id} onClick={() => onVer(n.id)} className="flex justify-between rounded-md border border-borde px-3 py-1.5 text-left hover:bg-fondo">
              <span>{TIPO_CORTO[n.tipo]} <span className="font-mono">{n.numero}</span></span>
              <span className="tabular-nums">{n.tipo === 'NOTA_CREDITO' ? '−' : '+'}{soles(n.total)}</span>
            </button>
          ))}
        </div>
      )}
      {(c.tipo === 'FACTURA' || c.tipo === 'BOLETA') && puede(sesion, 'comprobante.anular') && !['ANULADO', 'RECHAZADO', 'POR_ANULAR'].includes(c.estadoSunat) && (
        <PanelNota key={id} comprobanteId={id} onEmitida={onVer} />
      )}
    </div>
  );
}

/** Ventas y comprobantes de la sucursal (RF-REP-05): lo emitido en el periodo, con su pago y su estado ante SUNAT. */
export function VentasPage() {
  const hoy = hoyLima();
  const [desde, setDesde] = useState(hoy);
  const [hasta, setHasta] = useState(hoy);
  const [tipo, setTipo] = useState('');
  const [estado, setEstado] = useState('');
  const [buscar, setBuscar] = useState('');
  const [ver, setVer] = useState<number | null>(null);
  const params = new URLSearchParams({ desde, hasta, ...(tipo && { tipo }), ...(estado && { estado }), ...(buscar.trim() && { q: buscar.trim() }) });
  const q = useQuery({ queryKey: ['comprobantes', 'ventas', params.toString()], queryFn: () => api<Ventas>(`/comprobantes/ventas?${params}`), placeholderData: (p) => p });
  const v = q.data;

  return (
    <div className="flex flex-col gap-5">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="text-xs text-tinta-suave">Hotel / Ventas</div>
          <h1 className="text-2xl font-bold">Ventas y comprobantes</h1>
          <p className="mt-1 text-sm text-tinta-suave">Boletas, facturas, notas de crédito y débito, y notas internas. Clic en una fila para ver o reimprimir el comprobante; desde ahí se emite una nota de crédito o débito.</p>
        </div>
        <Button disabled={!v?.filas.length} onClick={() => v && exportar(v, desde, hasta)}>Exportar Excel (CSV)</Button>
      </header>

      <Card className="flex flex-wrap items-end gap-3 p-4">
        <div className="flex flex-col gap-1 text-sm">
          <span className="text-xs font-medium text-tinta-suave">Periodo</span>
          <div className="flex flex-wrap items-center gap-2">
            <div className="w-40"><Entrada type="date" value={desde} max={hasta} onChange={(e) => e.target.value && setDesde(e.target.value)} aria-label="Desde" /></div>
            <span className="text-tinta-suave">a</span>
            <div className="w-40"><Entrada type="date" value={hasta} min={desde} max={hoy} onChange={(e) => e.target.value && setHasta(e.target.value)} aria-label="Hasta" /></div>
            {RAPIDOS.map((r) => (
              <button key={r.texto} onClick={() => { setDesde(sumarDias(hoy, -r.dias)); setHasta(hoy); }} className={clsx('rounded-md border px-2 py-1 text-xs', desde === sumarDias(hoy, -r.dias) && hasta === hoy ? 'border-tinta bg-tinta text-white' : 'border-borde bg-white text-tinta-suave hover:text-tinta')}>
                {r.texto}
              </button>
            ))}
          </div>
        </div>
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-xs font-medium text-tinta-suave">Tipo</span>
          <Selector value={tipo} onChange={(e) => setTipo(e.target.value)}>
            <option value="">Todos</option>
            {['BOLETA', 'FACTURA', 'INTERNO', 'NOTA_CREDITO', 'NOTA_DEBITO'].map((t) => <option key={t} value={t}>{TIPO_CORTO[t]}</option>)}
          </Selector>
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-xs font-medium text-tinta-suave">Estado ante SUNAT</span>
          <Selector value={estado} onChange={(e) => setEstado(e.target.value)}>
            <option value="">Todos</option>
            {Object.entries(ESTADOS).map(([k, e]) => <option key={k} value={k}>{e.texto}</option>)}
          </Selector>
        </label>
        <div className="min-w-48 flex-1"><Entrada placeholder="Cliente, documento o número" value={buscar} onChange={(e) => setBuscar(e.target.value)} aria-label="Buscar comprobantes" /></div>
      </Card>

      {q.error && <Aviso>{q.error.message}</Aviso>}
      {v && (
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <Card className="p-4"><div className="text-2xl font-bold tabular-nums">{soles(v.resumen.total)}</div><div className="text-xs text-tinta-suave">Total vendido ({v.resumen.cantidad} comprobantes)</div></Card>
          {v.resumen.porTipo.slice(0, 3).map((t) => (
            <Card key={t.codigo} className="p-4"><div className="text-2xl font-bold tabular-nums">{t.cantidad}</div><div className="text-xs text-tinta-suave">{TIPO_CORTO[t.codigo] ?? t.nombre} · {soles(t.total)}</div></Card>
          ))}
        </div>
      )}

      <Card className={clsx('overflow-x-auto transition-opacity', q.isFetching && 'opacity-60')}>
        <table className="w-full min-w-[860px] text-sm">
          <thead className="bg-fondo text-left text-xs tracking-wide text-tinta-suave uppercase">
            <tr>
              <th className="px-4 py-2.5">Fecha</th><th>Comprobante</th><th>Cliente</th><th>Pago</th><th className="text-right">Total</th><th className="px-4">Estado SUNAT</th>
            </tr>
          </thead>
          <tbody>
            {v?.filas.map((f) => (
              <tr key={f.id} onClick={() => setVer(f.id)} className={clsx('cursor-pointer border-t border-borde hover:bg-fondo', ver === f.id && 'bg-acento-suave/40')}>
                <td className="px-4 py-2.5 tabular-nums"><div>{fechaCorta(f.fecha)}</div><div className="text-xs text-tinta-suave">{f.hora} · {f.usuario}</div></td>
                <td><div className="font-mono font-medium">{f.numero}</div><div className="text-xs text-tinta-suave">{TIPO_CORTO[f.tipo] ?? f.tipoNombre}</div></td>
                <td><div className="max-w-64 truncate">{f.cliente}</div><div className="text-xs text-tinta-suave">{f.documento}</div></td>
                <td className="text-xs">{f.metodos.join(' + ') || '—'}</td>
                <td className="text-right font-semibold tabular-nums">{soles(f.total)}</td>
                <td className="px-4"><Pildora className={ESTADOS[f.estadoSunat]?.clase ?? 'bg-fondo'}>{ESTADOS[f.estadoSunat]?.texto ?? f.estadoSunat}</Pildora></td>
              </tr>
            ))}
            {v && v.filas.length === 0 && (
              <tr><td colSpan={6} className="px-4 py-10 text-center text-tinta-suave">No hay comprobantes con estos filtros. Prueba con otro periodo.</td></tr>
            )}
            {!v && !q.error && [0, 1, 2, 3, 4].map((i) => <tr key={i}><td colSpan={6} className="px-4 py-2"><div className="h-8 animate-pulse rounded bg-fondo" /></td></tr>)}
          </tbody>
        </table>
        {v?.truncado && <p className="border-t border-borde px-4 py-2 text-xs text-tinta-suave">Se muestran los 1 000 más recientes; acota el periodo para ver el resto.</p>}
      </Card>
      <p className="text-xs text-tinta-suave">Los comprobantes electrónicos quedan «Pendiente de envío» hasta que se active el envío a SUNAT (fase F3); las notas internas no van a SUNAT.</p>

      <PanelLateral titulo="Comprobante" abierto={ver !== null} onCerrar={() => setVer(null)}>
        {ver !== null && (
          <div className="flex flex-col gap-3">
            <VistaComprobante id={ver} />
            <Button onClick={() => window.print()}>Imprimir</Button>
            <Relacionados id={ver} onVer={setVer} />
          </div>
        )}
      </PanelLateral>
    </div>
  );
}
