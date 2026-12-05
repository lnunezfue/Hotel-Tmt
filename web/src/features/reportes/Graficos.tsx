import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { maximoEje, valorEje, valorTexto, type Grafico, type Serie, type TipoColumna } from './reporte';
import { fechaCorta } from '../hospedaje/formato';

/**
 * Gráficos SVG de los reportes (skill dataviz): marcas finas, un solo eje, rejilla tenue, tooltip al pasar el mouse,
 * leyenda solo con 2+ series. Paleta validada contra el fondo blanco: azul = serie principal / este periodo,
 * naranja = periodo anterior. El texto va siempre en los tonos de tinta, nunca en el color de la serie.
 */
export const COLORES = ['#2a78d6', '#eb6834'];

const H = 220;
const M = { arriba: 12, derecha: 16, abajo: 28, izquierda: 64 };
const ALTO = H - M.arriba - M.abajo;

/** Ancho real del contenedor: el SVG se dibuja a 1:1 para que el texto no se encoja con el gráfico. */
function useAncho() {
  const ref = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(560);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(280, Math.round(e.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return { ref, W: w, ANCHO: w - M.izquierda - M.derecha };
}
const TINTA_SUAVE = '#5b6782';
const REJILLA = '#e6e9f0';

const etiquetaX = (x: string) => (/^\d{4}-\d{2}-\d{2}$/.test(x) ? fechaCorta(x).slice(0, 5) : x);

function Tooltip({ izquierda, arriba, children }: { izquierda: number; arriba: number; children: ReactNode }) {
  const derecha = izquierda > 60;
  return (
    <div
      role="tooltip"
      className="pointer-events-none absolute z-10 min-w-36 rounded-lg border border-borde bg-white px-3 py-2 text-xs shadow-md"
      style={{ top: `${arriba}%`, ...(derecha ? { right: `${100 - izquierda + 2}%` } : { left: `${izquierda + 2}%` }) }}
    >
      {children}
    </div>
  );
}

function Leyenda({ series }: { series: Serie[] }) {
  if (series.length < 2) return null;
  return (
    <div className="flex flex-wrap gap-4 text-xs text-tinta-suave">
      {series.map((s, i) => (
        <span key={s.nombre} className="inline-flex items-center gap-1.5">
          <span className="inline-block h-0.5 w-4 rounded" style={{ background: COLORES[i] }} />
          {s.nombre}
        </span>
      ))}
    </div>
  );
}

/** Rejilla horizontal con 4 divisiones y etiquetas del eje Y. */
function EjeY({ max, tipo, W }: { max: number; tipo: TipoColumna; W: number }) {
  return (
    <g>
      {[0, 0.25, 0.5, 0.75, 1].map((f) => {
        const y = M.arriba + ALTO * (1 - f);
        return (
          <g key={f}>
            <line x1={M.izquierda} x2={W - M.derecha} y1={y} y2={y} stroke={f === 0 ? '#c9cfdb' : REJILLA} strokeWidth={1} />
            <text x={M.izquierda - 8} y={y + 4} textAnchor="end" fontSize={11} fill={TINTA_SUAVE}>{valorEje(tipo, max * f)}</text>
          </g>
        );
      })}
    </g>
  );
}

function EtiquetasX({ xs, posicion }: { xs: string[]; posicion: (i: number) => number }) {
  const paso = Math.max(1, Math.ceil(xs.length / 8));
  const ultimo = xs.length - 1;
  // Cada `paso` etiquetas, y la última si no queda pegada a la anterior.
  const visible = (i: number) => i % paso === 0 || (i === ultimo && ultimo % paso >= paso / 2);
  return (
    <g>
      {xs.map((x, i) => visible(i) ? (
        <text key={x + i} x={posicion(i)} y={H - 8} textAnchor="middle" fontSize={11} fill={TINTA_SUAVE}>{etiquetaX(x)}</text>
      ) : null)}
    </g>
  );
}

function Lineas({ g }: { g: Grafico }) {
  const { ref, W, ANCHO } = useAncho();
  const [activo, setActivo] = useState<number | null>(null);
  const xs = g.series[0].puntos.map((p) => p.x);
  const max = maximoEje(Math.max(...g.series.flatMap((s) => s.puntos.map((p) => p.y)), 0));
  const px = (i: number) => M.izquierda + (xs.length < 2 ? ANCHO / 2 : (ANCHO * i) / (xs.length - 1));
  const py = (v: number) => M.arriba + ALTO * (1 - v / max);
  const mover = (e: React.MouseEvent<SVGRectElement>) => {
    const r = e.currentTarget.ownerSVGElement!.getBoundingClientRect();
    const x = ((e.clientX - r.left) / r.width) * W;
    const i = Math.round(((x - M.izquierda) / ANCHO) * (xs.length - 1));
    setActivo(Math.max(0, Math.min(xs.length - 1, i)));
  };
  return (
    <div ref={ref} className="relative">
      <svg viewBox={`0 0 ${W} ${H}`} width={W} height={H} className="block max-w-full" role="img" aria-label={g.titulo}>
        <EjeY max={max} tipo={g.tipo} W={W} />
        <EtiquetasX xs={xs} posicion={px} />
        {activo !== null && <line x1={px(activo)} x2={px(activo)} y1={M.arriba} y2={M.arriba + ALTO} stroke="#9aa3b5" strokeWidth={1} />}
        {g.series.map((s, k) => (
          <polyline key={s.nombre} fill="none" stroke={COLORES[k]} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" points={s.puntos.map((p, i) => `${px(i)},${py(p.y)}`).join(' ')} />
        ))}
        {activo !== null && g.series.map((s, k) => s.puntos[activo] && (
          <circle key={s.nombre} cx={px(activo)} cy={py(s.puntos[activo].y)} r={4.5} fill={COLORES[k]} stroke="#fff" strokeWidth={2} />
        ))}
        <rect x={M.izquierda - 10} y={M.arriba} width={ANCHO + 20} height={ALTO} fill="transparent" onMouseMove={mover} onMouseLeave={() => setActivo(null)} />
      </svg>
      {activo !== null && (
        <Tooltip izquierda={(px(activo) / W) * 100} arriba={4}>
          <div className="mb-1 font-semibold text-tinta">{etiquetaX(xs[activo])}</div>
          {g.series.map((s, k) => (
            <div key={s.nombre} className="flex items-center justify-between gap-3 text-tinta-suave">
              <span className="inline-flex items-center gap-1.5"><span className="inline-block h-2 w-2 rounded-full" style={{ background: COLORES[k] }} />{s.nombre}</span>
              <b className="text-tinta tabular-nums">{valorTexto(s.tipo, s.puntos[activo]?.y ?? null)}</b>
            </div>
          ))}
        </Tooltip>
      )}
    </div>
  );
}

/** Columna con extremo de dato redondeado (4px) y base recta sobre el eje. */
function columna(x: number, y: number, w: number, base: number) {
  const r = Math.min(4, w / 2, Math.max(0, base - y));
  return `M${x},${base}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${base}Z`;
}

function Columnas({ g }: { g: Grafico }) {
  const { ref, W, ANCHO } = useAncho();
  const [activo, setActivo] = useState<number | null>(null);
  const s = g.series[0];
  const max = maximoEje(Math.max(...s.puntos.map((p) => p.y), 0));
  const banda = ANCHO / s.puntos.length;
  const w = Math.max(2, Math.min(24, banda - 2));
  const cx = (i: number) => M.izquierda + banda * i + banda / 2;
  const base = M.arriba + ALTO;
  return (
    <div ref={ref} className="relative">
      <svg viewBox={`0 0 ${W} ${H}`} width={W} height={H} className="block max-w-full" role="img" aria-label={g.titulo}>
        <EjeY max={max} tipo={g.tipo} W={W} />
        <EtiquetasX xs={s.puntos.map((p) => p.x)} posicion={cx} />
        {s.puntos.map((p, i) => {
          const y = M.arriba + ALTO * (1 - p.y / max);
          return (
            <g key={p.x} onMouseEnter={() => setActivo(i)} onMouseLeave={() => setActivo(null)}>
              <rect x={M.izquierda + banda * i} y={M.arriba} width={banda} height={ALTO} fill={activo === i ? '#f1f3f8' : 'transparent'} />
              {p.y > 0 && <path d={columna(cx(i) - w / 2, y, w, base)} fill={COLORES[0]} />}
            </g>
          );
        })}
      </svg>
      {activo !== null && (
        <Tooltip izquierda={(cx(activo) / W) * 100} arriba={4}>
          <div className="font-semibold text-tinta">{etiquetaX(s.puntos[activo].x)}</div>
          <div className="tabular-nums text-tinta">{valorTexto(s.tipo, s.puntos[activo].y)}</div>
        </Tooltip>
      )}
    </div>
  );
}

/** Barras horizontales por categoría, con el valor escrito al final (pocas barras: etiqueta directa). */
function Barras({ g }: { g: Grafico }) {
  const s = g.series[0];
  const max = Math.max(...s.puntos.map((p) => p.y), 0) || 1;
  return (
    <ul className="flex flex-col gap-2">
      {s.puntos.map((p) => (
        <li key={p.x} className="grid grid-cols-[minmax(90px,160px)_1fr_auto] items-center gap-3 text-sm" title={`${p.x}: ${valorTexto(s.tipo, p.y)}`}>
          <span className="truncate text-tinta-suave">{p.x}</span>
          <span className="h-4">
            <span className="block h-full rounded-r" style={{ width: `${Math.max(p.y > 0 ? 0.6 : 0, (p.y / max) * 100)}%`, background: COLORES[0] }} />
          </span>
          <span className="text-right font-medium tabular-nums">{valorTexto(s.tipo, p.y)}</span>
        </li>
      ))}
    </ul>
  );
}

/** Los datos del gráfico como tabla (accesibilidad y lectura exacta). */
function TablaDatos({ g }: { g: Grafico }) {
  const id = useId();
  return (
    <details className="text-xs text-tinta-suave">
      <summary className="cursor-pointer select-none">Ver datos</summary>
      <table className="mt-2 w-full" aria-describedby={id}>
        <thead><tr className="text-left"><th className="py-1 pr-3 font-medium" id={id}>{g.forma === 'barras' ? 'Categoría' : 'Día'}</th>{g.series.map((s) => <th key={s.nombre} className="py-1 pr-3 text-right font-medium">{s.nombre}</th>)}</tr></thead>
        <tbody>
          {g.series[0].puntos.map((p, i) => (
            <tr key={p.x} className="border-t border-borde"><td className="py-1 pr-3">{etiquetaX(p.x)}</td>{g.series.map((s) => <td key={s.nombre} className="py-1 pr-3 text-right tabular-nums text-tinta">{valorTexto(s.tipo, s.puntos[i]?.y ?? null)}</td>)}</tr>
          ))}
        </tbody>
      </table>
    </details>
  );
}

export function VistaGrafico({ g }: { g: Grafico }) {
  return (
    <figure className="flex min-w-0 flex-col gap-3">
      <figcaption className="flex flex-wrap items-baseline justify-between gap-2">
        <span className="font-semibold">{g.titulo}</span>
        <Leyenda series={g.series} />
      </figcaption>
      {g.forma === 'linea' ? <Lineas g={g} /> : g.forma === 'columnas' ? <Columnas g={g} /> : <Barras g={g} />}
      <TablaDatos g={g} />
    </figure>
  );
}
