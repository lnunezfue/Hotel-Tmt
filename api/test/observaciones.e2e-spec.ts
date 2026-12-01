import { randomBytes } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { fechaLima } from '../src/modules/reservas/domain/reserva';
import { PrismaService } from '../src/prisma/prisma.service';
import { conteoDe, cookiesDe, crearApp, crearUsuarioPrueba, encabezadoCookies } from './utilidades';

/** Spec 2026-11-30: observaciones de gerencia (reserva en el tablero, tiendita y liquidación de caja formal). */
describe('Observaciones de gerencia (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let admin: { cookie: string; id: number };
  let habs: Array<{ id: number; numero: string }>;
  let canalId: number;
  let turno24: number;
  const metodo: Record<string, number> = {};
  const hoy = fechaLima(new Date());
  let siguiente = 0;

  const http = () => request(app.getHttpServer());
  const post = (ruta: string, body: unknown = {}, c = admin.cookie) => http().post(`/api${ruta}`).set('Cookie', c).send(body as object);
  const patch = (ruta: string, body: unknown = {}, c = admin.cookie) => http().patch(`/api${ruta}`).set('Cookie', c).send(body as object);
  const get = (ruta: string, c = admin.cookie) => http().get(`/api${ruta}`).set('Cookie', c);
  const hab = () => habs[siguiente++];

  async function login(permisos: string[]) {
    const u = await crearUsuarioPrueba(prisma, { permisos });
    const res = await http().post('/api/auth/login').send({ username: u.username, password: u.password });
    expect(res.status).toBe(200);
    return { cookie: encabezadoCookies(cookiesDe(res)), id: u.id };
  }

  async function persona(): Promise<number> {
    const tipos = (await get('/clientes/tipos-documento')).body as Array<{ id: number; abreviatura: string }>;
    const numero = String(10_000_000 + Math.floor(Math.random() * 89_999_999)).slice(0, 8);
    const res = await post('/clientes', { tipoDocumentoId: tipos.find((t) => t.abreviatura === 'DNI')!.id, numeroDocumento: numero, nombres: 'Huésped', apellidos: `Gerencia ${randomBytes(2).toString('hex')}`, pais: 'PE' });
    expect(res.status).toBe(201);
    return res.body.id as number;
  }

  /** Cierra el turno abierto (si lo hay) con lo esperado, como supervisor. */
  async function cerrarSiHay(c = admin.cookie) {
    const actual = (await get('/caja', c)).body as { sesion: { efectivoEsperado: string } | null };
    if (actual.sesion) expect((await post('/caja/cerrar', { conteo: conteoDe(actual.sesion.efectivoEsperado) }, c)).status).toBe(200);
  }

  beforeAll(async () => {
    ({ app, prisma } = await crearApp());
    admin = await login([
      'reporte.ver', 'caja.supervisar', 'reserva.ver', 'reserva.crear', 'estancia.checkin', 'estancia.checkout', 'caja.abrir', 'caja.cerrar',
      'habitacion.gestionar', 'config.empresa', 'cliente.gestionar', 'comprobante.emitir',
    ]);
    const sucursalId = (await get('/auth/me')).body.sucursalId as number;
    const usados = new Set((await prisma.piso.findMany({ where: { sucursal_id: sucursalId } })).map((p) => p.numero));
    let numero = 95;
    while (usados.has(numero)) numero--;
    const doble = await prisma.tipo_habitacion.findFirstOrThrow({ where: { nombre: { in: ['Doble', 'Matrimonial'] } }, orderBy: { id: 'asc' } });
    const piso = await post('/hospedaje/plano/pisos', { numero, nombre: `Piso ${numero}`, habitaciones: 4, tipoHabitacionId: doble.id });
    expect(piso.status).toBe(201);
    habs = await prisma.habitacion.findMany({ where: { piso_id: piso.body.id as number }, orderBy: { numero: 'asc' }, select: { id: true, numero: true } });
    canalId = (await prisma.canal_venta.findFirstOrThrow({ where: { nombre: 'Recepción' } })).id;
    turno24 = (await prisma.turno.findFirstOrThrow({ where: { duracion_horas: 24 } })).id;
    for (const m of (await get('/caja/metodos-pago')).body as Array<{ id: number; codigo: string }>) metodo[m.codigo] = m.id;
    await cerrarSiHay();
    expect((await post('/caja/abrir', { monto: 100 })).status).toBe(200);
  });

  afterAll(async () => {
    if (prisma && habs) {
      await prisma.estancia.updateMany({ where: { habitacion_id: { in: habs.map((h) => h.id) }, estado: 'ACTIVA' }, data: { estado: 'ANULADA' } });
      await prisma.reserva_habitacion.updateMany({ where: { habitacion_id: { in: habs.map((h) => h.id) } }, data: { estado: 'CANCELADA' } });
    }
    await app?.close();
  });

  it('el tablero muestra los datos de la reserva de hoy y se completan desde ahí', async () => {
    const h = hab();
    const res = await post('/reservas', { clienteId: await persona(), canalId, turnoId: turno24, llegada: hoy, cantidad: 1, habitaciones: [{ habitacionId: h.id, adultos: 2 }] });
    expect(res.status).toBe(201);
    const enTablero = async () => {
      const t = (await get('/hospedaje/tablero')).body as { pisos: Array<{ habitaciones: Array<{ id: number; reserva: null | Record<string, unknown> }> }> };
      return t.pisos.flatMap((p) => p.habitaciones).find((x) => x.id === h.id)!.reserva;
    };
    expect(await enTablero()).toMatchObject({ codigo: res.body.codigo, personas: 2, canal: 'Recepción', telefono: null });

    const editar = await patch(`/reservas/${res.body.id}/datos`, { telefono: '+51 952 111 222', observaciones: 'Llega 22:00, pide cama extra' });
    expect(editar.status).toBe(200);
    expect(await enTablero()).toMatchObject({ telefono: '+51 952 111 222', observaciones: 'Llega 22:00, pide cama extra' });
    expect((await patch(`/reservas/${res.body.id}/datos`, { telefono: 'llámame' })).status).toBe(400);
    expect((await patch(`/reservas/${res.body.id}/datos`, {})).status).toBe(400);
  });

  it('productos: se crean, cambian de precio y se desactivan', async () => {
    const cat = await post('/productos/categorias', { nombre: `Recuerdos ${randomBytes(2).toString('hex')}` });
    expect(cat.status).toBe(201);
    const p = await post('/productos', { nombre: 'Llavero del hotel', categoriaId: cat.body.id, precio: 12.5 });
    expect(p.status).toBe(201);
    expect(p.body).toMatchObject({ precio: '12.50', activo: true });
    expect((await post('/productos', { nombre: 'Sin precio', categoriaId: cat.body.id, precio: 1.234 })).status).toBe(400);
    expect((await patch(`/productos/${p.body.id}`, { precio: 15 })).body).toMatchObject({ precio: '15.00' });
    expect((await patch(`/productos/${p.body.id}`, { activo: false })).body).toMatchObject({ activo: false });
    expect(((await get('/productos')).body as Array<{ id: number }>).map((x) => x.id)).not.toContain(p.body.id);
    // Solo administración configura productos
    const cajero = await login(['comprobante.emitir', 'caja.abrir']);
    expect((await post('/productos', { nombre: 'Otro', categoriaId: cat.body.id, precio: 2 }, cajero.cookie)).status).toBe(403);
  });

  it('tiendita de la habitación: los consumos se cargan a la cuenta y se cobran con la estadía', async () => {
    const [agua, snack] = await Promise.all([
      prisma.producto.findFirstOrThrow({ where: { codigo: 'AGUA625' } }),
      prisma.producto.findFirstOrThrow({ where: { codigo: 'SNACK' } }),
    ]);
    const e = await post('/estancias', { habitacionId: hab().id, clienteId: await persona(), canalId, turnoId: turno24, cantidad: 1, procedencia: 'Tacna', motivoViaje: 'Turismo' });
    expect(e.status).toBe(201);
    const antes = Number(e.body.cuenta.saldo);
    const r = await post(`/estancias/${e.body.id}/consumos`, { lineas: [{ productoId: agua.id, cantidad: 2 }, { productoId: snack.id, cantidad: 1 }, { productoId: agua.id, cantidad: 1 }] });
    expect(r.status).toBe(200);
    const total = Number(agua.precio_venta) * 3 + Number(snack.precio_venta);
    expect(r.body).toMatchObject({ productos: 2, total: total.toFixed(2) });
    const cuenta = (await get(`/estancias/${e.body.id}`)).body;
    expect(Number(cuenta.cuenta.saldo)).toBeCloseTo(antes + total, 2);
    expect((cuenta.cargos as Array<{ descripcion: string; cantidad: number }>).find((c) => c.descripcion === agua.nombre)).toMatchObject({ cantidad: 3 });
    // Producto desactivado, estadía de otra sucursal o sin permiso: no se carga
    const inactivo = await prisma.producto.create({ data: { empresa_id: agua.empresa_id, categoria_id: agua.categoria_id, codigo: `X-${randomBytes(3).toString('hex')}`, nombre: 'Retirado', unidad_medida_id: agua.unidad_medida_id, tipo_afectacion_igv_id: agua.tipo_afectacion_igv_id, precio_venta: 1, activo: false } });
    expect((await post(`/estancias/${e.body.id}/consumos`, { lineas: [{ productoId: inactivo.id, cantidad: 1 }] })).status).toBe(400);
    expect((await post('/estancias/999999999/consumos', { lineas: [{ productoId: agua.id, cantidad: 1 }] })).status).toBe(404);
    const limpieza = await login(['habitacion.cambiar_estado']);
    expect((await post(`/estancias/${e.body.id}/consumos`, { lineas: [{ productoId: agua.id, cantidad: 1 }] }, limpieza.cookie)).status).toBe(403);
    // Ya no existe la venta directa: la tiendita es solo para las habitaciones
    expect((await post('/ventas', { tipoComprobante: 'INTERNO', lineas: [{ productoId: agua.id, cantidad: 1 }], pagos: [] })).status).toBe(404);
  });

  describe('liquidación de caja formal', () => {
    it('cierre a ciegas: el cajero no ve el efectivo esperado mientras el turno está abierto', async () => {
      const cajero = await login(['caja.abrir', 'caja.cerrar']);
      const vista = (await get('/caja', cajero.cookie)).body.sesion;
      expect(vista).toMatchObject({ ciego: true, efectivoEsperado: null });
      expect((await get('/caja')).body.sesion).toMatchObject({ ciego: false, efectivoEsperado: expect.any(String) });
    });

    it('cuenta por denominación, justifica, la revisa un supervisor y entra a la liquidación diaria', async () => {
      await cerrarSiHay();
      const cajero = await login(['caja.abrir', 'caja.cerrar', 'comprobante.emitir']);
      // Abre con el fondo fijo de la caja (S/ 100)
      expect((await post('/caja/abrir', {}, cajero.cookie)).status).toBe(200);
      const gasto = await post('/caja/movimientos', { concepto: 'GASTO', monto: 5.5, descripcion: 'Foco para la 2', documento: 'R-0012' }, cajero.cookie);
      expect(gasto.status).toBe(200);
      // Esperado: 100 − 5.50 = 94.50; cuenta 94.30 (dos monedas de 0.10 menos)
      const conteo = [{ denominacion: 50, cantidad: 1 }, { denominacion: 20, cantidad: 2 }, { denominacion: 2, cantidad: 2 }, { denominacion: 0.1, cantidad: 3 }];
      expect((await post('/caja/cerrar', { conteo }, cajero.cookie)).status).toBe(400);
      const cierre = await post('/caja/cerrar', { conteo, justificacion: 'Faltan dos monedas de 10 céntimos' }, cajero.cookie);
      expect(cierre.status).toBe(200);
      expect(cierre.body).toMatchObject({ esperado: '94.50', declarado: '94.30', diferencia: '-0.20' });
      const id = cierre.body.id as number;

      // Nadie revisa su propio turno; observar exige comentario; conforme es definitivo
      const cajeroSup = await login(['caja.supervisar']);
      await prisma.caja_sesion.update({ where: { id: BigInt(id) }, data: { usuario_id: cajeroSup.id } });
      expect((await patch(`/caja/sesiones/${id}/revision`, { estado: 'CONFORME' }, cajeroSup.cookie)).status).toBe(409);
      await prisma.caja_sesion.update({ where: { id: BigInt(id) }, data: { usuario_id: cajero.id } });
      expect((await patch(`/caja/sesiones/${id}/revision`, { estado: 'OBSERVADA', comentario: 'no' })).status).toBe(409);
      expect((await patch(`/caja/sesiones/${id}/revision`, { estado: 'OBSERVADA', comentario: 'Reponer los 20 céntimos mañana' })).body.revision).toMatchObject({ estado: 'OBSERVADA' });
      const conforme = await patch(`/caja/sesiones/${id}/revision`, { estado: 'CONFORME' });
      expect(conforme.status).toBe(200);
      expect(conforme.body).toMatchObject({
        numero: `LIQ-${String(id).padStart(6, '0')}`,
        justificacion: 'Faltan dos monedas de 10 céntimos',
        resumenEfectivo: { fondo: '100.00', egresos: '5.50', esperado: '94.50' },
        revision: expect.objectContaining({ estado: 'CONFORME', puedoRevisar: false }),
      });
      expect(conforme.body.denominaciones).toEqual([
        { denominacion: '50.00', tipo: 'BILLETE', cantidad: 1, subtotal: '50.00' },
        { denominacion: '20.00', tipo: 'BILLETE', cantidad: 2, subtotal: '40.00' },
        { denominacion: '2.00', tipo: 'MONEDA', cantidad: 2, subtotal: '4.00' },
        { denominacion: '0.10', tipo: 'MONEDA', cantidad: 3, subtotal: '0.30' },
      ]);
      expect(conforme.body.egresos[0]).toMatchObject({ documento: 'R-0012', monto: '5.50' });
      expect((await patch(`/caja/sesiones/${id}/revision`, { estado: 'OBSERVADA', comentario: 'Otra observación tardía' })).status).toBe(409);
      // Un cajero sin permiso de supervisión no revisa
      expect((await patch(`/caja/sesiones/${id}/revision`, { estado: 'CONFORME' }, cajero.cookie)).status).toBe(403);

      const dia = await get(`/caja/liquidacion-diaria?fecha=${hoy}`);
      expect(dia.status).toBe(200);
      expect((dia.body.turnos as Array<{ id: number; revision: string }>).find((t) => t.id === id)).toMatchObject({ revision: 'CONFORME', diferencia: '-0.20' });
      expect(dia.body.egresos).toEqual(expect.arrayContaining([expect.objectContaining({ documento: 'R-0012' })]));
      expect((await get(`/caja/liquidacion-diaria?fecha=${hoy}`, cajero.cookie)).status).toBe(403);
      expect((await post('/caja/abrir', { monto: 100 })).status).toBe(200);
    });
  });
});
