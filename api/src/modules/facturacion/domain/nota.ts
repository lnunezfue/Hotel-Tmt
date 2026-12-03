/**
 * Notas de crédito y débito (RF-FAC-12, RF-FAC-15). Lógica pura; importes en céntimos.
 *
 * Reglas de SUNAT que se aplican aquí:
 * - La nota modifica una FACTURA o una BOLETA (un comprobante INTERNO se anula directamente).
 * - La serie de la nota empieza con la letra del comprobante que modifica: F si es factura, B si es boleta.
 * - El receptor es el mismo del comprobante de origen y el motivo sale del catálogo 09 (NC) o 10 (ND).
 * - Lo acreditado por todas las notas de crédito no supera el total del comprobante (más sus notas de débito).
 */
export class ReglaNotaError extends Error {}

export type TipoNota = 'NOTA_CREDITO' | 'NOTA_DEBITO';
export type TipoOrigen = 'FACTURA' | 'BOLETA';

/** Cómo se arma la nota según su motivo. */
export type FormaNota = 'TOTAL' | 'ITEMS' | 'MONTO';

/**
 * Catálogo 09 (NC) y 10 (ND) que maneja el sistema. Los motivos 03 (corrección de la descripción, con importes en
 * cero) y 13 (ajuste de cuotas de una venta al crédito) no aplican: el hotel cobra al contado.
 */
export const FORMA_MOTIVO: Record<TipoNota, Record<string, FormaNota>> = {
  NOTA_CREDITO: { '01': 'TOTAL', '02': 'TOTAL', '06': 'TOTAL', '05': 'ITEMS', '07': 'ITEMS', '04': 'MONTO', '09': 'MONTO' },
  NOTA_DEBITO: { '01': 'MONTO', '02': 'MONTO', '03': 'MONTO' },
};

/** Los motivos que devuelven la mercadería al almacén. */
export const MOTIVOS_DEVOLUCION = ['06', '07'];

export function formaDeMotivo(tipo: TipoNota, codigo: string): FormaNota {
  const f = FORMA_MOTIVO[tipo][codigo];
  if (!f) throw new ReglaNotaError(`El motivo ${codigo} no se usa en ${tipo === 'NOTA_CREDITO' ? 'notas de crédito' : 'notas de débito'} de este sistema`);
  return f;
}

export function letraSerieNota(origen: string): 'F' | 'B' {
  if (origen === 'FACTURA') return 'F';
  if (origen === 'BOLETA') return 'B';
  throw new ReglaNotaError('Solo se emiten notas sobre una factura o una boleta; un comprobante interno se anula directamente');
}

/** El comprobante de origen debe estar vigente (no anulado ni rechazado por SUNAT). */
export function validarOrigen(estadoSunat: string): void {
  if (['ANULADO', 'POR_ANULAR', 'RECHAZADO'].includes(estadoSunat)) throw new ReglaNotaError('El comprobante está anulado o rechazado: no admite notas');
}

export function normalizarSustento(texto: string): string {
  const s = texto.trim().replace(/\s+/g, ' ');
  if (s.length < 5) throw new ReglaNotaError('Escribe el sustento de la nota (al menos 5 letras)');
  if (s.length > 250) throw new ReglaNotaError('El sustento admite hasta 250 caracteres');
  return s;
}

/** Línea del comprobante de origen, con lo que ya devolvieron otras notas de crédito por ítem. */
export interface LineaOrigen {
  item: number;
  descripcion: string;
  productoId: number | null;
  cantidad: number;
  /** Precio unitario con IGV, en céntimos. */
  precio: number;
  total: number;
  afectacion: string;
  cantidadAcreditada: number;
}

export interface LineaNota {
  itemOrigen: number | null;
  descripcion: string;
  productoId: number | null;
  cantidad: number;
  precio: number;
  valorVenta: number;
  igv: number;
  total: number;
  afectacion: string;
}

const TASA_IGV = 0.18;
const desglosar = (total: number, afectacion: string) => {
  if (afectacion !== '10') return { valorVenta: total, igv: 0 };
  const valorVenta = Math.round(total / (1 + TASA_IGV));
  return { valorVenta, igv: total - valorVenta };
};
const linea = (l: Omit<LineaNota, 'valorVenta' | 'igv'>): LineaNota => ({ ...l, ...desglosar(l.total, l.afectacion) });

/** Anulación o devolución total: copia todas las líneas. Solo si nada se acreditó antes. */
export function lineasTotal(origen: LineaOrigen[], acreditadoAntes: number): LineaNota[] {
  if (acreditadoAntes > 0) throw new ReglaNotaError('El comprobante ya tiene notas de crédito: usa la devolución por ítem o la disminución en el valor');
  return origen.map((l) => linea({ itemOrigen: l.item, descripcion: l.descripcion, productoId: l.productoId, cantidad: l.cantidad, precio: l.precio, total: l.total, afectacion: l.afectacion }));
}

/** Devolución o descuento por ítem: cantidades de algunas líneas, sin pasar lo que queda de cada una. */
export function lineasPorItems(origen: LineaOrigen[], pedidos: Array<{ item: number; cantidad: number }>, conDescuentoGlobal = false): LineaNota[] {
  if (conDescuentoGlobal) throw new ReglaNotaError('El comprobante tiene un descuento global: usa la anulación total o la disminución en el valor');
  if (!pedidos.length) throw new ReglaNotaError('Elige al menos una línea');
  const vistos = new Set<number>();
  return pedidos.map((p) => {
    const l = origen.find((o) => o.item === p.item);
    if (!l) throw new ReglaNotaError(`La línea ${p.item} no existe en el comprobante`);
    if (vistos.has(p.item)) throw new ReglaNotaError(`La línea ${p.item} está repetida`);
    vistos.add(p.item);
    const queda = Math.round((l.cantidad - l.cantidadAcreditada) * 1000) / 1000;
    if (!(p.cantidad > 0) || Math.round(p.cantidad * 1000) !== p.cantidad * 1000) throw new ReglaNotaError(`Cantidad no válida en «${l.descripcion}»`);
    if (p.cantidad > queda) throw new ReglaNotaError(`De «${l.descripcion}» solo quedan ${queda} por acreditar`);
    // La última unidad se lleva el resto para que la suma de notas cuadre con el total de la línea
    const total = p.cantidad === queda ? l.total - Math.round(l.precio * l.cantidadAcreditada) : Math.round(l.precio * p.cantidad);
    return linea({ itemOrigen: l.item, descripcion: l.descripcion, productoId: l.productoId, cantidad: p.cantidad, precio: l.precio, total, afectacion: l.afectacion });
  });
}

/** Descuento global, disminución o aumento del valor, intereses o penalidad: una línea por el monto. */
export function lineaPorMonto(descripcion: string, monto: number, afectacion: string): LineaNota[] {
  if (!Number.isInteger(monto) || monto <= 0) throw new ReglaNotaError('El monto debe ser mayor a cero');
  return [linea({ itemOrigen: null, descripcion, productoId: null, cantidad: 1, precio: monto, total: monto, afectacion })];
}

/**
 * La afectación de una nota por monto: la del comprobante de origen. Si mezcla gravado con exonerado o exportación,
 * no hay una sola base a la que aplicar el monto.
 */
export function afectacionUnica(origen: Array<{ afectacion: string }>): string {
  const distintas = [...new Set(origen.map((l) => l.afectacion))];
  if (distintas.length !== 1) throw new ReglaNotaError('El comprobante mezcla operaciones gravadas y no gravadas: usa la nota por ítem');
  return distintas[0];
}

/** Lo que aún se puede acreditar: total del origen más sus notas de débito menos sus notas de crédito. */
export function saldoAcreditable(totalOrigen: number, debitos: number, creditos: number): number {
  return totalOrigen + debitos - creditos;
}

/**
 * Totales de la nota. `descuento` solo en la anulación total de un comprobante con descuento global: la nota lleva
 * el mismo descuento para que su total sea el del comprobante.
 */
export function totalesNota(lineas: LineaNota[], tipo: TipoNota, saldo: number, descuento = { base: 0, igv: 0 }) {
  const total = lineas.reduce((s, l) => s + l.total, 0) - descuento.base - descuento.igv;
  if (total <= 0) throw new ReglaNotaError('La nota no tiene importe');
  if (tipo === 'NOTA_CREDITO' && total > saldo) {
    throw new ReglaNotaError(`La nota de crédito (S/ ${(total / 100).toFixed(2)}) supera lo que queda por acreditar del comprobante (S/ ${(saldo / 100).toFixed(2)})`);
  }
  const por = (grupo: (a: string) => boolean) => lineas.filter((l) => grupo(l.afectacion)).reduce((s, l) => s + l.valorVenta, 0);
  return {
    gravada: por((a) => a === '10') - descuento.base,
    exonerada: por((a) => a === '20'),
    inafecta: por((a) => a === '30'),
    exportacion: por((a) => a === '40'),
    igv: lineas.reduce((s, l) => s + l.igv, 0) - descuento.igv,
    total,
    descuentoBase: descuento.base,
    descuentoIgv: descuento.igv,
  };
}
