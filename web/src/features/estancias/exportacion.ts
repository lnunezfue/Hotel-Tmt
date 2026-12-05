/**
 * Vista previa de la exportación de hospedaje a un no domiciliado (la API valida y calcula lo que se emite):
 * el hospedaje se cobra por su valor de venta, sin el 18 % de IGV; lo de la tiendita sigue gravado.
 */
export const DIAS_EXPORTACION = 60;

const dia = (iso: string) => Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10)));
export const diasDesde = (desde: string, hasta: string) => Math.round((dia(hasta) - dia(desde)) / 86_400_000);

/** Total en céntimos de lo pendiente con el hospedaje sin IGV. */
export function totalExportacion(pendientes: Array<{ tipo: 'HOSPEDAJE' | 'CARGO'; total: string }>): number {
  return pendientes.reduce((s, l) => {
    const c = Math.round(Number(l.total) * 100);
    return s + (l.tipo === 'HOSPEDAJE' ? Math.round(c / 1.18) : c);
  }, 0);
}

/** Documento del titular que admite la exportación: pasaporte o documento del país (no DNI, CE ni RUC). */
export const documentoExportable = (documento: string) => /^(PAS|DOC EXT)\b/.test(documento);
