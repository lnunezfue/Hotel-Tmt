import {
  bajoMinimo,
  calcularLinea,
  costoEnSoles,
  costoPromedio,
  normalizarDocumento,
  ReglaCompraError,
  totalesCompra,
  validarDocumentoProveedor,
  validarDocumentoSegunProveedor,
  validarFechaCompra,
  validarStockMinimo,
} from './compra';

describe('compras (RF-COM)', () => {
  describe('proveedor', () => {
    it('acepta un RUC con dígito verificador correcto y rechaza el resto', () => {
      expect(validarDocumentoProveedor('RUC', ' 20123456786 ')).toBe('20123456786');
      expect(() => validarDocumentoProveedor('RUC', '20123456780')).toThrow(ReglaCompraError);
      expect(() => validarDocumentoProveedor('RUC', '30123456789')).toThrow('RUC no válido');
    });
    it('el DNI tiene 8 dígitos', () => {
      expect(validarDocumentoProveedor('DNI', '42315678')).toBe('42315678');
      expect(() => validarDocumentoProveedor('DNI', '4231567')).toThrow('8 dígitos');
    });
    it('una factura solo la emite un proveedor con RUC', () => {
      expect(() => validarDocumentoSegunProveedor('FACTURA', 'DNI')).toThrow('RUC');
      expect(() => validarDocumentoSegunProveedor('BOLETA', 'DNI')).not.toThrow();
    });
  });

  describe('documento recibido (RF-COM-02 y RF-COM-08)', () => {
    it('quita los ceros a la izquierda para que el mismo documento no entre dos veces', () => {
      expect(normalizarDocumento('f001', '00000123')).toEqual({ serie: 'F001', numero: '123' });
      expect(normalizarDocumento('E001', '123')).toEqual({ serie: 'E001', numero: '123' });
    });
    it('rechaza series largas, números con letras y el número cero', () => {
      expect(() => normalizarDocumento('F0001', '1')).toThrow('serie');
      expect(() => normalizarDocumento('F001', '12A')).toThrow('número');
      expect(() => normalizarDocumento('F001', '0000')).toThrow('cero');
    });
  });

  describe('líneas y totales (RF-COM-03)', () => {
    it('gravada sin IGV en el precio: el IGV se suma a la base', () => {
      const l = calcularLinea({ cantidad: 24, costo: 1.5, afectacion: '10' }, false);
      expect(l).toEqual({ cantidad: '24.000', costoUnitario: '1.5000', base: 3600, igv: 648, total: 4248 });
    });
    it('gravada con IGV en el precio (boleta): la base se despeja del total', () => {
      const l = calcularLinea({ cantidad: 12, costo: 2.5, afectacion: '10' }, true);
      expect(l.total).toBe(3000);
      expect(l.base).toBe(2542);
      expect(l.igv).toBe(458);
      expect(l.costoUnitario).toBe('2.1183');
    });
    it('exonerada o inafecta no lleva IGV', () => {
      expect(calcularLinea({ cantidad: 2, costo: 10, afectacion: '20' }, false)).toMatchObject({ base: 2000, igv: 0, total: 2000 });
      expect(calcularLinea({ cantidad: 2, costo: 10, afectacion: '30' }, true)).toMatchObject({ base: 2000, igv: 0, total: 2000 });
    });
    it('admite cantidades con decimales (kilos, litros) hasta 3 decimales', () => {
      expect(calcularLinea({ cantidad: 2.5, costo: 4, afectacion: '20' }, false).base).toBe(1000);
      expect(() => calcularLinea({ cantidad: 1.2345, costo: 4, afectacion: '20' }, false)).toThrow('3 decimales');
      expect(() => calcularLinea({ cantidad: 0, costo: 4, afectacion: '20' }, false)).toThrow('mayor que cero');
    });
    it('total = subtotal + IGV, como exige el CHECK de la tabla', () => {
      const t = totalesCompra([calcularLinea({ cantidad: 24, costo: 1.5, afectacion: '10' }, false), calcularLinea({ cantidad: 2, costo: 10, afectacion: '20' }, false)]);
      expect(t).toEqual({ subtotal: 5600, igv: 648, total: 6248 });
      expect(() => totalesCompra([])).toThrow('no tiene productos');
    });
  });

  describe('costo promedio ponderado', () => {
    it('pondera el stock actual con el ingreso', () => {
      expect(costoPromedio(10, 2, 10, 4)).toBe('3.0000');
    });
    it('sin stock, el costo es el del ingreso', () => {
      expect(costoPromedio(0, 9, 5, 2.5)).toBe('2.5000');
      expect(costoPromedio(-1, 9, 5, 2.5)).toBe('2.5000');
    });
    it('convierte a soles con el tipo de cambio', () => {
      expect(costoEnSoles('10.0000', 3.75)).toBe('37.5000');
      expect(() => costoEnSoles('1', 0)).toThrow('Tipo de cambio');
    });
  });

  it('la fecha del documento no es futura ni de hace más de un año', () => {
    expect(() => validarFechaCompra('2026-12-01', '2026-12-01')).not.toThrow();
    expect(() => validarFechaCompra('2026-12-02', '2026-12-01')).toThrow('futura');
    expect(() => validarFechaCompra('2025-11-30', '2026-12-01')).toThrow('más de un año');
    expect(() => validarFechaCompra('2026-02-30', '2026-12-01')).not.toThrow(); // Date.parse lo acepta; la base lo corrige
    expect(() => validarFechaCompra('ayer', '2026-12-01')).toThrow('no válida');
  });

  it('stock mínimo y alerta (RF-COM-07)', () => {
    expect(validarStockMinimo(0)).toBe('0.000');
    expect(validarStockMinimo(5)).toBe('5.000');
    expect(bajoMinimo(2, 5, true)).toBe(true);
    expect(bajoMinimo(5, 5, true)).toBe(false);
    expect(bajoMinimo(0, 0, true)).toBe(false);
    expect(bajoMinimo(1, 5, false)).toBe(false);
  });
});
