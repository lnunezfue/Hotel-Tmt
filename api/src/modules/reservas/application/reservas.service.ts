import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { UsuarioSesion } from '../../../common/usuario-actual.decorator';
import { PrismaService } from '../../../prisma/prisma.service';
import { AuditoriaService } from '../../auditoria/application/auditoria.service';
import { AvisosTablero } from '../../hospedaje/application/avisos-tablero.service';
import { ConfiguracionService } from '../../hospedaje/application/configuracion.service';
import { CajaService } from '../../caja/application/caja.service';
import { OperacionService } from '../../hospedaje/application/operacion.service';
import { Operacion, ReglaOperacionError, salidaNoche, salidaPorHoras } from '../../hospedaje/domain/operacion';
import { sumarDias } from '../../hospedaje/domain/tarifa';
import { validarTransicion, esEstado, TransicionInvalidaError } from '../../hospedaje/domain/estado-habitacion';
import { bloquearHabitaciones, exigirNoAlojados, exigirSinCruces } from '../../hospedaje/application/cruces';
import { normalizarLibro, ReglaEstadiaError } from '../../estancias/domain/estadia';
import {
  AccionReserva,
  aplicarAccion,
  codigoReserva,
  ESTADOS_QUE_OCUPAN,
  EstadoReserva,
  fechaLima,
  instanteLima,
  rangoPorHoras,
  rangoPorNoches,
  ReglaReservaError,
  validarHuespedes,
} from '../domain/reserva';

export interface NuevaReserva {
  clienteId: number;
  canalId: number;
  turnoId: number;
  /** Una habitación (compatibilidad con S-06) o varias en `habitaciones`. */
  habitacionId?: number;
  habitaciones?: Array<{ habitacionId: number; adultos: number; ninos: number }>;
  llegada: string;
  /** Noches (turno de 24 h) o turnos por horas (cualquier otra duración). */
  cantidad: number;
  /** Solo para turnos por horas: HH:MM. */
  hora?: string;
  adultos: number;
  ninos: number;
  adelanto?: number;
  /** Método con el que se pagó el adelanto (entra a la caja abierta). */
  metodoPagoId?: number;
  confirmar?: boolean;
  codigoExterno?: string | null;
  observaciones?: string | null;
}

type Tx = Prisma.TransactionClient;

/** El trigger de solape de la base responde SQLSTATE 45000: se traduce a 409 con su mismo mensaje. */
function traducir(e: unknown): never {
  if (e instanceof ReglaReservaError || e instanceof ReglaEstadiaError || e instanceof ReglaOperacionError) throw new BadRequestException(e.message);
  if (e instanceof TransicionInvalidaError) throw new ConflictException(`La habitación no está lista: ${e.message}`);
  const texto = e instanceof Error ? e.message : '';
  const m = /(La habitación ya está reservada[^"'\n]*|La habitación está ocupada[^"'\n]*)/.exec(texto);
  if (m) throw new ConflictException(m[1].trim());
  throw e;
}

const SELECCION = {
  id: true,
  codigo: true,
  estado: true,
  fecha_entrada: true,
  fecha_salida: true,
  adultos: true,
  ninos: true,
  monto_total: true,
  monto_adelanto: true,
  observaciones: true,
  codigo_externo: true,
  motivo_cancelacion: true,
  cancelada_at: true,
  usuario_cancelacion: { select: { username: true } },
  comision_porcentaje: true,
  created_at: true,
  canal_venta: { select: { id: true, nombre: true, es_ota: true } },
  cliente: { select: { id: true, numero_documento: true, nombre_completo: true, razon_social: true, telefono: true, pais_codigo: true, tipo_documento: { select: { abreviatura: true } } } },
  reserva_habitacion: {
    where: { estado: 'ACTIVA' as const },
    select: {
      id: true,
      cantidad_turnos: true,
      precio_unitario: true,
      turno: { select: { id: true, nombre: true, duracion_horas: true } },
      habitacion: { select: { id: true, numero: true, tipo_habitacion: { select: { nombre: true } } } },
    },
  },
} satisfies Prisma.reservaSelect;

type FilaReserva = Prisma.reservaGetPayload<{ select: typeof SELECCION }>;

/** Reservas de la sucursal del token (spec S-06 §5): disponibilidad, alta con precio vigente, estados y check-in. */
@Injectable()
export class ReservasService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditoria: AuditoriaService,
    private readonly avisos: AvisosTablero,
    private readonly config: ConfiguracionService,
    private readonly caja: CajaService,
    private readonly operacion: OperacionService,
  ) {}

  /**
   * Rango de la reserva con la operación de la sucursal: la noche sale a la hora de la noche (09:00) y por horas no
   * pasa la hora máxima de la franja de llegada. Sin configuración, la regla de siempre (14:00 a 12:00).
   */
  private rango(horasTurno: number, llegada: string, hora: string | undefined, cantidad: number, op: Operacion): { entrada: Date; salida: Date } {
    if (horasTurno === 24) {
      if (!op.horaSalidaNoche) return rangoPorNoches(llegada, cantidad);
      const entrada = rangoPorHoras(llegada, hora ?? '14:00', 1, 1).entrada;
      return { entrada, salida: salidaNoche(entrada, op.horaSalidaNoche, cantidad) };
    }
    const r = rangoPorHoras(llegada, hora ?? '', horasTurno, cantidad);
    salidaPorHoras(r.entrada, horasTurno, cantidad, op.franjas);
    return r;
  }

  /** Reservas que se cruzan con [desde, hasta] (fechas de Lima), para el calendario. */
  async listar(sucursalId: number, desde: string, hasta: string) {
    const inicio = instanteLima(desde, 0);
    const fin = instanteLima(sumarDias(hasta, 1), 0);
    const filas = await this.prisma.reserva.findMany({
      where: { sucursal_id: sucursalId, fecha_entrada: { lt: fin }, fecha_salida: { gt: inicio }, estado: { notIn: ['CANCELADA'] } },
      orderBy: { fecha_entrada: 'asc' },
      select: SELECCION,
    });
    return filas.map((f) => this.vista(f));
  }

  async detalle(sucursalId: number, id: number) {
    const f = await this.prisma.reserva.findFirst({ where: { id, sucursal_id: sucursalId }, select: SELECCION });
    if (!f) throw new NotFoundException('La reserva no existe en tu sucursal');
    return this.vista(f);
  }

  /**
   * Qué habitaciones están libres en el rango pedido. Ocupan: reservas abiertas y estancias activas que se
   * cruzan. Una habitación en mantenimiento se informa pero no se bloquea (puede estar lista para la fecha).
   */
  async disponibilidad(sucursalId: number, q: { llegada: string; cantidad: number; turnoId: number; hora?: string }) {
    const turno = await this.prisma.turno.findUnique({ where: { id: q.turnoId } });
    if (!turno) throw new BadRequestException('Turno no válido');
    const op = await this.operacion.obtener(sucursalId);
    let rango: { entrada: Date; salida: Date };
    try {
      rango = this.rango(turno.duracion_horas, q.llegada, q.hora ?? '14:00', q.cantidad, op);
    } catch (e) {
      traducir(e);
    }
    const [habs, reservas, estancias] = await Promise.all([
      this.prisma.habitacion.findMany({
        where: { sucursal_id: sucursalId, activo: true, piso: { activo: true } },
        select: { id: true, numero: true, estado_habitacion: { select: { codigo: true } }, tipo_habitacion: { select: { id: true, nombre: true, capacidad_adultos: true, capacidad_ninos: true } } },
        orderBy: { numero: 'asc' },
      }),
      this.prisma.reserva_habitacion.findMany({
        where: { estado: 'ACTIVA', fecha_entrada: { lt: rango.salida }, fecha_salida: { gt: rango.entrada }, reserva: { sucursal_id: sucursalId, estado: { in: ESTADOS_QUE_OCUPAN } } },
        select: { habitacion_id: true, reserva: { select: { codigo: true, cliente: { select: { nombre_completo: true, razon_social: true } } } } },
      }),
      this.prisma.estancia.findMany({
        where: { sucursal_id: sucursalId, estado: 'ACTIVA', checkin_at: { lt: rango.salida }, checkout_previsto: { gt: rango.entrada } },
        select: { habitacion_id: true },
      }),
    ]);
    return {
      entrada: rango.entrada,
      salida: rango.salida,
      habitaciones: habs.map((h) => {
        const r = reservas.find((x) => x.habitacion_id === h.id);
        const ocupada = estancias.some((e) => e.habitacion_id === h.id);
        return {
          id: h.id,
          numero: h.numero,
          tipo: { id: h.tipo_habitacion.id, nombre: h.tipo_habitacion.nombre, adultos: h.tipo_habitacion.capacidad_adultos, ninos: h.tipo_habitacion.capacidad_ninos },
          libre: !r && !ocupada,
          motivo: r ? `Reservada (${r.reserva.codigo} · ${r.reserva.cliente.nombre_completo ?? r.reserva.cliente.razon_social})` : ocupada ? 'Ocupada en esas fechas' : null,
          aviso: h.estado_habitacion.codigo === 'MANTENIMIENTO' ? 'En mantenimiento ahora' : h.estado_habitacion.codigo === 'LIMPIEZA' ? 'En limpieza ahora: márcala lista antes del check-in' : null,
        };
      }),
    };
  }

  async crear(actor: UsuarioSesion, d: NuevaReserva) {
    const c = { empresaId: actor.empresaId, sucursalId: actor.sucursalId };
    const pedidas = d.habitaciones?.length ? d.habitaciones : d.habitacionId ? [{ habitacionId: d.habitacionId, adultos: d.adultos, ninos: d.ninos }] : [];
    if (!pedidas.length) throw new BadRequestException('Elige al menos una habitación');
    if (new Set(pedidas.map((p) => p.habitacionId)).size !== pedidas.length) throw new BadRequestException('Hay habitaciones repetidas');
    const [habs, turno, cliente, canal] = await Promise.all([
      this.prisma.habitacion.findMany({ where: { id: { in: pedidas.map((p) => p.habitacionId) }, sucursal_id: c.sucursalId, activo: true }, include: { tipo_habitacion: true, estado_habitacion: true } }),
      this.prisma.turno.findFirst({ where: { id: d.turnoId, activo: true } }),
      this.prisma.cliente.findFirst({ where: { id: d.clienteId, empresa_id: c.empresaId, activo: true } }),
      this.prisma.canal_venta.findFirst({ where: { id: d.canalId, empresa_id: c.empresaId, activo: true } }),
    ]);
    if (habs.length !== pedidas.length) throw new BadRequestException('Hay habitaciones que no existen o están inactivas en tu sucursal');
    if (!turno) throw new BadRequestException('Turno no válido');
    if (!cliente) throw new BadRequestException('El huésped no existe');
    if (!canal) throw new BadRequestException('Canal no válido');

    const op = await this.operacion.obtener(c.sucursalId);
    let rango: { entrada: Date; salida: Date };
    try {
      rango = this.rango(turno.duracion_horas, d.llegada, d.hora, d.cantidad, op);
      if (rango.salida <= new Date()) throw new ReglaReservaError('Las fechas de la reserva ya pasaron');
      for (const p of pedidas) {
        const h = habs.find((x) => x.id === p.habitacionId)!;
        try {
          validarHuespedes(p.adultos, p.ninos, { adultos: h.tipo_habitacion.capacidad_adultos, ninos: h.tipo_habitacion.capacidad_ninos });
        } catch (e) {
          throw new ReglaReservaError(pedidas.length > 1 ? `Habitación ${h.numero}: ${(e as Error).message.charAt(0).toLowerCase()}${(e as Error).message.slice(1)}` : (e as Error).message);
        }
      }
    } catch (e) {
      traducir(e);
    }
    // Precio pactado por habitación: la tarifa vigente el día de llegada para su tipo, el canal y el turno (S-04).
    const lineas: Array<{ hab: (typeof habs)[number]; tarifaId: number; precio: Prisma.Decimal }> = [];
    for (const p of pedidas) {
      const h = habs.find((x) => x.id === p.habitacionId)!;
      const t = await this.config.precioVigente(c, { tipoId: h.tipo_habitacion_id, canalId: d.canalId, turnoId: d.turnoId }, d.llegada);
      lineas.push({ hab: h, tarifaId: t.tarifaId, precio: new Prisma.Decimal(t.precio) });
    }
    const total = lineas.reduce((acc, l) => acc.add(l.precio.mul(d.cantidad)), new Prisma.Decimal(0));
    const adelanto = new Prisma.Decimal((d.adelanto ?? 0).toFixed(2));
    if (adelanto.lt(0) || adelanto.gt(total)) throw new BadRequestException('El adelanto no puede superar el total');
    if (adelanto.gt(0) && !d.metodoPagoId) throw new BadRequestException('Indica cómo pagó el adelanto');
    const pen = await this.prisma.moneda.findUniqueOrThrow({ where: { codigo_iso: 'PEN' } });
    const esHoy = fechaLima(rango.entrada) === fechaLima(new Date());

    try {
      const creada = await this.prisma.$transaction(async (tx) => {
        // El adelanto entra a la caja abierta; sin caja abierta no se registra dinero
        const sesion = adelanto.gt(0) ? await this.caja.exigirSesion(tx, c.sucursalId) : null;
        // El correlativo se calcula con la sucursal bloqueada: dos altas simultáneas no repiten código.
        await tx.$queryRaw`SELECT id FROM sucursal WHERE id = ${c.sucursalId} FOR UPDATE`;
        // Habitaciones bloqueadas: nadie más las toma mientras se revisa que no choquen con una estancia en curso.
        await bloquearHabitaciones(tx, lineas.map((l) => l.hab.id));
        await exigirSinCruces(tx, lineas.map((l) => l.hab.id), rango.entrada, rango.salida);
        const n = (await tx.reserva.count({ where: { sucursal_id: c.sucursalId } })) + 1;
        const estado: EstadoReserva = d.confirmar || adelanto.gt(0) ? 'CONFIRMADA' : 'PENDIENTE';
        const r = await tx.reserva.create({
          data: {
            sucursal_id: c.sucursalId, codigo: codigoReserva(n), cliente_id: d.clienteId, canal_venta_id: d.canalId, comision_porcentaje: canal.comision_porcentaje,
            codigo_externo: d.codigoExterno?.trim() || null, fecha_entrada: rango.entrada, fecha_salida: rango.salida,
            adultos: pedidas.reduce((a, p) => a + p.adultos, 0), ninos: pedidas.reduce((a, p) => a + p.ninos, 0), estado, moneda_id: pen.id,
            monto_total: total, monto_adelanto: adelanto, observaciones: d.observaciones?.trim() || null, usuario_id: actor.sub,
            reserva_habitacion: {
              create: lineas.map((l) => ({ habitacion_id: l.hab.id, tarifa_id: l.tarifaId, turno_id: turno.id, fecha_entrada: rango.entrada, fecha_salida: rango.salida, cantidad_turnos: d.cantidad, precio_unitario: l.precio })),
            },
          },
          select: SELECCION,
        });
        if (sesion) {
          await this.caja.registrar(tx, { sesionId: sesion.id, concepto: 'ADELANTO_RESERVA', metodoPagoId: d.metodoPagoId!, monto: adelanto, usuarioId: actor.sub, reservaId: r.id, descripcion: `Adelanto ${r.codigo} · ${cliente.nombre_completo ?? cliente.razon_social}` });
        }
        // Llega hoy: las habitaciones libres pasan a RESERVADA (o CONFIRMADA) para que recepción las vea en el tablero.
        // Una habitación ya marcada reservada sin datos queda a nombre del cliente; si la reserva nace confirmada, también.
        for (const l of lineas) {
          const actual = l.hab.estado_habitacion.codigo;
          if (esHoy && actual === 'DESOCUPADA') await this.cambiarEstadoHabitacion(tx, l.hab.id, estado === 'CONFIRMADA' ? 'CONFIRMADA' : 'RESERVADA', actor.sub, `Reserva ${r.codigo}`);
          else if (esHoy && actual === 'RESERVADA' && estado === 'CONFIRMADA') await this.cambiarEstadoHabitacion(tx, l.hab.id, 'CONFIRMADA', actor.sub, `Reserva ${r.codigo}`);
        }
        await this.auditoria.registrar(tx, {
          accion: 'reserva.crear',
          tabla: 'reserva',
          registroId: r.id,
          despues: { codigo: r.codigo, habitaciones: lineas.map((l) => l.hab.numero), entrada: rango.entrada, salida: rango.salida, total, adelanto, comision: canal.comision_porcentaje, estado },
        });
        return r;
      });
      if (esHoy) await this.avisos.avisar(c.sucursalId, 'estado');
      return this.vista(creada);
    } catch (e) {
      traducir(e);
    }
  }

  /** confirmar · cancelar · no_show. El check-in tiene su propio método porque crea la estancia. */
  /**
   * Completa los datos de una reserva vigente desde el tablero (observaciones de gerencia D4): teléfono del titular,
   * código en el canal y observaciones. No cambia fechas, habitaciones ni precios.
   */
  async editarDatos(actor: UsuarioSesion, id: number, d: { telefono?: string | null; codigoExterno?: string | null; observaciones?: string | null }) {
    const r = await this.prisma.reserva.findFirst({ where: { id, sucursal_id: actor.sucursalId }, include: { cliente: true } });
    if (!r) throw new NotFoundException('La reserva no existe en tu sucursal');
    if (!['PENDIENTE', 'CONFIRMADA'].includes(r.estado)) throw new ConflictException('Solo se editan reservas pendientes o confirmadas');
    const limpio = (v: string | null | undefined) => (v === undefined ? undefined : v?.trim() || null);
    const telefono = limpio(d.telefono);
    if (telefono && !/^[+\d][\d\s-]{5,19}$/.test(telefono)) throw new BadRequestException('El teléfono solo lleva números, espacios, guiones y un + inicial');
    await this.prisma.$transaction(async (tx) => {
      const despues = await tx.reserva.update({
        where: { id },
        data: { ...(d.codigoExterno !== undefined && { codigo_externo: limpio(d.codigoExterno) }), ...(d.observaciones !== undefined && { observaciones: limpio(d.observaciones) }) },
      });
      if (telefono !== undefined) await tx.cliente.update({ where: { id: r.cliente_id }, data: { telefono } });
      await this.auditoria.registrar(tx, {
        accion: 'reserva.editar',
        tabla: 'reserva',
        registroId: id,
        antes: { telefono: r.cliente.telefono, codigoExterno: r.codigo_externo, observaciones: r.observaciones },
        despues: { telefono: telefono === undefined ? r.cliente.telefono : telefono, codigoExterno: despues.codigo_externo, observaciones: despues.observaciones },
      });
    });
    await this.avisos.avisar(actor.sucursalId, 'estado');
    return this.detalle(actor.sucursalId, id);
  }

  async cambiarEstado(actor: UsuarioSesion, id: number, accion: Exclude<AccionReserva, 'checkin'>, motivo?: string) {
    const r = await this.prisma.reserva.findFirst({ where: { id, sucursal_id: actor.sucursalId }, include: { reserva_habitacion: { where: { estado: 'ACTIVA' } } } });
    if (!r) throw new NotFoundException('La reserva no existe en tu sucursal');
    let nuevo: EstadoReserva;
    try {
      nuevo = aplicarAccion(r.estado, accion, { entrada: r.fecha_entrada, salida: r.fecha_salida }, new Date());
    } catch (e) {
      traducir(e);
    }
    if ((accion === 'cancelar' || accion === 'no_show') && !motivo?.trim()) throw new BadRequestException('Indica el motivo');
    const habs = r.reserva_habitacion.map((x) => x.habitacion_id);
    const libera = nuevo === 'CANCELADA' || nuevo === 'NO_SHOW';

    const res = await this.prisma.$transaction(async (tx) => {
      const despues = await tx.reserva.update({
        where: { id },
        // RF-RES-16: se conserva el motivo y el responsable de la cancelación o del no-show
        data: { estado: nuevo, ...(libera && { motivo_cancelacion: motivo!.trim(), usuario_cancelacion_id: actor.sub, cancelada_at: new Date() }) },
        select: SELECCION,
      });
      // El tablero refleja la llegada de hoy: al confirmar pasa a CONFIRMADA; al liberar, vuelve a DESOCUPADA.
      for (const habId of habs) {
        const h = await tx.habitacion.findUniqueOrThrow({ where: { id: habId }, include: { estado_habitacion: true } });
        if (accion === 'confirmar' && h.estado_habitacion.codigo === 'RESERVADA') await this.cambiarEstadoHabitacion(tx, habId, 'CONFIRMADA', actor.sub, `Reserva ${r.codigo} confirmada`);
        if (libera && ['RESERVADA', 'CONFIRMADA'].includes(h.estado_habitacion.codigo)) {
          await this.cambiarEstadoHabitacion(tx, habId, 'DESOCUPADA', actor.sub, `Reserva ${r.codigo} ${nuevo === 'NO_SHOW' ? 'no se presentó' : 'cancelada'}`);
        }
      }
      const accionAud = accion === 'confirmar' ? 'reserva.confirmar' : accion === 'cancelar' ? 'reserva.cancelar' : 'reserva.no_show';
      await this.auditoria.registrar(tx, { accion: accionAud, tabla: 'reserva', registroId: id, antes: { estado: r.estado }, despues: { estado: nuevo, motivo: motivo ?? null } });
      return despues;
    });
    await this.avisos.avisar(actor.sucursalId, 'estado');
    return this.vista(res);
  }

  /**
   * Check-in de la reserva: crea la estancia con el precio pactado, pone la habitación OCUPADA y la reserva
   * EN_CURSO, todo en una transacción. La salida prevista es la de la reserva.
   */
  async checkin(
    actor: UsuarioSesion,
    id: number,
    datos: {
      procedencia?: string | null;
      placa?: string | null;
      destino?: string | null;
      motivoViaje?: string | null;
      huespedes?: Array<{ habitacionId: number; titularId?: number; acompanantes?: number[] }>;
    },
  ) {
    const r = await this.prisma.reserva.findFirst({
      where: { id, sucursal_id: actor.sucursalId },
      include: { reserva_habitacion: { where: { estado: 'ACTIVA' }, include: { habitacion: { include: { estado_habitacion: true, tipo_habitacion: true } } } } },
    });
    if (!r) throw new NotFoundException('La reserva no existe en tu sucursal');
    const ahora = new Date();
    const op = await this.operacion.obtener(actor.sucursalId);
    // Huéspedes por habitación: el titular de la reserva va en la primera si no se indica otro (S-07 §3)
    const porHab = new Map<number, bigint[]>();
    for (const rh of r.reserva_habitacion) {
      const dato = datos.huespedes?.find((h) => h.habitacionId === rh.habitacion_id);
      const titular = dato?.titularId ? BigInt(dato.titularId) : r.cliente_id;
      const lista = [titular, ...(dato?.acompanantes ?? []).map(BigInt)];
      if (new Set(lista.map(String)).size !== lista.length) throw new BadRequestException(`Habitación ${rh.habitacion.numero}: hay huéspedes repetidos`);
      const cap = rh.habitacion.tipo_habitacion.capacidad_adultos + rh.habitacion.tipo_habitacion.capacidad_ninos;
      if (lista.length > cap) throw new BadRequestException(`Habitación ${rh.habitacion.numero}: admite como máximo ${cap} personas`);
      porHab.set(rh.habitacion_id, lista);
    }
    const todos = [...new Set([...porHab.values()].flat().map(String))];
    const clientes = await this.prisma.cliente.findMany({ where: { id: { in: todos.map(BigInt) }, empresa_id: actor.empresaId }, include: { tipo_documento: true } });
    if (clientes.length !== todos.length) throw new BadRequestException('Hay huéspedes que no existen');
    // Una empresa reserva, pero no se aloja: cada huésped se identifica con su documento personal.
    const empresa = clientes.find((x) => x.tipo_documento.abreviatura === 'RUC' && x.numero_documento.startsWith('20'));
    if (empresa) throw new BadRequestException(`${empresa.razon_social ?? empresa.nombre_completo} es una empresa: indica quién se aloja en la habitación`);
    let libro: ReturnType<typeof normalizarLibro>;
    try {
      libro = normalizarLibro(datos);
    } catch (e) {
      traducir(e);
    }
    try {
      aplicarAccion(r.estado, 'checkin', { entrada: r.fecha_entrada, salida: r.fecha_salida }, ahora);
      for (const rh of r.reserva_habitacion) {
        const desde = rh.habitacion.estado_habitacion.codigo;
        if (!esEstado(desde)) throw new ReglaReservaError('Estado de habitación desconocido');
        validarTransicion(desde, 'OCUPADA');
      }
    } catch (e) {
      traducir(e);
    }
    // Con la operación configurada el tiempo corre desde que llegan (llegan cuando pueden; no todas se usan):
    // la salida se calcula desde ahora con el turno reservado, igual que un walk-in.
    const salidas = new Map<bigint, Date>();
    if (op.configurada) {
      const turnos = await this.prisma.turno.findMany({ where: { id: { in: r.reserva_habitacion.map((rh) => rh.turno_id) } } });
      try {
        for (const rh of r.reserva_habitacion) {
          const horas = turnos.find((t) => t.id === rh.turno_id)!.duracion_horas;
          const salida =
            horas === 24 ? salidaNoche(ahora, op.horaSalidaNoche!, rh.cantidad_turnos) : salidaPorHoras(ahora, horas, rh.cantidad_turnos, op.franjas).salida;
          salidas.set(rh.id, salida);
        }
      } catch (e) {
        traducir(e);
      }
    }

    try {
      const res = await this.prisma.$transaction(async (tx) => {
        const estancias: bigint[] = [];
        await bloquearHabitaciones(tx, r.reserva_habitacion.map((rh) => rh.habitacion_id));
        await exigirNoAlojados(tx, todos.map(BigInt));
        for (const rh of r.reserva_habitacion) {
          const salida = salidas.get(rh.id);
          if (salida && salida.getTime() !== rh.fecha_salida.getTime()) {
            await exigirSinCruces(tx, [rh.habitacion_id], ahora, salida, { reservaId: r.id }, ahora);
            await tx.reserva_habitacion.update({ where: { id: rh.id }, data: { fecha_entrada: ahora < rh.fecha_entrada ? ahora : rh.fecha_entrada, fecha_salida: salida } });
          }
          const e = await tx.estancia.create({
            data: {
              sucursal_id: actor.sucursalId, habitacion_id: rh.habitacion_id, reserva_habitacion_id: rh.id, canal_venta_id: r.canal_venta_id,
              comision_porcentaje: r.comision_porcentaje, turno_id: rh.turno_id, checkin_at: ahora, checkout_previsto: salida ?? rh.fecha_salida, cantidad_turnos: rh.cantidad_turnos,
              precio_unitario: rh.precio_unitario, procedencia: datos.procedencia?.trim() || null, placa_vehiculo: datos.placa?.trim().toUpperCase() || null,
              destino: libro.destino, motivo_viaje: libro.motivoViaje,
              usuario_checkin_id: actor.sub, estancia_huesped: { create: porHab.get(rh.habitacion_id)!.map((cid, i) => ({ cliente_id: cid, es_titular: i === 0 })) },
            },
          });
          estancias.push(e.id);
          await this.cambiarEstadoHabitacion(tx, rh.habitacion_id, 'OCUPADA', actor.sub, `Check-in ${r.codigo}`);
        }
        const despues = await tx.reserva.update({ where: { id }, data: { estado: 'EN_CURSO' }, select: SELECCION });
        await this.auditoria.registrar(tx, { accion: 'estancia.checkin', tabla: 'reserva', registroId: id, antes: { estado: r.estado }, despues: { estado: 'EN_CURSO', estancias: estancias.map(String) } });
        return despues;
      });
      await this.avisos.avisar(actor.sucursalId, 'estado');
      return this.vista(res);
    } catch (e) {
      traducir(e);
    }
  }

  /** Cambio de estado con historial: los triggers leen el usuario y el motivo de variables de sesión. */
  private async cambiarEstadoHabitacion(tx: Tx, habitacionId: number, codigo: string, usuarioId: number, motivo: string) {
    const estado = await tx.estado_habitacion.findUniqueOrThrow({ where: { codigo } });
    await tx.$executeRaw`SET @app_usuario_id = ${usuarioId}, @app_motivo = ${motivo}`;
    await tx.habitacion.update({ where: { id: habitacionId }, data: { estado_habitacion_id: estado.id } });
  }

  private vista(f: FilaReserva) {
    return {
      id: Number(f.id),
      codigo: f.codigo,
      estado: f.estado,
      entrada: f.fecha_entrada,
      salida: f.fecha_salida,
      adultos: f.adultos,
      ninos: f.ninos,
      total: f.monto_total.toFixed(2),
      comision: { porcentaje: f.comision_porcentaje.toFixed(2), monto: f.monto_total.mul(f.comision_porcentaje).div(100).toDecimalPlaces(2).toFixed(2) },
      adelanto: f.monto_adelanto.toFixed(2),
      saldo: f.monto_total.sub(f.monto_adelanto).toFixed(2),
      observaciones: f.observaciones,
      codigoExterno: f.codigo_externo,
      motivoCancelacion: f.motivo_cancelacion,
      canceladaPor: f.usuario_cancelacion?.username ?? null,
      canceladaEn: f.cancelada_at,
      creada: f.created_at,
      canal: { id: f.canal_venta.id, nombre: f.canal_venta.nombre, esOta: f.canal_venta.es_ota },
      cliente: {
        id: Number(f.cliente.id),
        documento: `${f.cliente.tipo_documento.abreviatura} ${f.cliente.numero_documento}`,
        nombre: f.cliente.nombre_completo ?? f.cliente.razon_social ?? '',
        telefono: f.cliente.telefono,
        pais: f.cliente.pais_codigo,
      },
      habitaciones: f.reserva_habitacion.map((rh) => ({
        id: rh.habitacion.id,
        numero: rh.habitacion.numero,
        tipo: rh.habitacion.tipo_habitacion.nombre,
        turno: rh.turno.nombre,
        horasTurno: rh.turno.duracion_horas,
        cantidad: rh.cantidad_turnos,
        precio: rh.precio_unitario.toFixed(2),
      })),
    };
  }
}
