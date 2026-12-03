import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import clsx from 'clsx';
import { api } from '../lib/api';
import { soles } from '../features/hospedaje/formato';
import { hoyLima, sumarDias } from '../features/reservas/fechas';
import { CONCEPTOS } from '../features/compras/calculo';
import { puede, useSesion } from '../features/auth/sesion';
import { Card } from '../components/ui/Card';
import { Button } from '../components/ui/Button';
import { Aviso, Campo, Entrada, PanelLateral, Pildora, Selector } from '../components/ui/form';

interface FilaStock { id: number; codigo: string; nombre: string; categoria: string; unidad: string; unidadDescripcion: string; controlaStock: boolean; activo: boolean; stock: string; stockMinimo: string; costoPromedio: string; valorizado: string; bajoMinimo: boolean }
interface Kardex {
  producto: { id: number; codigo: string; nombre: string; unidad: string };
  desde: string; hasta: string; saldoInicial: string; saldoFinal: string;
  movimientos: Array<{ id: number; fecha: string; concepto: string; descripcion: string; ingreso: string | null; salida: string | null; saldo: string; costoUnitario: string; usuario: string; documento: string | null; observacion: string | null }>;
}
const json = (method: string, cuerpo: unknown) => ({ method, body: JSON.stringify(cuerpo) });
const cant = (s: string) => Number(s).toLocaleString('es-PE', { maximumFractionDigits: 3 });
const fechaHora = (iso: string) => new Date(iso).toLocaleString('es-PE', { timeZone: 'America/Lima', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });

const AJUSTES = [
  { id: 'AJUSTE_POSITIVO', texto: 'Ajuste positivo (sobrante en el conteo)' },
  { id: 'AJUSTE_NEGATIVO', texto: 'Ajuste negativo (faltante en el conteo)' },
  { id: 'MERMA', texto: 'Merma (roto, vencido, malogrado)' },
  { id: 'CONSUMO_INTERNO', texto: 'Consumo interno (limpieza, habitaciones)' },
] as const;

function PanelKardex({ p, gestiona, onCerrar }: { p: FilaStock; gestiona: boolean; onCerrar: () => void }) {
  const qc = useQueryClient();
  const { data: sesion } = useSesion();
  const [rango, setRango] = useState({ desde: sumarDias(hoyLima(), -30), hasta: hoyLima() });
  const [accion, setAccion] = useState<'ajuste' | 'transferencia' | null>(null);
  const [aj, setAj] = useState({ concepto: 'CONSUMO_INTERNO', cantidad: '', observacion: '' });
  const [tr, setTr] = useState({ destino: '', cantidad: '', observacion: '' });
  const [aviso, setAviso] = useState('');
  const k = useQuery({ queryKey: ['inventario', 'kardex', p.id, rango], queryFn: () => api<Kardex>(`/inventario/kardex/${p.id}?desde=${rango.desde}&hasta=${rango.hasta}`) });
  const sucursales = useQuery({ queryKey: ['sucursales'], queryFn: () => api<Array<{ id: number; nombre: string }>>('/organizacion/sucursales') });
  const destinos = (sucursales.data ?? []).filter((s) => s.id !== sesion?.sucursalId);
  const listo = () => { qc.invalidateQueries({ queryKey: ['inventario'] }); setAccion(null); };
  const ajustar = useMutation({
    mutationFn: () => api<{ stock: string }>('/inventario/ajustes', json('POST', { productoId: p.id, concepto: aj.concepto, cantidad: Number(aj.cantidad), observacion: aj.observacion })),
    onSuccess: (r) => { setAviso(`${CONCEPTOS[aj.concepto]} registrado. Stock: ${cant(r.stock)} ${p.unidad}.`); setAj({ ...aj, cantidad: '', observacion: '' }); listo(); },
  });
  const transferir = useMutation({
    mutationFn: () => api<{ stock: string }>('/inventario/transferencias', json('POST', { productoId: p.id, sucursalDestinoId: Number(tr.destino || destinos[0]?.id), cantidad: Number(tr.cantidad), observacion: tr.observacion || null })),
    onSuccess: (r) => { setAviso(`Transferencia registrada. Quedan ${cant(r.stock)} ${p.unidad} aquí.`); setTr({ destino: '', cantidad: '', observacion: '' }); listo(); },
  });

  return (
    <PanelLateral titulo={`Kardex · ${p.nombre}`} abierto onCerrar={onCerrar}>
      <div className="flex flex-col gap-4 text-sm">
        <div className="grid grid-cols-3 gap-2 text-center">
          <div className="rounded-lg bg-fondo p-2"><div className="text-xs text-tinta-suave">Stock</div><div className={clsx('font-semibold tabular-nums', p.bajoMinimo && 'text-ocupada')}>{cant(p.stock)} {p.unidad}</div></div>
          <div className="rounded-lg bg-fondo p-2"><div className="text-xs text-tinta-suave">Mínimo</div><div className="font-semibold tabular-nums">{cant(p.stockMinimo)}</div></div>
          <div className="rounded-lg bg-fondo p-2"><div className="text-xs text-tinta-suave">Costo prom.</div><div className="font-semibold tabular-nums">{Number(p.costoPromedio).toFixed(2)}</div></div>
        </div>
        {aviso && <Aviso tipo="ok">{aviso}</Aviso>}
        {gestiona && p.controlaStock && (
          <div className="flex gap-2">
            <Button className="flex-1" variante={accion === 'ajuste' ? 'primario' : 'secundario'} onClick={() => setAccion(accion === 'ajuste' ? null : 'ajuste')}>Ajuste o merma</Button>
            {destinos.length > 0 && <Button className="flex-1" variante={accion === 'transferencia' ? 'primario' : 'secundario'} onClick={() => setAccion(accion === 'transferencia' ? null : 'transferencia')}>Transferir</Button>}
          </div>
        )}
        {accion === 'ajuste' && (
          <Card className="flex flex-col gap-2 p-3">
            <Campo etiqueta="Tipo">
              <Selector value={aj.concepto} onChange={(e) => setAj({ ...aj, concepto: e.target.value })}>
                {AJUSTES.map((a) => <option key={a.id} value={a.id}>{a.texto}</option>)}
              </Selector>
            </Campo>
            <Campo etiqueta={`Cantidad (${p.unidad})`}><Entrada type="number" min={0.001} step="any" value={aj.cantidad} onChange={(e) => setAj({ ...aj, cantidad: e.target.value })} /></Campo>
            <Campo etiqueta="Motivo" ayuda="Queda en el kardex y en la auditoría"><Entrada maxLength={200} value={aj.observacion} onChange={(e) => setAj({ ...aj, observacion: e.target.value })} /></Campo>
            {ajustar.error && <Aviso>{ajustar.error.message}</Aviso>}
            <Button variante="primario" disabled={!(Number(aj.cantidad) > 0) || aj.observacion.trim().length < 5 || ajustar.isPending} onClick={() => ajustar.mutate()}>Registrar</Button>
          </Card>
        )}
        {accion === 'transferencia' && (
          <Card className="flex flex-col gap-2 p-3">
            <Campo etiqueta="Sucursal de destino">
              <Selector value={tr.destino || String(destinos[0]?.id ?? '')} onChange={(e) => setTr({ ...tr, destino: e.target.value })}>
                {destinos.map((s) => <option key={s.id} value={s.id}>{s.nombre}</option>)}
              </Selector>
            </Campo>
            <Campo etiqueta={`Cantidad (${p.unidad})`}><Entrada type="number" min={0.001} step="any" value={tr.cantidad} onChange={(e) => setTr({ ...tr, cantidad: e.target.value })} /></Campo>
            <Campo etiqueta="Observación"><Entrada maxLength={150} placeholder="Opcional" value={tr.observacion} onChange={(e) => setTr({ ...tr, observacion: e.target.value })} /></Campo>
            {transferir.error && <Aviso>{transferir.error.message}</Aviso>}
            <Button variante="primario" disabled={!(Number(tr.cantidad) > 0) || transferir.isPending} onClick={() => transferir.mutate()}>Transferir</Button>
          </Card>
        )}
        <div className="grid grid-cols-2 gap-2">
          <Campo etiqueta="Desde"><Entrada type="date" value={rango.desde} onChange={(e) => setRango({ ...rango, desde: e.target.value })} /></Campo>
          <Campo etiqueta="Hasta"><Entrada type="date" value={rango.hasta} onChange={(e) => setRango({ ...rango, hasta: e.target.value })} /></Campo>
        </div>
        {k.error && <Aviso>{k.error.message}</Aviso>}
        {k.data && (
          <ol className="flex flex-col divide-y divide-borde rounded-lg border border-borde">
            <li className="flex justify-between bg-fondo px-3 py-2 text-xs text-tinta-suave"><span>Saldo inicial</span><span className="tabular-nums">{cant(k.data.saldoInicial)}</span></li>
            {k.data.movimientos.map((m) => (
              <li key={m.id} className="grid grid-cols-[1fr_auto] gap-x-3 px-3 py-2">
                <div>
                  <div className="font-medium">{CONCEPTOS[m.concepto] ?? m.descripcion}</div>
                  <div className="text-xs text-tinta-suave">{fechaHora(m.fecha)} · {m.usuario}{m.documento ? ` · ${m.documento}` : ''}</div>
                  {m.observacion && !m.documento && <div className="text-xs text-tinta-suave">{m.observacion}</div>}
                </div>
                <div className="text-right tabular-nums">
                  <div className={m.ingreso ? 'text-desocupada' : 'text-ocupada'}>{m.ingreso ? `+${cant(m.ingreso)}` : `−${cant(m.salida!)}`}</div>
                  <div className="text-xs text-tinta-suave">saldo {cant(m.saldo)}</div>
                </div>
              </li>
            ))}
            {k.data.movimientos.length === 0 && <li className="px-3 py-4 text-center text-xs text-tinta-suave">Sin movimientos en el rango.</li>}
            <li className="flex justify-between bg-fondo px-3 py-2 text-xs font-semibold"><span>Saldo final</span><span className="tabular-nums">{cant(k.data.saldoFinal)} {k.data.producto.unidad}</span></li>
          </ol>
        )}
      </div>
    </PanelLateral>
  );
}

/** Stock por sucursal, alertas de mínimo y kardex (S-11, RF-COM-04 a 07). */
export function InventarioPage() {
  const { data: sesion } = useSesion();
  const [q, setQ] = useState('');
  const [soloAlertas, setSoloAlertas] = useState(false);
  const [abierto, setAbierto] = useState<number | null>(null);
  const stock = useQuery({
    queryKey: ['inventario', 'stock', q, soloAlertas],
    queryFn: () => api<{ productos: FilaStock[]; alertas: number; valorizado: string }>(`/inventario/stock?bajoMinimo=${soloAlertas ? 1 : 0}${q.trim() ? `&q=${encodeURIComponent(q.trim())}` : ''}`),
  });
  const filas = stock.data?.productos ?? [];
  const elegido = filas.find((p) => p.id === abierto);
  const categorias = [...new Set(filas.map((p) => p.categoria))];

  return (
    <div className="flex max-w-6xl flex-col gap-5">
      <header>
        <div className="text-xs text-tinta-suave">Almacén / Inventario</div>
        <h1 className="text-2xl font-bold">Inventario</h1>
        <p className="mt-1 text-sm text-tinta-suave">Stock de esta sucursal. Las compras suman, lo vendido en la tiendita y lo cargado a las habitaciones resta. Abre un producto para ver su kardex, registrar una merma o un ajuste de conteo, o transferirlo a otra sucursal.</p>
      </header>
      <div className="flex flex-wrap items-end gap-3">
        <Campo etiqueta="Buscar" className="w-72"><Entrada placeholder="Nombre o código" value={q} onChange={(e) => setQ(e.target.value)} /></Campo>
        <label className="flex items-center gap-2 pb-2 text-sm"><input type="checkbox" checked={soloAlertas} onChange={(e) => setSoloAlertas(e.target.checked)} /> Solo bajo el mínimo</label>
        {stock.data && (
          <div className="ml-auto flex gap-6 text-right text-sm">
            <div><div className="text-xs text-tinta-suave">Bajo el mínimo</div><div className={clsx('text-lg font-semibold', stock.data.alertas > 0 && 'text-ocupada')}>{stock.data.alertas}</div></div>
            <div><div className="text-xs text-tinta-suave">Valorizado (costo promedio)</div><div className="text-lg font-semibold">{soles(stock.data.valorizado)}</div></div>
          </div>
        )}
      </div>
      {stock.error && <Aviso>{stock.error.message}</Aviso>}
      {stock.data && stock.data.alertas > 0 && !soloAlertas && <Aviso tipo="info">{stock.data.alertas} {stock.data.alertas === 1 ? 'producto está' : 'productos están'} en o por debajo de su stock mínimo: toca reponer.</Aviso>}
      {categorias.map((cat) => (
        <section key={cat} className="flex flex-col gap-2">
          <h2 className="text-sm font-bold tracking-widest uppercase">{cat}</h2>
          <Card className="overflow-x-auto">
            <table className="w-full min-w-[640px] table-fixed text-sm">
              <thead className="text-left text-xs text-tinta-suave">
                <tr><th className="px-4 py-2">Producto</th><th className="w-32 px-4 py-2 text-right">Stock</th><th className="w-24 px-4 py-2 text-right">Mínimo</th><th className="w-28 px-4 py-2 text-right">Costo prom.</th><th className="w-28 px-4 py-2 text-right">Valorizado</th><th className="w-32 px-4 py-2" /></tr>
              </thead>
              <tbody>
                {filas.filter((p) => p.categoria === cat).map((p) => (
                  <tr key={p.id} className={clsx('cursor-pointer border-t border-borde hover:bg-fondo', !p.activo && 'text-tinta-suave')} onClick={() => setAbierto(p.id)}>
                    <td className="px-4 py-2">{p.nombre} <span className="font-mono text-xs text-tinta-suave">{p.codigo}</span></td>
                    <td className={clsx('px-4 py-2 text-right font-medium tabular-nums', p.bajoMinimo && 'text-ocupada')}>{p.controlaStock ? `${cant(p.stock)} ${p.unidad}` : '—'}</td>
                    <td className="px-4 py-2 text-right tabular-nums">{p.controlaStock ? cant(p.stockMinimo) : '—'}</td>
                    <td className="px-4 py-2 text-right tabular-nums">{Number(p.costoPromedio).toFixed(2)}</td>
                    <td className="px-4 py-2 text-right tabular-nums">{p.controlaStock ? p.valorizado : '—'}</td>
                    <td className="px-4 py-2 text-right">
                      {!p.controlaStock ? <Pildora className="bg-fondo text-tinta-suave">Sin control</Pildora> : p.bajoMinimo ? <Pildora className="bg-ocupada/10 text-ocupada">Reponer</Pildora> : null}
                      {!p.activo && <Pildora className="ml-1 bg-fondo text-tinta-suave">Inactivo</Pildora>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
        </section>
      ))}
      {stock.data && filas.length === 0 && <Card className="p-6 text-center text-sm text-tinta-suave">{soloAlertas ? 'Ningún producto está bajo su mínimo.' : 'No hay productos que coincidan.'}</Card>}
      {elegido && <PanelKardex key={elegido.id} p={elegido} gestiona={puede(sesion, 'inventario.gestionar')} onCerrar={() => setAbierto(null)} />}
    </div>
  );
}
