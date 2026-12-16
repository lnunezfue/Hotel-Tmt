import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import clsx from 'clsx';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { api } from '../lib/api';
import { Card } from '../components/ui/Card';
import { Aviso } from '../components/ui/form';
import { soles } from '../features/hospedaje/formato';
import { diaCorto, hoyLima, sumarDias } from '../features/reservas/fechas';
import { DesalojoLimpieza, type TiemposDesalojo } from '../features/gerencia/DesalojoLimpieza';

/** Respuesta de GET /gerencia/resumen (spec 2026-11-30 · panel gerencial). */
interface Fila { nombre: string; total: string; cantidad: number }
interface Resumen {
  periodo: { desde: string; hasta: string; dias: number; anterior: { desde: string; hasta: string }; corte?: string | null };
  sucursal: 'todas' | number;
  sucursales: Array<{ id: number; nombre: string }>;
  generado: string;
  indicadores: {
    ventas: string; hospedaje: string; comprobantes: number; ticketPromedio: string; estadias: number; ocupacion: number;
    tarifaMedia: string; revpar: string; rotacion: number; estadiaPromedioHoras: number; habitaciones: number;
  };
  variacion: Record<string, number | null>;
  serieDiaria: Array<{ fecha: string; ventas: string; estadias: number }>;
  llegadasPorHora: Array<{ hora: number; estadias: number }>;
  porMetodo: Fila[];
  porCanal: Fila[];
  porTipoHabitacion: Fila[];
  porTurno: Array<{ nombre: string; cantidad: number }>;
  porComprobante: Fila[];
  sunat: Array<{ estado: string; nombre: string; total: string; cantidad: number }>;
  porSucursal: Array<{ id: number; nombre: string; habitaciones: number; ventas: string; estadias: number; ocupacion: number; tarifaMedia: string; revpar: string }>;
  cajas: { cerradas: number; cuadradas: number; diferencia: string };
  /** Desalojo y limpieza (observaciones 09/12). */
  tiempos: TiemposDesalojo;
}

type Periodo = 'hoy' | '7' | '30' | 'mes' | 'mesAnterior';
const PERIODOS: Array<{ id: Periodo; texto: string }> = [
  { id: 'hoy', texto: 'Hoy' },
  { id: '7', texto: '7 días' },
  { id: '30', texto: '30 días' },
  { id: 'mes', texto: 'Este mes' },
  { id: 'mesAnterior', texto: 'Mes anterior' },
];

function rango(p: Periodo): { desde: string; hasta: string } {
  const hoy = hoyLima();
  const primero = `${hoy.slice(0, 8)}01`;
  switch (p) {
    case 'hoy': return { desde: hoy, hasta: hoy };
    case '7': return { desde: sumarDias(hoy, -6), hasta: hoy };
    case '30': return { desde: sumarDias(hoy, -29), hasta: hoy };
    case 'mes': return { desde: primero, hasta: hoy };
    case 'mesAnterior': {
      const fin = sumarDias(primero, -1);
      return { desde: `${fin.slice(0, 8)}01`, hasta: fin };
    }
  }
}

const MESES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'set', 'oct', 'nov', 'dic'];
const fechaLarga = (f: string) => `${Number(f.slice(8, 10))} ${MESES[Number(f.slice(5, 7)) - 1]}`;
const rangoTexto = (d: string, h: string) => (d === h ? fechaLarga(d) : `${fechaLarga(d)} – ${fechaLarga(h)}`);
const entero = (n: number) => n.toLocaleString('es-PE');
const decimal = (n: number, dec = 1) => n.toLocaleString('es-PE', { minimumFractionDigits: dec, maximumFractionDigits: dec });
const solesCortos = (n: number) => (n >= 1000 ? `S/ ${decimal(n / 1000, 1)} mil` : `S/ ${entero(Math.round(n))}`);

/** ▲ 10,3 % en verde si mejora; ▼ en rojo si empeora. Siempre con signo y flecha, nunca solo color. */
function Variacion({ v, invertir = false, contra }: { v: number | null | undefined; invertir?: boolean; contra: string }) {
  if (v === null || v === undefined) return <span className="text-xs text-tinta-suave">Sin datos del periodo anterior</span>;
  const bueno = invertir ? v < 0 : v > 0;
  const plano = Math.abs(v) < 0.05;
  return (
    <span className="flex flex-wrap items-center gap-x-1.5 text-xs">
      <span className={clsx('inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 font-semibold tabular-nums', plano ? 'bg-fondo text-tinta-suave' : bueno ? 'bg-desocupada/10 text-desocupada' : 'bg-ocupada/10 text-ocupada')}>
        <span aria-hidden>{plano ? '■' : v > 0 ? '▲' : '▼'}</span>
        {v > 0 ? '+' : ''}{decimal(v)} %
      </span>
      <span className="text-tinta-suave">vs {contra}</span>
    </span>
  );
}

function Kpi({ titulo, valor, detalle, variacion, contra, invertir }: { titulo: string; valor: string; detalle: string; variacion?: number | null; contra: string; invertir?: boolean }) {
  return (
    <Card className="flex flex-col gap-2 p-5">
      <span className="text-xs font-medium tracking-wide text-tinta-suave uppercase">{titulo}</span>
      <span className="text-3xl font-bold tracking-tight tabular-nums">{valor}</span>
      <Variacion v={variacion} contra={contra} invertir={invertir} />
      <span className="text-xs text-tinta-suave">{detalle}</span>
    </Card>
  );
}

function Mini({ titulo, valor, ayuda }: { titulo: string; valor: string; ayuda: string }) {
  return (
    <div className="flex flex-col gap-0.5 rounded-xl border border-borde bg-white px-4 py-3" title={ayuda}>
      <span className="text-xs text-tinta-suave">{titulo}</span>
      <span className="text-lg font-semibold tabular-nums">{valor}</span>
    </div>
  );
}

/** Barras horizontales con etiqueta y valor a la vista (se leen sin pasar el mouse). */
function Ranking({ titulo, filas, valor = 'total', vacio }: { titulo: string; filas: Array<{ nombre: string; total?: string; cantidad: number }>; valor?: 'total' | 'cantidad'; vacio: string }) {
  const num = (f: (typeof filas)[number]) => (valor === 'total' ? Number(f.total) : f.cantidad);
  const max = Math.max(1, ...filas.map(num));
  const suma = filas.reduce((s, f) => s + num(f), 0) || 1;
  return (
    <Card className="flex flex-col gap-3 p-5">
      <h3 className="font-semibold">{titulo}</h3>
      {filas.length === 0 && <p className="text-sm text-tinta-suave">{vacio}</p>}
      <ul className="flex flex-col gap-2.5">
        {filas.slice(0, 6).map((f) => (
          <li key={f.nombre} className="flex flex-col gap-1 text-sm">
            <div className="flex items-baseline justify-between gap-2">
              <span className="truncate">{f.nombre}</span>
              <span className="flex-none tabular-nums">
                <b>{valor === 'total' ? soles(f.total!) : entero(f.cantidad)}</b>
                <span className="ml-1.5 text-xs text-tinta-suave">{decimal((num(f) / suma) * 100, 0)} %</span>
              </span>
            </div>
            <div className="h-2 rounded-full bg-fondo">
              <div className="h-2 rounded-full bg-acento" style={{ width: `${Math.max(2, (num(f) / max) * 100)}%` }} />
            </div>
          </li>
        ))}
      </ul>
    </Card>
  );
}

function Burbuja({ active, payload, label, formato }: { active?: boolean; payload?: Array<{ payload: Record<string, unknown> }>; label?: string | number; formato: (p: Record<string, unknown>, l: string | number) => [string, string] }) {
  if (!active || !payload?.length) return null;
  const [titulo, cuerpo] = formato(payload[0].payload, label ?? '');
  return (
    <div className="rounded-lg border border-borde bg-white px-3 py-2 text-xs shadow-lg">
      <div className="font-semibold">{titulo}</div>
      <div className="text-tinta-suave">{cuerpo}</div>
    </div>
  );
}

const ESTADO_SUNAT: Record<string, string> = {
  ACEPTADO: 'bg-desocupada', OBSERVADO: 'bg-limpieza', RECHAZADO: 'bg-ocupada', PENDIENTE: 'bg-reservada', ENVIADO: 'bg-confirmada', ANULADO: 'bg-mantenimiento', POR_ANULAR: 'bg-mantenimiento', NO_APLICA: 'bg-tinta-suave',
};

/** «2026-12-08 12:40» en hora de Lima (UTC−5 todo el año). */
const horaLimaCsv = (iso: string) => new Date(Date.parse(iso) - 5 * 3_600_000).toISOString().slice(0, 16).replace('T', ' ');

function exportarCsv(r: Resumen, sucursal: string) {
  const filas = [
    ['Panel gerencial', sucursal, `${r.periodo.desde} a ${r.periodo.hasta}`],
    [],
    ['Indicador', 'Valor'],
    ['Ventas (S/)', r.indicadores.ventas], ['Ocupación (%)', r.indicadores.ocupacion], ['Tarifa media por estadía (S/)', r.indicadores.tarifaMedia],
    ['Ingreso por habitación disponible al día (S/)', r.indicadores.revpar], ['Estadías', r.indicadores.estadias], ['Estadía promedio (h)', r.indicadores.estadiaPromedioHoras],
    ['Comprobantes', r.indicadores.comprobantes], ['Ticket promedio (S/)', r.indicadores.ticketPromedio],
    [],
    ['Fecha', 'Ventas (S/)', 'Estadías'],
    ...r.serieDiaria.map((d) => [d.fecha, d.ventas, d.estadias]),
    [],
    ['Método de pago', 'Total (S/)', 'Pagos'], ...r.porMetodo.map((f) => [f.nombre, f.total, f.cantidad]),
    [],
    ['Canal', 'Hospedaje (S/)', 'Estadías'], ...r.porCanal.map((f) => [f.nombre, f.total, f.cantidad]),
    [],
    ['Tipo de habitación', 'Hospedaje (S/)', 'Estadías'], ...r.porTipoHabitacion.map((f) => [f.nombre, f.total, f.cantidad]),
    [],
    ['Estado ante SUNAT', 'Comprobantes', 'Total (S/)'], ...r.sunat.map((f) => [f.nombre, f.cantidad, f.total]),
    [],
    ['Desalojo y limpieza', 'Valor'],
    ['Salidas', r.tiempos.salidas.total], [`Salidas tarde (más de ${r.tiempos.toleranciaMin} min)`, r.tiempos.salidas.tarde],
    ['Retraso promedio de las salidas tarde (min)', r.tiempos.salidas.retrasoPromedioMin ?? ''], ['Limpiezas', r.tiempos.limpiezas.total],
    ['Limpieza promedio (min)', r.tiempos.limpiezas.promedioMin ?? ''], ['Limpiezas demoradas', r.tiempos.limpiezas.demoradas],
    ['Fuera de venta tras el desalojo, promedio (min)', r.tiempos.fueraDeVentaPromedioMin ?? ''],
    [],
    ['Habitación', 'Huésped', 'Salida prevista', 'Desalojo', 'Retraso (min)', 'Desalojado por', 'Limpieza (min)', 'Esperado (min)', 'Limpieza terminada por', 'Disponible', 'Fuera de venta (min)'],
    ...r.tiempos.detalle.map((d) => [
      d.habitacion, d.huesped ?? '', horaLimaCsv(d.salidaPrevista), horaLimaCsv(d.desalojo), d.retrasoMin, d.desalojadoPor ?? '',
      d.limpieza?.minutos ?? '', d.limpieza?.esperados ?? '', d.limpieza?.terminadaPor ?? '', d.disponible ? horaLimaCsv(d.disponible) : '', d.fueraDeVentaMin ?? '',
    ]),
  ];
  const csv = '﻿' + filas.map((f) => f.map((c) => `"${String(c ?? '').replace(/"/g, '""')}"`).join(';')).join('\r\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  a.download = `panel-gerencial_${r.periodo.desde}_${r.periodo.hasta}.csv`;
  a.click();
  URL.revokeObjectURL(a.href);
}

/** Panel gerencial: lo que gerencia necesita para decidir, de todas sus sucursales o de una (DT-001 §01 · RF-REP). */
export function GerenciaPage() {
  const [periodo, setPeriodo] = useState<Periodo>('30');
  const [sucursal, setSucursal] = useState<'todas' | number>('todas');
  const [tabla, setTabla] = useState(false);
  const { desde, hasta } = rango(periodo);
  const q = useQuery({
    queryKey: ['reportes', 'resumen', desde, hasta, sucursal],
    queryFn: () => api<Resumen>(`/gerencia/resumen?desde=${desde}&hasta=${hasta}&sucursal=${sucursal}`),
    placeholderData: (previo) => previo,
  });
  const r = q.data;
  const nombreSucursal = sucursal === 'todas' ? 'Todas las sucursales' : (r?.sucursales.find((s) => s.id === sucursal)?.nombre ?? '');
  // Con el día en curso, ambos periodos se cortan a la misma hora
  const contra = r ? `${rangoTexto(r.periodo.anterior.desde, r.periodo.anterior.hasta)}${r.periodo.corte ? ` a las ${r.periodo.corte}` : ''}` : '';
  const serie = useMemo(() => r?.serieDiaria.map((d) => ({ ...d, valor: Number(d.ventas), etiqueta: r.periodo.dias > 1 ? `${diaCorto(d.fecha).dia}` : '' })) ?? [], [r]);
  const pico = r ? [...r.llegadasPorHora].sort((a, b) => b.estadias - a.estadias)[0] : null;
  const mejorDia = serie.length > 1 ? [...serie].sort((a, b) => b.valor - a.valor)[0] : null;

  return (
    <div className="flex flex-col gap-6">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="text-sm text-tinta-suave">Gerencia</div>
          <h1 className="text-2xl font-bold tracking-tight">Panel gerencial</h1>
          <p className="mt-1 text-sm text-tinta-suave">
            {nombreSucursal} · {r ? rangoTexto(r.periodo.desde, r.periodo.hasta) : '…'}
            {r?.periodo.corte && ` (hasta las ${r.periodo.corte})`}
            {r && ` · ${r.indicadores.habitaciones} habitaciones`}
          </p>
        </div>
        <div className="flex w-full min-w-0 flex-wrap items-center gap-2 sm:w-auto print:hidden">
          <div role="radiogroup" aria-label="Periodo" className="flex max-w-full overflow-x-auto rounded-lg border border-borde bg-white p-0.5">
            {PERIODOS.map((p) => (
              <button key={p.id} role="radio" aria-checked={periodo === p.id} onClick={() => setPeriodo(p.id)} className={clsx('whitespace-nowrap rounded-md px-3 py-1.5 text-sm font-medium', periodo === p.id ? 'bg-tinta text-white' : 'text-tinta-suave hover:text-tinta')}>
                {p.texto}
              </button>
            ))}
          </div>
          {r && r.sucursales.length > 1 && (
            <select aria-label="Sucursal" className="h-9 rounded-lg border border-borde bg-white px-2 text-sm" value={sucursal} onChange={(e) => setSucursal(e.target.value === 'todas' ? 'todas' : Number(e.target.value))}>
              <option value="todas">Todas las sucursales</option>
              {r.sucursales.map((s) => <option key={s.id} value={s.id}>{s.nombre}</option>)}
            </select>
          )}
          <button className="h-9 rounded-lg border border-borde bg-white px-3 text-sm font-medium hover:bg-fondo disabled:opacity-50" disabled={!r} onClick={() => r && exportarCsv(r, nombreSucursal)}>Exportar Excel (CSV)</button>
          <button className="h-9 rounded-lg border border-borde bg-white px-3 text-sm font-medium hover:bg-fondo" onClick={() => window.print()}>Imprimir / PDF</button>
        </div>
      </header>

      {q.error && <Aviso>{q.error.message}</Aviso>}
      {!r && !q.error && <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">{[0, 1, 2, 3].map((i) => <div key={i} className="h-36 animate-pulse rounded-xl bg-white" />)}</div>}

      {r && (
        <div className={clsx('flex flex-col gap-6 transition-opacity', q.isFetching && 'opacity-60')}>
          <section className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4 [&>*]:min-w-0" aria-label="Indicadores principales">
            <Kpi titulo="Ventas" valor={soles(r.indicadores.ventas)} variacion={r.variacion.ventas} contra={contra} detalle={`${entero(r.indicadores.comprobantes)} comprobantes · ticket promedio ${soles(r.indicadores.ticketPromedio)}`} />
            <Kpi titulo="Ocupación" valor={`${decimal(r.indicadores.ocupacion)} %`} variacion={r.variacion.ocupacion} contra={contra} detalle="Horas-habitación vendidas sobre las disponibles" />
            <Kpi titulo="Tarifa media por estadía" valor={soles(r.indicadores.tarifaMedia)} variacion={r.variacion.tarifaMedia} contra={contra} detalle={`${entero(r.indicadores.estadias)} estadías en el periodo`} />
            <Kpi titulo="RevPAR" valor={soles(r.indicadores.revpar)} variacion={r.variacion.revpar} contra={contra} detalle="Ingreso por habitación disponible al día" />
          </section>

          <section className="grid grid-cols-2 gap-3 md:grid-cols-4" aria-label="Más indicadores">
            <Mini titulo="Estadía promedio" valor={`${decimal(r.indicadores.estadiaPromedioHoras)} h`} ayuda="Duración media de las estadías terminadas" />
            <Mini titulo="Rotación" valor={`${decimal(r.indicadores.rotacion, 2)} por hab./día`} ayuda="Estadías por habitación por día" />
            <Mini titulo="Cajas cerradas" valor={`${r.cajas.cuadradas} de ${r.cajas.cerradas} cuadradas`} ayuda="Arqueos del periodo sin diferencia" />
            <Mini titulo="Diferencia de caja" valor={soles(r.cajas.diferencia)} ayuda="Suma de lo que faltó o sobró al cerrar las cajas" />
          </section>

          <Card className="flex min-w-0 flex-col gap-3 p-5">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <div>
                <h2 className="font-semibold">Ventas por día</h2>
                <p className="text-xs text-tinta-suave">
                  {mejorDia ? `Mejor día: ${fechaLarga(mejorDia.fecha)} (${diaCorto(mejorDia.fecha).semana}) con ${soles(mejorDia.ventas)}` : 'Total del día'}
                </p>
              </div>
              <button className="text-xs font-medium text-acento hover:underline print:hidden" onClick={() => setTabla(!tabla)}>{tabla ? 'Ver gráfico' : 'Ver como tabla'}</button>
            </div>
            {tabla ? (
              <div className="max-h-72 overflow-auto">
                <table className="w-full text-sm">
                  <thead className="sticky top-0 bg-white text-left text-xs text-tinta-suave"><tr><th className="py-1">Fecha</th><th className="text-right">Ventas</th><th className="text-right">Estadías</th></tr></thead>
                  <tbody>{r.serieDiaria.map((d) => <tr key={d.fecha} className="border-t border-borde"><td className="py-1">{fechaLarga(d.fecha)} · {diaCorto(d.fecha).semana}</td><td className="text-right tabular-nums">{soles(d.ventas)}</td><td className="text-right tabular-nums">{d.estadias}</td></tr>)}</tbody>
                </table>
              </div>
            ) : (
              <div className="h-64" role="img" aria-label={`Ventas por día del ${rangoTexto(r.periodo.desde, r.periodo.hasta)}`}>
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={serie} margin={{ top: 8, right: 4, bottom: 0, left: 0 }} barCategoryGap={2}>
                    <CartesianGrid vertical={false} stroke="#e8ebf1" />
                    <XAxis dataKey="etiqueta" tickLine={false} axisLine={{ stroke: '#dce1ea' }} tick={{ fontSize: 11, fill: '#5b6782' }} interval={serie.length > 14 ? 1 : 0} />
                    <YAxis tickLine={false} axisLine={false} tick={{ fontSize: 11, fill: '#5b6782' }} tickFormatter={(v: number) => solesCortos(v)} width={72} />
                    <Tooltip cursor={{ fill: 'rgba(20,33,61,0.06)' }} content={<Burbuja formato={(p) => [`${fechaLarga(String(p.fecha))} · ${diaCorto(String(p.fecha)).semana}`, `${soles(String(p.ventas))} · ${p.estadias} estadías`]} />} />
                    <Bar dataKey="valor" fill="#c26a00" radius={[4, 4, 0, 0]} maxBarSize={36} isAnimationActive={false} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            )}
          </Card>

          <div className="grid gap-4 lg:grid-cols-[1.4fr_1fr] [&>*]:min-w-0">
            <Card className="flex flex-col gap-3 p-5">
              <div>
                <h2 className="font-semibold">¿A qué hora llegan?</h2>
                <p className="text-xs text-tinta-suave">{pico && pico.estadias > 0 ? `La hora con más ingresos es de ${String(pico.hora).padStart(2, '0')}:00 a ${String((pico.hora + 1) % 24).padStart(2, '0')}:00 (${pico.estadias} estadías). Útil para los turnos de recepción y limpieza.` : 'Sin estadías en el periodo'}</p>
              </div>
              <div className="h-52" role="img" aria-label="Estadías por hora de llegada">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={r.llegadasPorHora} margin={{ top: 8, right: 4, bottom: 0, left: 0 }} barCategoryGap={2}>
                    <CartesianGrid vertical={false} stroke="#e8ebf1" />
                    <XAxis dataKey="hora" tickLine={false} axisLine={{ stroke: '#dce1ea' }} tick={{ fontSize: 11, fill: '#5b6782' }} tickFormatter={(h: number) => `${h}h`} interval={2} />
                    <YAxis tickLine={false} axisLine={false} tick={{ fontSize: 11, fill: '#5b6782' }} allowDecimals={false} width={32} />
                    <Tooltip cursor={{ fill: 'rgba(20,33,61,0.06)' }} content={<Burbuja formato={(p) => [`De ${String(p.hora).padStart(2, '0')}:00 a ${String((Number(p.hora) + 1) % 24).padStart(2, '0')}:00`, `${p.estadias} estadías`]} />} />
                    <Bar dataKey="estadias" fill="#257de0" radius={[4, 4, 0, 0]} maxBarSize={24} isAnimationActive={false} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </Card>
            <Ranking titulo="Turnos más vendidos" filas={r.porTurno} valor="cantidad" vacio="Sin estadías en el periodo" />
          </div>

          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3 [&>*]:min-w-0">
            <Ranking titulo="Cobros por método de pago" filas={r.porMetodo} vacio="Sin cobros en el periodo" />
            <Ranking titulo="Hospedaje por canal de venta" filas={r.porCanal} vacio="Sin estadías en el periodo" />
            <Ranking titulo="Hospedaje por tipo de habitación" filas={r.porTipoHabitacion} vacio="Sin estadías en el periodo" />
          </div>

          <DesalojoLimpieza t={r.tiempos} sucursales={r.sucursales} unDia={r.periodo.dias === 1} />

          <div className="grid gap-4 lg:grid-cols-2 [&>*]:min-w-0">
            <Card className="flex flex-col gap-3 p-5">
              <div>
                <h2 className="font-semibold">Comprobantes ante SUNAT</h2>
                <p className="text-xs text-tinta-suave">Control de pendientes y rechazos (RF-REP-10). El envío automático se activa en la fase de facturación (F3).</p>
              </div>
              <ul className="flex flex-col divide-y divide-borde text-sm">
                {r.sunat.map((s) => (
                  <li key={s.estado} className="flex items-center justify-between gap-3 py-2">
                    <span className="flex items-center gap-2"><span className={clsx('h-2.5 w-2.5 rounded-full', ESTADO_SUNAT[s.estado] ?? 'bg-tinta-suave')} />{s.nombre}</span>
                    <span className="tabular-nums"><b>{entero(s.cantidad)}</b><span className="ml-2 text-tinta-suave">{soles(s.total)}</span></span>
                  </li>
                ))}
                {r.sunat.length === 0 && <li className="py-2 text-tinta-suave">Sin comprobantes en el periodo</li>}
              </ul>
              <div className="flex flex-wrap gap-2 text-xs text-tinta-suave">
                {r.porComprobante.map((c) => <span key={c.nombre} className="rounded-full bg-fondo px-2 py-1">{c.nombre}: <b className="text-tinta">{entero(c.cantidad)}</b></span>)}
              </div>
            </Card>

            {r.porSucursal.length > 1 ? (
              <Card className="flex flex-col gap-3 p-5">
                <h2 className="font-semibold">Comparativo de sucursales</h2>
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[420px] text-sm">
                    <thead className="text-left text-xs text-tinta-suave">
                      <tr><th className="py-1.5">Sucursal</th><th className="text-right">Ventas</th><th className="text-right">Estadías</th><th className="text-right">Ocupación</th><th className="text-right">Tarifa media</th></tr>
                    </thead>
                    <tbody>
                      {r.porSucursal.map((s) => (
                        <tr key={s.id} className="border-t border-borde">
                          <td className="py-2"><div className="font-medium">{s.nombre}</div><div className="text-xs text-tinta-suave">{s.habitaciones} hab.</div></td>
                          <td className="text-right tabular-nums">{soles(s.ventas)}</td>
                          <td className="text-right tabular-nums">{entero(s.estadias)}</td>
                          <td className="text-right tabular-nums">{decimal(s.ocupacion)} %</td>
                          <td className="text-right tabular-nums">{soles(s.tarifaMedia)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <p className="text-xs text-tinta-suave">Clic en el selector de sucursal para ver el detalle de cada una.</p>
              </Card>
            ) : (
              <Card className="flex flex-col justify-center gap-2 p-5 text-sm">
                <h2 className="font-semibold">Cómo leer los indicadores</h2>
                <p className="text-tinta-suave"><b className="text-tinta">Ocupación</b>: como se vende por horas, se mide en horas-habitación vendidas sobre las disponibles, no en noches.</p>
                <p className="text-tinta-suave"><b className="text-tinta">RevPAR</b>: ingreso de hospedaje dividido entre las habitaciones y los días del periodo.</p>
              </Card>
            )}
          </div>
          <p className="text-xs text-tinta-suave">Actualizado {new Date(r.generado).toLocaleString('es-PE', { timeZone: 'America/Lima', dateStyle: 'medium', timeStyle: 'short' })} · Las variaciones comparan con {contra}, un periodo del mismo largo{r.periodo.corte ? ' y cortado a la misma hora' : ''}.</p>
        </div>
      )}
    </div>
  );
}
