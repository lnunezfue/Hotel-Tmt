import { useQuery } from '@tanstack/react-query';
import { api } from '../../lib/api';
import { puede, useSesion } from '../auth/sesion';

/** Precios que faltan o vencen en los próximos días (GET /hospedaje/tarifas/alertas, gerencia 8/12). */
export interface AlertasTarifas {
  hoy: string;
  hasta: string;
  sinPrecio: Array<{ tipoId: number; tipo: string; canalId: number; canal: string; turnoId: number; turno: string; horas: number; desde: string; hasta: string | null; yaSinPrecio: boolean }>;
  tiposSinPrecio: Array<{ id: number; nombre: string }>;
  turnosSinPrecio: Array<{ id: number; nombre: string; duracion_horas: number }>;
}

/** Solo quien edita tarifas recibe los avisos (es quien puede resolverlos). */
export function useAlertasTarifas() {
  const { data: sesion } = useSesion();
  return useQuery({
    queryKey: ['tarifas', 'alertas'],
    queryFn: () => api<AlertasTarifas>('/hospedaje/tarifas/alertas'),
    enabled: puede(sesion, 'tarifa.editar'),
    staleTime: 5 * 60_000,
  });
}

export const totalAlertas = (a?: AlertasTarifas) => (a ? a.sinPrecio.length + a.tiposSinPrecio.length + a.turnosSinPrecio.length : 0);
