import { Prisma } from '@prisma/client';
import { SeriesService } from '../../facturacion/application/series.service';
import { aCentimos, aSoles, desglosarIgv, LineaCuenta, montoEnLetras, totalesComprobante } from '../domain/cobro';

type Tx = Prisma.TransactionClient;
export type TipoEmitible = 'BOLETA' | 'FACTURA' | 'INTERNO';

export interface DatosEmision {
  sucursalId: number;
  usuarioId: number;
  tipo: TipoEmitible;
  serieId?: number;
  cliente: { id: bigint; numero_documento: string; nombre_completo: string | null; razon_social: string | null; direccion: string | null; tipo_documento: { codigo_sunat: string } };
  lineas: LineaCuenta[];
  totales: ReturnType<typeof totalesComprobante>;
  descuentoMotivo?: string | null;
  estanciaId?: bigint | null;
  reservaId?: bigint | null;
  cajaSesionId?: bigint | null;
  ahora: Date;
}

/**
 * Crea el comprobante con su detalle (check-out, cobro adelantado y venta directa usan esta misma emisión): la serie del
 * usuario o una libre (RF-FAC-02), el correlativo con bloqueo de fila dentro de la transacción del llamador, y cada línea
 * con su base e IGV (precios con IGV incluido).
 */
export async function crearComprobante(tx: Tx, series: SeriesService, d: DatosEmision) {
  const [tipo, pen, um, afecto] = await Promise.all([
    tx.tipo_comprobante.findUniqueOrThrow({ where: { codigo: d.tipo } }),
    tx.moneda.findUniqueOrThrow({ where: { codigo_iso: 'PEN' } }),
    tx.unidad_medida.findMany({ where: { codigo_sunat: { in: ['ZZ', 'NIU'] } } }),
    tx.tipo_afectacion_igv.findFirstOrThrow({ where: { codigo_sunat: '10' } }),
  ]);
  const umServicio = um.find((u) => u.codigo_sunat === 'ZZ')!.id;
  const umBien = um.find((u) => u.codigo_sunat === 'NIU')!.id;
  const lima = new Date(d.ahora.getTime() - 5 * 3_600_000).toISOString();
  const serie = await series.paraEmitir(d.sucursalId, d.usuarioId, d.tipo, d.serieId, tx);
  await tx.$executeRaw`CALL sp_siguiente_correlativo(${serie.id}, @numero)`;
  const [{ numero }] = await tx.$queryRaw<Array<{ numero: number | bigint }>>`SELECT @numero AS numero`;
  const c = d.cliente;
  return tx.comprobante.create({
    data: {
      sucursal_id: d.sucursalId, serie_id: serie.id, tipo_comprobante_id: tipo.id, serie: serie.serie, numero: Number(numero),
      fecha_emision: new Date(`${lima.slice(0, 10)}T00:00:00Z`), hora_emision: new Date(`1970-01-01T${lima.slice(11, 19)}Z`),
      cliente_id: c.id, cliente_tipo_doc: c.tipo_documento.codigo_sunat, cliente_num_doc: c.numero_documento,
      cliente_nombre: c.nombre_completo ?? c.razon_social ?? '', cliente_direccion: c.direccion ?? null, moneda_id: pen.id,
      estancia_id: d.estanciaId ?? null, reserva_id: d.reservaId ?? null, caja_sesion_id: d.cajaSesionId ?? null,
      total_gravada: new Prisma.Decimal(d.totales.gravada), total_igv: new Prisma.Decimal(d.totales.igv), total: new Prisma.Decimal(d.totales.total),
      descuento_global: new Prisma.Decimal(d.totales.descuentoBase), descuento_igv: new Prisma.Decimal(d.totales.descuentoIgv), descuento_motivo: d.descuentoMotivo ?? null,
      monto_letras: montoEnLetras(d.totales.total), usuario_id: d.usuarioId,
      comprobante_detalle: {
        create: d.lineas.map((l, i) => {
          const des = desglosarIgv(aCentimos(l.total));
          return {
            item: i + 1, producto_id: l.productoId ?? null, estancia_id: l.estanciaId ? BigInt(l.estanciaId) : null, descripcion: l.descripcion,
            unidad_medida_id: l.tipo === 'HOSPEDAJE' ? umServicio : umBien, tipo_afectacion_igv_id: afecto.id, cantidad: new Prisma.Decimal(l.cantidad),
            valor_unitario: new Prisma.Decimal((des.valorVenta / 100 / l.cantidad).toFixed(4)), precio_unitario: new Prisma.Decimal(l.precioUnitario),
            valor_venta: new Prisma.Decimal(aSoles(des.valorVenta)), igv: new Prisma.Decimal(aSoles(des.igv)), total: new Prisma.Decimal(l.total),
          };
        }),
      },
    },
  });
}

export const numeroComprobante = (c: { serie: string; numero: number }) => `${c.serie}-${String(c.numero).padStart(8, '0')}`;
