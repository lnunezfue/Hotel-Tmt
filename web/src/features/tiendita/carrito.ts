/** Carrito de la tiendita (observaciones de gerencia D6). Lógica pura; los importes se suman en céntimos. */
export interface ProductoTienda { id: number; nombre: string; precio: string; categoria: string; tipo: 'BIEN' | 'SERVICIO' }
export type Carrito = Record<number, number>;

export const MAX_UNIDADES = 99;

/** Suma o resta unidades; en 0 el producto sale del carrito. */
export function cambiar(c: Carrito, productoId: number, delta: number): Carrito {
  const n = Math.max(0, Math.min(MAX_UNIDADES, (c[productoId] ?? 0) + delta));
  const { [productoId]: _, ...resto } = c;
  return n === 0 ? resto : { ...resto, [productoId]: n };
}

export function lineas(c: Carrito, productos: ProductoTienda[]) {
  return productos
    .filter((p) => (c[p.id] ?? 0) > 0)
    .map((p) => ({ producto: p, cantidad: c[p.id], subtotal: (Math.round(Number(p.precio) * 100) * c[p.id]) / 100 }));
}

export function total(c: Carrito, productos: ProductoTienda[]): number {
  return lineas(c, productos).reduce((a, l) => a + Math.round(l.subtotal * 100), 0) / 100;
}

export function unidades(c: Carrito): number {
  return Object.values(c).reduce((a, n) => a + n, 0);
}

/** Categorías en el orden en que llegan los productos. */
export function categorias(productos: ProductoTienda[]): string[] {
  return [...new Set(productos.map((p) => p.categoria))];
}
