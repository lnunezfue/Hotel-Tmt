import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { UsuarioSesion } from '../../../common/usuario-actual.decorator';
import { PrismaService } from '../../../prisma/prisma.service';
import { AuditoriaService } from '../../auditoria/application/auditoria.service';
import { CajaService } from '../../caja/application/caja.service';
import { SeriesService } from '../../facturacion/application/series.service';
import { crearComprobante, numeroComprobante, TipoEmitible } from '../../estancias/application/emision';
import { aCentimos, aSoles, ReglaCobroError, repartirPagos, totalesComprobante, validarReceptorBoleta } from '../../estancias/domain/cobro';
import { armarLineas, codigoProducto, normalizarNombre, ReglaVentaError, validarPrecio } from '../domain/venta';

/** Documento del comprador anónimo de una boleta menor (catálogo 06 de SUNAT, código 0). */
const VARIOS = { numero: '00000000', nombre: 'CLIENTES VARIOS' };

function traducir(e: unknown): never {
  if (e instanceof ReglaVentaError || e instanceof ReglaCobroError) throw new BadRequestException(e.message);
  if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw new ConflictException('Ya existe un producto o una categoría con ese nombre');
  throw e;
}

const vistaProducto = (p: { id: number; codigo: string; nombre: string; categoria_id: number; precio_venta: Prisma.Decimal; tipo: string; activo: boolean }) => ({
  id: p.id,
  codigo: p.codigo,
  nombre: p.nombre,
  categoriaId: p.categoria_id,
  precio: p.precio_venta.toFixed(2),
  tipo: p.tipo,
  activo: p.activo,
});

/** Catálogo de productos y venta directa de la tiendita (observaciones de gerencia D5–D7). */
@Injectable()
export class VentasService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditoria: AuditoriaService,
    private readonly caja: CajaService,
    private readonly series: SeriesService,
  ) {}

  // ── Catálogo ──────────────────────────────────────────────────

  async catalogo(empresaId: number) {
    const [categorias, productos] = await Promise.all([
      this.prisma.categoria_producto.findMany({ where: { empresa_id: empresaId }, orderBy: { nombre: 'asc' } }),
      this.prisma.producto.findMany({ where: { empresa_id: empresaId, es_hospedaje: false }, orderBy: [{ categoria_id: 'asc' }, { nombre: 'asc' }] }),
    ]);
    return { categorias: categorias.map((c) => ({ id: c.id, nombre: c.nombre, activo: c.activo })), productos: productos.map(vistaProducto) };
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

  async crearProducto(empresaId: number, d: { nombre: string; categoriaId: number; precio: number; tipo: 'BIEN' | 'SERVICIO' }) {
    try {
      const nombre = normalizarNombre(d.nombre);
      const precio = validarPrecio(d.precio);
      const cat = await this.prisma.categoria_producto.findFirst({ where: { id: d.categoriaId, empresa_id: empresaId } });
      if (!cat) throw new NotFoundException('La categoría no existe');
      const [um, gravado, codigos] = await Promise.all([
        this.prisma.unidad_medida.findFirstOrThrow({ where: { codigo_sunat: d.tipo === 'BIEN' ? 'NIU' : 'ZZ' } }),
        this.prisma.tipo_afectacion_igv.findFirstOrThrow({ where: { codigo_sunat: '10' } }),
        this.prisma.producto.findMany({ where: { empresa_id: empresaId }, select: { codigo: true } }),
      ]);
      const p = await this.prisma.$transaction(async (tx) => {
        const p = await tx.producto.create({
          data: {
            empresa_id: empresaId, categoria_id: cat.id, codigo: codigoProducto(nombre, codigos.map((c) => c.codigo)), nombre, tipo: d.tipo,
            unidad_medida_id: um.id, tipo_afectacion_igv_id: gravado.id, precio_venta: new Prisma.Decimal(precio), controla_stock: false,
          },
        });
        await this.auditoria.registrar(tx, { accion: 'producto.crear', tabla: 'producto', registroId: p.id, despues: { nombre, precio, categoria: cat.nombre } });
        return p;
      });
      return vistaProducto(p);
    } catch (e) {
      traducir(e);
    }
  }

  async editarProducto(empresaId: number, id: number, d: { nombre?: string; categoriaId?: number; precio?: number; activo?: boolean }) {
    const antes = await this.prisma.producto.findFirst({ where: { id, empresa_id: empresaId, es_hospedaje: false } });
    if (!antes) throw new NotFoundException('El producto no existe');
    try {
      const data: Prisma.productoUncheckedUpdateInput = {};
      if (d.nombre !== undefined) data.nombre = normalizarNombre(d.nombre);
      if (d.precio !== undefined) data.precio_venta = new Prisma.Decimal(validarPrecio(d.precio));
      if (d.activo !== undefined) data.activo = d.activo;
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
          antes: { nombre: antes.nombre, precio: antes.precio_venta, categoria: antes.categoria_id, activo: antes.activo },
          despues: { nombre: p.nombre, precio: p.precio_venta, categoria: p.categoria_id, activo: p.activo },
        });
        return p;
      });
      return vistaProducto(p);
    } catch (e) {
      traducir(e);
    }
  }

  // ── Venta directa ─────────────────────────────────────────────

  /** El comprador anónimo de la empresa; se crea la primera vez que se usa. */
  private async clientesVarios(tx: Prisma.TransactionClient, empresaId: number) {
    const tdi = await tx.tipo_documento_identidad.findFirstOrThrow({ where: { codigo_sunat: '0' } });
    const existente = await tx.cliente.findFirst({ where: { empresa_id: empresaId, tipo_documento_id: tdi.id, numero_documento: VARIOS.numero }, include: { tipo_documento: true } });
    if (existente) return existente;
    return tx.cliente.create({ data: { empresa_id: empresaId, tipo_documento_id: tdi.id, numero_documento: VARIOS.numero, razon_social: VARIOS.nombre }, include: { tipo_documento: true } });
  }

  async vender(
    actor: UsuarioSesion,
    d: {
      tipoComprobante: TipoEmitible;
      clienteId?: number;
      serieId?: number;
      lineas: Array<{ productoId: number; cantidad: number }>;
      pagos: Array<{ metodoPagoId: number; monto: number; referencia?: string | null }>;
    },
  ) {
    const ahora = new Date();
    try {
      const productos = await this.prisma.producto.findMany({ where: { empresa_id: actor.empresaId, es_hospedaje: false, id: { in: d.lineas.map((l) => l.productoId) } } });
      const lineas = armarLineas(d.lineas, productos.map((p) => ({ id: p.id, nombre: p.nombre, precio: p.precio_venta.toFixed(2), activo: p.activo })));
      const totales = totalesComprobante(lineas);
      const metodos = await this.prisma.metodo_pago.findMany({ where: { activo: true } });
      const reparto = repartirPagos(aCentimos(totales.total), d.pagos.map((p) => {
        const m = metodos.find((x) => x.id === p.metodoPagoId);
        if (!m) throw new ReglaVentaError('Método de pago no válido');
        return { metodo: m.codigo, esEfectivo: m.es_efectivo, monto: p.monto, referencia: p.referencia ?? null };
      }));

      const comp = await this.prisma.$transaction(async (tx) => {
        const sesion = await this.caja.exigirSesion(tx, actor.sucursalId);
        const cliente = d.clienteId
          ? await tx.cliente.findFirst({ where: { id: d.clienteId, empresa_id: actor.empresaId }, include: { tipo_documento: true } })
          : await this.clientesVarios(tx, actor.empresaId);
        if (!cliente) throw new BadRequestException('El cliente no existe');
        if (d.tipoComprobante === 'FACTURA' && cliente.tipo_documento.abreviatura !== 'RUC') throw new BadRequestException('La factura requiere un cliente con RUC');
        if (d.tipoComprobante === 'BOLETA') validarReceptorBoleta(aCentimos(totales.total), cliente.tipo_documento.codigo_sunat);
        const comprobante = await crearComprobante(tx, this.series, {
          sucursalId: actor.sucursalId, usuarioId: actor.sub, tipo: d.tipoComprobante, serieId: d.serieId, cliente, lineas, totales, cajaSesionId: sesion.id, ahora,
        });
        for (const p of reparto.registrados) {
          const m = metodos.find((x) => x.codigo === p.metodo)!;
          const pago = await tx.comprobante_pago.create({ data: { comprobante_id: comprobante.id, metodo_pago_id: m.id, monto: new Prisma.Decimal(p.monto.toFixed(2)), referencia: p.referencia ?? null } });
          await this.caja.registrar(tx, {
            sesionId: sesion.id, concepto: 'VENTA', metodoPagoId: m.id, monto: p.monto.toFixed(2), usuarioId: actor.sub, comprobantePagoId: pago.id,
            descripcion: `${numeroComprobante(comprobante)} · Tiendita`,
          });
        }
        await this.auditoria.registrar(tx, {
          accion: 'venta.directa',
          tabla: 'comprobante',
          registroId: comprobante.id,
          despues: {
            comprobante: numeroComprobante(comprobante),
            total: totales.total,
            lineas: lineas.map((l) => ({ producto: l.descripcion, cantidad: l.cantidad, total: l.total })),
            pagos: reparto.registrados,
            vuelto: aSoles(reparto.vuelto),
          },
        });
        return comprobante;
      });
      return { comprobanteId: Number(comp.id), comprobante: numeroComprobante(comp), total: totales.total, vuelto: aSoles(reparto.vuelto) };
    } catch (e) {
      traducir(e);
    }
  }
}
