/**
 * Contrato único de reporte (spec S-13 D1): lo que se muestra en pantalla y lo que se exporta salen de aquí.
 * Lógica pura.
 */
export class ReglaReporteError extends Error {}

export type TipoColumna = 'texto' | 'numero' | 'moneda' | 'fecha' | 'fechahora' | 'porcentaje';
export type Valor = string | number | null;

export interface Columna {
  clave: string;
  titulo: string;
  tipo: TipoColumna;
}

export interface Tarjeta {
  etiqueta: string;
  valor: number;
  tipo: TipoColumna;
  /** Variación contra el periodo anterior, en %, si aplica. */
  variacion?: number | null;
}

export interface Serie {
  nombre: string;
  /** Eje X (normalmente el día `YYYY-MM-DD`) → valor. */
  puntos: Array<{ x: string; y: number }>;
  tipo: TipoColumna;
}

export interface Reporte {
  codigo: string;
  titulo: string;
  sucursal: string;
  generado: string;
  filtros: Array<{ etiqueta: string; valor: string }>;
  columnas: Columna[];
  filas: Array<Record<string, Valor>>;
  totales?: Record<string, Valor>;
  tarjetas?: Tarjeta[];
  series?: Serie[];
  /** Tablas adicionales (p. ej. el estadístico por canal, por tipo y por turno). */
  secciones?: Array<{ titulo: string; columnas: Columna[]; filas: Array<Record<string, Valor>>; totales?: Record<string, Valor> }>;
}

const FECHA = /^\d{4}-\d{2}-\d{2}$/;

export function esFecha(v: string): boolean {
  if (!FECHA.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

export function sumarDias(fecha: string, n: number): string {
  const d = new Date(`${fecha}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** Días de un rango inclusivo. */
export function diasEntre(desde: string, hasta: string): number {
  return Math.round((Date.parse(`${hasta}T00:00:00Z`) - Date.parse(`${desde}T00:00:00Z`)) / 86_400_000) + 1;
}

/** Rango de días de Lima válido, de hasta `max` días (D4). */
export function validarRango(desde: string, hasta: string, max = 366): void {
  if (!esFecha(desde) || !esFecha(hasta)) throw new ReglaReporteError('Fecha no válida; usa AAAA-MM-DD');
  if (hasta < desde) throw new ReglaReporteError('La fecha final es anterior a la inicial');
  if (diasEntre(desde, hasta) > max) throw new ReglaReporteError(`El rango admite hasta ${max} días`);
}

/** Periodo anterior del mismo largo, que termina el día antes de `desde` (D7). */
export function periodoAnterior(desde: string, hasta: string): { desde: string; hasta: string } {
  const n = diasEntre(desde, hasta);
  return { desde: sumarDias(desde, -n), hasta: sumarDias(desde, -1) };
}

/** Variación porcentual con un decimal; null si no hay base para comparar. */
export function variacion(actual: number, anterior: number): number | null {
  if (anterior === 0) return null;
  return Math.round(((actual - anterior) / anterior) * 1000) / 10;
}

/** Instante en que empieza un día de Lima (UTC−5 todo el año). */
export const inicioDiaLima = (fecha: string): Date => new Date(`${fecha}T00:00:00-05:00`);

/** Día de Lima de un instante. */
export function diaLima(instante: Date): string {
  return new Date(instante.getTime() - 5 * 3_600_000).toISOString().slice(0, 10);
}
