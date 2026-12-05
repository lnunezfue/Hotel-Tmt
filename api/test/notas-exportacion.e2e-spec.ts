import { randomBytes } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { fechaLima } from '../src/modules/reservas/domain/reserva';
import { PrismaService } from '../src/prisma/prisma.service';
import { cookiesDe, crearApp, crearUsuarioPrueba, encabezadoCookies } from './utilidades';

/** Notas de crédito y débito (RF-FAC-12, RF-FAC-15) y exportación de hospedaje a no domiciliados. */
describe('Notas de crédito/débito y exportación (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let cookie: string;
  let sucursalId: number;
  let habs: Array<{ id: number; numero: string }> = [];
  let canalId: number;
  let turno24: number;
  let productoId: number;
  let siguiente = 0;
  const metodo: Record<string, number> = {};
  const tipos: Record<string, number> = {};
  const hoy = fechaLima(new Date());
  const haceDias = (n: number) => fechaLima(new Date(Date.now() - n * 86_400_000));

  const http = () => request(app.getHttpServer());
  const post = (ruta: string, body: unknown = {}, c = cookie) => http().post(`/api${ruta}`).set('Cookie', c).send(body as object);
  const get = (ruta: string, c = cookie) => http().get(`/api${ruta}`).set('Cookie', c);
  async function login(permisos: string[]) {
    const u = await crearUsuarioPrueba(prisma, { permisos });
    const res = await http().post('/api/auth/login').send({ username: u.username, password: u.password });
    expect(res.status).toBe(200);
    return encabezadoCookies(cookiesDe(res));
  }
  const stock = async () => Number((await prisma.producto_stock.findUniqueOrThrow({ where: { sucursal_id_producto_id: { sucursal_id: sucursalId, producto_id: productoId } } })).stock);

  async function cliente(tipo: 'DNI' | 'PAS' | 'DOC EXT', pais = 'PE') {
    const numero = tipo === 'DNI' ? String(10_000_000 + Math.floor(Math.random() * 89_999_999)).slice(0, 8) : `X${randomBytes(4).toString('hex').toUpperCase()}`;
    const r = await post('/clientes', { tipoDocumentoId: tipos[tipo], numeroDocumento: numero, nombres: 'Huésped', apellidos: `Notas ${numero.slice(-3)}`, pais });
    expect(r.status).toBe(201);
    return r.body.id as number;
  }
  async function estadia(clienteId: number, noches = 1) {
    const e = await post('/estancias', { habitacionId: habs[siguiente++].id, clienteId, canalId, turnoId: turno24, cantidad: noches, procedencia: 'Arica, Chile', motivoViaje: 'Turismo' });
    expect(e.status).toBe(201);
    return e.body.id as number;
  }
  const saldo = async (id: number) => Number((await get(`/estancias/${id}`)).body.cuenta.saldo);

  beforeAll(async () => {
    ({ app, prisma } = await crearApp());
    cookie = await login(['estancia.checkin', 'estancia.checkout', 'caja.abrir', 'caja.cerrar', 'habitacion.gestionar', 'config.empresa', 'cliente.gestionar', 'reserva.ver', 'comprobante.anular', 'inventario.gestionar']);
    sucursalId = (await get('/auth/me')).body.sucursalId as number;
    for (const t of (await get('/clientes/tipos-documento')).body as Array<{ id: number; abreviatura: string }>) tipos[t.abreviatura] = t.id;
    for (const m of (await get('/caja/metodos-pago')).body as Array<{ id: number; codigo: string }>) metodo[m.codigo] = m.id;
    const usados = new Set((await prisma.piso.findMany({ where: { sucursal_id: sucursalId } })).map((p) => p.numero));
    let numero = 80;
    while (usados.has(numero)) numero--;
    const doble = await prisma.tipo_habitacion.findFirstOrThrow({ where: { nombre: 'Doble' } });
    const piso = await post('/hospedaje/plano/pisos', { numero, nombre: `Piso ${numero}`, habitaciones: 8, tipoHabitacionId: doble.id });
    expect(piso.status).toBe(201);
    habs = await prisma.habitacion.findMany({ where: { piso_id: piso.body.id as number }, orderBy: { numero: 'asc' }, select: { id: true, numero: true } });
    canalId = (await prisma.canal_venta.findFirstOrThrow({ where: { nombre: 'Recepción' } })).id;
    turno24 = (await prisma.turno.findFirstOrThrow({ where: { duracion_horas: 24 } })).id;
    expect([200, 201, 409]).toContain((await post('/caja/abrir', { monto: 100 })).status);
    const cat = await post('/productos/categorias', { nombre: `Notas e2e ${randomBytes(3).toString('hex')}` });
    const prod = await post('/productos', { nombre: `Agua notas ${randomBytes(3).toString('hex')}`, categoriaId: cat.body.id, precio: 3, tipo: 'BIEN', controlaStock: true, stockMinimo: 0 });
    productoId = prod.body.id;
    expect((await post('/inventario/ajustes', { productoId, concepto: 'AJUSTE_POSITIVO', cantidad: 10, observacion: 'Stock para notas' })).status).toBe(201);
  });

  afterAll(async () => {
    if (prisma && habs.length) await prisma.estancia.updateMany({ where: { habitacion_id: { in: habs.map((h) => h.id) }, estado: 'ACTIVA' }, data: { estado: 'ANULADA' } });
    await app?.close();
  });

  describe('Notas sobre una boleta', () => {
    let boletaId: number;
    let total: number;

    beforeAll(async () => {
      const e = await estadia(await cliente('DNI'));
      expect((await post(`/estancias/${e}/consumos`, { lineas: [{ productoId, cantidad: 2 }] })).status).toBe(200);
      expect(await stock()).toBe(8);
      total = await saldo(e);
      const co = await post(`/estancias/${e}/checkout`, { tipoComprobante: 'BOLETA', pagos: [{ metodoPagoId: metodo.EFECTIVO, monto: total }] });
      expect(co.status).toBe(200);
      boletaId = co.body.comprobanteId;
    });

    it('opciones: saldo, líneas, motivos del catálogo y series B', async () => {
      const o = await get(`/comprobantes/${boletaId}/notas/opciones`);
      expect(o.status).toBe(200);
      expect(o.body.saldo).toBe(total.toFixed(2));
      expect(o.body.lineas).toHaveLength(2);
      expect(o.body.lineas[1]).toMatchObject({ item: 2, cantidad: 2, queda: 2 });
      expect(o.body.motivos.map((m: { tipo: string; codigo: string }) => `${m.tipo}:${m.codigo}`)).toEqual(expect.arrayContaining(['NOTA_CREDITO:01', 'NOTA_CREDITO:07', 'NOTA_DEBITO:02']));
      expect(o.body.motivos.some((m: { codigo: string; tipo: string }) => m.tipo === 'NOTA_CREDITO' && m.codigo === '13')).toBe(false);
      expect(o.body.series.NOTA_CREDITO.every((s: { serie: string }) => s.serie.startsWith('B'))).toBe(true);
      expect(o.body.series.NOTA_CREDITO.length).toBeGreaterThan(0);
    });

    it('devolución por ítem: serie B, la mercadería vuelve al almacén y no se pasa de lo vendido', async () => {
      const nc = await post(`/comprobantes/${boletaId}/notas`, { tipo: 'NOTA_CREDITO', motivo: '07', sustento: 'Devolvió una botella cerrada', items: [{ item: 2, cantidad: 1 }] });
      expect(nc.status).toBe(201);
      expect(nc.body.numero).toMatch(/^B[A-Z0-9]{3}-\d{8}$/);
      expect(nc.body.total).toBe('3.00');
      expect(await stock()).toBe(9);
      expect((await post(`/comprobantes/${boletaId}/notas`, { tipo: 'NOTA_CREDITO', motivo: '07', sustento: 'Otra devolución', items: [{ item: 2, cantidad: 2 }] })).body.message).toMatch(/solo quedan 1/);
      // Ya tiene una nota: la anulación total no procede
      const total2 = await post(`/comprobantes/${boletaId}/notas`, { tipo: 'NOTA_CREDITO', motivo: '01', sustento: 'Anular todo' });
      expect(total2.status).toBe(400);
      expect(total2.body.message).toMatch(/ya tiene notas/);
      const d = (await get(`/comprobantes/${nc.body.id}`)).body;
      expect(d.referencia).toMatchObject({ id: boletaId, tipo: 'BOLETA', motivoCodigo: '07', sustento: 'Devolvió una botella cerrada' });
      const est = (await get(`/comprobantes/${nc.body.id}/estructura`)).body;
      expect(est.documentoModificado).toMatchObject({ tipo: '03', motivo: '07' });
      expect(await prisma.auditoria.count({ where: { accion: 'comprobante.nota', registro_id: BigInt(nc.body.id) } })).toBe(1);
    });

    it('disminución en el valor hasta el saldo y nota de débito', async () => {
      const sobra = await post(`/comprobantes/${boletaId}/notas`, { tipo: 'NOTA_CREDITO', motivo: '09', sustento: 'Compensación por ruido', monto: total });
      expect(sobra.status).toBe(400);
      expect(sobra.body.message).toMatch(/supera/);
      expect((await post(`/comprobantes/${boletaId}/notas`, { tipo: 'NOTA_CREDITO', motivo: '09', sustento: 'Compensación por ruido', monto: 5 })).status).toBe(201);
      const nd = await post(`/comprobantes/${boletaId}/notas`, { tipo: 'NOTA_DEBITO', motivo: '03', sustento: 'Penalidad por daño a la toalla', monto: 10 });
      expect(nd.status).toBe(201);
      expect(nd.body.numero).toMatch(/^B/);
      const o = (await get(`/comprobantes/${boletaId}/notas/opciones`)).body;
      // total − 3 − 5 + 10
      expect(o.saldo).toBe((total - 3 - 5 + 10).toFixed(2));
      expect(o.notas).toHaveLength(3);
      expect((await get(`/comprobantes/${boletaId}`)).body.notas).toHaveLength(3);
    });

    it('motivo no admitido, sustento corto y sin permiso', async () => {
      expect((await post(`/comprobantes/${boletaId}/notas`, { tipo: 'NOTA_CREDITO', motivo: '13', sustento: 'Ajuste de cuotas', monto: 1 })).status).toBe(400);
      expect((await post(`/comprobantes/${boletaId}/notas`, { tipo: 'NOTA_CREDITO', motivo: '09', sustento: 'no', monto: 1 })).status).toBe(400);
      const recepcion = await login(['estancia.checkout', 'comprobante.emitir']);
      expect((await post(`/comprobantes/${boletaId}/notas`, { tipo: 'NOTA_CREDITO', motivo: '09', sustento: 'Sin permiso', monto: 1 }, recepcion)).status).toBe(403);
    });

    it('un comprobante interno no admite notas', async () => {
      const e = await estadia(await cliente('DNI'));
      const co = await post(`/estancias/${e}/checkout`, { tipoComprobante: 'INTERNO', pagos: [{ metodoPagoId: metodo.EFECTIVO, monto: await saldo(e) }] });
      expect(co.status).toBe(200);
      const o = await get(`/comprobantes/${co.body.comprobanteId}/notas/opciones`);
      expect(o.status).toBe(400);
      expect(o.body.message).toMatch(/interno/);
    });
  });

  describe('Exportación de hospedaje a no domiciliados', () => {
    it('pide pasaporte o documento extranjero, huésped no peruano y hasta 60 días desde su ingreso', async () => {
      const peruano = await estadia(await cliente('DNI'));
      const conDni = await post(`/estancias/${peruano}/checkout`, { tipoComprobante: 'FACTURA', exportacion: { tam: 'TAM123456', fechaIngreso: haceDias(3) }, pagos: [] });
      expect(conDni.status).toBe(400);
      expect(conDni.body.message).toMatch(/pasaporte/);
      const turista = await estadia(await cliente('PAS', 'US'));
      const vencido = await post(`/estancias/${turista}/checkout`, { tipoComprobante: 'FACTURA', exportacion: { tam: 'TAM123456', fechaIngreso: haceDias(75) }, pagos: [] });
      expect(vencido.status).toBe(400);
      expect(vencido.body.message).toMatch(/60/);
      expect((await post(`/estancias/${turista}/checkout`, { tipoComprobante: 'INTERNO', exportacion: { tam: 'TAM123456', fechaIngreso: haceDias(3) }, pagos: [] })).status).toBe(400);
      // La exportación se sustenta con factura, no con boleta (RCP art. 4 num. 1.1 inc. d)
      const conBoleta = await post(`/estancias/${turista}/checkout`, { tipoComprobante: 'BOLETA', exportacion: { tam: 'TAM123456', fechaIngreso: haceDias(3) }, pagos: [] });
      expect(conBoleta.status).toBe(400);
      expect(conBoleta.body.message).toMatch(/en factura/);
      // Sin exportación, una factura a un pasaporte sigue exigiendo RUC
      expect((await post(`/estancias/${turista}/checkout`, { tipoComprobante: 'FACTURA', pagos: [] })).status).toBe(400);
    });

    it('factura de exportación: hospedaje sin IGV por su valor de venta, consumo gravado, operación 0202', async () => {
      const e = await estadia(await cliente('DOC EXT', 'CL'), 2);
      expect((await post(`/estancias/${e}/consumos`, { lineas: [{ productoId, cantidad: 1 }] })).status).toBe(200);
      const cuenta = (await get(`/estancias/${e}`)).body.cuenta;
      const hospedaje = cuenta.lineas.find((l: { tipo: string }) => l.tipo === 'HOSPEDAJE');
      const base = Math.round(Math.round(Number(hospedaje.total) * 100) / 1.18) / 100;
      const esperado = Math.round((base + 3) * 100) / 100;
      // Se cobra el total sin el IGV del hospedaje: pagar el saldo con IGV deja vuelto
      const co = await post(`/estancias/${e}/checkout`, { tipoComprobante: 'FACTURA', exportacion: { tam: ' tam 998877 ', fechaIngreso: haceDias(4) }, pagos: [{ metodoPagoId: metodo.TARJETA, monto: esperado }] });
      expect(co.status).toBe(200);
      expect(co.body.total).toBe(esperado.toFixed(2));
      expect(co.body.comprobante).toMatch(/^F/);
      const d = (await get(`/comprobantes/${co.body.comprobanteId}`)).body;
      expect(d).toMatchObject({ tipo: 'FACTURA', tipoOperacion: '0202', exportacion: base.toFixed(2), igv: '0.46' });
      expect(d.observaciones).toMatch(/^EXPORTACIÓN DE SERVICIOS – DECRETO LEGISLATIVO N° 919\. TAM TAM998877/);
      const est = (await get(`/comprobantes/${co.body.comprobanteId}/estructura`)).body;
      expect(est).toMatchObject({ tipoOperacion: '0202', totales: { exportacion: base, gravada: 2.54 } });
      expect(est.cliente.tipoDocumento).toBe('B');
      expect(est.items.map((i: { afectacionIgv: string }) => i.afectacionIgv)).toEqual(['40', '10']);
      const fila = await prisma.estancia.findUniqueOrThrow({ where: { id: BigInt(e) } });
      expect(fila).toMatchObject({ tam_numero: 'TAM998877' });
      expect(fila.fecha_ingreso_pais!.toISOString().slice(0, 10)).toBe(haceDias(4));

      // Nota de crédito total sobre la exportación: serie F, mismas afectaciones, cuadra
      const nc = await post(`/comprobantes/${co.body.comprobanteId}/notas`, { tipo: 'NOTA_CREDITO', motivo: '01', sustento: 'El huésped canceló la estadía' });
      expect(nc.status).toBe(201);
      expect(nc.body.numero).toMatch(/^F/);
      expect(nc.body.total).toBe(esperado.toFixed(2));
      const estNc = (await get(`/comprobantes/${nc.body.id}/estructura`)).body;
      expect(estNc).toMatchObject({ tipo: 'NOTA_CREDITO', documentoModificado: { tipo: '01', motivo: '01' }, totales: { exportacion: base } });
      expect((await get(`/comprobantes/${co.body.comprobanteId}/notas/opciones`)).body.saldo).toBe('0.00');

      // Registro de ventas (formato 14.1): la factura con su exportación y la nota en negativo con su referencia
      const reporte = await login(['reporte.ver']);
      const rv = await http().get(`/api/reportes/registro-ventas?desde=${hoy}&hasta=${hoy}`).set('Cookie', reporte);
      expect(rv.status).toBe(200);
      type Fila = { tipoCp: string; serie: string; numero: number; exportacion: number; total: number; refSerie: string | null; refNumero: number | null; refTipo: string | null };
      const filas = rv.body.filas as Fila[];
      const [sF, nF] = co.body.comprobante.split('-');
      const [sN, nN] = nc.body.numero.split('-');
      expect(filas.find((f) => f.serie === sF && f.numero === Number(nF))).toMatchObject({ tipoCp: '01', exportacion: base, total: esperado });
      expect(filas.find((f) => f.serie === sN && f.numero === Number(nN))).toMatchObject({ tipoCp: '07', exportacion: -base, total: -esperado, refTipo: '01', refSerie: sF, refNumero: Number(nF) });
      // Los comprobantes internos no son del registro
      expect(filas.every((f) => /^\d{2}$/.test(f.tipoCp))).toBe(true);
      expect(hoy).toBeTruthy();
    });
  });
});
