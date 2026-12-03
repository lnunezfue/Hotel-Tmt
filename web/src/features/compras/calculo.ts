/**
 * Vista previa de los totales de una compra mientras se digita. Replica el cálculo de la API
 * (api/src/modules/compras/domain/compra.ts): la API vuelve a calcular y lo que guarda es lo que manda.
 */
export const TASA_IGV = 0.18;
export type Afectacion = '10' | '20' | '30';
export interface LineaBorrador { productoId: string; cantidad: string; costo: string; afectacion: Afectacion }

export const AFECTACIONES: Array<{ id: Afectacion; texto: string }> = [
  { id: '10', texto: 'Gravado' },
  { id: '20', texto: 'Exonerado' },
  { id: '30', texto: 'Inafecto' },
];

/** Importe de la línea en céntimos: base imponible, IGV y total. Línea incompleta → null. */
export function lineaCompra(l: Pick<LineaBorrador, 'cantidad' | 'costo' | 'afectacion'>, incluyeIgv: boolean): { base: number; igv: number; total: number } | null {
  const cantidad = Number(l.cantidad);
  const costo = Number(l.costo);
  if (!(cantidad > 0) || !(costo >= 0) || l.cantidad === '' || l.costo === '') return null;
  const mil = Math.round(cantidad * 1000);
  const importe = Math.round((costo * mil) / 10);
  if (l.afectacion !== '10') return { base: importe, igv: 0, total: importe };
  const base = incluyeIgv ? Math.round(importe / (1 + TASA_IGV)) : importe;
  const igv = incluyeIgv ? importe - base : Math.round(base * TASA_IGV);
  return { base, igv, total: base + igv };
}

export function totalesBorrador(lineas: LineaBorrador[], incluyeIgv: boolean): { subtotal: number; igv: number; total: number; completas: boolean } {
  const calc = lineas.map((l) => (l.productoId ? lineaCompra(l, incluyeIgv) : null));
  const validas = calc.filter((c): c is NonNullable<typeof c> => c !== null);
  const subtotal = validas.reduce((s, c) => s + c.base, 0);
  const igv = validas.reduce((s, c) => s + c.igv, 0);
  return { subtotal, igv, total: subtotal + igv, completas: lineas.length > 0 && validas.length === lineas.length };
}

/** Céntimos → "1,234.50" */
export const montoDe = (centimos: number) => (centimos / 100).toLocaleString('es-PE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** Etiqueta de los movimientos de inventario (concepto_movimiento). */
export const CONCEPTOS: Record<string, string> = {
  COMPRA: 'Compra',
  VENTA: 'Venta / consumo',
  DEVOLUCION_CLIENTE: 'Devolución de cliente',
  DEVOLUCION_PROVEEDOR: 'Devolución al proveedor',
  AJUSTE_POSITIVO: 'Ajuste positivo',
  AJUSTE_NEGATIVO: 'Ajuste negativo',
  MERMA: 'Merma',
  CONSUMO_INTERNO: 'Consumo interno',
  TRANSFERENCIA_SALIDA: 'Transferencia (salida)',
  TRANSFERENCIA_INGRESO: 'Transferencia (ingreso)',
};
