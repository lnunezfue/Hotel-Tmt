import { diaLima, diasEntre, inicioDiaLima, sumarDias } from './reporte';

/**
 * Indicadores de un hotel por horas (spec S-13 D5). Lógica pura.
 *
 * - Ocupación = horas ocupadas ÷ (habitaciones × 24 h × días).
 * - Rotación = estadías ÷ habitaciones ÷ días.
 * - Tarifa media = ingreso de hospedaje ÷ estadías.
 * - RevPAR = ingreso de hospedaje ÷ (habitaciones × días).
 */

export interface EstadiaIndicador {
  inicio: Date;
  /** Salida real, o la prevista (o ahora) si sigue en curso. */
  fin: Date;
  /** Precio × turnos, en céntimos. */
  ingresoCentimos: number;
}

const HORA = 3_600_000;

/** Horas ocupadas de cada día de Lima del rango, recortando cada estadía al día en que cae. */
export function horasPorDia(estadias: Array<Pick<EstadiaIndicador, 'inicio' | 'fin'>>, desde: string, hasta: string): Map<string, number> {
  const mapa = new Map<string, number>();
  for (let d = desde; d <= hasta; d = sumarDias(d, 1)) mapa.set(d, 0);
  for (const e of estadias) {
    if (e.fin <= e.inicio) continue;
    const primero = diaLima(e.inicio) < desde ? desde : diaLima(e.inicio);
    const ultimo = diaLima(new Date(e.fin.getTime() - 1)) > hasta ? hasta : diaLima(new Date(e.fin.getTime() - 1));
    for (let d = primero; d <= ultimo; d = sumarDias(d, 1)) {
      const a = Math.max(e.inicio.getTime(), inicioDiaLima(d).getTime());
      const b = Math.min(e.fin.getTime(), inicioDiaLima(sumarDias(d, 1)).getTime());
      if (b > a) mapa.set(d, (mapa.get(d) ?? 0) + (b - a) / HORA);
    }
  }
  return mapa;
}

export interface Indicadores {
  habitaciones: number;
  dias: number;
  estadias: number;
  horasOcupadas: number;
  /** 0 a 100, con un decimal. */
  ocupacion: number;
  rotacion: number;
  /** En soles. */
  tarifaMedia: number;
  revpar: number;
  ingreso: number;
  estadiaMediaHoras: number;
}

const r1 = (n: number) => Math.round(n * 10) / 10;
const r2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Indicadores del rango. `estadias` son las que ingresaron en el rango (para el ingreso, la rotación y la tarifa
 * media); `horas` son las horas ocupadas dentro del rango (incluye estadías que vienen de antes).
 */
export function calcularIndicadores(d: { habitaciones: number; desde: string; hasta: string; estadias: EstadiaIndicador[]; horas: number }): Indicadores {
  const dias = diasEntre(d.desde, d.hasta);
  const capacidad = d.habitaciones * dias;
  const ingresoCent = d.estadias.reduce((s, e) => s + e.ingresoCentimos, 0);
  const n = d.estadias.length;
  const horasEstadias = d.estadias.reduce((s, e) => s + Math.max(0, e.fin.getTime() - e.inicio.getTime()) / HORA, 0);
  return {
    habitaciones: d.habitaciones,
    dias,
    estadias: n,
    horasOcupadas: r1(d.horas),
    ocupacion: capacidad ? Math.min(100, r1((d.horas / (capacidad * 24)) * 100)) : 0,
    rotacion: capacidad ? r2(n / capacidad) : 0,
    tarifaMedia: n ? r2(ingresoCent / 100 / n) : 0,
    revpar: capacidad ? r2(ingresoCent / 100 / capacidad) : 0,
    ingreso: ingresoCent / 100,
    estadiaMediaHoras: n ? r1(horasEstadias / n) : 0,
  };
}
