import { StrictMode, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, HashRouter, Navigate, Route, Routes } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import './index.css';
import { Layout } from './components/Layout';
import { LoginPage } from './pages/LoginPage';
import { TableroPage } from './pages/TableroPage';
import { GerenciaPage } from './pages/GerenciaPage';
import { VentasPage } from './pages/VentasPage';
import { ReservasPage } from './pages/ReservasPage';
import { PlanoPage } from './pages/PlanoPage';
import { CajaPage } from './pages/CajaPage';
import { ClientesPage } from './pages/ClientesPage';
import { LibroHuespedesPage } from './pages/LibroHuespedesPage';
import { SeriesPage } from './pages/SeriesPage';
import { UsuariosPage } from './pages/UsuariosPage';
import { ConfiguracionHotelPage } from './pages/ConfiguracionHotelPage';
import { CambiarClavePage } from './pages/CambiarClavePage';
import { ReportesPage } from './pages/ReportesPage';
import { CajasPage } from './pages/CajasPage';
import { EmpresaPage } from './pages/EmpresaPage';
import { ProductosPage } from './pages/ProductosPage';
import { ComprasPage } from './pages/ComprasPage';
import { InventarioPage } from './pages/InventarioPage';
import { puede, useSesion } from './features/auth/sesion';
import { alCerrarSesion } from './lib/api';
import { AvisoDemo } from './demo/AvisoDemo';

const DEMO = import.meta.env.VITE_DEMO === '1';
/** La demo web se sirve como archivos estáticos: rutas con # para que recargar no dé 404. */
const Router = DEMO ? HashRouter : BrowserRouter;

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: 1, refetchOnWindowFocus: true } } });

// Sesión terminada sin posibilidad de renovar: se limpia la caché y se lleva al ingreso con el motivo.
alCerrarSesion((motivo) => {
  queryClient.setQueryData(['sesion'], null);
  queryClient.clear();
  const destino = '/login' + (motivo ? '?motivo=' + encodeURIComponent(motivo) : '');
  if (DEMO) {
    if (!location.hash.startsWith('#/login')) location.replace('#' + destino);
  } else if (location.pathname !== '/login') location.replace(destino);
});

/** Rutas protegidas según la sesión y el permiso del rol (la API vuelve a verificar cada acción). */
function Protegida({ children, permiso }: { children: ReactNode; permiso?: string | string[] }) {
  const { data: sesion, isLoading } = useSesion();
  if (isLoading) return <div className="p-8 text-tinta-suave">Cargando…</div>;
  if (!sesion) return <Navigate to="/login" replace />;
  if (sesion.debeCambiarClave) return <CambiarClavePage obligatoria />;
  if (permiso && ![permiso].flat().some((p) => puede(sesion, p))) return <Navigate to="/" replace />;
  return <>{children}</>;
}

/** Gerencia entra a su panel; la operación, al tablero. */
function Inicio() {
  const { data: sesion } = useSesion();
  if (puede(sesion, 'reporte.ver') && !puede(sesion, 'estancia.checkin') && !puede(sesion, 'habitacion.gestionar')) return <Navigate to="/gerencia" replace />;
  return <TableroPage />;
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <Router>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route element={<Protegida><Layout /></Protegida>}>
            <Route index element={<Inicio />} />
            <Route path="tablero" element={<TableroPage />} />
            <Route path="ventas" element={<Protegida permiso={['comprobante.emitir', 'reporte.ver', 'caja.abrir']}><VentasPage /></Protegida>} />
            <Route path="gerencia" element={<Protegida permiso="reporte.ver"><GerenciaPage /></Protegida>} />
            <Route path="plano" element={<PlanoPage />} />
            <Route path="caja" element={<Protegida permiso="caja.abrir"><CajaPage /></Protegida>} />
            <Route path="reservas" element={<Protegida permiso="reserva.ver"><ReservasPage /></Protegida>} />
            <Route path="clientes" element={<Protegida permiso={['reserva.ver', 'cliente.gestionar']}><ClientesPage /></Protegida>} />
            <Route path="libro-huespedes" element={<Protegida permiso={['estancia.checkin', 'reporte.ver']}><LibroHuespedesPage /></Protegida>} />
            <Route path="reportes" element={<Protegida permiso="reporte.ver"><ReportesPage /></Protegida>} />
            <Route path="compras" element={<Protegida permiso={['compra.registrar', 'inventario.gestionar']}><ComprasPage /></Protegida>} />
            <Route path="inventario" element={<Protegida permiso={['compra.registrar', 'inventario.gestionar']}><InventarioPage /></Protegida>} />
            <Route path="configuracion/productos" element={<Protegida permiso={['config.empresa', 'inventario.gestionar']}><ProductosPage /></Protegida>} />
            <Route path="configuracion/empresa" element={<Protegida permiso="config.empresa"><EmpresaPage /></Protegida>} />
            <Route path="configuracion/cajas" element={<Protegida permiso="config.empresa"><CajasPage /></Protegida>} />
            <Route path="configuracion/series" element={<Protegida permiso="config.empresa"><SeriesPage /></Protegida>} />
            <Route path="usuarios" element={<Protegida permiso="usuario.ver"><UsuariosPage /></Protegida>} />
            <Route path="configuracion/hotel" element={<Protegida permiso="habitacion.gestionar"><ConfiguracionHotelPage /></Protegida>} />
            <Route path="mi-clave" element={<CambiarClavePage />} />
          </Route>
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </Router>
      {DEMO && <AvisoDemo />}
    </QueryClientProvider>
  </StrictMode>,
);
