import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { UsuarioSesion } from '../../../common/usuario-actual.decorator';
import { PrismaService } from '../../../prisma/prisma.service';
import { AuditoriaService } from '../../auditoria/application/auditoria.service';
import { aCentimos, aSoles, ReglaCobroError } from '../../estancias/domain/cobro';
import { armarLineas, codigoProducto, normalizarNombre, ReglaVentaError, validarPrecio } from '../domain/venta';
import { ReglaCompraError, validarStockMinimo } from '../../compras/domain/compra';
import { OperacionService } from '../../hospedaje/application/operacion.service';
import { InventarioService, StockInsuficienteError } from '../../compras/application/inventario.service';

function traducir(e: unknown): never {
  if (e instanceof ReglaVentaError || e instanceof ReglaCobroError || e instanceof ReglaCompraError) throw new BadRequestException(e.message);
  if (e instanceof StockInsuficienteError) throw new ConflictException(e.message);
  if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw new ConflictException('Ya existe un producto o una categoría con ese nombre');
  throw e;
}

const vistaProducto = (p: {
  id: number; codigo: string; nombre: string; categoria_id: number; precio_venta: Prisma.Decimal; tipo: string; activo: boolean;
  unidad_medida_id: number; controla_stock: boolean; stock_minimo: Prisma.Decimal; costo_promedio: Prisma.Decimal;
}) => ({
  id: p.id,
  codigo: p.codigo,
  nombre: p.nombre,
  categoriaId: p.categoria_id,
  precio: p.precio_venta.toFixed(2),
  tipo: p.tipo,
  activo: p.activo,
  // Inventario (RF-COM-04 y RF-COM-07): unidad del catálogo 03, control de stock y mínimo
  unidadId: p.unidad_medida_id,
  controlaStock: p.controla_stock,
  stockMinimo: p.stock_minimo.toFixed(3),
  costoPromedio: p.costo_promedio.toFixed(4),
});

/** Precio del catálogo: 0 marca un insumo de uso interno que no se vende (papel, detergente). */
function precioCatalogo(precio: number): string {
  if (precio === 0) return '0.00';
  return validarPrecio(precio);
}

export interface DatosProducto {
  nombre: string;
  categoriaId: number;
  precio: number;
  tipo: 'BIEN' | 'SERVICIO';
  unidadId?: number;
  controlaStock?: boolean;
  stockMinimo?: number;
}

/** Catálogo de productos y tiendita de las habitaciones (observaciones de gerencia D5–D6). */
@Injectable()
export class VentasService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditoria: AuditoriaService,
    private readonly inventario: InventarioService,
    private readonly operacion: OperacionService,
  ) {}

  // ── Catálogo ──────────────────────────────────────────────────

  async catalogo(empresaId: number) {
    const [categorias, productos, unidades] = await Promise.all([
      this.prisma.categoria_producto.findMany({ where: { empresa_id: empresaId }, orderBy: { nombre: 'asc' } }),
      this.prisma.producto.findMany({ where: { empresa_id: empresaId, es_hospedaje: false }, orderBy: [{ categoria_id: 'asc' }, { nombre: 'asc' }] }),
      this.prisma.unidad_medida.findMany({ where: { activo: true }, orderBy: { descripcion: 'asc' } }),
    ]);
    return {
      categorias: categorias.map((c) => ({ id: c.id, nombre: c.nombre, activo: c.activo })),
      productos: productos.map(vistaProducto),
      unidades: unidades.map((u) => ({ id: u.id, codigo: u.codigo_sunat, descripcion: u.descripcion })),
    };
  }

  async crearCategoria(empresaId: number, nombre: string) {
    try {
      const n = normalizarNombre(nombre, 'El nombre de la categoría');
      const c = await this.prisma.$transaction(async (tx) => {
        const c = await tx.categoria_producto.create({ data: { empresa_id: empresaId, nombre: n } });
        await this.auditoria.registrar(tx, { accion: 'producto.crear', tabla: 'categoria_producto', registroId: c.id, despues: { nombre: n } });
        return c;
      });
      return { id: c.id, nombre: c.nombre, activo: c.activo };
    } catch (e) {
      traducir(e);
    }
  }

  async crearProducto(empresaId: number, d: DatosProducto) {
    try {
      const nombre = normalizarNombre(d.nombre);
      const precio = precioCatalogo(d.precio);
      const stockMinimo = validarStockMinimo(d.stockMinimo ?? 0);
      // Un servicio no tiene stock
      const controla = d.tipo === 'BIEN' && (d.controlaStock ?? false);
      const cat = await this.prisma.categoria_producto.findFirst({ where: { id: d.categoriaId, empresa_id: empresaId } });
      if (!cat) throw new NotFoundException('La categoría no existe');
      const [um, gravado, codigos] = await Promise.all([
        d.unidadId
          ? this.prisma.unidad_medida.findFirst({ where: { id: d.unidadId, activo: true } }).then((u) => { if (!u) throw new ReglaVentaError('Unidad de medida no válida'); return u; })
          : this.prisma.unidad_medida.findFirstOrThrow({ where: { codigo_sunat: d.tipo === 'BIEN' ? 'NIU' : 'ZZ' } }),
        this.prisma.tipo_afectacion_igv.findFirstOrThrow({ where: { codigo_sunat: '10' } }),
        this.prisma.producto.findMany({ where: { empresa_id: empresaId }, select: { codigo: true } }),
      ]);
      const p = await this.prisma.$transaction(async (tx) => {
        const p = await tx.producto.create({
          data: {
            empresa_id: empresaId, categoria_id: cat.id, codigo: codigoProducto(nombre, codigos.map((c) => c.codigo)), nombre, tipo: d.tipo,
            unidad_medida_id: um.id, tipo_afectacion_igv_id: gravado.id, precio_venta: new Prisma.Decimal(precio), controla_stock: controla,
            stock_minimo: new Prisma.Decimal(controla ? stockMinimo : '0'),
          },
        });
        await this.auditoria.registrar(tx, { accion: 'producto.crear', tabla: 'producto', registroId: p.id, despues: { nombre, precio, categoria: cat.nombre, unidad: um.codigo_sunat, controlaStock: controla, stockMinimo } });
        return p;
      });
      return vistaProducto(p);
    } catch (e) {
      traducir(e);
    }
  }

  async editarProducto(empresaId: number, id: number, d: { nombre?: string; categoriaId?: number; precio?: number; activo?: boolean; unidadId?: number; controlaStock?: boolean; stockMinimo?: number }) {
    const antes = await this.prisma.producto.findFirst({ where: { id, empresa_id: empresaId, es_hospedaje: false } });
    if (!antes) throw new NotFoundException('El producto no existe');
    try {
      const data: Prisma.productoUncheckedUpdateInput = {};
      if (d.nombre !== undefined) data.nombre = normalizarNombre(d.nombre);
      if (d.precio !== undefined) data.precio_venta = new Prisma.Decimal(precioCatalogo(d.precio));
      if (d.activo !== undefined) data.activo = d.activo;
      if (d.unidadId !== undefined) {
        if (!(await this.prisma.unidad_medida.findFirst({ where: { id: d.unidadId, activo: true } }))) throw new ReglaVentaError('Unidad de medida no válida');
        data.unidad_medida_id = d.unidadId;
      }
      if (d.controlaStock !== undefined) {
        if (d.controlaStock && antes.tipo !== 'BIEN') throw new ReglaVentaError('Un servicio no tiene stock');
        // Con movimientos en el kardex el control ya no se apaga: el stock quedaría sin explicar
        if (!d.controlaStock && antes.controla_stock && (await this.prisma.movimiento_inventario.count({ where: { producto_id: id } }))) {
          throw new ReglaVentaError('El producto ya tiene movimientos en el kardex: no se puede dejar de controlar su stock');
        }
        data.controla_stock = d.controlaStock;
      }
      if (d.stockMinimo !== undefined) data.stock_minimo = new Prisma.Decimal(validarStockMinimo(d.stockMinimo));
      if (d.categoriaId !== undefined) {
        if (!(await this.prisma.categoria_producto.findFirst({ where: { id: d.categoriaId, empresa_id: empresaId } }))) throw new NotFoundException('La categoría no existe');
        data.categoria_id = d.categoriaId;
      }
      const p = await this.prisma.$transaction(async (tx) => {
        const p = await tx.producto.update({ where: { id }, data });
        await this.auditoria.registrar(tx, {
          accion: 'producto.editar',
          tabla: 'producto',
          registroId: id,
          antes: { nombre: antes.nombre, precio: antes.precio_venta, categoria: antes.categoria_id, activo: antes.activo, unidad: antes.unidad_medida_id, controlaStock: antes.controla_stock, stockMinimo: antes.stock_minimo },
          despues: { nombre: p.nombre, precio: p.precio_venta, categoria: p.categoria_id, activo: p.activo, unidad: p.unidad_medida_id, controlaStock: p.controla_stock, stockMinimo: p.stock_minimo },
        });
        return p;
      });
      return vistaProducto(p);
    } catch (e) {
      traducir(e);
    }
  }

  // ── Tiendita de la habitación ─────────────────────────────────

  /**
   * Consumos de la tiendita para una habitación ocupada (observaciones de gerencia D6, corregido el 30/11: la tiendita es
   * para las habitaciones). Todos los productos en una transacción, al precio del catálogo; se cobran con la estadía.
   */
  async cargarConsumos(actor: UsuarioSesion, estanciaId: number, pedido: Array<{ productoId: number; cantidad: number }>) {
    const e = await this.prisma.estancia.findFirst({ where: { id: BigInt(estanciaId), sucursal_id: actor.sucursalId }, include: { habitacion: { select: { numero: true } } } });
    if (!e) throw new NotFoundException('La estadía no existe en tu sucursal');
    if (e.estado !== 'ACTIVA') throw new ConflictException('La estadía ya terminó');
    await this.operacion.exigirTiendita(actor.sucursalId);
    try {
      const productos = await this.prisma.producto.findMany({ where: { empresa_id: actor.empresaId, es_hospedaje: false, id: { in: pedido.map((l) => l.productoId) } } });
      const lineas = armarLineas(pedido, productos.map((p) => ({ id: p.id, nombre: p.nombre, precio: p.precio_venta.toFixed(2), activo: p.activo })));
      await this.prisma.$transaction(async (tx) => {
        for (const l of lineas) {
          const c = await tx.estancia_cargo.create({
            data: { estancia_id: e.id, producto_id: l.productoId ?? null, descripcion: l.descripcion, cantidad: new Prisma.Decimal(l.cantidad), precio_unitario: new Prisma.Decimal(l.precioUnitario), usuario_id: actor.sub },
          });
          if (l.productoId) await this.inventario.salidaPorConsumo(tx, { sucursalId: actor.sucursalId, productoId: l.productoId, cantidad: l.cantidad, cargoId: c.id, usuarioId: actor.sub, habitacion: e.habitacion.numero });
          await this.auditoria.registrar(tx, { accion: 'estancia.cargo', tabla: 'estancia_cargo', registroId: c.id, despues: { habitacion: e.habitacion.numero, descripcion: l.descripcion, cantidad: l.cantidad, precio: l.precioUnitario, origen: 'tiendita' } });
        }
      });
      const total = lineas.reduce((a, l) => a + aCentimos(l.total), 0);
      return { habitacion: e.habitacion.numero, productos: lineas.length, total: aSoles(total) };
    } catch (err) {
      traducir(err);
    }
  }
}
