import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import clsx from 'clsx';
import { api, type Cliente, type Estancia, type MetodoPago, type Producto, type ResultadoCheckout, type SerieParaEmitir, type Tablero } from '../../lib/api';
import { puede, useSesion } from '../auth/sesion';
import { soles } from '../hospedaje/formato';
import { horaLima, hoyLima } from '../reservas/fechas';
import { DIAS_EXPORTACION, diasDesde, documentoExportable, totalExportacion } from './exportacion';
import { useOperacion } from '../hospedaje/operacion';
import { ElegirHuesped } from '../reservas/PanelNuevaReserva';
import { Button } from '../../components/ui/Button';
import { Aviso, Entrada, Selector } from '../../components/ui/form';

const json = (method: string, cuerpo?: unknown) => ({ method, body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo) });
const cent = (s: string | number) => Math.round(Number(s) * 100);

/** Invalida todo lo que cambia con una estadía: tablero, plano, reservas y caja. */
export function useRefrescarHotel() {
  const qc = useQueryClient();
  return () => {
    for (const k of ['tablero', 'plano', 'reservas', 'caja', 'estancia', 'comprobantes']) qc.invalidateQueries({ queryKey: [k] });
  };
}

// ── Cuenta ──────────────────────────────────────────────────────

export function TablaCuenta({ e }: { e: Estancia }) {
  const c = e.cuenta;
  return (
    <div className="flex flex-col gap-1 rounded-lg border border-borde p-3 text-sm">
      {c.lineas.map((l, i) => (
        <div key={i} className={clsx('flex justify-between gap-3', l.tipo === 'CARGO' && 'text-tinta-suave')}>
          <span>{l.tipo === 'CARGO' && l.cantidad !== 1 ? `${l.cantidad} × ` : ''}{l.descripcion}</span>
          <span className="whitespace-nowrap tabular-nums">{soles(l.total)}</span>
        </div>
      ))}
      <div className="mt-1 flex justify-between border-t border-borde pt-1 font-semibold"><span>Total</span><span className="tabular-nums">{soles(c.total)}</span></div>
      {cent(c.cobrado) > 0 && (
        <div className="flex justify-between text-tinta-suave">
          <span>Pagado ({c.comprobantes.map((x) => x.numero).join(', ')})</span>
          <span className="tabular-nums">− {soles(c.cobrado)}</span>
        </div>
      )}
      {cent(c.adelanto) > 0 && <div className="flex justify-between text-tinta-suave"><span>Adelanto ({c.reserva?.codigo})</span><span className="tabular-nums">− {soles(c.adelanto)}</span></div>}
      <div className="flex justify-between text-base font-bold text-acento"><span>Saldo por cobrar</span><span className="tabular-nums">{soles(c.saldo)}</span></div>
      {cent(c.comision.monto) > 0 && <div className="text-xs text-tinta-suave">Comisión del canal {Number(c.comision.porcentaje)} %: {soles(c.comision.monto)} (no se cobra al huésped; queda para el reporte de ventas)</div>}
    </div>
  );
}

// ── Check-out y cobro ───────────────────────────────────────────

interface FilaPago { metodoPagoId: number; monto: string; referencia: string }

/** Check-out de una cuenta ya pagada (pago adelantado): no se emite nada, la habitación pasa a limpieza. */
function CheckoutPagado({ e, onListo, onVolver }: { e: Estancia; onListo: (r: ResultadoCheckout) => void; onVolver: () => void }) {
  const refrescar = useRefrescarHotel();
  const salir = useMutation({
    mutationFn: () => api<ResultadoCheckout>(`/estancias/${e.id}/checkout`, json('POST', {})),
    onSuccess: (r) => { refrescar(); onListo(r); },
  });
  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center justify-between">
        <h3 className="font-semibold">Check-out de la {e.habitacion.numero}</h3>
        <button className="text-sm text-tinta-suave hover:text-tinta" onClick={onVolver}>Volver</button>
      </div>
      <TablaCuenta e={e} />
      <Aviso tipo="ok">La cuenta está pagada{e.cuenta.comprobantes.length ? ` (${e.cuenta.comprobantes.map((c) => c.numero).join(', ')})` : ''}. No se emite otro comprobante.</Aviso>
      {salir.error && <Aviso>{salir.error.message}</Aviso>}
      <Button variante="primario" className="h-11" disabled={salir.isPending} onClick={() => salir.mutate()}>{salir.isPending ? 'Cerrando…' : 'Hacer check-out'}</Button>
      <p className="text-xs text-tinta-suave">La habitación pasa a limpieza y el tablero empieza a contar el tiempo.</p>
    </div>
  );
}

/**
 * Cobro de lo pendiente: con `cerrar` es el check-out con cobro (S-07); sin él, el pago adelantado o el de una
 * extensión, y la estadía sigue en curso (operación real).
 */
export function PanelCheckout({ e, onListo, onVolver, cerrar = true }: { e: Estancia; onListo: (r: ResultadoCheckout) => void; onVolver: () => void; cerrar?: boolean }) {
  const refrescar = useRefrescarHotel();
  const { data: sesion } = useSesion();
  const metodos = useQuery({ queryKey: ['caja', 'metodos'], queryFn: () => api<MetodoPago[]>('/caja/metodos-pago') });
  const [tipo, setTipo] = useState<'BOLETA' | 'FACTURA' | 'INTERNO'>('BOLETA');
  const [empresa, setEmpresa] = useState<Cliente | null>(null);
  // Boleta a nombre de otra persona (S-07 D9); por defecto, el titular
  const [otraPersona, setOtraPersona] = useState<Cliente | null>(null);
  const [aOtro, setAOtro] = useState(false);
  // Descuento global (RF-FAC-08): en soles o %, con motivo; lo valida la API
  const [conDescuento, setConDescuento] = useState(false);
  const [desc, setDesc] = useState<{ tipo: 'MONTO' | 'PORCENTAJE'; valor: string; motivo: string }>({ tipo: 'MONTO', valor: '', motivo: '' });
  // Exportación de hospedaje a un no domiciliado: sin IGV del hospedaje, con su TAM y fecha de ingreso al país
  const [exporta, setExporta] = useState(false);
  const [ingreso, setIngreso] = useState({ tam: '', fecha: '' });
  const titular = e.huespedes.find((h) => h.titular) ?? e.huespedes[0];
  // La exportación se sustenta con factura (Reglamento de Comprobantes de Pago, art. 4 num. 1.1 inc. d)
  const exportaActiva = exporta && tipo === 'FACTURA';
  const diasIngreso = ingreso.fecha ? diasDesde(ingreso.fecha, hoyLima()) : null;
  const exportaError = !exportaActiva ? null
    : !documentoExportable(titular?.documento ?? '') ? 'El titular debe estar registrado con pasaporte o documento de su país'
    : ingreso.tam.trim().length < 4 ? 'Escribe el número de la TAM'
    : !ingreso.fecha ? 'Indica la fecha de ingreso al país'
    : diasIngreso! < 0 ? 'La fecha de ingreso no puede ser futura'
    : diasIngreso! > DIAS_EXPORTACION ? `Pasaron ${diasIngreso} días desde su ingreso (máximo ${DIAS_EXPORTACION}): emite con IGV`
    : null;
  const total = cent(e.cuenta.porCobrar);
  const descCent = !conDescuento || !(Number(desc.valor) > 0) ? 0 : desc.tipo === 'MONTO' ? cent(desc.valor) : Math.round((total * Number(desc.valor)) / 100);
  const descError = !conDescuento ? null : !(Number(desc.valor) > 0) ? 'Indica el descuento' : descCent > total - cent(e.cuenta.adelanto) ? 'El descuento no puede bajar el total por debajo del adelanto' : desc.motivo.trim().length < 5 ? 'Escribe el motivo (5 caracteres o más)' : null;
  const serie = useQuery({ queryKey: ['serie-para-emitir', tipo], queryFn: () => api<SerieParaEmitir>(`/facturacion/series/para-emitir?tipo=${tipo}`), retry: false });
  const saldo = exportaActiva ? Math.max(0, totalExportacion(e.cuenta.pendientes) - cent(e.cuenta.adelanto)) : cent(e.cuenta.saldo) - descCent;
  const saldoTexto = (saldo / 100).toFixed(2);
  const efectivo = metodos.data?.find((m) => m.es_efectivo);
  const [pagos, setPagos] = useState<FilaPago[]>([]);
  const filas = pagos.length || saldo === 0 ? pagos : efectivo ? [{ metodoPagoId: efectivo.id, monto: saldoTexto, referencia: '' }] : [];
  const esEfectivo = (id: number) => !!metodos.data?.find((m) => m.id === id)?.es_efectivo;
  const entregado = filas.reduce((s, p) => s + cent(p.monto || 0), 0);
  const noEfectivo = filas.filter((p) => !esEfectivo(p.metodoPagoId)).reduce((s, p) => s + cent(p.monto || 0), 0);
  const vuelto = Math.max(0, entregado - saldo);
  const falta = Math.max(0, saldo - entregado);
  const error = noEfectivo > saldo ? 'Con tarjeta, Yape o transferencia no hay vuelto: baja el monto.' : falta > 0 ? `Falta cobrar ${soles(falta / 100)}` : null;

  const cobrar = useMutation({
    mutationFn: () =>
      api<ResultadoCheckout>(`/estancias/${e.id}/${cerrar ? 'checkout' : 'cobro'}`, json('POST', {
        tipoComprobante: tipo,
        clienteId: exportaActiva ? undefined : tipo === 'FACTURA' ? empresa?.id : tipo === 'BOLETA' && aOtro ? otraPersona?.id : undefined,
        descuento: conDescuento && !exportaActiva ? { tipo: desc.tipo, valor: Number(desc.valor), motivo: desc.motivo } : undefined,
        exportacion: exportaActiva ? { tam: ingreso.tam, fechaIngreso: ingreso.fecha } : undefined,
        pagos: filas.filter((p) => Number(p.monto) > 0).map((p) => ({ metodoPagoId: p.metodoPagoId, monto: Number(p.monto), referencia: p.referencia || null })),
      })),
    onSuccess: (r) => { refrescar(); onListo(r); },
  });
  const poner = (i: number, cambio: Partial<FilaPago>) => setPagos(filas.map((p, j) => (j === i ? { ...p, ...cambio } : p)));
  const habitaciones = e.grupo.map((g) => g.habitacion).join(' y ');
  if (cerrar && e.cuenta.pendientes.length === 0) return <CheckoutPagado e={e} onListo={onListo} onVolver={onVolver} />;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center justify-between">
        <h3 className="font-semibold">{cerrar ? 'Check-out' : 'Cobrar'} {e.grupo.length > 1 ? `de las habitaciones ${habitaciones}` : `de la ${e.habitacion.numero}`}</h3>
        <button className="text-sm text-tinta-suave hover:text-tinta" onClick={onVolver}>Volver</button>
      </div>
      <TablaCuenta e={e} />
      {e.cuenta.comprobantes.length > 0 && (
        <div className="flex flex-col gap-1 rounded-lg bg-fondo p-2 text-xs">
          <span className="font-medium">Este comprobante lleva solo lo pendiente:</span>
          {e.cuenta.pendientes.map((l, i) => <span key={i} className="flex justify-between"><span>{l.descripcion}</span><span className="tabular-nums">{soles(l.total)}</span></span>)}
        </div>
      )}

      <div className="flex flex-col gap-1 text-sm">
        <span className="font-medium">Comprobante</span>
        <div className="grid grid-cols-3 gap-1 rounded-lg bg-fondo p-1" role="radiogroup">
          {([['BOLETA', 'Boleta'], ['FACTURA', 'Factura'], ['INTERNO', 'Nota interna']] as const).map(([t, texto]) => (
            <button key={t} role="radio" aria-checked={tipo === t} onClick={() => { setTipo(t); if (t !== 'FACTURA') setExporta(false); }} className={clsx('rounded-md py-1.5 text-sm font-medium', tipo === t ? 'bg-white shadow-sm' : 'text-tinta-suave')}>{texto}</button>
          ))}
        </div>
        <span className="text-xs text-tinta-suave">
          {tipo === 'FACTURA' ? (exportaActiva ? 'Factura de exportación al documento del huésped.' : 'A nombre de una empresa con RUC.') : tipo === 'BOLETA' ? `A nombre de ${aOtro && otraPersona ? otraPersona.nombre : (e.huespedes.find((h) => h.titular)?.nombre ?? 'el titular')}.` : 'Uso interno: no se envía a SUNAT.'}
          {tipo !== 'INTERNO' && ' El envío a SUNAT se activa en la fase de facturación (F3).'}
        </span>
        <span className="text-xs">
          {serie.data ? <>Se emitirá como <b className="font-mono">{serie.data.siguiente}</b></> : serie.error ? <span className="text-ocupada">{serie.error.message}</span> : null}
        </span>
        {tipo === 'BOLETA' && (
          <label className="flex items-center gap-2 text-xs text-tinta-suave">
            <input type="checkbox" checked={aOtro} onChange={(ev) => setAOtro(ev.target.checked)} /> A nombre de otra persona
          </label>
        )}
        {tipo === 'BOLETA' && aOtro && !exportaActiva && <ElegirHuesped valor={otraPersona} onCambio={setOtraPersona} />}
        {tipo !== 'INTERNO' && (
          <label className="flex items-center gap-2 text-xs text-tinta-suave">
            <input type="checkbox" checked={exportaActiva} onChange={(ev) => { setExporta(ev.target.checked); if (ev.target.checked) setTipo('FACTURA'); setPagos([]); }} /> Huésped extranjero no domiciliado (exportación en factura, sin IGV del hospedaje)
          </label>
        )}
        {exportaActiva && (
          <div className="flex flex-col gap-2 rounded-lg border border-borde p-2">
            <span className="text-xs text-tinta-suave">A nombre de {titular?.nombre} ({titular?.documento}). Sustento: su Tarjeta Andina de Migración; vale hasta {DIAS_EXPORTACION} días desde su ingreso al país. Lo de la tiendita sigue con IGV.</span>
            <div className="grid grid-cols-2 gap-2">
              <Entrada value={ingreso.tam} maxLength={25} onChange={(ev) => setIngreso({ ...ingreso, tam: ev.target.value })} placeholder="N.º de TAM" aria-label="Número de la TAM" />
              <Entrada type="date" max={hoyLima()} value={ingreso.fecha} onChange={(ev) => { setIngreso({ ...ingreso, fecha: ev.target.value }); setPagos([]); }} aria-label="Fecha de ingreso al país" />
            </div>
            {diasIngreso !== null && diasIngreso >= 0 && !exportaError && <span className="text-xs text-desocupada">Día {diasIngreso} de {DIAS_EXPORTACION} desde su ingreso.</span>}
            {exportaError && <span className="text-xs text-ocupada">{exportaError}</span>}
          </div>
        )}
      </div>

      {puede(sesion, 'descuento.aplicar') && !exportaActiva && (
        <div className="flex flex-col gap-2 text-sm">
          <label className="flex items-center gap-2 font-medium">
            <input type="checkbox" checked={conDescuento} onChange={(ev) => { setConDescuento(ev.target.checked); setPagos([]); }} /> Descuento global
          </label>
          {conDescuento && (
            <div className="flex flex-col gap-2 rounded-lg border border-borde p-2">
              <div className="grid grid-cols-[110px_1fr] gap-2">
                <Selector value={desc.tipo} onChange={(ev) => { setDesc({ ...desc, tipo: ev.target.value as 'MONTO' | 'PORCENTAJE' }); setPagos([]); }} aria-label="Tipo de descuento">
                  <option value="MONTO">En soles</option>
                  <option value="PORCENTAJE">En %</option>
                </Selector>
                <Entrada type="number" min={0} step="0.10" value={desc.valor} onChange={(ev) => { setDesc({ ...desc, valor: ev.target.value }); setPagos([]); }} aria-label="Valor del descuento" placeholder={desc.tipo === 'MONTO' ? 'S/' : '%'} />
              </div>
              <Entrada value={desc.motivo} maxLength={250} onChange={(ev) => setDesc({ ...desc, motivo: ev.target.value })} placeholder="Motivo (ej. cliente frecuente)" aria-label="Motivo del descuento" />
              {descCent > 0 && <span className="text-xs text-tinta-suave">Descuento de {soles(descCent / 100)} sobre el total; las líneas no cambian. Queda registrado con tu usuario.</span>}
              {descError && <span className="text-xs text-ocupada">{descError}</span>}
            </div>
          )}
        </div>
      )}
      {tipo === 'FACTURA' && !exportaActiva && (
        <div className="flex flex-col gap-1 text-sm">
          <span className="font-medium">Empresa (RUC)</span>
          <ElegirHuesped valor={empresa} onCambio={setEmpresa} />
          {empresa && !empresa.documento.startsWith('RUC') && <span className="text-xs text-ocupada">Elige un cliente con RUC.</span>}
        </div>
      )}

      {saldo > 0 ? (
        <div className="flex flex-col gap-2">
          <span className="text-sm font-medium">Pagos</span>
          <div className="flex flex-wrap gap-1">
            {metodos.data?.filter((m) => m.codigo !== 'OTA').map((m) => (
              <button key={m.id} onClick={() => setPagos([{ metodoPagoId: m.id, monto: saldoTexto, referencia: '' }])} className="rounded-md border border-borde px-2 py-1 text-xs hover:border-acento">
                Todo en {m.descripcion.toLowerCase()}
              </button>
            ))}
          </div>
          {filas.map((p, i) => (
            <div key={i} className="grid grid-cols-[1fr_100px_auto] items-end gap-2">
              <Selector value={p.metodoPagoId} onChange={(ev) => poner(i, { metodoPagoId: Number(ev.target.value) })} aria-label="Método de pago">
                {metodos.data?.map((m) => <option key={m.id} value={m.id}>{m.descripcion}</option>)}
              </Selector>
              <Entrada type="number" min={0} step="0.10" value={p.monto} onChange={(ev) => poner(i, { monto: ev.target.value })} aria-label="Monto" />
              <button className="h-9 px-1 text-tinta-suave hover:text-ocupada" onClick={() => setPagos(filas.filter((_, j) => j !== i))} aria-label="Quitar pago">✕</button>
              {!esEfectivo(p.metodoPagoId) && (
                <Entrada className="col-span-3 h-8 text-xs" value={p.referencia} onChange={(ev) => poner(i, { referencia: ev.target.value })} placeholder="N.º de operación (opcional)" />
              )}
            </div>
          ))}
          <button className="self-start text-sm font-medium text-acento hover:underline" onClick={() => setPagos([...filas, { metodoPagoId: metodos.data?.find((m) => m.codigo === 'YAPE')?.id ?? metodos.data![0].id, monto: falta ? (falta / 100).toFixed(2) : '', referencia: '' }])}>
            + Dividir el pago (ej. parte en efectivo y parte con Yape)
          </button>
          <div className="grid grid-cols-2 gap-2 text-sm">
            <div className="rounded-lg bg-fondo p-2"><div className="text-xs text-tinta-suave">Recibido</div><b className="tabular-nums">{soles(entregado / 100)}</b></div>
            <div className={clsx('rounded-lg p-2', vuelto > 0 ? 'bg-desocupada/10' : 'bg-fondo')}><div className="text-xs text-tinta-suave">Vuelto</div><b className="tabular-nums">{soles(vuelto / 100)}</b></div>
          </div>
        </div>
      ) : (
        <Aviso tipo="info">{descCent > 0 ? 'Con el descuento, la cuenta queda pagada.' : 'La cuenta ya está pagada (adelanto o canal).'} Solo se emite el comprobante.</Aviso>
      )}
      {error && saldo > 0 && <Aviso>{error}</Aviso>}
      {cobrar.error && <Aviso>{cobrar.error.message}</Aviso>}
      <Button variante="primario" className="h-11" disabled={(saldo > 0 && !!error) || cobrar.isPending || (!!descError && !exportaActiva) || !!exportaError || !serie.data || (tipo === 'FACTURA' && !exportaActiva && !empresa?.documento.startsWith('RUC')) || (tipo === 'BOLETA' && aOtro && !otraPersona)} onClick={() => cobrar.mutate()}>
        {cobrar.isPending ? 'Cobrando…' : cerrar ? `Cobrar ${soles(saldoTexto)} y hacer check-out` : `Cobrar ${soles(saldoTexto)}`}
      </Button>
      <p className="text-xs text-tinta-suave">
        {cerrar
          ? `Al confirmar se emite el comprobante, el pago entra a la caja y ${e.grupo.length > 1 ? 'las habitaciones pasan' : 'la habitación pasa'} a limpieza.`
          : 'Al confirmar se emite el comprobante y el pago entra a la caja. La estadía sigue en curso: al salir, el check-out ya no cobra.'}
      </p>
    </div>
  );
}

// ── Extensión y traslado ────────────────────────────────────────

/** Suma turnos al mismo precio (RF-RES-13) o lleva al huésped a otra habitación con su motivo (RF-RES-14). */
function ExtenderOTrasladar({ e, onCambio }: { e: Estancia; onCambio: () => void }) {
  const [modo, setModo] = useState<'extender' | 'trasladar' | null>(null);
  const [turnos, setTurnos] = useState('1');
  const [destino, setDestino] = useState<number | null>(null);
  const [motivo, setMotivo] = useState('');
  const tablero = useQuery({ queryKey: ['tablero'], queryFn: () => api<Tablero>('/hospedaje/tablero'), enabled: modo === 'trasladar' });
  const libres = (tablero.data?.pisos.flatMap((pi) => pi.habitaciones) ?? []).filter(
    (h) => h.id !== e.habitacion.id && !h.estancia && ['DESOCUPADA', 'RESERVADA', 'CONFIRMADA'].includes(h.estado),
  );
  const n = Number(turnos);
  const accion = useMutation({
    mutationFn: () =>
      modo === 'extender'
        ? api<Estancia>(`/estancias/${e.id}/extension`, json('POST', { turnos: n }))
        : api<Estancia>(`/estancias/${e.id}/traslado`, json('POST', { habitacionId: destino, motivo })),
    onSuccess: () => { setModo(null); setMotivo(''); setDestino(null); setTurnos('1'); onCambio(); },
  });
  const unidad = e.horasTurno === 24 ? 'noche' : `turno de ${e.horasTurno} h`;

  if (!modo) {
    return (
      <div className="flex gap-2">
        <Button className="flex-1" onClick={() => setModo('extender')}>Extender estadía</Button>
        <Button className="flex-1" onClick={() => setModo('trasladar')}>Cambiar de habitación</Button>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-2 rounded-lg border border-borde p-3 text-sm">
      {modo === 'extender' ? (
        <>
          <span className="font-medium">Extender la estadía</span>
          <div className="flex items-center gap-2">
            <Entrada type="number" min={1} max={30} className="h-9 w-20" value={turnos} onChange={(ev) => setTurnos(ev.target.value)} aria-label="Turnos a agregar" />
            <span>{n === 1 ? unidad : `${unidad === 'noche' ? 'noches' : `turnos de ${e.horasTurno} h`}`} más a {soles(e.precio)} = <b className="tabular-nums">{soles(Number(e.precio) * (Number.isInteger(n) && n > 0 ? n : 0))}</b></span>
          </div>
          <span className="text-xs text-tinta-suave">Mismo precio pactado. Si la habitación ya está reservada para después, el sistema no lo permite.</span>
        </>
      ) : (
        <>
          <span className="font-medium">Cambiar de habitación</span>
          <Selector value={destino ?? ''} onChange={(ev) => setDestino(Number(ev.target.value) || null)} aria-label="Habitación de destino">
            <option value="">Elige una habitación libre…</option>
            {libres.map((h) => <option key={h.id} value={h.id}>{h.numero} · {h.tipo} · {h.capacidad} pers.</option>)}
          </Selector>
          <Entrada value={motivo} maxLength={200} onChange={(ev) => setMotivo(ev.target.value)} placeholder="Motivo (ej. fuga de agua en el baño)" />
          <span className="text-xs text-tinta-suave">El precio pactado no cambia. La habitación {e.habitacion.numero} pasa a limpieza.</span>
        </>
      )}
      {accion.error && <Aviso>{accion.error.message}</Aviso>}
      <div className="flex gap-2">
        <Button
          variante="primario"
          disabled={accion.isPending || (modo === 'extender' ? !(Number.isInteger(n) && n >= 1 && n <= 30) : !destino || motivo.trim().length < 5)}
          onClick={() => accion.mutate()}
        >
          {modo === 'extender' ? 'Extender' : 'Trasladar'}
        </Button>
        <Button variante="fantasma" onClick={() => setModo(null)}>Volver</Button>
      </div>
    </div>
  );
}

// ── Anular el check-in (pendiente de gerencia 29/11) ────────────

const MINUTOS_PARA_ANULAR = 60;
const MOTIVOS_ANULAR = ['No le gustó la habitación', 'Se registró por error', 'El huésped cambió de planes'];
interface Anulacion { anulada: boolean; autorizadoPor: string; comprobantes: string[]; devuelto: string }

/**
 * El huésped entra, ve la habitación y no se queda: dentro de la primera hora y sin consumos se anula el check-in,
 * se devuelve lo cobrado y el comprobante queda anulado. Sin el permiso «estancia.anular» autoriza un supervisor con su clave.
 */
function AnularIngreso({ e, onAnulada }: { e: Estancia; onAnulada: (a: Anulacion) => void }) {
  const { data: sesion } = useSesion();
  const refrescar = useRefrescarHotel();
  const [abierto, setAbierto] = useState(false);
  const [motivo, setMotivo] = useState('');
  const [usuario, setUsuario] = useState('');
  const [clave, setClave] = useState('');
  const [, setTic] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setTic((n) => n + 1), 30_000);
    return () => clearInterval(t);
  }, []);
  const propio = puede(sesion, 'estancia.anular');
  const anular = useMutation({
    mutationFn: () => api<Anulacion>(`/estancias/${e.id}/anular`, json('POST', { motivo: motivo.trim(), autorizacion: propio ? null : { usuario: usuario.trim(), clave } })),
    onSuccess: (r) => { refrescar(); onAnulada(r); },
  });
  const restan = MINUTOS_PARA_ANULAR - Math.floor((Date.now() - Date.parse(e.checkin)) / 60_000);
  if (restan <= 0 || e.cargos.length > 0 || !(propio || puede(sesion, 'estancia.checkin'))) return null;
  const cobrado = cent(e.cuenta.cobrado);

  if (!abierto) {
    return (
      <button className="self-start text-sm text-tinta-suave underline-offset-2 hover:text-ocupada hover:underline" onClick={() => setAbierto(true)}>
        ¿No se queda? Anular el check-in (quedan {restan} min)
      </button>
    );
  }
  return (
    <div className="flex flex-col gap-3 rounded-lg border border-ocupada/40 bg-ocupada/5 p-3 text-sm">
      <div className="flex items-center justify-between">
        <span className="font-semibold">Anular el check-in de la {e.habitacion.numero}</span>
        <button className="text-xs text-tinta-suave hover:text-tinta" onClick={() => setAbierto(false)}>Volver</button>
      </div>
      <ul className="flex flex-col gap-0.5 text-xs text-tinta-suave">
        <li>• {cobrado > 0 ? <>Se devuelven <b className="text-tinta">{soles(e.cuenta.cobrado)}</b> desde la caja y se anula {e.cuenta.comprobantes.map((c) => c.numero).join(', ')}.</> : 'No hay nada cobrado: no se devuelve dinero.'}</li>
        <li>• La habitación pasa a limpieza{e.reserva ? ` y la reserva ${e.reserva} queda cancelada` : ''}.</li>
        <li>• Queda en la auditoría con el motivo y quién autorizó.</li>
      </ul>
      <div className="flex flex-wrap gap-1">
        {MOTIVOS_ANULAR.map((m) => (
          <button key={m} onClick={() => setMotivo(m)} className={clsx('rounded-md border px-2 py-1 text-xs', motivo === m ? 'border-ocupada bg-white font-semibold text-ocupada' : 'border-borde bg-white')}>{m}</button>
        ))}
      </div>
      <Entrada value={motivo} maxLength={250} onChange={(ev) => setMotivo(ev.target.value)} placeholder="Motivo (10 caracteres o más)" aria-label="Motivo de la anulación" />
      {!propio && (
        <div className="flex flex-col gap-2 rounded-md bg-white p-2">
          <span className="text-xs font-medium">Autoriza un supervisor (administración)</span>
          <div className="grid grid-cols-2 gap-2">
            <Entrada value={usuario} onChange={(ev) => setUsuario(ev.target.value)} placeholder="Usuario" aria-label="Usuario del supervisor" autoComplete="off" />
            <Entrada type="password" value={clave} onChange={(ev) => setClave(ev.target.value)} placeholder="Contraseña" aria-label="Contraseña del supervisor" autoComplete="new-password" />
          </div>
        </div>
      )}
      {anular.error && <Aviso>{anular.error.message}</Aviso>}
      <Button
        variante="peligro"
        className="h-10"
        disabled={anular.isPending || motivo.trim().length < 10 || (!propio && (!usuario.trim() || !clave))}
        onClick={() => anular.mutate()}
      >
        {anular.isPending ? 'Anulando…' : cobrado > 0 ? `Anular y devolver ${soles(e.cuenta.cobrado)}` : 'Anular el check-in'}
      </Button>
    </div>
  );
}

// ── Estadía en curso ────────────────────────────────────────────

export function PanelEstancia({ estanciaId, habitacionId, onComprobante, onCerrar, inicio = 'ver' }: { estanciaId?: number; habitacionId?: number; onComprobante: (r: ResultadoCheckout) => void; onCerrar?: () => void; inicio?: 'ver' | 'cobro' }) {
  const refrescar = useRefrescarHotel();
  const { data: sesion } = useSesion();
  // Una vez cargada se sigue por su id: tras un traslado, la estadía ya no está en la habitación de origen.
  const [fija, setFija] = useState<number | undefined>(estanciaId);
  const ruta = fija ? `/estancias/${fija}` : `/estancias/habitacion/${habitacionId}`;
  const q = useQuery({ queryKey: ['estancia', ruta], queryFn: () => api<Estancia>(ruta) });
  useEffect(() => {
    if (q.data && !fija) setFija(q.data.id);
  }, [q.data, fija]);
  const [modo, setModo] = useState<'ver' | 'checkout' | 'cobro'>(inicio);
  const [anulada, setAnulada] = useState<Anulacion | null>(null);
  const op = useOperacion().data;
  const hayTiendita = op?.vendeConsumos === true;
  const productos = useQuery({ queryKey: ['productos'], queryFn: () => api<Producto[]>('/productos'), enabled: hayTiendita });
  const [agregando, setAgregando] = useState(false);
  const [acompanante, setAcompanante] = useState<Cliente | null>(null);
  const [cantidad, setCantidad] = useState(1);
  const [libre, setLibre] = useState({ descripcion: '', precio: '' });
  const e = q.data;
  const cambio = useMutation({
    mutationFn: ({ ruta: r, metodo, cuerpo }: { ruta: string; metodo: string; cuerpo?: unknown }) => api<Estancia>(r, json(metodo, cuerpo)),
    onSuccess: () => { refrescar(); setAcompanante(null); setLibre({ descripcion: '', precio: '' }); setCantidad(1); },
  });
  const categorias = useMemo(() => [...new Set(productos.data?.map((p) => p.categoria))], [productos.data]);

  if (anulada) {
    return (
      <div className="flex flex-col gap-4">
        <Aviso tipo="ok">
          Check-in anulado{anulada.autorizadoPor ? `, autorizó ${anulada.autorizadoPor}` : ''}.{' '}
          {cent(anulada.devuelto) > 0 ? `Devuelve ${soles(anulada.devuelto)} al huésped (sale de la caja).` : 'No había nada cobrado.'}
          {anulada.comprobantes.length > 0 && ` Comprobante anulado: ${anulada.comprobantes.join(', ')}.`} La habitación pasa a limpieza.
        </Aviso>
        {onCerrar && <Button variante="primario" onClick={onCerrar}>Listo</Button>}
      </div>
    );
  }
  if (q.isLoading) return <p className="text-sm text-tinta-suave">Cargando la estadía…</p>;
  if (q.error || !e) return <Aviso>{q.error?.message ?? 'Sin estadía'}</Aviso>;
  if (modo === 'checkout') return <PanelCheckout e={e} onVolver={() => setModo('ver')} onListo={onComprobante} />;
  if (modo === 'cobro' && e.cuenta.pendientes.length > 0) return <PanelCheckout e={e} cerrar={false} onVolver={() => setModo('ver')} onListo={onComprobante} />;
  const puedeCobrar = puede(sesion, 'estancia.checkout');
  const pendiente = e.cuenta.pendientes.length > 0;
  // El hotel cobra por adelantado: si aún no pagó nada, recepción lo ve primero (operación real)
  const sinPagoAdelantado = !!op?.cobroAlIngreso && pendiente && cent(e.cuenta.cobrado) === 0 && cent(e.cuenta.adelanto) === 0;

  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-2 gap-2 text-sm">
        <div className="rounded-lg bg-fondo p-2"><div className="text-xs text-tinta-suave">Entró</div><b>{horaLima(e.checkin)}</b></div>
        <div className={clsx('rounded-lg p-2', Date.parse(e.salidaPrevista) < Date.now() ? 'bg-ocupada/10 text-ocupada' : 'bg-fondo')}><div className="text-xs text-tinta-suave">Sale</div><b>{horaLima(e.salidaPrevista)}</b></div>
        <div className="col-span-2 text-xs text-tinta-suave"><b className="text-tinta">Habitación {e.habitacion.numero}</b> · {e.cantidad} × {e.horasTurno === 24 ? 'noche' : `turno de ${e.horasTurno} h`} a {soles(e.precio)} · {e.canal}{e.reserva ? ` · reserva ${e.reserva}` : ' · sin reserva'}{e.procedencia ? ` · viene de ${e.procedencia}` : ''}{e.destino ? ` · sigue a ${e.destino}` : ''}{e.motivoViaje ? ` · ${e.motivoViaje.toLowerCase()}` : ''}</div>
      </div>

      {sinPagoAdelantado && <Aviso>Falta el pago adelantado de esta estadía ({soles(e.cuenta.saldo)}).</Aviso>}
      {puede(sesion, 'estancia.checkin') && <ExtenderOTrasladar e={e} onCambio={refrescar} />}

      <div className="flex flex-col gap-2">
        <span className="text-xs tracking-widest text-tinta-suave uppercase">Huéspedes ({e.huespedes.length}/{e.habitacion.capacidad})</span>
        {e.huespedes.map((h) => (
          <div key={h.id} className="flex items-center justify-between text-sm">
            <span>{h.nombre}{h.titular && <span className="ml-1.5 rounded bg-acento-suave px-1.5 text-[10px] font-semibold text-acento">TITULAR</span>}</span>
            <span className="text-xs text-tinta-suave">{h.documento}</span>
          </div>
        ))}
        {e.huespedes.length < e.habitacion.capacidad && puede(sesion, 'estancia.checkin') && (
          <div className="flex flex-col gap-2 rounded-lg border border-dashed border-borde p-2">
            <span className="text-xs font-medium">+ Acompañante</span>
            <ElegirHuesped valor={acompanante} onCambio={setAcompanante} />
            {acompanante && <Button onClick={() => cambio.mutate({ ruta: `/estancias/${e.id}/huespedes`, metodo: 'POST', cuerpo: { clienteId: acompanante.id } })}>Registrar a {acompanante.nombre}</Button>}
          </div>
        )}
      </div>

      <div className="flex flex-col gap-2">
        <div className="flex items-center justify-between">
          <span className="text-xs tracking-widest text-tinta-suave uppercase">{hayTiendita ? 'Consumos y cargos' : 'Otros cargos'}</span>
          {puedeCobrar && !agregando && <button className="text-sm font-medium text-acento hover:underline" onClick={() => setAgregando(true)}>+ Agregar</button>}
        </div>
        {e.cargos.length === 0 && !agregando && <span className="text-sm text-tinta-suave">{hayTiendita ? 'Sin consumos.' : 'Sin cargos.'}</span>}
        {e.cargos.map((c) => (
          <div key={c.id} className="flex items-center justify-between gap-2 text-sm">
            <span>{c.cantidad !== 1 ? `${c.cantidad} × ` : ''}{c.descripcion}</span>
            <span className="flex items-center gap-2 tabular-nums">{soles(c.total)}{puedeCobrar && <button className="text-xs text-tinta-suave hover:text-ocupada" aria-label={`Anular ${c.descripcion}`} onClick={() => cambio.mutate({ ruta: `/estancias/${e.id}/cargos/${c.id}`, metodo: 'DELETE' })}>✕</button>}</span>
          </div>
        ))}
        {agregando && (
          <div className="flex flex-col gap-2 rounded-lg border border-borde p-2">
            <div className="flex items-center gap-2 text-sm">Cantidad <Entrada type="number" min={1} max={99} value={cantidad} onChange={(ev) => setCantidad(Math.max(1, Number(ev.target.value)))} className="h-8 w-16" /></div>
            {hayTiendita && categorias.map((cat) => (
              <div key={cat} className="flex flex-col gap-1">
                <span className="text-[11px] font-semibold text-tinta-suave uppercase">{cat}</span>
                <div className="flex flex-wrap gap-1">
                  {productos.data?.filter((p) => p.categoria === cat).map((p) => (
                    <button key={p.id} disabled={cambio.isPending} onClick={() => cambio.mutate({ ruta: `/estancias/${e.id}/cargos`, metodo: 'POST', cuerpo: { productoId: p.id, cantidad } })} className="rounded-md border border-borde bg-white px-2 py-1 text-xs hover:border-acento">
                      {p.nombre} · <b>{soles(p.precio)}</b>
                    </button>
                  ))}
                </div>
              </div>
            ))}
            <div className="grid grid-cols-[1fr_80px_auto] gap-1">
              <Entrada className="h-8" placeholder="Otro cargo (ej. hora extra)" value={libre.descripcion} onChange={(ev) => setLibre({ ...libre, descripcion: ev.target.value })} />
              <Entrada className="h-8" type="number" min={0} placeholder="S/" value={libre.precio} onChange={(ev) => setLibre({ ...libre, precio: ev.target.value })} />
              <Button className="h-8" disabled={!libre.descripcion.trim() || libre.precio === ''} onClick={() => cambio.mutate({ ruta: `/estancias/${e.id}/cargos`, metodo: 'POST', cuerpo: { descripcion: libre.descripcion, precio: Number(libre.precio), cantidad } })}>Agregar</Button>
            </div>
            <button className="self-start text-xs text-tinta-suave" onClick={() => setAgregando(false)}>Listo</button>
          </div>
        )}
      </div>
      {cambio.error && <Aviso>{cambio.error.message}</Aviso>}

      <TablaCuenta e={e} />
      {e.grupo.length > 1 && <Aviso tipo="info">Esta reserva tiene {e.grupo.length} habitaciones ({e.grupo.map((g) => g.habitacion).join(', ')}): se cobran juntas en un solo comprobante.</Aviso>}
      {pendiente && op?.cobroAlIngreso && (puedeCobrar || puede(sesion, 'estancia.checkin')) && (
        <Button variante="primario" className="h-11" onClick={() => setModo('cobro')}>Cobrar {soles(e.cuenta.saldo)}{cent(e.cuenta.cobrado) === 0 ? ' (pago adelantado)' : ''}</Button>
      )}
      {puedeCobrar && (
        <Button variante={pendiente && op?.cobroAlIngreso ? 'secundario' : 'primario'} className="h-11" onClick={() => setModo('checkout')}>
          {pendiente ? `Check-out y cobrar ${soles(e.cuenta.saldo)}` : 'Check-out · la cuenta está pagada'}
        </Button>
      )}
      <AnularIngreso e={e} onAnulada={setAnulada} />
    </div>
  );
}
