/**
 * Indicadores de gestión hotelera (RF-REP-09) y agregaciones del panel gerencial. Lógica pura, en céntimos.
 * Adaptados a un hotel que vende por horas: la ocupación se mide en horas-habitación, no en noches.
 */
const H = 3_600_000;
const DIA = 24 * H;
const LIMA = 5 * H;

export class ReglaReporteError extends Error {}

/** [inicio, fin) en UTC de un rango de fechas de Lima, ambas incluidas. */
export function rangoLima(desde: string, hasta: string): { inicio: Date; fin: Date; dias: number } {
  const fecha = /^\d{4}-\d{2}-\d{2}$/;
  if (!fecha.test(desde) || !fecha.test(hasta)) throw new ReglaReporteError('Usa fechas AAAA-MM-DD');
  const inicio = Date.parse(`${desde}T00:00:00Z`) + LIMA;
  const fin = Date.parse(`${hasta}T00:00:00Z`) + LIMA + DIA;
  if (Number.isNaN(inicio) || Number.isNaN(fin)) throw new ReglaReporteError('Fecha no válida');
  const dias = Math.round((fin - inicio) / DIA);
  if (dias < 1) throw new ReglaReporteError('«Hasta» no puede ser antes de «desde»');
  if (dias > 366) throw new ReglaReporteError('El periodo puede ser de hasta un año');
  return { inicio: new Date(inicio), fin: new Date(fin), dias };
}

/** El periodo anterior del mismo largo, para comparar. */
export function periodoAnterior(r: { inicio: Date; fin: Date; dias: number }) {
  return { inicio: new Date(r.inicio.getTime() - r.dias * DIA), fin: r.inicio, dias: r.dias };
}

export const fechaLima = (t: Date) => new Date(t.getTime() - LIMA).toISOString().slice(0, 10);
export const horaLima = (t: Date) => new Date(t.getTime() - LIMA).getUTCHours();

/** Días (AAAA-MM-DD de Lima) del periodo, en orden. */
export function diasDe(r: { inicio: Date; dias: number }): string[] {
  return Array.from({ length: r.dias }, (_, i) => fechaLima(new Date(r.inicio.getTime() + i * DIA)));
}

/** Horas en que una estadía ocupó la habitación dentro del periodo. */
export function horasDentro(desde: Date, hasta: Date, periodo: { inicio: Date; fin: Date }): number {
  const a = Math.max(desde.getTime(), periodo.inicio.getTime());
  const b = Math.min(hasta.getTime(), periodo.fin.getTime());
  return b > a ? (b - a) / H : 0;
}

export interface Medida {
  /** Total de comprobantes válidos (sin anulados), en céntimos. */
  ventas: number;
  /** Lo de hospedaje dentro de esas ventas. */
  hospedaje: number;
  comprobantes: number;
  /** Estadías que empezaron en el periodo. */
  estadias: number;
  /** Horas-habitación ocupadas dentro del periodo (aunque la estadía empezara antes). */
  horasOcupadas: number;
  /** Duración total de las estadías terminadas del periodo, en horas. */
  horasEstadias: number;
  estadiasTerminadas: number;
  habitaciones: number;
  dias: number;
}

export interface Indicadores {
  ventas: number;
  hospedaje: number;
  comprobantes: number;
  ticketPromedio: number;
  estadias: number;
  /** % de horas-habitación vendidas sobre las disponibles. */
  ocupacion: number;
  /** Ingreso de hospedaje por estadía (la «tarifa media» de un hotel por horas). */
  tarifaMedia: number;
  /** Ingreso de hospedaje por habitación disponible por día (RevPAR). */
  revpar: number;
  /** Estadías por habitación por día. */
  rotacion: number;
  estadiaPromedioHoras: number;
}

const redondear = (n: number, dec = 1) => Math.round(n * 10 ** dec) / 10 ** dec;

export function indicadores(m: Medida): Indicadores {
  const horasDisponibles = m.habitaciones * m.dias * 24;
  return {
    ventas: m.ventas,
    hospedaje: m.hospedaje,
    comprobantes: m.comprobantes,
    ticketPromedio: m.comprobantes ? Math.round(m.ventas / m.comprobantes) : 0,
    estadias: m.estadias,
    ocupacion: horasDisponibles ? redondear((m.horasOcupadas / horasDisponibles) * 100) : 0,
    tarifaMedia: m.estadias ? Math.round(m.hospedaje / m.estadias) : 0,
    revpar: m.habitaciones && m.dias ? Math.round(m.hospedaje / (m.habitaciones * m.dias)) : 0,
    rotacion: m.habitaciones && m.dias ? redondear(m.estadias / (m.habitaciones * m.dias), 2) : 0,
    estadiaPromedioHoras: m.estadiasTerminadas ? redondear(m.horasEstadias / m.estadiasTerminadas) : 0,
  };
}

/** Variación porcentual contra el periodo anterior; null si antes no hubo nada con qué comparar. */
export function variacion(actual: number, anterior: number): number | null {
  if (!anterior) return null;
  return redondear(((actual - anterior) / anterior) * 100);
}

/** Suma por clave, ordenada de mayor a menor. */
export function agrupar<T>(filas: T[], clave: (f: T) => string, valor: (f: T) => number, cantidad: (f: T) => number = () => 1) {
  const m = new Map<string, { clave: string; total: number; cantidad: number }>();
  for (const f of filas) {
    const k = clave(f);
    const x = m.get(k) ?? { clave: k, total: 0, cantidad: 0 };
    x.total += valor(f);
    x.cantidad += cantidad(f);
    m.set(k, x);
  }
  return [...m.values()].sort((a, b) => b.total - a.total || b.cantidad - a.cantidad);
}
