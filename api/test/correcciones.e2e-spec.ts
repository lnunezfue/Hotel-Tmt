import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { PrismaService } from '../src/prisma/prisma.service';
import { cookiesDe, crearApp, crearUsuarioPrueba, encabezadoCookies } from './utilidades';

/** Pendientes de gerencia del 29/11 (spec 2026-12-01): anular un check-in con autorización y reabrir un check-out. */
describe('Correcciones de estadía (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let recepcion: string;
  let habs: Array<{ id: number; numero: string }>;
  let canalId: number;
  let turno3: number;
  let efectivo: number;
  let supervisor: { username: string; password: string };
  let siguiente = 0;

  const http = () => request(app.getHttpServer());
  const post = (ruta: string, body: unknown = {}, c = recepcion) => http().post(`/api${ruta}`).set('Cookie', c).send(body as object);
  const get = (ruta: string, c = recepcion) => http().get(`/api${ruta}`).set('Cookie', c);
  async function login(u: { username: string; password: string }) {
    const res = await http().post('/api/auth/login').send({ username: u.username, password: u.password });
    expect(res.status).toBe(200);
    return encabezadoCookies(cookiesDe(res));
  }
  async function persona(): Promise<number> {
    const tipos = (await get('/clientes/tipos-documento')).body as Array<{ id: number; abreviatura: string }>;
    const numero = String(10_000_000 + Math.floor(Math.random() * 89_999_999)).slice(0, 8);
    const res = await post('/clientes', { tipoDocumentoId: tipos.find((t) => t.abreviatura === 'DNI')!.id, numeroDocumento: numero, nombres: 'Huésped', apellidos: `Corrección ${numero.slice(-3)}` });
    expect(res.status).toBe(201);
    return res.body.id as number;
  }
  /** Walk-in de 3 h pagado al ingreso. */
  async function ingresoPagado() {
    const h = habs[siguiente++];
    const e = await post('/estancias', { habitacionId: h.id, clienteId: await persona(), canalId, turnoId: turno3, cantidad: 1, procedencia: 'Tacna' });
    expect(e.status).toBe(201);
    const pago = await post(`/estancias/${e.body.id}/cobro`, { tipoComprobante: 'BOLETA', pagos: [{ metodoPagoId: efectivo, monto: Number(e.body.precio) }] });
    expect(pago.status).toBe(200);
    return { h, id: e.body.id as number, precio: e.body.precio as string, comprobanteId: pago.body.comprobanteId as number };
  }

  beforeAll(async () => {
    ({ app, prisma } = await crearApp());
    recepcion = await login(await crearUsuarioPrueba(prisma, { permisos: ['estancia.checkin', 'estancia.checkout', 'caja.abrir', 'cliente.gestionar', 'habitacion.gestionar', 'reserva.ver'] }));
    supervisor = await crearUsuarioPrueba(prisma, { permisos: ['estancia.anular', 'estancia.corregir'] });
    const usados = new Set((await prisma.piso.findMany({ where: { sucursal_id: (await get('/auth/me')).body.sucursalId as number } })).map((p) => p.numero));
    let numero = 50;
    while (usados.has(numero)) numero++;
    const doble = await prisma.tipo_habitacion.findFirstOrThrow({ where: { nombre: 'Doble' } });
    const piso = await post('/hospedaje/plano/pisos', { numero, nombre: `Piso ${numero}`, habitaciones: 6, tipoHabitacionId: doble.id });
    expect(piso.status).toBe(201);
    habs = await prisma.habitacion.findMany({ where: { piso_id: piso.body.id as number }, orderBy: { numero: 'asc' }, select: { id: true, numero: true } });
    canalId = (await prisma.canal_venta.findFirstOrThrow({ where: { nombre: 'Recepción' } })).id;
    turno3 = (await prisma.turno.findFirstOrThrow({ where: { duracion_horas: 3 } })).id;
    efectivo = ((await get('/caja/metodos-pago')).body as Array<{ id: number; codigo: string }>).find((m) => m.codigo === 'EFECTIVO')!.id;
    expect([200, 201, 409]).toContain((await post('/caja/abrir', { monto: 50 })).status);
  });

  afterAll(async () => {
    if (prisma && habs) await prisma.estancia.updateMany({ where: { habitacion_id: { in: habs.map((h) => h.id) }, estado: 'ACTIVA' }, data: { estado: 'ANULADA' } });
    await app?.close();
  });

  it('anular un check-in pide la autorización de un supervisor y devuelve lo pagado', async () => {
    const { h, id, precio, comprobanteId } = await ingresoPagado();
    const sin = await post(`/estancias/${id}/anular`, { motivo: 'No le gustó la habitación, se fue' });
    expect(sin.status).toBe(403);
    expect(sin.body.message).toContain('autorización de un supervisor');
    const mala = await post(`/estancias/${id}/anular`, { motivo: 'No le gustó la habitación, se fue', autorizacion: { usuario: supervisor.username, clave: 'otra-clave' } });
    expect(mala.status).toBe(403);
    expect((await post(`/estancias/${id}/anular`, { motivo: 'corto', autorizacion: { usuario: supervisor.username, clave: supervisor.password } })).status).toBe(400);

    const ok = await post(`/estancias/${id}/anular`, { motivo: 'No le gustó la habitación, se fue', autorizacion: { usuario: supervisor.username, clave: supervisor.password } });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ anulada: true, devuelto: precio });
    expect((await prisma.estancia.findUniqueOrThrow({ where: { id: BigInt(id) } })).estado).toBe('ANULADA');
    expect((await prisma.comprobante.findUniqueOrThrow({ where: { id: BigInt(comprobanteId) } })).estado_sunat).toBe('ANULADO');
    const devolucion = await prisma.caja_movimiento.findFirst({ where: { concepto_movimiento: { codigo: 'DEVOLUCION' }, descripcion: { contains: `hab. ${h.numero}` } } });
    expect(Number(devolucion?.monto)).toBe(Number(precio));
    const hab = await prisma.habitacion.findUniqueOrThrow({ where: { id: h.id }, include: { estado_habitacion: true } });
    expect(hab.estado_habitacion.codigo).toBe('LIMPIEZA');
    expect(await prisma.auditoria.count({ where: { accion: 'estancia.anular', registro_id: BigInt(id) } })).toBeGreaterThan(0);
  });

  it('no se anula con consumos ni pasada la hora', async () => {
    const con = await ingresoPagado();
    expect((await post(`/estancias/${con.id}/cargos`, { descripcion: 'Gaseosa', cantidad: 1, precio: 5 })).status).toBe(200);
    expect((await post(`/estancias/${con.id}/anular`, { motivo: 'No le gustó la habitación', autorizacion: { usuario: supervisor.username, clave: supervisor.password } })).status).toBe(409);
    const tarde = await ingresoPagado();
    await prisma.estancia.update({ where: { id: BigInt(tarde.id) }, data: { checkin_at: new Date(Date.now() - 61 * 60_000) } });
    const r = await post(`/estancias/${tarde.id}/anular`, { motivo: 'No le gustó la habitación', autorizacion: { usuario: supervisor.username, clave: supervisor.password } });
    expect(r.status).toBe(409);
    expect(r.body.message).toContain('60 minutos');
  });

  it('reabrir un check-out para cobrar un incidente: solo con permiso y se cobra solo lo pendiente', async () => {
    const { h, id } = await ingresoPagado();
    expect((await post(`/estancias/${id}/checkout`, {})).status).toBe(200);
    const ultima = await get(`/estancias/habitacion/${h.id}/ultima`);
    expect(ultima.status).toBe(200);
    expect(ultima.body.id).toBe(id);

    expect((await post(`/estancias/${id}/reabrir`, { motivo: 'Se rompió la lámpara del velador' })).status).toBe(403);
    const sup = await login(supervisor);
    expect((await post(`/estancias/${id}/reabrir`, { motivo: 'corto' }, sup)).status).toBe(400);
    const r = await post(`/estancias/${id}/reabrir`, { motivo: 'Se rompió la lámpara del velador' }, sup);
    expect(r.status).toBe(200);
    expect(r.body.estado).toBe('ACTIVA');
    const abierta = await get(`/estancias/habitacion/${h.id}`);
    expect(abierta.body.id).toBe(id);
    expect(abierta.body.cuenta.saldo).toBe('0.00');
    const hab = await prisma.habitacion.findUniqueOrThrow({ where: { id: h.id }, include: { estado_habitacion: true } });
    expect(hab.estado_habitacion.codigo).toBe('OCUPADA');

    expect((await post(`/estancias/${id}/cargos`, { descripcion: 'Lámpara de velador rota', cantidad: 1, precio: 35 })).status).toBe(200);
    const co = await post(`/estancias/${id}/checkout`, { tipoComprobante: 'BOLETA', pagos: [{ metodoPagoId: efectivo, monto: 35 }] });
    expect(co.status).toBe(200);
    expect(co.body).toMatchObject({ cerrada: true, total: '35.00' });
    expect(await prisma.comprobante.count({ where: { comprobante_detalle: { some: { estancia_id: BigInt(id) } } } })).toBe(2);
  });

  it('no se reabre pasadas 24 horas', async () => {
    const { id } = await ingresoPagado();
    expect((await post(`/estancias/${id}/checkout`, {})).status).toBe(200);
    await prisma.estancia.update({ where: { id: BigInt(id) }, data: { checkin_at: new Date(Date.now() - 28 * 3_600_000), checkout_previsto: new Date(Date.now() - 25 * 3_600_000), checkout_at: new Date(Date.now() - 25 * 3_600_000) } });
    const r = await post(`/estancias/${id}/reabrir`, { motivo: 'Faltó cobrar la toalla manchada' }, await login(supervisor));
    expect(r.status).toBe(409);
  });
});
