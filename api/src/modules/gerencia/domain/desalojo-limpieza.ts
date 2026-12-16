/**
 * Tiempos de desalojo y limpieza del panel gerencial (observaciones 09/12): cuánto se pasan los huéspedes de su
 * salida prevista, cuánto dura la limpieza frente al tiempo esperado de la sucursal y cuánto tiempo queda la
 * habitación fuera de venta desde que se desaloja hasta que vuelve a estar disponible. Lógica pura.
 */
const MIN = 60_000;

/** Una salida se cuenta tarde si pasa de la prevista por más de estos minutos. */
export const TOLERANCIA_SALIDA_MIN = 5;
/** La limpieza de un desalojo es la que empieza a lo sumo estos minutos después del check-out. */
const ENLACE_LIMPIEZA_MIN = 10;
/** Estados en que la habitación vuelve a estar a la venta. */
const DISPONIBLE = new Set(['DESOCUPADA', 'RESERVADA', 'CONFIRMADA']);
/** Filas del detalle que se devuelven (las más recientes). */
export const MAX_DETALLE = 60;

export interface Salida {
  sucursalId: number;
  habitacionId: number;
  numero: string;
  huesped: string | null;
  previsto: Date;
  real: Date;
  /** Quién hizo el check-out. */
  usuario: string | null;
}

export interface CambioEstado {
  habitacionId: number;
  hacia: string;
  fecha: Date;
  usuario: string | null;
}

export interface Limpieza {
  sucursalId: number;
  habitacionId: number;
  numero: string;
  inicio: Date;
  /** null: sigue en limpieza. */
  fin: Date | null;
  minutos: number;
  esperados: number;
  demorada: boolean;
  /** Quién la dio por terminada (el cambio que la sacó de limpieza). */
  terminadaPor: string | null;
}

const minutos = (a: Date, b: Date) => Math.round((b.getTime() - a.getTime()) / MIN);
const promedio = (xs: number[]) => (xs.length ? Math.round(xs.reduce((s, x) => s + x, 0) / xs.length) : null);

/** Episodios de limpieza que empezaron en [inicio, fin): desde el cambio a LIMPIEZA hasta el siguiente cambio. */
export function limpiezas(
  cambios: CambioEstado[],
  habitaciones: Map<number, { numero: string; sucursalId: number }>,
  esperadosDe: (sucursalId: number) => number,
  rango: { inicio: Date; fin: Date },
  ahora: Date,
): Limpieza[] {
  const porHab = new Map<number, CambioEstado[]>();
  for (const c of cambios) porHab.set(c.habitacionId, [...(porHab.get(c.habitacionId) ?? []), c]);
  const out: Limpieza[] = [];
  for (const [habitacionId, lista] of porHab) {
    const hab = habitaciones.get(habitacionId);
    if (!hab) continue;
    const orden = [...lista].sort((a, b) => a.fecha.getTime() - b.fecha.getTime());
    orden.forEach((c, i) => {
      if (c.hacia !== 'LIMPIEZA' || c.fecha < rango.inicio || c.fecha >= rango.fin) return;
      const sig = orden[i + 1] ?? null;
      const esperados = esperadosDe(hab.sucursalId);
      const m = Math.max(0, minutos(c.fecha, sig?.fecha ?? ahora));
      out.push({
        sucursalId: hab.sucursalId, habitacionId, numero: hab.numero, inicio: c.fecha, fin: sig?.fecha ?? null,
        minutos: m, esperados, demorada: m > esperados, terminadaPor: sig?.usuario ?? null,
      });
    });
  }
  return out.sort((a, b) => a.inicio.getTime() - b.inicio.getTime());
}

export function desalojoYLimpieza(
  salidas: Salida[],
  cambios: CambioEstado[],
  habitaciones: Map<number, { numero: string; sucursalId: number }>,
  esperadosDe: (sucursalId: number) => number,
  rango: { inicio: Date; fin: Date },
  ahora: Date,
) {
  const lims = limpiezas(cambios, habitaciones, esperadosDe, rango, ahora);
  const ordenados = [...cambios].sort((a, b) => a.fecha.getTime() - b.fecha.getTime());

  const detalle = salidas
    .filter((s) => s.real >= rango.inicio && s.real < rango.fin)
    .map((s) => {
      const retraso = minutos(s.previsto, s.real);
      const limpieza = lims.find((l) => l.habitacionId === s.habitacionId && l.inicio >= new Date(s.real.getTime() - MIN) && l.inicio.getTime() - s.real.getTime() <= ENLACE_LIMPIEZA_MIN * MIN) ?? null;
      // El check-out cambia el estado de la habitación en el momento: sin ese cambio en el historial (datos
      // anteriores al historial, o cargados a mano) no se sabe cuándo volvió a la venta y no se adivina.
      const delCuarto = ordenados.filter((c) => c.habitacionId === s.habitacionId);
      const enVentana = (c: CambioEstado) => c.fecha.getTime() >= s.real.getTime() - MIN && c.fecha.getTime() - s.real.getTime() <= ENLACE_LIMPIEZA_MIN * MIN;
      // El cambio del desalojo: el que inició su limpieza o, sin limpieza, el primero en la ventana
      const i = limpieza
        ? delCuarto.findIndex((c) => c.hacia === 'LIMPIEZA' && c.fecha.getTime() === limpieza.inicio.getTime())
        : delCuarto.findIndex(enVentana);
      const registrada = i >= 0;
      // Primer momento, desde ese cambio en adelante (en orden), en que la habitación vuelve a estar a la venta
      const disponible = registrada ? (delCuarto.slice(i).find((c) => DISPONIBLE.has(c.hacia))?.fecha ?? null) : null;
      return {
        sucursalId: s.sucursalId,
        habitacionId: s.habitacionId,
        habitacion: s.numero,
        huesped: s.huesped,
        salidaPrevista: s.previsto.toISOString(),
        desalojo: s.real.toISOString(),
        desalojadoPor: s.usuario,
        retrasoMin: retraso,
        tarde: retraso > TOLERANCIA_SALIDA_MIN,
        limpieza: limpieza && {
          inicio: limpieza.inicio.toISOString(),
          fin: limpieza.fin?.toISOString() ?? null,
          minutos: limpieza.minutos,
          esperados: limpieza.esperados,
          demorada: limpieza.demorada,
          terminadaPor: limpieza.terminadaPor,
        },
        /** false: el historial no tiene el cambio de estado del desalojo; no se mide el tiempo fuera de venta. */
        registrada,
        disponible: disponible?.toISOString() ?? null,
        fueraDeVentaMin: disponible ? Math.max(0, minutos(s.real, disponible)) : null,
      };
    })
    .sort((a, b) => b.desalojo.localeCompare(a.desalojo));

  const tarde = detalle.filter((d) => d.tarde);
  const terminadas = lims.filter((l) => l.fin);
  const fueraDeVenta = detalle.map((d) => d.fueraDeVentaMin).filter((m): m is number => m !== null);
  return {
    toleranciaMin: TOLERANCIA_SALIDA_MIN,
    salidas: {
      total: detalle.length,
      tarde: tarde.length,
      retrasoPromedioMin: promedio(tarde.map((d) => d.retrasoMin)),
      retrasoMaxMin: tarde.length ? Math.max(...tarde.map((d) => d.retrasoMin)) : null,
    },
    limpiezas: {
      total: lims.length,
      enCurso: lims.length - terminadas.length,
      promedioMin: promedio(terminadas.map((l) => l.minutos)),
      maxMin: terminadas.length ? Math.max(...terminadas.map((l) => l.minutos)) : null,
      demoradas: lims.filter((l) => l.demorada).length,
    },
    fueraDeVentaPromedioMin: promedio(fueraDeVenta),
    /** Habitaciones con más minutos perdidos (retraso del huésped + limpieza por encima de lo esperado). */
    porHabitacion: rankingHabitaciones(detalle, lims),
    detalle: detalle.slice(0, MAX_DETALLE),
    detalleTotal: detalle.length,
  };
}

function rankingHabitaciones(
  detalle: Array<{ sucursalId: number; habitacionId: number; habitacion: string; tarde: boolean; retrasoMin: number }>,
  lims: Limpieza[],
) {
  type Fila = { sucursalId: number; habitacion: string; salidasTarde: number; minutosRetraso: number; limpiezasDemoradas: number; minutosDeMas: number };
  const m = new Map<number, Fila>();
  const de = (id: number, sucursalId: number, habitacion: string) =>
    m.get(id) ?? m.set(id, { sucursalId, habitacion, salidasTarde: 0, minutosRetraso: 0, limpiezasDemoradas: 0, minutosDeMas: 0 }).get(id)!;
  for (const d of detalle) if (d.tarde) { const x = de(d.habitacionId, d.sucursalId, d.habitacion); x.salidasTarde += 1; x.minutosRetraso += d.retrasoMin; }
  for (const l of lims) if (l.demorada) { const x = de(l.habitacionId, l.sucursalId, l.numero); x.limpiezasDemoradas += 1; x.minutosDeMas += l.minutos - l.esperados; }
  return [...m.values()].sort((a, b) => b.minutosRetraso + b.minutosDeMas - (a.minutosRetraso + a.minutosDeMas)).slice(0, 8);
}
