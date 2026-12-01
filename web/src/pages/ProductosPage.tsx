import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import clsx from 'clsx';
import { api } from '../lib/api';
import { soles } from '../features/hospedaje/formato';
import { Card } from '../components/ui/Card';
import { Button } from '../components/ui/Button';
import { Aviso, Campo, Entrada, Pildora, Selector } from '../components/ui/form';

interface Categoria { id: number; nombre: string; activo: boolean }
interface Producto { id: number; codigo: string; nombre: string; categoriaId: number; precio: string; tipo: 'BIEN' | 'SERVICIO'; activo: boolean }
const json = (method: string, cuerpo: unknown) => ({ method, body: JSON.stringify(cuerpo) });

function FilaProducto({ p, categorias, onAviso }: { p: Producto; categorias: Categoria[]; onAviso: (m: string) => void }) {
  const qc = useQueryClient();
  const [d, setD] = useState({ nombre: p.nombre, precio: p.precio, categoriaId: p.categoriaId });
  const cambiado = d.nombre.trim() !== p.nombre || Number(d.precio) !== Number(p.precio) || d.categoriaId !== p.categoriaId;
  const editar = useMutation({
    mutationFn: (x: Partial<{ nombre: string; precio: number; categoriaId: number; activo: boolean }>) => api<Producto>(`/productos/${p.id}`, json('PATCH', x)),
    onSuccess: (r, x) => {
      qc.invalidateQueries({ queryKey: ['productos'] });
      onAviso(x.activo === undefined ? `«${r.nombre}» guardado.` : `«${r.nombre}» ${r.activo ? 'activado' : 'desactivado'}.`);
    },
  });
  return (
    <li className={clsx('flex flex-col gap-2 border-t border-borde px-4 py-3 first:border-t-0', !p.activo && 'bg-fondo/60')}>
      <div className="grid grid-cols-1 items-center gap-2 md:grid-cols-[1fr_110px_170px_auto]">
        <Entrada aria-label="Nombre" value={d.nombre} maxLength={120} onChange={(e) => setD({ ...d, nombre: e.target.value })} className={clsx(!p.activo && 'text-tinta-suave')} />
        <Entrada aria-label="Precio con IGV" type="number" min={0.1} step="0.10" value={d.precio} onChange={(e) => setD({ ...d, precio: e.target.value })} className="text-right tabular-nums" />
        <Selector aria-label="Categoría" value={d.categoriaId} onChange={(e) => setD({ ...d, categoriaId: Number(e.target.value) })}>
          {categorias.map((c) => <option key={c.id} value={c.id}>{c.nombre}</option>)}
        </Selector>
        <div className="flex items-center justify-end gap-2">
          {cambiado ? (
            <Button variante="primario" disabled={editar.isPending || d.nombre.trim().length < 2 || !(Number(d.precio) > 0)} onClick={() => editar.mutate({ nombre: d.nombre, precio: Number(d.precio), categoriaId: d.categoriaId })}>Guardar</Button>
          ) : (
            <Pildora className={p.activo ? 'bg-desocupada/10 text-desocupada' : 'bg-fondo text-tinta-suave'}>{p.activo ? 'A la venta' : 'Desactivado'}</Pildora>
          )}
          <Button variante="fantasma" disabled={editar.isPending} onClick={() => editar.mutate({ activo: !p.activo })}>{p.activo ? 'Desactivar' : 'Activar'}</Button>
        </div>
      </div>
      {editar.error && <Aviso>{editar.error.message}</Aviso>}
    </li>
  );
}

/** Productos de la tiendita y servicios (observaciones de gerencia D5): lo que se vende en recepción y se carga a las habitaciones. */
export function ProductosPage() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['productos', 'catalogo'], queryFn: () => api<{ categorias: Categoria[]; productos: Producto[] }>('/productos/catalogo') });
  const [aviso, setAviso] = useState('');
  const [nuevo, setNuevo] = useState({ nombre: '', precio: '', categoriaId: '', tipo: 'BIEN' as 'BIEN' | 'SERVICIO' });
  const [categoria, setCategoria] = useState('');
  const categorias = q.data?.categorias ?? [];
  const catNuevo = nuevo.categoriaId || String(categorias[0]?.id ?? '');

  const crear = useMutation({
    mutationFn: () => api<Producto>('/productos', json('POST', { nombre: nuevo.nombre, precio: Number(nuevo.precio), categoriaId: Number(catNuevo), tipo: nuevo.tipo })),
    onSuccess: (p) => { setNuevo({ ...nuevo, nombre: '', precio: '' }); setAviso(`«${p.nombre}» agregado a ${soles(p.precio)}.`); qc.invalidateQueries({ queryKey: ['productos'] }); },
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
        <p className="mt-1 text-sm text-tinta-suave">Lo que se vende en la tiendita de recepción o se carga a la cuenta de una habitación. Los precios incluyen IGV. Un producto ya vendido no se borra: se desactiva.</p>
      </header>
      {aviso && <Aviso tipo="ok">{aviso}</Aviso>}
      {q.error && <Aviso>{q.error.message}</Aviso>}

      <Card className="flex flex-col gap-3 p-4">
        <h2 className="font-semibold">Nuevo producto</h2>
        <div className="grid grid-cols-1 items-end gap-2 md:grid-cols-[1fr_110px_170px_140px_auto]">
          <Campo etiqueta="Nombre"><Entrada value={nuevo.nombre} maxLength={120} placeholder="Ej. Agua sin gas 1 L" onChange={(e) => setNuevo({ ...nuevo, nombre: e.target.value })} /></Campo>
          <Campo etiqueta="Precio (S/)"><Entrada type="number" min={0.1} step="0.10" value={nuevo.precio} onChange={(e) => setNuevo({ ...nuevo, precio: e.target.value })} /></Campo>
          <Campo etiqueta="Categoría">
            <Selector value={catNuevo} onChange={(e) => setNuevo({ ...nuevo, categoriaId: e.target.value })}>
              {categorias.filter((c) => c.activo).map((c) => <option key={c.id} value={c.id}>{c.nombre}</option>)}
            </Selector>
          </Campo>
          <Campo etiqueta="Tipo">
            <Selector value={nuevo.tipo} onChange={(e) => setNuevo({ ...nuevo, tipo: e.target.value as 'BIEN' | 'SERVICIO' })}>
              <option value="BIEN">Producto</option>
              <option value="SERVICIO">Servicio</option>
            </Selector>
          </Campo>
          <Button variante="primario" disabled={nuevo.nombre.trim().length < 2 || !(Number(nuevo.precio) > 0) || !catNuevo || crear.isPending} onClick={() => crear.mutate()}>Agregar</Button>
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
            <Card><ul>{ps.map((p) => <FilaProducto key={`${p.id}-${p.nombre}-${p.precio}-${p.categoriaId}`} p={p} categorias={categorias} onAviso={setAviso} />)}</ul></Card>
          </section>
        );
      })}
    </div>
  );
}
