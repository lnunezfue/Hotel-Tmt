/** Conteo del efectivo por billetes y monedas al cerrar la caja (observaciones de gerencia D8). Lógica pura. */
export const DENOMINACIONES: ReadonlyArray<{ valor: number; tipo: 'Billete' | 'Moneda' }> = [
  { valor: 200, tipo: 'Billete' },
  { valor: 100, tipo: 'Billete' },
  { valor: 50, tipo: 'Billete' },
  { valor: 20, tipo: 'Billete' },
  { valor: 10, tipo: 'Billete' },
  { valor: 5, tipo: 'Moneda' },
  { valor: 2, tipo: 'Moneda' },
  { valor: 1, tipo: 'Moneda' },
  { valor: 0.5, tipo: 'Moneda' },
  { valor: 0.2, tipo: 'Moneda' },
  { valor: 0.1, tipo: 'Moneda' },
];

/** Cantidades escritas por denominación (texto del campo) → cantidad entera; vacío o inválido cuenta como 0. */
export function cantidad(texto: string | undefined): number {
  const n = Number(texto);
  return texto && Number.isInteger(n) && n > 0 ? n : 0;
}

/** Total contado en soles, sumando en céntimos. */
export function totalContado(cantidades: Record<string, string>): number {
  return DENOMINACIONES.reduce((a, d) => a + Math.round(d.valor * 100) * cantidad(cantidades[String(d.valor)]), 0) / 100;
}

/** Lo que se envía a la API: solo las denominaciones con unidades. */
export function conteoParaEnviar(cantidades: Record<string, string>): Array<{ denominacion: number; cantidad: number }> {
  return DENOMINACIONES.map((d) => ({ denominacion: d.valor, cantidad: cantidad(cantidades[String(d.valor)]) })).filter((x) => x.cantidad > 0);
}

/** Hay un valor escrito que no es un número entero de unidades. */
export function hayCantidadInvalida(cantidades: Record<string, string>): boolean {
  return Object.values(cantidades).some((t) => t !== '' && !(Number.isInteger(Number(t)) && Number(t) >= 0));
}
