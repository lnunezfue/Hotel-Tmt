import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import * as argon2 from 'argon2';
import { UsuarioSesion } from '../../../common/usuario-actual.decorator';
import { PrismaService } from '../../../prisma/prisma.service';
import { AuditoriaService } from '../../auditoria/application/auditoria.service';
import { CajaService } from '../../caja/application/caja.service';
import { AvisosTablero } from '../../hospedaje/application/avisos-tablero.service';
import { ConfiguracionService } from '../../hospedaje/application/configuracion.service';
import { OperacionService } from '../../hospedaje/application/operacion.service';
import { franjaDe, MARGEN_MINUTO_MS, ReglaOperacionError, salidaMaxima, salidaNoche, salidaPorHoras } from '../../hospedaje/domain/operacion';
import { esEstado, TransicionInvalidaError, validarTransicion } from '../../hospedaje/domain/estado-habitacion';
import { hoyLima } from '../../hospedaje/domain/tarifa';
import { rangoPorHoras, rangoPorNoches, ReglaReservaError, validarHuespedes } from '../../reservas/domain/reserva';
import {
  aCentimos,
  aSoles,
  calcularDescuento,
  comision,
  DescuentoPedido,
  LineaCuenta,
  ReglaCobroError,
  repartirPagos,
  totalesComprobante,
  validarReceptorBoleta,
} from '../domain/cobro';
import { SeriesService } from '../../facturacion/application/series.service';
import { crearComprobante } from './emision';
import { DatosIngreso, lineasExportacion, observacionExportacion, ReglaExportacionError, totalesExportacion, validarExportacion } from '../domain/exportacion';
import { normalizarLibro, normalizarMotivoTraslado, ReglaEstadiaError, salidaExtendida, turnosAdicionales, validarExtension } from '../domain/estadia';
import { bloquearHabitaciones, exigirNoAlojados, exigirSinCruces } from '../../hospedaje/application/cruces';
import { esFecha, inicioDiaLima, sumarDias } from '../../hospedaje/domain/tarifa';
import { InventarioService, traducirInventario } from '../../compras/application/inventario.service';

type Tx = Prisma.TransactionClient;

export interface CheckinDirecto {
  habitacionId: number;
  clienteId: number;
  acompanantes?: number[];
  canalId: number;
  turnoId: number;
  cantidad: number;
  procedencia?: string | null;
  placa?: string | null;
  destino?: string | null;
  motivoViaje?: string | null;
}

export interface Checkout {
  /** Obligatorio si queda algo por cobrar; con la cuenta pagada el check-out solo cierra (operación real). */
  tipoComprobante?: 'BOLETA' | 'FACTURA' | 'INTERNO';
  /** Receptor: una empresa con RUC para factura, o cualquier persona para boleta; por defecto, el titular. */
  clienteId?: number;
  /** Serie a usar entre las que el usuario puede (S-07 D4); por defecto la que corresponde. */
  serieId?: number;
  /** Descuento global (RF-FAC-08); exige el permiso descuento.aplicar. */
  descuento?: DescuentoPedido;
  pagos: Array<{ metodoPagoId: number; monto: number; referencia?: string | null }>;
  /** Exportación de hospedaje a un no domiciliado: su TAM y la fecha de ingreso al país. */
  exportacion?: DatosIngreso;
}

function traducir(e: unknown): never {
  if (e instanceof ReglaReservaError || e instanceof ReglaCobroError || e instanceof ReglaEstadiaError || e instanceof ReglaOperacionError || e instanceof ReglaExportacionError) {
    throw new BadRequestException(e.message);
  }
  if (e instanceof TransicionInvalidaError) throw new ConflictException(`La habitación no está lista: ${e.message}`);
  const texto = e instanceof Error ? e.message : '';
  const m = /(La habitación está ocupada[^"'\n]*|La factura requiere cliente con RUC|Serie inactiva|Serie inexistente)/.exec(texto);
  if (m) throw new ConflictException(m[1].trim());
  throw e;
}

/** Ventana para anular un check-in (el huésped se arrepiente al ver la habitación). */
export const MINUTOS_PARA_ANULAR = 60;

const INCLUIR = {
  habitacion: { select: { id: true, numero: true, tipo_habitacion: { select: { nombre: true, capacidad_adultos: true, capacidad_ninos: true } } } },
  turno: { select: { nombre: true, duracion_horas: true } },
  canal_venta: { select: { nombre: true } },
  estancia_huesped: { include: { cliente: { include: { tipo_documento: true } } }, orderBy: { es_titular: 'desc' as const } },
  estancia_cargo: { where: { anulado: false }, orderBy: { created_at: 'asc' as const } },
  // Lo ya cobrado de esta estadía (cobro al ingreso o en partes); los comprobantes anulados no cuentan
  comprobante_detalle: {
    // Las notas de crédito y débito se vinculan a la estadía por su comprobante de origen: no son cobros
    where: { comprobante: { estado_sunat: { not: 'ANULADO' }, tipo_comprobante: { codigo: { notIn: ['NOTA_CREDITO', 'NOTA_DEBITO'] } } } },
    select: { cantidad: true, unidad_medida: { select: { codigo_sunat: true } }, comprobante: { select: { id: true, serie: true, numero: true, total: true, reserva_id: true } } },
  },
  reserva_habitacion: { select: { reserva: { select: { id: true, codigo: true, monto_adelanto: true, cliente_id: true, comision_porcentaje: true } } } },
} satisfies Prisma.estanciaInclude;

type FilaEstancia = Prisma.estanciaGetPayload<{ include: typeof INCLUIR }>;

/** HH:MM de Lima (UTC−5). */
const horaLima = (d: Date) => new Date(d.getTime() - 5 * 3_600_000).toISOString().slice(11, 16);

const nombreCliente = (c: { nombre_completo: string | null; razon_social: string | null }) => c.nombre_completo ?? c.razon_social ?? '';

/**
 * Estadía en curso y su salida (spec S-07 §3–§4): check-in directo, huéspedes acompañantes, consumos, cuenta y
 * check-out con cobro, comprobante y caja en una sola transacción.
 */
@Injectable()
export class EstanciasService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditoria: AuditoriaService,
    private readonly avisos: AvisosTablero,
    private readonly config: ConfiguracionService,
    private readonly caja: CajaService,
    private readonly series: SeriesService,
    private readonly operacion: OperacionService,
    private readonly inventario: InventarioService,
  ) {}

  productos(empresaId: number) {
    return this.prisma.producto
      // Los insumos de uso interno (precio 0) no se venden ni se cargan a la habitación
      .findMany({ where: { empresa_id: empresaId, activo: true, es_hospedaje: false, precio_venta: { gt: 0 } }, orderBy: [{ categoria_id: 'asc' }, { nombre: 'asc' }], include: { categoria: { select: { nombre: true } } } })
      .then((ps) => ps.map((p) => ({ id: p.id, codigo: p.codigo, nombre: p.nombre, precio: p.precio_venta.toFixed(2), categoria: p.categoria.nombre, tipo: p.tipo })));
  }

  async porHabitacion(sucursalId: number, habitacionId: number) {
    const e = await this.prisma.estancia.findFirst({ where: { sucursal_id: sucursalId, habitacion_id: habitacionId, estado: 'ACTIVA' }, select: { id: true } });
    if (!e) throw new NotFoundException('La habitación no tiene una estadía en curso');
    return this.detalle(sucursalId, e.id);
  }

  async detalle(sucursalId: number, id: bigint | number) {
    const e = await this.buscar(sucursalId, id);
    const grupo = await this.grupo(e);
    return { ...this.vista(e), cuenta: this.cuenta(grupo), grupo: grupo.map((g) => ({ id: Number(g.id), habitacion: g.habitacion.numero })) };
  }

  /** Huésped que llega sin reserva: precio de la tarifa vigente de hoy y la habitación pasa a OCUPADA. */
  async checkinDirecto(actor: UsuarioSesion, d: CheckinDirecto) {
    const c = { empresaId: actor.empresaId, sucursalId: actor.sucursalId };
    const [hab, turno, canal] = await Promise.all([
      this.prisma.habitacion.findFirst({ where: { id: d.habitacionId, sucursal_id: c.sucursalId, activo: true }, include: { estado_habitacion: true, tipo_habitacion: true } }),
      this.prisma.turno.findFirst({ where: { id: d.turnoId, activo: true } }),
      this.prisma.canal_venta.findFirst({ where: { id: d.canalId, empresa_id: c.empresaId, activo: true } }),
    ]);
    if (!hab) throw new BadRequestException('La habitación no existe o está inactiva');
    if (!turno) throw new BadRequestException('Turno no válido');
    if (!canal) throw new BadRequestException('Canal no válido');
    const huespedes = [d.clienteId, ...(d.acompanantes ?? [])];
    if (new Set(huespedes).size !== huespedes.length) throw new BadRequestException('Hay huéspedes repetidos');
    const clientes = await this.prisma.cliente.findMany({ where: { id: { in: huespedes }, empresa_id: c.empresaId }, include: { tipo_documento: true } });
    if (clientes.length !== huespedes.length) throw new BadRequestException('Hay huéspedes que no existen');
    this.exigirPersonas(clientes);
    const ahora = new Date();
    const hoy = hoyLima(ahora);
    const op = await this.operacion.obtener(c.sucursalId);
    let salida: Date;
    let libro: ReturnType<typeof normalizarLibro>;
    try {
      if (!esEstado(hab.estado_habitacion.codigo)) throw new ReglaReservaError('Estado desconocido');
      validarTransicion(hab.estado_habitacion.codigo, 'OCUPADA');
      validarHuespedes(huespedes.length, 0, { adultos: hab.tipo_habitacion.capacidad_adultos + hab.tipo_habitacion.capacidad_ninos, ninos: 0 });
      salida = this.salidaDe(ahora, turno.duracion_horas, d.cantidad, op);
      libro = normalizarLibro(d);
    } catch (e) {
      traducir(e);
    }
    const tarifa = await this.config.precioVigente(c, { tipoId: hab.tipo_habitacion_id, canalId: canal.id, turnoId: turno.id }, hoy);
    try {
      const creada = await this.prisma.$transaction(async (tx) => {
        // Habitación bloqueada: no choca con una reserva por llegar ni con otro check-in simultáneo (RF-RES-18).
        await bloquearHabitaciones(tx, [hab.id]);
        await exigirSinCruces(tx, [hab.id], ahora, salida, {}, ahora);
        await exigirNoAlojados(tx, huespedes);
        const e = await tx.estancia.create({
          data: {
            sucursal_id: c.sucursalId, habitacion_id: hab.id, canal_venta_id: canal.id, comision_porcentaje: canal.comision_porcentaje, turno_id: turno.id,
            checkin_at: ahora, checkout_previsto: salida, cantidad_turnos: d.cantidad, precio_unitario: new Prisma.Decimal(tarifa.precio),
            procedencia: d.procedencia?.trim() || null, placa_vehiculo: d.placa?.trim().toUpperCase() || null, usuario_checkin_id: actor.sub,
            destino: libro.destino, motivo_viaje: libro.motivoViaje,
            estancia_huesped: { create: huespedes.map((id, i) => ({ cliente_id: id, es_titular: i === 0 })) },
          },
        });
        await this.cambiarEstadoHabitacion(tx, hab.id, 'OCUPADA', actor.sub, 'Check-in directo (sin reserva)');
        await this.auditoria.registrar(tx, { accion: 'estancia.checkin', tabla: 'estancia', registroId: e.id, despues: { habitacion: hab.numero, huespedes, precio: tarifa.precio, cantidad: d.cantidad } });
        return e;
      });
      await this.avisos.avisar(c.sucursalId, 'estado');
      return this.detalle(c.sucursalId, creada.id);
    } catch (e) {
      traducir(e);
    }
  }

  async agregarHuesped(actor: UsuarioSesion, id: number, clienteId: number) {
    const e = await this.buscar(actor.sucursalId, id, true);
    const cliente = await this.prisma.cliente.findFirst({ where: { id: clienteId, empresa_id: actor.empresaId }, include: { tipo_documento: true } });
    if (!cliente) throw new BadRequestException('El huésped no existe');
    this.exigirPersonas([cliente]);
    if (e.estancia_huesped.some((h) => h.cliente_id === BigInt(clienteId))) throw new ConflictException('Ese huésped ya está registrado en la habitación');
    const cap = e.habitacion.tipo_habitacion.capacidad_adultos + e.habitacion.tipo_habitacion.capacidad_ninos;
    if (e.estancia_huesped.length + 1 > cap) throw new BadRequestException(`La habitación admite como máximo ${cap} personas`);
    await this.prisma.$transaction(async (tx) => {
      await exigirNoAlojados(tx, [clienteId]);
      await tx.estancia_huesped.create({ data: { estancia_id: e.id, cliente_id: clienteId, es_titular: false } });
      await this.auditoria.registrar(tx, { accion: 'estancia.huesped', tabla: 'estancia', registroId: e.id, despues: { clienteId, nombre: nombreCliente(cliente) } });
    });
    return this.detalle(actor.sucursalId, e.id);
  }

  /** Consumo de un producto (frigobar, lavandería) o cargo libre (hora extra) a la cuenta de la habitación. */
  async agregarCargo(actor: UsuarioSesion, id: number, d: { productoId?: number; descripcion?: string; cantidad: number; precio?: number }) {
    const e = await this.buscar(actor.sucursalId, id, true);
    let descripcion = d.descripcion?.trim() ?? '';
    let precio = d.precio;
    if (d.productoId) {
      // Con la tiendita desactivada solo quedan los cargos libres (hora extra, un daño)
      await this.operacion.exigirTiendita(actor.sucursalId);
      const p = await this.prisma.producto.findFirst({ where: { id: d.productoId, empresa_id: actor.empresaId, activo: true } });
      if (!p) throw new BadRequestException('El producto no existe');
      descripcion = p.nombre;
      precio = precio ?? Number(p.precio_venta);
    }
    if (!descripcion) throw new BadRequestException('Describe el cargo');
    if (precio === undefined || !(precio >= 0) || !(d.cantidad > 0)) throw new BadRequestException('Cantidad y precio no válidos');
    try {
      await this.prisma.$transaction(async (tx) => {
        const c = await tx.estancia_cargo.create({
          data: { estancia_id: e.id, producto_id: d.productoId ?? null, descripcion, cantidad: new Prisma.Decimal(d.cantidad), precio_unitario: new Prisma.Decimal(precio!.toFixed(2)), usuario_id: actor.sub },
        });
        // RF-COM-06: el consumo de un producto con control de stock sale del kardex de la sucursal
        if (d.productoId) await this.inventario.salidaPorConsumo(tx, { sucursalId: actor.sucursalId, productoId: d.productoId, cantidad: d.cantidad, cargoId: c.id, usuarioId: actor.sub, habitacion: e.habitacion.numero });
        await this.auditoria.registrar(tx, { accion: 'estancia.cargo', tabla: 'estancia_cargo', registroId: c.id, despues: { habitacion: e.habitacion.numero, descripcion, cantidad: d.cantidad, precio } });
      });
    } catch (err) {
      traducirInventario(err);
    }
    return this.detalle(actor.sucursalId, e.id);
  }

  async anularCargo(actor: UsuarioSesion, id: number, cargoId: number) {
    const e = await this.buscar(actor.sucursalId, id, true);
    const c = e.estancia_cargo.find((x) => x.id === BigInt(cargoId));
    if (!c) throw new NotFoundException('El cargo no existe en esta estadía');
    await this.prisma.$transaction(async (tx) => {
      await tx.estancia_cargo.update({ where: { id: c.id }, data: { anulado: true } });
      await this.inventario.devolverConsumo(tx, { cargoId: c.id, usuarioId: actor.sub, habitacion: e.habitacion.numero });
      await this.auditoria.registrar(tx, { accion: 'estancia.cargo_anulado', tabla: 'estancia_cargo', registroId: c.id, antes: { descripcion: c.descripcion, total: c.total } });
    });
    return this.detalle(actor.sucursalId, e.id);
  }

  /**
   * Check-out con cobro (S-07 §4): cierra todas las habitaciones de la misma reserva juntas, emite el comprobante
   * (BOLETA, FACTURA o INTERNO) con el detalle, registra los pagos en la caja abierta, deja las habitaciones en
   * LIMPIEZA y la reserva FINALIZADA. Todo o nada.
   */
  async checkout(actor: UsuarioSesion, id: number, d: Checkout) {
    return this.cobrar(actor, id, d, true);
  }

  /**
   * Cobra lo pendiente sin cerrar la estadía (operación real: el pago es adelantado). Emite el comprobante de lo que
   * falta —el hospedaje al ingresar, después una extensión o la salida tardía— y registra los pagos en la caja.
   */
  async cobrarPendiente(actor: UsuarioSesion, id: number, d: Checkout) {
    return this.cobrar(actor, id, d, false);
  }

  private async cobrar(actor: UsuarioSesion, id: number, d: Checkout, cerrar: boolean) {
    const e = await this.buscar(actor.sucursalId, id, true);
    const grupo = await this.grupo(e);
    const ahora = new Date();
    const cuenta = this.cuenta(grupo, ahora);
    if (!cuenta.pendientes.length) {
      if (!cerrar) throw new ConflictException('La cuenta está pagada: no hay nada por cobrar');
      return this.cerrarPagada(actor, grupo, cuenta, ahora);
    }
    if (!d.tipoComprobante) throw new BadRequestException(`Hay S/ ${cuenta.saldo} por cobrar: elige el comprobante y el pago`);
    const tipoComprobante = d.tipoComprobante;
    const metodos = await this.prisma.metodo_pago.findMany({ where: { activo: true } });
    if (d.descuento && !actor.permisos.includes('descuento.aplicar')) throw new ForbiddenException('Tu rol no tiene el permiso «descuento.aplicar»');
    const titularId = d.clienteId ?? Number(grupo[0].estancia_huesped.find((h) => h.es_titular)?.cliente_id ?? grupo[0].estancia_huesped[0].cliente_id);
    const cliente = await this.prisma.cliente.findFirst({ where: { id: titularId, empresa_id: actor.empresaId }, include: { tipo_documento: true } });
    if (!cliente) throw new BadRequestException('El cliente del comprobante no existe');
    // Exportación de hospedaje (no domiciliado): el alojamiento va sin IGV y el saldo baja en ese IGV
    let exportacion: { lineas: ReturnType<typeof lineasExportacion>; totales: ReturnType<typeof totalesExportacion>; tam: string; observacion: string } | null = null;
    if (d.exportacion) {
      try {
        // Reglamento de Comprobantes de Pago, art. 4 num. 1.1 inc. d): la exportación se sustenta con factura
        if (tipoComprobante !== 'FACTURA') throw new ReglaExportacionError('La exportación de servicios se emite en factura (al pasaporte o documento del país del huésped)');
        if (d.descuento) throw new ReglaExportacionError('A una exportación no se le aplica descuento global');
        const salida = hoyLima(cerrar ? ahora : new Date(Math.max(...grupo.map((g) => g.checkout_previsto.getTime()))));
        const v = validarExportacion({
          tipoDocSunat: cliente.tipo_documento.codigo_sunat, paisCodigo: cliente.pais_codigo, ingreso: d.exportacion,
          checkin: hoyLima(new Date(Math.min(...grupo.map((g) => g.checkin_at.getTime())))), salida, hoy: hoyLima(ahora),
        });
        const lineas = lineasExportacion(cuenta.pendientes);
        const totales = totalesExportacion(lineas);
        if (aCentimos(totales.total) < aCentimos(cuenta.adelanto)) throw new ReglaExportacionError('El adelanto cobrado supera el total sin IGV: emite con IGV o corrige el adelanto');
        exportacion = { lineas, totales, tam: v.tam, observacion: observacionExportacion(v.tam, d.exportacion.fechaIngreso, `${cliente.tipo_documento.abreviatura} ${cliente.numero_documento}`) };
      } catch (err) {
        traducir(err);
      }
    }
    const aCobrar = exportacion ? aCentimos(exportacion.totales.total) - aCentimos(cuenta.adelanto) : aCentimos(cuenta.saldo);
    let reparto: ReturnType<typeof repartirPagos>;
    let descuento: ReturnType<typeof calcularDescuento> | null = null;
    try {
      // El descuento global baja el total y el saldo; el adelanto ya cobrado no cambia (S-07 D6–D7)
      if (d.descuento) descuento = calcularDescuento(aCentimos(cuenta.porCobrar), aCentimos(cuenta.adelanto), d.descuento);
      reparto = repartirPagos(aCobrar - (descuento?.conIgv ?? 0), d.pagos.map((p) => {
        const m = metodos.find((x) => x.id === p.metodoPagoId);
        if (!m) throw new ReglaCobroError('Método de pago no válido');
        return { metodo: m.codigo, esEfectivo: m.es_efectivo, monto: p.monto, referencia: p.referencia ?? null };
      }));
    } catch (err) {
      traducir(err);
    }
    if (tipoComprobante === 'FACTURA' && cliente.tipo_documento.abreviatura !== 'RUC' && !exportacion) throw new BadRequestException('La factura requiere un cliente con RUC');
    const totales = exportacion?.totales ?? totalesComprobante(cuenta.pendientes, descuento ? { base: descuento.base, igv: descuento.igv } : undefined);
    if (tipoComprobante === 'BOLETA') {
      try {
        validarReceptorBoleta(aCentimos(totales.total), cliente.tipo_documento.codigo_sunat);
      } catch (err) {
        traducir(err);
      }
    }
    try {
      const comp = await this.prisma.$transaction(async (tx) => {
        const sesion = reparto.registrados.length ? await this.caja.exigirSesion(tx, actor.sucursalId) : await this.caja.sesionAbierta(tx, actor.sucursalId);
        const comprobante = await crearComprobante(tx, this.series, {
          sucursalId: actor.sucursalId, usuarioId: actor.sub, tipo: tipoComprobante, serieId: d.serieId, cliente, lineas: exportacion?.lineas ?? cuenta.pendientes, totales,
          exportacion: exportacion ? { observacion: exportacion.observacion } : null,
          descuentoMotivo: descuento?.motivo ?? null, estanciaId: grupo[0].id, reservaId: cuenta.reserva ? BigInt(cuenta.reserva.id) : null, cajaSesionId: sesion?.id ?? null, ahora,
        });
        // La TAM y el ingreso al país quedan en la estadía (sustento de la exportación y libro de huéspedes)
        if (exportacion) {
          await tx.estancia.updateMany({ where: { id: { in: grupo.map((g) => g.id) } }, data: { tam_numero: exportacion.tam, fecha_ingreso_pais: new Date(`${d.exportacion!.fechaIngreso}T00:00:00Z`) } });
        }
        // Los cargos quedan cobrados por este comprobante
        const cargos = cuenta.pendientes.filter((l) => l.cargoId).map((l) => BigInt(l.cargoId!));
        if (cargos.length) await tx.estancia_cargo.updateMany({ where: { id: { in: cargos } }, data: { comprobante_id: comprobante.id } });
        // Pagos: el adelanto de la reserva (ya entró a caja al reservar) y lo cobrado ahora
        if (aCentimos(cuenta.adelanto) > 0) {
          const mAdelanto = await tx.caja_movimiento.findFirst({ where: { reserva_id: BigInt(cuenta.reserva!.id) } });
          await tx.comprobante_pago.create({
            data: { comprobante_id: comprobante.id, metodo_pago_id: mAdelanto?.metodo_pago_id ?? metodos.find((m) => m.codigo === 'EFECTIVO')!.id, monto: new Prisma.Decimal(cuenta.adelanto), referencia: `Adelanto ${cuenta.reserva!.codigo}` },
          });
        }
        for (const p of reparto.registrados) {
          const m = metodos.find((x) => x.codigo === p.metodo)!;
          // El movimiento de caja apunta al pago del comprobante (fk_cm_cpago), no al comprobante
          const pago = await tx.comprobante_pago.create({ data: { comprobante_id: comprobante.id, metodo_pago_id: m.id, monto: new Prisma.Decimal(p.monto.toFixed(2)), referencia: p.referencia ?? null } });
          await this.caja.registrar(tx, {
            sesionId: sesion!.id, concepto: 'VENTA', metodoPagoId: m.id, monto: p.monto.toFixed(2), usuarioId: actor.sub,
            reservaId: cuenta.reserva ? BigInt(cuenta.reserva.id) : null, comprobantePagoId: pago.id, descripcion: `${comprobante.serie}-${String(comprobante.numero).padStart(8, '0')} · Hab. ${grupo.map((g) => g.habitacion.numero).join(', ')}`,
          });
        }
        if (cerrar) await this.finalizar(tx, actor, grupo, cuenta, ahora, `Check-out ${comprobante.serie}-${String(comprobante.numero).padStart(8, '0')}`);
        await this.auditoria.registrar(tx, {
          accion: cerrar ? 'estancia.checkout' : 'estancia.cobro',
          tabla: 'comprobante',
          registroId: comprobante.id,
          despues: { comprobante: `${comprobante.serie}-${comprobante.numero}`, total: totales.total, exportacion: exportacion ? { tam: exportacion.tam, sinIgv: exportacion.totales.exportacion } : null, descuento: descuento ? { conIgv: aSoles(descuento.conIgv), motivo: descuento.motivo } : null, habitaciones: grupo.map((g) => g.habitacion.numero), pagos: reparto.registrados, vuelto: aSoles(reparto.vuelto) },
        });
        return comprobante;
      });
      await this.avisos.avisar(actor.sucursalId, 'estado');
      return {
        cerrada: cerrar,
        comprobanteId: Number(comp.id),
        comprobante: `${comp.serie}-${String(comp.numero).padStart(8, '0')}`,
        total: totales.total,
        descuento: descuento ? aSoles(descuento.conIgv) : '0.00',
        vuelto: aSoles(reparto.vuelto),
      };
    } catch (err) {
      traducir(err);
    }
  }

  /** Suma turnos a una estadía en curso, al mismo precio pactado, si la habitación sigue libre (RF-RES-13). */
  async extender(actor: UsuarioSesion, id: number, turnos: number) {
    try {
      validarExtension(turnos);
    } catch (err) {
      traducir(err);
    }
    const e = await this.buscar(actor.sucursalId, id, true);
    const op = await this.operacion.obtener(actor.sucursalId);
    try {
      await this.prisma.$transaction(async (tx) => {
        await bloquearHabitaciones(tx, [e.habitacion_id]);
        const actual = await tx.estancia.findUniqueOrThrow({ where: { id: e.id } });
        if (actual.estado !== 'ACTIVA') throw new ConflictException('La estadía ya terminó');
        const nueva = salidaExtendida(actual.checkout_previsto, e.turno.duracion_horas, turnos);
        // La extensión por horas tampoco pasa la hora máxima de la franja en que entró (operación real)
        const f = e.turno.duracion_horas === 24 ? null : franjaDe(actual.checkin_at, op.franjas, e.turno.duracion_horas);
        if (f && nueva.getTime() > salidaMaxima(actual.checkin_at, f).getTime() + MARGEN_MINUTO_MS) {
          const max = salidaMaxima(actual.checkin_at, f);
          const caben = Math.floor((max.getTime() + MARGEN_MINUTO_MS - actual.checkout_previsto.getTime()) / (e.turno.duracion_horas * 3_600_000));
          throw new ReglaOperacionError(
            `Entró en la franja «${f.nombre}»: la salida máxima es a las ${horaLima(max)}. ` +
              (caben > 0 ? `Se puede extender hasta ${caben} ${caben === 1 ? 'turno' : 'turnos'}.` : 'Ya no se puede extender por horas.'),
          );
        }
        await exigirSinCruces(tx, [e.habitacion_id], actual.checkout_previsto, nueva, {
          estanciaId: e.id,
          ...(e.reserva_habitacion && { reservaId: e.reserva_habitacion.reserva.id }),
        });
        await tx.estancia.update({ where: { id: e.id }, data: { cantidad_turnos: actual.cantidad_turnos + turnos, checkout_previsto: nueva } });
        // La habitación de la reserva acompaña la nueva salida para que el calendario y los cruces la vean.
        if (actual.reserva_habitacion_id) await tx.reserva_habitacion.update({ where: { id: actual.reserva_habitacion_id }, data: { fecha_salida: nueva } });
        await this.auditoria.registrar(tx, {
          accion: 'estancia.extender',
          tabla: 'estancia',
          registroId: e.id,
          antes: { cantidad: actual.cantidad_turnos, salida: actual.checkout_previsto },
          despues: { cantidad: actual.cantidad_turnos + turnos, salida: nueva, turnosAgregados: turnos },
        });
      });
    } catch (err) {
      traducir(err);
    }
    await this.avisos.avisar(actor.sucursalId, 'estado');
    return this.detalle(actor.sucursalId, e.id);
  }

  /**
   * Traslada la estadía a otra habitación con su motivo (RF-RES-14). El precio pactado no cambia; la habitación
   * que se deja pasa a limpieza y la nueva a ocupada.
   */
  async trasladar(actor: UsuarioSesion, id: number, d: { habitacionId: number; motivo: string }) {
    const e = await this.buscar(actor.sucursalId, id, true);
    let motivo: string;
    try {
      motivo = normalizarMotivoTraslado(d.motivo);
    } catch (err) {
      traducir(err);
    }
    if (d.habitacionId === e.habitacion_id) throw new BadRequestException('Elige una habitación distinta');
    const destino = await this.prisma.habitacion.findFirst({
      where: { id: d.habitacionId, sucursal_id: actor.sucursalId, activo: true },
      include: { tipo_habitacion: true },
    });
    if (!destino) throw new BadRequestException('La habitación de destino no existe o está inactiva');
    const cap = destino.tipo_habitacion.capacidad_adultos + destino.tipo_habitacion.capacidad_ninos;
    if (e.estancia_huesped.length > cap) throw new BadRequestException(`La habitación ${destino.numero} admite como máximo ${cap} personas`);
    const ahora = new Date();
    try {
      await this.prisma.$transaction(async (tx) => {
        await bloquearHabitaciones(tx, [e.habitacion_id, destino.id]);
        const actual = await tx.habitacion.findUniqueOrThrow({ where: { id: destino.id }, include: { estado_habitacion: true } });
        if (!esEstado(actual.estado_habitacion.codigo)) throw new ReglaEstadiaError('Estado de habitación desconocido');
        validarTransicion(actual.estado_habitacion.codigo, 'OCUPADA');
        const fin = e.checkout_previsto > ahora ? e.checkout_previsto : new Date(ahora.getTime() + 60_000);
        await exigirSinCruces(tx, [destino.id], ahora, fin, {}, ahora);
        await tx.estancia.update({ where: { id: e.id }, data: { habitacion_id: destino.id } });
        if (e.reserva_habitacion_id) await tx.reserva_habitacion.update({ where: { id: e.reserva_habitacion_id }, data: { habitacion_id: destino.id } });
        await tx.estancia_traslado.create({
          data: { estancia_id: e.id, habitacion_origen_id: e.habitacion_id, habitacion_destino_id: destino.id, motivo, usuario_id: actor.sub },
        });
        await this.cambiarEstadoHabitacion(tx, e.habitacion_id, 'LIMPIEZA', actor.sub, `Traslado a la ${destino.numero}: ${motivo}`);
        await this.cambiarEstadoHabitacion(tx, destino.id, 'OCUPADA', actor.sub, `Traslado desde la ${e.habitacion.numero}: ${motivo}`);
        await this.auditoria.registrar(tx, {
          accion: 'estancia.traslado',
          tabla: 'estancia',
          registroId: e.id,
          antes: { habitacion: e.habitacion.numero },
          despues: { habitacion: destino.numero, motivo },
        });
      });
    } catch (err) {
      traducir(err);
    }
    await this.avisos.avisar(actor.sucursalId, 'estado');
    return this.detalle(actor.sucursalId, e.id);
  }

  /** Libro de registro de huéspedes por fecha de ingreso (RF-RES-11), desde la vista `vw_libro_huespedes`. */
  async libro(sucursalId: number, desde: string, hasta: string) {
    if (!esFecha(desde) || !esFecha(hasta)) throw new BadRequestException('Fecha no válida; usa AAAA-MM-DD');
    if (hasta < desde) throw new BadRequestException('La fecha final es anterior a la inicial');
    if (sumarDias(desde, 31) <= hasta) throw new BadRequestException('El rango admite hasta 31 días');
    const filas = await this.prisma.$queryRaw<
      Array<{
        estancia_id: bigint;
        fecha_entrada: Date;
        fecha_salida: Date | null;
        habitacion: string;
        huesped: string;
        tipo_doc: string;
        numero_documento: string;
        nacionalidad: string;
        fecha_nacimiento: Date | null;
        sexo: string | null;
        procedencia: string | null;
        destino: string | null;
        motivo_viaje: string | null;
        es_titular: number | boolean;
      }>
    >`SELECT * FROM vw_libro_huespedes
       WHERE sucursal_id = ${sucursalId} AND fecha_entrada >= ${inicioDiaLima(desde)} AND fecha_entrada < ${inicioDiaLima(sumarDias(hasta, 1))}
       ORDER BY fecha_entrada, estancia_id, es_titular DESC`;
    return filas.map((f) => ({
      estanciaId: Number(f.estancia_id),
      entrada: f.fecha_entrada,
      salida: f.fecha_salida,
      habitacion: f.habitacion,
      huesped: f.huesped,
      documento: `${f.tipo_doc} ${f.numero_documento}`,
      nacionalidad: f.nacionalidad,
      fechaNacimiento: f.fecha_nacimiento ? f.fecha_nacimiento.toISOString().slice(0, 10) : null,
      sexo: f.sexo,
      procedencia: f.procedencia,
      destino: f.destino,
      motivoViaje: f.motivo_viaje,
      titular: Boolean(Number(f.es_titular)),
    }));
  }

  // ── Internos ──────────────────────────────────────────────────

  /** Una empresa (RUC 20) puede reservar y recibir la factura, pero no alojarse. */
  private exigirPersonas(clientes: Array<{ numero_documento: string; razon_social: string | null; nombre_completo: string | null; tipo_documento: { abreviatura: string } }>) {
    const empresa = clientes.find((x) => x.tipo_documento.abreviatura === 'RUC' && x.numero_documento.startsWith('20'));
    if (empresa) throw new BadRequestException(`${empresa.razon_social ?? empresa.nombre_completo} es una empresa: registra a la persona que se aloja`);
  }

  // ── Correcciones (pendientes de gerencia del 29/11) ─────────────

  /**
   * Anular un check-in: el huésped no se queda (no le gustó la habitación). Solo en los primeros
   * MINUTOS_PARA_ANULAR, sin consumos; quien no tiene el permiso necesita la clave de un supervisor que lo tenga.
   * Devuelve lo pagado desde la caja abierta (por el mismo método) y anula los comprobantes (aún no enviados a SUNAT).
   */
  async anular(actor: UsuarioSesion, id: number, d: { motivo: string; autorizacion?: { usuario: string; clave: string } | null }) {
    const motivo = d.motivo.trim().replace(/\s+/g, ' ');
    if (motivo.length < 10) throw new BadRequestException('Explica el motivo (al menos 10 caracteres)');
    const e = await this.buscar(actor.sucursalId, id, true);
    const minutos = (Date.now() - e.checkin_at.getTime()) / 60_000;
    if (minutos > MINUTOS_PARA_ANULAR) throw new ConflictException(`Pasaron más de ${MINUTOS_PARA_ANULAR} minutos del check-in: ya no se anula, se hace el check-out`);
    if (e.estancia_cargo.length) throw new ConflictException('La estadía tiene consumos cargados: anúlalos antes de anular el check-in');
    const autorizador = await this.autorizador(actor, 'estancia.anular', d.autorizacion);

    // Lo cobrado de esta estadía; un pago que incluye otras habitaciones no se puede deshacer desde aquí
    const ids = [...new Set(e.comprobante_detalle.map((x) => x.comprobante.id))];
    const comprobantes = await this.prisma.comprobante.findMany({
      where: { id: { in: ids } },
      include: { comprobante_detalle: { select: { estancia_id: true } }, comprobante_pago: { include: { metodo_pago: { select: { codigo: true, descripcion: true } } } } },
    });
    if (comprobantes.some((c) => c.comprobante_detalle.some((x) => x.estancia_id !== null && x.estancia_id !== e.id))) {
      throw new ConflictException('El pago incluye otras habitaciones de la reserva: anula desde la caja o haz el check-out');
    }
    const numero = (c: (typeof comprobantes)[number]) => `${c.serie}-${String(c.numero).padStart(8, '0')}`;
    let devuelto = 0;
    await this.prisma.$transaction(async (tx) => {
      if (comprobantes.length) {
        const sesion = await this.caja.exigirSesion(tx, actor.sucursalId);
        for (const c of comprobantes) {
          for (const p of c.comprobante_pago) {
            // Lo cobrado por la OTA no pasó por la caja del hotel: no se devuelve aquí
            if (p.metodo_pago.codigo === 'OTA') continue;
            await this.caja.registrar(tx, {
              sesionId: sesion.id, concepto: 'DEVOLUCION', metodoPagoId: p.metodo_pago_id, monto: p.monto, usuarioId: actor.sub,
              descripcion: `Devolución ${numero(c)} · check-in anulado hab. ${e.habitacion.numero}`,
            });
            devuelto += Math.round(Number(p.monto) * 100);
          }
          await tx.comprobante.update({ where: { id: c.id }, data: { estado_sunat: 'ANULADO' } });
        }
      }
      await tx.estancia.update({ where: { id: e.id }, data: { estado: 'ANULADA', checkout_at: new Date(), usuario_checkout_id: actor.sub } });
      await this.cambiarEstadoHabitacion(tx, e.habitacion_id, 'LIMPIEZA', actor.sub, `Check-in anulado: ${motivo}`);
      const reserva = e.reserva_habitacion?.reserva;
      if (reserva) {
        const quedan = await tx.estancia.count({ where: { estado: 'ACTIVA', reserva_habitacion: { reserva_id: reserva.id }, NOT: { id: e.id } } });
        if (!quedan) await tx.reserva.update({ where: { id: reserva.id }, data: { estado: 'CANCELADA', motivo_cancelacion: `Check-in anulado: ${motivo}`.slice(0, 250), usuario_cancelacion_id: actor.sub, cancelada_at: new Date() } });
      }
      await this.auditoria.registrar(tx, {
        accion: 'estancia.anular', tabla: 'estancia', registroId: e.id,
        despues: { motivo, autorizadoPor: autorizador.username, habitacion: e.habitacion.numero, minutos: Math.round(minutos), comprobantes: comprobantes.map(numero), devuelto: (devuelto / 100).toFixed(2) },
      });
    });
    await this.avisos.avisar(actor.sucursalId, 'estado');
    return { anulada: true, autorizadoPor: autorizador.nombre, comprobantes: comprobantes.map(numero), devuelto: (devuelto / 100).toFixed(2) };
  }

  /**
   * Reabrir un check-out para corregirlo (incidente: se cerró por error, faltó cobrar un daño o un consumo). Solo con
   * permiso, dentro de las 24 h y si la habitación no se volvió a ocupar. La estadía vuelve a estar en curso con una
   * ventana de 2 h sin recargo por salida tardía; al volver a hacer el check-out se cobra solo lo pendiente.
   */
  async reabrir(actor: UsuarioSesion, id: number, motivoCrudo: string) {
    const motivo = motivoCrudo.trim().replace(/\s+/g, ' ');
    if (motivo.length < 10) throw new BadRequestException('Explica el incidente (al menos 10 caracteres)');
    const e = await this.buscar(actor.sucursalId, id);
    if (e.estado !== 'FINALIZADA' || !e.checkout_at) throw new ConflictException('Solo se reabre una estadía con check-out');
    if (Date.now() - e.checkout_at.getTime() > 24 * 3_600_000) throw new ConflictException('Pasaron más de 24 horas del check-out: ya no se reabre');
    const ahora = new Date();
    await this.prisma.$transaction(async (tx) => {
      await bloquearHabitaciones(tx, [e.habitacion_id]);
      const ocupada = await tx.estancia.findFirst({ where: { habitacion_id: e.habitacion_id, estado: 'ACTIVA' } });
      if (ocupada) throw new ConflictException(`La habitación ${e.habitacion.numero} ya tiene otra estadía en curso`);
      const hab = await tx.habitacion.findUniqueOrThrow({ where: { id: e.habitacion_id }, include: { estado_habitacion: true } });
      if (!['LIMPIEZA', 'DESOCUPADA'].includes(hab.estado_habitacion.codigo)) throw new ConflictException(`La habitación está ${hab.estado_habitacion.descripcion.toLowerCase()}: no se puede reabrir`);
      const ventana = new Date(ahora.getTime() + 2 * 3_600_000);
      await tx.estancia.update({
        where: { id: e.id },
        data: { estado: 'ACTIVA', checkout_at: null, usuario_checkout_id: null, checkout_previsto: e.checkout_previsto > ventana ? e.checkout_previsto : ventana },
      });
      await this.cambiarEstadoHabitacion(tx, e.habitacion_id, 'OCUPADA', actor.sub, `Check-out reabierto: ${motivo}`);
      const reserva = e.reserva_habitacion?.reserva;
      if (reserva) await tx.reserva.updateMany({ where: { id: reserva.id, estado: 'FINALIZADA' }, data: { estado: 'EN_CURSO' } });
      await this.auditoria.registrar(tx, { accion: 'estancia.reabrir', tabla: 'estancia', registroId: e.id, antes: { estado: 'FINALIZADA', checkout: e.checkout_at }, despues: { estado: 'ACTIVA', motivo } });
    });
    await this.avisos.avisar(actor.sucursalId, 'estado');
    return this.vista(await this.buscar(actor.sucursalId, id));
  }

  /** Último check-out de la habitación en las últimas 24 h (para corregirlo desde el tablero). */
  async ultimaFinalizada(sucursalId: number, habitacionId: number) {
    const e = await this.prisma.estancia.findFirst({
      where: { sucursal_id: sucursalId, habitacion_id: habitacionId, estado: 'FINALIZADA', checkout_at: { gte: new Date(Date.now() - 24 * 3_600_000) } },
      orderBy: { checkout_at: 'desc' },
      include: INCLUIR,
    });
    return e ? { ...this.vista(e), checkout: e.checkout_at } : null;
  }

  /**
   * Quién autoriza: el mismo usuario si tiene el permiso; si no, un supervisor activo de la empresa con el permiso y
   * su contraseña (se verifica como en el ingreso, sin abrir sesión).
   */
  private async autorizador(actor: UsuarioSesion, permiso: string, cred?: { usuario: string; clave: string } | null) {
    if (actor.permisos.includes(permiso)) {
      const u = await this.prisma.usuario.findUniqueOrThrow({ where: { id: actor.sub } });
      return { username: u.username, nombre: `${u.nombres} ${u.apellidos}` };
    }
    if (!cred?.usuario || !cred.clave) throw new ForbiddenException({ message: 'Necesitas la autorización de un supervisor: su usuario y contraseña', codigo: 'REQUIERE_AUTORIZACION' });
    const u = await this.prisma.usuario.findFirst({
      where: { username: cred.usuario.trim(), empresa_id: actor.empresaId, activo: true },
      include: { rol: { include: { rol_permiso: { include: { permiso: { select: { codigo: true } } } } } } },
    });
    const valida = u ? await argon2.verify(u.password_hash, cred.clave) : false;
    if (!u || !valida || u.id === actor.sub) throw new ForbiddenException({ message: 'La autorización no es válida: revisa el usuario y la contraseña del supervisor', codigo: 'AUTORIZACION_INVALIDA' });
    if (!u.rol.rol_permiso.some((rp) => rp.permiso.codigo === permiso)) throw new ForbiddenException({ message: `${u.nombres} no tiene permiso para autorizar esto`, codigo: 'AUTORIZACION_INVALIDA' });
    return { username: u.username, nombre: `${u.nombres} ${u.apellidos}` };
  }

  private async buscar(sucursalId: number, id: bigint | number, soloActiva = false): Promise<FilaEstancia> {
    const e = await this.prisma.estancia.findFirst({ where: { id: BigInt(id), sucursal_id: sucursalId }, include: INCLUIR });
    if (!e) throw new NotFoundException('La estadía no existe en tu sucursal');
    if (soloActiva && e.estado !== 'ACTIVA') throw new ConflictException('La estadía ya terminó');
    return e;
  }

  /** Estancias que se cobran juntas: las activas de la misma reserva (una familia en dos habitaciones). */
  private async grupo(e: FilaEstancia): Promise<FilaEstancia[]> {
    const reservaId = e.reserva_habitacion?.reserva.id;
    if (!reservaId || e.estado !== 'ACTIVA') return [e];
    const otras = await this.prisma.estancia.findMany({ where: { estado: 'ACTIVA', reserva_habitacion: { reserva_id: reservaId }, NOT: { id: e.id } }, include: INCLUIR, orderBy: { id: 'asc' } });
    return [e, ...otras];
  }

  /**
   * Salida prevista de un ingreso ahora (operación real): la noche o turno completo sale a la hora de la noche
   * (09:00) y por horas no pasa la hora máxima de la franja del check-in. Sin configuración, la regla de siempre.
   */
  private salidaDe(ahora: Date, horas: number, cantidad: number, op: Awaited<ReturnType<OperacionService['obtener']>>): Date {
    if (horas === 24) return op.horaSalidaNoche ? salidaNoche(ahora, op.horaSalidaNoche, cantidad) : rangoPorNoches(hoyLima(ahora), cantidad).salida;
    rangoPorHoras(hoyLima(ahora), '00:00', horas, cantidad); // valida la cantidad de turnos
    return salidaPorHoras(ahora, horas, cantidad, op.franjas).salida;
  }

  /** Cierra las estadías del grupo: turnos consumidos, habitación a limpieza y reserva finalizada. */
  private async finalizar(tx: Tx, actor: UsuarioSesion, grupo: FilaEstancia[], cuenta: ReturnType<EstanciasService['cuenta']>, ahora: Date, motivo: string) {
    for (const g of grupo) {
      // Se guardan los turnos consumidos: los contratados más los de una salida tardía (RF-RES-12).
      const extra = turnosAdicionales(g.checkout_previsto, ahora, g.turno.duracion_horas);
      await tx.estancia.update({ where: { id: g.id }, data: { estado: 'FINALIZADA', checkout_at: ahora, usuario_checkout_id: actor.sub, cantidad_turnos: g.cantidad_turnos + extra } });
      await this.cambiarEstadoHabitacion(tx, g.habitacion_id, 'LIMPIEZA', actor.sub, motivo);
    }
    if (cuenta.reserva) await tx.reserva.update({ where: { id: BigInt(cuenta.reserva.id) }, data: { estado: 'FINALIZADA' } });
  }

  /** Check-out de una cuenta ya pagada al ingreso: no hay comprobante nuevo, solo se libera la habitación. */
  private async cerrarPagada(actor: UsuarioSesion, grupo: FilaEstancia[], cuenta: ReturnType<EstanciasService['cuenta']>, ahora: Date) {
    await this.prisma.$transaction(async (tx) => {
      await this.finalizar(tx, actor, grupo, cuenta, ahora, `Check-out (pagado: ${cuenta.comprobantes.map((c) => c.numero).join(', ')})`);
      await this.auditoria.registrar(tx, {
        accion: 'estancia.checkout',
        tabla: 'estancia',
        registroId: grupo[0].id,
        despues: { habitaciones: grupo.map((g) => g.habitacion.numero), pagado: cuenta.cobrado, comprobantes: cuenta.comprobantes.map((c) => c.numero) },
      });
    });
    await this.avisos.avisar(actor.sucursalId, 'estado');
    return { cerrada: true, comprobanteId: null, comprobante: null, total: '0.00', descuento: '0.00', vuelto: '0.00' };
  }

  /**
   * Cuenta de la estadía. Una estadía en curso que pasó su salida prevista más la tolerancia suma los turnos
   * consumidos (RF-RES-12), con el mismo precio pactado.
   */
  private cuenta(grupo: FilaEstancia[], ahora: Date = new Date()) {
    const lineas: LineaCuenta[] = [];
    const pendientes: LineaCuenta[] = [];
    const comprobantes = new Map<string, { id: number; numero: string; total: string; reservaId: bigint | null }>();
    for (const g of grupo) {
      const horas = g.turno.duracion_horas;
      const extra = g.estado === 'ACTIVA' ? turnosAdicionales(g.checkout_previsto, ahora, horas) : 0;
      const n = g.cantidad_turnos + extra;
      const unidad = (k: number) => (horas === 24 ? `${k} ${k === 1 ? 'noche' : 'noches'}` : `${k} × turno de ${horas} h`);
      const base = `Hospedaje hab. ${g.habitacion.numero} (${g.habitacion.tipo_habitacion.nombre})`;
      const hospedaje = (k: number, desc: string): LineaCuenta => ({
        tipo: 'HOSPEDAJE', descripcion: desc, cantidad: k, precioUnitario: g.precio_unitario.toFixed(2), total: g.precio_unitario.mul(k).toFixed(2), estanciaId: String(g.id),
      });
      lineas.push(hospedaje(n, `${base} · ${unidad(n)}` + (extra ? ` (incluye ${extra} por salida tardía)` : '')));
      for (const d of g.comprobante_detalle) {
        comprobantes.set(String(d.comprobante.id), {
          id: Number(d.comprobante.id), numero: `${d.comprobante.serie}-${String(d.comprobante.numero).padStart(8, '0')}`, total: d.comprobante.total.toFixed(2), reservaId: d.comprobante.reserva_id,
        });
      }
      // Turnos ya cobrados (al ingreso o en un cobro anterior): solo se cobra la diferencia
      const cobrados = g.comprobante_detalle.filter((d) => d.unidad_medida.codigo_sunat === 'ZZ').reduce((a, d) => a + Number(d.cantidad), 0);
      if (n > cobrados) {
        const k = n - cobrados;
        const motivo = cobrados === 0 ? (extra ? ` (incluye ${extra} por salida tardía)` : '') : extra && k <= extra ? ' · salida tardía' : ' · extensión';
        pendientes.push(hospedaje(k, `${base} · ${unidad(k)}${motivo}`));
      }
      for (const c of g.estancia_cargo) {
        const linea: LineaCuenta = {
          tipo: 'CARGO',
          descripcion: `${c.descripcion}${grupo.length > 1 ? ` (hab. ${g.habitacion.numero})` : ''}`,
          cantidad: Number(c.cantidad),
          precioUnitario: c.precio_unitario.toFixed(2),
          total: c.cantidad.mul(c.precio_unitario).toDecimalPlaces(2).toFixed(2),
          cargoId: String(c.id),
          estanciaId: String(g.id),
          productoId: c.producto_id,
        };
        lineas.push(linea);
        if (!c.comprobante_id) pendientes.push(linea);
      }
    }
    const suma = (ls: LineaCuenta[]) => ls.reduce((s, l) => s + aCentimos(l.total), 0);
    const total = suma(lineas);
    const porCobrar = suma(pendientes);
    const reserva = grupo[0].reserva_habitacion?.reserva ?? null;
    // El adelanto de la reserva se aplica una vez: en el primer comprobante de la reserva
    const adelantoUsado = reserva ? [...comprobantes.values()].some((c) => c.reservaId === reserva.id) : false;
    const adelanto = reserva && !adelantoUsado ? Math.min(aCentimos(reserva.monto_adelanto.toFixed(2)), porCobrar) : 0;
    const cobrado = [...comprobantes.values()].reduce((s, c) => s + aCentimos(c.total), 0);
    const hospedaje = lineas.filter((l) => l.tipo === 'HOSPEDAJE').reduce((s, l) => s + aCentimos(l.total), 0);
    const porcentaje = reserva ? reserva.comision_porcentaje.toFixed(2) : grupo[0].comision_porcentaje.toFixed(2);
    return {
      lineas,
      pendientes,
      total: aSoles(total),
      porCobrar: aSoles(porCobrar),
      cobrado: aSoles(cobrado),
      comprobantes: [...comprobantes.values()].map(({ id, numero, total }) => ({ id, numero, total })),
      adelanto: aSoles(adelanto),
      saldo: aSoles(porCobrar - adelanto),
      comision: { porcentaje, monto: aSoles(comision(hospedaje, porcentaje)) },
      reserva: reserva ? { id: Number(reserva.id), codigo: reserva.codigo } : null,
    };
  }

  private vista(e: FilaEstancia) {
    return {
      id: Number(e.id),
      estado: e.estado,
      habitacion: { id: e.habitacion.id, numero: e.habitacion.numero, tipo: e.habitacion.tipo_habitacion.nombre, capacidad: e.habitacion.tipo_habitacion.capacidad_adultos + e.habitacion.tipo_habitacion.capacidad_ninos },
      checkin: e.checkin_at,
      salidaPrevista: e.checkout_previsto,
      checkout: e.checkout_at,
      turno: e.turno.nombre,
      horasTurno: e.turno.duracion_horas,
      cantidad: e.cantidad_turnos,
      precio: e.precio_unitario.toFixed(2),
      canal: e.canal_venta.nombre,
      procedencia: e.procedencia,
      destino: e.destino,
      motivoViaje: e.motivo_viaje,
      placa: e.placa_vehiculo,
      reserva: e.reserva_habitacion?.reserva.codigo ?? null,
      huespedes: e.estancia_huesped.map((h) => ({ id: Number(h.cliente_id), titular: h.es_titular, nombre: nombreCliente(h.cliente), documento: `${h.cliente.tipo_documento.abreviatura} ${h.cliente.numero_documento}` })),
      cargos: e.estancia_cargo.map((c) => ({ id: Number(c.id), descripcion: c.descripcion, cantidad: Number(c.cantidad), precio: c.precio_unitario.toFixed(2), total: c.cantidad.mul(c.precio_unitario).toDecimalPlaces(2).toFixed(2), fecha: c.created_at })),
    };
  }

  private async cambiarEstadoHabitacion(tx: Tx, habitacionId: number, codigo: string, usuarioId: number, motivo: string) {
    const estado = await tx.estado_habitacion.findUniqueOrThrow({ where: { codigo } });
    await tx.$executeRaw`SET @app_usuario_id = ${usuarioId}, @app_motivo = ${motivo}`;
    await tx.habitacion.update({ where: { id: habitacionId }, data: { estado_habitacion_id: estado.id } });
  }
}
