import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api';
import { soles } from '../hospedaje/formato';
import { Button } from '../../components/ui/Button';
import { Aviso, Campo, Entrada, Selector } from '../../components/ui/form';

type TipoNota = 'NOTA_CREDITO' | 'NOTA_DEBITO';
interface Opciones {
  comprobante: { id: number; tipo: string; numero: string; total: string; descuento: boolean };
  saldo: string;
  lineas: Array<{ item: number; descripcion: string; cantidad: number; precio: string; total: string; queda: number }>;
  motivos: Array<{ tipo: TipoNota; codigo: string; descripcion: string; forma: 'TOTAL' | 'ITEMS' | 'MONTO' }>;
  series: Record<TipoNota, Array<{ id: number; serie: string; siguiente: string }>>;
}

/**
 * Nota de crédito o débito sobre una factura o boleta (RF-FAC-12, RF-FAC-15). El motivo define la forma: anulación o
 * devolución total, devolución o descuento por ítem, o un monto (descuento, disminución, intereses, penalidad).
 */
export function PanelNota({ comprobanteId, onEmitida }: { comprobanteId: number; onEmitida: (id: number) => void }) {
  const qc = useQueryClient();
  const [abierto, setAbierto] = useState(false);
  const [tipo, setTipo] = useState<TipoNota>('NOTA_CREDITO');
  const [motivo, setMotivo] = useState('');
  const [sustento, setSustento] = useState('');
  const [monto, setMonto] = useState('');
  const [items, setItems] = useState<Record<number, string>>({});
  const o = useQuery({ queryKey: ['comprobantes', comprobanteId, 'notas'], queryFn: () => api<Opciones>(`/comprobantes/${comprobanteId}/notas/opciones`), enabled: abierto, retry: false });
  const motivos = o.data?.motivos.filter((m) => m.tipo === tipo) ?? [];
  const elegido = motivos.find((m) => m.codigo === motivo) ?? motivos[0];
  const serie = o.data?.series[tipo][0];
  const pedidos = Object.entries(items).filter(([, c]) => Number(c) > 0).map(([item, c]) => ({ item: Number(item), cantidad: Number(c) }));
  const estimado = !elegido ? 0
    : elegido.forma === 'TOTAL' ? Number(o.data!.saldo)
    : elegido.forma === 'MONTO' ? Number(monto) || 0
    : pedidos.reduce((s, p) => s + Number(o.data!.lineas.find((l) => l.item === p.item)!.precio) * p.cantidad, 0);
  const listo = !!elegido && !!serie && sustento.trim().length >= 5 && estimado > 0 && (elegido.forma !== 'ITEMS' || pedidos.length > 0);

  const emitir = useMutation({
    mutationFn: () => api<{ id: number; numero: string; total: string }>(`/comprobantes/${comprobanteId}/notas`, {
      method: 'POST',
      body: JSON.stringify({ tipo, motivo: elegido!.codigo, sustento, serieId: serie?.id, ...(elegido!.forma === 'ITEMS' ? { items: pedidos } : {}), ...(elegido!.forma === 'MONTO' ? { monto: Number(monto) } : {}) }),
    }),
    onSuccess: (n) => {
      qc.invalidateQueries({ queryKey: ['comprobantes'] });
      qc.invalidateQueries({ queryKey: ['inventario'] });
      setAbierto(false); setSustento(''); setMonto(''); setItems({}); setMotivo('');
      onEmitida(n.id);
    },
  });

  if (!abierto) return <Button variante="secundario" onClick={() => setAbierto(true)}>Emitir nota de crédito o débito</Button>;
  if (o.error) return <Aviso>{o.error.message}</Aviso>;
  if (!o.data) return <p className="text-sm text-tinta-suave">Cargando…</p>;
  const d = o.data;

  return (
    <div className="flex flex-col gap-3 rounded-lg border border-borde p-3 text-sm">
      <div className="flex items-baseline justify-between gap-2">
        <h3 className="font-semibold">Nota sobre {d.comprobante.numero}</h3>
        <button className="text-xs text-tinta-suave hover:text-tinta" onClick={() => setAbierto(false)}>Cancelar</button>
      </div>
      <p className="text-xs text-tinta-suave">Queda por acreditar {soles(d.saldo)} de {soles(d.comprobante.total)}.</p>
      <div className="grid grid-cols-2 gap-2">
        <Campo etiqueta="Tipo">
          <Selector value={tipo} onChange={(e) => { setTipo(e.target.value as TipoNota); setMotivo(''); }}>
            <option value="NOTA_CREDITO">Nota de crédito</option>
            <option value="NOTA_DEBITO">Nota de débito</option>
          </Selector>
        </Campo>
        <Campo etiqueta="Serie">
          <Entrada disabled value={serie ? serie.siguiente : 'Sin serie'} />
        </Campo>
      </div>
      {!serie && <Aviso>No hay una serie de {tipo === 'NOTA_CREDITO' ? 'nota de crédito' : 'nota de débito'} que empiece con {d.comprobante.tipo === 'FACTURA' ? 'F' : 'B'}: créala en «Series de comprobantes».</Aviso>}
      <Campo etiqueta="Motivo (catálogo SUNAT)">
        <Selector value={elegido?.codigo ?? ''} onChange={(e) => setMotivo(e.target.value)}>
          {motivos.map((m) => <option key={m.codigo} value={m.codigo}>{m.codigo} · {m.descripcion}</option>)}
        </Selector>
      </Campo>
      {elegido?.forma === 'TOTAL' && <p className="text-xs text-tinta-suave">Acredita el comprobante completo ({soles(d.saldo)}). Solo procede si no tiene otras notas de crédito.</p>}
      {elegido?.forma === 'ITEMS' && (
        <ul className="flex flex-col divide-y divide-borde rounded-lg border border-borde">
          {d.lineas.map((l) => (
            <li key={l.item} className="flex items-center justify-between gap-2 px-3 py-2">
              <div className="min-w-0">
                <div className="truncate">{l.descripcion}</div>
                <div className="text-xs text-tinta-suave">{soles(l.precio)} c/u · quedan {l.queda} de {l.cantidad}</div>
              </div>
              <span className="w-20 flex-none">
                <Entrada aria-label={`Cantidad de ${l.descripcion}`} type="number" min={0} max={l.queda} step="any" disabled={l.queda <= 0} value={items[l.item] ?? ''} placeholder="0" className="text-right"
                  onChange={(e) => setItems({ ...items, [l.item]: e.target.value })} />
              </span>
            </li>
          ))}
        </ul>
      )}
      {elegido?.forma === 'MONTO' && (
        <Campo etiqueta="Monto con IGV (S/)" ayuda={tipo === 'NOTA_CREDITO' ? `Hasta ${soles(d.saldo)}` : undefined}>
          <Entrada type="number" min={0.01} step="0.01" value={monto} onChange={(e) => setMonto(e.target.value)} />
        </Campo>
      )}
      <Campo etiqueta="Sustento" ayuda="Se imprime en la nota y queda en la auditoría">
        <Entrada maxLength={250} value={sustento} onChange={(e) => setSustento(e.target.value)} placeholder="Ej. El huésped devolvió dos botellas cerradas" />
      </Campo>
      {tipo === 'NOTA_CREDITO' && <p className="text-xs text-tinta-suave">Si devuelves dinero, regístralo como egreso en la caja. En una devolución, los productos con control de stock vuelven al almacén.</p>}
      {emitir.error && <Aviso>{emitir.error.message}</Aviso>}
      <Button variante="primario" disabled={!listo || emitir.isPending} onClick={() => emitir.mutate()}>
        Emitir {tipo === 'NOTA_CREDITO' ? 'nota de crédito' : 'nota de débito'}{estimado > 0 ? ` por ${soles(estimado)}` : ''}
      </Button>
    </div>
  );
}
