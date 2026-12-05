/**
 * Datos de la empresa emisora, sucursales, certificado digital y tipo de cambio (RF-SEG-01, RF-SEG-02, RF-SEG-07,
 * RF-FAC tipo de cambio). Lógica pura.
 */
export class ReglaEmpresaError extends Error {}

export const DIAS_ALERTA_CERTIFICADO = 30;

export function texto(valor: string, campo: string, min = 2, max = 250): string {
  const t = valor.trim().replace(/\s+/g, ' ');
  if (t.length < min) throw new ReglaEmpresaError(`Escribe ${campo}`);
  if (t.length > max) throw new ReglaEmpresaError(`${campo[0].toUpperCase()}${campo.slice(1)} admite hasta ${max} caracteres`);
  return t;
}

export function opcional(valor: string | null | undefined, max: number): string | null | undefined {
  if (valor === undefined) return undefined;
  const t = valor?.trim().replace(/\s+/g, ' ') ?? '';
  if (t.length > max) throw new ReglaEmpresaError(`Admite hasta ${max} caracteres`);
  return t || null;
}

export function validarEmail(email: string | null | undefined): string | null | undefined {
  const e = opcional(email, 120);
  if (e && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) throw new ReglaEmpresaError('Correo no válido');
  return e;
}

/** Ubigeo INEI: 6 dígitos (departamento, provincia, distrito). */
export function validarUbigeo(codigo: string): string {
  const c = codigo.trim();
  if (!/^\d{6}$/.test(c) || c.startsWith('00')) throw new ReglaEmpresaError('El ubigeo tiene 6 dígitos (ej. 230101 para Tacna)');
  return c;
}

/** Código de establecimiento anexo ante SUNAT: 4 dígitos; 0000 es el domicilio fiscal. */
export function validarCodigoEstablecimiento(codigo: string): string {
  const c = codigo.trim();
  if (!/^\d{4}$/.test(c)) throw new ReglaEmpresaError('El código de establecimiento tiene 4 dígitos (0000 es el domicilio fiscal)');
  return c;
}

export function validarInactividad(minutos: number): number {
  if (!Number.isInteger(minutos) || minutos < 5 || minutos > 480) throw new ReglaEmpresaError('El cierre por inactividad va de 5 a 480 minutos');
  return minutos;
}

const dia = (iso: string) => Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10)));
export const diasEntre = (desde: string, hasta: string) => Math.round((dia(hasta) - dia(desde)) / 86_400_000);

export type EstadoCertificado = 'VIGENTE' | 'POR_VENCER' | 'VENCIDO';

/** Días que le quedan al certificado y su estado: alerta desde 30 días antes (RF-SEG-07). */
export function estadoCertificado(vencimiento: string, hoy: string): { dias: number; estado: EstadoCertificado } {
  const dias = diasEntre(hoy, vencimiento);
  return { dias, estado: dias < 0 ? 'VENCIDO' : dias <= DIAS_ALERTA_CERTIFICADO ? 'POR_VENCER' : 'VIGENTE' };
}

export function validarCertificado(d: { alias: string; fechaEmision: string; fechaVencimiento: string; numeroSerie?: string | null; emisor?: string | null }, hoy: string) {
  const alias = texto(d.alias, 'un nombre para el certificado', 3, 80);
  if (d.fechaVencimiento <= d.fechaEmision) throw new ReglaEmpresaError('El vencimiento debe ser posterior a la emisión');
  if (d.fechaEmision > hoy) throw new ReglaEmpresaError('La fecha de emisión no puede ser futura');
  if (d.fechaVencimiento < hoy) throw new ReglaEmpresaError('El certificado ya está vencido');
  return { alias, numeroSerie: opcional(d.numeroSerie, 64) ?? null, emisor: opcional(d.emisor, 200) ?? null };
}

/** Tipo de cambio del día (USD → PEN), compra y venta con hasta 4 decimales. */
export function validarTipoCambio(d: { fecha: string; compra: number; venta: number }, hoy: string): { compra: string; venta: string } {
  if (d.fecha > hoy) throw new ReglaEmpresaError('No se registra el tipo de cambio de un día futuro');
  for (const [k, v] of [['compra', d.compra], ['venta', d.venta]] as const) {
    if (!(v > 0 && v < 20)) throw new ReglaEmpresaError(`El tipo de cambio de ${k} no es válido`);
    if (Math.round(v * 10_000) !== Number((v * 10_000).toFixed(6))) throw new ReglaEmpresaError(`El tipo de cambio de ${k} admite hasta 4 decimales`);
  }
  if (d.compra > d.venta) throw new ReglaEmpresaError('El de compra no puede ser mayor que el de venta');
  return { compra: d.compra.toFixed(4), venta: d.venta.toFixed(4) };
}
