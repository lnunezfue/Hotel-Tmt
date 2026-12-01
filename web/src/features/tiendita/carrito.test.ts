import { describe, expect, it } from 'vitest';
import { cambiar, categorias, lineas, total, unidades, type ProductoTienda } from './carrito';

const ps: ProductoTienda[] = [
  { id: 1, nombre: 'Agua', precio: '3.00', categoria: 'Bebidas', tipo: 'BIEN' },
  { id: 2, nombre: 'Snack', precio: '3.50', categoria: 'Snacks', tipo: 'BIEN' },
  { id: 3, nombre: 'Gaseosa', precio: '0.10', categoria: 'Bebidas', tipo: 'BIEN' },
];

describe('carrito de la tiendita', () => {
  it('suma, resta y saca productos en cero', () => {
    let c = cambiar({}, 1, 1);
    c = cambiar(c, 1, 2);
    c = cambiar(c, 2, 1);
    expect(c).toEqual({ 1: 3, 2: 1 });
    expect(cambiar(c, 2, -1)).toEqual({ 1: 3 });
    expect(cambiar({}, 1, -1)).toEqual({});
    expect(cambiar({ 1: 98 }, 1, 5)).toEqual({ 1: 99 });
  });
  it('calcula líneas y total sin errores de redondeo', () => {
    const c = { 1: 3, 2: 1, 3: 3 };
    expect(lineas(c, ps).map((l) => l.subtotal)).toEqual([9, 3.5, 0.3]);
    expect(total(c, ps)).toBe(12.8);
    expect(unidades(c)).toBe(7);
  });
  it('lista las categorías en orden de llegada', () => {
    expect(categorias(ps)).toEqual(['Bebidas', 'Snacks']);
  });
});
