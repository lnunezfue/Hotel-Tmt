import { Prisma } from '@prisma/client';
import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../../prisma/prisma.service';
import { armarComprobante, EstructuraComprobanteError } from '../../facturacion/domain/comprobante';

/** Lectura de comprobantes emitidos para verlos e imprimirlos (el envío a SUNAT es de la fase F3). */
@Injectable()
export class ComprobantesService {
  constructor(private readonly prisma: PrismaService) {}

  async detalle(sucursalId: number, id: number) {
    const c = await this.prisma.comprobante.findFirst({
      where: { id: BigInt(id), sucursal_id: sucursalId },
      include: {
        tipo_comprobante: true,
        comprobante_detalle: { orderBy: { item: 'asc' } },
        comprobante_pago: { include: { metodo_pago: true } },
        sucursal: { include: { empresa: true } },
        usuario: { select: { nombres: true, apellidos: true } },
        reserva: { select: { codigo: true } },
        motivo_nota: true,
        comprobante_ref: { include: { tipo_comprobante: true } },
        comprobante_comprobante_ref_id_inversa: { include: { tipo_comprobante: true }, orderBy: { id: 'asc' } },
      },
    });
    if (!c) throw new NotFoundException('El comprobante no existe en tu sucursal');
    const e = c.sucursal.empresa;
    const num = (x: { serie: string; numero: number }) => `${x.serie}-${String(x.numero).padStart(8, '0')}`;
    return {
      id: Number(c.id),
      tipo: c.tipo_comprobante.codigo,
      tipoDescripcion: c.tipo_comprobante.descripcion,
      numero: `${c.serie}-${String(c.numero).padStart(8, '0')}`,
      fecha: c.fecha_emision.toISOString().slice(0, 10),
      hora: c.hora_emision.toISOString().slice(11, 19),
      emisor: { ruc: e.ruc, razonSocial: e.razon_social, nombreComercial: e.nombre_comercial, direccion: c.sucursal.direccion ?? e.direccion_fiscal, sucursal: c.sucursal.nombre },
      cliente: { tipoDoc: c.cliente_tipo_doc, documento: c.cliente_num_doc, nombre: c.cliente_nombre, direccion: c.cliente_direccion },
      lineas: c.comprobante_detalle.map((d) => ({ item: d.item, descripcion: d.descripcion, cantidad: Number(d.cantidad), precio: d.precio_unitario.toFixed(2), total: d.total.toFixed(2) })),
      gravada: c.total_gravada.toFixed(2),
      igv: c.total_igv.toFixed(2),
      // Descuento global con IGV (base + IGV), tal como lo ve el huésped
      descuento: c.descuento_global.add(c.descuento_igv).toFixed(2),
      descuentoMotivo: c.descuento_motivo,
      total: c.total.toFixed(2),
      letras: c.monto_letras,
      pagos: c.comprobante_pago.map((p) => ({ metodo: p.metodo_pago.descripcion, monto: p.monto.toFixed(2), referencia: p.referencia })),
      estadoSunat: c.estado_sunat,
      reserva: c.reserva?.codigo ?? null,
      cajero: `${c.usuario.nombres} ${c.usuario.apellidos}`,
      tipoOperacion: c.tipo_operacion,
      exportacion: c.total_exportacion.toFixed(2),
      observaciones: c.observaciones,
      // NC/ND: el comprobante que modifica, su motivo (catálogo 09/10) y el sustento
      referencia: c.comprobante_ref
        ? { id: Number(c.comprobante_ref.id), tipo: c.comprobante_ref.tipo_comprobante.codigo, tipoDescripcion: c.comprobante_ref.tipo_comprobante.descripcion, numero: num(c.comprobante_ref), fecha: c.comprobante_ref.fecha_emision.toISOString().slice(0, 10), motivoCodigo: c.motivo_nota?.codigo_sunat ?? null, motivo: c.motivo_nota?.descripcion ?? null, sustento: c.sustento_nota }
        : null,
      notas: c.comprobante_comprobante_ref_id_inversa.map((n) => ({ id: Number(n.id), tipo: n.tipo_comprobante.codigo, numero: num(n), total: n.total.toFixed(2), estadoSunat: n.estado_sunat })),
    };
  }

  /** Convierte el comprobante a la estructura del proveedor y verifica que cuadre. */
  async estructura(sucursalId: number, id: number) {
    const c = await this.prisma.comprobante.findFirst({
      where: { id: BigInt(id), sucursal_id: sucursalId },
      include: {
        tipo_comprobante: true,
        moneda: true,
        motivo_nota: true,
        comprobante_ref: { include: { tipo_comprobante: true } },
        sucursal: { include: { empresa: true } },
        comprobante_detalle: { orderBy: { item: 'asc' }, include: { tipo_afectacion_igv: true } },
      },
    });
    if (!c) throw new NotFoundException('El comprobante no existe en tu sucursal');
    try {
      return armarComprobante({
        rucEmisor: c.sucursal.empresa.ruc,
        tipo: c.tipo_comprobante.codigo,
        serie: c.serie,
        numero: c.numero,
        fechaEmision: c.fecha_emision.toISOString().slice(0, 10),
        moneda: c.moneda.codigo_iso as 'PEN' | 'USD',
        cliente: { tipoDocumento: c.cliente_tipo_doc, numeroDocumento: c.cliente_num_doc, nombre: c.cliente_nombre, direccion: c.cliente_direccion },
        lineas: c.comprobante_detalle.map((d) => ({
          descripcion: d.descripcion,
          cantidad: Number(d.cantidad),
          valorUnitario: Number(d.valor_unitario),
          precioUnitario: Number(d.precio_unitario),
          valorVenta: Number(d.valor_venta),
          igv: Number(d.igv),
          total: Number(d.total),
          afectacionIgv: d.tipo_afectacion_igv.codigo_sunat,
        })),
        totales: {
          gravada: Number(c.total_gravada),
          exonerada: Number(c.total_exonerada),
          inafecta: Number(c.total_inafecta),
          exportacion: Number(c.total_exportacion),
          igv: Number(c.total_igv),
          descuentoBase: Number(c.descuento_global),
          descuentoIgv: Number(c.descuento_igv),
          total: Number(c.total),
        },
        referencia: c.comprobante_ref
          ? { tipo: c.comprobante_ref.tipo_comprobante.codigo, serie: c.comprobante_ref.serie, numero: c.comprobante_ref.numero, motivo: c.motivo_nota?.codigo_sunat ?? '', sustento: c.sustento_nota ?? '' }
          : null,
      });
    } catch (e) {
      if (e instanceof EstructuraComprobanteError) throw new ConflictException(e.message);
      throw e;
    }
  }

  /**
   * Ventas del periodo (RF-REP-05): comprobantes con su cliente, pago y estado ante SUNAT, filtrables por tipo,
   * estado y texto. Devuelve hasta 1000 filas y los totales del filtro completo.
   */
  async ventas(sucursalId: number, f: { desde: string; hasta: string; tipo?: string; estado?: string; q?: string }) {
    const where: Prisma.comprobanteWhereInput = {
      sucursal_id: sucursalId,
      fecha_emision: { gte: new Date(`${f.desde}T00:00:00Z`), lte: new Date(`${f.hasta}T00:00:00Z`) },
      ...(f.tipo && { tipo_comprobante: { codigo: f.tipo } }),
      ...(f.estado && { estado_sunat: f.estado as Prisma.comprobanteWhereInput['estado_sunat'] }),
      ...(f.q && { OR: [{ cliente_nombre: { contains: f.q } }, { cliente_num_doc: { contains: f.q } }, ...(/^\d+$/.test(f.q) ? [{ numero: Number(f.q) }] : [])] }),
    };
    const [filas, totales] = await Promise.all([
      this.prisma.comprobante.findMany({
        where,
        orderBy: [{ fecha_emision: 'desc' }, { hora_emision: 'desc' }, { id: 'desc' }],
        take: 1000,
        include: {
          tipo_comprobante: { select: { codigo: true, descripcion: true } },
          comprobante_pago: { select: { metodo_pago: { select: { descripcion: true } } } },
          usuario: { select: { username: true } },
        },
      }),
      this.prisma.comprobante.groupBy({ by: ['tipo_comprobante_id', 'estado_sunat'], where, _count: { _all: true }, _sum: { total: true } }),
    ]);
    const tipos = await this.prisma.tipo_comprobante.findMany({ select: { id: true, codigo: true, descripcion: true } });
    const validos = totales.filter((t) => t.estado_sunat !== 'ANULADO');
    return {
      filas: filas.map((c) => ({
        id: Number(c.id), tipo: c.tipo_comprobante.codigo, tipoNombre: c.tipo_comprobante.descripcion, numero: `${c.serie}-${String(c.numero).padStart(8, '0')}`,
        fecha: c.fecha_emision.toISOString().slice(0, 10), hora: c.hora_emision.toISOString().slice(11, 16),
        cliente: c.cliente_nombre, documento: c.cliente_num_doc, total: c.total.toFixed(2), estadoSunat: c.estado_sunat,
        metodos: [...new Set(c.comprobante_pago.map((p) => p.metodo_pago.descripcion))], usuario: c.usuario.username,
      })),
      truncado: filas.length === 1000,
      resumen: {
        cantidad: validos.reduce((s, t) => s + t._count._all, 0),
        // Las notas de crédito restan (como en vw_ventas)
        total: validos.reduce((s, t) => s + (tipos.find((x) => x.id === t.tipo_comprobante_id)?.codigo === 'NOTA_CREDITO' ? -1 : 1) * Number(t._sum.total ?? 0), 0).toFixed(2),
        porTipo: tipos.map((t) => {
          const de = validos.filter((x) => x.tipo_comprobante_id === t.id);
          return { codigo: t.codigo, nombre: t.descripcion, cantidad: de.reduce((s, x) => s + x._count._all, 0), total: de.reduce((s, x) => s + Number(x._sum.total ?? 0), 0).toFixed(2) };
        }).filter((t) => t.cantidad > 0),
        anulados: totales.filter((t) => t.estado_sunat === 'ANULADO').reduce((s, t) => s + t._count._all, 0),
      },
    };
  }

  async listar(sucursalId: number, fecha: string) {
    const filas = await this.prisma.comprobante.findMany({
      where: { sucursal_id: sucursalId, fecha_emision: new Date(`${fecha}T00:00:00Z`) },
      orderBy: { id: 'desc' },
      include: { tipo_comprobante: { select: { codigo: true } } },
    });
    return filas.map((c) => ({ id: Number(c.id), tipo: c.tipo_comprobante.codigo, numero: `${c.serie}-${String(c.numero).padStart(8, '0')}`, cliente: c.cliente_nombre, total: c.total.toFixed(2), estadoSunat: c.estado_sunat, hora: c.hora_emision.toISOString().slice(11, 16) }));
  }
}
