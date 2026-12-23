import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import clsx from 'clsx';
import { api, type Estado, type HabitacionTablero, type Reserva, type Tablero } from '../lib/api';
import { accionHacia, ESTADOS, ESTILO_ESTADO, resumenPiso, tiempoRestante } from '../features/hospedaje/estados';
import { useTableroEnVivo } from '../features/hospedaje/useTableroEnVivo';
import { puede, useSesion } from '../features/auth/sesion';
import { Button } from '../components/ui/Button';
import { Card } from '../components/ui/Card';
import { CajonCheckinDirecto, CajonEstancia } from '../features/estancias/Cajones';
import { CorregirSalida } from '../features/estancias/CorregirSalida';
import { DatosReserva } from '../features/reservas/DatosReserva';
import { PanelTiendita } from '../features/tiendita/PanelTiendita';
import { fechaDe, horaCorta, hoyLima } from '../features/reservas/fechas';
import { Link } from 'react-router';
import { totalAlertas, useAlertasTarifas } from '../features/hospedaje/alertas-tarifas';
import { PanelNuevaReserva } from '../features/reservas/PanelNuevaReserva';
import { CheckinReserva } from '../features/reservas/CheckinReserva';
import { useOperacion } from '../features/hospedaje/operacion';
import { Aviso, PanelLateral } from '../components/ui/form';

const hora = (iso: string) => new Date(iso).toLocaleString('es-PE', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });

function TarjetaHabitacion({ h, onClick, seleccionada }: { h: HabitacionTablero; onClick: () => void; seleccionada: boolean }) {
  const e = ESTILO_ESTADO[h.estado];
  const alerta = h.estancia?.alerta;
  // Limpieza: se cuenta desde el último cambio de estado; el tablero se relee cada minuto o con cada aviso
  const enLimpieza = h.limpieza && h.estadoDesde ? Math.max(0, Math.floor((Date.now() - Date.parse(h.estadoDesde)) / 60_000)) : null;
  const limpiezaDemorada = enLimpieza !== null && enLimpieza > (h.limpieza?.esperados ?? 30);
  return (
    <button
      onClick={onClick}
      className={clsx(
        'relative flex min-h-[112px] flex-col gap-1 rounded-xl border-2 p-3 text-left transition-shadow hover:shadow-md',
        e.fondo, e.borde, seleccionada && 'ring-2 ring-acento ring-offset-2',
      )}
    >
      <span className="text-xl leading-none font-bold tabular-nums">{h.numero}</span>
      <span className={clsx('flex items-center gap-1.5 text-[11px] font-semibold tracking-wide uppercase', e.texto)}>
        <span className={clsx('h-2 w-2 flex-none rounded-full', e.punto)} />
        {e.etiqueta}
      </span>
      <span className="text-xs text-tinta-suave">{h.tipo} · {h.capacidad} pers.</span>
      {h.estancia && (
        <div className="mt-auto flex flex-col gap-0.5">
          <span className="truncate text-sm font-medium">{h.estancia.huesped ?? 'Huésped'}</span>
          <span className={clsx('text-xs', alerta === 'VENCIDA' ? 'font-semibold text-ocupada' : alerta === 'POR_VENCER' ? 'font-semibold text-limpieza' : 'text-tinta-suave')}>
            {tiempoRestante(new Date(h.estancia.salidaPrevista), new Date())}
          </span>
        </div>
      )}
      {!h.estancia && h.reserva && (
        <div className="mt-auto flex flex-col gap-0.5">
          <span className="truncate text-sm font-medium">{h.reserva.titular}</span>
          <span className="text-xs text-tinta-suave">Reserva · llega {horaCorta(h.reserva.llegada)}</span>
        </div>
      )}
      {enLimpieza !== null && (
        <span className={clsx('mt-auto text-xs', limpiezaDemorada ? 'font-semibold text-ocupada' : 'text-tinta-suave')}>
          Limpiando hace {enLimpieza} min{limpiezaDemorada ? ` (más de ${h.limpieza!.esperados})` : ` de ${h.limpieza!.esperados}`}
        </span>
      )}
      {limpiezaDemorada && !alerta && (
        <span className="absolute -top-2 -right-2 rounded-full bg-ocupada px-2 py-0.5 text-[10px] font-bold text-white">LIMPIEZA DEMORADA</span>
      )}
      {alerta && (
        <span className={clsx('absolute -top-2 -right-2 rounded-full px-2 py-0.5 text-[10px] font-bold text-white', alerta === 'VENCIDA' ? 'bg-ocupada' : 'bg-limpieza')}>
          {alerta === 'VENCIDA' ? 'VENCIDA' : 'POR VENCER'}
        </span>
      )}
    </button>
  );
}

/** Ficha de filtro por estado: grande, con el color del estado y su conteo (pedido de gerencia 29/11). */
function FichaFiltro({ activa, onClick, punto, solido, children, cantidad }: { activa: boolean; onClick: () => void; punto?: string; solido?: string; children: string; cantidad: number }) {
  return (
    <button
      onClick={onClick}
      aria-pressed={activa}
      className={clsx(
        'inline-flex h-11 items-center gap-2 rounded-xl border-2 px-4 text-sm font-semibold transition-colors',
        activa ? (solido ?? 'border-tinta bg-tinta text-white') : 'border-borde bg-white text-tinta hover:border-tinta/30',
      )}
    >
      {punto && <span className={clsx('h-3 w-3 flex-none rounded-full', activa ? 'bg-white' : punto)} />}
      {children}
      <span className={clsx('min-w-7 rounded-full px-2 py-0.5 text-center text-xs tabular-nums', activa ? 'bg-white/25' : 'bg-fondo')}>{cantidad}</span>
    </button>
  );
}

/** Leyenda al lado del nombre del piso: ocupadas, porcentaje y cuántas hay en cada estado. */
function LeyendaPiso({ nombre, habitaciones }: { nombre: string; habitaciones: HabitacionTablero[] }) {
  const r = resumenPiso(habitaciones.map((h) => h.estado));
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-borde pb-2">
      <h2 className="text-sm font-bold tracking-widest uppercase">{nombre}</h2>
      <span className="text-sm">
        <b className={r.ocupadas ? 'text-ocupada' : 'text-tinta'}>{r.ocupadas} de {r.total} ocupadas</b>
        <span className="text-tinta-suave"> · {r.porcentaje} % del piso</span>
      </span>
      <span className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-tinta-suave">
        {r.porEstado.filter((x) => x.estado !== 'OCUPADA').map((x) => (
          <span key={x.estado} className="inline-flex items-center gap-1.5">
            <span className={clsx('h-2 w-2 rounded-full', ESTILO_ESTADO[x.estado].punto)} />
            {x.cantidad} {x.cantidad === 1 ? ESTILO_ESTADO[x.estado].singular : ESTILO_ESTADO[x.estado].plural}
          </span>
        ))}
      </span>
    </div>
  );
}

function PanelHabitacion({ h, onCerrar, onTiendita }: { h: HabitacionTablero; onCerrar: () => void; onTiendita?: (estanciaId: number) => void }) {
  const qc = useQueryClient();
  const { data: sesion } = useSesion();
  const [motivo, setMotivo] = useState('');
  const historial = useQuery({
    queryKey: ['historial', h.id],
    queryFn: () => api<Array<{ id: number; fecha: string; motivo: string | null; usuario: string | null; desde: Estado | null; hacia: Estado }>>(`/hospedaje/habitaciones/${h.id}/historial`),
  });
  const cambiar = useMutation({
    // Con una reserva a nombre de alguien, «Confirmar reserva» confirma esa reserva (y la habitación la acompaña).
    // Quien no gestiona reservas (limpieza) solo cambia el estado de la habitación, como antes.
    mutationFn: (estado: Estado) =>
      estado === 'CONFIRMADA' && h.reserva?.estado === 'PENDIENTE' && puede(sesion, 'reserva.crear')
        ? api(`/reservas/${h.reserva.id}/confirmar`, { method: 'POST' })
        : api(`/hospedaje/habitaciones/${h.id}/estado`, { method: 'PATCH', body: JSON.stringify({ estado, motivo: motivo || undefined }) }),
    onSuccess: () => {
      setMotivo('');
      qc.invalidateQueries({ queryKey: ['tablero'] });
      qc.invalidateQueries({ queryKey: ['reservas'] });
      qc.invalidateQueries({ queryKey: ['historial', h.id] });
    },
  });
  const e = ESTILO_ESTADO[h.estado];
  const puedeCambiar = puede(sesion, 'habitacion.cambiar_estado');
  const [cajon, setCajon] = useState<'estancia' | 'checkin' | 'reservar' | 'checkin-reserva' | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  // Reservada solo con el cambio de estado: sin cliente, la reserva no tiene dueño
  const reservadaSinDatos = !h.estancia && !h.reserva && (h.estado === 'RESERVADA' || h.estado === 'CONFIRMADA');
  const puedeReservar = puede(sesion, 'reserva.crear') && !h.estancia && !h.reserva && ['DESOCUPADA', 'RESERVADA', 'CONFIRMADA'].includes(h.estado);
  const checkinDeReserva = !!h.reserva && fechaDe(h.reserva.llegada) <= hoyLima() && puede(sesion, 'estancia.checkin');

  return (
    <Card className="flex flex-col gap-5 p-5 xl:sticky xl:top-6">
      <div className="flex items-start justify-between">
        <div>
          <div className="text-xs tracking-widest text-tinta-suave uppercase">Habitación</div>
          <div className="text-3xl font-bold tabular-nums">{h.numero}</div>
          <div className="text-sm text-tinta-suave">{h.tipo} · {h.capacidad} personas</div>
        </div>
        <button onClick={onCerrar} className="text-sm text-tinta-suave hover:text-tinta" aria-label="Cerrar panel">Cerrar</button>
      </div>

      <div className={clsx('flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-semibold', e.fondo, e.texto)}>
        <span className={clsx('h-2.5 w-2.5 rounded-full', e.punto)} /> {e.etiqueta}
      </div>

      {h.estancia && (
        <div className="flex flex-col gap-1 rounded-lg border border-borde p-3 text-sm">
          <span className="font-semibold">{h.estancia.huesped}</span>
          <span className="text-tinta-suave">Ingreso: {hora(h.estancia.checkin)}</span>
          <span className="text-tinta-suave">Salida prevista: {hora(h.estancia.salidaPrevista)}</span>
        </div>
      )}

      {!h.estancia && h.reserva && <DatosReserva r={h.reserva} />}
      {aviso && <Aviso tipo="ok">{aviso}</Aviso>}
      {reservadaSinDatos && (
        <p className="rounded-lg border border-reservada/30 bg-reservada/5 p-3 text-sm">
          Reservada <b>sin datos</b>: no figura a nombre de nadie. Ponla a nombre del cliente para que la reserva tenga dueño.
        </p>
      )}
      {puedeReservar && (
        <Button variante={h.estado === 'DESOCUPADA' || reservadaSinDatos ? 'primario' : 'secundario'} onClick={() => { setAviso(null); setCajon('reservar'); }}>
          {reservadaSinDatos ? 'Poner a nombre de un cliente' : 'Reservar a nombre de un cliente'}
        </Button>
      )}
      {checkinDeReserva && (
        <Button variante="primario" onClick={() => { setAviso(null); setCajon('checkin-reserva'); }}>Check-in de la reserva</Button>
      )}
      <CorregirSalida habitacionId={h.id} estado={h.estado} onReabierta={() => setCajon('estancia')} />

      {puedeCambiar ? (
        <div className="flex flex-col gap-2">
          <span className="text-xs tracking-widest text-tinta-suave uppercase">Cambiar estado</span>
          <input
            id="motivo"
            className="h-9 rounded-lg border border-borde px-3 text-sm"
            placeholder="Motivo (opcional), ej. limpieza terminada"
            value={motivo}
            onChange={(ev) => setMotivo(ev.target.value)}
          />
          <div className="flex flex-wrap gap-2">
            {h.siguientes.map((s) => (
              <Button key={s} onClick={() => cambiar.mutate(s)} disabled={cambiar.isPending}>
                <span className={clsx('h-2 w-2 rounded-full', ESTILO_ESTADO[s].punto)} />
                {s === 'RESERVADA' && h.estado === 'DESOCUPADA' ? 'Marcar reservada (sin datos)' : accionHacia(s)}
              </Button>
            ))}
          </div>
          {h.estado === 'OCUPADA' && puede(sesion, 'estancia.checkout') && (
            <Button variante="primario" onClick={() => setCajon('estancia')}>Ver estadía: cobro y check-out</Button>
          )}
          {onTiendita && h.estado === 'OCUPADA' && h.estancia && puede(sesion, 'estancia.checkout') && (
            <Button onClick={() => onTiendita(h.estancia!.id)}>Tiendita: bebidas, snacks y más</Button>
          )}
          {['DESOCUPADA', 'RESERVADA', 'CONFIRMADA'].includes(h.estado) && !h.reserva && puede(sesion, 'estancia.checkin') && (
            <Button onClick={() => setCajon('checkin')}>Check-in directo (sin reserva)</Button>
          )}
          {cambiar.error && <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{cambiar.error.message}</p>}
        </div>
      ) : (
        <p className="text-sm text-tinta-suave">Tu rol solo puede consultar esta habitación.</p>
      )}

      <div className="flex flex-col gap-2">
        <span className="text-xs tracking-widest text-tinta-suave uppercase">Historial de estados</span>
        {historial.data?.length === 0 && <p className="text-sm text-tinta-suave">Sin cambios registrados.</p>}
        <ol className="flex flex-col gap-2">
          {historial.data?.slice(0, 6).map((x) => (
            <li key={x.id} className="flex flex-col border-l-2 border-borde pl-3 text-sm">
              <span>
                {x.desde ? ESTILO_ESTADO[x.desde].etiqueta : '—'} → <b>{ESTILO_ESTADO[x.hacia].etiqueta}</b>
              </span>
              <span className="text-xs text-tinta-suave">
                {hora(x.fecha)} · {x.usuario ?? 'sistema'}{x.motivo ? ` · ${x.motivo}` : ''}
              </span>
            </li>
          ))}
        </ol>
      </div>
      <CajonEstancia habitacionId={cajon === 'estancia' ? h.id : null} numero={h.numero} onCerrar={() => setCajon(null)} />
      <CajonCheckinDirecto habitacion={cajon === 'checkin' && h.tipoId ? { id: h.id, numero: h.numero, tipoId: h.tipoId, capacidad: h.capacidad + 2 } : null} onCerrar={() => setCajon(null)} />
      <PanelLateral titulo={`Reservar la ${h.numero}`} abierto={cajon === 'reservar'} onCerrar={() => setCajon(null)}>
        {cajon === 'reservar' && (
          <PanelNuevaReserva
            inicial={{ habitacionId: h.id, llegada: hoyLima() }}
            onListo={(r) => { setCajon(null); setAviso(`Reserva ${r.codigo} a nombre de ${r.cliente.nombre}.`); qc.invalidateQueries({ queryKey: ['tablero'] }); }}
          />
        )}
      </PanelLateral>
      <PanelLateral titulo={`Check-in de la reserva ${h.reserva?.codigo ?? ''}`} abierto={cajon === 'checkin-reserva'} onCerrar={() => setCajon(null)}>
        {cajon === 'checkin-reserva' && h.reserva && <CheckinDeLaReserva reservaId={h.reserva.id} onHecho={(cobrar) => setCajon(cobrar ? 'estancia' : null)} />}
      </PanelLateral>
    </Card>
  );
}

/** Check-in desde el tablero de la reserva de hoy: los datos de quien reservó pasan a la habitación. */
function CheckinDeLaReserva({ reservaId, onHecho }: { reservaId: number; onHecho: (cobrar: boolean) => void }) {
  const op = useOperacion().data;
  const r = useQuery({ queryKey: ['reservas', 'detalle', reservaId], queryFn: () => api<Reserva>(`/reservas/${reservaId}`) });
  if (r.error) return <Aviso>{r.error.message}</Aviso>;
  if (!r.data) return <p className="text-sm text-tinta-suave">Cargando la reserva…</p>;
  const cobraAlIngreso = !!op?.cobroAlIngreso && Number(r.data.saldo) > 0;
  return <CheckinReserva r={r.data} cobraAlIngreso={cobraAlIngreso} onHecho={() => onHecho(cobraAlIngreso)} />;
}

export function TableroPage() {
  const [filtro, setFiltro] = useState<Estado | null>(null);
  const [selId, setSelId] = useState<number | null>(null);
  /** Tiendita abierta; con la estadía de la habitación desde la que se abrió. */
  const [tiendita, setTiendita] = useState<null | { estanciaId?: number }>(null);
  const { data: sesion } = useSesion();
  const alertasPrecios = useAlertasTarifas();
  const hayTiendita = useOperacion().data?.vendeConsumos === true;
  const { data, isLoading, error, dataUpdatedAt } = useQuery({
    queryKey: ['tablero'],
    queryFn: () => api<Tablero>('/hospedaje/tablero'),
    refetchInterval: 60_000, // respaldo: los cambios llegan por el flujo en vivo (S-05 D6)
  });
  const conexion = useTableroEnVivo(); // RF-RES-05: el tablero se actualiza solo, sin recargar la página
  const enVivo = conexion === 'en-vivo';
  const todas = data?.pisos.flatMap((p) => p.habitaciones) ?? [];
  const sel = todas.find((h) => h.id === selId) ?? null;
  const total = todas.length;
  const ocupadas = data?.resumen.OCUPADA ?? 0;
  const alertas = todas.filter((h) => h.estancia?.alerta).length;
  const limpiezasDemoradas = todas.filter((h) => h.limpieza && h.estadoDesde && (Date.now() - Date.parse(h.estadoDesde)) / 60_000 > h.limpieza.esperados).length;

  return (
    <div className="flex flex-col gap-6">
      {totalAlertas(alertasPrecios.data) > 0 && (
        <Link to="/configuracion/hotel?pestana=tarifas" className="flex items-center justify-between gap-3 rounded-lg border border-ocupada/40 bg-ocupada/5 px-4 py-2.5 text-sm hover:bg-ocupada/10">
          <span><b className="text-ocupada">⚠ Precios por revisar:</b> {totalAlertas(alertasPrecios.data)} {totalAlertas(alertasPrecios.data) === 1 ? 'precio falta o vence' : 'precios faltan o vencen'} en los próximos 30 días. Sin precio no se puede vender esa habitación en ese turno.</span>
          <span className="font-semibold whitespace-nowrap text-acento">Revisar tarifas →</span>
        </Link>
      )}
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="text-xs text-tinta-suave">Hotel / Tablero</div>
          <h1 className="text-2xl font-bold">Tablero de habitaciones</h1>
        </div>
        <div className="flex flex-wrap items-center gap-4">
        {hayTiendita && puede(sesion, 'estancia.checkout') && (
          <Button variante="primario" className="h-11 px-5" onClick={() => setTiendita({})}>
            <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 9l1.5-5h15L21 9M3 9h18M3 9v11h18V9M9 20v-6h6v6" /></svg>
            Tiendita
          </Button>
        )}
        <div className="flex items-center gap-1.5 text-xs text-tinta-suave" role="status">
          <span className={clsx('h-2 w-2 flex-none rounded-full', enVivo ? 'bg-desocupada' : 'bg-limpieza')} />
          <span className={clsx('font-semibold', enVivo ? 'text-desocupada' : 'text-limpieza')}>
            {{ 'en-vivo': 'En vivo', respaldo: 'Actualizando cada minuto', reconectando: 'Reconectando…', conectando: 'Conectando…' }[conexion]}
          </span>
          <span>· última lectura {dataUpdatedAt ? new Date(dataUpdatedAt).toLocaleTimeString('es-PE') : '—'}</span>
        </div>
        </div>
      </header>

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Card className="p-4"><div className="text-2xl font-bold tabular-nums">{total}</div><div className="text-xs text-tinta-suave">Habitaciones</div></Card>
        <Card className="p-4"><div className="text-2xl font-bold tabular-nums">{total ? Math.round((ocupadas / total) * 100) : 0}%</div><div className="text-xs text-tinta-suave">Ocupación ahora ({ocupadas} ocupadas)</div></Card>
        <Card className="p-4"><div className="text-2xl font-bold tabular-nums">{data?.resumen.DESOCUPADA ?? 0}</div><div className="text-xs text-tinta-suave">Disponibles para vender</div></Card>
        <Card className={clsx('p-4', alertas > 0 && 'border-ocupada/50 bg-ocupada/5')}><div className={clsx('text-2xl font-bold tabular-nums', alertas > 0 && 'text-ocupada')}>{alertas}</div><div className="text-xs text-tinta-suave">Salidas vencidas o por vencer{limpiezasDemoradas > 0 && <span className="font-semibold text-ocupada"> · {limpiezasDemoradas} {limpiezasDemoradas === 1 ? 'limpieza demorada' : 'limpiezas demoradas'}</span>}</div></Card>
      </div>

      <div className="flex flex-col gap-2">
        <span className="text-xs font-semibold tracking-widest text-tinta-suave uppercase">Ver solo</span>
        <div className="flex flex-wrap gap-2" role="group" aria-label="Filtrar por estado">
          <FichaFiltro activa={filtro === null} onClick={() => setFiltro(null)} cantidad={total}>Todas</FichaFiltro>
          {ESTADOS.map((s) => (
            <FichaFiltro key={s} activa={filtro === s} onClick={() => setFiltro(filtro === s ? null : s)} punto={ESTILO_ESTADO[s].punto} solido={ESTILO_ESTADO[s].solido} cantidad={data?.resumen[s] ?? 0}>
              {ESTILO_ESTADO[s].etiqueta}
            </FichaFiltro>
          ))}
        </div>
      </div>

      {isLoading && <p className="text-tinta-suave">Cargando habitaciones…</p>}
      {error && <p className="rounded-lg bg-red-50 px-3 py-2 text-red-700">{error.message}</p>}

      <div className={clsx('grid gap-6', sel && 'xl:grid-cols-[1fr_360px]')}>
        <div className="flex min-w-0 flex-col gap-6">
          {data?.pisos.map((p) => {
            const habs = p.habitaciones.filter((h) => !filtro || h.estado === filtro);
            if (!habs.length) return null;
            return (
              <section key={p.id} className="flex flex-col gap-3">
                <LeyendaPiso nombre={p.nombre} habitaciones={p.habitaciones} />
                <div className="grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-3">
                  {habs.map((h) => (
                    <TarjetaHabitacion key={h.id} h={h} seleccionada={h.id === selId} onClick={() => setSelId(h.id === selId ? null : h.id)} />
                  ))}
                </div>
              </section>
            );
          })}
        </div>
        {sel && <PanelHabitacion key={sel.id} h={sel} onCerrar={() => setSelId(null)} onTiendita={hayTiendita ? (estanciaId) => setTiendita({ estanciaId }) : undefined} />}
      </div>
      <PanelTiendita
        key={tiendita?.estanciaId ?? 'tablero'}
        abierto={hayTiendita && tiendita !== null}
        estanciaInicial={tiendita?.estanciaId}
        onCerrar={() => setTiendita(null)}
        ocupadas={todas.filter((h) => h.estancia).map((h) => ({ estanciaId: h.estancia!.id, numero: h.numero, huesped: h.estancia!.huesped }))}
      />
    </div>
  );
}
