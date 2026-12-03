/**
 * Compras e inventario (S-11 del DT-001: RF-COM-01 a RF-COM-08). Lógica pura y comprobable sin base de datos;
 * los importes se suman en céntimos y las cantidades en milésimas para no arrastrar errores de coma flotante.
 */
import { rucValido } from '../../reservas/domain/reserva';

export class ReglaCompraError extends Error {}

export const TASA_IGV = 0.18;

/** Afectación al IGV de una línea de compra (catálogo 07 de SUNAT). */
export type AfectacionCompra = '10' | '20' | '30';

/** Documentos que se reciben de un proveedor (RF-COM-02). */
export const TIPOS_DOCUMENTO_COMPRA = ['FACTURA', 'BOLETA', 'GUIA_REMISION', 'OTRO'] as const;
export type TipoDocumentoCompra = (typeof TIPOS_DOCUMENTO_COMPRA)[number];

/** Documento del proveedor: RUC con dígito verificador o DNI. Devuelve el número normalizado. */
export function validarDocumentoProveedor(tipo: 'RUC' | 'DNI', numero: string): string {
  const n = numero.trim();
  if (tipo === 'RUC') {
    if (!/^(10|15|17|20)\d{9}$/.test(n) || !rucValido(n)) throw new ReglaCompraError('RUC no válido: revisa los 11 dígitos');
    return n;
  }
  if (!/^\d{8}$/.test(n)) throw new ReglaCompraError('El DNI tiene 8 dígitos');
  return n;
}

export function normalizarRazonSocial(texto: string): string {
  const t = texto.trim().replace(/\s+/g, ' ');
  if (t.length < 2 || t.length > 200) throw new ReglaCompraError('La razón social debe tener entre 2 y 200 caracteres');
  return t;
}

/**
 * Serie y número del documento recibido (RF-COM-02). La serie va en mayúsculas (hasta 4 caracteres) y el número sin
 * ceros a la izquierda: «F001-00000123» y «F001-123» son el mismo documento, así el registro duplicado se detecta
 * (RF-COM-08).
 */
export function normalizarDocumento(serie: string, numero: string): { serie: string; numero: string } {
  const s = serie.trim().toUpperCase();
  if (!/^[A-Z0-9]{1,4}$/.test(s)) throw new ReglaCompraError('La serie admite de 1 a 4 letras o números');
  const n = numero.trim();
  if (!/^\d{1,10}$/.test(n)) throw new ReglaCompraError('El número del documento admite hasta 10 dígitos');
  const sinCeros = n.replace(/^0+(?=\d)/, '');
  if (sinCeros === '0') throw new ReglaCompraError('El número del documento no puede ser cero');
  return { serie: s, numero: sinCeros };
}

/** La factura de compra solo la emite un proveedor con RUC (régimen de comprobantes de pago). */
export function validarDocumentoSegunProveedor(tipo: TipoDocumentoCompra, tipoDocProveedor: 'RUC' | 'DNI'): void {
  if (tipo === 'FACTURA' && tipoDocProveedor !== 'RUC') throw new ReglaCompraError('Una factura solo la emite un proveedor con RUC');
}

export interface LineaPedida {
  cantidad: number;
  /** Costo unitario como figura en el documento: con o sin IGV según `incluyeIgv`. */
  costo: number;
  afectacion: AfectacionCompra;
}

export interface LineaCalculada {
  cantidad: string;
  /** Costo unitario sin IGV, hasta 4 decimales. */
  costoUnitario: string;
  /** Base (cantidad × costo sin IGV), en céntimos. */
  base: number;
  igv: number;
  total: number;
}

/** Cantidad con hasta 3 decimales (12,3 en la base). */
function milesimas(cantidad: number): number {
  if (!Number.isFinite(cantidad) || cantidad <= 0 || cantidad > 999_999) throw new ReglaCompraError('La cantidad debe ser mayor que cero');
  const m = Math.round(cantidad * 1000);
  if (Math.abs(cantidad * 1000 - m) > 1e-6) throw new ReglaCompraError('La cantidad lleva como máximo 3 decimales');
  return m;
}

/**
 * Una línea de la compra (RF-COM-03). Si los precios del documento incluyen IGV (una boleta o un ticket), la base se
 * despeja del total de la línea; si no, el IGV se calcula sobre la base. Las líneas exoneradas o inafectas no llevan IGV.
 */
export function calcularLinea(l: LineaPedida, incluyeIgv: boolean): LineaCalculada {
  const mil = milesimas(l.cantidad);
  if (!Number.isFinite(l.costo) || l.costo < 0 || l.costo > 999_999) throw new ReglaCompraError('El costo unitario no es válido');
  const gravada = l.afectacion === '10';
  const importe = Math.round((l.costo * mil) / 10); // céntimos del importe de la línea (cantidad × costo)
  let base: number;
  let igv: number;
  if (!gravada) {
    base = importe;
    igv = 0;
  } else if (incluyeIgv) {
    base = Math.round(importe / (1 + TASA_IGV));
    igv = importe - base;
  } else {
    base = importe;
    igv = Math.round(base * TASA_IGV);
  }
  const costoSinIgv = base / 100 / (mil / 1000);
  return { cantidad: (mil / 1000).toFixed(3), costoUnitario: costoSinIgv.toFixed(4), base, igv, total: base + igv };
}

/** Totales de la compra: subtotal (todas las bases), IGV y total = subtotal + IGV (ck_compra_totales). */
export function totalesCompra(lineas: LineaCalculada[]): { subtotal: number; igv: number; total: number } {
  if (!lineas.length) throw new ReglaCompraError('La compra no tiene productos');
  if (lineas.length > 100) throw new ReglaCompraError('La compra admite hasta 100 líneas');
  const subtotal = lineas.reduce((s, l) => s + l.base, 0);
  const igv = lineas.reduce((s, l) => s + l.igv, 0);
  return { subtotal, igv, total: subtotal + igv };
}

/**
 * Costo promedio ponderado tras un ingreso: (stock × costo actual + cantidad × costo nuevo) / (stock + cantidad).
 * Con stock en cero o negativo, el costo es el del ingreso. Devuelve 4 decimales.
 */
export function costoPromedio(stock: number, costoActual: number, cantidad: number, costoNuevo: number): string {
  if (!(cantidad > 0)) throw new ReglaCompraError('La cantidad del ingreso debe ser mayor que cero');
  if (!(stock > 0)) return costoNuevo.toFixed(4);
  return ((stock * costoActual + cantidad * costoNuevo) / (stock + cantidad)).toFixed(4);
}

/** Costo en soles de un ingreso en otra moneda (RF-FAC-22: tipo de cambio de la fecha del documento). */
export function costoEnSoles(costoUnitario: string, tipoCambio: number): string {
  if (!(tipoCambio > 0)) throw new ReglaCompraError('Tipo de cambio no válido');
  return (Number(costoUnitario) * tipoCambio).toFixed(4);
}

/** La fecha del documento no puede ser futura ni de hace más de un año (error de digitación). */
export function validarFechaCompra(fecha: string, hoy: string): void {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha) || Number.isNaN(Date.parse(`${fecha}T00:00:00Z`))) throw new ReglaCompraError('Fecha de emisión no válida');
  if (fecha > hoy) throw new ReglaCompraError('La fecha de emisión no puede ser futura');
  const limite = new Date(`${hoy}T00:00:00Z`);
  limite.setUTCFullYear(limite.getUTCFullYear() - 1);
  if (fecha < limite.toISOString().slice(0, 10)) throw new ReglaCompraError('La fecha de emisión tiene más de un año');
}

/** Movimientos manuales del kardex (RF-COM-06). La compra y el consumo los genera el sistema. */
export const AJUSTES = {
  AJUSTE_POSITIVO: { signo: 1, texto: 'Sobrante en el inventario físico' },
  AJUSTE_NEGATIVO: { signo: -1, texto: 'Faltante en el inventario físico' },
  MERMA: { signo: -1, texto: 'Merma o producto vencido' },
  CONSUMO_INTERNO: { signo: -1, texto: 'Consumo del hotel (amenities, limpieza)' },
} as const;
export type ConceptoAjuste = keyof typeof AJUSTES;

export function normalizarObservacion(texto: string, minimo = 5): string {
  const t = texto.trim().replace(/\s+/g, ' ');
  if (t.length < minimo || t.length > 200) throw new ReglaCompraError(`Explica el motivo (de ${minimo} a 200 caracteres)`);
  return t;
}

export function validarCantidadMovimiento(cantidad: number): string {
  return (milesimas(cantidad) / 1000).toFixed(3);
}

/** Stock mínimo (RF-COM-07): cero o positivo, con hasta 3 decimales. */
export function validarStockMinimo(minimo: number): string {
  if (minimo === 0) return '0.000';
  return validarCantidadMovimiento(minimo);
}

/** Alerta de stock mínimo (RF-COM-07): solo para productos con control de stock y un mínimo configurado. */
export function bajoMinimo(stock: number, minimo: number, controla: boolean): boolean {
  return controla && minimo > 0 && stock < minimo;
}
