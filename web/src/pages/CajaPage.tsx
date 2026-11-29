import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import clsx from 'clsx';
import { api, type EstadoCaja, type SesionCaja } from '../lib/api';
import { puede, useSesion } from '../features/auth/sesion';
import { soles } from '../features/hospedaje/formato';
import { horaCorta, horaLima } from '../features/reservas/fechas';
import { VistaComprobante } from '../features/estancias/VistaComprobante';
import { Card } from '../components/ui/Card';
import { Button } from '../components/ui/Button';
import { Aviso, Campo, Entrada, PanelLateral, Pestanas, Pildora, Selector } from '../components/ui/form';
import { Diferencia, TurnosAnteriores, VistaLiquidacion } from '../features/caja/TurnosAnteriores';

const json = (cuerpo: unknown) => ({ method: 'POST', body: JSON.stringify(cuerpo) });
interface FilaComprobante { id: number; tipo: string; numero: string; cliente: string; total: string; estadoSunat: string; hora: string }

/** Caja de recepción: apertura, cobros del turno, gastos y cierre con arqueo (spec S-07 §5). */
export function CajaPage() {
  const qc = useQueryClient();
  const { data: sesion } = useSesion();
  const caja = useQuery({ queryKey: ['caja'], queryFn: () => api<EstadoCaja>('/caja'), refetchInterval: 30_000 });
  const comprobantes = useQuery({ queryKey: ['comprobantes', 'hoy'], queryFn: () => api<FilaComprobante[]>('/comprobantes') });
  const [monto, setMonto] = useState('100');
  const [cajaId, setCajaId] = useState('');
  const [mov, setMov] = useState({ concepto: 'GASTO', monto: '', descripcion: '' });
  const [contado, setContado] = useState('');
  const [cierre, setCierre] = useState<SesionCaja | null>(null);
  const [verComp, setVerComp] = useState<number | null>(null);
  const [pestana, setPestana] = useState<'actual' | 'anteriores'>('actual');
  /** Lo que el cajero declara de cada método que no es efectivo (vouchers, Yape, Culqi), por id de método. */
  const [declarados, setDeclarados] = useState<Record<number, string>>({});
  const [verLiq, setVerLiq] = useState(false);
  const refrescar = () => { qc.invalidateQueries({ queryKey: ['caja'] }); qc.invalidateQueries({ queryKey: ['comprobantes'] }); };

  const abrir = useMutation({ mutationFn: () => api('/caja/abrir', json({ monto: Number(monto), ...(cajaId && { cajaId: Number(cajaId) }) })), onSuccess: () => { setCierre(null); refrescar(); } });
  const movimiento = useMutation({ mutationFn: () => api('/caja/movimientos', json({ ...mov, monto: Number(mov.monto) })), onSuccess: () => { setMov({ concepto: 'GASTO', monto: '', descripcion: '' }); refrescar(); } });
  const cerrar = useMutation({
    mutationFn: () => api<SesionCaja>('/caja/cerrar', json({
      montoDeclarado: Number(contado),
      declarados: Object.entries(declarados).filter(([, v]) => v !== '').map(([id, v]) => ({ metodoPagoId: Number(id), monto: Number(v) })),
    })),
    onSuccess: (r) => { setCierre(r); setContado(''); setDeclarados({}); setVerLiq(false); refrescar(); },
  });

  const s = caja.data?.sesion;
  const diferencia = contado !== '' && s ? Number(contado) - Number(s.efectivoEsperado) : null;
  const otrosMetodos = s?.porMetodo.filter((m) => !m.efectivo) ?? [];
  const verAnteriores = puede(sesion, 'reporte.ver') || puede(sesion, 'caja.cerrar');

  return (
    <div className="flex flex-col gap-6">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="text-xs text-tinta-suave">Hotel / Caja</div>
          <h1 className="text-2xl font-bold">Caja de recepción</h1>
        </div>
        {s && <Pildora className="bg-desocupada/10 text-desocupada">Abierta por {s.usuario} · {horaLima(s.apertura)}</Pildora>}
      </header>
      {caja.error && <Aviso>{caja.error.message}</Aviso>}
      {verAnteriores && (
        <div className="no-imprimir">
          <Pestanas opciones={[{ id: 'actual', texto: 'Turno actual' }, { id: 'anteriores', texto: 'Turnos anteriores' }]} valor={pestana} onCambio={setPestana} />
        </div>
      )}
      {pestana === 'anteriores' ? <TurnosAnteriores /> : (<>

      {cierre && (
        <Card className={clsx('flex flex-col gap-2 p-5', Number(cierre.diferencia) === 0 ? 'border-desocupada/40' : 'border-limpieza/50')}>
          <h2 className="text-lg font-semibold">Caja cerrada</h2>
          <div className="grid grid-cols-3 gap-3 text-sm">
            <div><div className="text-xs text-tinta-suave">Efectivo esperado</div><b className="text-lg tabular-nums">{soles(cierre.esperado!)}</b></div>
            <div><div className="text-xs text-tinta-suave">Contado</div><b className="text-lg tabular-nums">{soles(cierre.declarado!)}</b></div>
            <div><div className="text-xs text-tinta-suave">{Number(cierre.diferencia) < 0 ? 'Faltante' : Number(cierre.diferencia) > 0 ? 'Sobrante' : 'Diferencia'}</div><b className={clsx('text-lg tabular-nums', Number(cierre.diferencia) < 0 ? 'text-ocupada' : Number(cierre.diferencia) > 0 ? 'text-limpieza' : 'text-desocupada')}>{soles(Math.abs(Number(cierre.diferencia)))}</b></div>
          </div>
          {!verLiq && <Button className="self-start" onClick={() => setVerLiq(true)}>Ver liquidación del turno</Button>}
        </Card>
      )}
      {cierre && verLiq && <VistaLiquidacion id={cierre.id} onCerrar={() => setVerLiq(false)} />}

      {!s ? (
        <Card className="flex max-w-md flex-col gap-4 p-5">
          <h2 className="text-lg font-semibold">La caja está cerrada</h2>
          <p className="text-sm text-tinta-suave">Ábrela al empezar el turno con el efectivo que hay en el cajón (sencillo para dar vuelto). Sin caja abierta no se pueden cobrar check-outs ni adelantos.</p>
          {puede(sesion, 'caja.abrir') ? (
            <>
              {(caja.data?.cajas.length ?? 0) > 1 && (
                <Campo etiqueta="Caja">
                  <Selector value={cajaId || String(caja.data!.cajas[0].id)} onChange={(e) => setCajaId(e.target.value)}>
                    {caja.data!.cajas.map((c) => <option key={c.id} value={c.id}>{c.nombre}</option>)}
                  </Selector>
                </Campo>
              )}
              <Campo etiqueta="Efectivo inicial (S/)"><Entrada type="number" min={0} step="0.10" value={monto} onChange={(e) => setMonto(e.target.value)} /></Campo>
              {abrir.error && <Aviso>{abrir.error.message}</Aviso>}
              <Button variante="primario" disabled={monto === '' || abrir.isPending} onClick={() => abrir.mutate()}>Abrir caja con {soles(Number(monto || 0))}</Button>
            </>
          ) : (
            <Aviso tipo="info">Tu rol no abre caja.</Aviso>
          )}
          {caja.data?.ultimoCierre && !cierre && (
            <p className="text-xs text-tinta-suave">Último cierre: {horaLima(caja.data.ultimoCierre.cierre)} por {caja.data.ultimoCierre.usuario} · diferencia {soles(caja.data.ultimoCierre.diferencia)}</p>
          )}
        </Card>
      ) : (
        <div className="grid gap-6 xl:grid-cols-[1fr_340px]">
          <div className="flex min-w-0 flex-col gap-4">
            <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
              <Card className="p-4"><div className="text-2xl font-bold tabular-nums">{soles(s.efectivoEsperado)}</div><div className="text-xs text-tinta-suave">Efectivo que debe haber</div></Card>
              {s.porMetodo.filter((m) => !m.efectivo).map((m) => (
                <Card key={m.codigo} className="p-4"><div className="text-2xl font-bold tabular-nums">{soles(Number(m.ingresos) - Number(m.egresos))}</div><div className="text-xs text-tinta-suave">{m.metodo}</div></Card>
              ))}
              <Card className="p-4"><div className="text-2xl font-bold tabular-nums">{comprobantes.data?.length ?? 0}</div><div className="text-xs text-tinta-suave">Comprobantes de hoy</div></Card>
            </div>
            <Card className="overflow-x-auto">
              <table className="w-full min-w-[640px] text-sm">
                <thead className="bg-fondo text-left text-xs tracking-wide text-tinta-suave uppercase">
                  <tr><th className="px-4 py-2">Hora</th><th className="px-4 py-2">Concepto</th><th className="px-4 py-2">Detalle</th><th className="px-4 py-2">Método</th><th className="px-4 py-2 text-right">Monto</th></tr>
                </thead>
                <tbody>
                  <tr className="border-t border-borde text-tinta-suave"><td className="px-4 py-2 tabular-nums">{horaCorta(s.apertura)}</td><td className="px-4 py-2">Apertura</td><td className="px-4 py-2">{s.caja.nombre}</td><td className="px-4 py-2">Efectivo</td><td className="px-4 py-2 text-right tabular-nums">{soles(s.montoApertura)}</td></tr>
                  {[...s.movimientos].reverse().map((m) => (
                    <tr key={m.id} className="border-t border-borde">
                      <td className="px-4 py-2 tabular-nums">{horaCorta(m.fecha)}</td>
                      <td className="px-4 py-2">{m.concepto}</td>
                      <td className="px-4 py-2 text-tinta-suave">{m.descripcion}</td>
                      <td className="px-4 py-2">{m.metodo}</td>
                      <td className={clsx('px-4 py-2 text-right font-semibold tabular-nums', m.tipo === 'EGRESO' ? 'text-ocupada' : 'text-desocupada')}>{m.tipo === 'EGRESO' ? '−' : '+'} {soles(m.monto)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Card>
            {(comprobantes.data?.length ?? 0) > 0 && (
              <Card className="flex flex-col gap-2 p-4">
                <h3 className="font-semibold">Comprobantes de hoy</h3>
                {comprobantes.data!.map((c) => (
                  <button key={c.id} onClick={() => setVerComp(c.id)} className="flex justify-between gap-3 rounded-md px-2 py-1.5 text-left text-sm hover:bg-fondo">
                    <span><span className="font-mono">{c.numero}</span> · {c.cliente}</span>
                    <span className="tabular-nums">{c.hora} · <b>{soles(c.total)}</b></span>
                  </button>
                ))}
              </Card>
            )}
          </div>

          <div className="flex flex-col gap-4">
            <Card className="flex flex-col gap-3 p-4">
              <h3 className="font-semibold">Gasto o retiro de efectivo</h3>
              <Selector value={mov.concepto} onChange={(e) => setMov({ ...mov, concepto: e.target.value })} aria-label="Concepto">
                <option value="GASTO">Gasto (compra menor)</option>
                <option value="RETIRO">Retiro (entrega a gerencia)</option>
                <option value="INGRESO_FONDOS">Ingreso de sencillo</option>
              </Selector>
              <div className="grid grid-cols-[100px_1fr] gap-2">
                <Entrada type="number" min={0} step="0.10" placeholder="S/" value={mov.monto} onChange={(e) => setMov({ ...mov, monto: e.target.value })} aria-label="Monto" />
                <Entrada placeholder="Detalle (ej. útiles de limpieza)" value={mov.descripcion} onChange={(e) => setMov({ ...mov, descripcion: e.target.value })} aria-label="Detalle" />
              </div>
              {movimiento.error && <Aviso>{movimiento.error.message}</Aviso>}
              <Button disabled={!(Number(mov.monto) > 0) || mov.descripcion.trim().length < 3 || movimiento.isPending} onClick={() => movimiento.mutate()}>Registrar</Button>
            </Card>
            {puede(sesion, 'caja.cerrar') && (
              <Card className="flex flex-col gap-3 p-4">
                <h3 className="font-semibold">Cerrar caja (arqueo)</h3>
                <p className="text-sm text-tinta-suave">Cuenta el efectivo del cajón y escríbelo. El sistema lo compara con lo que debería haber.</p>
                <Campo etiqueta="Efectivo contado (S/)"><Entrada type="number" min={0} step="0.10" value={contado} onChange={(e) => setContado(e.target.value)} /></Campo>
                {diferencia !== null && (
                  <p className={clsx('text-sm font-medium', Math.abs(diferencia) < 0.005 ? 'text-desocupada' : diferencia < 0 ? 'text-ocupada' : 'text-limpieza')}>
                    {Math.abs(diferencia) < 0.005 ? 'Cuadra exacto.' : diferencia < 0 ? `Faltan ${soles(-diferencia)}.` : `Sobran ${soles(diferencia)}.`}
                  </p>
                )}
                {otrosMetodos.length > 0 && (
                  <div className="flex flex-col gap-2 border-t border-borde pt-3">
                    <p className="text-sm text-tinta-suave">Suma los vouchers y lo que muestra cada aplicación (opcional, pero queda en la liquidación).</p>
                    {otrosMetodos.map((m) => {
                      const esperado = Number(m.ingresos) - Number(m.egresos);
                      const v = declarados[m.metodoPagoId] ?? '';
                      return (
                        <div key={m.codigo} className="grid grid-cols-[1fr_110px] items-center gap-x-3 gap-y-0.5">
                          <label htmlFor={`decl-${m.codigo}`} className="text-sm">{m.metodo}<span className="block text-xs text-tinta-suave">Esperado {soles(esperado)}</span></label>
                          <Entrada id={`decl-${m.codigo}`} type="number" min={0} step="0.10" placeholder="S/" value={v} onChange={(e) => setDeclarados({ ...declarados, [m.metodoPagoId]: e.target.value })} />
                          {v !== '' && <span className="col-span-2 text-right text-xs"><Diferencia monto={Number(v) - esperado} /></span>}
                        </div>
                      );
                    })}
                  </div>
                )}
                {cerrar.error && <Aviso>{cerrar.error.message}</Aviso>}
                <Button variante="primario" disabled={contado === '' || cerrar.isPending} onClick={() => cerrar.mutate()}>Cerrar caja</Button>
              </Card>
            )}
          </div>
        </div>
      )}

      </>)}

      <PanelLateral titulo="Comprobante" abierto={verComp !== null} onCerrar={() => setVerComp(null)}>
        {verComp !== null && (
          <div className="flex flex-col gap-3">
            <VistaComprobante id={verComp} />
            <Button onClick={() => window.print()}>Imprimir</Button>
          </div>
        )}
      </PanelLateral>
    </div>
  );
}
