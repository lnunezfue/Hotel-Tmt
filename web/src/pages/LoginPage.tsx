import { useState, type FormEvent } from 'react';
import { Navigate, useSearchParams } from 'react-router';
import { useLogin, useSesion } from '../features/auth/sesion';
import { mensajeCierre } from '../features/auth/motivos';
import { Button } from '../components/ui/Button';

const DEMO = import.meta.env.VITE_DEMO === '1';
/** Los accesos rápidos solo existen con datos de ejemplo (demo web o desarrollo), nunca en producción. */
const ACCESOS_DE_EJEMPLO = DEMO || import.meta.env.DEV;
const CLAVE_EJEMPLO = 'Hotel2026!';
const ACCESOS = [
  { usuario: 'gerencia', rol: 'Gerencia', que: 'Indicadores y ventas de todas las sucursales' },
  { usuario: 'admin', rol: 'Administración', que: 'Todo el sistema: hotel, tarifas, usuarios' },
  { usuario: 'recepcion1', rol: 'Recepción', que: 'Check-in, cobro, reservas y caja' },
];

const PUNTOS = [
  ['Tablero y plano en vivo', 'Cada habitación con su estado, quién está y a qué hora sale.'],
  ['Check-in con pago adelantado', 'Efectivo o Culqi, boleta al instante y salida calculada por franja.'],
  ['Caja con arqueo', 'Apertura, cobros por método de pago y cierre que dice si cuadra.'],
  ['Panel gerencial', 'Ocupación, tarifa media, RevPAR y ventas de todas las sucursales.'],
];

function Marca() {
  return (
    <svg viewBox="0 0 32 32" className="h-9 w-9" aria-hidden>
      <rect width="32" height="32" rx="8" className="fill-acento" />
      <path d="M9 23V10l7-3 7 3v13M13 23v-5h6v5M13 13h1.5M17.5 13H19" stroke="white" strokeWidth="2" fill="none" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function LoginPage() {
  const { data: sesion } = useSesion();
  const login = useLogin();
  const [params] = useSearchParams();
  const aviso = mensajeCierre(params.get('motivo'));
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  if (sesion) return <Navigate to="/" replace />;

  const enviar = (e: FormEvent) => {
    e.preventDefault();
    login.mutate({ username, password });
  };
  const entrarComo = (usuario: string) => {
    setUsername(usuario);
    setPassword(CLAVE_EJEMPLO);
    login.mutate({ username: usuario, password: CLAVE_EJEMPLO });
  };

  return (
    <div className="grid min-h-full lg:grid-cols-[1.1fr_1fr]">
      <section className="relative hidden flex-col justify-between overflow-hidden bg-lateral p-12 text-white lg:flex">
        <div className="pointer-events-none absolute -top-32 -right-32 h-96 w-96 rounded-full bg-acento/20 blur-3xl" />
        <div className="relative flex items-center gap-3">
          <Marca />
          <div>
            <div className="text-lg font-semibold">Sistema Hotelero</div>
            <div className="text-xs text-white/60">Gestión hotelera con facturación electrónica SUNAT</div>
          </div>
        </div>
        <div className="relative flex max-w-lg flex-col gap-8">
          <h2 className="text-4xl leading-tight font-bold tracking-tight">Todo el hotel en una pantalla, de la recepción a la gerencia.</h2>
          <ul className="grid gap-5 sm:grid-cols-2">
            {PUNTOS.map(([t, d]) => (
              <li key={t} className="flex flex-col gap-1">
                <span className="flex items-start gap-2 font-semibold"><span className="mt-2 h-1.5 w-1.5 flex-none rounded-full bg-acento" />{t}</span>
                <span className="text-sm text-white/65">{d}</span>
              </li>
            ))}
          </ul>
        </div>
        <div className="relative text-xs text-white/45">Multisucursal · Boletas y facturas electrónicas · Tacna, Perú</div>
      </section>

      <section className="flex items-center justify-center bg-fondo px-4 py-10">
        <div className="flex w-full max-w-sm flex-col gap-5">
          <div className="flex items-center gap-3 lg:hidden">
            <Marca />
            <div className="text-lg font-semibold">Sistema Hotelero</div>
          </div>
          <form onSubmit={enviar} className="flex flex-col gap-4 rounded-2xl border border-borde bg-white p-8 shadow-sm">
            <div>
              <h1 className="text-2xl font-bold tracking-tight">Bienvenido</h1>
              <p className="text-sm text-tinta-suave">Ingresa con tu usuario del sistema</p>
            </div>
            {aviso && <p role="status" className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">{aviso}</p>}
            <label className="flex flex-col gap-1 text-sm font-medium">
              Usuario
              <input id="usuario" autoFocus className="h-11 rounded-lg border border-borde px-3 font-normal" value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" />
            </label>
            <label className="flex flex-col gap-1 text-sm font-medium">
              Contraseña
              <input id="clave" type="password" className="h-11 rounded-lg border border-borde px-3 font-normal" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" />
            </label>
            {login.error && <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{login.error.message}</p>}
            <Button variante="primario" className="h-11" disabled={login.isPending || !username || !password}>
              {login.isPending ? 'Ingresando…' : 'Ingresar'}
            </Button>
            <p className="text-xs text-tinta-suave">Cada usuario trabaja en un solo dispositivo a la vez: si tu usuario está abierto en otro equipo, al ingresar aquí se cerrará allá.</p>
          </form>

          {ACCESOS_DE_EJEMPLO && (
            <div className="flex flex-col gap-2">
              <span className="text-xs font-medium tracking-wide text-tinta-suave uppercase">{DEMO ? 'Demostración · entra como' : 'Datos de ejemplo · entra como'}</span>
              {ACCESOS.map((a) => (
                <button
                  key={a.usuario}
                  type="button"
                  disabled={login.isPending}
                  onClick={() => entrarComo(a.usuario)}
                  className="flex items-center justify-between gap-3 rounded-xl border border-borde bg-white px-4 py-3 text-left hover:border-acento hover:shadow-sm disabled:opacity-60"
                >
                  <span>
                    <span className="block text-sm font-semibold">{a.rol}</span>
                    <span className="block text-xs text-tinta-suave">{a.que}</span>
                  </span>
                  <span className="font-mono text-xs text-tinta-suave">{a.usuario}</span>
                </button>
              ))}
              <p className="text-xs text-tinta-suave">
                Clave de todos: <span className="font-mono">{CLAVE_EJEMPLO}</span>.{DEMO && ' Los datos son de ejemplo y los cambios quedan solo en este navegador.'}
              </p>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
