import { randomBytes } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { fechaLima } from '../src/modules/reservas/domain/reserva';
import { PrismaService } from '../src/prisma/prisma.service';
import { conteoDe, cookiesDe, crearApp, crearUsuarioPrueba, encabezadoCookies } from './utilidades';

/** Spec 2026-11-28 (S-13): reportes, exportación a hoja de cálculo, cajas y liquidación con arqueo por método. */
describe('Reportes y caja (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let cookie: string;
  let habs: Array<{ id: number; numero: string }>;
  let canalId: number;
  let turno24: number;
  const metodo: Record<string, number> = {};
  const hoy = fechaLima(new Date());
  let siguiente = 0;
  /** Comprobantes emitidos aquí, para buscarlos en los reportes. */
  const emitidos: Record<string, { numero: string; total: string }> = {};

  const http = () => request(app.getHttpServer());
  const post = (ruta: string, body: unknown = {}, c = cookie) => http().post(`/api${ruta}`).set('Cookie', c).send(body as object);
  const get = (ruta: string, c = cookie) => http().get(`/api${ruta}`).set('Cookie', c);
  const hab = () => habs[siguiente++];

  async function login(permisos: string[]) {
    const u = await crearUsuarioPrueba(prisma, { permisos });
    const res = await http().post('/api/auth/login').send({ username: u.username, password: u.password });
    expect(res.status).toBe(200);
    return { cookie: encabezadoCookies(cookiesDe(res)), id: u.id };
  }

  async function persona(pais = 'PE'): Promise<number> {
    const tipos = (await get('/clientes/tipos-documento')).body as Array<{ id: number; abreviatura: string }>;
    const extranjero = pais !== 'PE';
    const numero = extranjero ? `X${randomBytes(4).toString('hex').toUpperCase()}` : String(10_000_000 + Math.floor(Math.random() * 89_999_999)).slice(0, 8);
    const res = await post('/clientes', {
      tipoDocumentoId: tipos.find((t) => t.abreviatura === (extranjero ? 'PAS' : 'DNI'))!.id,
      numeroDocumento: numero,
      nombres: extranjero ? 'Turista' : 'Huésped',
      apellidos: `Reporte ${numero.slice(-3)}`,
      pais,
    });
    expect(res.status).toBe(201);
    return res.body.id as number;
  }

  async function estadiaCobrada(metodoCodigo: string, pais = 'PE') {
    const e = await post('/estancias', { habitacionId: hab().id, clienteId: await persona(pais), canalId, turnoId: turno24, cantidad: 1, procedencia: 'Arica', motivoViaje: 'Turismo' });
    expect(e.status).toBe(201);
    const co = await post(`/estancias/${e.body.id}/checkout`, { tipoComprobante: 'BOLETA', pagos: [{ metodoPagoId: metodo[metodoCodigo], monto: Number(e.body.cuenta.saldo) }] });
    expect(co.status).toBe(200);
    return co.body as { comprobante: string; total: string; comprobanteId: number };
  }

  beforeAll(async () => {
    ({ app, prisma } = await crearApp());
    ({ cookie } = await login(['reporte.ver', 'caja.supervisar', 'reserva.ver', 'reserva.crear', 'estancia.checkin', 'estancia.checkout', 'caja.abrir', 'caja.cerrar', 'habitacion.gestionar', 'config.empresa', 'cliente.gestionar']));
    const sucursalId = (await get('/auth/me')).body.sucursalId as number;
    const usados = new Set((await prisma.piso.findMany({ where: { sucursal_id: sucursalId } })).map((p) => p.numero));
    let numero = 97;
    while (usados.has(numero)) numero--;
    const doble = await prisma.tipo_habitacion.findFirstOrThrow({ where: { nombre: { in: ['Doble', 'Matrimonial'] } }, orderBy: { id: 'asc' } });
    const piso = await post('/hospedaje/plano/pisos', { numero, nombre: `Piso ${numero}`, habitaciones: 6, tipoHabitacionId: doble.id });
    expect(piso.status).toBe(201);
    habs = await prisma.habitacion.findMany({ where: { piso_id: piso.body.id as number }, orderBy: { numero: 'asc' }, select: { id: true, numero: true } });
    canalId = (await prisma.canal_venta.findFirstOrThrow({ where: { nombre: 'Recepción' } })).id;
    turno24 = (await prisma.turno.findFirstOrThrow({ where: { duracion_horas: 24 } })).id;
    for (const m of (await get('/caja/metodos-pago')).body as Array<{ id: number; codigo: string }>) metodo[m.codigo] = m.id;

    // Un turno de caja propio y limpio: si otra prueba dejó uno abierto, se cierra con lo esperado
    const actual = (await get('/caja')).body as { sesion: { efectivoEsperado: string } | null };
    if (actual.sesion) expect((await post('/caja/cerrar', { conteo: conteoDe(actual.sesion.efectivoEsperado) })).status).toBe(200);
    expect((await post('/caja/abrir', { monto: 100 })).status).toBe(200);

    emitidos.efectivo = (({ comprobante, total }) => ({ numero: comprobante, total }))(await estadiaCobrada('EFECTIVO'));
    emitidos.yape = (({ comprobante, total }) => ({ numero: comprobante, total }))(await estadiaCobrada('YAPE', 'CL'));
  });

  afterAll(async () => {
    if (prisma && habs) await prisma.estancia.updateMany({ where: { habitacion_id: { in: habs.map((h) => h.id) }, estado: 'ACTIVA' }, data: { estado: 'ANULADA' } });
    await app?.close();
  });

  describe('Reportes', () => {
    it('lista el catálogo y exige reporte.ver', async () => {
      const cat = await get('/reportes');
      expect(cat.status).toBe(200);
      expect((cat.body as Array<{ codigo: string }>).map((x) => x.codigo)).toEqual(expect.arrayContaining(['indicadores', 'ventas', 'liquidacion-cajero', 'estado-habitaciones']));
      const sinPermiso = await login(['estancia.checkin']);
      expect((await get('/reportes/ventas', sinPermiso.cookie)).status).toBe(403);
      expect((await get('/reportes/no-existe')).status).toBe(404);
      expect((await get(`/reportes/ventas?desde=${hoy}&hasta=2020-01-01`)).status).toBe(400);
    });

    it('ventas resumido y detallado incluyen lo cobrado hoy, con totales', async () => {
      const r = await get(`/reportes/ventas?desde=${hoy}&hasta=${hoy}`);
      expect(r.status).toBe(200);
      const fila = (r.body.filas as Array<{ documento: string; total: number; canal: string }>).find((f) => f.documento === emitidos.efectivo.numero);
      expect(fila).toMatchObject({ total: Number(emitidos.efectivo.total), canal: 'Recepción' });
      expect(r.body.totales.total).toBeGreaterThanOrEqual(Number(emitidos.efectivo.total) + Number(emitidos.yape.total));
      expect(r.body.series[0].puntos).toHaveLength(1);

      const d = await get(`/reportes/ventas-detalle?desde=${hoy}&hasta=${hoy}&tipo=BOLETA`);
      expect((d.body.filas as Array<{ documento: string; categoria: string }>).find((f) => f.documento === emitidos.yape.numero)?.categoria).toBe('Hospedaje');
    });

    it('indicadores y estadístico comparan con el periodo anterior', async () => {
      const i = await get(`/reportes/indicadores?desde=${hoy}&hasta=${hoy}`);
      expect(i.status).toBe(200);
      expect(i.body.filas).toHaveLength(1);
      const ocup = (i.body.tarjetas as Array<{ etiqueta: string; valor: number }>).find((t) => t.etiqueta.startsWith('Ocupación'))!;
      expect(ocup.valor).toBeGreaterThan(0);
      expect(i.body.filas[0].estadias).toBeGreaterThanOrEqual(2);

      const e = await get(`/reportes/estadistico?desde=${hoy}&hasta=${hoy}`);
      expect(e.status).toBe(200);
      expect(e.body.secciones.map((s: { titulo: string }) => s.titulo)).toEqual(['Por tipo de habitación', 'Por turno']);
      expect((e.body.filas as Array<{ nombre: string; estadias: number }>).find((f) => f.nombre === 'Recepción')!.estadias).toBeGreaterThanOrEqual(2);
    });

    it('el libro filtra a los no domiciliados', async () => {
      const todos = await get(`/reportes/libro-huespedes?desde=${hoy}&hasta=${hoy}`);
      const extranjeros = await get(`/reportes/libro-huespedes?desde=${hoy}&hasta=${hoy}&soloExtranjeros=true`);
      expect(extranjeros.body.filas.length).toBeGreaterThan(0);
      expect(extranjeros.body.filas.length).toBeLessThan(todos.body.filas.length);
      expect((extranjeros.body.filas as Array<{ nacionalidad: string }>).every((f) => f.nacionalidad !== 'Perú')).toBe(true);
    });

    it('reservas, estado de habitaciones y comprobantes por estado SUNAT', async () => {
      const manana = fechaLima(new Date(Date.now() + 86_400_000));
      const res = await post('/reservas', { clienteId: await persona(), canalId, turnoId: turno24, llegada: manana, cantidad: 1, habitaciones: [{ habitacionId: hab().id, adultos: 1 }] });
      expect(res.status).toBe(201);
      const rr = await get(`/reportes/reservas?desde=${manana}&hasta=${manana}&estado=PENDIENTE`);
      expect((rr.body.filas as Array<{ codigo: string }>).map((f) => f.codigo)).toContain(res.body.codigo);

      const eh = await get('/reportes/estado-habitaciones');
      expect((eh.body.filas as Array<{ habitacion: string }>).map((f) => f.habitacion)).toEqual(expect.arrayContaining(habs.map((h) => h.numero)));

      const cs = await get(`/reportes/comprobantes-sunat?desde=${hoy}&hasta=${hoy}`);
      expect((cs.body.filas as Array<{ documento: string }>).map((f) => f.documento)).toContain(emitidos.efectivo.numero);
    });

    it('exporta a una hoja de cálculo real (.xlsx)', async () => {
      const x = await http()
        .get(`/api/reportes/ventas/xlsx?desde=${hoy}&hasta=${hoy}`)
        .set('Cookie', cookie)
        .buffer(true)
        .parse((res, cb) => {
          const partes: Buffer[] = [];
          res.on('data', (p: Buffer) => partes.push(p));
          res.on('end', () => cb(null, Buffer.concat(partes)));
        });
      expect(x.status).toBe(200);
      expect(x.headers['content-type']).toContain('spreadsheetml');
      expect(x.headers['content-disposition']).toContain(`ventas_${hoy}_${hoy}.xlsx`);
      expect((x.body as Buffer).subarray(0, 2).toString()).toBe('PK');
    });
  });

  describe('Caja', () => {
    it('administra cajas y no desactiva la que tiene un turno abierto', async () => {
      const nombre = `Caja e2e ${randomBytes(2).toString('hex')}`;
      const nueva = await post('/caja/cajas', { nombre });
      expect(nueva.status).toBe(201);
      expect((await post('/caja/cajas', { nombre })).status).toBe(409);
      const cajas = (await get('/caja/cajas')).body as Array<{ id: number; abierta: boolean }>;
      const abierta = cajas.find((c) => c.abierta)!;
      expect((await http().patch(`/api/caja/cajas/${abierta.id}`).set('Cookie', cookie).send({ activo: false })).status).toBe(409);
      expect((await http().patch(`/api/caja/cajas/${nueva.body.id}`).set('Cookie', cookie).send({ activo: false })).status).toBe(200);
    });

    it('cierra con arqueo por método y deja la liquidación del turno', async () => {
      const sesion = (await get('/caja')).body.sesion as { id: number; efectivoEsperado: string; porMetodo: Array<{ codigo: string; ingresos: string }> };
      const yape = Number(sesion.porMetodo.find((m) => m.codigo === 'YAPE')!.ingresos);
      const cierre = await post('/caja/cerrar', { conteo: conteoDe(sesion.efectivoEsperado), declarados: [{ metodoPagoId: metodo.YAPE, monto: yape - 1 }], justificacion: 'Un voucher de Yape no llegó' });
      expect(cierre.status).toBe(200);

      const lista = await get(`/caja/sesiones?desde=${hoy}&hasta=${hoy}`);
      expect((lista.body as Array<{ id: number }>).map((s) => s.id)).toContain(sesion.id);
      const liq = await get(`/caja/sesiones/${sesion.id}/liquidacion`);
      expect(liq.status).toBe(200);
      expect(liq.body.arqueo).toEqual(expect.arrayContaining([expect.objectContaining({ metodo: 'Efectivo', diferencia: '0.00' }), expect.objectContaining({ diferencia: '-1.00' })]));
      expect((liq.body.comprobantes as Array<{ numero: string }>).map((c) => c.numero)).toEqual(expect.arrayContaining([emitidos.efectivo.numero, emitidos.yape.numero]));
      expect(liq.body.comprobantesPorTipo[0]).toMatchObject({ cantidad: 2 });

      const rep = await get(`/reportes/liquidacion-cajero?desde=${hoy}&hasta=${hoy}`);
      const filaYape = (rep.body.filas as Array<{ sesion: number; metodo: string; diferencia: number }>).find((f) => f.sesion === sesion.id && f.metodo !== 'Efectivo');
      expect(filaYape?.diferencia).toBe(-1);

      // Un cajero solo ve sus propios turnos
      const cajero = await login(['caja.cerrar']);
      expect((await get(`/caja/sesiones/${sesion.id}/liquidacion`, cajero.cookie)).status).toBe(403);
      expect((await get(`/caja/sesiones?desde=${hoy}&hasta=${hoy}`, cajero.cookie)).body).toEqual([]);
    });

    it('el efectivo no se declara dos veces', async () => {
      expect((await post('/caja/abrir', { monto: 50 })).status).toBe(200);
      expect((await post('/caja/cerrar', { conteo: conteoDe(50), declarados: [{ metodoPagoId: metodo.EFECTIVO, monto: 50 }] })).status).toBe(400);
      expect((await post('/caja/cerrar', { conteo: [{ denominacion: 3, cantidad: 1 }] })).status).toBe(400);
      expect((await post('/caja/cerrar', { conteo: conteoDe(50) })).status).toBe(200);
    });
  });
});
