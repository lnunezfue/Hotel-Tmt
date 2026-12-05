import { describe, expect, it } from 'vitest';
import { agruparGraficos, consulta, maximoEje, rangoRapido, valorEje, valorTexto } from './reporte';

describe('valorTexto', () => {
  it('formatea cada tipo de columna', () => {
    expect(valorTexto('moneda', 1234.5)).toBe('S/ 1,234.50');
    expect(valorTexto('porcentaje', 42.26)).toBe('42.3 %');
    expect(valorTexto('fecha', '2026-11-28')).toBe('28/11/2026');
    expect(valorTexto('texto', null)).toBe('—');
    expect(valorTexto('fechahora', '2026-11-28T17:30:00.000Z')).toContain('12:30');
  });
  it('abrevia los ejes', () => {
    expect(valorEje('moneda', 1500)).toBe('S/ 1.5 mil');
    expect(valorEje('porcentaje', 66.6)).toBe('67 %');
    expect(valorEje('porcentaje', 0.5)).toBe('0.5 %');
    expect(valorEje('numero', 12)).toBe('12');
  });
});

describe('rangoRapido', () => {
  it('calcula los rangos en días de Lima', () => {
    expect(rangoRapido('hoy', '2026-11-28')).toEqual({ desde: '2026-11-28', hasta: '2026-11-28' });
    expect(rangoRapido('7d', '2026-11-28')).toEqual({ desde: '2026-11-22', hasta: '2026-11-28' });
    expect(rangoRapido('mes', '2026-11-28')).toEqual({ desde: '2026-11-01', hasta: '2026-11-28' });
    expect(rangoRapido('mes-anterior', '2026-03-10')).toEqual({ desde: '2026-02-01', hasta: '2026-02-28' });
  });
});

describe('agruparGraficos', () => {
  const dias = (n: number) => Array.from({ length: n }, (_, i) => ({ x: `2026-11-${String(i + 1).padStart(2, '0')}`, y: i }));
  it('junta la comparación de periodos y separa lo demás', () => {
    const g = agruparGraficos([
      { nombre: 'Este periodo', tipo: 'moneda', puntos: [{ x: 'Día 1', y: 1 }] },
      { nombre: 'Periodo anterior', tipo: 'moneda', puntos: [{ x: 'Día 1', y: 2 }] },
      { nombre: 'Ingreso por canal', tipo: 'moneda', puntos: [{ x: 'Directo', y: 3 }] },
    ]);
    expect(g.map((x) => [x.forma, x.series.length])).toEqual([['linea', 2], ['barras', 1]]);
  });
  it('tasas por día en líneas, montos por día en columnas, vacías fuera', () => {
    const g = agruparGraficos([
      { nombre: 'Ocupación', tipo: 'porcentaje', puntos: dias(7) },
      { nombre: 'Ventas por día', tipo: 'moneda', puntos: dias(7) },
      { nombre: 'Vacía', tipo: 'numero', puntos: [] },
    ]);
    expect(g.map((x) => x.forma)).toEqual(['linea', 'columnas']);
  });
});

describe('utilidades', () => {
  it('arma la consulta sin vacíos', () => {
    expect(consulta({ desde: '2026-11-01', canalId: undefined, soloExtranjeros: false, estado: '' })).toBe('?desde=2026-11-01');
    expect(consulta({})).toBe('');
  });
  it('redondea el máximo del eje', () => {
    expect(maximoEje(87)).toBe(100);
    expect(maximoEje(1300)).toBe(2000);
    expect(maximoEje(3894)).toBe(4000);
    expect(maximoEje(0)).toBe(1);
  });
});
