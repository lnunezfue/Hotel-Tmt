import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import clsx from 'clsx';
import { api } from '../lib/api';
import { fechaCorta, soles } from '../features/hospedaje/formato';
import { hoyLima, sumarDias } from '../features/reservas/fechas';
import { AFECTACIONES, montoDe, totalesBorrador, type Afectacion, type LineaBorrador } from '../features/compras/calculo';
import { puede, useSesion } from '../features/auth/sesion';
import { Card } from '../components/ui/Card';
import { Button } from '../components/ui/Button';
import { Aviso, Campo, Entrada, PanelLateral, Pestanas, Pildora, Selector } from '../components/ui/form';

interface Proveedor { id: number; tipoDocumento: 'RUC' | 'DNI'; numeroDocumento: string; razonSocial: string; direccion: string | null; telefono: string | null; email: string | null; contacto: string | null; activo: boolean }
interface FilaCompra { id: number; fecha: string; tipo: string; tipoDescripcion: string; documento: string; proveedor: string; proveedorDocumento: string; moneda: string; tipoCambio: string; subtotal: string; igv: string; total: string; estado: 'REGISTRADA' | 'ANULADA'; lineas: number }
interface DetalleCompra {
  id: number; fecha: string; tipo: string; tipoDescripcion: string; documento: string; proveedor: Proveedor; moneda: string; tipoCambio: string; guiaRemision: string | null; observaciones: string | null;
  subtotal: string; igv: string; total: string; estado: 'REGISTRADA' | 'ANULADA'; usuario: string; anulacion: { motivo: string; usuario: string | null; fecha: string } | null;
  lineas: Array<{ producto: string; codigo: string; unidad: string; afectacion: string; afectacionDescripcion: string; cantidad: string; costoUnitario: string; subtotal: string; igv: string; total: string }>;
}
interface ProductoCatalogo { id: number; codigo: string; nombre: string; tipo: 'BIEN' | 'SERVICIO'; activo: boolean; controlaStock: boolean; unidadId: number }
interface Unidad { id: number; codigo: string; descripcion: string }

const json = (method: string, cuerpo: unknown) => ({ method, body: JSON.stringify(cuerpo) });
const TIPOS_DOC = [
  { id: 'FACTURA', texto: 'Factura' },
  { id: 'BOLETA', texto: 'Boleta' },
  { id: 'GUIA_REMISION', texto: 'Guía de remisión' },
  { id: 'OTRO', texto: 'Otro (ticket, recibo)' },
] as const;
const simbolo = (m: string) => (m === 'USD' ? 'US$' : 'S/');

// ── Proveedores (RF-COM-01) ──────────────────────────────────────

const proveedorVacio = { tipoDocumento: 'RUC' as 'RUC' | 'DNI', numeroDocumento: '', razonSocial: '', direccion: '', telefono: '', email: '', contacto: '' };

function FormProveedor({ inicial, onListo }: { inicial?: Proveedor; onListo: (p: Proveedor) => void }) {
  const qc = useQueryClient();
  const [d, setD] = useState(inicial ? { ...proveedorVacio, ...Object.fromEntries(Object.entries(inicial).map(([k, v]) => [k, v ?? ''])) } as typeof proveedorVacio : proveedorVacio);
  const guardar = useMutation({
    mutationFn: () => {
      const cuerpo = { ...d, direccion: d.direccion || null, telefono: d.telefono || null, email: d.email || null, contacto: d.contacto || null };
      return inicial ? api<Proveedor>(`/proveedores/${inicial.id}`, json('PATCH', cuerpo)) : api<Proveedor>('/proveedores', json('POST', cuerpo));
    },
    onSuccess: (p) => { qc.invalidateQueries({ queryKey: ['proveedores'] }); onListo(p); },
  });
  const largo = d.tipoDocumento === 'RUC' ? 11 : 8;
  return (
    <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); guardar.mutate(); }}>
      <div className="grid grid-cols-[110px_1fr] gap-2">
        <Campo etiqueta="Documento">
          <Selector value={d.tipoDocumento} onChange={(e) => setD({ ...d, tipoDocumento: e.target.value as 'RUC' | 'DNI' })}>
            <option value="RUC">RUC</option>
            <option value="DNI">DNI</option>
          </Selector>
        </Campo>
        <Campo etiqueta="Número"><Entrada inputMode="numeric" maxLength={largo} value={d.numeroDocumento} onChange={(e) => setD({ ...d, numeroDocumento: e.target.value.replace(/\D/g, '') })} /></Campo>
      </div>
      <Campo etiqueta={d.tipoDocumento === 'RUC' ? 'Razón social' : 'Nombre'}><Entrada maxLength={200} value={d.razonSocial} onChange={(e) => setD({ ...d, razonSocial: e.target.value })} /></Campo>
      <Campo etiqueta="Dirección"><Entrada maxLength={250} value={d.direccion} onChange={(e) => setD({ ...d, direccion: e.target.value })} /></Campo>
      <div className="grid grid-cols-2 gap-2">
        <Campo etiqueta="Teléfono"><Entrada maxLength={20} value={d.telefono} onChange={(e) => setD({ ...d, telefono: e.target.value })} /></Campo>
        <Campo etiqueta="Correo"><Entrada type="email" maxLength={120} value={d.email} onChange={(e) => setD({ ...d, email: e.target.value })} /></Campo>
      </div>
      <Campo etiqueta="Persona de contacto"><Entrada maxLength={120} value={d.contacto} onChange={(e) => setD({ ...d, contacto: e.target.value })} /></Campo>
      {guardar.error && <Aviso>{guardar.error.message}</Aviso>}
      <Button variante="primario" type="submit" disabled={guardar.isPending || d.numeroDocumento.length !== largo || d.razonSocial.trim().length < 2}>{inicial ? 'Guardar cambios' : 'Registrar proveedor'}</Button>
    </form>
  );
}

function Proveedores({ editable }: { editable: boolean }) {
  const qc = useQueryClient();
  const [q, setQ] = useState('');
  const [panel, setPanel] = useState<Proveedor | 'nuevo' | null>(null);
  const [aviso, setAviso] = useState('');
  const lista = useQuery({ queryKey: ['proveedores', 'todos', q], queryFn: () => api<Proveedor[]>(`/proveedores?todos=1${q.trim() ? `&q=${encodeURIComponent(q.trim())}` : ''}`) });
  const activar = useMutation({
    mutationFn: (p: Proveedor) => api<Proveedor>(`/proveedores/${p.id}`, json('PATCH', { activo: !p.activo })),
    onSuccess: (p) => { qc.invalidateQueries({ queryKey: ['proveedores'] }); setAviso(`${p.razonSocial} ${p.activo ? 'activado' : 'desactivado'}.`); },
  });
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-end gap-2">
        <Campo etiqueta="Buscar" className="w-72"><Entrada placeholder="Razón social o RUC" value={q} onChange={(e) => setQ(e.target.value)} /></Campo>
        {editable && <Button variante="primario" className="ml-auto" onClick={() => setPanel('nuevo')}>Nuevo proveedor</Button>}
      </div>
      {aviso && <Aviso tipo="ok">{aviso}</Aviso>}
      {(lista.error || activar.error) && <Aviso>{(lista.error ?? activar.error)!.message}</Aviso>}
      <Card className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="text-left text-xs text-tinta-suave">
            <tr><th className="px-4 py-2">Documento</th><th className="px-4 py-2">Razón social</th><th className="px-4 py-2">Contacto</th><th className="px-4 py-2">Estado</th><th /></tr>
          </thead>
          <tbody>
            {lista.data?.map((p) => (
              <tr key={p.id} className="border-t border-borde">
                <td className="px-4 py-2 font-mono text-xs">{p.tipoDocumento} {p.numeroDocumento}</td>
                <td className={clsx('px-4 py-2', !p.activo && 'text-tinta-suave')}>{p.razonSocial}</td>
                <td className="px-4 py-2 text-xs text-tinta-suave">{[p.contacto, p.telefono, p.email].filter(Boolean).join(' · ') || '—'}</td>
                <td className="px-4 py-2"><Pildora className={p.activo ? 'bg-desocupada/10 text-desocupada' : 'bg-fondo text-tinta-suave'}>{p.activo ? 'Activo' : 'Inactivo'}</Pildora></td>
                <td className="px-4 py-2 text-right whitespace-nowrap">
                  {editable && (
                    <>
                      <Button variante="fantasma" onClick={() => setPanel(p)}>Editar</Button>
                      <Button variante="fantasma" disabled={activar.isPending} onClick={() => activar.mutate(p)}>{p.activo ? 'Desactivar' : 'Activar'}</Button>
                    </>
                  )}
                </td>
              </tr>
            ))}
            {lista.data?.length === 0 && <tr><td colSpan={5} className="px-4 py-6 text-center text-tinta-suave">Sin proveedores{q ? ' que coincidan' : ''}.</td></tr>}
          </tbody>
        </table>
      </Card>
      <PanelLateral titulo={panel === 'nuevo' ? 'Nuevo proveedor' : 'Editar proveedor'} abierto={panel !== null} onCerrar={() => setPanel(null)}>
        {panel !== null && (
          <>
            {panel !== 'nuevo' && <p className="text-xs text-tinta-suave">Si el proveedor ya tiene compras registradas, su documento no se cambia.</p>}
            <FormProveedor key={panel === 'nuevo' ? 'nuevo' : panel.id} inicial={panel === 'nuevo' ? undefined : panel} onListo={(p) => { setPanel(null); setAviso(`Proveedor ${p.razonSocial} guardado.`); }} />
          </>
        )}
      </PanelLateral>
    </div>
  );
}

// ── Registro de compra (RF-COM-02, RF-COM-03) ────────────────────

const lineaVacia = (): LineaBorrador => ({ productoId: '', cantidad: '', costo: '', afectacion: '10' });

function RegistrarCompra({ onRegistrada }: { onRegistrada: (c: DetalleCompra) => void }) {
  const qc = useQueryClient();
  const proveedores = useQuery({ queryKey: ['proveedores', 'activos'], queryFn: () => api<Proveedor[]>('/proveedores') });
  const catalogo = useQuery({ queryKey: ['productos', 'catalogo'], queryFn: () => api<{ productos: ProductoCatalogo[]; unidades: Unidad[] }>('/productos/catalogo') });
  const [cab, setCab] = useState({ proveedorId: '', tipoDocumento: 'FACTURA', serie: '', numero: '', fechaEmision: hoyLima(), moneda: 'PEN', tipoCambio: '', preciosIncluyenIgv: true, guiaRemision: '', observaciones: '' });
  const [lineas, setLineas] = useState<LineaBorrador[]>([lineaVacia()]);
  const productos = (catalogo.data?.productos ?? []).filter((p) => p.activo && p.tipo === 'BIEN');
  const unidad = (p?: ProductoCatalogo) => catalogo.data?.unidades.find((u) => u.id === p?.unidadId)?.codigo ?? '';
  const totales = totalesBorrador(lineas, cab.preciosIncluyenIgv);
  const proveedor = proveedores.data?.find((p) => String(p.id) === cab.proveedorId);
  const facturaSinRuc = cab.tipoDocumento === 'FACTURA' && proveedor?.tipoDocumento === 'DNI';

  const registrar = useMutation({
    mutationFn: () =>
      api<DetalleCompra>('/compras', json('POST', {
        proveedorId: Number(cab.proveedorId), tipoDocumento: cab.tipoDocumento, serie: cab.serie, numero: cab.numero, fechaEmision: cab.fechaEmision, moneda: cab.moneda,
        tipoCambio: cab.moneda === 'USD' && cab.tipoCambio ? Number(cab.tipoCambio) : undefined, preciosIncluyenIgv: cab.preciosIncluyenIgv,
        guiaRemision: cab.guiaRemision || null, observaciones: cab.observaciones || null,
        lineas: lineas.map((l) => ({ productoId: Number(l.productoId), cantidad: Number(l.cantidad), costo: Number(l.costo), afectacion: l.afectacion })),
      })),
    onSuccess: (c) => {
      qc.invalidateQueries({ queryKey: ['compras'] });
      qc.invalidateQueries({ queryKey: ['inventario'] });
      setCab({ ...cab, serie: '', numero: '', guiaRemision: '', observaciones: '' });
      setLineas([lineaVacia()]);
      onRegistrada(c);
    },
  });
  const cambiarLinea = (i: number, cambio: Partial<LineaBorrador>) => setLineas(lineas.map((l, j) => (j === i ? { ...l, ...cambio } : l)));
  const listo = cab.proveedorId && cab.serie.trim() && cab.numero.trim() && totales.completas && !facturaSinRuc;

  return (
    <div className="flex flex-col gap-4">
      <Card className="grid grid-cols-1 gap-3 p-4 md:grid-cols-4">
        <Campo etiqueta="Proveedor" className="md:col-span-2">
          <Selector value={cab.proveedorId} onChange={(e) => setCab({ ...cab, proveedorId: e.target.value })}>
            <option value="">Elige el proveedor…</option>
            {proveedores.data?.map((p) => <option key={p.id} value={p.id}>{p.razonSocial} · {p.tipoDocumento} {p.numeroDocumento}</option>)}
          </Selector>
        </Campo>
        <Campo etiqueta="Documento">
          <Selector value={cab.tipoDocumento} onChange={(e) => setCab({ ...cab, tipoDocumento: e.target.value })}>
            {TIPOS_DOC.map((t) => <option key={t.id} value={t.id}>{t.texto}</option>)}
          </Selector>
        </Campo>
        <div className="grid grid-cols-[80px_1fr] gap-2">
          <Campo etiqueta="Serie"><Entrada maxLength={4} placeholder="F001" value={cab.serie} onChange={(e) => setCab({ ...cab, serie: e.target.value.toUpperCase() })} /></Campo>
          <Campo etiqueta="Número"><Entrada inputMode="numeric" maxLength={10} value={cab.numero} onChange={(e) => setCab({ ...cab, numero: e.target.value.replace(/\D/g, '') })} /></Campo>
        </div>
        <Campo etiqueta="Fecha de emisión"><Entrada type="date" max={hoyLima()} value={cab.fechaEmision} onChange={(e) => setCab({ ...cab, fechaEmision: e.target.value })} /></Campo>
        <Campo etiqueta="Moneda">
          <Selector value={cab.moneda} onChange={(e) => setCab({ ...cab, moneda: e.target.value })}>
            <option value="PEN">Soles (S/)</option>
            <option value="USD">Dólares (US$)</option>
          </Selector>
        </Campo>
        {cab.moneda === 'USD' && (
          <Campo etiqueta="Tipo de cambio" ayuda="Vacío: el registrado para esa fecha">
            <Entrada type="number" min={0.001} step="0.001" value={cab.tipoCambio} onChange={(e) => setCab({ ...cab, tipoCambio: e.target.value })} />
          </Campo>
        )}
        <Campo etiqueta="Guía de remisión"><Entrada maxLength={20} placeholder="Opcional" value={cab.guiaRemision} onChange={(e) => setCab({ ...cab, guiaRemision: e.target.value })} /></Campo>
        <label className="flex items-center gap-2 self-end pb-2 text-sm md:col-span-2">
          <input type="checkbox" checked={cab.preciosIncluyenIgv} onChange={(e) => setCab({ ...cab, preciosIncluyenIgv: e.target.checked })} />
          Los costos que digito ya incluyen IGV
        </label>
        {facturaSinRuc && <div className="md:col-span-4"><Aviso>Una factura solo la emite un proveedor con RUC.</Aviso></div>}
      </Card>

      <Card className="overflow-x-auto">
        <table className="w-full min-w-[720px] text-sm">
          <thead className="text-left text-xs text-tinta-suave">
            <tr><th className="px-3 py-2">Producto</th><th className="w-28 px-3 py-2">Cantidad</th><th className="w-32 px-3 py-2">Costo unit. ({simbolo(cab.moneda)})</th><th className="w-36 px-3 py-2">IGV</th><th className="w-28 px-3 py-2 text-right">Importe</th><th className="w-10" /></tr>
          </thead>
          <tbody>
            {lineas.map((l, i) => {
              const p = productos.find((x) => String(x.id) === l.productoId);
              const importe = Number(l.cantidad) * Number(l.costo);
              return (
                <tr key={i} className="border-t border-borde">
                  <td className="px-3 py-2">
                    <Selector aria-label={`Producto de la línea ${i + 1}`} value={l.productoId} onChange={(e) => cambiarLinea(i, { productoId: e.target.value })}>
                      <option value="">Elige…</option>
                      {productos.map((x) => <option key={x.id} value={x.id}>{x.nombre}{x.controlaStock ? '' : ' (sin control de stock)'}</option>)}
                    </Selector>
                  </td>
                  <td className="px-3 py-2">
                    <div className="flex items-center gap-1">
                      <Entrada aria-label={`Cantidad de la línea ${i + 1}`} type="number" min={0.001} step="any" value={l.cantidad} onChange={(e) => cambiarLinea(i, { cantidad: e.target.value })} className="text-right" />
                      <span className="w-8 text-xs text-tinta-suave">{unidad(p)}</span>
                    </div>
                  </td>
                  <td className="px-3 py-2"><Entrada aria-label={`Costo de la línea ${i + 1}`} type="number" min={0} step="any" value={l.costo} onChange={(e) => cambiarLinea(i, { costo: e.target.value })} className="text-right" /></td>
                  <td className="px-3 py-2">
                    <Selector aria-label={`Afectación de la línea ${i + 1}`} value={l.afectacion} onChange={(e) => cambiarLinea(i, { afectacion: e.target.value as Afectacion })}>
                      {AFECTACIONES.map((a) => <option key={a.id} value={a.id}>{a.texto}</option>)}
                    </Selector>
                  </td>
                  <td className="px-3 py-2 text-right tabular-nums">{Number.isFinite(importe) && importe > 0 ? importe.toFixed(2) : '—'}</td>
                  <td className="px-1 py-2"><button aria-label={`Quitar la línea ${i + 1}`} className="px-2 text-tinta-suave hover:text-ocupada disabled:opacity-30" disabled={lineas.length === 1} onClick={() => setLineas(lineas.filter((_, j) => j !== i))}>×</button></td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <div className="flex flex-wrap items-start justify-between gap-4 border-t border-borde px-4 py-3">
          <Button variante="fantasma" disabled={lineas.length >= 100} onClick={() => setLineas([...lineas, lineaVacia()])}>+ Agregar línea</Button>
          <dl className="grid grid-cols-[auto_auto] gap-x-6 gap-y-1 text-sm tabular-nums">
            <dt className="text-tinta-suave">Valor de compra</dt><dd className="text-right">{simbolo(cab.moneda)} {montoDe(totales.subtotal)}</dd>
            <dt className="text-tinta-suave">IGV 18 %</dt><dd className="text-right">{simbolo(cab.moneda)} {montoDe(totales.igv)}</dd>
            <dt className="font-semibold">Total</dt><dd className="text-right font-semibold">{simbolo(cab.moneda)} {montoDe(totales.total)}</dd>
          </dl>
        </div>
      </Card>
      <Campo etiqueta="Observaciones"><Entrada maxLength={500} value={cab.observaciones} onChange={(e) => setCab({ ...cab, observaciones: e.target.value })} /></Campo>
      {registrar.error && <Aviso>{registrar.error.message}</Aviso>}
      <div className="flex items-center justify-end gap-3">
        <span className="text-xs text-tinta-suave">Los productos con control de stock ingresan al almacén de esta sucursal.</span>
        <Button variante="primario" disabled={!listo || registrar.isPending} onClick={() => registrar.mutate()}>Registrar compra</Button>
      </div>
    </div>
  );
}

// ── Lista y detalle ──────────────────────────────────────────────

function DetalleCompraPanel({ id, puedeAnular, onCerrar }: { id: number; puedeAnular: boolean; onCerrar: () => void }) {
  const qc = useQueryClient();
  const [motivo, setMotivo] = useState('');
  const d = useQuery({ queryKey: ['compras', 'detalle', id], queryFn: () => api<DetalleCompra>(`/compras/${id}`) });
  const anular = useMutation({
    mutationFn: () => api<DetalleCompra>(`/compras/${id}/anular`, json('POST', { motivo })),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['compras'] }); qc.invalidateQueries({ queryKey: ['inventario'] }); setMotivo(''); },
  });
  const c = d.data;
  return (
    <PanelLateral titulo={c ? `${c.tipoDescripcion} ${c.documento}` : 'Compra'} abierto onCerrar={onCerrar}>
      {d.error && <Aviso>{d.error.message}</Aviso>}
      {c && (
        <div className="flex flex-col gap-4 text-sm">
          <div>
            <div className="font-medium">{c.proveedor.razonSocial}</div>
            <div className="text-xs text-tinta-suave">{c.proveedor.tipoDocumento} {c.proveedor.numeroDocumento} · emitida el {fechaCorta(c.fecha)} · registró {c.usuario}</div>
            {c.moneda === 'USD' && <div className="text-xs text-tinta-suave">En dólares, tipo de cambio {c.tipoCambio}</div>}
            {c.guiaRemision && <div className="text-xs text-tinta-suave">Guía {c.guiaRemision}</div>}
          </div>
          {c.estado === 'ANULADA' && <Aviso>Anulada{c.anulacion?.usuario ? ` por ${c.anulacion.usuario}` : ''}: {c.anulacion?.motivo}</Aviso>}
          <ul className="flex flex-col divide-y divide-borde rounded-lg border border-borde">
            {c.lineas.map((l, i) => (
              <li key={i} className="flex justify-between gap-3 px-3 py-2">
                <div>
                  <div>{l.producto}</div>
                  <div className="text-xs text-tinta-suave">{Number(l.cantidad)} {l.unidad} × {simbolo(c.moneda)} {Number(l.costoUnitario).toFixed(4)} sin IGV · {l.afectacionDescripcion}</div>
                </div>
                <div className="tabular-nums">{l.total}</div>
              </li>
            ))}
          </ul>
          <dl className="grid grid-cols-[1fr_auto] gap-y-1 tabular-nums">
            <dt className="text-tinta-suave">Valor de compra</dt><dd className="text-right">{simbolo(c.moneda)} {c.subtotal}</dd>
            <dt className="text-tinta-suave">IGV</dt><dd className="text-right">{simbolo(c.moneda)} {c.igv}</dd>
            <dt className="font-semibold">Total</dt><dd className="text-right font-semibold">{simbolo(c.moneda)} {c.total}</dd>
          </dl>
          {c.observaciones && <p className="text-xs text-tinta-suave">{c.observaciones}</p>}
          {puedeAnular && c.estado === 'REGISTRADA' && (
            <div className="flex flex-col gap-2 border-t border-borde pt-3">
              <Campo etiqueta="Anular la compra" ayuda="La mercadería sale del stock como devolución al proveedor. Si ya se consumió, no se puede anular.">
                <Entrada placeholder="Motivo (mín. 5 letras)" maxLength={250} value={motivo} onChange={(e) => setMotivo(e.target.value)} />
              </Campo>
              {anular.error && <Aviso>{anular.error.message}</Aviso>}
              <Button variante="peligro" disabled={motivo.trim().length < 5 || anular.isPending} onClick={() => anular.mutate()}>Anular compra</Button>
            </div>
          )}
        </div>
      )}
    </PanelLateral>
  );
}

function ListaCompras({ puedeAnular, abrir, onAbrir }: { puedeAnular: boolean; abrir: number | null; onAbrir: (id: number | null) => void }) {
  const [rango, setRango] = useState({ desde: sumarDias(hoyLima(), -30), hasta: hoyLima() });
  const [estado, setEstado] = useState('');
  const lista = useQuery({
    queryKey: ['compras', rango, estado],
    queryFn: () => api<{ compras: FilaCompra[]; totales: { documentos: number; subtotal: string; igv: string; total: string } }>(`/compras?desde=${rango.desde}&hasta=${rango.hasta}${estado ? `&estado=${estado}` : ''}`),
  });
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-end gap-2">
        <Campo etiqueta="Desde"><Entrada type="date" value={rango.desde} onChange={(e) => setRango({ ...rango, desde: e.target.value })} /></Campo>
        <Campo etiqueta="Hasta"><Entrada type="date" value={rango.hasta} onChange={(e) => setRango({ ...rango, hasta: e.target.value })} /></Campo>
        <Campo etiqueta="Estado">
          <Selector value={estado} onChange={(e) => setEstado(e.target.value)}>
            <option value="">Todas</option>
            <option value="REGISTRADA">Registradas</option>
            <option value="ANULADA">Anuladas</option>
          </Selector>
        </Campo>
        {lista.data && (
          <div className="ml-auto text-right text-sm">
            <div className="text-xs text-tinta-suave">{lista.data.totales.documentos} compras vigentes · IGV {soles(lista.data.totales.igv)}</div>
            <div className="font-semibold">{soles(lista.data.totales.total)}</div>
          </div>
        )}
      </div>
      {lista.error && <Aviso>{lista.error.message}</Aviso>}
      <Card className="overflow-x-auto">
        <table className="w-full min-w-[720px] text-sm">
          <thead className="text-left text-xs text-tinta-suave">
            <tr><th className="px-4 py-2">Fecha</th><th className="px-4 py-2">Documento</th><th className="px-4 py-2">Proveedor</th><th className="px-4 py-2 text-right">IGV</th><th className="px-4 py-2 text-right">Total</th><th className="px-4 py-2">Estado</th></tr>
          </thead>
          <tbody>
            {lista.data?.compras.map((c) => (
              <tr key={c.id} className="cursor-pointer border-t border-borde hover:bg-fondo" onClick={() => onAbrir(c.id)}>
                <td className="px-4 py-2 tabular-nums">{fechaCorta(c.fecha)}</td>
                <td className="px-4 py-2"><span className="text-xs text-tinta-suave">{c.tipoDescripcion}</span> <span className="font-mono">{c.documento}</span></td>
                <td className="px-4 py-2">{c.proveedor} <span className="text-xs text-tinta-suave">{c.proveedorDocumento}</span></td>
                <td className="px-4 py-2 text-right tabular-nums">{simbolo(c.moneda)} {c.igv}</td>
                <td className="px-4 py-2 text-right font-medium tabular-nums">{simbolo(c.moneda)} {c.total}</td>
                <td className="px-4 py-2"><Pildora className={c.estado === 'ANULADA' ? 'bg-ocupada/10 text-ocupada' : 'bg-desocupada/10 text-desocupada'}>{c.estado === 'ANULADA' ? 'Anulada' : 'Registrada'}</Pildora></td>
              </tr>
            ))}
            {lista.data?.compras.length === 0 && <tr><td colSpan={6} className="px-4 py-6 text-center text-tinta-suave">No hay compras en ese rango.</td></tr>}
          </tbody>
        </table>
      </Card>
      {abrir !== null && <DetalleCompraPanel id={abrir} puedeAnular={puedeAnular} onCerrar={() => onAbrir(null)} />}
    </div>
  );
}

type Vista = 'compras' | 'registrar' | 'proveedores';

/** Compras a proveedores (S-11, RF-COM-01 a 03 y 08): el registro alimenta el kardex y el registro de compras. */
export function ComprasPage() {
  const { data: sesion } = useSesion();
  const registra = puede(sesion, 'compra.registrar');
  const [vista, setVista] = useState<Vista>(registra ? 'registrar' : 'compras');
  const [abrir, setAbrir] = useState<number | null>(null);
  const [aviso, setAviso] = useState('');
  const opciones: Array<{ id: Vista; texto: string }> = [
    ...(registra ? [{ id: 'registrar' as const, texto: 'Registrar compra' }] : []),
    { id: 'compras', texto: 'Compras registradas' },
    { id: 'proveedores', texto: 'Proveedores' },
  ];
  return (
    <div className="flex max-w-6xl flex-col gap-5">
      <header>
        <div className="text-xs text-tinta-suave">Almacén / Compras</div>
        <h1 className="text-2xl font-bold">Compras</h1>
        <p className="mt-1 text-sm text-tinta-suave">Registra las facturas y boletas de tus proveedores. Lo comprado entra al stock de esta sucursal y actualiza el costo promedio. Un mismo documento del mismo proveedor no se registra dos veces.</p>
      </header>
      {aviso && <Aviso tipo="ok">{aviso}</Aviso>}
      <Pestanas opciones={opciones} valor={vista} onCambio={(v) => { setVista(v); setAviso(''); }} />
      {vista === 'registrar' && <RegistrarCompra onRegistrada={(c) => { setAviso(`${c.tipoDescripcion} ${c.documento} registrada por ${simbolo(c.moneda)} ${c.total}.`); setVista('compras'); setAbrir(c.id); }} />}
      {vista === 'compras' && <ListaCompras puedeAnular={puede(sesion, 'inventario.gestionar')} abrir={abrir} onAbrir={setAbrir} />}
      {vista === 'proveedores' && <Proveedores editable={registra} />}
    </div>
  );
}
