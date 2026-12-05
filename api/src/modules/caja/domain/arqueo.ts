/**
 * Arqueo de caja por método de pago (spec S-13 D10) y nombres de caja (D9). Lógica pura, importes en céntimos.
 */
export class ReglaCajaError extends Error {}

export interface MovimientoArqueo {
  metodoPagoId: number;
  esEfectivo: boolean;
  /** +1 ingreso, −1 egreso. */
  signo: number;
  centimos: number;
}

/** Lo que debería haber por método: el efectivo incluye el monto de apertura. */
export function esperadoPorMetodo(aperturaCentimos: number, efectivoId: number, movimientos: MovimientoArqueo[]): Map<number, number> {
  const m = new Map<number, number>([[efectivoId, aperturaCentimos]]);
  for (const x of movimientos) m.set(x.metodoPagoId, (m.get(x.metodoPagoId) ?? 0) + x.signo * x.centimos);
  return m;
}

export interface ArqueoMetodo {
  metodoPagoId: number;
  esperado: number;
  declarado: number;
  diferencia: number;
}

/**
 * Arma el arqueo con lo declarado por el cajero. Cada método declarado debe existir y no repetirse; un método con
 * movimientos que no se declara queda fuera (solo el efectivo es obligatorio y llega aparte).
 */
export function armarArqueo(esperado: Map<number, number>, declarados: Array<{ metodoPagoId: number; centimos: number }>, metodosValidos: number[]): ArqueoMetodo[] {
  const vistos = new Set<number>();
  return declarados.map((d) => {
    if (!metodosValidos.includes(d.metodoPagoId)) throw new ReglaCajaError('Método de pago no válido en el arqueo');
    if (vistos.has(d.metodoPagoId)) throw new ReglaCajaError('Un método de pago aparece dos veces en el arqueo');
    if (!Number.isInteger(d.centimos) || d.centimos < 0) throw new ReglaCajaError('Lo declarado no puede ser negativo');
    vistos.add(d.metodoPagoId);
    const e = esperado.get(d.metodoPagoId) ?? 0;
    return { metodoPagoId: d.metodoPagoId, esperado: e, declarado: d.centimos, diferencia: d.centimos - e };
  });
}

export function normalizarNombreCaja(nombre: string): string {
  const t = nombre.trim().replace(/\s+/g, ' ');
  if (t.length < 2 || t.length > 60) throw new ReglaCajaError('El nombre de la caja debe tener entre 2 y 60 caracteres');
  return t;
}

// ── Liquidación formal (observaciones de gerencia del 29/11, D8–D12) ──

/** Billetes y monedas en circulación en soles, de mayor a menor. */
export const DENOMINACIONES: ReadonlyArray<{ valor: number; tipo: 'BILLETE' | 'MONEDA' }> = [
  { valor: 200, tipo: 'BILLETE' },
  { valor: 100, tipo: 'BILLETE' },
  { valor: 50, tipo: 'BILLETE' },
  { valor: 20, tipo: 'BILLETE' },
  { valor: 10, tipo: 'BILLETE' },
  { valor: 5, tipo: 'MONEDA' },
  { valor: 2, tipo: 'MONEDA' },
  { valor: 1, tipo: 'MONEDA' },
  { valor: 0.5, tipo: 'MONEDA' },
  { valor: 0.2, tipo: 'MONEDA' },
  { valor: 0.1, tipo: 'MONEDA' },
];

/**
 * Conteo del efectivo por denominación: cada valor una sola vez, cantidades enteras. Devuelve el total en céntimos y
 * solo las denominaciones con unidades (lo que se guarda).
 */
export function contarEfectivo(conteo: Array<{ denominacion: number; cantidad: number }>): { centimos: number; filas: Array<{ denominacion: number; cantidad: number }> } {
  const vistos = new Set<number>();
  let centimos = 0;
  const filas: Array<{ denominacion: number; cantidad: number }> = [];
  for (const c of conteo) {
    const cent = Math.round(c.denominacion * 100);
    if (!DENOMINACIONES.some((d) => Math.round(d.valor * 100) === cent)) throw new ReglaCajaError(`S/ ${c.denominacion} no es un billete ni una moneda en circulación`);
    if (vistos.has(cent)) throw new ReglaCajaError(`La denominación de S/ ${c.denominacion} aparece dos veces`);
    if (!Number.isInteger(c.cantidad) || c.cantidad < 0 || c.cantidad > 100_000) throw new ReglaCajaError('La cantidad de billetes o monedas debe ser un número entero');
    vistos.add(cent);
    centimos += cent * c.cantidad;
    if (c.cantidad > 0) filas.push({ denominacion: cent / 100, cantidad: c.cantidad });
  }
  return { centimos, filas };
}

/** Si algún método no cuadra, el cierre exige explicar por qué (10 a 500 caracteres). */
export function validarJustificacion(diferenciasCentimos: number[], justificacion: string | null | undefined): string | null {
  const texto = justificacion?.trim().replace(/\s+/g, ' ') ?? '';
  const descuadre = diferenciasCentimos.some((d) => d !== 0);
  if (descuadre && texto.length < 10) throw new ReglaCajaError('La caja no cuadra: explica la diferencia (al menos 10 caracteres) antes de cerrar');
  if (texto.length > 500) throw new ReglaCajaError('La justificación admite hasta 500 caracteres');
  return texto || null;
}

export type EstadoRevision = 'PENDIENTE' | 'CONFORME' | 'OBSERVADA';

/** Revisión del supervisor: nunca de su propio turno; conforme es definitivo; observar exige un comentario. */
export function validarRevision(
  turno: { cerrado: boolean; cajeroId: number; revision: EstadoRevision | null },
  revisorId: number,
  nuevo: 'CONFORME' | 'OBSERVADA',
  comentario: string | null | undefined,
): string | null {
  if (!turno.cerrado) throw new ReglaCajaError('El turno sigue abierto: se revisa después del cierre');
  if (turno.cajeroId === revisorId) throw new ReglaCajaError('Nadie revisa su propio turno de caja');
  if (turno.revision === 'CONFORME') throw new ReglaCajaError('La liquidación ya tiene conformidad y no se modifica');
  const texto = comentario?.trim().replace(/\s+/g, ' ') ?? '';
  if (nuevo === 'OBSERVADA' && texto.length < 10) throw new ReglaCajaError('Indica qué se observa (al menos 10 caracteres)');
  if (texto.length > 500) throw new ReglaCajaError('El comentario admite hasta 500 caracteres');
  return texto || null;
}

/** Sustento de un gasto: el número del documento del proveedor (boleta, factura o recibo). */
export function validarSustento(concepto: string, documento: string | null | undefined): string | null {
  const d = documento?.trim().toUpperCase().replace(/\s+/g, ' ') ?? '';
  if (concepto === 'GASTO' && d.length < 3) throw new ReglaCajaError('Un gasto necesita el número de la boleta, factura o recibo que lo sustenta');
  if (d.length > 40) throw new ReglaCajaError('El número de documento admite hasta 40 caracteres');
  return d || null;
}
