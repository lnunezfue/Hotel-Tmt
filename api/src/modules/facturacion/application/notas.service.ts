import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { UsuarioSesion } from '../../../common/usuario-actual.decorator';
import { PrismaService } from '../../../prisma/prisma.service';
import { AuditoriaService } from '../../auditoria/application/auditoria.service';
import { InventarioService, StockInsuficienteError } from '../../compras/application/inventario.service';
import { montoEnLetras } from '../../estancias/domain/cobro';
import {
  afectacionUnica, formaDeMotivo, FORMA_MOTIVO, letraSerieNota, LineaNota, LineaOrigen, lineaPorMonto, lineasPorItems, lineasTotal, MOTIVOS_DEVOLUCION,
  normalizarSustento, ReglaNotaError, saldoAcreditable, TipoNota, totalesNota, validarOrigen,
} from '../domain/nota';
import { elegirSerie, ReglaSerieError } from '../domain/serie';

type Tx = Prisma.TransactionClient;
const cent = (d: Prisma.Decimal | number) => Math.round(Number(d) * 100);
const soles = (c: number) => (c / 100).toFixed(2);
const numeroDoc = (serie: string, numero: number) => `${serie}-${String(numero).padStart(8, '0')}`;
const VIGENTE: Prisma.comprobanteWhereInput = { estado_sunat: { notIn: ['ANULADO', 'RECHAZADO', 'POR_ANULAR'] } };

export interface DatosNota {
  tipo: TipoNota;
  motivo: string;
  sustento: string;
  items?: Array<{ item: number; cantidad: number }>;
  monto?: number;
  serieId?: number;
}

function traducir(e: unknown): never {
  if (e instanceof ReglaNotaError) throw new BadRequestException(e.message);
  if (e instanceof ReglaSerieError) throw new ConflictException(e.message);
  if (e instanceof StockInsuficienteError) throw new ConflictException(e.message);
  throw e;
}

/**
 * Notas de crédito y débito sobre una factura o boleta de la sucursal (RF-FAC-12, RF-FAC-15). Se emiten localmente
 * con su serie y correlativo; el envío a SUNAT va con el resto de comprobantes cuando se conecte el proveedor.
 */
@Injectable()
export class NotasService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditoria: AuditoriaService,
    private readonly inventario: InventarioService,
  ) {}

  private async origen(sucursalId: number, id: number, tx: Tx | PrismaService = this.prisma) {
    const c = await tx.comprobante.findFirst({
      where: { id: BigInt(id), sucursal_id: sucursalId },
      include: { tipo_comprobante: true, comprobante_detalle: { include: { tipo_afectacion_igv: true }, orderBy: { item: 'asc' } } },
    });
    if (!c) throw new NotFoundException('El comprobante no existe en tu sucursal');
    const notas = await tx.comprobante.findMany({
      where: { comprobante_ref_id: c.id, ...VIGENTE },
      include: { tipo_comprobante: true, motivo_nota: true, comprobante_detalle: { select: { item_ref: true, cantidad: true } } },
      orderBy: { id: 'asc' },
    });
    const creditos = notas.filter((n) => n.tipo_comprobante.codigo === 'NOTA_CREDITO');
    const debitos = notas.filter((n) => n.tipo_comprobante.codigo === 'NOTA_DEBITO');
    const acreditado = creditos.reduce((s, n) => s + cent(n.total), 0);
    const saldo = saldoAcreditable(cent(c.total), debitos.reduce((s, n) => s + cent(n.total), 0), acreditado);
    const lineas: LineaOrigen[] = c.comprobante_detalle.map((d) => ({
      item: d.item, descripcion: d.descripcion, productoId: d.producto_id, cantidad: Number(d.cantidad), precio: cent(d.precio_unitario), total: cent(d.total),
      afectacion: d.tipo_afectacion_igv.codigo_sunat,
      cantidadAcreditada: creditos.flatMap((n) => n.comprobante_detalle).filter((x) => x.item_ref === d.item).reduce((s, x) => s + Number(x.cantidad), 0),
    }));
    return { c, notas, acreditado, saldo, lineas };
  }

  /** Lo que el formulario necesita: saldo, líneas con lo que queda, motivos y series que puede usar el usuario. */
  async opciones(actor: UsuarioSesion, id: number) {
    const { c, notas, saldo, lineas } = await this.origen(actor.sucursalId, id);
    const tipo = c.tipo_comprobante.codigo;
    let letra: 'F' | 'B';
    try {
      letra = letraSerieNota(tipo);
      validarOrigen(c.estado_sunat);
    } catch (e) {
      traducir(e);
    }
    const [motivos, series] = await Promise.all([
      this.prisma.motivo_nota.findMany({ where: { activo: true, tipo_comprobante: { codigo: { in: ['NOTA_CREDITO', 'NOTA_DEBITO'] } } }, include: { tipo_comprobante: true }, orderBy: { codigo_sunat: 'asc' } }),
      this.prisma.serie.findMany({
        where: { sucursal_id: actor.sucursalId, activo: true, es_contingencia: false, serie: { startsWith: letra }, tipo_comprobante: { codigo: { in: ['NOTA_CREDITO', 'NOTA_DEBITO'] } } },
        include: { tipo_comprobante: true, usuario_serie: { select: { usuario_id: true } } },
        orderBy: { serie: 'asc' },
      }),
    ]);
    const deTipo = (t: TipoNota) => series.filter((s) => s.tipo_comprobante.codigo === t);
    const usables = (t: TipoNota) => {
      const propias = deTipo(t).filter((s) => s.usuario_serie.some((u) => u.usuario_id === actor.sub));
      return (propias.length ? propias : deTipo(t).filter((s) => !s.usuario_serie.length)).map((s) => ({ id: s.id, serie: s.serie, siguiente: numeroDoc(s.serie, s.correlativo_actual + 1) }));
    };
    return {
      comprobante: { id: Number(c.id), tipo, numero: numeroDoc(c.serie, c.numero), fecha: c.fecha_emision.toISOString().slice(0, 10), cliente: c.cliente_nombre, total: c.total.toFixed(2), descuento: cent(c.descuento_global) + cent(c.descuento_igv) > 0 },
      saldo: soles(saldo),
      lineas: lineas.map((l) => ({ item: l.item, descripcion: l.descripcion, cantidad: l.cantidad, precio: soles(l.precio), total: soles(l.total), queda: Math.round((l.cantidad - l.cantidadAcreditada) * 1000) / 1000 })),
      motivos: motivos
        .filter((m) => FORMA_MOTIVO[m.tipo_comprobante.codigo as TipoNota]?.[m.codigo_sunat])
        .map((m) => ({ tipo: m.tipo_comprobante.codigo as TipoNota, codigo: m.codigo_sunat, descripcion: m.descripcion, forma: FORMA_MOTIVO[m.tipo_comprobante.codigo as TipoNota][m.codigo_sunat] })),
      series: { NOTA_CREDITO: usables('NOTA_CREDITO'), NOTA_DEBITO: usables('NOTA_DEBITO') },
      notas: notas.map((n) => ({ id: Number(n.id), tipo: n.tipo_comprobante.codigo, numero: numeroDoc(n.serie, n.numero), motivo: n.motivo_nota?.descripcion ?? '', total: n.total.toFixed(2), fecha: n.fecha_emision.toISOString().slice(0, 10) })),
    };
  }

  async emitir(actor: UsuarioSesion, id: number, d: DatosNota) {
    try {
      const sustento = normalizarSustento(d.sustento);
      const forma = formaDeMotivo(d.tipo, d.motivo);
      const nota = await this.prisma.$transaction(async (tx) => {
        // El origen se relee dentro de la transacción y se bloquea: dos notas a la vez no pasan el saldo
        await tx.$queryRaw`SELECT id FROM comprobante WHERE id = ${BigInt(id)} AND sucursal_id = ${actor.sucursalId} FOR UPDATE`;
        const { c, acreditado, saldo, lineas: origen } = await this.origen(actor.sucursalId, id, tx);
        const tipoOrigen = c.tipo_comprobante.codigo;
        const letra = letraSerieNota(tipoOrigen);
        validarOrigen(c.estado_sunat);
        const conDescuento = cent(c.descuento_global) + cent(c.descuento_igv) > 0;

        let lineas: LineaNota[];
        let descuento = { base: 0, igv: 0 };
        if (forma === 'TOTAL') {
          lineas = lineasTotal(origen, acreditado);
          descuento = { base: cent(c.descuento_global), igv: cent(c.descuento_igv) };
        } else if (forma === 'ITEMS') {
          lineas = lineasPorItems(origen, d.items ?? [], conDescuento);
        } else {
          if (d.monto === undefined) throw new ReglaNotaError('Indica el monto de la nota');
          const motivo = await tx.motivo_nota.findFirstOrThrow({ where: { codigo_sunat: d.motivo, tipo_comprobante: { codigo: d.tipo } } });
          lineas = lineaPorMonto(motivo.descripcion, Math.round(d.monto * 100), afectacionUnica(origen));
        }
        const t = totalesNota(lineas, d.tipo, saldo, descuento);

        // Serie de la nota con la letra del origen (F o B), propia del usuario o libre
        const candidatas = await tx.serie.findMany({
          where: { sucursal_id: actor.sucursalId, activo: true, es_contingencia: false, serie: { startsWith: letra }, tipo_comprobante: { codigo: d.tipo } },
          select: { id: true, serie: true, usuario_serie: { select: { usuario_id: true } } },
        });
        const serie = elegirSerie(candidatas.map((s) => ({ id: s.id, serie: s.serie, usuarios: s.usuario_serie.map((u) => u.usuario_id) })), actor.sub, d.tipo, d.serieId);
        await tx.$executeRaw`CALL sp_siguiente_correlativo(${serie.id}, @numero)`;
        const [{ numero }] = await tx.$queryRaw<Array<{ numero: number | bigint }>>`SELECT @numero AS numero`;

        const [tipo, motivo, afectaciones, zz] = await Promise.all([
          tx.tipo_comprobante.findUniqueOrThrow({ where: { codigo: d.tipo } }),
          tx.motivo_nota.findFirstOrThrow({ where: { codigo_sunat: d.motivo, tipo_comprobante: { codigo: d.tipo } } }),
          tx.tipo_afectacion_igv.findMany(),
          tx.unidad_medida.findFirstOrThrow({ where: { codigo_sunat: 'ZZ' } }),
        ]);
        const lima = new Date(Date.now() - 5 * 3_600_000).toISOString();
        // Cada línea conserva su origen (estadía o producto, ck_cdet_origen); una nota por monto, el de la primera línea.
        // La cuenta de la estadía no suma las notas como hospedaje cobrado (solo cuenta facturas, boletas e internos).
        const det = (item: number | null) => c.comprobante_detalle.find((x) => x.item === item) ?? c.comprobante_detalle[0];
        const n = await tx.comprobante.create({
          data: {
            sucursal_id: actor.sucursalId, serie_id: serie.id, tipo_comprobante_id: tipo.id, serie: serie.serie, numero: Number(numero),
            fecha_emision: new Date(`${lima.slice(0, 10)}T00:00:00Z`), hora_emision: new Date(`1970-01-01T${lima.slice(11, 19)}Z`),
            cliente_id: c.cliente_id, cliente_tipo_doc: c.cliente_tipo_doc, cliente_num_doc: c.cliente_num_doc, cliente_nombre: c.cliente_nombre, cliente_direccion: c.cliente_direccion,
            moneda_id: c.moneda_id, tipo_cambio: c.tipo_cambio, comprobante_ref_id: c.id, motivo_nota_id: motivo.id, sustento_nota: sustento,
            total_gravada: soles(t.gravada), total_exonerada: soles(t.exonerada), total_inafecta: soles(t.inafecta), total_exportacion: soles(t.exportacion),
            descuento_global: soles(t.descuentoBase), descuento_igv: soles(t.descuentoIgv), total_igv: soles(t.igv), total: soles(t.total),
            monto_letras: montoEnLetras(soles(t.total)), usuario_id: actor.sub,
            comprobante_detalle: {
              create: lineas.map((l, i) => {
                const o = det(l.itemOrigen);
                return {
                  item: i + 1, item_ref: l.itemOrigen, producto_id: l.itemOrigen ? l.productoId : o.estancia_id ? null : o.producto_id, estancia_id: o.estancia_id, descripcion: l.descripcion,
                  unidad_medida_id: l.itemOrigen ? o.unidad_medida_id : zz.id, tipo_afectacion_igv_id: afectaciones.find((a) => a.codigo_sunat === l.afectacion)!.id,
                  cantidad: new Prisma.Decimal(l.cantidad), valor_unitario: new Prisma.Decimal((l.valorVenta / 100 / l.cantidad).toFixed(4)),
                  precio_unitario: new Prisma.Decimal((l.precio / 100).toFixed(4)), valor_venta: soles(l.valorVenta), igv: soles(l.igv), total: soles(l.total),
                };
              }),
            },
          },
          include: { comprobante_detalle: { orderBy: { item: 'asc' } } },
        });
        const documento = numeroDoc(n.serie, n.numero);

        // Devolución total o por ítem: la mercadería vuelve al almacén
        if (d.tipo === 'NOTA_CREDITO' && MOTIVOS_DEVOLUCION.includes(d.motivo)) {
          for (const l of n.comprobante_detalle) {
            if (l.producto_id) {
              await this.inventario.devolucionPorNota(tx, { sucursalId: actor.sucursalId, productoId: l.producto_id, cantidad: Number(l.cantidad), detalleNotaId: l.id, usuarioId: actor.sub, documento });
            }
          }
        }
        await this.auditoria.registrar(tx, {
          accion: 'comprobante.nota', tabla: 'comprobante', registroId: n.id,
          despues: { tipo: d.tipo, documento, modifica: numeroDoc(c.serie, c.numero), motivo: d.motivo, sustento, total: soles(t.total) },
        });
        return n;
      });
      return { id: Number(nota.id), numero: numeroDoc(nota.serie, nota.numero), tipo: d.tipo, total: nota.total.toFixed(2) };
    } catch (e) {
      traducir(e);
    }
  }
}
