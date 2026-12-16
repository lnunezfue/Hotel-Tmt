import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { fechaLima } from '../src/modules/reservas/domain/reserva';
import { sumarDias } from '../src/modules/hospedaje/domain/tarifa';
import { PrismaService } from '../src/prisma/prisma.service';
import { cookiesDe, crearApp, crearUsuarioPrueba, encabezadoCookies } from './utilidades';

/** Panel gerencial (spec 2026-11-30): permisos, alcance por sucursal y forma del resumen. */
describe('Gerencia · panel gerencial (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const hoy = fechaLima(new Date());
  const desde = sumarDias(hoy, -29);

  const http = () => request(app.getHttpServer());
  async function login(permisos: string[]) {
    const u = await crearUsuarioPrueba(prisma, { permisos });
    const res = await http().post('/api/auth/login').send({ username: u.username, password: u.password });
    expect(res.status).toBe(200);
    return encabezadoCookies(cookiesDe(res));
  }

  beforeAll(async () => {
    ({ app, prisma } = await crearApp());
  });
  afterAll(async () => app?.close());

  it('solo con el permiso reporte.ver', async () => {
    const recepcion = await login(['estancia.checkin']);
    expect((await http().get(`/api/gerencia/resumen?desde=${desde}&hasta=${hoy}`).set('Cookie', recepcion)).status).toBe(403);
  });

  it('valida el periodo', async () => {
    const c = await login(['reporte.ver']);
    expect((await http().get(`/api/gerencia/resumen?desde=${hoy}&hasta=${desde}`).set('Cookie', c)).status).toBe(400);
    expect((await http().get('/api/gerencia/resumen?desde=2020-01-01&hasta=2026-11-30').set('Cookie', c)).status).toBe(400);
    expect((await http().get(`/api/gerencia/resumen?desde=hoy&hasta=${hoy}`).set('Cookie', c)).status).toBe(400);
  });

  it('resume las sucursales asignadas con indicadores, series y comparación', async () => {
    const c = await login(['reporte.ver']);
    const res = await http().get(`/api/gerencia/resumen?desde=${desde}&hasta=${hoy}`).set('Cookie', c);
    expect(res.status).toBe(200);
    const b = res.body;
    expect(b.periodo).toMatchObject({ desde, hasta: hoy, dias: 30 });
    expect(b.sucursales.length).toBeGreaterThanOrEqual(1);
    expect(b.indicadores).toEqual(expect.objectContaining({ ventas: expect.stringMatching(/^\d+\.\d{2}$/), ocupacion: expect.any(Number), tarifaMedia: expect.any(String), revpar: expect.any(String), habitaciones: expect.any(Number) }));
    expect(b.serieDiaria).toHaveLength(30);
    expect(b.llegadasPorHora).toHaveLength(24);
    expect(Object.keys(b.variacion)).toEqual(expect.arrayContaining(['ventas', 'ocupacion', 'estadias']));
    // La serie diaria suma lo mismo que las ventas del periodo
    const suma = b.serieDiaria.reduce((s: number, d: { ventas: string }) => s + Math.round(Number(d.ventas) * 100), 0);
    expect(suma).toBe(Math.round(Number(b.indicadores.ventas) * 100));
    expect(b.porSucursal.map((s: { id: number }) => s.id).sort()).toEqual(b.sucursales.map((s: { id: number }) => s.id).sort());
  });

  it('mide las limpiezas del periodo con su tiempo esperado (desalojo y limpieza)', async () => {
    const c = await login(['reporte.ver', 'habitacion.cambiar_estado']);
    const principal = (await http().get('/api/auth/me').set('Cookie', c)).body.sucursalId as number;
    const tiempos = async () => (await http().get(`/api/gerencia/resumen?desde=${hoy}&hasta=${hoy}&sucursal=${principal}`).set('Cookie', c)).body.tiempos;
    const antes = await tiempos();
    expect(antes).toEqual(expect.objectContaining({ toleranciaMin: 5, salidas: expect.any(Object), limpiezas: expect.any(Object), detalle: expect.any(Array), porHabitacion: expect.any(Array) }));

    const libre = await prisma.habitacion.findFirstOrThrow({ where: { sucursal_id: principal, activo: true, estado_habitacion: { codigo: 'DESOCUPADA' } } });
    const cambiar = (estado: string) => http().patch(`/api/hospedaje/habitaciones/${libre.id}/estado`).set('Cookie', c).send({ estado });
    expect((await cambiar('LIMPIEZA')).status).toBe(200);
    const enCurso = await tiempos();
    expect(enCurso.limpiezas.total).toBe(antes.limpiezas.total + 1);
    expect(enCurso.limpiezas.enCurso).toBe(antes.limpiezas.enCurso + 1);
    expect((await cambiar('DESOCUPADA')).status).toBe(200);
    const despues = await tiempos();
    expect(despues.limpiezas.enCurso).toBe(antes.limpiezas.enCurso);
    expect(despues.limpiezas.promedioMin).toEqual(expect.any(Number));
  });

  it('una sucursal no asignada se rechaza', async () => {
    const c = await login(['reporte.ver']);
    const propias = (await http().get(`/api/gerencia/resumen?desde=${hoy}&hasta=${hoy}`).set('Cookie', c)).body.sucursales as Array<{ id: number }>;
    const ajena = await prisma.sucursal.create({ data: { empresa_id: (await prisma.empresa.findFirstOrThrow()).id, codigo_establecimiento: `9${String(Date.now()).slice(-3)}`, nombre: 'Sucursal ajena (prueba)', direccion: 'Tacna', ubigeo_codigo: '230101' } });
    try {
      expect((await http().get(`/api/gerencia/resumen?desde=${hoy}&hasta=${hoy}&sucursal=${ajena.id}`).set('Cookie', c)).status).toBe(403);
      const una = await http().get(`/api/gerencia/resumen?desde=${hoy}&hasta=${hoy}&sucursal=${propias[0].id}`).set('Cookie', c);
      expect(una.status).toBe(200);
      expect(una.body.porSucursal).toHaveLength(1);
    } finally {
      await prisma.sucursal.delete({ where: { id: ajena.id } });
    }
  });

  it('ventas del periodo con filtros (RF-REP-05)', async () => {
    const limpieza = await login(['habitacion.cambiar_estado']);
    expect((await http().get(`/api/comprobantes/ventas?desde=${desde}&hasta=${hoy}`).set('Cookie', limpieza)).status).toBe(403);
    const c = await login(['reporte.ver']);
    expect((await http().get(`/api/comprobantes/ventas?desde=${hoy}&hasta=${desde}`).set('Cookie', c)).status).toBe(400);
    const todas = await http().get(`/api/comprobantes/ventas?desde=${desde}&hasta=${hoy}`).set('Cookie', c);
    expect(todas.status).toBe(200);
    const validas = todas.body.filas.filter((f: { estadoSunat: string }) => f.estadoSunat !== 'ANULADO');
    if (!todas.body.truncado) {
      expect(todas.body.resumen.cantidad).toBe(validas.length);
      // Las notas de crédito restan de lo vendido
      expect(Math.round(Number(todas.body.resumen.total) * 100)).toBe(validas.reduce((s: number, f: { total: string; tipo: string }) => s + (f.tipo === 'NOTA_CREDITO' ? -1 : 1) * Math.round(Number(f.total) * 100), 0));
    }
    const boletas = await http().get(`/api/comprobantes/ventas?desde=${desde}&hasta=${hoy}&tipo=BOLETA`).set('Cookie', c);
    expect(boletas.body.filas.every((f: { tipo: string }) => f.tipo === 'BOLETA')).toBe(true);
    expect((await http().get(`/api/comprobantes/ventas?desde=${desde}&hasta=${hoy}&tipo=OTRO`).set('Cookie', c)).status).toBe(400);
  });
});
