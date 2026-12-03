import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { fechaLima } from '../src/modules/reservas/domain/reserva';
import { PrismaService } from '../src/prisma/prisma.service';
import { cookiesDe, crearApp, crearUsuarioPrueba, encabezadoCookies } from './utilidades';

const sumarDias = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** Empresa emisora, sucursales, certificado digital y tipo de cambio (RF-SEG-01, RF-SEG-02, RF-SEG-07). */
describe('Empresa y sucursales (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let admin: string;
  let compras: string;
  let original: { telefono: string | null; sesion_inactividad_min: number; sunat_entorno: 'BETA' | 'PRODUCCION' };
  const hoy = fechaLima(new Date());

  const http = () => request(app.getHttpServer());
  const post = (ruta: string, body: unknown, c = admin) => http().post(`/api${ruta}`).set('Cookie', c).send(body as object);
  const patch = (ruta: string, body: unknown, c = admin) => http().patch(`/api${ruta}`).set('Cookie', c).send(body as object);
  const get = (ruta: string, c = admin) => http().get(`/api${ruta}`).set('Cookie', c);
  async function login(permisos: string[]) {
    const u = await crearUsuarioPrueba(prisma, { permisos });
    const res = await http().post('/api/auth/login').send({ username: u.username, password: u.password });
    expect(res.status).toBe(200);
    return encabezadoCookies(cookiesDe(res));
  }

  beforeAll(async () => {
    ({ app, prisma } = await crearApp());
    admin = await login(['config.empresa']);
    compras = await login(['compra.registrar']);
    original = await prisma.empresa.findFirstOrThrow({ select: { telefono: true, sesion_inactividad_min: true, sunat_entorno: true } });
  });

  afterAll(async () => {
    await prisma.empresa.updateMany({ data: original });
    await app.close();
  });

  it('ficha de la empresa: edita datos, no el RUC, y lo deja en la auditoría', async () => {
    const f = await get('/empresa');
    expect(f.status).toBe(200);
    expect(f.body).toMatchObject({ ruc: expect.stringMatching(/^\d{11}$/), ubigeo: { codigo: expect.stringMatching(/^\d{6}$/) } });
    expect(f.body).not.toHaveProperty('claveSol');
    expect((await get('/empresa', compras)).status).toBe(403);

    expect((await patch('/empresa', { ruc: '20100066603' })).status).toBe(400);
    expect((await patch('/empresa', { inactividadMin: 2 })).status).toBe(400);
    expect((await patch('/empresa', { email: 'no-es-correo' })).status).toBe(400);
    const r = await patch('/empresa', { telefono: ' 052 411111 ', inactividadMin: 45 });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ telefono: '052 411111', inactividadMin: 45 });
    const a = await prisma.auditoria.findFirst({ where: { accion: 'empresa.editar' }, orderBy: { id: 'desc' } });
    expect(a).toBeTruthy();
  });

  it('sucursales: crea con ubigeo nuevo, no repite código, no cambia el código si ya emitió', async () => {
    const codigo = `8${String(Date.now()).slice(-3)}`;
    const ubigeo = `2301${String(Date.now()).slice(-2).padStart(2, '0')}`;
    const yaEsta = await prisma.ubigeo.findUnique({ where: { codigo: ubigeo } });
    if (!yaEsta) expect((await post('/empresa/sucursales', { nombre: 'Anexo prueba', codigoEstablecimiento: codigo, tipo: 'HOSTAL', direccion: 'Av. Prueba 123', ubigeo: { codigo: ubigeo } })).status).toBe(400);
    const s = await post('/empresa/sucursales', {
      nombre: 'Anexo prueba', codigoEstablecimiento: codigo, tipo: 'HOSTAL', direccion: 'Av. Prueba 123', ubigeo: { codigo: ubigeo, departamento: 'Tacna', provincia: 'Tacna', distrito: 'Distrito prueba' },
    });
    expect(s.status).toBe(201);
    expect(s.body).toMatchObject({ codigoEstablecimiento: codigo, tipo: 'HOSTAL', activo: true, ubigeo: { codigo: ubigeo, departamento: 'TACNA' } });
    // Quien la crea queda asignado
    const creador = await prisma.auditoria.findFirstOrThrow({ where: { accion: 'sucursal.crear', registro_id: BigInt(s.body.id) } });
    expect(await prisma.usuario_sucursal.count({ where: { sucursal_id: s.body.id, usuario_id: creador.usuario_id! } })).toBe(1);

    expect((await post('/empresa/sucursales', { nombre: 'Otra', codigoEstablecimiento: codigo, tipo: 'HOTEL', direccion: 'Av. Prueba 456', ubigeo: { codigo: '230101' } })).status).toBe(409);
    expect((await post('/empresa/sucursales', { nombre: 'Otra', codigoEstablecimiento: '12', tipo: 'HOTEL', direccion: 'Av. Prueba 456', ubigeo: { codigo: '230101' } })).status).toBe(400);

    // Sin comprobantes, el código se corrige; sin estadías ni caja abierta, se desactiva
    const nuevo = `7${String(Date.now()).slice(-3)}`;
    expect((await patch(`/empresa/sucursales/${s.body.id}`, { codigoEstablecimiento: nuevo })).body.codigoEstablecimiento).toBe(nuevo);
    expect((await patch(`/empresa/sucursales/${s.body.id}`, { activo: false })).body.activo).toBe(false);

    const conVentas = await prisma.comprobante.findFirstOrThrow({ select: { sucursal_id: true, sucursal: { select: { codigo_establecimiento: true } } } });
    const otro = conVentas.sucursal.codigo_establecimiento === '0999' ? '0998' : '0999';
    const bloqueado = await patch(`/empresa/sucursales/${conVentas.sucursal_id}`, { codigoEstablecimiento: otro });
    expect(bloqueado.status).toBe(400);
    expect(bloqueado.body.message).toMatch(/emitió comprobantes/);

    const lista = await get('/empresa/sucursales');
    expect(lista.body.map((x: { id: number }) => x.id)).toContain(s.body.id);
    expect((await get(`/empresa/ubigeos?q=${ubigeo}`)).body[0]).toMatchObject({ codigo: ubigeo });
  });

  it('certificado digital: producción lo exige, el nuevo queda en uso y alerta 30 días antes', async () => {
    await prisma.certificado_digital.updateMany({ data: { es_vigente: false } });
    expect((await get('/empresa/certificados/alerta')).body).toMatchObject({ estado: 'SIN_CERTIFICADO' });
    const sinCert = await patch('/empresa', { sunatEntorno: 'PRODUCCION' });
    expect(sinCert.status).toBe(400);
    expect(sinCert.body.message).toMatch(/certificado/);

    expect((await post('/empresa/certificados', { alias: 'Vencido', fechaEmision: sumarDias(hoy, -400), fechaVencimiento: sumarDias(hoy, -1) })).status).toBe(400);
    const porVencer = await post('/empresa/certificados', { alias: 'Certificado prueba', numeroSerie: 'AB12', emisor: 'Entidad de prueba', fechaEmision: sumarDias(hoy, -340), fechaVencimiento: sumarDias(hoy, 20) });
    expect(porVencer.status).toBe(201);
    expect(porVencer.body).toMatchObject({ enUso: true, dias: 20, estado: 'POR_VENCER' });
    expect((await get('/empresa/certificados/alerta')).body).toMatchObject({ alerta: true, estado: 'POR_VENCER', dias: 20 });

    const renovado = await post('/empresa/certificados', { alias: 'Certificado renovado', fechaEmision: hoy, fechaVencimiento: sumarDias(hoy, 365) });
    expect(renovado.body).toMatchObject({ enUso: true, estado: 'VIGENTE' });
    const lista = (await get('/empresa/certificados')).body as Array<{ id: number; enUso: boolean }>;
    expect(lista.filter((c) => c.enUso).map((c) => c.id)).toEqual([renovado.body.id]);
    expect((await get('/empresa/certificados/alerta')).body).toMatchObject({ alerta: false, estado: 'VIGENTE' });
    // El archivo y la clave no se guardan aquí
    const fila = await prisma.certificado_digital.findUniqueOrThrow({ where: { id: renovado.body.id } });
    expect(fila.archivo_ruta).toBe('');
    expect(fila.clave_cifrada.length).toBe(0);

    expect((await patch('/empresa', { sunatEntorno: 'PRODUCCION' })).body.sunatEntorno).toBe('PRODUCCION');
    expect((await patch('/empresa', { sunatEntorno: 'BETA' })).body.sunatEntorno).toBe('BETA');
  });

  it('tipo de cambio: uno por día, corregible, lo consulta compras', async () => {
    const fecha = sumarDias(hoy, -1);
    expect((await post('/empresa/tipos-cambio', { fecha: sumarDias(hoy, 1), compra: 3.7, venta: 3.8 })).status).toBe(400);
    expect((await post('/empresa/tipos-cambio', { fecha, compra: 3.8, venta: 3.7 })).status).toBe(400);
    expect((await post('/empresa/tipos-cambio', { fecha, compra: 3.712, venta: 3.725 })).body).toEqual({ fecha, compra: '3.7120', venta: '3.7250' });
    expect((await post('/empresa/tipos-cambio', { fecha, compra: 3.714, venta: 3.726 })).body).toMatchObject({ compra: '3.7140' });
    expect((await post('/empresa/tipos-cambio', { fecha, compra: 3.714, venta: 3.726 }, compras)).status).toBe(403);
    const t = await get(`/empresa/tipos-cambio?desde=${fecha}&hasta=${fecha}`, compras);
    expect(t.status).toBe(200);
    expect(t.body.registrados).toEqual([{ fecha, compra: '3.7140', venta: '3.7260' }]);
    expect(t.body.vigente).toBeTruthy();
    expect((await get('/empresa/tipos-cambio?desde=2026-12-10&hasta=2026-12-01')).status).toBe(400);
  });
});
