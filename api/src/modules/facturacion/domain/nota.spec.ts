import {
  afectacionUnica, formaDeMotivo, letraSerieNota, LineaOrigen, lineaPorMonto, lineasPorItems, lineasTotal, normalizarSustento, ReglaNotaError, saldoAcreditable,
  totalesNota, validarOrigen,
} from './nota';

const origen: LineaOrigen[] = [
  { item: 1, descripcion: 'Hospedaje Hab. 201', productoId: null, cantidad: 1, precio: 12000, total: 12000, afectacion: '10', cantidadAcreditada: 0 },
  { item: 2, descripcion: 'Agua mineral', productoId: 7, cantidad: 3, precio: 333, total: 1000, afectacion: '10', cantidadAcreditada: 0 },
];

describe('notas de crédito y débito', () => {
  it('la serie sigue al comprobante: F para factura, B para boleta; un interno no admite nota', () => {
    expect(letraSerieNota('FACTURA')).toBe('F');
    expect(letraSerieNota('BOLETA')).toBe('B');
    expect(() => letraSerieNota('INTERNO')).toThrow(ReglaNotaError);
  });

  it('motivos: forma de cada uno y los que no aplican', () => {
    expect(formaDeMotivo('NOTA_CREDITO', '01')).toBe('TOTAL');
    expect(formaDeMotivo('NOTA_CREDITO', '07')).toBe('ITEMS');
    expect(formaDeMotivo('NOTA_CREDITO', '09')).toBe('MONTO');
    expect(formaDeMotivo('NOTA_DEBITO', '01')).toBe('MONTO');
    expect(() => formaDeMotivo('NOTA_CREDITO', '13')).toThrow(/no se usa/);
    expect(() => formaDeMotivo('NOTA_CREDITO', '03')).toThrow(ReglaNotaError);
  });

  it('el origen anulado o rechazado no admite notas', () => {
    expect(() => validarOrigen('ANULADO')).toThrow(ReglaNotaError);
    expect(() => validarOrigen('RECHAZADO')).toThrow(ReglaNotaError);
    expect(() => validarOrigen('PENDIENTE')).not.toThrow();
  });

  it('sustento obligatorio', () => {
    expect(normalizarSustento('  Huésped   reclamó  ')).toBe('Huésped reclamó');
    expect(() => normalizarSustento('no')).toThrow(ReglaNotaError);
  });

  it('anulación total copia las líneas y desglosa el IGV; no procede si ya hubo notas', () => {
    const l = lineasTotal(origen, 0);
    expect(l).toHaveLength(2);
    expect(l[0]).toMatchObject({ itemOrigen: 1, valorVenta: 10169, igv: 1831, total: 12000 });
    expect(totalesNota(l, 'NOTA_CREDITO', 13000)).toMatchObject({ gravada: 10169 + 847, igv: 1831 + 153, total: 13000 });
    expect(() => lineasTotal(origen, 500)).toThrow(/ya tiene notas/);
    // Con descuento global de S/ 10 (base 847 + IGV 153) la nota total lo lleva y cuadra con el comprobante
    expect(totalesNota(l, 'NOTA_CREDITO', 12000, { base: 847, igv: 153 })).toMatchObject({ gravada: 10169, igv: 1831, total: 12000, descuentoBase: 847 });
  });

  it('por ítem: no pasa lo que queda y la última unidad cuadra la línea', () => {
    const dos = lineasPorItems(origen, [{ item: 2, cantidad: 2 }]);
    expect(dos[0]).toMatchObject({ cantidad: 2, total: 666, productoId: 7 });
    const resto = lineasPorItems([{ ...origen[1], cantidadAcreditada: 2 }], [{ item: 2, cantidad: 1 }]);
    expect(resto[0].total).toBe(1000 - 666);
    expect(() => lineasPorItems([{ ...origen[1], cantidadAcreditada: 2 }], [{ item: 2, cantidad: 2 }])).toThrow(/solo quedan 1/);
    expect(() => lineasPorItems(origen, [{ item: 9, cantidad: 1 }])).toThrow(/no existe/);
    expect(() => lineasPorItems(origen, [{ item: 2, cantidad: 1 }, { item: 2, cantidad: 1 }])).toThrow(/repetida/);
    expect(() => lineasPorItems(origen, [])).toThrow(ReglaNotaError);
    expect(() => lineasPorItems(origen, [{ item: 2, cantidad: 1 }], true)).toThrow(/descuento global/);
  });

  it('por monto: gravado desglosa IGV, exportación no', () => {
    expect(lineaPorMonto('Descuento', 1180, '10')[0]).toMatchObject({ valorVenta: 1000, igv: 180, total: 1180 });
    expect(lineaPorMonto('Descuento', 1000, '40')[0]).toMatchObject({ valorVenta: 1000, igv: 0 });
    expect(() => lineaPorMonto('x', 0, '10')).toThrow(ReglaNotaError);
    expect(afectacionUnica(origen)).toBe('10');
    expect(() => afectacionUnica([{ afectacion: '10' }, { afectacion: '40' }])).toThrow(/mezcla/);
  });

  it('la nota de crédito no supera el saldo; la de débito sí puede', () => {
    const saldo = saldoAcreditable(13000, 0, 12500);
    expect(saldo).toBe(500);
    const l = lineaPorMonto('Disminución', 600, '10');
    expect(() => totalesNota(l, 'NOTA_CREDITO', saldo)).toThrow(/supera/);
    expect(totalesNota(l, 'NOTA_DEBITO', saldo).total).toBe(600);
    expect(totalesNota(lineaPorMonto('Exp', 1000, '40'), 'NOTA_CREDITO', 5000)).toMatchObject({ exportacion: 1000, gravada: 0, igv: 0 });
  });
});
