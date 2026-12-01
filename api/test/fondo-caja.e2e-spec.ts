import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { PrismaService } from '../src/prisma/prisma.service';
import { conteoDe, cookiesDe, crearApp, crearUsuarioPrueba, encabezadoCookies } from './utilidades';

/** Fondo fijo de apertura (gerencia 1/12): recepción abre con el monto de la caja; solo administración lo cambia. */
describe('Fondo fijo de la caja (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let recepcion: string;
  let admin: string;
  let cajaId: number;
  let fondoOriginal: string;

  const http = () => request(app.getHttpServer());
  const enviar = (metodo: 'post' | 'patch', ruta: string, body: object, c: string) => http()[metodo](`/api${ruta}`).set('Cookie', c).send(body);
  const get = (ruta: string, c: string) => http().get(`/api${ruta}`).set('Cookie', c);
  async function login(u: { username: string; password: string }) {
    const res = await http().post('/api/auth/login').send({ username: u.username, password: u.password });
    expect(res.status).toBe(200);
    return encabezadoCookies(cookiesDe(res));
  }
  async function cerrarSiHay() {
    const actual = (await get('/caja', admin)).body as { sesion: { efectivoEsperado: string } | null };
    if (actual.sesion) expect((await enviar('post', '/caja/cerrar', { conteo: conteoDe(actual.sesion.efectivoEsperado) }, admin)).status).toBe(200);
  }

  beforeAll(async () => {
    ({ app, prisma } = await crearApp());
    recepcion = await login(await crearUsuarioPrueba(prisma, { permisos: ['caja.abrir', 'caja.cerrar'] }));
    admin = await login(await crearUsuarioPrueba(prisma, { permisos: ['caja.abrir', 'caja.cerrar', 'caja.supervisar', 'config.empresa'] }));
    const estado = (await get('/caja', recepcion)).body as { cajas: Array<{ id: number; fondoFijo: string }> };
    cajaId = estado.cajas[0].id;
    fondoOriginal = estado.cajas[0].fondoFijo;
    await cerrarSiHay();
  });

  afterAll(async () => {
    if (admin) {
      await cerrarSiHay();
      await enviar('patch', `/caja/cajas/${cajaId}`, { fondoFijo: Number(fondoOriginal) }, admin);
    }
    await app?.close();
  });

  it('la caja trae su fondo fijo, S/ 100 por defecto', async () => {
    expect(fondoOriginal).toBe('100.00');
    const cajas = (await get('/caja/cajas', admin)).body as Array<{ id: number; fondoFijo: string }>;
    expect(cajas.find((c) => c.id === cajaId)?.fondoFijo).toBe('100.00');
  });

  it('recepción abre con el fondo fijo aunque mande otro monto', async () => {
    const r = await enviar('post', '/caja/abrir', { monto: 999 }, recepcion);
    expect(r.status).toBe(200);
    expect(r.body.montoApertura).toBe('100.00');
    await cerrarSiHay();
  });

  it('recepción no puede cambiar el fondo; administración sí y rige desde el próximo turno', async () => {
    expect((await enviar('patch', `/caja/cajas/${cajaId}`, { fondoFijo: 500 }, recepcion)).status).toBe(403);
    expect((await enviar('patch', `/caja/cajas/${cajaId}`, { fondoFijo: -1 }, admin)).status).toBe(400);
    const r = await enviar('patch', `/caja/cajas/${cajaId}`, { fondoFijo: 150 }, admin);
    expect(r.status).toBe(200);
    expect(r.body.fondoFijo).toBe('150.00');
    expect(await prisma.auditoria.count({ where: { accion: 'caja.editar', registro_id: BigInt(cajaId) } })).toBeGreaterThan(0);

    const abierta = await enviar('post', '/caja/abrir', {}, recepcion);
    expect(abierta.body.montoApertura).toBe('150.00');
    expect(abierta.body.efectivoEsperado ?? '150.00').toBe('150.00');
  });
});
