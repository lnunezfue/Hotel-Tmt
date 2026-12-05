import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { UsuarioSesion } from '../../../common/usuario-actual.decorator';
import { PrismaService } from '../../../prisma/prisma.service';
import { AuditoriaService } from '../../auditoria/application/auditoria.service';
import { AJUSTES, bajoMinimo, ConceptoAjuste, normalizarObservacion, ReglaCompraError, validarCantidadMovimiento } from '../domain/compra';

type Tx = Prisma.TransactionClient;

/** Conceptos de inventario (concepto_movimiento, ámbito INVENTARIO). */
export type ConceptoInventario =
  | 'COMPRA'
  | 'AJUSTE_POSITIVO'
  | 'DEVOLUCION_CLIENTE'
  | 'ANULACION_VENTA'
  | 'TRANSFERENCIA_INGRESO'
  | 'VENTA'
  | 'CONSUMO_INTERNO'
  | 'MERMA'
  | 'AJUSTE_NEGATIVO'
  | 'DEVOLUCION_PROVEEDOR'
  | 'TRANSFERENCIA_SALIDA';

export class StockInsuficienteError extends Error {}

export function traducirInventario(e: unknown): never {
  if (e instanceof ReglaCompraError) throw new BadRequestException(e.message);
  if (e instanceof StockInsuficienteError) throw new ConflictException(e.message);
  throw e;
}

const esStockInsuficiente = (e: unknown) => e instanceof Error && /Stock insuficiente/.test(e.message);

/**
 * Inventario por sucursal (RF-COM-05 a RF-COM-07). El saldo de `producto_stock` lo mantiene el trigger del kardex
 * (`trg_mi_ai_stock`), que además rechaza dejar un stock negativo: aquí solo se registran movimientos.
 */
@Injectable()
export class InventarioService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditoria: AuditoriaService,
  ) {}

  /**
   * Un movimiento del kardex dentro de la transacción del llamador. Si deja el stock en negativo, el trigger lo
   * rechaza y se informa con el nombre del producto.
   */
  async registrar(
    tx: Tx,
    d: {
      sucursalId: number;
      productoId: number;
      concepto: ConceptoInventario;
      cantidad: string;
      costoUnitario: string;
      usuarioId: number;
      observacion?: string | null;
      compraDetalleId?: bigint | null;
      comprobanteDetalleId?: bigint | null;
      estanciaCargoId?: bigint | null;
      parId?: bigint | null;
      nombreProducto?: string;
    },
  ) {
    const concepto = await tx.concepto_movimiento.findUniqueOrThrow({ where: { ambito_codigo: { ambito: 'INVENTARIO', codigo: d.concepto } } });
    try {
      return await tx.movimiento_inventario.create({
        data: {
          sucursal_id: d.sucursalId, producto_id: d.productoId, concepto_movimiento_id: concepto.id, cantidad: new Prisma.Decimal(d.cantidad),
          costo_unitario: new Prisma.Decimal(d.costoUnitario), usuario_id: d.usuarioId, observacion: d.observacion?.slice(0, 200) ?? null,
          compra_detalle_id: d.compraDetalleId ?? null, comprobante_detalle_id: d.comprobanteDetalleId ?? null, estancia_cargo_id: d.estanciaCargoId ?? null, movimiento_par_id: d.parId ?? null,
        },
      });
    } catch (e) {
      if (esStockInsuficiente(e)) {
        const nombre = d.nombreProducto ?? (await this.prisma.producto.findUnique({ where: { id: d.productoId }, select: { nombre: true } }))?.nombre ?? 'el producto';
        const actual = await this.prisma.producto_stock.findUnique({ where: { sucursal_id_producto_id: { sucursal_id: d.sucursalId, producto_id: d.productoId } } });
        throw new StockInsuficienteError(`Stock insuficiente de «${nombre}»: quedan ${Number(actual?.stock ?? 0)} y se piden ${Number(d.cantidad)}`);
      }
      throw e;
    }
  }

  /**
   * Salida por un consumo cargado a la habitación (tiendita o frigobar). Solo mueve el kardex si el producto controla
   * stock; el costo es el promedio vigente.
   */
  async salidaPorConsumo(tx: Tx, d: { sucursalId: number; productoId: number; cantidad: number; cargoId: bigint; usuarioId: number; habitacion: string }) {
    const p = await tx.producto.findUnique({ where: { id: d.productoId } });
    if (!p || !p.controla_stock || p.tipo !== 'BIEN') return null;
    return this.registrar(tx, {
      sucursalId: d.sucursalId, productoId: p.id, concepto: 'VENTA', cantidad: validarCantidadMovimiento(d.cantidad), costoUnitario: p.costo_promedio.toFixed(4),
      usuarioId: d.usuarioId, estanciaCargoId: d.cargoId, observacion: `Consumo hab. ${d.habitacion}`, nombreProducto: p.nombre,
    });
  }

  /** Al anular un consumo, la mercadería vuelve al stock (solo si su salida se registró en el kardex). */
  async devolverConsumo(tx: Tx, d: { cargoId: bigint; usuarioId: number; habitacion: string }) {
    const salida = await tx.movimiento_inventario.findFirst({ where: { estancia_cargo_id: d.cargoId, concepto_movimiento: { codigo: 'VENTA' } } });
    if (!salida) return null;
    const ya = await tx.movimiento_inventario.findFirst({ where: { estancia_cargo_id: d.cargoId, concepto_movimiento: { codigo: 'DEVOLUCION_CLIENTE' } } });
    if (ya) return ya;
    return this.registrar(tx, {
      sucursalId: salida.sucursal_id, productoId: salida.producto_id, concepto: 'DEVOLUCION_CLIENTE', cantidad: salida.cantidad.toFixed(3), costoUnitario: salida.costo_unitario.toFixed(4),
      usuarioId: d.usuarioId, estanciaCargoId: d.cargoId, observacion: `Consumo anulado hab. ${d.habitacion}`,
    });
  }

  /**
   * Devolución de mercadería por una nota de crédito (motivos 06 y 07): vuelve al stock de la sucursal que emitió
   * la nota, al costo promedio vigente. Los servicios y productos sin control de stock no se mueven.
   */
  async devolucionPorNota(tx: Tx, d: { sucursalId: number; productoId: number; cantidad: number; detalleNotaId: bigint; usuarioId: number; documento: string }) {
    const p = await tx.producto.findUnique({ where: { id: d.productoId } });
    if (!p || !p.controla_stock || p.tipo !== 'BIEN') return null;
    return this.registrar(tx, {
      sucursalId: d.sucursalId, productoId: p.id, concepto: 'DEVOLUCION_CLIENTE', cantidad: validarCantidadMovimiento(d.cantidad), costoUnitario: p.costo_promedio.toFixed(4),
      usuarioId: d.usuarioId, comprobanteDetalleId: d.detalleNotaId, observacion: `Nota de crédito ${d.documento}`,
    });
  }

  // ── Consultas ─────────────────────────────────────────────────

  /** Stock de la sucursal (RF-COM-05) con la alerta de stock mínimo (RF-COM-07). */
  async stock(empresaId: number, sucursalId: number, filtro: { q?: string; soloBajoMinimo?: boolean }) {
    const productos = await this.prisma.producto.findMany({
      where: { empresa_id: empresaId, es_hospedaje: false, tipo: 'BIEN', ...(filtro.q ? { OR: [{ nombre: { contains: filtro.q } }, { codigo: { contains: filtro.q } }] } : {}) },
      include: { categoria: { select: { nombre: true } }, unidad_medida: { select: { codigo_sunat: true, descripcion: true } }, producto_stock: { where: { sucursal_id: sucursalId } } },
      orderBy: [{ categoria_id: 'asc' }, { nombre: 'asc' }],
    });
    const filas = productos.map((p) => {
      const stock = Number(p.producto_stock[0]?.stock ?? 0);
      const minimo = Number(p.stock_minimo);
      return {
        id: p.id, codigo: p.codigo, nombre: p.nombre, categoria: p.categoria.nombre, unidad: p.unidad_medida.codigo_sunat, unidadDescripcion: p.unidad_medida.descripcion,
        controlaStock: p.controla_stock, activo: p.activo, stock: stock.toFixed(3), stockMinimo: minimo.toFixed(3), costoPromedio: p.costo_promedio.toFixed(4),
        valorizado: (stock * Number(p.costo_promedio)).toFixed(2), bajoMinimo: bajoMinimo(stock, minimo, p.controla_stock),
      };
    });
    const visibles = filtro.soloBajoMinimo ? filas.filter((f) => f.bajoMinimo) : filas;
    return {
      productos: visibles,
      alertas: filas.filter((f) => f.bajoMinimo && f.activo).length,
      valorizado: filas.filter((f) => f.controlaStock).reduce((s, f) => s + Number(f.valorizado), 0).toFixed(2),
    };
  }

  /** Kardex de un producto en la sucursal (RF-COM-06): saldo inicial del periodo y saldo después de cada movimiento. */
  async kardex(empresaId: number, sucursalId: number, productoId: number, desde: string, hasta: string) {
    const p = await this.prisma.producto.findFirst({ where: { id: productoId, empresa_id: empresaId }, include: { unidad_medida: true } });
    if (!p) throw new NotFoundException('El producto no existe');
    const inicio = new Date(`${desde}T00:00:00-05:00`);
    const fin = new Date(`${hasta}T23:59:59.999-05:00`);
    const [previos, movs] = await Promise.all([
      this.prisma.movimiento_inventario.findMany({ where: { sucursal_id: sucursalId, producto_id: p.id, fecha_hora: { lt: inicio } }, select: { cantidad: true, concepto_movimiento: { select: { tipo_movimiento: { select: { signo: true } } } } } }),
      this.prisma.movimiento_inventario.findMany({
        where: { sucursal_id: sucursalId, producto_id: p.id, fecha_hora: { gte: inicio, lte: fin } },
        include: {
          concepto_movimiento: { include: { tipo_movimiento: true } }, usuario: { select: { username: true } },
          compra_detalle: { select: { compra: { select: { id: true, serie: true, numero: true, proveedor: { select: { razon_social: true } } } } } },
        },
        orderBy: [{ fecha_hora: 'asc' }, { id: 'asc' }],
      }),
    ]);
    const milesimas = (d: Prisma.Decimal) => Math.round(Number(d) * 1000);
    const saldoInicial = previos.reduce((s, m) => s + m.concepto_movimiento.tipo_movimiento.signo * milesimas(m.cantidad), 0);
    let saldo = saldoInicial;
    const movimientos = movs.map((m) => {
      const signo = m.concepto_movimiento.tipo_movimiento.signo;
      saldo += signo * milesimas(m.cantidad);
      const compra = m.compra_detalle?.compra;
      return {
        id: Number(m.id), fecha: m.fecha_hora, concepto: m.concepto_movimiento.codigo, descripcion: m.concepto_movimiento.descripcion,
        ingreso: signo === 1 ? m.cantidad.toFixed(3) : null, salida: signo === -1 ? m.cantidad.toFixed(3) : null, saldo: (saldo / 1000).toFixed(3),
        costoUnitario: m.costo_unitario.toFixed(4), usuario: m.usuario.username,
        documento: compra ? `${compra.serie}-${compra.numero} · ${compra.proveedor.razon_social}` : null, observacion: m.observacion,
      };
    });
    return {
      producto: { id: p.id, codigo: p.codigo, nombre: p.nombre, unidad: p.unidad_medida.codigo_sunat },
      desde, hasta, saldoInicial: (saldoInicial / 1000).toFixed(3), saldoFinal: (saldo / 1000).toFixed(3), movimientos,
    };
  }

  // ── Movimientos manuales ──────────────────────────────────────

  /** Ajuste por inventario físico, merma o consumo interno en la sucursal activa (RF-COM-06). */
  async ajustar(actor: UsuarioSesion, d: { productoId: number; concepto: ConceptoAjuste; cantidad: number; observacion: string }) {
    const p = await this.productoConStock(actor.empresaId, d.productoId);
    try {
      const cantidad = validarCantidadMovimiento(d.cantidad);
      const observacion = normalizarObservacion(d.observacion);
      const m = await this.prisma.$transaction(async (tx) => {
        const m = await this.registrar(tx, {
          sucursalId: actor.sucursalId, productoId: p.id, concepto: d.concepto, cantidad, costoUnitario: p.costo_promedio.toFixed(4), usuarioId: actor.sub, observacion, nombreProducto: p.nombre,
        });
        await this.auditoria.registrar(tx, { accion: 'inventario.ajuste', tabla: 'movimiento_inventario', registroId: m.id, despues: { producto: p.nombre, concepto: d.concepto, signo: AJUSTES[d.concepto].signo, cantidad, observacion } });
        return m;
      });
      return { id: Number(m.id), stock: await this.stockDe(actor.sucursalId, p.id) };
    } catch (e) {
      traducirInventario(e);
    }
  }

  /** Transferencia a otra sucursal de la empresa a la que el usuario tiene acceso (RF-COM-06). */
  async transferir(actor: UsuarioSesion, d: { productoId: number; sucursalDestinoId: number; cantidad: number; observacion?: string | null }) {
    if (d.sucursalDestinoId === actor.sucursalId) throw new BadRequestException('Elige una sucursal distinta de la actual');
    if (!actor.sucursales.includes(d.sucursalDestinoId)) throw new ForbiddenException('No tienes acceso a la sucursal de destino');
    const destino = await this.prisma.sucursal.findFirst({ where: { id: d.sucursalDestinoId, empresa_id: actor.empresaId, activo: true } });
    if (!destino) throw new NotFoundException('La sucursal de destino no existe');
    const origen = await this.prisma.sucursal.findUniqueOrThrow({ where: { id: actor.sucursalId } });
    const p = await this.productoConStock(actor.empresaId, d.productoId);
    try {
      const cantidad = validarCantidadMovimiento(d.cantidad);
      const nota = d.observacion?.trim() ? ` · ${d.observacion.trim()}` : '';
      const r = await this.prisma.$transaction(async (tx) => {
        const salida = await this.registrar(tx, {
          sucursalId: origen.id, productoId: p.id, concepto: 'TRANSFERENCIA_SALIDA', cantidad, costoUnitario: p.costo_promedio.toFixed(4), usuarioId: actor.sub,
          observacion: `A ${destino.nombre}${nota}`, nombreProducto: p.nombre,
        });
        const ingreso = await this.registrar(tx, {
          sucursalId: destino.id, productoId: p.id, concepto: 'TRANSFERENCIA_INGRESO', cantidad, costoUnitario: p.costo_promedio.toFixed(4), usuarioId: actor.sub,
          observacion: `Desde ${origen.nombre}${nota}`, parId: salida.id,
        });
        await tx.movimiento_inventario.update({ where: { id: salida.id }, data: { movimiento_par_id: ingreso.id } });
        await this.auditoria.registrar(tx, { accion: 'inventario.transferencia', tabla: 'movimiento_inventario', registroId: salida.id, despues: { producto: p.nombre, cantidad, desde: origen.nombre, hacia: destino.nombre } });
        return { salida, ingreso };
      });
      return { salidaId: Number(r.salida.id), ingresoId: Number(r.ingreso.id), stock: await this.stockDe(origen.id, p.id) };
    } catch (e) {
      traducirInventario(e);
    }
  }

  private async productoConStock(empresaId: number, id: number) {
    const p = await this.prisma.producto.findFirst({ where: { id, empresa_id: empresaId, es_hospedaje: false } });
    if (!p) throw new NotFoundException('El producto no existe');
    if (p.tipo !== 'BIEN') throw new BadRequestException(`«${p.nombre}» es un servicio: no tiene stock`);
    if (!p.controla_stock) throw new BadRequestException(`«${p.nombre}» no controla stock: actívalo en Productos`);
    return p;
  }

  async stockDe(sucursalId: number, productoId: number): Promise<string> {
    const s = await this.prisma.producto_stock.findUnique({ where: { sucursal_id_producto_id: { sucursal_id: sucursalId, producto_id: productoId } } });
    return Number(s?.stock ?? 0).toFixed(3);
  }
}
