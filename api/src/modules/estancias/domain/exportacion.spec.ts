import { diasEntre, lineasExportacion, observacionExportacion, ReglaExportacionError, totalesExportacion, validarExportacion } from './exportacion';

const base = { tipoDocSunat: '7', paisCodigo: 'US', ingreso: { tam: ' ab 123456 ', fechaIngreso: '2026-11-20' }, checkin: '2026-11-28', salida: '2026-11-30', hoy: '2026-11-30' };

describe('exportación de hospedaje a no domiciliados', () => {
  it('cuenta los días desde el ingreso al país', () => {
    expect(diasEntre('2026-11-20', '2026-11-30')).toBe(10);
    expect(diasEntre('2026-12-31', '2027-01-01')).toBe(1);
    expect(validarExportacion(base)).toEqual({ tam: 'AB123456', dias: 10 });
  });

  it('pasaporte o documento del país; no un peruano ni un DNI', () => {
    expect(validarExportacion({ ...base, tipoDocSunat: 'B', paisCodigo: 'CL' }).dias).toBe(10);
    expect(() => validarExportacion({ ...base, tipoDocSunat: '1' })).toThrow(/pasaporte/);
    expect(() => validarExportacion({ ...base, paisCodigo: 'PE' })).toThrow(/peruano/);
  });

  it('TAM y fecha de ingreso coherentes', () => {
    expect(() => validarExportacion({ ...base, ingreso: { tam: '1', fechaIngreso: '2026-11-20' } })).toThrow(/TAM/);
    expect(() => validarExportacion({ ...base, ingreso: { tam: 'AB123456', fechaIngreso: '2026-12-01' } })).toThrow(/futura/);
    expect(() => validarExportacion({ ...base, ingreso: { tam: 'AB123456', fechaIngreso: '2026-11-29' } })).toThrow(/posterior al check-in/);
  });

  it('hasta 60 días desde el ingreso; el día 61 ya no es exportación', () => {
    expect(validarExportacion({ ...base, ingreso: { tam: 'AB123456', fechaIngreso: '2026-10-01' }, salida: '2026-11-30' }).dias).toBe(60);
    expect(() => validarExportacion({ ...base, ingreso: { tam: 'AB123456', fechaIngreso: '2026-09-30' }, salida: '2026-11-30' })).toThrow(ReglaExportacionError);
  });

  it('el hospedaje va sin IGV por su valor de venta; la tiendita sigue gravada', () => {
    const l = lineasExportacion([
      { tipo: 'HOSPEDAJE', descripcion: 'Hab. 201', cantidad: 2, precioUnitario: '118.00', total: '236.00' },
      { tipo: 'CARGO', descripcion: 'Agua', cantidad: 1, precioUnitario: '3.00', total: '3.00', cargoId: '9' },
    ]);
    expect(l[0]).toMatchObject({ afectacion: '40', total: '200.00', precioUnitario: '100.0000' });
    expect(l[1]).toMatchObject({ afectacion: '10', total: '3.00', cargoId: '9' });
    expect(totalesExportacion(l)).toEqual({ gravada: '2.54', exportacion: '200.00', igv: '0.46', total: '203.00', descuentoBase: '0.00', descuentoIgv: '0.00' });
  });

  it('sin hospedaje no hay exportación', () => {
    expect(() => totalesExportacion(lineasExportacion([{ tipo: 'CARGO', descripcion: 'Agua', cantidad: 1, precioUnitario: '3.00', total: '3.00' }]))).toThrow(/alojamiento/);
  });

  it('la observación lleva la leyenda del DL 919 y la TAM', () => {
    expect(observacionExportacion('AB123456', '2026-11-20', 'PAS X123')).toBe('EXPORTACIÓN DE SERVICIOS – DECRETO LEGISLATIVO N° 919. TAM AB123456, ingreso al país 20/11/2026, documento PAS X123.');
  });
});
