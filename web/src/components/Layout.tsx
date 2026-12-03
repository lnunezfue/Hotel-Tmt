import { NavLink, Outlet } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import clsx from 'clsx';
import { api } from '../lib/api';
import { useInactividad } from '../features/auth/useInactividad';
import { AvisoInactividad } from './AvisoInactividad';
import { useCambiarSucursal, useLogout, useSesion, puede } from '../features/auth/sesion';

const iconos = {
  tablero: 'M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z',
  reservas: 'M4 6h16v14H4zM4 10h16M8 3v4M16 3v4',
  usuarios: 'M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM2 21c.8-3.6 3.6-6 7-6s6.2 2.4 7 6M16 3.5a4 4 0 0 1 0 7.5M18 14.5c2 .8 3.3 2.8 3.8 6.5',
  ventas: 'M6 3h12v18l-3-2-3 2-3-2-3 2zM9 8h6M9 12h6',
  caja: 'M3 7h18v13H3zM3 11h18',
  plano: 'M3 3h18v18H3zM3 10h7v11M10 3v4M14 10h7M14 10v11',
  hotel: 'M3 21h18M5 21V5l7-2 7 2v16M9 9h1M14 9h1M9 13h1M14 13h1M10 21v-4h4v4',
  clientes: 'M4 5h16v14H4zM8 10a2 2 0 1 0 4 0 2 2 0 1 0-4 0M6.5 16c.5-1.7 1.9-2.6 3.5-2.6s3 .9 3.5 2.6M15 9h3M15 12h3',
  reportes: 'M4 20V10M10 20V4M16 20v-7M22 20H2',
  productos: 'M3 9l1.5-5h15L21 9M3 9h18M3 9v11h18V9M9 20v-6h6v6',
  libro: 'M5 4h11a3 3 0 0 1 3 3v13H8a3 3 0 0 1-3-3zM5 17a3 3 0 0 1 3-3h11M9 8h6',
  gerencia: 'M4 20V10M10 20V4M16 20v-7M22 20H2',
  compras: 'M3 4h2l2.4 11.2a1 1 0 0 0 1 .8h9.2a1 1 0 0 0 1-.8L20 8H6.2M9 20a1 1 0 1 0 0-.01M17 20a1 1 0 1 0 0-.01',
  inventario: 'M21 8l-9-5-9 5v8l9 5 9-5zM3 8l9 5 9-5M12 13v8',
  empresa: 'M4 21V7l8-4 8 4v14M4 21h16M9 21v-5h6v5M9 10h.01M15 10h.01M12 10h.01',
};

function Icono({ d }: { d: string }) {
  return (
    <svg viewBox="0 0 24 24" className="h-4 w-4 flex-none" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d={d} />
    </svg>
  );
}

function Enlace({ to, icono, children, proximo }: { to: string; icono: string; children: string; proximo?: string }) {
  if (proximo) {
    return (
      <span className="hidden items-center gap-3 rounded-lg px-3 py-2 text-sm text-white/40 lg:flex" title={`Disponible en ${proximo}`}>
        <Icono d={icono} />
        {children}
        <span className="ml-auto font-mono text-[10px] tracking-wide">{proximo}</span>
      </span>
    );
  }
  return (
    <NavLink
      to={to}
      end
      className={({ isActive }) => clsx('flex flex-none items-center gap-3 whitespace-nowrap rounded-lg px-3 py-2 text-sm lg:whitespace-normal', isActive ? 'bg-lateral-activo font-semibold text-white' : 'text-white/75 hover:bg-white/5')}
    >
      <Icono d={icono} />
      {children}
    </NavLink>
  );
}

export function Layout() {
  const { data: sesion } = useSesion();
  const logout = useLogout();
  const cambiar = useCambiarSucursal();
  const { cierreEn, seguir } = useInactividad(sesion?.inactividadMin);
  // Gerencia (solo reportes) entra a su panel; el tablero queda como consulta
  const soloGerencia = puede(sesion, 'reporte.ver') && !puede(sesion, 'estancia.checkin') && !puede(sesion, 'habitacion.gestionar');
  const { data: empresa } = useQuery({ queryKey: ['empresa'], queryFn: () => api<{ razon_social: string; ruc: string; sunat_entorno: string }>('/organizacion/empresa') });
  const { data: sucursales } = useQuery({ queryKey: ['sucursales'], queryFn: () => api<Array<{ id: number; nombre: string }>>('/organizacion/sucursales') });
  // RF-SEG-07: administración ve el aviso desde 30 días antes de que venza el certificado digital
  const { data: certificado } = useQuery({
    queryKey: ['empresa', 'certificado-alerta'],
    queryFn: () => api<{ alerta: boolean; estado: 'VIGENTE' | 'POR_VENCER' | 'VENCIDO' | 'SIN_CERTIFICADO'; dias: number | null; vence: string | null }>('/empresa/certificados/alerta'),
    enabled: puede(sesion, 'config.empresa'),
    staleTime: 3_600_000,
  });

  return (
    <div className="grid min-h-full grid-cols-1 lg:grid-cols-[236px_1fr]">
      <aside className="no-imprimir flex flex-col gap-3 bg-lateral px-4 py-3 text-white lg:gap-6 lg:py-5">
        <div className="flex items-start justify-between gap-3">
          <div>
          <div className="text-[15px] font-semibold">{empresa?.razon_social ?? 'Hotel'}</div>
          <div className="text-xs text-white/60">RUC {empresa?.ruc}</div>
          {empresa?.sunat_entorno === 'BETA' && (
            <span className="mt-2 inline-block rounded bg-white/10 px-2 py-0.5 font-mono text-[10px] tracking-wider text-white/80">SUNAT · BETA</span>
          )}
          </div>
          {/* En pantallas chicas el pie del menú se oculta: aquí queda la salida */}
          <button className="text-xs text-white/70 underline-offset-2 hover:underline lg:hidden" onClick={() => logout.mutate()}>Cerrar sesión</button>
        </div>
        <nav className="-mx-1 flex gap-1 overflow-x-auto px-1 pb-1 lg:mx-0 lg:flex-col lg:overflow-visible lg:px-0 lg:pb-0" aria-label="Menú principal">
          {puede(sesion, 'reporte.ver') && (
            <>
              <span className="hidden px-3 pt-1 pb-1 text-[11px] tracking-widest text-white/45 uppercase lg:block">Gerencia</span>
              <Enlace to="/gerencia" icono={iconos.gerencia}>Panel gerencial</Enlace>
            </>
          )}
          <span className={clsx('hidden px-3 pb-1 text-[11px] tracking-widest text-white/45 uppercase lg:block', puede(sesion, 'reporte.ver') ? 'pt-3' : 'pt-1')}>Hotel</span>
          <Enlace to={soloGerencia ? '/tablero' : '/'} icono={iconos.tablero}>Tablero de habitaciones</Enlace>
          <Enlace to="/plano" icono={iconos.plano}>Plano del hotel</Enlace>
          {puede(sesion, 'reserva.ver') && <Enlace to="/reservas" icono={iconos.reservas}>Reservas</Enlace>}
          {(puede(sesion, 'reserva.ver') || puede(sesion, 'cliente.gestionar')) && <Enlace to="/clientes" icono={iconos.clientes}>Clientes</Enlace>}
          {(puede(sesion, 'estancia.checkin') || puede(sesion, 'reporte.ver')) && <Enlace to="/libro-huespedes" icono={iconos.libro}>Libro de huéspedes</Enlace>}
          {puede(sesion, 'caja.abrir') && <Enlace to="/caja" icono={iconos.caja}>Caja</Enlace>}
          {puede(sesion, 'reporte.ver') && <Enlace to="/reportes" icono={iconos.reportes}>Reportes</Enlace>}
          {(puede(sesion, 'comprobante.emitir') || puede(sesion, 'reporte.ver') || puede(sesion, 'caja.abrir')) && <Enlace to="/ventas" icono={iconos.ventas}>Ventas y comprobantes</Enlace>}
          {(puede(sesion, 'compra.registrar') || puede(sesion, 'inventario.gestionar')) && (
            <>
              <span className="hidden px-3 pt-3 pb-1 text-[11px] tracking-widest text-white/45 uppercase lg:block">Almacén</span>
              <Enlace to="/compras" icono={iconos.compras}>Compras</Enlace>
              <Enlace to="/inventario" icono={iconos.inventario}>Inventario</Enlace>
            </>
          )}
          {(puede(sesion, 'usuario.ver') || puede(sesion, 'habitacion.gestionar') || puede(sesion, 'config.empresa') || puede(sesion, 'inventario.gestionar')) && (
            <span className="hidden px-3 pt-3 pb-1 text-[11px] tracking-widest text-white/45 uppercase lg:block">Configuración</span>
          )}
          {puede(sesion, 'config.empresa') && <Enlace to="/configuracion/empresa" icono={iconos.empresa}>Empresa y sucursales</Enlace>}
          {puede(sesion, 'habitacion.gestionar') && <Enlace to="/configuracion/hotel" icono={iconos.hotel}>Hotel y tarifas</Enlace>}
          {puede(sesion, 'usuario.ver') && <Enlace to="/usuarios" icono={iconos.usuarios}>Usuarios y roles</Enlace>}
          {puede(sesion, 'config.empresa') && <Enlace to="/configuracion/series" icono={iconos.ventas}>Series de comprobantes</Enlace>}
          {(puede(sesion, 'config.empresa') || puede(sesion, 'inventario.gestionar')) && <Enlace to="/configuracion/productos" icono={iconos.productos}>Productos</Enlace>}
          {puede(sesion, 'config.empresa') && <Enlace to="/configuracion/cajas" icono={iconos.caja}>Cajas</Enlace>}
        </nav>
        <div className="mt-auto hidden flex-col gap-3 border-t border-white/10 pt-4 text-sm lg:flex">
          {sucursales && sucursales.length > 0 && (
            <label className="flex flex-col gap-1">
              <span className="text-[11px] tracking-widest text-white/45 uppercase">Sucursal</span>
              <select
                className="h-9 rounded-lg border border-white/15 bg-lateral-activo px-2 text-white"
                value={sesion?.sucursalId}
                disabled={sucursales.length < 2 || cambiar.isPending}
                onChange={(e) => cambiar.mutate(Number(e.target.value))}
              >
                {sucursales.map((s) => <option key={s.id} value={s.id}>{s.nombre}</option>)}
              </select>
            </label>
          )}
          <div>
            <div className="font-medium">{sesion?.nombre}</div>
            <div className="text-xs text-white/60">{sesion?.rol}</div>
          </div>
          <div className="flex flex-wrap gap-x-4 gap-y-1 whitespace-nowrap">
            <NavLink to="/mi-clave" className="text-xs text-white/70 underline-offset-2 hover:underline">Cambiar contraseña</NavLink>
            <button className="text-xs text-white/70 underline-offset-2 hover:underline" onClick={() => logout.mutate()}>Cerrar sesión</button>
          </div>
        </div>
      </aside>
      <main className="min-w-0 px-4 py-6 lg:px-8">
        {certificado?.alerta && (
          <div role="alert" className="no-imprimir mb-4 flex flex-wrap items-center gap-2 rounded-lg border border-amber-300 bg-amber-50 px-4 py-2 text-sm text-amber-900">
            <span>
              {certificado.estado === 'SIN_CERTIFICADO' ? 'La empresa emite en producción sin un certificado digital registrado.'
                : certificado.estado === 'VENCIDO' ? `El certificado digital venció el ${certificado.vence!.split('-').reverse().join('/')}: los comprobantes no se pueden firmar.`
                : `El certificado digital vence en ${certificado.dias} ${certificado.dias === 1 ? 'día' : 'días'} (${certificado.vence!.split('-').reverse().join('/')}). Renuévalo a tiempo.`}
            </span>
            <NavLink to="/configuracion/empresa" className="font-semibold underline-offset-2 hover:underline">Ver certificado</NavLink>
          </div>
        )}
        <Outlet />
      </main>
      {cierreEn !== null && <AvisoInactividad cierreEn={cierreEn} onSeguir={seguir} />}
    </div>
  );
}
