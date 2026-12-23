import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import clsx from 'clsx';
import { api } from '../lib/api';
import { soles } from '../features/hospedaje/formato';
import { useOperacion } from '../features/hospedaje/operacion';
import { Card } from '../components/ui/Card';
import { Button } from '../components/ui/Button';
import { Aviso, Campo, Entrada, Pildora, Selector } from '../components/ui/form';

interface Categoria { id: number; nombre: string; activo: boolean }
interface Producto { id: number; codigo: string; nombre: string; categoriaId: number; precio: string; tipo: 'BIEN' | 'SERVICIO'; activo: boolean; unidadId: number; controlaStock: boolean; stockMinimo: string; costoPromedio: string }
interface Unidad { id: number; codigo: string; descripcion: string }
type Cambios = Partial<{ nombre: string; precio: number; categoriaId: number; activo: boolean; unidadId: number; controlaStock: boolean; stockMinimo: number }>;
const json = (method: string, cuerpo: unknown) => ({ method, body: JSON.stringify(cuerpo) });

function FilaProducto({ p, categorias, unidades, onAviso }: { p: Producto; categorias: Categoria[]; unidades: Unidad[]; onAviso: (m: string) => void }) {
  const qc = useQueryClient();
  const [d, setD] = useState({ nombre: p.nombre, precio: p.precio, categoriaId: p.categoriaId, unidadId: p.unidadId, controlaStock: p.controlaStock, stockMinimo: String(Number(p.stockMinimo)) });
  const cambiado = d.nombre.trim() !== p.nombre || Number(d.precio) !== Number(p.precio) || d.categoriaId !== p.categoriaId || d.unidadId !== p.unidadId || d.controlaStock !== p.controlaStock || Number(d.stockMinimo) !== Number(p.stockMinimo);
  const editar = useMutation({
    mutationFn: (x: Cambios) => api<Producto>(`/productos/${p.id}`, json('PATCH', x)),
    onSuccess: (r, x) => {
      qc.invalidateQueries({ queryKey: ['productos'] });
      onAviso(x.activo === undefined ? `«${r.nombre}» guardado.` : `«${r.nombre}» ${r.activo ? 'activado' : 'desactivado'}.`);
    },
  });
  return (
    <li className={clsx('flex flex-col gap-2 border-t border-borde px-4 py-3 first:border-t-0', !p.activo && 'bg-fondo/60')}>
      <div className="grid grid-cols-1 items-center gap-2 md:grid-cols-[1fr_110px_170px_auto]">
        <Entrada aria-label="Nombre" value={d.nombre} maxLength={120} onChange={(e) => setD({ ...d, nombre: e.target.value })} className={clsx(!p.activo && 'text-tinta-suave')} />
        <Entrada aria-label="Precio con IGV" type="number" min={0} step="0.10" value={d.precio} onChange={(e) => setD({ ...d, precio: e.target.value })} className="text-right tabular-nums" />
        <Selector aria-label="Categoría" value={d.categoriaId} onChange={(e) => setD({ ...d, categoriaId: Number(e.target.value) })}>
          {categorias.map((c) => <option key={c.id} value={c.id}>{c.nombre}</option>)}
        </Selector>
        <div className="flex items-center justify-end gap-2">
          {cambiado ? (
            <Button variante="primario" disabled={editar.isPending || d.nombre.trim().length < 2 || !(Number(d.precio) >= 0) || d.precio === '' || !(Number(d.stockMinimo) >= 0)} onClick={() => editar.mutate({ nombre: d.nombre, precio: Number(d.precio), categoriaId: d.categoriaId, unidadId: d.unidadId, ...(p.tipo === 'BIEN' ? { controlaStock: d.controlaStock, stockMinimo: Number(d.stockMinimo) } : {}) })}>Guardar</Button>
          ) : (
            <Pildora className={p.activo ? 'bg-desocupada/10 text-desocupada' : 'bg-fondo text-tinta-suave'}>{!p.activo ? 'Desactivado' : Number(p.precio) === 0 ? 'Insumo' : 'A la venta'}</Pildora>
          )}
          <Button variante="fantasma" disabled={editar.isPending} onClick={() => editar.mutate({ activo: !p.activo })}>{p.activo ? 'Desactivar' : 'Activar'}</Button>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-tinta-suave">
        <label className="flex items-center gap-1.5">
          Unidad
          <span className="w-48"><Selector aria-label="Unidad de medida" className="text-xs" value={d.unidadId} onChange={(e) => setD({ ...d, unidadId: Number(e.target.value) })}>
            {unidades.map((u) => <option key={u.id} value={u.id}>{u.descripcion} ({u.codigo})</option>)}
          </Selector></span>
        </label>
        {p.tipo === 'BIEN' ? (
          <>
            <label className="flex items-center gap-1.5"><input type="checkbox" checked={d.controlaStock} onChange={(e) => setD({ ...d, controlaStock: e.target.checked })} /> Controla stock</label>
            {d.controlaStock && (
              <label className="flex items-center gap-1.5 whitespace-nowrap">
                Stock mínimo
                <span className="w-20"><Entrada aria-label="Stock mínimo" type="number" min={0} step="any" className="text-right text-xs" value={d.stockMinimo} onChange={(e) => setD({ ...d, stockMinimo: e.target.value })} /></span>
              </label>
            )}
            {Number(p.costoPromedio) > 0 && <span>Costo promedio S/ {Number(p.costoPromedio).toFixed(2)}</span>}
          </>
        ) : (
          <span>Servicio: no lleva stock</span>
        )}
      </div>
      {editar.error && <Aviso>{editar.error.message}</Aviso>}
    </li>
  );
}

/** Productos de la tiendita y servicios (observaciones de gerencia D5): lo que se vende en recepción y se carga a las habitaciones. */
export function ProductosPage() {
  const qc = useQueryClient();
  const operacion = useOperacion();
  const q = useQuery({ queryKey: ['productos', 'catalogo'], queryFn: () => api<{ categorias: Categoria[]; productos: Producto[]; unidades: Unidad[] }>('/productos/catalogo') });
  const [aviso, setAviso] = useState('');
  const [nuevo, setNuevo] = useState({ nombre: '', precio: '', categoriaId: '', tipo: 'BIEN' as 'BIEN' | 'SERVICIO', unidadId: '', controlaStock: true, stockMinimo: '' });
  const [categoria, setCategoria] = useState('');
  const categorias = q.data?.categorias ?? [];
  const catNuevo = nuevo.categoriaId || String(categorias[0]?.id ?? '');
  const unidades = q.data?.unidades ?? [];
  const uniNuevo = nuevo.unidadId || String(unidades.find((u) => u.codigo === (nuevo.tipo === 'BIEN' ? 'NIU' : 'ZZ'))?.id ?? unidades[0]?.id ?? '');

  const crear = useMutation({
    mutationFn: () => api<Producto>('/productos', json('POST', {
      nombre: nuevo.nombre, precio: Number(nuevo.precio), categoriaId: Number(catNuevo), tipo: nuevo.tipo, unidadId: uniNuevo ? Number(uniNuevo) : undefined,
      controlaStock: nuevo.tipo === 'BIEN' && nuevo.controlaStock, stockMinimo: nuevo.tipo === 'BIEN' && nuevo.controlaStock ? Number(nuevo.stockMinimo || 0) : 0,
    })),
    onSuccess: (p) => { setNuevo({ ...nuevo, nombre: '', precio: '', stockMinimo: '' }); setAviso(Number(p.precio) === 0 ? `«${p.nombre}» agregado como insumo interno (no se vende).` : `«${p.nombre}» agregado a ${soles(p.precio)}.`); qc.invalidateQueries({ queryKey: ['productos'] }); },
  });
  const crearCat = useMutation({
    mutationFn: () => api<Categoria>('/productos/categorias', json('POST', { nombre: categoria })),
    onSuccess: (c) => { setCategoria(''); setAviso(`Categoría «${c.nombre}» creada.`); setNuevo({ ...nuevo, categoriaId: String(c.id) }); qc.invalidateQueries({ queryKey: ['productos'] }); },
  });

  return (
    <div className="flex max-w-5xl flex-col gap-6">
      <header>
        <div className="text-xs text-tinta-suave">Configuración / Productos</div>
        <h1 className="text-2xl font-bold">Productos y consumibles</h1>
        <p className="mt-1 text-sm text-tinta-suave">Lo que se vende en la tiendita de recepción o se carga a la cuenta de una habitación. Los precios incluyen IGV. Un producto con precio 0 es un <b>insumo interno</b> (limpieza, amenidades): no se vende, solo se compra y se consume. Con <b>control de stock</b>, cada venta descuenta del almacén y avisa al llegar al mínimo. Un producto ya vendido no se borra: se desactiva.</p>
      </header>
      {operacion.data?.vendeConsumos === false && <Aviso tipo="info">La tiendita está desactivada en esta sucursal: los productos no se venden a las habitaciones. Este catálogo sigue sirviendo para compras e insumos. Se activa en Hotel y tarifas → Operación.</Aviso>}
      {aviso && <Aviso tipo="ok">{aviso}</Aviso>}
      {q.error && <Aviso>{q.error.message}</Aviso>}

      <Card className="flex flex-col gap-3 p-4">
        <h2 className="font-semibold">Nuevo producto</h2>
        <div className="grid grid-cols-1 items-end gap-2 md:grid-cols-[1fr_110px_170px_140px_auto]">
          <Campo etiqueta="Nombre"><Entrada value={nuevo.nombre} maxLength={120} placeholder="Ej. Agua sin gas 1 L" onChange={(e) => setNuevo({ ...nuevo, nombre: e.target.value })} /></Campo>
          <Campo etiqueta="Precio (S/)"><Entrada type="number" min={0} step="0.10" value={nuevo.precio} onChange={(e) => setNuevo({ ...nuevo, precio: e.target.value })} /></Campo>
          <Campo etiqueta="Categoría">
            <Selector value={catNuevo} onChange={(e) => setNuevo({ ...nuevo, categoriaId: e.target.value })}>
              {categorias.filter((c) => c.activo).map((c) => <option key={c.id} value={c.id}>{c.nombre}</option>)}
            </Selector>
          </Campo>
          <Campo etiqueta="Tipo">
            <Selector value={nuevo.tipo} onChange={(e) => setNuevo({ ...nuevo, tipo: e.target.value as 'BIEN' | 'SERVICIO', unidadId: '' })}>
              <option value="BIEN">Producto</option>
              <option value="SERVICIO">Servicio</option>
            </Selector>
          </Campo>
          <Button variante="primario" disabled={nuevo.nombre.trim().length < 2 || nuevo.precio === '' || !(Number(nuevo.precio) >= 0) || !catNuevo || crear.isPending} onClick={() => crear.mutate()}>Agregar</Button>
        </div>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
          <label className="flex items-center gap-1.5">
            <span className="text-tinta-suave">Unidad</span>
            <span className="w-52"><Selector aria-label="Unidad del nuevo producto" value={uniNuevo} onChange={(e) => setNuevo({ ...nuevo, unidadId: e.target.value })}>
              {unidades.map((u) => <option key={u.id} value={u.id}>{u.descripcion} ({u.codigo})</option>)}
            </Selector></span>
          </label>
          {nuevo.tipo === 'BIEN' && (
            <>
              <label className="flex items-center gap-1.5"><input type="checkbox" checked={nuevo.controlaStock} onChange={(e) => setNuevo({ ...nuevo, controlaStock: e.target.checked })} /> Controla stock</label>
              {nuevo.controlaStock && (
                <label className="flex items-center gap-1.5 whitespace-nowrap">
                  <span className="text-tinta-suave">Stock mínimo</span>
                  <span className="w-24"><Entrada aria-label="Stock mínimo del nuevo producto" type="number" min={0} step="any" className="text-right" value={nuevo.stockMinimo} placeholder="0" onChange={(e) => setNuevo({ ...nuevo, stockMinimo: e.target.value })} /></span>
                </label>
              )}
            </>
          )}
        </div>
        {crear.error && <Aviso>{crear.error.message}</Aviso>}
        <div className="flex flex-wrap items-end gap-2 border-t border-borde pt-3">
          <Campo etiqueta="Nueva categoría" className="w-64"><Entrada value={categoria} maxLength={80} placeholder="Ej. Recuerdos" onChange={(e) => setCategoria(e.target.value)} /></Campo>
          <Button disabled={categoria.trim().length < 2 || crearCat.isPending} onClick={() => crearCat.mutate()}>Crear categoría</Button>
        </div>
        {crearCat.error && <Aviso>{crearCat.error.message}</Aviso>}
      </Card>

      {categorias.map((c) => {
        const ps = q.data!.productos.filter((p) => p.categoriaId === c.id);
        if (!ps.length) return null;
        return (
          <section key={c.id} className="flex flex-col gap-2">
            <h2 className="text-sm font-bold tracking-widest uppercase">{c.nombre} <span className="font-normal text-tinta-suave normal-case tracking-normal">· {ps.filter((p) => p.activo).length} a la venta</span></h2>
            <Card><ul>{ps.map((p) => <FilaProducto key={`${p.id}-${p.nombre}-${p.precio}-${p.categoriaId}-${p.unidadId}-${p.controlaStock}-${p.stockMinimo}`} p={p} categorias={categorias} unidades={unidades} onAviso={setAviso} />)}</ul></Card>
          </section>
        );
      })}
    </div>
  );
}
