import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { PrismaService } from '../src/prisma/prisma.service';
import { hoyLima, sumarDias } from '../src/modules/hospedaje/domain/tarifa';
import { cookiesDe, crearApp, crearUsuarioPrueba, encabezadoCookies } from './utilidades';

/** Pedidos de gerencia del 8/12: una sesión por usuario, franjas por turno y precios con desde/hasta y avisos. */
describe('Ajustes de gerencia 8/12 (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const http = () => request(app.getHttpServer());
  async function login(u: { username: string; password: string }) {
    const res = await http().post('/api/auth/login').send({ username: u.username, password: u.password });
    expect(res.status).toBe(200);
    return { cookie: encabezadoCookies(cookiesDe(res)), crudas: cookiesDe(res) };
  }

  beforeAll(async () => {
    ({ app, prisma } = await crearApp());
  });
  afterAll(async () => {
    await app?.close();
  });

  describe('una sola sesión por usuario', () => {
    it('al ingresar en otro dispositivo se cierra la sesión anterior, con su motivo', async () => {
      const u = await crearUsuarioPrueba(prisma, { permisos: ['reserva.ver'] });
      const a = await login(u);
      expect((await http().get('/api/auth/me').set('Cookie', a.cookie)).status).toBe(200);

      const b = await login(u);
      // El dispositivo anterior queda fuera de inmediato, no cuando vence su acceso
      const viejo = await http().get('/api/auth/me').set('Cookie', a.cookie);
      expect(viejo.status).toBe(401);
      expect(viejo.body.codigo).toBe('ACCESO_EXPIRADO');
      const renueva = await http().post('/api/auth/refresh').set('Cookie', a.cookie);
      expect(renueva.status).toBe(401);
      expect(renueva.body).toMatchObject({ codigo: 'SESION_CERRADA', motivo: 'OTRO_DISPOSITIVO' });
      // El nuevo sigue trabajando
      expect((await http().get('/api/auth/me').set('Cookie', b.cookie)).status).toBe(200);
      const sesiones = await prisma.sesion_usuario.findMany({ where: { usuario: { username: u.username } } });
      expect(sesiones.filter((s) => s.revocada_at === null)).toHaveLength(1);
      expect(sesiones.find((s) => s.revocada_at !== null)?.motivo_revocacion).toBe('OTRO_DISPOSITIVO');
    });

    it('la contraseña temporal obliga a crear una propia al primer ingreso', async () => {
      const u = await crearUsuarioPrueba(prisma, { permisos: ['reserva.ver'] });
      await prisma.usuario.update({ where: { id: u.id }, data: { debe_cambiar_clave: true } });
      const s = await login(u);
      const bloqueado = await http().get('/api/reservas?desde=2026-12-01&hasta=2026-12-02').set('Cookie', s.cookie);
      expect(bloqueado.status).toBe(403);
      expect(bloqueado.body.codigo).toBe('CAMBIO_CLAVE_REQUERIDO');
    });
  });

  describe('franjas por turno', () => {
    let admin: string;
    let antes: Record<string, unknown>;
    let t3: number;
    let t6: number;
    let t24: number;
    beforeAll(async () => {
      admin = (await login(await crearUsuarioPrueba(prisma, { permisos: ['operacion.configurar', 'reserva.ver'] }))).cookie;
      antes = (await http().get('/api/hospedaje/operacion').set('Cookie', admin)).body;
      const turnos = await prisma.turno.findMany({ where: { activo: true } });
      t3 = turnos.find((t) => t.duracion_horas === 3)!.id;
      t6 = turnos.find((t) => t.duracion_horas === 6)!.id;
      t24 = turnos.find((t) => t.duracion_horas === 24)!.id;
    });
    afterAll(async () => {
      const { configurada: _c, ...op } = antes as { configurada: boolean; horaSalidaNoche: string | null; franjas: Array<Record<string, unknown>> };
      await http().put('/api/hospedaje/operacion').set('Cookie', admin).send({ ...op, horaSalidaNoche: op.horaSalidaNoche ?? '09:00', franjas: op.franjas.map(({ horas: _h, ...f }) => f) });
    });
    const base = () => ({ cobroAlIngreso: true, vendeConsumos: true, minutosLimpieza: 30, horaSalidaNoche: '09:00', turnoSugeridoId: null });

    it('guarda los turnos de cada franja y permite compartir horario con turnos distintos', async () => {
      const r = await http().put('/api/hospedaje/operacion').set('Cookie', admin).send({
        ...base(),
        franjas: [
          { nombre: 'Tarde 3 h', desde: '12:00', hasta: '00:00', salidaMaxima: '00:00', diasDespues: 1, turnoIds: [t3] },
          { nombre: 'Tarde 6 h', desde: '12:00', hasta: '00:00', salidaMaxima: '06:00', diasDespues: 1, turnoIds: [t6] },
        ],
      });
      expect(r.status).toBe(200);
      expect(r.body.franjas).toEqual([
        expect.objectContaining({ nombre: 'Tarde 3 h', turnoIds: [t3], horas: [3] }),
        expect.objectContaining({ nombre: 'Tarde 6 h', turnoIds: [t6], horas: [6] }),
      ]);
    });

    it('rechaza el mismo horario para el mismo turno y la noche completa en una franja', async () => {
      const cruce = await http().put('/api/hospedaje/operacion').set('Cookie', admin).send({
        ...base(),
        franjas: [
          { nombre: 'Tarde A', desde: '12:00', hasta: '00:00', salidaMaxima: '06:00', diasDespues: 1, turnoIds: [t3] },
          { nombre: 'Noche B', desde: '18:00', hasta: '00:00', salidaMaxima: '06:00', diasDespues: 1, turnoIds: [t3, t6] },
        ],
      });
      expect(cruce.status).toBe(400);
      expect(cruce.body.message).toContain('turnos distintos');
      const noche = await http().put('/api/hospedaje/operacion').set('Cookie', admin).send({
        ...base(),
        franjas: [{ nombre: 'Noche', desde: '12:00', hasta: '00:00', salidaMaxima: '06:00', diasDespues: 1, turnoIds: [t24] }],
      });
      expect(noche.status).toBe(400);
    });
  });

  describe('precios con desde/hasta y avisos', () => {
    let cookie: string;
    let tipoId: number;
    let canalId: number;
    let turnoId: number;
    const hoy = hoyLima();
    beforeAll(async () => {
      cookie = (await login(await crearUsuarioPrueba(prisma, { permisos: ['tarifa.editar', 'reserva.ver', 'habitacion.gestionar'] }))).cookie;
      const me = (await http().get('/api/auth/me').set('Cookie', cookie)).body;
      const sucursal = await prisma.sucursal.findUniqueOrThrow({ where: { id: me.sucursalId } });
      const tipo = await prisma.tipo_habitacion.create({ data: { empresa_id: sucursal.empresa_id, nombre: `Prueba precios ${Date.now()}`, capacidad_adultos: 2 } });
      tipoId = tipo.id;
      const otra = await prisma.habitacion.findFirstOrThrow({ where: { sucursal_id: me.sucursalId, activo: true } });
      await prisma.habitacion.create({
        data: { sucursal_id: me.sucursalId, piso_id: otra.piso_id, tipo_habitacion_id: tipoId, estado_habitacion_id: otra.estado_habitacion_id, numero: `P${String(Date.now()).slice(-6)}`, activo: true },
      });
      canalId = (await prisma.canal_venta.findFirstOrThrow({ where: { empresa_id: sucursal.empresa_id, nombre: 'Recepción' } })).id;
      turnoId = (await prisma.turno.findFirstOrThrow({ where: { duracion_horas: 3 } })).id;
    });
    afterAll(async () => {
      await prisma.habitacion.updateMany({ where: { tipo_habitacion_id: tipoId }, data: { activo: false } });
      await prisma.tipo_habitacion.update({ where: { id: tipoId }, data: { activo: false } });
    });
    const tarifa = (body: object) => http().post('/api/hospedaje/tarifas').set('Cookie', cookie).send({ tipoId, canalId, turnoId, ...body });

    it('una habitación sin ningún precio aparece en los avisos y el check-in dice qué falta', async () => {
      const a = (await http().get('/api/hospedaje/tarifas/alertas').set('Cookie', cookie)).body;
      expect(a.tiposSinPrecio.map((t: { id: number }) => t.id)).toContain(tipoId);
      const v = await http().get(`/api/hospedaje/tarifas/vigente?tipoId=${tipoId}&canalId=${canalId}&turnoId=${turnoId}`).set('Cookie', cookie);
      expect(v.status).toBe(404);
      expect(v.body.codigo).toBe('SIN_PRECIO');
      expect(v.body.message).toContain('Hotel y tarifas');
    });

    it('un precio con fin avisa cuándo queda sin precio; una temporada retoma el precio base', async () => {
      const fin = sumarDias(hoy, 10);
      expect((await tarifa({ precio: 40, desde: hoy, hasta: fin })).status).toBe(201);
      let a = (await http().get('/api/hospedaje/tarifas/alertas').set('Cookie', cookie)).body;
      expect(a.tiposSinPrecio.map((t: { id: number }) => t.id)).not.toContain(tipoId);
      expect(a.sinPrecio).toContainEqual(expect.objectContaining({ tipoId, canalId, turnoId, desde: sumarDias(fin, 1), yaSinPrecio: false }));

      // Precio base sin fin desde mañana y una temporada encima: al terminar vuelve el base
      expect((await tarifa({ precio: 50, desde: sumarDias(hoy, 1) })).status).toBe(201);
      const temporada = await tarifa({ precio: 80, desde: sumarDias(hoy, 20), hasta: sumarDias(hoy, 25) });
      expect(temporada.status).toBe(201);
      expect(temporada.body.retoma).toEqual({ precio: '50.00', desde: sumarDias(hoy, 26), hasta: null });
      const precioEl = async (dias: number) =>
        (await http().get(`/api/hospedaje/tarifas/vigente?tipoId=${tipoId}&canalId=${canalId}&turnoId=${turnoId}&fecha=${sumarDias(hoy, dias)}`).set('Cookie', cookie)).body.precio;
      expect(await precioEl(0)).toBe('40.00');
      expect(await precioEl(15)).toBe('50.00');
      expect(await precioEl(22)).toBe('80.00');
      expect(await precioEl(30)).toBe('50.00');
      a = (await http().get('/api/hospedaje/tarifas/alertas').set('Cookie', cookie)).body;
      expect(a.sinPrecio.find((x: { tipoId: number }) => x.tipoId === tipoId)).toBeUndefined();
    });

    it('rechaza un fin antes del inicio o fechas pasadas', async () => {
      expect((await tarifa({ precio: 60, desde: sumarDias(hoy, 5), hasta: sumarDias(hoy, 4) })).status).toBe(400);
      expect((await tarifa({ precio: 60, desde: sumarDias(hoy, -1) })).status).toBe(400);
    });
  });
});
