import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import clsx from 'clsx';
import { api, type MetodoPago } from '../../lib/api';
import { soles } from '../hospedaje/formato';
import { Button } from '../../components/ui/Button';
import { Aviso, Campo, Entrada, PanelLateral, Selector } from '../../components/ui/form';
import { VistaComprobante } from '../estancias/VistaComprobante';
import { useRefrescarHotel } from '../estancias/PanelEstancia';
import { cambiar, categorias, lineas, total as totalDe, unidades, type Carrito, type ProductoTienda } from './carrito';

export interface HabitacionOcupada { estanciaId: number; numero: string; huesped: string | null }
interface Vendido { comprobanteId: number; comprobante: string; total: string; vuelto: string }

/**
 * Tiendita de recepción (observaciones de gerencia D6): bebidas, snacks, aseo y servicios. Se cargan a la cuenta de una
 * habitación ocupada o se cobran al momento con boleta o nota interna.
 */
export function PanelTiendita({ abierto, onCerrar, ocupadas }: { abierto: boolean; onCerrar: () => void; ocupadas: HabitacionOcupada[] }) {
  const productos = useQuery({ queryKey: ['productos'], queryFn: () => api<ProductoTienda[]>('/productos'), enabled: abierto });
  const metodos = useQuery({ queryKey: ['caja', 'metodos'], queryFn: () => api<MetodoPago[]>('/caja/metodos-pago'), enabled: abierto });
  const [carrito, setCarrito] = useState<Carrito>({});
  const [categoria, setCategoria] = useState<string | null>(null);
  const [destino, setDestino] = useState<'cobrar' | 'habitacion'>('cobrar');
  const [estanciaId, setEstanciaId] = useState('');
  const [tipo, setTipo] = useState<'BOLETA' | 'INTERNO'>('BOLETA');
  const [metodoId, setMetodoId] = useState<number | null>(null);
  const [recibido, setRecibido] = useState('');
  const [referencia, setReferencia] = useState('');
  const [vendido, setVendido] = useState<Vendido | null>(null);
  const [cargado, setCargado] = useState<string | null>(null);

  const lista = productos.data ?? [];
  const cats = categorias(lista);
  const visibles = lista.filter((p) => !categoria || p.categoria === categoria);
  const items = lineas(carrito, lista);
  const total = totalDe(carrito, lista);
  const metodo = metodos.data?.find((m) => m.id === metodoId) ?? metodos.data?.find((m) => m.es_efectivo) ?? null;
  const entregado = metodo?.es_efectivo ? (recibido === '' ? total : Number(recibido)) : total;
  const vuelto = Math.max(0, Math.round((entregado - total) * 100) / 100);

  const reiniciar = () => { setCarrito({}); setRecibido(''); setReferencia(''); setVendido(null); setCargado(null); setEstanciaId(''); };
  const cerrar = () => { reiniciar(); onCerrar(); };
  const refrescar = useRefrescarHotel();

  const cobrar = useMutation({
    mutationFn: () => api<Vendido>('/ventas', {
      method: 'POST',
      body: JSON.stringify({
        tipoComprobante: tipo,
        lineas: items.map((l) => ({ productoId: l.producto.id, cantidad: l.cantidad })),
        pagos: [{ metodoPagoId: metodo!.id, monto: Math.round(entregado * 100) / 100, referencia: referencia.trim() || null }],
      }),
    }),
    onSuccess: (r) => { setVendido(r); setCarrito({}); refrescar(); },
  });
  const cargar = useMutation({
    mutationFn: async () => {
      // Una línea por producto en la cuenta de la estadía (los cargos se cobran con el check-out)
      for (const l of items) await api(`/estancias/${estanciaId}/cargos`, { method: 'POST', body: JSON.stringify({ productoId: l.producto.id, cantidad: l.cantidad }) });
    },
    onSuccess: () => {
      const hab = ocupadas.find((o) => String(o.estanciaId) === estanciaId);
      setCargado(`Se cargaron ${soles(total)} a la cuenta de la habitación ${hab?.numero ?? ''}.`);
      setCarrito({});
      refrescar();
    },
  });

  if (!abierto) return null;
  return (
    <PanelLateral titulo="Tiendita" abierto={abierto} onCerrar={cerrar}>
      {vendido ? (
        <div className="flex flex-col gap-4">
          <Aviso tipo="ok">Vendido: {vendido.comprobante} por {soles(vendido.total)}{Number(vendido.vuelto) > 0 ? ` · vuelto ${soles(vendido.vuelto)}` : ''}.</Aviso>
          <VistaComprobante id={vendido.comprobanteId} vuelto={vendido.vuelto} />
          <div className="flex gap-2">
            <Button onClick={() => window.print()}>Imprimir</Button>
            <Button variante="primario" onClick={reiniciar}>Nueva venta</Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-col gap-4">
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
              <div className="flex items-baseline justify-between">
                <span className="font-semibold">{unidades(carrito)} {unidades(carrito) === 1 ? 'producto' : 'productos'}</span>
                <b className="text-lg tabular-nums">{soles(total)}</b>
              </div>
              <div className="grid grid-cols-2 gap-1 rounded-lg bg-fondo p-1" role="radiogroup" aria-label="Qué hacer con la venta">
                {([['cobrar', 'Cobrar ahora'], ['habitacion', 'Cargar a habitación']] as const).map(([d, texto]) => (
                  <button key={d} role="radio" aria-checked={destino === d} onClick={() => setDestino(d)} className={clsx('rounded-md py-1.5 text-sm font-medium', destino === d ? 'bg-white shadow-sm' : 'text-tinta-suave')}>{texto}</button>
                ))}
              </div>

              {destino === 'habitacion' ? (
                <>
                  <Campo etiqueta="Habitación ocupada" ayuda="Se suma a la cuenta y se cobra con la estadía.">
                    <Selector value={estanciaId} onChange={(e) => setEstanciaId(e.target.value)}>
                      <option value="">Elige la habitación…</option>
                      {ocupadas.map((o) => <option key={o.estanciaId} value={o.estanciaId}>{o.numero}{o.huesped ? ` · ${o.huesped}` : ''}</option>)}
                    </Selector>
                  </Campo>
                  {ocupadas.length === 0 && <span className="text-xs text-tinta-suave">No hay habitaciones ocupadas ahora.</span>}
                  {cargar.error && <Aviso>{cargar.error.message}</Aviso>}
                  <Button variante="primario" className="h-10" disabled={!estanciaId || cargar.isPending} onClick={() => cargar.mutate()}>Cargar {soles(total)} a la cuenta</Button>
                </>
              ) : (
                <>
                  <div className="grid grid-cols-2 gap-1 rounded-lg bg-fondo p-1" role="radiogroup" aria-label="Comprobante">
                    {([['BOLETA', 'Boleta'], ['INTERNO', 'Nota interna']] as const).map(([t, texto]) => (
                      <button key={t} role="radio" aria-checked={tipo === t} onClick={() => setTipo(t)} className={clsx('rounded-md py-1 text-sm font-medium', tipo === t ? 'bg-white shadow-sm' : 'text-tinta-suave')}>{texto}</button>
                    ))}
                  </div>
                  {tipo === 'BOLETA' && <span className="text-xs text-tinta-suave">A nombre de «Clientes varios» (hasta S/ 700 no se pide documento).</span>}
                  <div className="flex flex-wrap gap-1" role="radiogroup" aria-label="Cómo paga">
                    {metodos.data?.filter((m) => m.codigo !== 'OTA').map((m) => (
                      <button key={m.id} role="radio" aria-checked={metodo?.id === m.id} onClick={() => { setMetodoId(m.id); setRecibido(''); }} className={clsx('rounded-md border px-2 py-1 text-xs', metodo?.id === m.id ? 'border-acento bg-acento-suave font-semibold text-acento' : 'border-borde')}>
                        {m.descripcion}
                      </button>
                    ))}
                  </div>
                  {metodo?.es_efectivo ? (
                    <div className="grid grid-cols-2 items-end gap-2">
                      <Campo etiqueta="Recibe"><Entrada type="number" min={0} step="0.10" value={recibido} placeholder={total.toFixed(2)} onChange={(e) => setRecibido(e.target.value)} /></Campo>
                      <div className={clsx('rounded-lg p-2', vuelto > 0 ? 'bg-desocupada/10' : 'bg-fondo')}><div className="text-xs text-tinta-suave">Vuelto</div><b className="tabular-nums">{soles(vuelto)}</b></div>
                    </div>
                  ) : (
                    <Entrada className="h-8 text-xs" value={referencia} onChange={(e) => setReferencia(e.target.value)} placeholder="N.º de operación (opcional)" />
                  )}
                  {entregado < total && <span className="text-xs text-ocupada">Falta {soles(total - entregado)}</span>}
                  {cobrar.error && <Aviso>{cobrar.error.message}</Aviso>}
                  <Button variante="primario" className="h-10" disabled={!metodo || entregado < total || cobrar.isPending} onClick={() => cobrar.mutate()}>Cobrar {soles(total)}</Button>
                </>
              )}
            </div>
          )}
        </div>
      )}
    </PanelLateral>
  );
}
