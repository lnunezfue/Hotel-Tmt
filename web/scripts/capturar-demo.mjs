#!/usr/bin/env node
/**
 * Captura la foto de datos de la demo web (src/demo/datos.json) desde la API real con el seed recién cargado.
 * Uso: con la API en marcha (pnpm --filter api start) y la base recién sembrada,
 *   node web/scripts/capturar-demo.mjs [http://localhost:3000/api]
 */
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const BASE = process.argv[2] ?? 'http://localhost:3000/api';
const CLAVE = 'Hotel2026!';
const SALIDA = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'demo', 'datos.json');

const RUTAS = [
  '/organizacion/empresa', '/organizacion/sucursales', '/organizacion/sucursales/todas', '/organizacion/usuarios', '/organizacion/roles',
  '/organizacion/permisos', '/hospedaje/tablero', '/hospedaje/plano', '/hospedaje/amenidades', '/hospedaje/canales', '/hospedaje/config/canales',
  '/hospedaje/turnos', '/hospedaje/config/turnos', '/hospedaje/tarifas', '/hospedaje/config/tipos-habitacion', '/hospedaje/estados', '/hospedaje/operacion',
  '/clientes/tipos-documento', '/productos', '/caja/metodos-pago', '/caja', '/clientes', '/facturacion/series',
];

async function sesion(usuario) {
  const r = await fetch(`${BASE}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: usuario, password: CLAVE }) });
  if (!r.ok) throw new Error(`login ${usuario}: ${r.status} ${await r.text()}`);
  const cookie = r.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
  return async (ruta) => {
    const res = await fetch(`${BASE}${ruta}`, { headers: { cookie } });
    if (!res.ok) throw new Error(`${ruta}: ${res.status} ${await res.text()}`);
    return res.json();
  };
}

const admin = await sesion('admin');
const recepcion = await sesion('recepcion1');
const gerencia = await sesion('gerencia');
const rutas = {};
for (const ruta of RUTAS) {
  try {
    rutas[ruta] = await admin(ruta);
  } catch (e) {
    console.warn(`(se omite) ${e.message}`);
  }
}
// El calendario de reservas de la semana (la demo arranca en hoy)
const hoy = new Date(Date.now() - 5 * 3_600_000).toISOString().slice(0, 10);
const enDias = (n) => new Date(Date.parse(`${hoy}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
rutas['/reservas'] = await admin(`/reservas?desde=${enDias(-1)}&hasta=${enDias(14)}`);

const ocupadas = rutas['/hospedaje/tablero'].pisos.flatMap((p) => p.habitaciones).filter((h) => h.estancia);
const estancias = [];
for (const h of ocupadas) estancias.push(await admin(`/estancias/habitacion/${h.id}`));
// La cartera devuelve hasta 50 por consulta: se junta con varias búsquedas para tener a todos los clientes
const vistos = new Map();
for (const q of ['', 'a', 'e', 'i', 'o', 'u', 'S.A']) for (const c of await admin(`/clientes/cartera${q ? `?q=${encodeURIComponent(q)}` : ''}`)) vistos.set(c.id, c);
const cartera = [...vistos.values()];
const clientes = cartera.map(({ id, documento, nombre, telefono, pais }) => ({ id, documento, nombre, telefono: telefono ?? null, pais }));

// Panel gerencial: cada periodo rápido de la pantalla, para todas las sucursales y para cada una
const primero = `${hoy.slice(0, 8)}01`;
const finMesAnterior = new Date(Date.parse(`${primero}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
const periodos = { hoy: [hoy, hoy], 7: [enDias(-6), hoy], 30: [enDias(-29), hoy], mes: [primero, hoy], mesAnterior: [`${finMesAnterior.slice(0, 8)}01`, finMesAnterior] };
const reportes = {};
const alcance = (await gerencia(`/reportes/resumen?desde=${hoy}&hasta=${hoy}`)).sucursales;
for (const suc of ['todas', ...alcance.map((s) => s.id)]) {
  for (const [p, [d, h]] of Object.entries(periodos)) reportes[`${p}|${suc}`] = await gerencia(`/reportes/resumen?desde=${d}&hasta=${h}&sucursal=${suc}`);
}
// Ventas de los últimos 30 días de la sucursal de recepción, el detalle de las de los últimos 3 días y las cajas cerradas
const ventas = (await admin(`/comprobantes/ventas?desde=${enDias(-29)}&hasta=${hoy}`)).filas;
const comprobantes = {};
for (const v of ventas.filter((x) => x.fecha >= enDias(-2))) comprobantes[v.id] = await admin(`/comprobantes/${v.id}`);
const cierres = await admin('/caja/cierres');

const foto = {
  capturado: new Date().toISOString(), hoy,
  me: { admin: await admin('/auth/me'), recepcion1: await recepcion('/auth/me'), gerencia: await gerencia('/auth/me') },
  rutas, clientes, estancias, reportes, ventas, comprobantes, cierres,
};
writeFileSync(SALIDA, `${JSON.stringify(foto, null, 1)}\n`);
console.log(`Foto guardada en ${SALIDA}: ${estancias.length} estadías, ${clientes.length} clientes, ${rutas['/reservas'].length} reservas, ${Object.keys(reportes).length} resúmenes, ${ventas.length} ventas.`);
