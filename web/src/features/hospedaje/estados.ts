import type { Estado } from '../../lib/api';

export const ESTADOS: Estado[] = ['DESOCUPADA', 'RESERVADA', 'CONFIRMADA', 'OCUPADA', 'LIMPIEZA', 'MANTENIMIENTO'];

export const ESTILO_ESTADO: Record<Estado, { etiqueta: string; singular: string; plural: string; fondo: string; texto: string; borde: string; punto: string; solido: string }> = {
  DESOCUPADA: { etiqueta: 'Desocupada', singular: 'libre', plural: 'libres', solido: 'bg-desocupada border-desocupada text-white', fondo: 'bg-desocupada/8', texto: 'text-desocupada', borde: 'border-desocupada/40', punto: 'bg-desocupada' },
  RESERVADA: { etiqueta: 'Reservada', singular: 'reservada', plural: 'reservadas', solido: 'bg-reservada border-reservada text-white', fondo: 'bg-reservada/8', texto: 'text-reservada', borde: 'border-reservada/40', punto: 'bg-reservada' },
  CONFIRMADA: { etiqueta: 'Confirmada', singular: 'confirmada', plural: 'confirmadas', solido: 'bg-confirmada border-confirmada text-white', fondo: 'bg-confirmada/8', texto: 'text-confirmada', borde: 'border-confirmada/40', punto: 'bg-confirmada' },
  OCUPADA: { etiqueta: 'Ocupada', singular: 'ocupada', plural: 'ocupadas', solido: 'bg-ocupada border-ocupada text-white', fondo: 'bg-ocupada/8', texto: 'text-ocupada', borde: 'border-ocupada/40', punto: 'bg-ocupada' },
  LIMPIEZA: { etiqueta: 'Limpieza', singular: 'en limpieza', plural: 'en limpieza', solido: 'bg-limpieza border-limpieza text-white', fondo: 'bg-limpieza/10', texto: 'text-limpieza', borde: 'border-limpieza/40', punto: 'bg-limpieza' },
  MANTENIMIENTO: { etiqueta: 'Mantenimiento', singular: 'en mantenimiento', plural: 'en mantenimiento', solido: 'bg-mantenimiento border-mantenimiento text-white', fondo: 'bg-mantenimiento/10', texto: 'text-mantenimiento', borde: 'border-mantenimiento/40', punto: 'bg-mantenimiento' },
};

/** Texto de acción para cada cambio de estado, como lo diría recepción. */
export function accionHacia(estado: Estado): string {
  return {
    DESOCUPADA: 'Marcar disponible',
    RESERVADA: 'Marcar reservada',
    CONFIRMADA: 'Confirmar reserva',
    OCUPADA: 'Marcar ocupada',
    LIMPIEZA: 'Enviar a limpieza',
    MANTENIMIENTO: 'Enviar a mantenimiento',
  }[estado];
}

/** Tiempo restante legible hasta la salida prevista ("2 h 15 min", "vencida hace 40 min"). */
export function tiempoRestante(salida: Date, ahora: Date): string {
  const min = Math.round((salida.getTime() - ahora.getTime()) / 60000);
  const fmt = (m: number) => (m >= 60 ? `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}` : `${m} min`);
  return min < 0 ? `vencida hace ${fmt(-min)}` : `sale en ${fmt(min)}`;
}

/** Leyenda de un piso (pedido de gerencia 29/11): ocupadas, porcentaje y conteo por estado, siempre del piso entero. */
export function resumenPiso(estados: Estado[]): { total: number; ocupadas: number; porcentaje: number; porEstado: Array<{ estado: Estado; cantidad: number }> } {
  const total = estados.length;
  const ocupadas = estados.filter((e) => e === 'OCUPADA').length;
  return {
    total,
    ocupadas,
    porcentaje: total ? Math.round((ocupadas / total) * 100) : 0,
    porEstado: ESTADOS.map((estado) => ({ estado, cantidad: estados.filter((e) => e === estado).length })).filter((x) => x.cantidad > 0),
  };
}
