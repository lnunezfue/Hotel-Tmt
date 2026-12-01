import { armarLineas, codigoProducto, ReglaVentaError, validarPrecio } from './venta';

const catalogo = [
  { id: 1, nombre: 'Agua mineral', precio: '3.00', activo: true },
  { id: 2, nombre: 'Papas', precio: '3.50', activo: true },
  { id: 3, nombre: 'Retirado', precio: '5.00', activo: false },
];

describe('Consumos de la tiendita', () => {
  it('junta cantidades del mismo producto y usa el precio del catálogo', () => {
    expect(armarLineas([{ productoId: 1, cantidad: 2 }, { productoId: 2, cantidad: 1 }, { productoId: 1, cantidad: 1 }], catalogo)).toEqual([
      { tipo: 'CARGO', descripcion: 'Agua mineral', cantidad: 3, precioUnitario: '3.00', total: '9.00', productoId: 1 },
      { tipo: 'CARGO', descripcion: 'Papas', cantidad: 1, precioUnitario: '3.50', total: '3.50', productoId: 2 },
    ]);
  });
  it('rechaza pedidos vacíos, cantidades raras y productos desactivados o ajenos', () => {
    expect(() => armarLineas([], catalogo)).toThrow(ReglaVentaError);
    expect(() => armarLineas([{ productoId: 1, cantidad: 0 }], catalogo)).toThrow('1 a 99');
    expect(() => armarLineas([{ productoId: 1, cantidad: 1.5 }], catalogo)).toThrow('1 a 99');
    expect(() => armarLineas([{ productoId: 3, cantidad: 1 }], catalogo)).toThrow('desactivado');
    expect(() => armarLineas([{ productoId: 9, cantidad: 1 }], catalogo)).toThrow('no existe');
  });
  it('valida el precio', () => {
    expect(validarPrecio(3.5)).toBe('3.50');
    expect(() => validarPrecio(0)).toThrow(ReglaVentaError);
    expect(() => validarPrecio(1.234)).toThrow('dos decimales');
  });
  it('arma un código único desde el nombre', () => {
    expect(codigoProducto('Agua mineral 625 ml', [])).toBe('AGUA-MINERAL-625-ML');
    expect(codigoProducto('Jabón', ['JABON'])).toBe('JABON-2');
  });
});
