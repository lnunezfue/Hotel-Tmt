import { CambioEstado, desalojoYLimpieza, limpiezas, Salida } from './desalojo-limpieza';

const lima = (s: string) => new Date(`${s}:00-05:00`);
const rango = { inicio: lima('2026-12-08T00:00'), fin: lima('2026-12-09T00:00') };
const habs = new Map([
  [1, { numero: '101', sucursalId: 1 }],
  [2, { numero: '102', sucursalId: 1 }],
]);
const esperados = () => 30;
const cambio = (habitacionId: number, hacia: string, hora: string, usuario: string | null = 'ana'): CambioEstado => ({ habitacionId, hacia, fecha: lima(`2026-12-08T${hora}`), usuario });
const salida = (habitacionId: number, previsto: string, real: string): Salida => ({
  sucursalId: 1, habitacionId, numero: habs.get(habitacionId)!.numero, huesped: 'Juan', previsto: lima(`2026-12-08T${previsto}`), real: lima(`2026-12-08T${real}`), usuario: 'rosa',
});

describe('desalojo y limpieza (panel gerencial)', () => {
  it('una limpieza dura hasta el siguiente cambio de estado y se marca demorada si pasa lo esperado', () => {
    const r = limpiezas(
      [cambio(1, 'LIMPIEZA', '10:00'), cambio(1, 'DESOCUPADA', '10:45', 'luis'), cambio(2, 'LIMPIEZA', '11:00'), cambio(2, 'DESOCUPADA', '11:20')],
      habs, esperados, rango, lima('2026-12-08T23:00'),
    );
    expect(r.map((l) => [l.numero, l.minutos, l.demorada, l.terminadaPor])).toEqual([
      ['101', 45, true, 'luis'],
      ['102', 20, false, 'ana'],
    ]);
  });

  it('una limpieza sin terminar cuenta hasta ahora y queda en curso', () => {
    const r = limpiezas([cambio(1, 'LIMPIEZA', '10:00')], habs, esperados, rango, lima('2026-12-08T10:12'));
    expect(r[0]).toMatchObject({ fin: null, minutos: 12, demorada: false });
  });

  it('las limpiezas que empezaron fuera del periodo no cuentan', () => {
    const r = limpiezas([{ habitacionId: 1, hacia: 'LIMPIEZA', fecha: lima('2026-12-07T23:50'), usuario: null }, cambio(1, 'DESOCUPADA', '00:30')], habs, esperados, rango, lima('2026-12-08T12:00'));
    expect(r).toEqual([]);
  });

  it('resume salidas tarde, limpieza ligada al desalojo y tiempo fuera de venta', () => {
    const r = desalojoYLimpieza(
      [salida(1, '12:00', '12:40'), salida(2, '12:00', '12:03')],
      [
        cambio(1, 'LIMPIEZA', '12:40'), cambio(1, 'DESOCUPADA', '13:30', 'luis'),
        cambio(2, 'LIMPIEZA', '12:03'), cambio(2, 'DESOCUPADA', '12:28'),
      ],
      habs, esperados, rango, lima('2026-12-08T20:00'),
    );
    // 12:03 está dentro de la tolerancia de 5 minutos: no es tarde
    expect(r.salidas).toEqual({ total: 2, tarde: 1, retrasoPromedioMin: 40, retrasoMaxMin: 40 });
    expect(r.limpiezas).toEqual({ total: 2, enCurso: 0, promedioMin: 38, maxMin: 50, demoradas: 1 });
    expect(r.fueraDeVentaPromedioMin).toBe(38);
    const d101 = r.detalle.find((d) => d.habitacion === '101')!;
    expect(d101).toMatchObject({ retrasoMin: 40, tarde: true, fueraDeVentaMin: 50, desalojadoPor: 'rosa' });
    expect(d101.limpieza).toMatchObject({ minutos: 50, demorada: true, terminadaPor: 'luis' });
    expect(r.porHabitacion[0]).toMatchObject({ habitacion: '101', salidasTarde: 1, minutosRetraso: 40, limpiezasDemoradas: 1, minutosDeMas: 20 });
  });

  it('una salida aún en limpieza no tiene hora de disponible', () => {
    const r = desalojoYLimpieza([salida(1, '12:00', '11:30')], [cambio(1, 'LIMPIEZA', '11:30')], habs, esperados, rango, lima('2026-12-08T11:50'));
    expect(r.detalle[0]).toMatchObject({ retrasoMin: -30, tarde: false, disponible: null, fueraDeVentaMin: null });
    expect(r.limpiezas.enCurso).toBe(1);
  });

  it('sin el cambio de estado del desalojo en el historial no se adivina cuándo volvió a la venta', () => {
    // Salida de días atrás (datos cargados antes del historial): el único cambio es muy posterior
    const r = desalojoYLimpieza([salida(1, '08:00', '08:10')], [cambio(1, 'DESOCUPADA', '20:00')], habs, esperados, rango, lima('2026-12-08T21:00'));
    expect(r.detalle[0]).toMatchObject({ registrada: false, disponible: null, fueraDeVentaMin: null });
    expect(r.fueraDeVentaPromedioMin).toBeNull();
  });

  it('un desalojo que deja la habitación disponible al instante cuenta cero minutos fuera de venta', () => {
    const r = desalojoYLimpieza([salida(1, '12:00', '11:50')], [cambio(1, 'DESOCUPADA', '11:50')], habs, esperados, rango, lima('2026-12-08T13:00'));
    expect(r.detalle[0]).toMatchObject({ registrada: true, limpieza: null, fueraDeVentaMin: 0 });
  });

  it('un «disponible» anterior a la limpieza en el mismo minuto no cuenta como vuelta a la venta', () => {
    const r = desalojoYLimpieza(
      [salida(1, '12:00', '12:00')],
      [cambio(1, 'DESOCUPADA', '12:00'), cambio(1, 'LIMPIEZA', '12:00')],
      habs, esperados, rango, lima('2026-12-08T12:10'),
    );
    expect(r.detalle[0]).toMatchObject({ registrada: true, disponible: null, limpieza: { fin: null, minutos: 10 } });
  });
});
