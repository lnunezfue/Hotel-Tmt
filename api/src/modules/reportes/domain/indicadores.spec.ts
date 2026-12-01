import { agrupar, diasDe, horasDentro, indicadores, periodoAnterior, rangoLima, variacion } from './indicadores';

const lima = (s: string) => new Date(`${s}:00-05:00`);

describe('indicadores de gestión (RF-REP-09)', () => {
  it('el rango usa días de Lima completos y el anterior tiene el mismo largo', () => {
    const r = rangoLima('2026-11-01', '2026-11-30');
    expect(r).toEqual({ inicio: lima('2026-11-01T00:00'), fin: lima('2026-12-01T00:00'), dias: 30 });
    expect(periodoAnterior(r)).toEqual({ inicio: lima('2026-10-02T00:00'), fin: lima('2026-11-01T00:00'), dias: 30 });
    expect(diasDe(rangoLima('2026-11-29', '2026-11-30'))).toEqual(['2026-11-29', '2026-11-30']);
    expect(() => rangoLima('2026-11-30', '2026-11-01')).toThrow('antes');
    expect(() => rangoLima('2025-01-01', '2026-11-30')).toThrow('un año');
    expect(() => rangoLima('30/11/2026', '2026-11-30')).toThrow('AAAA-MM-DD');
  });

  it('cuenta solo las horas dentro del periodo', () => {
    const p = { inicio: lima('2026-11-30T00:00'), fin: lima('2026-12-01T00:00') };
    expect(horasDentro(lima('2026-11-29T22:00'), lima('2026-11-30T02:00'), p)).toBe(2);
    expect(horasDentro(lima('2026-11-30T20:00'), lima('2026-11-30T23:30'), p)).toBe(3.5);
    expect(horasDentro(lima('2026-11-28T20:00'), lima('2026-11-29T02:00'), p)).toBe(0);
  });

  it('ocupación por horas, tarifa media, RevPAR y rotación', () => {
    // 14 habitaciones, 1 día, 168 horas ocupadas (la mitad), 42 estadías, S/ 2 100 de hospedaje
    const i = indicadores({ ventas: 220_000, hospedaje: 210_000, comprobantes: 42, estadias: 42, horasOcupadas: 168, horasEstadias: 168, estadiasTerminadas: 42, habitaciones: 14, dias: 1 });
    expect(i).toEqual({ ventas: 220_000, hospedaje: 210_000, comprobantes: 42, ticketPromedio: 5238, estadias: 42, ocupacion: 50, tarifaMedia: 5000, revpar: 15000, rotacion: 3, estadiaPromedioHoras: 4 });
  });

  it('sin datos no divide entre cero', () => {
    expect(indicadores({ ventas: 0, hospedaje: 0, comprobantes: 0, estadias: 0, horasOcupadas: 0, horasEstadias: 0, estadiasTerminadas: 0, habitaciones: 0, dias: 0 })).toMatchObject({ ocupacion: 0, tarifaMedia: 0, revpar: 0, rotacion: 0 });
  });

  it('variación contra el periodo anterior', () => {
    expect(variacion(120, 100)).toBe(20);
    expect(variacion(90, 120)).toBe(-25);
    expect(variacion(5, 0)).toBeNull();
  });

  it('agrupa y ordena de mayor a menor', () => {
    expect(agrupar([{ m: 'Efectivo', t: 50 }, { m: 'Culqi', t: 80 }, { m: 'Efectivo', t: 40 }], (f) => f.m, (f) => f.t)).toEqual([
      { clave: 'Efectivo', total: 90, cantidad: 2 },
      { clave: 'Culqi', total: 80, cantidad: 1 },
    ]);
  });
});
