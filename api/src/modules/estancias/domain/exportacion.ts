import { aCentimos, aSoles, desglosarIgv, LineaCuenta } from './cobro';

/**
 * Exportación de servicios de hospedaje a no domiciliados (DT-001; Ley del IGV art. 33 num. 4 y Reglamento art. 9
 * num. 9.4). Lógica pura.
 *
 * - Solo el alojamiento (y la alimentación, que el hotel no vende como servicio) es exportación; lo que se vende en la
 *   tiendita sigue gravado con IGV en el mismo comprobante.
 * - Se acredita con la Tarjeta Andina de Migración (TAM) y el pasaporte, o el documento de identidad del país con el
 *   que el huésped ingresó por convenio (Comunidad Andina, Chile).
 * - Vale por los primeros 60 días calendario desde cada ingreso al país (DS 342-2017-EF). El DT-001 habla de 60 días
 *   «acumulados dentro del año»: rige la norma, y el acumulado del año se informa para que lo revise el contador.
 * - El precio de la tarifa incluye IGV: en exportación se cobra su valor de venta (el hotel recibe lo mismo y el
 *   huésped no paga el 18 %).
 */
export class ReglaExportacionError extends Error {}

export const DOCS_EXPORTACION = ['7', 'B'];
export const DIAS_MAXIMOS = 60;
export const LEYENDA_EXPORTACION = 'EXPORTACIÓN DE SERVICIOS – DECRETO LEGISLATIVO N° 919';

const dia = (iso: string) => Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10)));
export const diasEntre = (desde: string, hasta: string) => Math.round((dia(hasta) - dia(desde)) / 86_400_000);

export interface DatosIngreso {
  tam: string;
  fechaIngreso: string;
}

export function normalizarTam(tam: string): string {
  const t = tam.trim().toUpperCase().replace(/\s+/g, '');
  if (!/^[A-Z0-9-]{4,20}$/.test(t)) throw new ReglaExportacionError('El número de la TAM admite de 4 a 20 letras o números');
  return t;
}

/**
 * Valida que el hospedaje califique como exportación y devuelve los días desde el ingreso al país hasta la salida.
 * `checkin` y `salida` son fechas de Lima (AAAA-MM-DD).
 */
export function validarExportacion(d: { tipoDocSunat: string; paisCodigo: string; ingreso: DatosIngreso; checkin: string; salida: string; hoy: string }): { tam: string; dias: number } {
  if (!DOCS_EXPORTACION.includes(d.tipoDocSunat)) {
    throw new ReglaExportacionError('La exportación se emite al pasaporte o al documento de identidad del país del huésped');
  }
  if (d.paisCodigo.toUpperCase() === 'PE') throw new ReglaExportacionError('El huésped figura como peruano: no es un sujeto no domiciliado');
  const tam = normalizarTam(d.ingreso.tam);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d.ingreso.fechaIngreso)) throw new ReglaExportacionError('Fecha de ingreso al país no válida');
  if (d.ingreso.fechaIngreso > d.hoy) throw new ReglaExportacionError('La fecha de ingreso al país no puede ser futura');
  if (d.ingreso.fechaIngreso > d.checkin) throw new ReglaExportacionError('La fecha de ingreso al país es posterior al check-in');
  const dias = diasEntre(d.ingreso.fechaIngreso, d.salida);
  if (dias > DIAS_MAXIMOS) {
    throw new ReglaExportacionError(`A la salida habrán pasado ${dias} días desde su ingreso al país (máximo ${DIAS_MAXIMOS}): el hospedaje ya no es exportación, emite el comprobante con IGV`);
  }
  return { tam, dias };
}

export interface LineaExportacion extends LineaCuenta {
  afectacion: '10' | '40';
}

/** El hospedaje pasa a exportación por su valor de venta (sin IGV); lo demás queda gravado. */
export function lineasExportacion(lineas: LineaCuenta[]): LineaExportacion[] {
  return lineas.map((l) => {
    if (l.tipo !== 'HOSPEDAJE') return { ...l, afectacion: '10' as const };
    const base = desglosarIgv(aCentimos(l.total)).valorVenta;
    return { ...l, afectacion: '40' as const, total: aSoles(base), precioUnitario: (base / 100 / l.cantidad).toFixed(4) };
  });
}

export function totalesExportacion(lineas: LineaExportacion[]): { gravada: string; exportacion: string; igv: string; total: string; descuentoBase: string; descuentoIgv: string } {
  let gravada = 0;
  let igv = 0;
  let exportacion = 0;
  for (const l of lineas) {
    if (l.afectacion === '40') exportacion += aCentimos(l.total);
    else {
      const d = desglosarIgv(aCentimos(l.total));
      gravada += d.valorVenta;
      igv += d.igv;
    }
  }
  if (exportacion <= 0) throw new ReglaExportacionError('No hay hospedaje por cobrar: la exportación solo cubre el alojamiento');
  return { gravada: aSoles(gravada), exportacion: aSoles(exportacion), igv: aSoles(igv), total: aSoles(gravada + igv + exportacion), descuentoBase: '0.00', descuentoIgv: '0.00' };
}

/** Observación del comprobante: la leyenda exigida y los datos que sustentan la exportación. */
export function observacionExportacion(tam: string, fechaIngreso: string, documento: string): string {
  const [a, m, d] = fechaIngreso.split('-');
  return `${LEYENDA_EXPORTACION}. TAM ${tam}, ingreso al país ${d}/${m}/${a}, documento ${documento}.`;
}
