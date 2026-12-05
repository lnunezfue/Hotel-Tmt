import { calcularIndicadores, horasPorDia } from './indicadores';
import { diasEntre, periodoAnterior, ReglaReporteError, validarRango, variacion } from './reporte';

const lima = (s: string) => new Date(`${s}-05:00`);

describe('Rango y comparación', () => {
  it('valida el rango de días de Lima', () => {
    expect(() => validarRango('2026-11-01', '2026-11-30')).not.toThrow();
    expect(() => validarRango('2026-11-30', '2026-11-01')).toThrow('anterior');
    expect(() => validarRango('2026-02-30', '2026-03-01')).toThrow(ReglaReporteError);
    expect(() => validarRango('2025-01-01', '2026-12-31')).toThrow('366');
  });

  it('el periodo anterior tiene el mismo largo y termina el día previo', () => {
    expect(periodoAnterior('2026-11-08', '2026-11-14')).toEqual({ desde: '2026-11-01', hasta: '2026-11-07' });
    expect(diasEntre('2026-11-01', '2026-11-30')).toBe(30);
  });

  it('calcula la variación porcentual y la omite sin base', () => {
    expect(variacion(120, 100)).toBe(20);
    expect(variacion(90, 120)).toBe(-25);
    expect(variacion(50, 0)).toBeNull();
  });
});

describe('Horas ocupadas por día', () => {
  it('recorta una estadía que cruza la medianoche', () => {
    const h = horasPorDia([{ inicio: lima('2026-11-10T22:00:00'), fin: lima('2026-11-11T02:00:00') }], '2026-11-10', '2026-11-11');
    expect(h.get('2026-11-10')).toBe(2);
    expect(h.get('2026-11-11')).toBe(2);
  });

  it('cuenta solo lo que cae dentro del rango', () => {
    const h = horasPorDia([{ inicio: lima('2026-11-09T20:00:00'), fin: lima('2026-11-10T09:00:00') }], '2026-11-10', '2026-11-10');
    expect(h.get('2026-11-10')).toBe(9);
    expect([...h.keys()]).toEqual(['2026-11-10']);
  });
});

describe('Indicadores de un hotel por horas', () => {
  it('ocupación por horas, rotación, tarifa media y RevPAR', () => {
    const estadias = [
      { inicio: lima('2026-11-10T14:00:00'), fin: lima('2026-11-10T18:00:00'), ingresoCentimos: 4800 },
      { inicio: lima('2026-11-10T20:00:00'), fin: lima('2026-11-11T00:00:00'), ingresoCentimos: 4800 },
      { inicio: lima('2026-11-11T10:00:00'), fin: lima('2026-11-11T22:00:00'), ingresoCentimos: 9000 },
    ];
    const i = calcularIndicadores({ habitaciones: 2, desde: '2026-11-10', hasta: '2026-11-11', estadias, horas: 20 });
    // 20 h ocupadas de 2 hab × 2 días × 24 h = 96 h → 20.8 %
    expect(i).toMatchObject({ dias: 2, estadias: 3, ocupacion: 20.8, rotacion: 0.75, tarifaMedia: 62, revpar: 46.5, ingreso: 186, estadiaMediaHoras: 6.7 });
  });

  it('sin habitaciones ni estadías devuelve ceros', () => {
    expect(calcularIndicadores({ habitaciones: 0, desde: '2026-11-10', hasta: '2026-11-10', estadias: [], horas: 0 })).toMatchObject({ ocupacion: 0, rotacion: 0, tarifaMedia: 0, revpar: 0 });
  });
});
