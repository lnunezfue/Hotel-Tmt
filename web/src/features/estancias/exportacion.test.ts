import { describe, expect, it } from 'vitest';
import { diasDesde, documentoExportable, totalExportacion } from './exportacion';

describe('exportación de hospedaje (vista previa)', () => {
  it('quita el IGV solo del hospedaje', () => {
    expect(totalExportacion([{ tipo: 'HOSPEDAJE', total: '236.00' }, { tipo: 'CARGO', total: '3.00' }])).toBe(20300);
  });
  it('cuenta días entre fechas', () => {
    expect(diasDesde('2026-10-01', '2026-11-30')).toBe(60);
  });
  it('acepta pasaporte o documento del país', () => {
    expect(documentoExportable('PAS X123')).toBe(true);
    expect(documentoExportable('DOC EXT 12345678')).toBe(true);
    expect(documentoExportable('DNI 45678912')).toBe(false);
  });
});
