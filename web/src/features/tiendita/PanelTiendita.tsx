import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import clsx from 'clsx';
import { api } from '../../lib/api';
import { soles } from '../hospedaje/formato';
import { Button } from '../../components/ui/Button';
import { Aviso, Campo, PanelLateral, Selector } from '../../components/ui/form';
import { useRefrescarHotel } from '../estancias/PanelEstancia';
import { cambiar, categorias, lineas, total as totalDe, unidades, type Carrito, type ProductoTienda } from './carrito';

export interface HabitacionOcupada { estanciaId: number; numero: string; huesped: string | null }

/**
 * Tiendita de las habitaciones (observaciones de gerencia D6, corregido el 30/11): bebidas, snacks, aseo y servicios que
 * pide el huésped. Se cargan a la cuenta de su habitación y se cobran con la estadía (al cobrar o en el check-out).
 */
export function PanelTiendita({ abierto, onCerrar, ocupadas, estanciaInicial }: { abierto: boolean; onCerrar: () => void; ocupadas: HabitacionOcupada[]; estanciaInicial?: number }) {
  const refrescar = useRefrescarHotel();
  const productos = useQuery({ queryKey: ['productos'], queryFn: () => api<ProductoTienda[]>('/productos'), enabled: abierto });
  const [carrito, setCarrito] = useState<Carrito>({});
  const [categoria, setCategoria] = useState<string | null>(null);
  const [elegida, setElegida] = useState<string>('');
  const [cargado, setCargado] = useState<string | null>(null);

  const estanciaId = elegida || (estanciaInicial ? String(estanciaInicial) : '');
  const hab = ocupadas.find((o) => String(o.estanciaId) === estanciaId);
  const lista = productos.data ?? [];
  const cats = categorias(lista);
  const visibles = lista.filter((p) => !categoria || p.categoria === categoria);
  const items = lineas(carrito, lista);
  const total = totalDe(carrito, lista);

  const cerrar = () => { setCarrito({}); setCargado(null); setElegida(''); onCerrar(); };
  const cargar = useMutation({
    mutationFn: () =>
      api<{ habitacion: string; productos: number; total: string }>(`/estancias/${estanciaId}/consumos`, {
        method: 'POST',
        body: JSON.stringify({ lineas: items.map((l) => ({ productoId: l.producto.id, cantidad: l.cantidad })) }),
      }),
    onSuccess: (r) => {
      setCargado(`Se cargaron ${soles(r.total)} a la cuenta de la habitación ${r.habitacion}${hab?.huesped ? ` (${hab.huesped})` : ''}. Se cobra con la estadía.`);
      setCarrito({});
      refrescar();
    },
  });

  if (!abierto) return null;
  return (
    <PanelLateral titulo={hab ? `Tiendita · habitación ${hab.numero}` : 'Tiendita de la habitación'} abierto={abierto} onCerrar={cerrar}>
      <div className="flex flex-col gap-4">
        <Campo etiqueta="Habitación" ayuda="Los consumos van a la cuenta del huésped y se cobran con su estadía.">
          <Selector value={estanciaId} onChange={(e) => { setElegida(e.target.value); setCargado(null); }}>
            <option value="">Elige la habitación ocupada…</option>
            {ocupadas.map((o) => <option key={o.estanciaId} value={o.estanciaId}>{o.numero}{o.huesped ? ` · ${o.huesped}` : ''}</option>)}
          </Selector>
        </Campo>
        {ocupadas.length === 0 && <Aviso tipo="info">No hay habitaciones ocupadas: la tiendita es para los huéspedes alojados.</Aviso>}
        {cargado && <Aviso tipo="ok">{cargado}</Aviso>}
        {productos.error && <Aviso>{productos.error.message}</Aviso>}

        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Categoría">
          {[null, ...cats].map((c) => (
            <button key={c ?? 'todas'} aria-pressed={categoria === c} onClick={() => setCategoria(c)} className={clsx('rounded-full border px-3 py-1 text-sm', categoria === c ? 'border-tinta bg-tinta text-white' : 'border-borde bg-white hover:bg-fondo')}>
              {c ?? 'Todo'}
            </button>
          ))}
        </div>
        <ul className="flex flex-col divide-y divide-borde rounded-lg border border-borde">
          {visibles.map((p) => {
            const n = carrito[p.id] ?? 0;
            return (
              <li key={p.id} className={clsx('flex items-center gap-3 px-3 py-2', n > 0 && 'bg-acento-suave/40')}>
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-medium">{p.nombre}</div>
                  <div className="text-xs text-tinta-suave tabular-nums">{soles(p.precio)}</div>
                </div>
                {n > 0 && <button aria-label={`Quitar una unidad de ${p.nombre}`} onClick={() => setCarrito(cambiar(carrito, p.id, -1))} className="h-8 w-8 rounded-lg border border-borde bg-white text-lg leading-none hover:bg-fondo">−</button>}
                {n > 0 && <span className="w-6 text-center font-semibold tabular-nums">{n}</span>}
                <button aria-label={`Agregar ${p.nombre}`} onClick={() => setCarrito(cambiar(carrito, p.id, 1))} className="h-8 w-8 rounded-lg bg-acento text-lg leading-none text-white hover:bg-acento/90">+</button>
              </li>
            );
          })}
          {productos.data && visibles.length === 0 && <li className="px-3 py-4 text-sm text-tinta-suave">No hay productos activos. Agrégalos en Configuración → Productos.</li>}
        </ul>

        {items.length > 0 && (
          <div className="flex flex-col gap-3 rounded-lg border border-borde p-3 text-sm">
            <ul className="flex flex-col gap-1 text-tinta-suave">
              {items.map((l) => (
                <li key={l.producto.id} className="flex justify-between gap-2"><span>{l.cantidad} × {l.producto.nombre}</span><span className="tabular-nums">{soles(l.subtotal)}</span></li>
              ))}
            </ul>
            <div className="flex items-baseline justify-between border-t border-borde pt-2">
              <span className="font-semibold">{unidades(carrito)} {unidades(carrito) === 1 ? 'producto' : 'productos'}</span>
              <b className="text-lg tabular-nums">{soles(total)}</b>
            </div>
            {cargar.error && <Aviso>{cargar.error.message}</Aviso>}
            <Button variante="primario" className="h-10" disabled={!estanciaId || cargar.isPending} onClick={() => cargar.mutate()}>
              {hab ? `Cargar ${soles(total)} a la habitación ${hab.numero}` : 'Elige la habitación'}
            </Button>
          </div>
        )}
      </div>
    </PanelLateral>
  );
}
