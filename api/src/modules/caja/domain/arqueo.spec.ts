import { armarArqueo, esperadoPorMetodo, normalizarNombreCaja, ReglaCajaError } from './arqueo';

const EFECTIVO = 1;
const YAPE = 2;
const CULQI = 3;

describe('Arqueo por método de pago', () => {
  const movs = [
    { metodoPagoId: EFECTIVO, esEfectivo: true, signo: 1, centimos: 9600 },
    { metodoPagoId: EFECTIVO, esEfectivo: true, signo: -1, centimos: 1000 },
    { metodoPagoId: YAPE, esEfectivo: false, signo: 1, centimos: 4800 },
    { metodoPagoId: CULQI, esEfectivo: false, signo: 1, centimos: 5000 },
  ];

  it('el efectivo esperado incluye la apertura; los demás, solo sus movimientos', () => {
    const e = esperadoPorMetodo(10_000, EFECTIVO, movs);
    expect(e.get(EFECTIVO)).toBe(18_600);
    expect(e.get(YAPE)).toBe(4_800);
    expect(e.get(CULQI)).toBe(5_000);
  });

  it('calcula la diferencia de cada método declarado', () => {
    const e = esperadoPorMetodo(10_000, EFECTIVO, movs);
    expect(armarArqueo(e, [{ metodoPagoId: YAPE, centimos: 4_800 }, { metodoPagoId: CULQI, centimos: 4_500 }], [EFECTIVO, YAPE, CULQI])).toEqual([
      { metodoPagoId: YAPE, esperado: 4_800, declarado: 4_800, diferencia: 0 },
      { metodoPagoId: CULQI, esperado: 5_000, declarado: 4_500, diferencia: -500 },
    ]);
  });

  it('rechaza métodos repetidos, desconocidos o montos negativos', () => {
    const e = esperadoPorMetodo(0, EFECTIVO, []);
    expect(() => armarArqueo(e, [{ metodoPagoId: YAPE, centimos: 1 }, { metodoPagoId: YAPE, centimos: 2 }], [YAPE])).toThrow('dos veces');
    expect(() => armarArqueo(e, [{ metodoPagoId: 99, centimos: 1 }], [YAPE])).toThrow(ReglaCajaError);
    expect(() => armarArqueo(e, [{ metodoPagoId: YAPE, centimos: -1 }], [YAPE])).toThrow('negativo');
  });

  it('el nombre de la caja va de 2 a 60 caracteres', () => {
    expect(normalizarNombreCaja('  Recepción   2 ')).toBe('Recepción 2');
    expect(() => normalizarNombreCaja('R')).toThrow(ReglaCajaError);
  });
});
