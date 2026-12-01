/**
 * Consumos de la tiendita para las habitaciones (observaciones de gerencia D6) y catálogo de productos (D5). Lógica pura; importes en
 * céntimos donde se suman.
 */
import { aCentimos, aSoles, LineaCuenta } from '../../estancias/domain/cobro';

export class ReglaVentaError extends Error {}

export interface ProductoVenta {
  id: number;
  nombre: string;
  /** Precio con IGV, en soles. */
  precio: string;
  activo: boolean;
}

/** Junta las cantidades del mismo producto y arma las líneas del comprobante con el precio del catálogo. */
export function armarLineas(pedido: Array<{ productoId: number; cantidad: number }>, catalogo: ProductoVenta[]): LineaCuenta[] {
  if (!pedido.length) throw new ReglaVentaError('Agrega al menos un producto');
  const cantidades = new Map<number, number>();
  for (const p of pedido) {
    if (!Number.isInteger(p.cantidad) || p.cantidad < 1 || p.cantidad > 99) throw new ReglaVentaError('La cantidad va de 1 a 99 unidades');
    cantidades.set(p.productoId, (cantidades.get(p.productoId) ?? 0) + p.cantidad);
  }
  return [...cantidades.entries()].map(([id, cantidad]) => {
    const prod = catalogo.find((x) => x.id === id);
    if (!prod) throw new ReglaVentaError('Uno de los productos no existe');
    if (!prod.activo) throw new ReglaVentaError(`«${prod.nombre}» está desactivado`);
    if (cantidad > 99) throw new ReglaVentaError(`Demasiadas unidades de «${prod.nombre}»`);
    if (!(aCentimos(prod.precio) > 0)) throw new ReglaVentaError(`«${prod.nombre}» no tiene precio`);
    return { tipo: 'CARGO' as const, descripcion: prod.nombre, cantidad, precioUnitario: aSoles(aCentimos(prod.precio)), total: aSoles(aCentimos(prod.precio) * cantidad), productoId: id };
  });
}

export function normalizarNombre(nombre: string, que = 'El nombre'): string {
  const t = nombre.trim().replace(/\s+/g, ' ');
  if (t.length < 2 || t.length > 120) throw new ReglaVentaError(`${que} debe tener entre 2 y 120 caracteres`);
  return t;
}

export function validarPrecio(precio: number): string {
  if (!Number.isFinite(precio) || precio <= 0 || precio > 99_999) throw new ReglaVentaError('El precio debe ser mayor que cero');
  if (Math.abs(precio * 100 - Math.round(precio * 100)) > 1e-6) throw new ReglaVentaError('El precio lleva como máximo dos decimales');
  return precio.toFixed(2);
}

/** Código interno a partir del nombre: «Agua mineral 625 ml» → «AGUA-MINERAL-625», sin repetir uno existente. */
export function codigoProducto(nombre: string, existentes: string[]): string {
  const base = nombre
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 24)
    .replace(/-$/, '') || 'PRODUCTO';
  const usados = new Set(existentes);
  if (!usados.has(base)) return base;
  for (let i = 2; ; i++) if (!usados.has(`${base}-${i}`)) return `${base}-${i}`;
}
