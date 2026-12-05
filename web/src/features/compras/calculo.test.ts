import { describe, expect, it } from 'vitest';
import { lineaCompra, montoDe, totalesBorrador } from './calculo';

describe('vista previa de la compra', () => {
  it('precios sin IGV: el IGV se suma', () => {
    expect(lineaCompra({ cantidad: '24', costo: '1.5', afectacion: '10' }, false)).toEqual({ base: 3600, igv: 648, total: 4248 });
  });
  it('precios con IGV: el IGV se desglosa del importe', () => {
    expect(lineaCompra({ cantidad: '10', costo: '11.8', afectacion: '10' }, true)).toEqual({ base: 10000, igv: 1800, total: 11800 });
  });
  it('exonerado e inafecto no llevan IGV', () => {
    expect(lineaCompra({ cantidad: '2', costo: '5', afectacion: '20' }, false)).toEqual({ base: 1000, igv: 0, total: 1000 });
    expect(lineaCompra({ cantidad: '2', costo: '5', afectacion: '30' }, true)).toEqual({ base: 1000, igv: 0, total: 1000 });
  });
  it('línea incompleta no suma y marca la compra como incompleta', () => {
    expect(lineaCompra({ cantidad: '', costo: '5', afectacion: '10' }, false)).toBeNull();
    const t = totalesBorrador([
      { productoId: '1', cantidad: '24', costo: '1.5', afectacion: '10' },
      { productoId: '', cantidad: '1', costo: '1', afectacion: '10' },
    ], false);
    expect(t).toEqual({ subtotal: 3600, igv: 648, total: 4248, completas: false });
  });
  it('formatea céntimos', () => {
    expect(montoDe(123450)).toMatch(/1.?234\.50/);
  });
});
