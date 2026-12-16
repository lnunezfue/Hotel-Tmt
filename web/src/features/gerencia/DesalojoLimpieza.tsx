import { useState } from 'react';
import clsx from 'clsx';
import { Card } from '../../components/ui/Card';

/** Parte `tiempos` de GET /gerencia/resumen (observaciones 09/12). */
export interface TiemposDesalojo {
  toleranciaMin: number;
  salidas: { total: number; tarde: number; retrasoPromedioMin: number | null; retrasoMaxMin: number | null };
  limpiezas: { total: number; enCurso: number; promedioMin: number | null; maxMin: number | null; demoradas: number };
  fueraDeVentaPromedioMin: number | null;
  porHabitacion: Array<{ sucursalId: number; habitacion: string; salidasTarde: number; minutosRetraso: number; limpiezasDemoradas: number; minutosDeMas: number }>;
  detalle: Array<{
    sucursalId: number; habitacion: string; huesped: string | null; salidaPrevista: string; desalojo: string; desalojadoPor: string | null;
    retrasoMin: number; tarde: boolean;
    limpieza: null | { inicio: string; fin: string | null; minutos: number; esperados: number; demorada: boolean; terminadaPor: string | null };
    /** false: el historial no tiene el cambio de estado del desalojo (datos anteriores al historial). */
    registrada: boolean;
    disponible: string | null; fueraDeVentaMin: number | null;
  }>;
  detalleTotal: number;
}

/** «45 min», «1 h 20 min». */
export const duracion = (m: number) => (Math.abs(m) >= 60 ? `${Math.floor(Math.abs(m) / 60)} h${Math.abs(m) % 60 ? ` ${Math.abs(m) % 60} min` : ''}` : `${Math.abs(m)} min`);
const opcional = (m: number | null) => (m === null ? '—' : duracion(m));

function Dato({ titulo, valor, detalle, alerta }: { titulo: string; valor: string; detalle: string; alerta?: boolean }) {
  return (
    <div className={clsx('flex flex-col gap-0.5 rounded-xl border px-4 py-3', alerta ? 'border-ocupada/40 bg-ocupada/5' : 'border-borde bg-white')}>
      <span className="text-xs text-tinta-suave">{titulo}</span>
      <span className={clsx('text-lg font-semibold tabular-nums', alerta && 'text-ocupada')}>{valor}</span>
      <span className="text-xs text-tinta-suave">{detalle}</span>
    </div>
  );
}

/**
 * Desalojo y limpieza: cuánto se pasan los huéspedes de su salida, cuánto tarda la limpieza frente a lo esperado
 * de la sucursal y cuánto tiempo queda la habitación fuera de venta. Con detalle de cada salida.
 */
export function DesalojoLimpieza({ t, sucursales, unDia }: { t: TiemposDesalojo; sucursales: Array<{ id: number; nombre: string }>; unDia: boolean }) {
  const [soloDemoras, setSoloDemoras] = useState(false);
  const varias = new Set(t.detalle.map((d) => d.sucursalId)).size > 1 || new Set(t.porHabitacion.map((h) => h.sucursalId)).size > 1;
  const sucursal = (id: number) => sucursales.find((s) => s.id === id)?.nombre ?? '';
  const momento = (iso: string) =>
    new Date(iso).toLocaleString('es-PE', { timeZone: 'America/Lima', ...(unDia ? {} : { day: '2-digit', month: 'short' }), hour: '2-digit', minute: '2-digit' });
  const filas = soloDemoras ? t.detalle.filter((d) => d.tarde || d.limpieza?.demorada) : t.detalle;

  return (
    <Card className="flex min-w-0 flex-col gap-4 p-5">
      <div>
        <h2 className="font-semibold">Desalojo y limpieza</h2>
        <p className="text-xs text-tinta-suave">
          Una salida es tarde si pasa de la hora prevista por más de {t.toleranciaMin} min. La limpieza se mide desde que la habitación pasa a limpieza hasta su siguiente cambio de estado.
        </p>
      </div>

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Dato
          titulo="Salidas tarde"
          valor={`${t.salidas.tarde} de ${t.salidas.total}`}
          detalle={t.salidas.tarde ? `Promedio ${opcional(t.salidas.retrasoPromedioMin)} tarde · máx. ${opcional(t.salidas.retrasoMaxMin)}` : 'Todos salieron a tiempo'}
          alerta={t.salidas.tarde > 0}
        />
        <Dato
          titulo="Limpieza promedio"
          valor={opcional(t.limpiezas.promedioMin)}
          detalle={t.limpiezas.maxMin !== null ? `La más larga: ${duracion(t.limpiezas.maxMin)} · ${t.limpiezas.total} limpiezas` : 'Sin limpiezas terminadas'}
        />
        <Dato
          titulo="Limpiezas demoradas"
          valor={`${t.limpiezas.demoradas} de ${t.limpiezas.total}`}
          detalle={t.limpiezas.enCurso ? `${t.limpiezas.enCurso} en curso ahora` : 'Pasaron el tiempo esperado de la sucursal'}
          alerta={t.limpiezas.demoradas > 0}
        />
        <Dato titulo="Fuera de venta tras el desalojo" valor={opcional(t.fueraDeVentaPromedioMin)} detalle="Promedio desde el check-out hasta que queda disponible" />
      </div>

      {t.porHabitacion.length > 0 && (
        <div className="flex flex-col gap-2">
          <h3 className="text-sm font-semibold">Habitaciones con más demora</h3>
          <div className="flex flex-wrap gap-2">
            {t.porHabitacion.map((h) => (
              <span key={`${h.sucursalId}-${h.habitacion}`} className="rounded-lg border border-borde bg-white px-3 py-1.5 text-xs">
                <b className="text-sm">{h.habitacion}</b>
                {varias && <span className="text-tinta-suave"> · {sucursal(h.sucursalId)}</span>}
                {h.salidasTarde > 0 && <span className="ml-2">{h.salidasTarde} {h.salidasTarde === 1 ? 'salida tarde' : 'salidas tarde'} ({duracion(h.minutosRetraso)})</span>}
                {h.limpiezasDemoradas > 0 && <span className="ml-2">{h.limpiezasDemoradas} {h.limpiezasDemoradas === 1 ? 'limpieza demorada' : 'limpiezas demoradas'} (+{duracion(h.minutosDeMas)})</span>}
              </span>
            ))}
          </div>
        </div>
      )}

      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h3 className="text-sm font-semibold">Detalle de salidas</h3>
          <label className="flex items-center gap-1.5 text-xs print:hidden">
            <input type="checkbox" checked={soloDemoras} onChange={(e) => setSoloDemoras(e.target.checked)} /> Solo con demora
          </label>
        </div>
        <div className="max-h-96 overflow-auto">
          <table className="w-full min-w-[720px] text-sm">
            <thead className="sticky top-0 bg-white text-left text-xs text-tinta-suave">
              <tr><th className="py-1.5">Habitación</th><th>Salida prevista</th><th>Desalojo</th><th>Limpieza</th><th>Disponible</th></tr>
            </thead>
            <tbody>
              {filas.map((d) => (
                <tr key={`${d.sucursalId}-${d.habitacion}-${d.desalojo}`} className="border-t border-borde align-top">
                  <td className="py-2 pr-3">
                    <div className="font-semibold">{d.habitacion}{varias && <span className="font-normal text-tinta-suave"> · {sucursal(d.sucursalId)}</span>}</div>
                    {d.huesped && <div className="max-w-[180px] truncate text-xs text-tinta-suave">{d.huesped}</div>}
                  </td>
                  <td className="py-2 pr-3 tabular-nums">{momento(d.salidaPrevista)}</td>
                  <td className="py-2 pr-3">
                    <div className="tabular-nums">{momento(d.desalojo)}</div>
                    <div className={clsx('text-xs', d.tarde ? 'font-semibold text-ocupada' : 'text-tinta-suave')}>
                      {d.tarde ? `${duracion(d.retrasoMin)} tarde` : d.retrasoMin < -t.toleranciaMin ? `${duracion(d.retrasoMin)} antes` : 'a tiempo'}
                      {d.desalojadoPor && <span className="font-normal text-tinta-suave"> · {d.desalojadoPor}</span>}
                    </div>
                  </td>
                  <td className="py-2 pr-3">
                    {d.limpieza ? (
                      <>
                        <div className={clsx('tabular-nums', d.limpieza.demorada && 'font-semibold text-ocupada')}>
                          {duracion(d.limpieza.minutos)} <span className="text-xs font-normal text-tinta-suave">de {d.limpieza.esperados} min</span>
                        </div>
                        <div className="text-xs text-tinta-suave">
                          {d.limpieza.fin ? `terminó ${momento(d.limpieza.fin)}${d.limpieza.terminadaPor ? ` · ${d.limpieza.terminadaPor}` : ''}` : 'en curso'}
                        </div>
                      </>
                    ) : (
                      <span className="text-xs text-tinta-suave">{d.registrada ? 'Sin limpieza' : 'Sin registro'}</span>
                    )}
                  </td>
                  <td className="py-2">
                    {d.disponible ? (
                      <>
                        <div className="tabular-nums">{momento(d.disponible)}</div>
                        <div className="text-xs text-tinta-suave">{duracion(d.fueraDeVentaMin ?? 0)} fuera de venta</div>
                      </>
                    ) : (
                      <span className="text-xs text-tinta-suave" title={d.registrada ? undefined : 'El historial no registra el cambio de estado de este desalojo'}>{d.registrada ? 'Aún no' : 'Sin registro'}</span>
                    )}
                  </td>
                </tr>
              ))}
              {filas.length === 0 && (
                <tr><td colSpan={5} className="py-6 text-center text-tinta-suave">{soloDemoras ? 'Ninguna salida con demora en el periodo.' : 'Sin salidas en el periodo.'}</td></tr>
              )}
            </tbody>
          </table>
        </div>
        {t.detalleTotal > t.detalle.length && <p className="text-xs text-tinta-suave">Se muestran las {t.detalle.length} salidas más recientes de {t.detalleTotal}. Los indicadores cuentan todas.</p>}
      </div>
    </Card>
  );
}
