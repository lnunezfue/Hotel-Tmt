import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { UsuarioSesion } from '../../../common/usuario-actual.decorator';
import { PrismaService } from '../../../prisma/prisma.service';
import { AuditoriaService } from '../../auditoria/application/auditoria.service';
import { armarArqueo, esperadoPorMetodo, normalizarNombreCaja, ReglaCajaError } from '../domain/arqueo';

type Tx = Prisma.TransactionClient;

export type ConceptoCaja = 'VENTA' | 'ADELANTO_RESERVA' | 'INGRESO_FONDOS' | 'OTRO_INGRESO' | 'DEVOLUCION' | 'GASTO' | 'RETIRO' | 'OTRO_EGRESO';
export const CONCEPTOS_MANUALES = ['INGRESO_FONDOS', 'OTRO_INGRESO', 'GASTO', 'RETIRO', 'OTRO_EGRESO'] as const;

/**
 * Caja de recepción (spec S-07 §5): apertura, movimientos y cierre con arqueo. Una caja tiene a lo sumo una
 * sesión abierta (índice único de la base); los cobros del check-out y los adelantos entran a la sesión abierta
 * de la sucursal.
 */
@Injectable()
export class CajaService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditoria: AuditoriaService,
  ) {}

  /** Sesión abierta de alguna caja de la sucursal; null si nadie abrió caja. */
  sesionAbierta(db: Tx | PrismaService, sucursalId: number) {
    return db.caja_sesion.findFirst({ where: { estado: 'ABIERTA', caja: { sucursal_id: sucursalId } }, orderBy: { fecha_apertura: 'asc' } });
  }

  async exigirSesion(db: Tx | PrismaService, sucursalId: number) {
    const s = await this.sesionAbierta(db, sucursalId);
    if (!s) throw new ConflictException({ message: 'La caja está cerrada. Ábrela en «Caja» para registrar cobros.', codigo: 'CAJA_CERRADA' });
    return s;
  }

  async registrar(
    tx: Tx,
    d: { sesionId: bigint; concepto: ConceptoCaja; metodoPagoId: number; monto: Prisma.Decimal | string | number; usuarioId: number; reservaId?: bigint | null; comprobantePagoId?: bigint | null; descripcion?: string | null },
  ) {
    const concepto = await tx.concepto_movimiento.findUniqueOrThrow({ where: { ambito_codigo: { ambito: 'CAJA', codigo: d.concepto } } });
    return tx.caja_movimiento.create({
      data: {
        caja_sesion_id: d.sesionId, concepto_movimiento_id: concepto.id, metodo_pago_id: d.metodoPagoId, monto: new Prisma.Decimal(d.monto),
        usuario_id: d.usuarioId, reserva_id: d.reservaId ?? null, comprobante_pago_id: d.comprobantePagoId ?? null, descripcion: d.descripcion ?? null,
      },
    });
  }

  metodos() {
    return this.prisma.metodo_pago.findMany({ where: { activo: true }, select: { id: true, codigo: true, descripcion: true, es_efectivo: true }, orderBy: { id: 'asc' } });
  }

  /** Estado de la caja de la sucursal: sesión abierta con sus movimientos y totales por método. */
  async actual(actor: UsuarioSesion) {
    const cajas = await this.prisma.caja.findMany({ where: { sucursal_id: actor.sucursalId, activo: true }, select: { id: true, nombre: true } });
    const s = await this.sesionAbierta(this.prisma, actor.sucursalId);
    const ultima = await this.prisma.caja_sesion.findFirst({
      where: { estado: 'CERRADA', caja: { sucursal_id: actor.sucursalId } },
      orderBy: { fecha_cierre: 'desc' },
      include: { usuario: { select: { nombres: true, apellidos: true } } },
    });
    return {
      cajas,
      sesion: s ? await this.resumen(s.id) : null,
      ultimoCierre: ultima
        ? { id: Number(ultima.id), cierre: ultima.fecha_cierre, esperado: ultima.monto_cierre_sistema?.toFixed(2), declarado: ultima.monto_cierre_declarado?.toFixed(2), diferencia: ultima.diferencia?.toFixed(2), usuario: `${ultima.usuario.nombres} ${ultima.usuario.apellidos}` }
        : null,
    };
  }

  async resumen(sesionId: bigint) {
    const s = await this.prisma.caja_sesion.findUniqueOrThrow({
      where: { id: sesionId },
      include: {
        caja: { select: { id: true, nombre: true } },
        usuario: { select: { nombres: true, apellidos: true } },
        caja_movimiento: {
          orderBy: { fecha_hora: 'desc' },
          include: { concepto_movimiento: { include: { tipo_movimiento: true } }, metodo_pago: true, reserva: { select: { codigo: true } }, usuario: { select: { username: true } } },
        },
      },
    });
    const porMetodo = new Map<string, { id: number; metodo: string; ingresos: number; egresos: number; efectivo: boolean }>();
    let efectivo = Number(s.monto_apertura);
    for (const m of s.caja_movimiento) {
      const signo = m.concepto_movimiento.tipo_movimiento.signo;
      const fila = porMetodo.get(m.metodo_pago.codigo) ?? { id: m.metodo_pago.id, metodo: m.metodo_pago.descripcion, ingresos: 0, egresos: 0, efectivo: m.metodo_pago.es_efectivo };
      if (signo > 0) fila.ingresos += Number(m.monto);
      else fila.egresos += Number(m.monto);
      porMetodo.set(m.metodo_pago.codigo, fila);
      if (m.metodo_pago.es_efectivo) efectivo += signo * Number(m.monto);
    }
    return {
      id: Number(s.id),
      caja: s.caja,
      usuario: `${s.usuario.nombres} ${s.usuario.apellidos}`,
      apertura: s.fecha_apertura,
      montoApertura: s.monto_apertura.toFixed(2),
      estado: s.estado,
      efectivoEsperado: efectivo.toFixed(2),
      porMetodo: [...porMetodo.entries()].map(([codigo, f]) => ({ codigo, metodoPagoId: f.id, metodo: f.metodo, efectivo: f.efectivo, ingresos: f.ingresos.toFixed(2), egresos: f.egresos.toFixed(2) })),
      movimientos: s.caja_movimiento.map((m) => ({
        id: Number(m.id),
        fecha: m.fecha_hora,
        concepto: m.concepto_movimiento.descripcion,
        codigo: m.concepto_movimiento.codigo,
        tipo: m.concepto_movimiento.tipo_movimiento.signo > 0 ? 'INGRESO' : 'EGRESO',
        metodo: m.metodo_pago.descripcion,
        monto: m.monto.toFixed(2),
        descripcion: m.descripcion,
        reserva: m.reserva?.codigo ?? null,
        usuario: m.usuario.username,
      })),
    };
  }

  async abrir(actor: UsuarioSesion, d: { cajaId?: number; monto: number }) {
    if (!(d.monto >= 0)) throw new BadRequestException('El monto de apertura no puede ser negativo');
    const caja = await this.prisma.caja.findFirst({ where: { sucursal_id: actor.sucursalId, activo: true, ...(d.cajaId && { id: d.cajaId }) }, orderBy: { id: 'asc' } });
    if (!caja) throw new BadRequestException('La sucursal no tiene una caja activa');
    if (await this.sesionAbierta(this.prisma, actor.sucursalId)) throw new ConflictException('Ya hay una caja abierta en la sucursal');
    try {
      const s = await this.prisma.$transaction(async (tx) => {
        const nueva = await tx.caja_sesion.create({ data: { caja_id: caja.id, usuario_id: actor.sub, monto_apertura: new Prisma.Decimal(d.monto.toFixed(2)) } });
        await this.auditoria.registrar(tx, { accion: 'caja.abrir', tabla: 'caja_sesion', registroId: nueva.id, despues: { caja: caja.nombre, monto: d.monto } });
        return nueva;
      });
      return this.resumen(s.id);
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw new ConflictException('Esa caja ya está abierta');
      throw e;
    }
  }

  /** Gasto, retiro o ingreso de fondos en efectivo durante el turno. */
  async movimientoManual(actor: UsuarioSesion, d: { concepto: (typeof CONCEPTOS_MANUALES)[number]; monto: number; descripcion: string }) {
    if (!(d.monto > 0)) throw new BadRequestException('El monto debe ser mayor que cero');
    const efectivo = await this.prisma.metodo_pago.findUniqueOrThrow({ where: { codigo: 'EFECTIVO' } });
    const s = await this.exigirSesion(this.prisma, actor.sucursalId);
    await this.prisma.$transaction(async (tx) => {
      const m = await this.registrar(tx, { sesionId: s.id, concepto: d.concepto, metodoPagoId: efectivo.id, monto: d.monto.toFixed(2), usuarioId: actor.sub, descripcion: d.descripcion.trim() });
      await this.auditoria.registrar(tx, { accion: 'caja.movimiento', tabla: 'caja_movimiento', registroId: m.id, despues: { concepto: d.concepto, monto: d.monto, descripcion: d.descripcion } });
    });
    return this.resumen(s.id);
  }

  /**
   * Arqueo: el sistema calcula el efectivo esperado (sp_cerrar_caja) y se guarda la diferencia con lo contado.
   * Además se guarda lo declarado de cada otro método (vouchers de tarjeta, Yape, Culqi) contra lo esperado (S-13 D10).
   */
  async cerrar(actor: UsuarioSesion, montoDeclarado: number, declarados: Array<{ metodoPagoId: number; monto: number }> = []) {
    if (!(montoDeclarado >= 0)) throw new BadRequestException('Indica el efectivo contado');
    const s = await this.exigirSesion(this.prisma, actor.sucursalId);
    const metodos = await this.prisma.metodo_pago.findMany({ where: { activo: true } });
    const efectivo = metodos.find((m) => m.codigo === 'EFECTIVO') ?? metodos.find((m) => m.es_efectivo)!;
    if (declarados.some((d) => d.metodoPagoId === efectivo.id)) throw new BadRequestException('El efectivo se declara en «efectivo contado»');
    try {
      await this.prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM caja_sesion WHERE id = ${s.id} FOR UPDATE`;
        const movs = await tx.caja_movimiento.findMany({
          where: { caja_sesion_id: s.id },
          include: { metodo_pago: true, concepto_movimiento: { include: { tipo_movimiento: true } } },
        });
        const sesion = await tx.caja_sesion.findUniqueOrThrow({ where: { id: s.id } });
        const esperado = esperadoPorMetodo(
          Math.round(Number(sesion.monto_apertura) * 100),
          efectivo.id,
          movs.map((m) => ({ metodoPagoId: m.metodo_pago_id, esEfectivo: m.metodo_pago.es_efectivo, signo: m.concepto_movimiento.tipo_movimiento.signo, centimos: Math.round(Number(m.monto) * 100) })),
        );
        const otros = armarArqueo(esperado, declarados.map((d) => ({ metodoPagoId: d.metodoPagoId, centimos: Math.round(d.monto * 100) })), metodos.map((m) => m.id));
        await tx.$executeRaw`CALL sp_cerrar_caja(${s.id}, ${montoDeclarado.toFixed(2)})`;
        const c = await tx.caja_sesion.findUniqueOrThrow({ where: { id: s.id } });
        await tx.caja_arqueo.createMany({
          data: [
            { caja_sesion_id: s.id, metodo_pago_id: efectivo.id, esperado: c.monto_cierre_sistema ?? new Prisma.Decimal(0), declarado: new Prisma.Decimal(montoDeclarado.toFixed(2)) },
            ...otros.map((a) => ({ caja_sesion_id: s.id, metodo_pago_id: a.metodoPagoId, esperado: new Prisma.Decimal((a.esperado / 100).toFixed(2)), declarado: new Prisma.Decimal((a.declarado / 100).toFixed(2)) })),
          ],
        });
        await this.auditoria.registrar(tx, {
          accion: 'caja.cerrar',
          tabla: 'caja_sesion',
          registroId: s.id,
          despues: { esperado: c.monto_cierre_sistema, declarado: c.monto_cierre_declarado, diferencia: c.diferencia, otros: otros.map((a) => ({ metodo: a.metodoPagoId, esperado: a.esperado / 100, declarado: a.declarado / 100 })) },
        });
      });
    } catch (e) {
      if (e instanceof ReglaCajaError) throw new BadRequestException(e.message);
      throw e;
    }
    const r = await this.resumen(s.id);
    const c = await this.prisma.caja_sesion.findUniqueOrThrow({ where: { id: s.id } });
    return { ...r, cierre: c.fecha_cierre, esperado: c.monto_cierre_sistema?.toFixed(2), declarado: c.monto_cierre_declarado?.toFixed(2), diferencia: c.diferencia?.toFixed(2) };
  }

  // ── Cajas físicas (RF-CAJ-01, spec S-13 D9) ───────────────────

  async cajas(sucursalId: number) {
    const filas = await this.prisma.caja.findMany({
      where: { sucursal_id: sucursalId },
      orderBy: { id: 'asc' },
      include: { caja_sesion: { where: { estado: 'ABIERTA' }, select: { id: true } }, _count: { select: { caja_sesion: true } } },
    });
    return filas.map((c) => ({ id: c.id, nombre: c.nombre, activo: c.activo, abierta: c.caja_sesion.length > 0, turnos: c._count.caja_sesion }));
  }

  async crearCaja(sucursalId: number, nombre: string) {
    let n: string;
    try {
      n = normalizarNombreCaja(nombre);
    } catch (e) {
      if (e instanceof ReglaCajaError) throw new BadRequestException(e.message);
      throw e;
    }
    try {
      const c = await this.prisma.$transaction(async (tx) => {
        const caja = await tx.caja.create({ data: { sucursal_id: sucursalId, nombre: n } });
        await this.auditoria.registrar(tx, { accion: 'caja.crear', tabla: 'caja', registroId: caja.id, despues: { nombre: n } });
        return caja;
      });
      return { id: c.id, nombre: c.nombre, activo: c.activo, abierta: false, turnos: 0 };
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw new ConflictException(`Ya existe la caja «${n}» en esta sucursal`);
      throw e;
    }
  }

  async editarCaja(sucursalId: number, id: number, d: { nombre?: string; activo?: boolean }) {
    const antes = await this.prisma.caja.findFirst({ where: { id, sucursal_id: sucursalId } });
    if (!antes) throw new NotFoundException('La caja no existe en tu sucursal');
    let nombre: string | undefined;
    try {
      if (d.nombre !== undefined) nombre = normalizarNombreCaja(d.nombre);
    } catch (e) {
      if (e instanceof ReglaCajaError) throw new BadRequestException(e.message);
      throw e;
    }
    try {
      await this.prisma.$transaction(async (tx) => {
        if (d.activo === false && antes.activo) {
          if (await tx.caja_sesion.count({ where: { caja_id: id, estado: 'ABIERTA' } })) throw new ConflictException('La caja tiene un turno abierto: ciérrala antes de desactivarla');
          const activas = await tx.$queryRaw<Array<{ id: number }>>`SELECT id FROM caja WHERE sucursal_id = ${sucursalId} AND activo = 1 FOR UPDATE`;
          if (activas.length <= 1) throw new ConflictException('Es la única caja activa de la sucursal');
        }
        const despues = await tx.caja.update({ where: { id }, data: { ...(nombre !== undefined && { nombre }), ...(d.activo !== undefined && { activo: d.activo }) } });
        await this.auditoria.registrar(tx, { accion: 'caja.editar', tabla: 'caja', registroId: id, antes, despues });
      });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw new ConflictException(`Ya existe la caja «${nombre}» en esta sucursal`);
      throw e;
    }
    return (await this.cajas(sucursalId)).find((c) => c.id === id);
  }

  // ── Turnos anteriores y liquidación (RF-CAJ-07, spec S-13 D11) ─

  /** Quien no tiene reporte.ver solo ve sus propios turnos. */
  private soloPropias(actor: UsuarioSesion) {
    return !actor.permisos.includes('reporte.ver');
  }

  async sesiones(actor: UsuarioSesion, q: { desde: string; hasta: string; usuarioId?: number }) {
    if (q.hasta < q.desde) throw new BadRequestException('La fecha final es anterior a la inicial');
    const inicio = new Date(`${q.desde}T00:00:00-05:00`);
    const fin = new Date(new Date(`${q.hasta}T00:00:00-05:00`).getTime() + 86_400_000);
    const usuarioId = this.soloPropias(actor) ? actor.sub : q.usuarioId;
    const filas = await this.prisma.caja_sesion.findMany({
      where: { caja: { sucursal_id: actor.sucursalId }, fecha_apertura: { gte: inicio, lt: fin }, ...(usuarioId && { usuario_id: usuarioId }) },
      orderBy: { fecha_apertura: 'desc' },
      include: { caja: { select: { nombre: true } }, usuario: { select: { username: true, nombres: true, apellidos: true } }, _count: { select: { comprobante: true } } },
    });
    return filas.map((s) => ({
      id: Number(s.id),
      caja: s.caja.nombre,
      cajero: `${s.usuario.nombres} ${s.usuario.apellidos}`,
      username: s.usuario.username,
      apertura: s.fecha_apertura,
      cierre: s.fecha_cierre,
      estado: s.estado,
      comprobantes: s._count.comprobante,
      esperado: s.monto_cierre_sistema?.toFixed(2) ?? null,
      declarado: s.monto_cierre_declarado?.toFixed(2) ?? null,
      diferencia: s.diferencia?.toFixed(2) ?? null,
    }));
  }

  async liquidacion(actor: UsuarioSesion, id: number) {
    const s = await this.prisma.caja_sesion.findFirst({ where: { id: BigInt(id), caja: { sucursal_id: actor.sucursalId } } });
    if (!s) throw new NotFoundException('El turno de caja no existe en tu sucursal');
    if (this.soloPropias(actor) && s.usuario_id !== actor.sub) throw new ForbiddenException('Solo puedes ver la liquidación de tus turnos');
    const [resumen, arqueo, comprobantes] = await Promise.all([
      this.resumen(s.id),
      this.prisma.caja_arqueo.findMany({ where: { caja_sesion_id: s.id }, include: { metodo_pago: true }, orderBy: { metodo_pago_id: 'asc' } }),
      this.prisma.comprobante.findMany({ where: { caja_sesion_id: s.id }, orderBy: { id: 'asc' }, include: { tipo_comprobante: { select: { codigo: true, descripcion: true } } } }),
    ]);
    const porTipo = new Map<string, { tipo: string; cantidad: number; total: number }>();
    for (const c of comprobantes) {
      const x = porTipo.get(c.tipo_comprobante.codigo) ?? { tipo: c.tipo_comprobante.descripcion, cantidad: 0, total: 0 };
      porTipo.set(c.tipo_comprobante.codigo, { ...x, cantidad: x.cantidad + 1, total: x.total + Number(c.total) });
    }
    return {
      ...resumen,
      cierre: s.fecha_cierre,
      esperado: s.monto_cierre_sistema?.toFixed(2) ?? null,
      declarado: s.monto_cierre_declarado?.toFixed(2) ?? null,
      diferencia: s.diferencia?.toFixed(2) ?? null,
      arqueo: arqueo.map((a) => ({ metodo: a.metodo_pago.descripcion, esperado: a.esperado.toFixed(2), declarado: a.declarado.toFixed(2), diferencia: (a.diferencia ?? a.declarado.sub(a.esperado)).toFixed(2) })),
      comprobantesPorTipo: [...porTipo.values()].map((x) => ({ ...x, total: x.total.toFixed(2) })),
      comprobantes: comprobantes.map((c) => ({
        id: Number(c.id),
        numero: `${c.serie}-${String(c.numero).padStart(8, '0')}`,
        tipo: c.tipo_comprobante.descripcion,
        cliente: c.cliente_nombre,
        total: c.total.toFixed(2),
        hora: c.hora_emision.toISOString().slice(11, 16),
      })),
    };
  }
}
