/**
 * Presentación del contrato único de reporte (spec S-13 D1): formato de valores, rangos rápidos y qué gráfico
 * corresponde a cada serie. Lógica pura.
 */
import { soles, fechaCorta } from '../hospedaje/formato';
import { hoyLima, sumarDias } from '../reservas/fechas';

export type TipoColumna = 'texto' | 'numero' | 'moneda' | 'fecha' | 'fechahora' | 'porcentaje';
export type Valor = string | number | null;
export interface Columna { clave: string; titulo: string; tipo: TipoColumna }
export interface Tarjeta { etiqueta: string; valor: number; tipo: TipoColumna; variacion?: number | null }
export interface Serie { nombre: string; puntos: Array<{ x: string; y: number }>; tipo: TipoColumna }
export interface Tabla { titulo?: string; columnas: Columna[]; filas: Array<Record<string, Valor>>; totales?: Record<string, Valor> }
export interface Reporte extends Tabla {
  codigo: string;
  titulo: string;
  sucursal: string;
  generado: string;
  filtros: Array<{ etiqueta: string; valor: string }>;
  tarjetas?: Tarjeta[];
  series?: Serie[];
  secciones?: Array<Tabla & { titulo: string }>;
}
export interface EntradaCatalogo { codigo: string; titulo: string; descripcion: string; rango: boolean }

const FECHA = /^\d{4}-\d{2}-\d{2}$/;

/** Texto de una celda o tarjeta según el tipo de su columna. */
export function valorTexto(tipo: TipoColumna, v: Valor | undefined): string {
  if (v === null || v === undefined || v === '') return '—';
  switch (tipo) {
    case 'moneda':
      return soles(v);
    case 'porcentaje':
      return `${Number(v).toLocaleString('es-PE', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} %`;
    case 'numero':
      return Number(v).toLocaleString('es-PE', { maximumFractionDigits: 2 });
    case 'fecha':
      return typeof v === 'string' && FECHA.test(v.slice(0, 10)) ? fechaCorta(v.slice(0, 10)) : String(v);
    case 'fechahora':
      return new Date(String(v)).toLocaleString('es-PE', { timeZone: 'America/Lima', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
    default:
      return String(v);
  }
}

/** Valor corto para ejes y etiquetas de gráfico (S/ 1.2 mil, 85 %). */
export function valorEje(tipo: TipoColumna, v: number): string {
  const abs = Math.abs(v);
  // Por debajo de 10 hace falta un decimal para que las marcas del eje (p. ej. 0.5, 1, 1.5) no se repitan.
  const n = (x: number) => x.toLocaleString('es-PE', { maximumFractionDigits: Math.abs(x) < 10 ? 1 : 0 });
  if (tipo === 'porcentaje') return `${n(v)} %`;
  const corto = abs >= 1_000_000 ? `${(v / 1_000_000).toLocaleString('es-PE', { maximumFractionDigits: 1 })} M` : abs >= 1_000 ? `${(v / 1_000).toLocaleString('es-PE', { maximumFractionDigits: 1 })} mil` : n(v);
  return tipo === 'moneda' ? `S/ ${corto}` : corto;
}

export type RangoRapido = 'hoy' | 'ayer' | '7d' | '30d' | 'mes' | 'mes-anterior';
export const RANGOS: Array<{ id: RangoRapido; texto: string }> = [
  { id: 'hoy', texto: 'Hoy' },
  { id: 'ayer', texto: 'Ayer' },
  { id: '7d', texto: 'Últimos 7 días' },
  { id: '30d', texto: 'Últimos 30 días' },
  { id: 'mes', texto: 'Este mes' },
  { id: 'mes-anterior', texto: 'Mes anterior' },
];

/** Días de Lima de cada rango rápido. */
export function rangoRapido(id: RangoRapido, hoy: string = hoyLima()): { desde: string; hasta: string } {
  const inicioMes = `${hoy.slice(0, 8)}01`;
  switch (id) {
    case 'hoy':
      return { desde: hoy, hasta: hoy };
    case 'ayer':
      return { desde: sumarDias(hoy, -1), hasta: sumarDias(hoy, -1) };
    case '7d':
      return { desde: sumarDias(hoy, -6), hasta: hoy };
    case '30d':
      return { desde: sumarDias(hoy, -29), hasta: hoy };
    case 'mes':
      return { desde: inicioMes, hasta: hoy };
    case 'mes-anterior': {
      const fin = sumarDias(inicioMes, -1);
      return { desde: `${fin.slice(0, 8)}01`, hasta: fin };
    }
  }
}

export interface Grafico {
  titulo: string;
  forma: 'linea' | 'columnas' | 'barras';
  tipo: TipoColumna;
  series: Serie[];
}

const COMPARACION = ['Este periodo', 'Periodo anterior'];

/**
 * Qué gráfico lleva cada serie. Nunca dos escalas en un eje: cada serie va sola, salvo la comparación
 * «Este periodo / Periodo anterior», que comparte unidad y se dibuja en un mismo gráfico de líneas.
 * Por día: líneas si es una tasa o hay muchos días, columnas si no. Por categoría: barras horizontales.
 */
export function agruparGraficos(series: Serie[] = []): Grafico[] {
  const out: Grafico[] = [];
  const comp = series.filter((s) => COMPARACION.includes(s.nombre));
  if (comp.length === 2 && comp.some((s) => s.puntos.length > 0)) out.push({ titulo: 'Ingreso diario: este periodo contra el anterior', forma: 'linea', tipo: comp[0].tipo, series: comp });
  for (const s of series) {
    if (comp.length === 2 && COMPARACION.includes(s.nombre)) continue;
    if (s.puntos.length === 0) continue;
    const porDia = s.puntos.every((p) => FECHA.test(p.x));
    const forma = !porDia ? 'barras' : s.tipo === 'porcentaje' || s.puntos.length > 31 ? 'linea' : 'columnas';
    if (forma === 'linea' && s.puntos.length < 2) out.push({ titulo: s.nombre, forma: 'columnas', tipo: s.tipo, series: [s] });
    else out.push({ titulo: s.nombre, forma, tipo: s.tipo, series: [s] });
  }
  return out;
}

/** Parámetros de consulta sin los vacíos. */
export function consulta(filtros: Record<string, string | number | boolean | undefined | null>): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(filtros)) if (v !== undefined && v !== null && v !== '' && v !== false) q.set(k, String(v));
  const s = q.toString();
  return s ? `?${s}` : '';
}

/** Máximo "redondo" para el eje, elegido para que sus cuartos (las 4 divisiones de la rejilla) también lo sean. */
export function maximoEje(max: number): number {
  if (!(max > 0)) return 1;
  const p = 10 ** Math.floor(Math.log10(max));
  for (const m of [1, 2, 4, 6, 8, 10]) if (m * p >= max) return m * p;
  return 10 * p;
}
