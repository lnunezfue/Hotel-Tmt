import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import clsx from 'clsx';
import { api } from '../lib/api';
import { puede, useSesion } from '../features/auth/sesion';
import { Card } from '../components/ui/Card';
import { Button } from '../components/ui/Button';
import { Aviso, Campo, Entrada, Selector } from '../components/ui/form';
import { VistaGrafico } from '../features/reportes/Graficos';
import { agruparGraficos, consulta, rangoRapido, RANGOS, valorTexto, type EntradaCatalogo, type RangoRapido, type Reporte, type Tabla, type Tarjeta } from '../features/reportes/reporte';
import { API_BASE } from '../lib/api/base';

const DEMO = import.meta.env.VITE_DEMO === '1';
const ESTADOS_RESERVA = ['PENDIENTE', 'CONFIRMADA', 'EN_CURSO', 'FINALIZADA', 'CANCELADA', 'NO_SHOW'];
const TIPOS_COMPROBANTE = [['BOLETA', 'Boleta'], ['FACTURA', 'Factura'], ['INTERNO', 'Interno'], ['NOTA_CREDITO', 'Nota de crédito']];

/** Qué filtros propios muestra cada reporte, además del rango de fechas. */
const FILTROS: Record<string, Array<'canal' | 'tipo' | 'estado' | 'cajero' | 'extranjeros'>> = {
  ventas: ['tipo', 'canal'],
  'ventas-detalle': ['tipo', 'canal'],
  reservas: ['canal', 'estado'],
  'libro-huespedes': ['extranjeros'],
  'liquidacion-cajero': ['cajero'],
};

interface Filtros { desde: string; hasta: string; canalId: string; tipo: string; estado: string; usuarioId: string; soloExtranjeros: boolean }

function VistaTarjeta({ t }: { t: Tarjeta }) {
  const v = t.variacion;
  return (
    <Card className="flex flex-col gap-1 p-4">
      <div className="text-xs text-tinta-suave">{t.etiqueta}</div>
      <div className="text-2xl font-bold tabular-nums">{valorTexto(t.tipo, t.valor)}</div>
      {v !== undefined && v !== null && (
        <div className="text-xs text-tinta-suave">
          <span className={clsx('font-semibold tabular-nums', v > 0 ? 'text-desocupada' : v < 0 ? 'text-ocupada' : 'text-tinta-suave')}>
            {v > 0 ? '▲' : v < 0 ? '▼' : '='} {Math.abs(v).toLocaleString('es-PE', { maximumFractionDigits: 1 })} %
          </span>{' '}
          contra el periodo anterior
        </div>
      )}
    </Card>
  );
}

function VistaTabla({ t, titulo }: { t: Tabla; titulo?: string }) {
  const derecha = (tipo: string) => ['numero', 'moneda', 'porcentaje'].includes(tipo);
  return (
    <Card className="overflow-x-auto">
      {titulo && <h3 className="border-b border-borde px-4 py-3 font-semibold">{titulo}</h3>}
      {t.filas.length === 0 ? (
        <p className="px-4 py-6 text-sm text-tinta-suave">No hay registros con estos filtros.</p>
      ) : (
        <table className="w-full text-sm">
          <thead className="bg-fondo text-left text-xs tracking-wide text-tinta-suave uppercase">
            <tr>{t.columnas.map((c) => <th key={c.clave} className={clsx('px-4 py-2 whitespace-nowrap', derecha(c.tipo) && 'text-right')}>{c.titulo}</th>)}</tr>
          </thead>
          <tbody>
            {t.filas.map((f, i) => (
              <tr key={i} className="border-t border-borde">
                {t.columnas.map((c) => <td key={c.clave} className={clsx('px-4 py-2', derecha(c.tipo) && 'text-right tabular-nums', c.tipo === 'fechahora' && 'whitespace-nowrap')}>{valorTexto(c.tipo, f[c.clave])}</td>)}
              </tr>
            ))}
          </tbody>
          {t.totales && (
            <tfoot>
              <tr className="border-t-2 border-tinta/20 font-semibold">
                {t.columnas.map((c, i) => (
                  <td key={c.clave} className={clsx('px-4 py-2', derecha(c.tipo) && 'text-right tabular-nums')}>
                    {t.totales![c.clave] !== undefined ? valorTexto(c.tipo, t.totales![c.clave]) : i === 0 ? 'Total' : ''}
                  </td>
                ))}
              </tr>
            </tfoot>
          )}
        </table>
      )}
    </Card>
  );
}

/** Reportes de la sucursal (spec S-13): lo mismo que se ve aquí es lo que baja en Excel o se imprime en PDF. */
export function ReportesPage() {
  const { data: sesion } = useSesion();
  const catalogo = useQuery({ queryKey: ['reportes', 'catalogo'], queryFn: () => api<EntradaCatalogo[]>('/reportes') });
  const canales = useQuery({ queryKey: ['reservas', 'canales'], queryFn: () => api<Array<{ id: number; nombre: string }>>('/hospedaje/canales') });
  const usuarios = useQuery({ queryKey: ['usuarios'], queryFn: () => api<Array<{ id: number; username: string; nombre: string }>>('/organizacion/usuarios'), enabled: puede(sesion, 'usuario.ver') });
  const [codigo, setCodigo] = useState('indicadores');
  const [rapido, setRapido] = useState<RangoRapido | ''>('7d');
  const [f, setF] = useState<Filtros>(() => ({ ...rangoRapido('7d'), canalId: '', tipo: '', estado: '', usuarioId: '', soloExtranjeros: false }));

  const meta = catalogo.data?.find((c) => c.codigo === codigo);
  const propios = FILTROS[codigo] ?? [];
  const q = consulta({
    ...(meta?.rango !== false && { desde: f.desde, hasta: f.hasta }),
    ...(propios.includes('canal') && { canalId: f.canalId }),
    ...(propios.includes('tipo') && { tipo: f.tipo }),
    ...(propios.includes('estado') && { estado: f.estado }),
    ...(propios.includes('cajero') && { usuarioId: f.usuarioId }),
    ...(propios.includes('extranjeros') && { soloExtranjeros: f.soloExtranjeros }),
  });
  const rangoValido = f.desde !== '' && f.hasta !== '' && f.desde <= f.hasta;
  const reporte = useQuery({ queryKey: ['reportes', codigo, q], queryFn: () => api<Reporte>(`/reportes/${codigo}${q}`), enabled: !!meta && rangoValido });
  const graficos = useMemo(() => agruparGraficos(reporte.data?.series), [reporte.data]);
  const r = reporte.data;

  const elegirRapido = (id: RangoRapido) => { setRapido(id); setF({ ...f, ...rangoRapido(id) }); };
  const fecha = (k: 'desde' | 'hasta', v: string) => { setRapido(''); setF({ ...f, [k]: v }); };

  return (
    <div className="flex flex-col gap-6">
      <header className="no-imprimir">
        <div className="text-xs text-tinta-suave">Hotel / Reportes</div>
        <h1 className="text-2xl font-bold">Reportes</h1>
      </header>
      {catalogo.error && <Aviso>{DEMO ? 'Los reportes necesitan la API real: en la demostración no hay datos para calcularlos.' : catalogo.error.message}</Aviso>}

      <div className="grid gap-6 xl:grid-cols-[260px_1fr]">
        <Campo etiqueta="Reporte" className="no-imprimir max-w-sm xl:hidden">
          <Selector value={codigo} onChange={(e) => setCodigo(e.target.value)}>
            {catalogo.data?.map((c) => <option key={c.codigo} value={c.codigo}>{c.titulo}</option>)}
          </Selector>
        </Campo>
        <nav aria-label="Reportes disponibles" className="no-imprimir hidden flex-col gap-1 xl:flex">
          {catalogo.data?.map((c) => (
            <button
              key={c.codigo}
              onClick={() => setCodigo(c.codigo)}
              aria-current={c.codigo === codigo ? 'page' : undefined}
              className={clsx('rounded-lg px-3 py-2 text-left', c.codigo === codigo ? 'bg-white font-semibold shadow-sm ring-1 ring-borde' : 'hover:bg-white/60')}
            >
              <div className="text-sm">{c.titulo}</div>
              <div className="text-xs font-normal text-tinta-suave">{c.descripcion}</div>
            </button>
          ))}
        </nav>

        <div className="flex min-w-0 flex-col gap-4">
          <Card className="no-imprimir flex flex-wrap items-end gap-3 p-4">
            {meta?.rango !== false && (
              <>
                <Campo etiqueta="Periodo" className="w-44">
                  <Selector value={rapido} onChange={(e) => e.target.value && elegirRapido(e.target.value as RangoRapido)}>
                    {rapido === '' && <option value="">Personalizado</option>}
                    {RANGOS.map((x) => <option key={x.id} value={x.id}>{x.texto}</option>)}
                  </Selector>
                </Campo>
                <Campo etiqueta="Desde" className="w-40"><Entrada type="date" value={f.desde} max={f.hasta} onChange={(e) => fecha('desde', e.target.value)} /></Campo>
                <Campo etiqueta="Hasta" className="w-40"><Entrada type="date" value={f.hasta} min={f.desde} onChange={(e) => fecha('hasta', e.target.value)} /></Campo>
              </>
            )}
            {propios.includes('tipo') && (
              <Campo etiqueta="Comprobante" className="w-40">
                <Selector value={f.tipo} onChange={(e) => setF({ ...f, tipo: e.target.value })}>
                  <option value="">Todos</option>
                  {TIPOS_COMPROBANTE.map(([v, t]) => <option key={v} value={v}>{t}</option>)}
                </Selector>
              </Campo>
            )}
            {propios.includes('canal') && (
              <Campo etiqueta="Canal" className="w-44">
                <Selector value={f.canalId} onChange={(e) => setF({ ...f, canalId: e.target.value })}>
                  <option value="">Todos</option>
                  {canales.data?.map((c) => <option key={c.id} value={c.id}>{c.nombre}</option>)}
                </Selector>
              </Campo>
            )}
            {propios.includes('estado') && (
              <Campo etiqueta="Estado" className="w-40">
                <Selector value={f.estado} onChange={(e) => setF({ ...f, estado: e.target.value })}>
                  <option value="">Todos</option>
                  {ESTADOS_RESERVA.map((x) => <option key={x} value={x}>{x.replace('_', ' ').toLowerCase()}</option>)}
                </Selector>
              </Campo>
            )}
            {propios.includes('cajero') && usuarios.data && (
              <Campo etiqueta="Cajero" className="w-48">
                <Selector value={f.usuarioId} onChange={(e) => setF({ ...f, usuarioId: e.target.value })}>
                  <option value="">Todos</option>
                  {usuarios.data.map((u) => <option key={u.id} value={u.id}>{u.nombre}</option>)}
                </Selector>
              </Campo>
            )}
            {propios.includes('extranjeros') && (
              <label className="flex h-9 items-center gap-2 text-sm">
                <input type="checkbox" checked={f.soloExtranjeros} onChange={(e) => setF({ ...f, soloExtranjeros: e.target.checked })} />
                Solo no domiciliados (extranjeros)
              </label>
            )}
            <div className="ml-auto flex gap-2">
              {DEMO ? (
                <Button disabled title="Necesita la API real">Descargar Excel</Button>
              ) : (
                <a
                  href={`${API_BASE}/reportes/${codigo}/xlsx${q}`}
                  className={clsx('inline-flex h-9 items-center rounded-lg border border-borde bg-white px-4 text-sm font-medium hover:bg-fondo', !r && 'pointer-events-none opacity-50')}
                  aria-disabled={!r}
                >
                  Descargar Excel
                </a>
              )}
              <Button disabled={!r} onClick={() => window.print()}>Imprimir / PDF</Button>
            </div>
          </Card>
          {!rangoValido && meta?.rango !== false && <Aviso>La fecha final no puede ser anterior a la inicial.</Aviso>}
          {reporte.error && <Aviso>{reporte.error.message}</Aviso>}
          {reporte.isFetching && !r && <p className="text-sm text-tinta-suave">Calculando…</p>}

          {r && (
            <section className={clsx('imprimible flex flex-col gap-4', reporte.isFetching && 'opacity-60')} aria-busy={reporte.isFetching}>
              <div className="flex flex-wrap items-end justify-between gap-2">
                <div>
                  <h2 className="text-xl font-bold">{r.titulo}</h2>
                  <p className="text-sm text-tinta-suave">
                    {r.sucursal}
                    {r.filtros.map((x) => <span key={x.etiqueta}> · {x.etiqueta}: {x.valor.replace(/\d{4}-\d{2}-\d{2}/g, (d) => valorTexto('fecha', d))}</span>)}
                  </p>
                </div>
                <p className="text-xs text-tinta-suave">Generado {valorTexto('fechahora', r.generado)}</p>
              </div>

              {r.tarjetas && r.tarjetas.length > 0 && (
                <div className="grid grid-cols-[repeat(auto-fill,minmax(170px,1fr))] gap-3">
                  {r.tarjetas.map((t) => <VistaTarjeta key={t.etiqueta} t={t} />)}
                </div>
              )}

              {graficos.length > 0 && (
                <div className="grid items-start gap-4 lg:grid-cols-2">
                  {graficos.map((g) => <Card key={g.titulo} className="p-4"><VistaGrafico g={g} /></Card>)}
                </div>
              )}

              <VistaTabla t={r} />
              {r.secciones?.map((s) => <VistaTabla key={s.titulo} t={s} titulo={s.titulo} />)}
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
