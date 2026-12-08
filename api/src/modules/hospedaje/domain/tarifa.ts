/**
 * Vigencia de tarifas (spec S-04 §5.2, D6–D7). Las fechas son `YYYY-MM-DD` en hora de Lima, igual que la
 * columna DATE: comparar cadenas de ese formato equivale a comparar fechas.
 */

export const PRECIO_MAXIMO = 99_999;

export class ReglaTarifaError extends Error {}

export interface Vigencia {
  id: number;
  desde: string;
  hasta: string | null;
  activo?: boolean;
}

const FECHA = /^\d{4}-\d{2}-\d{2}$/;

export function esFecha(valor: string): boolean {
  if (!FECHA.test(valor)) return false;
  const d = new Date(`${valor}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === valor;
}

/** Fecha de hoy en Lima (UTC−5, sin horario de verano). */
export function hoyLima(ahora: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Lima', year: 'numeric', month: '2-digit', day: '2-digit' }).format(ahora);
}

export function sumarDias(fecha: string, dias: number): string {
  const d = new Date(`${fecha}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + dias);
  return d.toISOString().slice(0, 10);
}

/** Columna DATE ↔ cadena: Prisma devuelve la fecha a medianoche UTC. */
export const fechaDeDb = (d: Date): string => d.toISOString().slice(0, 10);
export const fechaADb = (f: string): Date => new Date(`${f}T00:00:00Z`);

export function cubre(t: Vigencia, fecha: string): boolean {
  return t.activo !== false && t.desde <= fecha && (t.hasta === null || t.hasta >= fecha);
}

/** La tarifa que rige en la fecha: entre las que la cubren, la que empezó más tarde. */
export function tarifaVigente<T extends Vigencia>(tarifas: T[], fecha: string): T | null {
  let elegida: T | null = null;
  for (const t of tarifas) if (cubre(t, fecha) && (!elegida || t.desde > elegida.desde)) elegida = t;
  return elegida;
}

/** La próxima tarifa programada después de la fecha (para mostrar "desde el 15/12: S/ 90"). */
export function tarifaProgramada<T extends Vigencia>(tarifas: T[], fecha: string): T | null {
  let elegida: T | null = null;
  for (const t of tarifas) if (t.activo !== false && t.desde > fecha && (!elegida || t.desde < elegida.desde)) elegida = t;
  return elegida;
}

export function validarPrecio(precio: number): void {
  if (!Number.isFinite(precio) || precio <= 0) throw new ReglaTarifaError('El precio debe ser mayor que cero');
  if (precio > PRECIO_MAXIMO) throw new ReglaTarifaError(`El precio no puede superar S/ ${PRECIO_MAXIMO.toLocaleString('es-PE')}`);
  if (Math.round(precio * 100) !== precio * 100) throw new ReglaTarifaError('El precio admite como máximo dos decimales');
}

/** Cómo queda la línea de precios de una clave (sucursal, tipo, canal, turno) al cargar un precio para un rango. */
export interface PlanTarifa {
  /** Empezaban antes del rango: terminan el día anterior. */
  cerrar: Array<{ id: number; hasta: string }>;
  /** Empezaban dentro del rango y seguían después: empiezan al día siguiente del rango. */
  mover: Array<{ id: number; desde: string }>;
  /** El precio que regía antes del rango vuelve al terminar (temporada con «hasta»). */
  continuar: Array<{ deId: number; desde: string; hasta: string | null }>;
  /** Quedaban por completo dentro del rango: los reemplaza el precio nuevo. */
  quitar: number[];
}

/**
 * Precio nuevo que rige de `desde` a `hasta` (gerencia 8/12; sin `hasta`, sin fin). Lo que se superpone se
 * acomoda para que nunca haya dos precios el mismo día: lo anterior se cierra la víspera, lo que cae dentro se
 * reemplaza y, en una temporada con fin, el precio de antes vuelve al día siguiente. No se tocan días pasados.
 */
export function planificarTarifa(existentes: Vigencia[], desde: string, hoy: string, hasta: string | null = null): PlanTarifa {
  if (!esFecha(desde)) throw new ReglaTarifaError('Fecha de inicio no válida');
  if (desde < hoy) throw new ReglaTarifaError('La tarifa no puede regir desde una fecha pasada');
  if (hasta !== null) {
    if (!esFecha(hasta)) throw new ReglaTarifaError('Fecha de fin no válida');
    if (hasta < desde) throw new ReglaTarifaError('La fecha de fin no puede ser anterior a la de inicio');
  }
  const plan: PlanTarifa = { cerrar: [], mover: [], continuar: [], quitar: [] };
  const despues = hasta === null ? null : sumarDias(hasta, 1);
  for (const t of existentes) {
    if (t.activo === false) continue;
    const seCruza = (hasta === null || t.desde <= hasta) && (t.hasta === null || t.hasta >= desde);
    if (!seCruza) continue;
    const sigueDespues = despues !== null && (t.hasta === null || t.hasta >= despues);
    if (t.desde < desde) {
      plan.cerrar.push({ id: t.id, hasta: sumarDias(desde, -1) });
      if (sigueDespues) plan.continuar.push({ deId: t.id, desde: despues!, hasta: t.hasta });
    } else if (sigueDespues) {
      plan.mover.push({ id: t.id, desde: despues! });
    } else {
      plan.quitar.push(t.id);
    }
  }
  return plan;
}

/** Días de [desde, hasta] sin ningún precio activo: devuelve los tramos sin precio, en orden. */
export function tramosSinPrecio(tarifas: Vigencia[], desde: string, hasta: string): Array<{ desde: string; hasta: string }> {
  const activas = tarifas.filter((t) => t.activo !== false);
  const tramos: Array<{ desde: string; hasta: string }> = [];
  let dia = desde;
  while (dia <= hasta) {
    if (activas.some((t) => cubre(t, dia))) {
      dia = sumarDias(dia, 1);
      continue;
    }
    const inicio = dia;
    while (dia <= hasta && !activas.some((t) => cubre(t, dia))) dia = sumarDias(dia, 1);
    tramos.push({ desde: inicio, hasta: sumarDias(dia, -1) });
  }
  return tramos;
}

/** Instante en que empieza un día de Lima (`YYYY-MM-DD`, UTC−5 todo el año). */
export const inicioDiaLima = (fecha: string): Date => new Date(`${fecha}T00:00:00-05:00`);
