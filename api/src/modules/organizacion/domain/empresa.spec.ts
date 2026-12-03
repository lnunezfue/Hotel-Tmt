import {
  estadoCertificado, ReglaEmpresaError, texto, validarCertificado, validarCodigoEstablecimiento, validarEmail, validarInactividad, validarTipoCambio, validarUbigeo,
} from './empresa';

describe('empresa y sucursales', () => {
  it('textos, correo, ubigeo y código de establecimiento', () => {
    expect(texto('  Hotel   Demo ', 'la razón social')).toBe('Hotel Demo');
    expect(() => texto(' ', 'la razón social')).toThrow('Escribe la razón social');
    expect(validarEmail('')).toBeNull();
    expect(() => validarEmail('x@')).toThrow(ReglaEmpresaError);
    expect(validarUbigeo('230101')).toBe('230101');
    expect(() => validarUbigeo('23010')).toThrow(ReglaEmpresaError);
    expect(validarCodigoEstablecimiento('0002')).toBe('0002');
    expect(() => validarCodigoEstablecimiento('2')).toThrow(/4 dígitos/);
    expect(validarInactividad(30)).toBe(30);
    expect(() => validarInactividad(2)).toThrow(ReglaEmpresaError);
  });
});

describe('certificado digital', () => {
  it('alerta desde 30 días antes del vencimiento', () => {
    expect(estadoCertificado('2027-01-31', '2026-12-01')).toEqual({ dias: 61, estado: 'VIGENTE' });
    expect(estadoCertificado('2026-12-31', '2026-12-01')).toEqual({ dias: 30, estado: 'POR_VENCER' });
    expect(estadoCertificado('2026-11-30', '2026-12-01')).toEqual({ dias: -1, estado: 'VENCIDO' });
  });
  it('fechas coherentes', () => {
    expect(validarCertificado({ alias: 'Certificado 2026', fechaEmision: '2026-01-10', fechaVencimiento: '2027-01-10' }, '2026-12-01')).toMatchObject({ alias: 'Certificado 2026' });
    expect(() => validarCertificado({ alias: 'Cert', fechaEmision: '2026-01-10', fechaVencimiento: '2026-01-10' }, '2026-12-01')).toThrow(/posterior/);
    expect(() => validarCertificado({ alias: 'Cert', fechaEmision: '2025-01-10', fechaVencimiento: '2026-01-10' }, '2026-12-01')).toThrow(/vencido/);
  });
});

describe('tipo de cambio', () => {
  it('compra ≤ venta, 4 decimales, no futuro', () => {
    expect(validarTipoCambio({ fecha: '2026-12-01', compra: 3.742, venta: 3.751 }, '2026-12-01')).toEqual({ compra: '3.7420', venta: '3.7510' });
    expect(() => validarTipoCambio({ fecha: '2026-12-02', compra: 3.7, venta: 3.8 }, '2026-12-01')).toThrow(/futuro/);
    expect(() => validarTipoCambio({ fecha: '2026-12-01', compra: 3.8, venta: 3.7 }, '2026-12-01')).toThrow(/mayor/);
    expect(() => validarTipoCambio({ fecha: '2026-12-01', compra: 3.12345, venta: 3.8 }, '2026-12-01')).toThrow(/4 decimales/);
    expect(() => validarTipoCambio({ fecha: '2026-12-01', compra: 0, venta: 3.8 }, '2026-12-01')).toThrow(ReglaEmpresaError);
  });
});
