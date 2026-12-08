import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import { AuditoriaService } from '../../auditoria/application/auditoria.service';
import { AvisosTablero } from './avisos-tablero.service';
import {
  esFecha,
  fechaADb,
  fechaDeDb,
  hoyLima,
  planificarTarifa,
  ReglaTarifaError,
  sumarDias,
  tarifaProgramada,
  tramosSinPrecio,
  tarifaVigente,
  validarPrecio,
  Vigencia,
} from '../domain/tarifa';
import { normalizarNombreCanal, ReglaCanalError, validarComision } from '../domain/canal-venta';
import { normalizarNombreTurno, ReglaTurnoError, validarDuracionTurno } from '../domain/turno';

export interface ContextoSucursal {
  empresaId: number;
  sucursalId: number;
}

export interface ClaveTarifa {
  tipoId: number;
  canalId: number;
  turnoId: number;
}

/** Errores de dominio y claves únicas → 400 / 409. */
/** Forma pública del canal: la comisión viaja como texto con dos decimales, como los precios. */
function comoCanal(f: { id: number; nombre: string; comision_porcentaje: Prisma.Decimal; es_ota: boolean; activo: boolean }) {
  return { id: f.id, nombre: f.nombre, comisionPorcentaje: f.comision_porcentaje.toFixed(2), esOta: f.es_ota, activo: f.activo };
}

function comoTurno(t: { id: number; nombre: string; duracion_horas: number; activo: boolean }) {
  return { id: t.id, nombre: t.nombre, duracionHoras: t.duracion_horas, activo: t.activo };
}

function traducir(e: unknown, duplicado: string): never {
  if (e instanceof ReglaTarifaError || e instanceof ReglaCanalError || e instanceof ReglaTurnoError) throw new BadRequestException(e.message);
  if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw new ConflictException(duplicado);
  throw e;
}

const comoVigencia = (t: { id: number; vigente_desde: Date; vigente_hasta: Date | null; activo: boolean }): Vigencia & { activo: boolean } => ({
  id: t.id,
  desde: fechaDeDb(t.vigente_desde),
  hasta: t.vigente_hasta ? fechaDeDb(t.vigente_hasta) : null,
  activo: t.activo,
});

/**
 * Configuración de la sucursal activa: pisos, tipos, habitaciones y tarifas (spec S-04 §5). No se borra nada
 * que tenga historia; se desactiva (D8). Toda escritura se audita en su transacción.
 */
@Injectable()
export class ConfiguracionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditoria: AuditoriaService,
    private readonly avisos: AvisosTablero,
  ) {}

  // ── Pisos ───────────────────────────────────────────────────────

  async pisos(c: ContextoSucursal) {
    const filas = await this.prisma.piso.findMany({
      where: { sucursal_id: c.sucursalId },
      include: { _count: { select: { habitacion: { where: { activo: true } } } } },
      orderBy: { numero: 'asc' },
    });
    return filas.map((p) => ({ id: p.id, numero: p.numero, nombre: p.nombre, activo: p.activo, habitaciones: p._count.habitacion }));
  }

  async crearPiso(c: ContextoSucursal, d: { numero: number; nombre: string }) {
    try {
      const creado = await this.prisma.$transaction(async (tx) => {
        const piso = await tx.piso.create({ data: { sucursal_id: c.sucursalId, numero: d.numero, nombre: d.nombre.trim() } });
        await this.auditoria.registrar(tx, { accion: 'piso.crear', tabla: 'piso', registroId: piso.id, despues: piso });
        return piso;
      });
      await this.avisos.avisar(c.sucursalId, 'piso'); // no rechaza: no lo alcanza el catch
      return creado;
    } catch (e) {
      traducir(e, `Ya existe el piso ${d.numero} en esta sucursal`);
    }
  }

  async editarPiso(c: ContextoSucursal, id: number, d: { nombre?: string; activo?: boolean }) {
    const antes = await this.prisma.piso.findFirst({ where: { id, sucursal_id: c.sucursalId } });
    if (!antes) throw new NotFoundException('El piso no existe en tu sucursal');
    if (d.activo === false && antes.activo) {
      const activas = await this.prisma.habitacion.count({ where: { piso_id: id, activo: true } });
      if (activas > 0) throw new ConflictException(`El piso tiene ${activas} habitaciones activas; muévelas o desactívalas primero`);
    }
    const editado = await this.prisma.$transaction(async (tx) => {
      const despues = await tx.piso.update({ where: { id }, data: { ...(d.nombre !== undefined && { nombre: d.nombre.trim() }), ...(d.activo !== undefined && { activo: d.activo }) } });
      await this.auditoria.registrar(tx, { accion: 'piso.editar', tabla: 'piso', registroId: id, antes, despues });
      return despues;
    });
    await this.avisos.avisar(c.sucursalId, 'piso');
    return editado;
  }

  // ── Tipos de habitación (por empresa) ──────────────────────────

  async tipos(c: ContextoSucursal) {
    const filas = await this.prisma.tipo_habitacion.findMany({
      where: { empresa_id: c.empresaId },
      include: { _count: { select: { habitacion: { where: { activo: true, sucursal_id: c.sucursalId } } } } },
      orderBy: { id: 'asc' },
    });
    return filas.map((t) => ({
      id: t.id,
      nombre: t.nombre,
      descripcion: t.descripcion,
      capacidadAdultos: t.capacidad_adultos,
      capacidadNinos: t.capacidad_ninos,
      activo: t.activo,
      habitaciones: t._count.habitacion,
    }));
  }

  async crearTipo(c: ContextoSucursal, d: { nombre: string; descripcion?: string | null; capacidadAdultos: number; capacidadNinos: number }) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const tipo = await tx.tipo_habitacion.create({
          data: {
            empresa_id: c.empresaId,
            nombre: d.nombre.trim(),
            descripcion: d.descripcion?.trim() || null,
            capacidad_adultos: d.capacidadAdultos,
            capacidad_ninos: d.capacidadNinos,
          },
        });
        await this.auditoria.registrar(tx, { accion: 'tipo_habitacion.crear', tabla: 'tipo_habitacion', registroId: tipo.id, despues: tipo });
        return tipo;
      });
    } catch (e) {
      traducir(e, `Ya existe el tipo «${d.nombre.trim()}»`);
    }
  }

  async editarTipo(
    c: ContextoSucursal,
    id: number,
    d: { nombre?: string; descripcion?: string | null; capacidadAdultos?: number; capacidadNinos?: number; activo?: boolean },
  ) {
    const antes = await this.prisma.tipo_habitacion.findFirst({ where: { id, empresa_id: c.empresaId } });
    if (!antes) throw new NotFoundException('El tipo de habitación no existe');
    if (d.activo === false && antes.activo) {
      const enUso = await this.prisma.habitacion.count({ where: { tipo_habitacion_id: id, activo: true } });
      if (enUso > 0) throw new ConflictException(`Hay ${enUso} habitaciones activas de este tipo; cámbialas de tipo primero`);
    }
    try {
      const editado = await this.prisma.$transaction(async (tx) => {
        const despues = await tx.tipo_habitacion.update({
          where: { id },
          data: {
            ...(d.nombre !== undefined && { nombre: d.nombre.trim() }),
            ...(d.descripcion !== undefined && { descripcion: d.descripcion?.trim() || null }),
            ...(d.capacidadAdultos !== undefined && { capacidad_adultos: d.capacidadAdultos }),
            ...(d.capacidadNinos !== undefined && { capacidad_ninos: d.capacidadNinos }),
            ...(d.activo !== undefined && { activo: d.activo }),
          },
        });
        await this.auditoria.registrar(tx, { accion: 'tipo_habitacion.editar', tabla: 'tipo_habitacion', registroId: id, antes, despues });
        return despues;
      });
      await this.avisos.avisarEmpresa(c.empresaId, 'tipo'); // el tipo es de empresa: se ve en todas sus sucursales
      return editado;
    } catch (e) {
      traducir(e, `Ya existe el tipo «${d.nombre?.trim()}»`);
    }
  }

  // ── Habitaciones ────────────────────────────────────────────────

  async habitaciones(c: ContextoSucursal) {
    const filas = await this.prisma.habitacion.findMany({
      where: { sucursal_id: c.sucursalId },
      include: {
        piso: { select: { id: true, nombre: true, numero: true } },
        tipo_habitacion: { select: { id: true, nombre: true } },
        estado_habitacion: { select: { codigo: true } },
      },
      orderBy: [{ piso: { numero: 'asc' } }, { numero: 'asc' }],
    });
    return filas.map((h) => ({
      id: h.id,
      numero: h.numero,
      descripcion: h.descripcion,
      activo: h.activo,
      estado: h.estado_habitacion.codigo,
      piso: h.piso,
      tipo: h.tipo_habitacion,
    }));
  }

  async editarHabitacion(
    c: ContextoSucursal,
    id: number,
    d: { numero?: string; pisoId?: number; tipoHabitacionId?: number; descripcion?: string | null; activo?: boolean },
  ) {
    const antes = await this.prisma.habitacion.findFirst({ where: { id, sucursal_id: c.sucursalId }, include: { estado_habitacion: true } });
    if (!antes) throw new NotFoundException('La habitación no existe en tu sucursal');
    if (d.pisoId !== undefined) {
      const piso = await this.prisma.piso.findFirst({ where: { id: d.pisoId, sucursal_id: c.sucursalId, activo: true } });
      if (!piso) throw new BadRequestException('El piso no existe o está inactivo en tu sucursal');
    }
    if (d.tipoHabitacionId !== undefined) {
      const tipo = await this.prisma.tipo_habitacion.findFirst({ where: { id: d.tipoHabitacionId, empresa_id: c.empresaId, activo: true } });
      if (!tipo) throw new BadRequestException('El tipo de habitación no existe o está inactivo');
    }
    if (d.activo === false && antes.activo) {
      const activa = await this.prisma.estancia.count({ where: { habitacion_id: id, estado: 'ACTIVA' } });
      if (antes.estado_habitacion.codigo === 'OCUPADA' || activa > 0) throw new ConflictException('La habitación está ocupada; haz el check-out antes de desactivarla');
    }
    const { estado_habitacion: _e, ...datosAntes } = antes;
    try {
      const editada = await this.prisma.$transaction(async (tx) => {
        const despues = await tx.habitacion.update({
          where: { id },
          data: {
            ...(d.numero !== undefined && { numero: d.numero.trim() }),
            ...(d.pisoId !== undefined && { piso_id: d.pisoId }),
            ...(d.tipoHabitacionId !== undefined && { tipo_habitacion_id: d.tipoHabitacionId }),
            ...(d.descripcion !== undefined && { descripcion: d.descripcion?.trim() || null }),
            ...(d.activo !== undefined && { activo: d.activo }),
          },
        });
        await this.auditoria.registrar(tx, { accion: 'habitacion.editar', tabla: 'habitacion', registroId: id, antes: datosAntes, despues });
        return despues;
      });
      await this.avisos.avisar(c.sucursalId, 'habitacion');
      return editada;
    } catch (e) {
      traducir(e, `Ya existe la habitación ${d.numero?.trim()} en esta sucursal`);
    }
  }

  // ── Canales, turnos y tarifas ──────────────────────────────────

  /** Todos los canales de la empresa, con las tarifas vigentes o programadas de la sucursal activa. */
  async canalesConfig(c: ContextoSucursal) {
    const hoy = fechaADb(hoyLima());
    const filas = await this.prisma.canal_venta.findMany({
      where: { empresa_id: c.empresaId },
      include: {
        _count: {
          select: { tarifa: { where: { sucursal_id: c.sucursalId, activo: true, OR: [{ vigente_hasta: null }, { vigente_hasta: { gte: hoy } }] } } },
        },
      },
      orderBy: { id: 'asc' },
    });
    return filas.map((f) => ({ ...comoCanal(f), tarifas: f._count.tarifa }));
  }

  async crearCanal(c: ContextoSucursal, d: { nombre: string; comisionPorcentaje: number; esOta: boolean }) {
    let nombre = d.nombre;
    try {
      nombre = normalizarNombreCanal(d.nombre);
      validarComision(d.comisionPorcentaje);
      return await this.prisma.$transaction(async (tx) => {
        const canal = await tx.canal_venta.create({
          data: { empresa_id: c.empresaId, nombre, comision_porcentaje: new Prisma.Decimal(d.comisionPorcentaje.toFixed(2)), es_ota: d.esOta },
        });
        await this.auditoria.registrar(tx, { accion: 'canal_venta.crear', tabla: 'canal_venta', registroId: canal.id, despues: canal });
        return comoCanal(canal);
      });
    } catch (e) {
      traducir(e, `Ya existe el canal «${nombre.trim()}»`);
    }
  }

  async editarCanal(c: ContextoSucursal, id: number, d: { nombre?: string; comisionPorcentaje?: number; esOta?: boolean; activo?: boolean }) {
    const antes = await this.prisma.canal_venta.findFirst({ where: { id, empresa_id: c.empresaId } });
    if (!antes) throw new NotFoundException('El canal no existe');
    let nombre = d.nombre;
    try {
      if (d.nombre !== undefined) nombre = normalizarNombreCanal(d.nombre);
      if (d.comisionPorcentaje !== undefined) validarComision(d.comisionPorcentaje);
      return await this.prisma.$transaction(async (tx) => {
        if (d.activo === false && antes.activo) {
          // Bloquea los canales activos de la empresa: dos desactivaciones simultáneas no pueden dejarla sin ninguno.
          const activos = await tx.$queryRaw<Array<{ id: number }>>`SELECT id FROM canal_venta WHERE empresa_id = ${c.empresaId} AND activo = 1 FOR UPDATE`;
          if (activos.length <= 1) throw new ConflictException('Es el único canal activo; activa otro antes de desactivarlo');
        }
        const despues = await tx.canal_venta.update({
          where: { id },
          data: {
            ...(nombre !== undefined && { nombre }),
            ...(d.comisionPorcentaje !== undefined && { comision_porcentaje: new Prisma.Decimal(d.comisionPorcentaje.toFixed(2)) }),
            ...(d.esOta !== undefined && { es_ota: d.esOta }),
            ...(d.activo !== undefined && { activo: d.activo }),
          },
        });
        await this.auditoria.registrar(tx, { accion: 'canal_venta.editar', tabla: 'canal_venta', registroId: id, antes, despues });
        return comoCanal(despues);
      });
    } catch (e) {
      traducir(e, `Ya existe el canal «${nombre?.trim()}»`);
    }
  }

  canales(c: ContextoSucursal) {
    return this.prisma.canal_venta.findMany({
      where: { empresa_id: c.empresaId, activo: true },
      select: { id: true, nombre: true, es_ota: true, comision_porcentaje: true },
      orderBy: { id: 'asc' },
    });
  }

  /** Todos los turnos, con las tarifas vigentes o programadas de la sucursal y si ya se usaron en algo. */
  async turnosConfig(c: ContextoSucursal) {
    const hoy = fechaADb(hoyLima());
    const [filas, conTarifas] = await Promise.all([
      this.prisma.turno.findMany({
        include: {
          _count: {
            select: {
              tarifa: { where: { sucursal_id: c.sucursalId, activo: true, OR: [{ vigente_hasta: null }, { vigente_hasta: { gte: hoy } }] } },
              reserva_habitacion: true,
              estancia: true,
            },
          },
        },
        orderBy: { duracion_horas: 'desc' },
      }),
      this.prisma.tarifa.groupBy({ by: ['turno_id'], _count: { _all: true } }),
    ]);
    const usadosEnTarifas = new Set(conTarifas.map((g) => g.turno_id));
    return filas.map((t) => ({
      ...comoTurno(t),
      tarifas: t._count.tarifa,
      usado: usadosEnTarifas.has(t.id) || t._count.reserva_habitacion > 0 || t._count.estancia > 0,
    }));
  }

  async crearTurno(d: { nombre: string; duracionHoras: number }) {
    try {
      const nombre = normalizarNombreTurno(d.nombre);
      validarDuracionTurno(d.duracionHoras);
      return await this.prisma.$transaction(async (tx) => {
        const turno = await tx.turno.create({ data: { nombre, duracion_horas: d.duracionHoras } });
        await this.auditoria.registrar(tx, { accion: 'turno.crear', tabla: 'turno', registroId: turno.id, despues: turno });
        return comoTurno(turno);
      });
    } catch (e) {
      traducir(e, `Ya existe un turno de ${d.duracionHoras} horas`);
    }
  }

  async editarTurno(id: number, d: { nombre?: string; duracionHoras?: number; activo?: boolean }) {
    const antes = await this.prisma.turno.findUnique({ where: { id } });
    if (!antes) throw new NotFoundException('El turno no existe');
    try {
      const nombre = d.nombre === undefined ? undefined : normalizarNombreTurno(d.nombre);
      const cambiaDuracion = d.duracionHoras !== undefined && d.duracionHoras !== antes.duracion_horas;
      if (cambiaDuracion) {
        validarDuracionTurno(d.duracionHoras!);
        // Sus precios y cobros se calcularon con esa duración: cambiarla los falsearía sin que nadie lo note.
        const [tarifas, reservas, estancias] = await Promise.all([
          this.prisma.tarifa.count({ where: { turno_id: id } }),
          this.prisma.reserva_habitacion.count({ where: { turno_id: id } }),
          this.prisma.estancia.count({ where: { turno_id: id } }),
        ]);
        if (tarifas + reservas + estancias > 0) {
          throw new ConflictException('Este turno ya tiene tarifas o estancias: su duración no se cambia. Crea un turno nuevo y desactiva este.');
        }
      }
      return await this.prisma.$transaction(async (tx) => {
        if (d.activo === false && antes.activo) {
          // Bloquea los turnos activos: dos desactivaciones simultáneas no pueden dejar el sistema sin ninguno.
          const activos = await tx.$queryRaw<Array<{ id: number }>>`SELECT id FROM turno WHERE activo = 1 FOR UPDATE`;
          if (activos.length <= 1) throw new ConflictException('Es el único turno activo; activa otro antes de desactivarlo');
        }
        const despues = await tx.turno.update({
          where: { id },
          data: {
            ...(nombre !== undefined && { nombre }),
            ...(cambiaDuracion && { duracion_horas: d.duracionHoras }),
            ...(d.activo !== undefined && { activo: d.activo }),
          },
        });
        await this.auditoria.registrar(tx, { accion: 'turno.editar', tabla: 'turno', registroId: id, antes, despues });
        return comoTurno(despues);
      });
    } catch (e) {
      traducir(e, `Ya existe un turno de ${d.duracionHoras} horas`);
    }
  }

  turnos() {
    return this.prisma.turno.findMany({ where: { activo: true }, orderBy: { duracion_horas: 'desc' } });
  }

  /** Matriz tipo × canal × turno con el precio vigente en `fecha` y el próximo cambio programado. */
  async tarifas(c: ContextoSucursal, fecha?: string) {
    const dia = this.fecha(fecha);
    const filas = await this.prisma.tarifa.findMany({
      where: { sucursal_id: c.sucursalId },
      orderBy: { vigente_desde: 'asc' },
      include: { moneda: { select: { simbolo: true } } },
    });
    const grupos = new Map<string, typeof filas>();
    for (const f of filas) {
      const k = `${f.tipo_habitacion_id}-${f.canal_venta_id}-${f.turno_id}`;
      grupos.set(k, [...(grupos.get(k) ?? []), f]);
    }
    const celdas = [...grupos.values()].map((g) => {
      const porId = new Map(g.map((f) => [f.id, f]));
      const vig = g.map(comoVigencia);
      const actual = tarifaVigente(vig, dia);
      const prox = tarifaProgramada(vig, dia);
      const vista = (v: Vigencia | null) => {
        if (!v) return null;
        const f = porId.get(v.id)!;
        return { id: f.id, precio: f.precio.toFixed(2), moneda: f.moneda.simbolo, desde: v.desde, hasta: v.hasta };
      };
      return { tipoId: g[0].tipo_habitacion_id, canalId: g[0].canal_venta_id, turnoId: g[0].turno_id, vigente: vista(actual), programada: vista(prox) };
    });
    return { fecha: dia, hoy: hoyLima(), celdas };
  }

  async historialTarifa(c: ContextoSucursal, k: ClaveTarifa) {
    const filas = await this.prisma.tarifa.findMany({
      where: { sucursal_id: c.sucursalId, tipo_habitacion_id: k.tipoId, canal_venta_id: k.canalId, turno_id: k.turnoId },
      orderBy: { vigente_desde: 'desc' },
    });
    return filas.map((f) => ({ ...comoVigencia(f), precio: f.precio.toFixed(2), creada: f.created_at }));
  }

  /** Precio que rige para una clave en una fecha; lo usará la reserva (S-06). */
  async precioVigente(c: ContextoSucursal, k: ClaveTarifa, fecha?: string) {
    const dia = this.fecha(fecha);
    const filas = await this.prisma.tarifa.findMany({
      where: { sucursal_id: c.sucursalId, tipo_habitacion_id: k.tipoId, canal_venta_id: k.canalId, turno_id: k.turnoId },
      include: { moneda: { select: { codigo_iso: true, simbolo: true } } },
    });
    const v = tarifaVigente(filas.map(comoVigencia), dia);
    if (!v) {
      // Aviso que se entienda en recepción: qué falta y dónde se carga (gerencia 8/12)
      const [tipo, canal, turno] = await Promise.all([
        this.prisma.tipo_habitacion.findUnique({ where: { id: k.tipoId }, select: { nombre: true } }),
        this.prisma.canal_venta.findUnique({ where: { id: k.canalId }, select: { nombre: true } }),
        this.prisma.turno.findUnique({ where: { id: k.turnoId }, select: { nombre: true } }),
      ]);
      throw new NotFoundException({
        message: `La habitación ${tipo?.nombre ?? ''} no tiene precio para «${turno?.nombre ?? 'ese turno'}» por ${canal?.nombre ?? 'ese canal'} el ${dia}. Pide a administración que lo cargue en Hotel y tarifas → Tarifas.`,
        codigo: 'SIN_PRECIO',
      });
    }
    const f = filas.find((x) => x.id === v.id)!;
    return { tarifaId: f.id, precio: f.precio.toFixed(2), moneda: f.moneda.codigo_iso, simbolo: f.moneda.simbolo, desde: v.desde, hasta: v.hasta, fecha: dia };
  }

  /**
   * Carga un precio para un rango de fechas (gerencia 8/12; sin `hasta`, sin fin). Lo anterior se cierra la víspera,
   * lo que queda dentro se reemplaza y, en una temporada con fin, el precio de antes vuelve al día siguiente.
   * Las reservas guardan su propio precio: cambiar una tarifa no altera las ya registradas.
   */
  async crearTarifa(c: ContextoSucursal, d: ClaveTarifa & { precio: number; desde?: string; hasta?: string | null }) {
    try {
      validarPrecio(d.precio);
      const hoy = hoyLima();
      const desde = d.desde ?? hoy;
      const hasta = d.hasta ?? null;
      await this.validarClave(c, d);
      const pen = await this.prisma.moneda.findUniqueOrThrow({ where: { codigo_iso: 'PEN' } });
      return await this.prisma.$transaction(async (tx) => {
        // Serializa dos cambios simultáneos de la misma clave
        await tx.$queryRaw`SELECT id FROM tarifa WHERE sucursal_id = ${c.sucursalId} AND tipo_habitacion_id = ${d.tipoId} AND canal_venta_id = ${d.canalId} AND turno_id = ${d.turnoId} FOR UPDATE`;
        const existentes = await tx.tarifa.findMany({
          where: { sucursal_id: c.sucursalId, tipo_habitacion_id: d.tipoId, canal_venta_id: d.canalId, turno_id: d.turnoId },
          include: { _count: { select: { reserva_habitacion: true } } },
        });
        const plan = planificarTarifa(existentes.map(comoVigencia), desde, hoy, hasta);
        const porId = new Map(existentes.map((e) => [e.id, e]));
        // Lo reemplazado se borra; si ya se usó en una reserva se conserva inactivo (la reserva tiene su propio precio)
        for (const id of plan.quitar) {
          const e = porId.get(id)!;
          if (e._count.reserva_habitacion > 0) {
            if (fechaDeDb(e.vigente_desde) === desde) throw new ConflictException(`El precio que rige desde el ${desde} ya se usó en reservas; carga el nuevo desde el día siguiente`);
            await tx.tarifa.update({ where: { id }, data: { activo: false } });
          } else {
            await tx.tarifa.delete({ where: { id } });
          }
        }
        for (const x of plan.cerrar) await tx.tarifa.update({ where: { id: x.id }, data: { vigente_hasta: fechaADb(x.hasta) } });
        for (const x of plan.mover) await tx.tarifa.update({ where: { id: x.id }, data: { vigente_desde: fechaADb(x.desde) } });
        const nueva = await tx.tarifa.create({
          data: {
            sucursal_id: c.sucursalId, tipo_habitacion_id: d.tipoId, canal_venta_id: d.canalId, turno_id: d.turnoId, moneda_id: pen.id,
            precio: new Prisma.Decimal(d.precio.toFixed(2)), vigente_desde: fechaADb(desde), vigente_hasta: hasta ? fechaADb(hasta) : null,
          },
        });
        const retoma = [];
        for (const x of plan.continuar) {
          const base = porId.get(x.deId)!;
          await tx.tarifa.create({
            data: {
              sucursal_id: c.sucursalId, tipo_habitacion_id: d.tipoId, canal_venta_id: d.canalId, turno_id: d.turnoId, moneda_id: base.moneda_id,
              precio: base.precio, vigente_desde: fechaADb(x.desde), vigente_hasta: x.hasta ? fechaADb(x.hasta) : null,
            },
          });
          retoma.push({ precio: base.precio.toFixed(2), desde: x.desde, hasta: x.hasta });
        }
        const anterior = existentes.find((e) => plan.cerrar.some((x) => x.id === e.id));
        await this.auditoria.registrar(tx, {
          accion: 'tarifa.crear',
          tabla: 'tarifa',
          registroId: nueva.id,
          antes: anterior ? { id: anterior.id, precio: anterior.precio, desde: fechaDeDb(anterior.vigente_desde) } : null,
          despues: { precio: nueva.precio, desde, hasta, cerradas: plan.cerrar, movidas: plan.mover, reemplazadas: plan.quitar, retoma },
        });
        return { id: nueva.id, precio: nueva.precio.toFixed(2), desde, hasta, cerradas: plan.cerrar, reemplazadas: plan.quitar.length, retoma: retoma[0] ?? null };
      });
    } catch (e) {
      traducir(e, 'Ya hay una tarifa con esa fecha de inicio');
    }
  }

  /**
   * Avisos de precios (gerencia 8/12) para los próximos `dias`: combinaciones con precio que se quedan sin él
   * (vence o hay un hueco), tipos de habitación de la sucursal sin ningún precio y turnos activos sin precio.
   */
  async alertasTarifas(c: ContextoSucursal, dias = 30) {
    const hoy = hoyLima();
    const fin = sumarDias(hoy, dias);
    const [tipos, canales, turnos, filas] = await Promise.all([
      this.prisma.tipo_habitacion.findMany({
        where: { empresa_id: c.empresaId, activo: true, habitacion: { some: { sucursal_id: c.sucursalId, activo: true } } },
        select: { id: true, nombre: true },
        orderBy: { nombre: 'asc' },
      }),
      this.prisma.canal_venta.findMany({ where: { empresa_id: c.empresaId, activo: true }, select: { id: true, nombre: true } }),
      this.prisma.turno.findMany({ where: { activo: true }, select: { id: true, nombre: true, duracion_horas: true }, orderBy: { duracion_horas: 'asc' } }),
      this.prisma.tarifa.findMany({ where: { sucursal_id: c.sucursalId, activo: true } }),
    ]);
    const nombre = <T extends { id: number }>(xs: T[], id: number) => xs.find((x) => x.id === id);
    const grupos = new Map<string, typeof filas>();
    for (const f of filas) {
      if (!nombre(tipos, f.tipo_habitacion_id) || !nombre(canales, f.canal_venta_id) || !nombre(turnos, f.turno_id)) continue;
      const k = `${f.tipo_habitacion_id}-${f.canal_venta_id}-${f.turno_id}`;
      grupos.set(k, [...(grupos.get(k) ?? []), f]);
    }
    const sinPrecio = [...grupos.values()].flatMap((g) => {
      const tramo = tramosSinPrecio(g.map(comoVigencia), hoy, fin)[0];
      if (!tramo) return [];
      const f = g[0];
      return [{
        tipoId: f.tipo_habitacion_id, tipo: nombre(tipos, f.tipo_habitacion_id)!.nombre,
        canalId: f.canal_venta_id, canal: nombre(canales, f.canal_venta_id)!.nombre,
        turnoId: f.turno_id, turno: nombre(turnos, f.turno_id)!.nombre, horas: nombre(turnos, f.turno_id)!.duracion_horas,
        desde: tramo.desde, hasta: tramo.hasta === fin ? null : tramo.hasta, yaSinPrecio: tramo.desde === hoy,
      }];
    }).sort((a, b) => a.desde.localeCompare(b.desde) || a.tipo.localeCompare(b.tipo));
    const conPrecio = (pred: (f: (typeof filas)[number]) => boolean) => filas.some((f) => pred(f) && tramosSinPrecio([comoVigencia(f)], hoy, hoy).length === 0);
    return {
      hoy, hasta: fin, sinPrecio,
      tiposSinPrecio: tipos.filter((t) => !conPrecio((f) => f.tipo_habitacion_id === t.id)),
      turnosSinPrecio: turnos.filter((t) => !conPrecio((f) => f.turno_id === t.id)),
    };
  }

  private fecha(fecha?: string): string {
    if (fecha === undefined) return hoyLima();
    if (!esFecha(fecha)) throw new BadRequestException('Fecha no válida; usa AAAA-MM-DD');
    return fecha;
  }

  private async validarClave(c: ContextoSucursal, k: ClaveTarifa) {
    const [tipo, canal, turno] = await Promise.all([
      this.prisma.tipo_habitacion.findFirst({ where: { id: k.tipoId, empresa_id: c.empresaId, activo: true } }),
      this.prisma.canal_venta.findFirst({ where: { id: k.canalId, empresa_id: c.empresaId, activo: true } }),
      this.prisma.turno.findFirst({ where: { id: k.turnoId, activo: true } }),
    ]);
    if (!tipo) throw new BadRequestException('El tipo de habitación no existe o está inactivo');
    if (!canal) throw new BadRequestException('El canal de venta no existe o está inactivo');
    if (!turno) throw new BadRequestException('El turno no existe o está inactivo');
  }
}
