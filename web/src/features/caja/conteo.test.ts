import { describe, expect, it } from 'vitest';
import { conteoParaEnviar, hayCantidadInvalida, totalContado } from './conteo';

describe('conteo de caja por denominación', () => {
  it('suma billetes y monedas sin errores de coma flotante', () => {
    const c = { '100': '2', '20': '1', '0.1': '3', '0.2': '1' };
    expect(totalContado(c)).toBe(220.5);
    expect(totalContado({})).toBe(0);
  });
  it('envía solo lo que tiene unidades, de mayor a menor', () => {
    expect(conteoParaEnviar({ '0.5': '4', '50': '1', '10': '' })).toEqual([{ denominacion: 50, cantidad: 1 }, { denominacion: 0.5, cantidad: 4 }]);
  });
  it('detecta cantidades que no son enteras', () => {
    expect(hayCantidadInvalida({ '10': '1.5' })).toBe(true);
    expect(hayCantidadInvalida({ '10': '-1' })).toBe(true);
    expect(hayCantidadInvalida({ '10': '3', '5': '' })).toBe(false);
  });
});
