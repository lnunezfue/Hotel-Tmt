import { randomBytes } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { fechaLima } from '../src/modules/reservas/domain/reserva';
import { PrismaService } from '../src/prisma/prisma.service';
import { cookiesDe, crearApp, crearUsuarioPrueba, encabezadoCookies } from './utilidades';

/** RUC 20 con dígito verificador válido (módulo 11), distinto en cada prueba. */
function rucAleatorio(): string {
  const cuerpo = `20${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;
  const suma = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2].reduce((s, p, i) => s + p * Number(cuerpo[i]), 0);
  return `${cuerpo}${(11 - (suma % 11)) % 10}`;
}

/** S-11: proveedores, compras, stock por sucursal, kardex, ajustes, transferencias y consumo de la tiendita (RF-COM-01 a 08). */
describe('Compras e inventario (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let almacen: string;
  let recepcion: string;
  let sucursalId: number;
  let otraSucursalId: number;
  let productoId: number;
  let proveedorId: number;
  let compraPen: number;
  let compraUsd: number;
  let habs: Array<{ id: number; numero: string }> = [];
  const hoy = fechaLima(new Date());

  const http = () => request(app.getHttpServer());
  const post = (ruta: string, body: unknown, c = almacen) => http().post(`/api${ruta}`).set('Cookie', c).send(body as object);
  const patch = (ruta: string, body: unknown, c = almacen) => http().patch(`/api${ruta}`).set('Cookie', c).send(body as object);
  const get = (ruta: string, c = almacen) => http().get(`/api${ruta}`).set('Cookie', c);
  const del = (ruta: string, c = almacen) => http().delete(`/api${ruta}`).set('Cookie', c);
  async function login(permisos: string[]) {
    const u = await crearUsuarioPrueba(prisma, { permisos });
    const res = await http().post('/api/auth/login').send({ username: u.username, password: u.password });
    expect(res.status).toBe(200);
    return encabezadoCookies(cookiesDe(res));
  }
  const stock = async (c = almacen) => {
    const r = (await get('/inventario/stock', c)).body as { productos: Array<{ id: number; stock: string; bajoMinimo: boolean; costoPromedio: string }> };
    return r.productos.find((p) => p.id === productoId)!;
  };

  beforeAll(async () => {
    ({ app, prisma } = await crearApp());
    almacen = await login(['compra.registrar', 'inventario.gestionar']);
    recepcion = await login(['estancia.checkin', 'estancia.checkout', 'cliente.gestionar', 'habitacion.gestionar', 'reserva.ver']);
    sucursalId = (await get('/auth/me')).body.sucursalId as number;
    const empresa = await prisma.empresa.findFirstOrThrow({ orderBy: { id: 'asc' } });
    otraSucursalId = (await prisma.sucursal.findFirstOrThrow({ where: { empresa_id: empresa.id, id: { not: sucursalId } } })).id;

    const catalogo = (await get('/productos/catalogo')).body as { unidades: Array<{ id: number; codigo: string }> };
    const cat = await post('/productos/categorias', { nombre: `Bebidas e2e ${randomBytes(3).toString('hex')}` });
    expect(cat.status).toBe(201);
    const prod = await post('/productos', { nombre: `Agua e2e ${randomBytes(3).toString('hex')}`, categoriaId: cat.body.id, precio: 3, tipo: 'BIEN', unidadId: catalogo.unidades.find((u) => u.codigo === 'BO')!.id, controlaStock: true, stockMinimo: 5 });
    expect(prod.status).toBe(201);
    expect(prod.body).toMatchObject({ controlaStock: true, stockMinimo: '5.000' });
    productoId = prod.body.id;
  });

  afterAll(async () => {
    if (prisma && habs.length) {
      await prisma.estancia.updateMany({ where: { habitacion_id: { in: habs.map((h) => h.id) }, estado: 'ACTIVA' }, data: { estado: 'ANULADA' } });
    }
    await app?.close();
  });

  it('proveedores: RUC con dígito verificador, sin duplicados y documento fijo una vez que hay compras', async () => {
    expect((await post('/proveedores', { tipoDocumento: 'RUC', numeroDocumento: '20123456780', razonSocial: 'Mal RUC' })).status).toBe(400);
    const ruc = rucAleatorio();
    const p = await post('/proveedores', { tipoDocumento: 'RUC', numeroDocumento: ruc, razonSocial: '  Distribuidora   E2E  ', telefono: '952 000 111', email: 'ventas@e2e.pe' });
    expect(p.status).toBe(201);
    expect(p.body).toMatchObject({ tipoDocumento: 'RUC', numeroDocumento: ruc, razonSocial: 'Distribuidora E2E', activo: true });
    proveedorId = p.body.id;
    expect((await post('/proveedores', { tipoDocumento: 'RUC', numeroDocumento: ruc, razonSocial: 'Otra' })).status).toBe(409);
    expect((await post('/proveedores', { tipoDocumento: 'RUC', numeroDocumento: rucAleatorio(), razonSocial: 'X', email: 'no-es-correo' })).status).toBe(400);
    expect((await get(`/proveedores?q=${ruc}`)).body).toHaveLength(1);
    expect((await post('/proveedores', { tipoDocumento: 'RUC', numeroDocumento: rucAleatorio(), razonSocial: 'Sin permiso' }, recepcion)).status).toBe(403);
    expect(await prisma.auditoria.count({ where: { accion: 'proveedor.crear', registro_id: BigInt(proveedorId) } })).toBe(1);
  });

  it('registra una compra: totales, ingreso al kardex y costo promedio (RF-COM-02, 03 y 06)', async () => {
    const r = await post('/compras', {
      proveedorId, tipoDocumento: 'FACTURA', serie: 'f001', numero: '000123', fechaEmision: hoy, moneda: 'PEN', preciosIncluyenIgv: false,
      lineas: [{ productoId, cantidad: 24, costo: 1.5, afectacion: '10' }],
    });
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ documento: 'F001-123', subtotal: '36.00', igv: '6.48', total: '42.48', estado: 'REGISTRADA' });
    expect(r.body.lineas[0]).toMatchObject({ cantidad: '24.000', costoUnitario: '1.5000', afectacion: '10', unidad: 'BO' });
    compraPen = r.body.id;
    expect(await stock()).toMatchObject({ stock: '24.000', costoPromedio: '1.5000', bajoMinimo: false });
    expect(await prisma.auditoria.count({ where: { accion: 'compra.registrar', registro_id: BigInt(compraPen) } })).toBe(1);
  });

  it('el mismo documento del mismo proveedor no se registra dos veces (RF-COM-08)', async () => {
    const r = await post('/compras', { proveedorId, tipoDocumento: 'FACTURA', serie: 'F001', numero: '123', fechaEmision: hoy, lineas: [{ productoId, cantidad: 1, costo: 1 }] });
    expect(r.status).toBe(409);
    expect(r.body.message).toMatch(/ya está registrado/);
    expect(await stock()).toMatchObject({ stock: '24.000' });
  });

  it('compra en dólares: pide el tipo de cambio y pondera el costo en soles', async () => {
    const sinTc = await post('/compras', { proveedorId, tipoDocumento: 'FACTURA', serie: 'F001', numero: '900', fechaEmision: '2025-12-15', moneda: 'USD', lineas: [{ productoId, cantidad: 10, costo: 1 }] });
    if (sinTc.status !== 201) expect(sinTc.status).toBe(400); // sin tipo de cambio registrado para esa fecha
    else await post(`/compras/${sinTc.body.id}/anular`, { motivo: 'Prueba sin tipo de cambio' });
    const r = await post('/compras', {
      proveedorId, tipoDocumento: 'FACTURA', serie: 'F001', numero: '901', fechaEmision: hoy, moneda: 'USD', tipoCambio: 3.75, preciosIncluyenIgv: false,
      lineas: [{ productoId, cantidad: 10, costo: 1, afectacion: '10' }],
    });
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ moneda: 'USD', tipoCambio: '3.7500', total: '11.80' });
    compraUsd = r.body.id;
    // (24 × 1.50 + 10 × 3.75) / 34 = 2.1618
    expect(await stock()).toMatchObject({ stock: '34.000', costoPromedio: '2.1618' });
  });

  it('validaciones de la compra: fecha futura, factura de proveedor con DNI y sin permiso', async () => {
    const manana = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);
    expect((await post('/compras', { proveedorId, tipoDocumento: 'BOLETA', serie: 'B001', numero: '5', fechaEmision: manana, lineas: [{ productoId, cantidad: 1, costo: 1 }] })).status).toBe(400);
    const dni = await post('/proveedores', { tipoDocumento: 'DNI', numeroDocumento: String(40_000_000 + Math.floor(Math.random() * 9_999_999)), razonSocial: 'Bodega de la esquina' });
    expect(dni.status).toBe(201);
    expect((await post('/compras', { proveedorId: dni.body.id, tipoDocumento: 'FACTURA', serie: 'F001', numero: '7', fechaEmision: hoy, lineas: [{ productoId, cantidad: 1, costo: 1 }] })).status).toBe(400);
    expect((await post('/compras', { proveedorId, tipoDocumento: 'BOLETA', serie: 'B001', numero: '6', fechaEmision: hoy, lineas: [{ productoId, cantidad: 1, costo: 1 }] }, recepcion)).status).toBe(403);
  });

  it('el consumo de la habitación descuenta stock y vuelve si se anula; sin stock no se carga', async () => {
    const usados = new Set((await prisma.piso.findMany({ where: { sucursal_id: sucursalId } })).map((p) => p.numero));
    let numero = 85;
    while (usados.has(numero)) numero--;
    const tipo = await prisma.tipo_habitacion.findFirstOrThrow({ where: { nombre: { in: ['Doble', 'Matrimonial'] } }, orderBy: { id: 'asc' } });
    const piso = await post('/hospedaje/plano/pisos', { numero, nombre: `Piso ${numero}`, habitaciones: 1, tipoHabitacionId: tipo.id }, recepcion);
    expect(piso.status).toBe(201);
    habs = await prisma.habitacion.findMany({ where: { piso_id: piso.body.id as number }, select: { id: true, numero: true } });
    const dniTipo = (await get('/clientes/tipos-documento', recepcion)).body.find((t: { abreviatura: string }) => t.abreviatura === 'DNI').id;
    const cliente = await post('/clientes', { tipoDocumentoId: dniTipo, numeroDocumento: String(10_000_000 + Math.floor(Math.random() * 89_999_999)).slice(0, 8), nombres: 'Huésped', apellidos: 'Inventario', pais: 'PE' }, recepcion);
    expect(cliente.status).toBe(201);
    const canal = await prisma.canal_venta.findFirstOrThrow({ where: { nombre: 'Recepción' } });
    const turno = await prisma.turno.findFirstOrThrow({ where: { duracion_horas: 24 } });
    const e = await post('/estancias', { habitacionId: habs[0].id, clienteId: cliente.body.id, canalId: canal.id, turnoId: turno.id, cantidad: 1, procedencia: 'Tacna', motivoViaje: 'Turismo' }, recepcion);
    expect(e.status).toBe(201);

    expect((await post(`/estancias/${e.body.id}/consumos`, { lineas: [{ productoId, cantidad: 3 }] }, recepcion)).status).toBe(200);
    expect(await stock()).toMatchObject({ stock: '31.000' });
    const sinStock = await post(`/estancias/${e.body.id}/consumos`, { lineas: [{ productoId, cantidad: 40 }] }, recepcion);
    expect(sinStock.status).toBe(409);
    expect(sinStock.body.message).toMatch(/Stock insuficiente/);
    // El cargo no quedó: la transacción se revirtió
    const cuenta = (await get(`/estancias/${e.body.id}`, recepcion)).body as { cargos: Array<{ id: number; cantidad: number }> };
    expect(cuenta.cargos).toHaveLength(1);

    // Cargo suelto (frigobar) del mismo producto y su anulación
    const cargo = await post(`/estancias/${e.body.id}/cargos`, { productoId, cantidad: 2 }, recepcion);
    expect(cargo.status).toBe(200);
    expect(await stock()).toMatchObject({ stock: '29.000' });
    const ultimo = (cargo.body.cargos as Array<{ id: number }>).at(-1)!;
    expect((await del(`/estancias/${e.body.id}/cargos/${ultimo.id}`, recepcion)).status).toBe(200);
    expect(await stock()).toMatchObject({ stock: '31.000' });
  });

  it('ajustes y kardex con saldo (RF-COM-06)', async () => {
    expect((await post('/inventario/ajustes', { productoId, concepto: 'AJUSTE_NEGATIVO', cantidad: 100, observacion: 'Conteo físico' })).status).toBe(409);
    expect((await post('/inventario/ajustes', { productoId, concepto: 'MERMA', cantidad: 1, observacion: 'no' })).status).toBe(400);
    const m = await post('/inventario/ajustes', { productoId, concepto: 'MERMA', cantidad: 1, observacion: 'Botella rota en el almacén' });
    expect(m.status).toBe(201);
    expect(m.body.stock).toBe('30.000');
    const k = (await get(`/inventario/kardex/${productoId}`)).body as { saldoInicial: string; saldoFinal: string; movimientos: Array<{ concepto: string; ingreso: string | null; salida: string | null; saldo: string; documento: string | null }> };
    expect(k.saldoInicial).toBe('0.000');
    expect(k.saldoFinal).toBe('30.000');
    expect(k.movimientos.map((x) => x.concepto)).toEqual(['COMPRA', 'COMPRA', 'VENTA', 'VENTA', 'DEVOLUCION_CLIENTE', 'MERMA']);
    expect(k.movimientos[0]).toMatchObject({ ingreso: '24.000', salida: null, saldo: '24.000' });
    expect(k.movimientos[0].documento).toMatch(/^F001-123 · /);
    expect(k.movimientos.at(-1)).toMatchObject({ salida: '1.000', saldo: '30.000' });
  });

  it('transferencia a otra sucursal: sale de una y entra en la otra', async () => {
    expect((await post('/inventario/transferencias', { productoId, sucursalDestinoId: sucursalId, cantidad: 1 })).status).toBe(400);
    const t = await post('/inventario/transferencias', { productoId, sucursalDestinoId: otraSucursalId, cantidad: 5, observacion: 'Para el hostal' });
    expect(t.status).toBe(201);
    expect(t.body.stock).toBe('25.000');
    const destino = await prisma.producto_stock.findUniqueOrThrow({ where: { sucursal_id_producto_id: { sucursal_id: otraSucursalId, producto_id: productoId } } });
    expect(Number(destino.stock)).toBe(5);
    const par = await prisma.movimiento_inventario.findUniqueOrThrow({ where: { id: BigInt(t.body.salidaId) } });
    expect(Number(par.movimiento_par_id)).toBe(t.body.ingresoId);
  });

  it('alerta de stock mínimo (RF-COM-07) y el control de stock no se apaga con movimientos', async () => {
    expect((await patch(`/productos/${productoId}`, { stockMinimo: 40 })).status).toBe(200);
    expect(await stock()).toMatchObject({ bajoMinimo: true });
    const filtrado = (await get('/inventario/stock?bajoMinimo=1')).body as { productos: Array<{ id: number }>; alertas: number };
    expect(filtrado.productos.some((p) => p.id === productoId)).toBe(true);
    expect(filtrado.alertas).toBeGreaterThan(0);
    expect((await patch(`/productos/${productoId}`, { controlaStock: false })).status).toBe(400);
  });

  it('anular una compra devuelve la mercadería al proveedor; si ya se consumió, no se anula', async () => {
    const r = await post(`/compras/${compraUsd}/anular`, { motivo: 'Factura registrada en la sucursal equivocada' });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ estado: 'ANULADA', anulacion: { motivo: 'Factura registrada en la sucursal equivocada' } });
    expect(await stock()).toMatchObject({ stock: '15.000' });
    expect((await post(`/compras/${compraUsd}/anular`, { motivo: 'Otra vez' })).status).toBe(409);
    const consumida = await post(`/compras/${compraPen}/anular`, { motivo: 'Ya se vendió una parte' });
    expect(consumida.status).toBe(409);
    expect(consumida.body.message).toMatch(/Stock insuficiente/);
    expect((await get(`/compras/${compraPen}`)).body.estado).toBe('REGISTRADA');
    const lista = (await get(`/compras?desde=${hoy}&hasta=${hoy}`)).body as { compras: Array<{ id: number; estado: string }>; totales: { documentos: number } };
    expect(lista.compras.find((c) => c.id === compraUsd)?.estado).toBe('ANULADA');
    expect(lista.compras.find((c) => c.id === compraPen)?.estado).toBe('REGISTRADA');
    // Con compras registradas el documento del proveedor ya no cambia; los datos de contacto sí
    expect((await patch(`/proveedores/${proveedorId}`, { numeroDocumento: rucAleatorio() })).status).toBe(409);
    expect((await patch(`/proveedores/${proveedorId}`, { telefono: '952 111 222' })).status).toBe(200);
  });

  it('reporte de compras (RF-REP-04): solo las registradas, en soles, y su detalle', async () => {
    const rep = await login(['reporte.ver']);
    const pen = (await get(`/compras/${compraPen}`)).body.documento as string;
    const usd = (await get(`/compras/${compraUsd}`)).body.documento as string;
    const r = await get(`/reportes/compras?desde=${hoy}&hasta=${hoy}`, rep);
    expect(r.status).toBe(200);
    const filas = r.body.filas as Array<{ documento: string; proveedor: string; total: number; moneda: string }>;
    expect(filas.map((f) => f.documento)).toContain(pen);
    expect(filas.map((f) => f.documento)).not.toContain(usd);
    const suma = filas.reduce((s, f) => s + Math.round(f.total * 100), 0);
    expect(suma).toBe(Math.round(r.body.totales.total * 100));
    expect(r.body.secciones[0].titulo).toBe('Por proveedor');
    const d = await get(`/reportes/compras-detalle?desde=${hoy}&hasta=${hoy}`, rep);
    const lineas = (d.body.filas as Array<{ documento: string; total: number }>).filter((l) => l.documento === pen);
    expect(lineas.length).toBeGreaterThan(0);
    expect(Math.abs(lineas.reduce((s, l) => s + l.total, 0) - filas.find((f) => f.documento === pen)!.total)).toBeLessThan(0.05);
    expect((await get(`/reportes/compras?desde=${hoy}&hasta=${hoy}`, almacen)).status).toBe(403);
  });
});
