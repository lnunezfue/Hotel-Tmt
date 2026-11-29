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
