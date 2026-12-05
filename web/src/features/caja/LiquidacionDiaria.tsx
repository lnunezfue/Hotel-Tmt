import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../lib/api';
import { soles, fechaCorta } from '../hospedaje/formato';
import { horaLima, hoyLima } from '../reservas/fechas';
import { Card } from '../../components/ui/Card';
import { Button } from '../../components/ui/Button';
import { Aviso, Campo, Entrada } from '../../components/ui/form';
import { Diferencia, PildoraRevision, Seccion, SeccionesDinero, Tabla, VistaLiquidacion, type DetalleDinero } from './TurnosAnteriores';

interface Dia extends DetalleDinero {
  empresa: string; ruc: string; sucursal: string; fecha: string;
  turnos: Array<{
    id: number; numero: string; caja: string; cajero: string; apertura: string; cierre: string | null; estado: 'ABIERTA' | 'CERRADA';
    fondo: string; esperado: string | null; declarado: string | null; diferencia: string | null; justificacion: string | null;
    revision: 'PENDIENTE' | 'CONFORME' | 'OBSERVADA' | null; revisor: string | null;
  }>;
  totales: { turnos: number; abiertos: number; pendientesRevision: number; fondos: string; efectivoEsperado: string; efectivoContado: string; diferencia: string; ventas: string };
  porMetodo: Array<{ codigo: string; metodo: string; efectivo: boolean; ingresos: string; egresos: string; neto: string }>;
}

/** Liquidación diaria de caja (D14): el dinero del día justificado turno por turno y documento por documento. */
export function LiquidacionDiaria() {
  const [fecha, setFecha] = useState(hoyLima());
  const [ver, setVer] = useState<number | null>(null);
  const q = useQuery({ queryKey: ['caja', 'diaria', fecha], queryFn: () => api<Dia>(`/caja/liquidacion-diaria?fecha=${fecha}`), enabled: fecha !== '' });
  const d = q.data;

  return (
    <div className="flex flex-col gap-4">
      <div className="no-imprimir flex flex-wrap items-end gap-3">
        <Campo etiqueta="Día" className="w-44"><Entrada type="date" value={fecha} max={hoyLima()} onChange={(e) => { setFecha(e.target.value); setVer(null); }} /></Campo>
        <Button disabled={!d} onClick={() => window.print()}>Imprimir / PDF</Button>
      </div>
      {q.error && <Aviso>{q.error.message}</Aviso>}
      {d && (d.totales.abiertos > 0 || d.totales.pendientesRevision > 0) && (
        <Aviso tipo="info">
          {d.totales.abiertos > 0 && `${d.totales.abiertos} ${d.totales.abiertos === 1 ? 'turno sigue abierto' : 'turnos siguen abiertos'}. `}
          {d.totales.pendientesRevision > 0 && `${d.totales.pendientesRevision} ${d.totales.pendientesRevision === 1 ? 'liquidación espera' : 'liquidaciones esperan'} la conformidad del supervisor.`}
        </Aviso>
      )}

      {d && ver === null && (
        <Card className="imprimible flex flex-col gap-5 p-6">
          <div className="border-b-2 border-tinta pb-3">
            <div className="text-sm font-semibold">{d.empresa} · RUC {d.ruc}</div>
            <div className="text-xs text-tinta-suave">{d.sucursal}</div>
            <h2 className="mt-2 text-xl font-bold">Liquidación diaria de caja · {fechaCorta(d.fecha)}</h2>
          </div>

          <Seccion n="I" titulo="Turnos del día">
            {d.turnos.length === 0 ? <p className="text-sm text-tinta-suave">No se abrió caja ese día.</p> : (
              <Tabla
                cabeza={['N.º', 'Caja · cajero', 'Horario', ['Fondo', 'derecha'], ['Esperado', 'derecha'], ['Contado', 'derecha'], ['Diferencia', 'derecha'], 'Revisión']}
                filas={d.turnos.map((t) => [
                  <button key="n" className="font-mono text-xs text-acento hover:underline" onClick={() => setVer(t.id)}>{t.numero}</button>,
                  <span key="c">{t.caja}<br /><span className="text-xs text-tinta-suave">{t.cajero}</span></span>,
                  <span key="h" className="text-xs whitespace-nowrap">{horaLima(t.apertura)}<br />{t.cierre ? horaLima(t.cierre) : 'abierta'}</span>,
                  soles(t.fondo),
                  t.esperado ? soles(t.esperado) : '—',
                  t.declarado ? soles(t.declarado) : '—',
                  <span key="d"><Diferencia monto={t.diferencia} />{t.justificacion && <span className="block text-xs font-normal text-tinta-suave">{t.justificacion}</span>}</span>,
                  <PildoraRevision key="r" estado={t.revision} />,
                ])}
                pie={['Total', '', '', soles(d.totales.fondos), soles(d.totales.efectivoEsperado), soles(d.totales.efectivoContado), <Diferencia key="d" monto={d.totales.diferencia} />, '']}
              />
            )}
          </Seccion>

          <Seccion n="II" titulo="Totales por medio de pago">
            {d.porMetodo.length === 0 ? <p className="text-sm text-tinta-suave">Sin movimientos.</p> : (
              <Tabla
                cabeza={['Medio', ['Ingresos', 'derecha'], ['Egresos', 'derecha'], ['Neto', 'derecha']]}
                filas={d.porMetodo.map((m) => [m.metodo, soles(m.ingresos), soles(m.egresos), soles(m.neto)])}
                pie={['Total', soles(d.porMetodo.reduce((a, m) => a + Number(m.ingresos), 0)), soles(d.porMetodo.reduce((a, m) => a + Number(m.egresos), 0)), soles(d.porMetodo.reduce((a, m) => a + Number(m.neto), 0))]}
              />
            )}
          </Seccion>

          <SeccionesDinero d={d} desde={2} />

          <div className="mt-8 grid grid-cols-2 gap-12 text-center text-xs text-tinta-suave">
            <div className="border-t border-tinta/50 pt-1">Elaborado por</div>
            <div className="border-t border-tinta/50 pt-1">Revisado por (administración)</div>
          </div>
        </Card>
      )}
      {ver !== null && <VistaLiquidacion id={ver} onCerrar={() => setVer(null)} />}
    </div>
  );
}
