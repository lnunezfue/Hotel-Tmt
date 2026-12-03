import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { UsuarioSesion } from '../../../common/usuario-actual.decorator';
import { PrismaService } from '../../../prisma/prisma.service';
import { AuditoriaService } from '../../auditoria/application/auditoria.service';
import { fechaADb, fechaDeDb, hoyLima } from '../../hospedaje/domain/tarifa';
import {
  AfectacionCompra,
  calcularLinea,
  costoEnSoles,
  costoPromedio,
  normalizarDocumento,
  normalizarObservacion,
  normalizarRazonSocial,
  ReglaCompraError,
  TipoDocumentoCompra,
  totalesCompra,
  validarDocumentoProveedor,
  validarDocumentoSegunProveedor,
  validarFechaCompra,
} from '../domain/compra';
import { InventarioService, StockInsuficienteError, traducirInventario } from './inventario.service';

const centimos = (c: number) => (c / 100).toFixed(2);

export interface DatosProveedor {
  tipoDocumento: 'RUC' | 'DNI';
  numeroDocumento: string;
  razonSocial: string;
  direccion?: string | null;
  telefono?: string | null;
  email?: string | null;
  contacto?: string | null;
}

export interface DatosCompra {
  proveedorId: number;
  tipoDocumento: TipoDocumentoCompra;
  serie: string;
  numero: string;
  fechaEmision: string;
  moneda: 'PEN' | 'USD';
  tipoCambio?: number;
  preciosIncluyenIgv: boolean;
  guiaRemision?: string | null;
  observaciones?: string | null;
  lineas: Array<{ productoId: number; cantidad: number; costo: number; afectacion: AfectacionCompra }>;
}

function traducir(e: unknown): never {
  if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
    const destino = JSON.stringify(e.meta ?? {});
    if (destino.includes('uk_compra_doc')) throw new ConflictException('Ese documento ya está registrado para este proveedor');
    throw new ConflictException('Ya existe un proveedor con ese documento');
  }
  if (e instanceof StockInsuficienteError || e instanceof ReglaCompraError) traducirInventario(e);
  throw e;
}

const vistaProveedor = (p: Prisma.proveedorGetPayload<{ include: { tipo_documento: true } }>) => ({
  id: p.id, tipoDocumento: p.tipo_documento.abreviatura, numeroDocumento: p.numero_documento, razonSocial: p.razon_social, direccion: p.direccion,
  telefono: p.telefono, email: p.email, contacto: p.contacto, activo: p.activo,
});

/** Proveedores y compras (RF-COM-01 a RF-COM-03 y RF-COM-08). La compra ingresa al kardex en la misma transacción. */
@Injectable()
export class ComprasService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditoria: AuditoriaService,
    private readonly inventario: InventarioService,
  ) {}

  // ── Proveedores (RF-COM-01) ───────────────────────────────────

  async proveedores(empresaId: number, q?: string, incluirInactivos = false) {
    const ps = await this.prisma.proveedor.findMany({
      where: { empresa_id: empresaId, ...(incluirInactivos ? {} : { activo: true }), ...(q ? { OR: [{ razon_social: { contains: q } }, { numero_documento: { contains: q } }] } : {}) },
      include: { tipo_documento: true },
      orderBy: { razon_social: 'asc' },
      take: 200,
    });
    return ps.map(vistaProveedor);
  }

  async crearProveedor(empresaId: number, d: DatosProveedor) {
    try {
      const numero = validarDocumentoProveedor(d.tipoDocumento, d.numeroDocumento);
      const razon = normalizarRazonSocial(d.razonSocial);
      const tdi = await this.prisma.tipo_documento_identidad.findFirstOrThrow({ where: { abreviatura: d.tipoDocumento } });
      const p = await this.prisma.$transaction(async (tx) => {
        const p = await tx.proveedor.create({
          data: { empresa_id: empresaId, tipo_documento_id: tdi.id, numero_documento: numero, razon_social: razon, ...this.contacto(d) },
          include: { tipo_documento: true },
        });
        await this.auditoria.registrar(tx, { accion: 'proveedor.crear', tabla: 'proveedor', registroId: p.id, despues: { documento: `${d.tipoDocumento} ${numero}`, razonSocial: razon } });
        return p;
      });
      return vistaProveedor(p);
    } catch (e) {
      traducir(e);
    }
  }

  async editarProveedor(empresaId: number, id: number, d: Partial<DatosProveedor> & { activo?: boolean }) {
    const antes = await this.prisma.proveedor.findFirst({ where: { id, empresa_id: empresaId }, include: { tipo_documento: true } });
    if (!antes) throw new NotFoundException('El proveedor no existe');
    try {
      const data: Prisma.proveedorUncheckedUpdateInput = { ...this.contacto(d) };
      if (d.razonSocial !== undefined) data.razon_social = normalizarRazonSocial(d.razonSocial);
      if (d.activo !== undefined) data.activo = d.activo;
      const cambiaDoc = (d.tipoDocumento !== undefined && d.tipoDocumento !== antes.tipo_documento.abreviatura) || (d.numeroDocumento !== undefined && d.numeroDocumento.trim() !== antes.numero_documento);
      if (cambiaDoc) {
        // Las compras registradas citan el documento del proveedor: no se cambia después
        if (await this.prisma.compra.count({ where: { proveedor_id: id } })) throw new ConflictException('El proveedor ya tiene compras registradas: su documento no se cambia');
        const tipo = (d.tipoDocumento ?? antes.tipo_documento.abreviatura) as 'RUC' | 'DNI';
        data.numero_documento = validarDocumentoProveedor(tipo, d.numeroDocumento ?? antes.numero_documento);
        data.tipo_documento_id = (await this.prisma.tipo_documento_identidad.findFirstOrThrow({ where: { abreviatura: tipo } })).id;
      }
      const p = await this.prisma.$transaction(async (tx) => {
        const p = await tx.proveedor.update({ where: { id }, data, include: { tipo_documento: true } });
        await this.auditoria.registrar(tx, { accion: 'proveedor.editar', tabla: 'proveedor', registroId: id, antes: vistaProveedor(antes), despues: vistaProveedor(p) });
        return p;
      });
      return vistaProveedor(p);
    } catch (e) {
      traducir(e);
    }
  }

  private contacto(d: Partial<DatosProveedor>) {
    const limpio = (v: string | null | undefined, max: number) => (v === undefined ? undefined : v?.trim() ? v.trim().slice(0, max) : null);
    const email = limpio(d.email, 120);
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new ReglaCompraError('Correo no válido');
    return { direccion: limpio(d.direccion, 250), telefono: limpio(d.telefono, 20), email, contacto: limpio(d.contacto, 120) };
  }

  // ── Compras (RF-COM-02, RF-COM-03, RF-COM-08) ─────────────────

  async listar(sucursalId: number, f: { desde: string; hasta: string; proveedorId?: number; estado?: 'REGISTRADA' | 'ANULADA' }) {
    const cs = await this.prisma.compra.findMany({
      where: {
        sucursal_id: sucursalId, fecha_emision: { gte: fechaADb(f.desde), lte: fechaADb(f.hasta) },
        ...(f.proveedorId ? { proveedor_id: f.proveedorId } : {}), ...(f.estado ? { estado: f.estado } : {}),
      },
      include: { proveedor: { select: { razon_social: true, numero_documento: true } }, tipo_comprobante: { select: { codigo: true, descripcion: true } }, moneda: { select: { codigo_iso: true } }, _count: { select: { compra_detalle: true } } },
      orderBy: [{ fecha_emision: 'desc' }, { id: 'desc' }],
      take: 500,
    });
    const filas = cs.map((c) => ({
      id: Number(c.id), fecha: fechaDeDb(c.fecha_emision), tipo: c.tipo_comprobante.codigo, tipoDescripcion: c.tipo_comprobante.descripcion, documento: `${c.serie}-${c.numero}`,
      proveedor: c.proveedor.razon_social, proveedorDocumento: c.proveedor.numero_documento, moneda: c.moneda.codigo_iso, tipoCambio: c.tipo_cambio.toFixed(4),
      subtotal: c.subtotal.toFixed(2), igv: c.igv.toFixed(2), total: c.total.toFixed(2), estado: c.estado, lineas: c._count.compra_detalle,
    }));
    const vigentes = filas.filter((c) => c.estado === 'REGISTRADA');
    const enSoles = (k: 'subtotal' | 'igv' | 'total') => vigentes.reduce((s, c) => s + Math.round(Number(c[k]) * Number(c.tipoCambio) * 100), 0);
    return { compras: filas, totales: { documentos: vigentes.length, subtotal: centimos(enSoles('subtotal')), igv: centimos(enSoles('igv')), total: centimos(enSoles('total')) } };
  }

  async detalle(sucursalId: number, id: number) {
    const c = await this.prisma.compra.findFirst({
      where: { id: BigInt(id), sucursal_id: sucursalId },
      include: {
        proveedor: { include: { tipo_documento: true } }, tipo_comprobante: true, moneda: true, usuario: { select: { username: true } }, usuario_anulacion: { select: { username: true } },
        compra_detalle: { include: { producto: { select: { codigo: true, nombre: true, unidad_medida: { select: { codigo_sunat: true } } } }, tipo_afectacion_igv: true }, orderBy: { id: 'asc' } },
      },
    });
    if (!c) throw new NotFoundException('La compra no existe en tu sucursal');
    return {
      id: Number(c.id), fecha: fechaDeDb(c.fecha_emision), registrada: c.fecha_registro, tipo: c.tipo_comprobante.codigo, tipoDescripcion: c.tipo_comprobante.descripcion,
      documento: `${c.serie}-${c.numero}`, proveedor: vistaProveedor(c.proveedor), moneda: c.moneda.codigo_iso, tipoCambio: c.tipo_cambio.toFixed(4),
      guiaRemision: c.guia_remision, observaciones: c.observaciones, subtotal: c.subtotal.toFixed(2), igv: c.igv.toFixed(2), total: c.total.toFixed(2),
      estado: c.estado, usuario: c.usuario.username, anulacion: c.estado === 'ANULADA' ? { motivo: c.motivo_anulacion, usuario: c.usuario_anulacion?.username ?? null, fecha: c.anulada_at } : null,
      lineas: c.compra_detalle.map((d) => ({
        producto: d.producto.nombre, codigo: d.producto.codigo, unidad: d.producto.unidad_medida.codigo_sunat, afectacion: d.tipo_afectacion_igv.codigo_sunat,
        afectacionDescripcion: d.tipo_afectacion_igv.descripcion, cantidad: d.cantidad.toFixed(3), costoUnitario: d.costo_unitario.toFixed(4),
        subtotal: d.subtotal.toFixed(2), igv: d.igv.toFixed(2), total: d.subtotal.add(d.igv).toFixed(2),
      })),
    };
  }

  async registrar(actor: UsuarioSesion, d: DatosCompra) {
    const proveedor = await this.prisma.proveedor.findFirst({ where: { id: d.proveedorId, empresa_id: actor.empresaId }, include: { tipo_documento: true } });
    if (!proveedor) throw new NotFoundException('El proveedor no existe');
    if (!proveedor.activo) throw new ConflictException('El proveedor está desactivado');
    const ids = [...new Set(d.lineas.map((l) => l.productoId))];
    const productos = await this.prisma.producto.findMany({ where: { id: { in: ids }, empresa_id: actor.empresaId, es_hospedaje: false } });
    if (productos.length !== ids.length) throw new BadRequestException('Uno de los productos no existe');
    let doc: { serie: string; numero: string };
    let lineas: ReturnType<typeof calcularLinea>[];
    let totales: ReturnType<typeof totalesCompra>;
    try {
      validarDocumentoSegunProveedor(d.tipoDocumento, proveedor.tipo_documento.abreviatura as 'RUC' | 'DNI');
      doc = normalizarDocumento(d.serie, d.numero);
      validarFechaCompra(d.fechaEmision, hoyLima());
      lineas = d.lineas.map((l) => calcularLinea(l, d.preciosIncluyenIgv));
      totales = totalesCompra(lineas);
    } catch (e) {
      traducir(e);
    }
    const tipoCambio = await this.tipoCambio(d.moneda, d.fechaEmision, d.tipoCambio);
    const [tipo, moneda, afectaciones] = await Promise.all([
      this.prisma.tipo_comprobante.findUniqueOrThrow({ where: { codigo: d.tipoDocumento } }),
      this.prisma.moneda.findUniqueOrThrow({ where: { codigo_iso: d.moneda } }),
      this.prisma.tipo_afectacion_igv.findMany({ where: { codigo_sunat: { in: ['10', '20', '30'] } } }),
    ]);
    try {
      const compra = await this.prisma.$transaction(async (tx) => {
        const c = await tx.compra.create({
          data: {
            sucursal_id: actor.sucursalId, proveedor_id: proveedor.id, tipo_comprobante_id: tipo.id, serie: doc.serie, numero: doc.numero, fecha_emision: fechaADb(d.fechaEmision),
            moneda_id: moneda.id, tipo_cambio: new Prisma.Decimal(tipoCambio.toFixed(4)), subtotal: new Prisma.Decimal(centimos(totales.subtotal)), igv: new Prisma.Decimal(centimos(totales.igv)),
            total: new Prisma.Decimal(centimos(totales.total)), guia_remision: d.guiaRemision?.trim().toUpperCase() || null, observaciones: d.observaciones?.trim() || null, usuario_id: actor.sub,
          },
        });
        for (const [i, l] of d.lineas.entries()) {
          const calc = lineas[i];
          const prod = productos.find((p) => p.id === l.productoId)!;
          const det = await tx.compra_detalle.create({
            data: {
              compra_id: c.id, producto_id: prod.id, tipo_afectacion_igv_id: afectaciones.find((a) => a.codigo_sunat === l.afectacion)!.id, cantidad: new Prisma.Decimal(calc.cantidad),
              costo_unitario: new Prisma.Decimal(calc.costoUnitario), igv: new Prisma.Decimal(centimos(calc.igv)), subtotal: new Prisma.Decimal(centimos(calc.base)),
            },
          });
          // RF-COM-06: la compra ingresa al kardex; el costo promedio se pondera en soles
          if (prod.controla_stock && prod.tipo === 'BIEN') {
            const costoSoles = costoEnSoles(calc.costoUnitario, tipoCambio);
            const actual = await tx.producto.findUniqueOrThrow({ where: { id: prod.id } });
            const stockTotal = await tx.producto_stock.aggregate({ where: { producto_id: prod.id }, _sum: { stock: true } });
            const promedio = costoPromedio(Number(stockTotal._sum.stock ?? 0), Number(actual.costo_promedio), Number(calc.cantidad), Number(costoSoles));
            await this.inventario.registrar(tx, {
              sucursalId: actor.sucursalId, productoId: prod.id, concepto: 'COMPRA', cantidad: calc.cantidad, costoUnitario: costoSoles, usuarioId: actor.sub,
              compraDetalleId: det.id, observacion: `${d.tipoDocumento} ${doc.serie}-${doc.numero}`,
            });
            await tx.producto.update({ where: { id: prod.id }, data: { costo_promedio: new Prisma.Decimal(promedio) } });
          }
        }
        await this.auditoria.registrar(tx, {
          accion: 'compra.registrar', tabla: 'compra', registroId: c.id,
          despues: { documento: `${d.tipoDocumento} ${doc.serie}-${doc.numero}`, proveedor: proveedor.numero_documento, moneda: d.moneda, total: centimos(totales.total), lineas: lineas.length },
        });
        return c;
      });
      return this.detalle(actor.sucursalId, Number(compra.id));
    } catch (e) {
      traducir(e);
    }
  }

  /**
   * Anula una compra mal registrada: el documento queda con su motivo y la mercadería sale del stock (devolución al
   * proveedor). Si ya se consumió, el stock no alcanza y la anulación se rechaza.
   */
  async anular(actor: UsuarioSesion, id: number, motivo: string) {
    const c = await this.prisma.compra.findFirst({ where: { id: BigInt(id), sucursal_id: actor.sucursalId }, include: { compra_detalle: { include: { movimiento_inventario: true, producto: true } } } });
    if (!c) throw new NotFoundException('La compra no existe en tu sucursal');
    if (c.estado === 'ANULADA') throw new ConflictException('La compra ya está anulada');
    try {
      const m = normalizarObservacion(motivo);
      await this.prisma.$transaction(async (tx) => {
        for (const d of c.compra_detalle) {
          const ingreso = d.movimiento_inventario.find((x) => x.sucursal_id === c.sucursal_id);
          if (!ingreso) continue;
          await this.inventario.registrar(tx, {
            sucursalId: c.sucursal_id, productoId: d.producto_id, concepto: 'DEVOLUCION_PROVEEDOR', cantidad: ingreso.cantidad.toFixed(3), costoUnitario: ingreso.costo_unitario.toFixed(4),
            usuarioId: actor.sub, compraDetalleId: d.id, observacion: `Compra anulada ${c.serie}-${c.numero}`, nombreProducto: d.producto.nombre,
          });
        }
        await tx.compra.update({ where: { id: c.id }, data: { estado: 'ANULADA', motivo_anulacion: m, usuario_anulacion_id: actor.sub, anulada_at: new Date() } });
        await this.auditoria.registrar(tx, { accion: 'compra.anular', tabla: 'compra', registroId: c.id, antes: { estado: 'REGISTRADA', total: c.total }, despues: { estado: 'ANULADA', motivo: m } });
      });
      return this.detalle(actor.sucursalId, id);
    } catch (e) {
      traducir(e);
    }
  }

  /**
   * Tipo de cambio de una compra en dólares (RF-FAC-22): el indicado en el documento o, si no se indica, el registrado
   * para esa fecha (valor venta, el que SUNAT usa para el registro de compras).
   */
  private async tipoCambio(moneda: 'PEN' | 'USD', fecha: string, indicado?: number): Promise<number> {
    if (moneda === 'PEN') return 1;
    if (indicado !== undefined) {
      if (!(indicado > 0 && indicado < 100)) throw new BadRequestException('Tipo de cambio no válido');
      return indicado;
    }
    const tc = await this.prisma.tipo_cambio.findFirst({ where: { moneda: { codigo_iso: moneda }, fecha: { lte: fechaADb(fecha) } }, orderBy: { fecha: 'desc' } });
    if (!tc) throw new BadRequestException('No hay tipo de cambio registrado para esa fecha: indícalo o regístralo en Configuración → Tipo de cambio');
    return Number(tc.venta);
  }
}
