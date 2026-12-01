import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { UsuarioSesion } from '../../../common/usuario-actual.decorator';
import { PrismaService } from '../../../prisma/prisma.service';
import { AuditoriaService } from '../../auditoria/application/auditoria.service';
import { armarArqueo, contarEfectivo, esperadoPorMetodo, normalizarNombreCaja, ReglaCajaError, validarJustificacion, validarRevision, validarSustento } from '../domain/arqueo';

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
    d: { sesionId: bigint; concepto: ConceptoCaja; metodoPagoId: number; monto: Prisma.Decimal | string | number; usuarioId: number; reservaId?: bigint | null; comprobantePagoId?: bigint | null; descripcion?: string | null; documento?: string | null },
  ) {
    const concepto = await tx.concepto_movimiento.findUniqueOrThrow({ where: { ambito_codigo: { ambito: 'CAJA', codigo: d.concepto } } });
    return tx.caja_movimiento.create({
      data: {
        caja_sesion_id: d.sesionId, concepto_movimiento_id: concepto.id, metodo_pago_id: d.metodoPagoId, monto: new Prisma.Decimal(d.monto),
        usuario_id: d.usuarioId, reserva_id: d.reservaId ?? null, comprobante_pago_id: d.comprobantePagoId ?? null, descripcion: d.descripcion ?? null, documento: d.documento ?? null,
      },
    });
  }

  metodos() {
    return this.prisma.metodo_pago.findMany({ where: { activo: true }, select: { id: true, codigo: true, descripcion: true, es_efectivo: true }, orderBy: { id: 'asc' } });
  }

  /** Estado de la caja de la sucursal: sesión abierta con sus movimientos y totales por método. */
  async actual(actor: UsuarioSesion) {
    const cajas = (await this.prisma.caja.findMany({ where: { sucursal_id: actor.sucursalId, activo: true }, select: { id: true, nombre: true, fondo_fijo: true } })).map((c) => ({ id: c.id, nombre: c.nombre, fondoFijo: c.fondo_fijo.toFixed(2) }));
    const s = await this.sesionAbierta(this.prisma, actor.sucursalId);
    const ultima = await this.prisma.caja_sesion.findFirst({
      where: { estado: 'CERRADA', caja: { sucursal_id: actor.sucursalId } },
      orderBy: { fecha_cierre: 'desc' },
      include: { usuario: { select: { nombres: true, apellidos: true } } },
    });
    return {
      cajas,
      sesion: s ? await this.resumen(s.id, actor) : null,
      ultimoCierre: ultima
        ? { id: Number(ultima.id), cierre: ultima.fecha_cierre, esperado: ultima.monto_cierre_sistema?.toFixed(2), declarado: ultima.monto_cierre_declarado?.toFixed(2), diferencia: ultima.diferencia?.toFixed(2), usuario: `${ultima.usuario.nombres} ${ultima.usuario.apellidos}` }
        : null,
    };
  }

  /**
   * Resumen del turno. Cierre a ciegas (observaciones de gerencia D9): con el turno abierto, quien no supervisa caja no
   * ve el efectivo esperado ni los totales por método; cuenta sin saber cuánto «debería» haber.
   */
  async resumen(sesionId: bigint, actor?: UsuarioSesion) {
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
    const ciego = !!actor && s.estado === 'ABIERTA' && !actor.permisos.includes('caja.supervisar');
    return {
      id: Number(s.id),
      ciego,
      caja: s.caja,
      usuario: `${s.usuario.nombres} ${s.usuario.apellidos}`,
      apertura: s.fecha_apertura,
      montoApertura: s.monto_apertura.toFixed(2),
      estado: s.estado,
      efectivoEsperado: ciego ? null : efectivo.toFixed(2),
      porMetodo: [...porMetodo.entries()].map(([codigo, f]) => ({ codigo, metodoPagoId: f.id, metodo: f.metodo, efectivo: f.efectivo, ingresos: ciego ? null : f.ingresos.toFixed(2), egresos: ciego ? null : f.egresos.toFixed(2) })),
      movimientos: s.caja_movimiento.map((m) => ({
        id: Number(m.id),
        fecha: m.fecha_hora,
        concepto: m.concepto_movimiento.descripcion,
        codigo: m.concepto_movimiento.codigo,
        tipo: m.concepto_movimiento.tipo_movimiento.signo > 0 ? 'INGRESO' : 'EGRESO',
        metodo: m.metodo_pago.descripcion,
        monto: m.monto.toFixed(2),
        descripcion: m.descripcion,
        documento: m.documento,
        reserva: m.reserva?.codigo ?? null,
        usuario: m.usuario.username,
      })),
    };
  }

  /** Abre el turno con el fondo fijo de la caja: recepción no elige el monto (pedido de gerencia 1/12). */
  async abrir(actor: UsuarioSesion, d: { cajaId?: number }) {
    const caja = await this.prisma.caja.findFirst({ where: { sucursal_id: actor.sucursalId, activo: true, ...(d.cajaId && { id: d.cajaId }) }, orderBy: { id: 'asc' } });
    if (!caja) throw new BadRequestException('La sucursal no tiene una caja activa');
    if (await this.sesionAbierta(this.prisma, actor.sucursalId)) throw new ConflictException('Ya hay una caja abierta en la sucursal');
    try {
      const s = await this.prisma.$transaction(async (tx) => {
        const nueva = await tx.caja_sesion.create({ data: { caja_id: caja.id, usuario_id: actor.sub, monto_apertura: caja.fondo_fijo } });
        await this.auditoria.registrar(tx, { accion: 'caja.abrir', tabla: 'caja_sesion', registroId: nueva.id, despues: { caja: caja.nombre, monto: caja.fondo_fijo.toFixed(2) } });
        return nueva;
      });
      return this.resumen(s.id, actor);
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw new ConflictException('Esa caja ya está abierta');
      throw e;
    }
  }

  /** Gasto, retiro o ingreso de fondos en efectivo durante el turno. */
  async movimientoManual(actor: UsuarioSesion, d: { concepto: (typeof CONCEPTOS_MANUALES)[number]; monto: number; descripcion: string; documento?: string | null }) {
    if (!(d.monto > 0)) throw new BadRequestException('El monto debe ser mayor que cero');
    let documento: string | null;
    try {
      documento = validarSustento(d.concepto, d.documento);
    } catch (e) {
      if (e instanceof ReglaCajaError) throw new BadRequestException(e.message);
      throw e;
    }
    const efectivo = await this.prisma.metodo_pago.findUniqueOrThrow({ where: { codigo: 'EFECTIVO' } });
    const s = await this.exigirSesion(this.prisma, actor.sucursalId);
    await this.prisma.$transaction(async (tx) => {
      const m = await this.registrar(tx, { sesionId: s.id, concepto: d.concepto, metodoPagoId: efectivo.id, monto: d.monto.toFixed(2), usuarioId: actor.sub, descripcion: d.descripcion.trim(), documento });
      await this.auditoria.registrar(tx, { accion: 'caja.movimiento', tabla: 'caja_movimiento', registroId: m.id, despues: { concepto: d.concepto, monto: d.monto, descripcion: d.descripcion, documento } });
    });
    return this.resumen(s.id, actor);
  }

  /**
   * Cierre con arqueo formal (S-13 D10 y observaciones de gerencia D8–D10): el efectivo se cuenta por denominación (su
   * suma es lo declarado), cada otro método se declara contra lo esperado y, si algo no cuadra, se justifica. El turno
   * queda pendiente de la revisión del supervisor.
   */
  async cerrar(
    actor: UsuarioSesion,
    d: { conteo: Array<{ denominacion: number; cantidad: number }>; declarados?: Array<{ metodoPagoId: number; monto: number }>; justificacion?: string | null },
  ) {
    const declarados = d.declarados ?? [];
    const s = await this.exigirSesion(this.prisma, actor.sucursalId);
    const metodos = await this.prisma.metodo_pago.findMany({ where: { activo: true } });
    const efectivo = metodos.find((m) => m.codigo === 'EFECTIVO') ?? metodos.find((m) => m.es_efectivo)!;
    if (declarados.some((x) => x.metodoPagoId === efectivo.id)) throw new BadRequestException('El efectivo se declara contando billetes y monedas');
    try {
      const contado = contarEfectivo(d.conteo);
      const montoDeclarado = (contado.centimos / 100).toFixed(2);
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
        const otros = armarArqueo(esperado, declarados.map((x) => ({ metodoPagoId: x.metodoPagoId, centimos: Math.round(x.monto * 100) })), metodos.map((m) => m.id));
        const justificacion = validarJustificacion([contado.centimos - (esperado.get(efectivo.id) ?? 0), ...otros.map((a) => a.diferencia)], d.justificacion);
        await tx.$executeRaw`CALL sp_cerrar_caja(${s.id}, ${montoDeclarado})`;
        const c = await tx.caja_sesion.update({ where: { id: s.id }, data: { observaciones: justificacion, revision_estado: 'PENDIENTE' } });
        await tx.caja_arqueo.createMany({
          data: [
            { caja_sesion_id: s.id, metodo_pago_id: efectivo.id, esperado: c.monto_cierre_sistema ?? new Prisma.Decimal(0), declarado: new Prisma.Decimal(montoDeclarado) },
            ...otros.map((a) => ({ caja_sesion_id: s.id, metodo_pago_id: a.metodoPagoId, esperado: new Prisma.Decimal((a.esperado / 100).toFixed(2)), declarado: new Prisma.Decimal((a.declarado / 100).toFixed(2)) })),
          ],
        });
        if (contado.filas.length) {
          await tx.caja_arqueo_denominacion.createMany({ data: contado.filas.map((f) => ({ caja_sesion_id: s.id, denominacion: new Prisma.Decimal(f.denominacion.toFixed(2)), cantidad: f.cantidad })) });
        }
        await this.auditoria.registrar(tx, {
          accion: 'caja.cerrar',
          tabla: 'caja_sesion',
          registroId: s.id,
          despues: {
            esperado: c.monto_cierre_sistema,
            declarado: c.monto_cierre_declarado,
            diferencia: c.diferencia,
            conteo: contado.filas,
            otros: otros.map((a) => ({ metodo: a.metodoPagoId, esperado: a.esperado / 100, declarado: a.declarado / 100 })),
            justificacion,
          },
        });
      });
    } catch (e) {
      if (e instanceof ReglaCajaError) throw new BadRequestException(e.message);
      throw e;
    }
    const r = await this.resumen(s.id);
    const c = await this.prisma.caja_sesion.findUniqueOrThrow({ where: { id: s.id } });
    return { ...r, cierre: c.fecha_cierre, esperado: c.monto_cierre_sistema?.toFixed(2), declarado: c.monto_cierre_declarado?.toFixed(2), diferencia: c.diferencia?.toFixed(2), justificacion: c.observaciones };
  }

  /** Revisión del supervisor (D12): conforme es definitivo; observada lleva comentario y puede pasar luego a conforme. */
  async revisar(actor: UsuarioSesion, id: number, d: { estado: 'CONFORME' | 'OBSERVADA'; comentario?: string | null }) {
    const s = await this.prisma.caja_sesion.findFirst({ where: { id: BigInt(id), caja: { sucursal_id: actor.sucursalId } } });
    if (!s) throw new NotFoundException('El turno de caja no existe en tu sucursal');
    let comentario: string | null;
    try {
      comentario = validarRevision({ cerrado: s.estado === 'CERRADA', cajeroId: s.usuario_id, revision: s.revision_estado }, actor.sub, d.estado, d.comentario);
    } catch (e) {
      if (e instanceof ReglaCajaError) throw new ConflictException(e.message);
      throw e;
    }
    await this.prisma.$transaction(async (tx) => {
      // La fila se bloquea para que dos supervisores no la revisen a la vez
      await tx.$queryRaw`SELECT id FROM caja_sesion WHERE id = ${s.id} FOR UPDATE`;
      const actual = await tx.caja_sesion.findUniqueOrThrow({ where: { id: s.id } });
      if (actual.revision_estado === 'CONFORME') throw new ConflictException('La liquidación ya tiene conformidad y no se modifica');
      await tx.caja_sesion.update({ where: { id: s.id }, data: { revision_estado: d.estado, revisado_por: actor.sub, revisado_at: new Date(), revision_comentario: comentario } });
      await this.auditoria.registrar(tx, {
        accion: 'caja.revisar',
        tabla: 'caja_sesion',
        registroId: s.id,
        antes: { estado: actual.revision_estado, comentario: actual.revision_comentario },
        despues: { estado: d.estado, comentario },
      });
    });
    return this.liquidacion(actor, id);
  }

  // ── Cajas físicas (RF-CAJ-01, spec S-13 D9) ───────────────────

  async cajas(sucursalId: number) {
    const filas = await this.prisma.caja.findMany({
      where: { sucursal_id: sucursalId },
      orderBy: { id: 'asc' },
      include: { caja_sesion: { where: { estado: 'ABIERTA' }, select: { id: true } }, _count: { select: { caja_sesion: true } } },
    });
    return filas.map((c) => ({ id: c.id, nombre: c.nombre, fondoFijo: c.fondo_fijo.toFixed(2), activo: c.activo, abierta: c.caja_sesion.length > 0, turnos: c._count.caja_sesion }));
  }

  async crearCaja(sucursalId: number, nombre: string, fondoFijo = 100) {
    let n: string;
    try {
      n = normalizarNombreCaja(nombre);
    } catch (e) {
      if (e instanceof ReglaCajaError) throw new BadRequestException(e.message);
      throw e;
    }
    try {
      const c = await this.prisma.$transaction(async (tx) => {
        const caja = await tx.caja.create({ data: { sucursal_id: sucursalId, nombre: n, fondo_fijo: new Prisma.Decimal(fondoFijo.toFixed(2)) } });
        await this.auditoria.registrar(tx, { accion: 'caja.crear', tabla: 'caja', registroId: caja.id, despues: { nombre: n, fondoFijo: fondoFijo.toFixed(2) } });
        return caja;
      });
      return { id: c.id, nombre: c.nombre, fondoFijo: c.fondo_fijo.toFixed(2), activo: c.activo, abierta: false, turnos: 0 };
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw new ConflictException(`Ya existe la caja «${n}» en esta sucursal`);
      throw e;
    }
  }

  /** El fondo fijo nuevo rige desde el próximo turno; el turno abierto conserva el suyo. */
  async editarCaja(sucursalId: number, id: number, d: { nombre?: string; activo?: boolean; fondoFijo?: number }) {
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
        const despues = await tx.caja.update({ where: { id }, data: { ...(nombre !== undefined && { nombre }), ...(d.activo !== undefined && { activo: d.activo }), ...(d.fondoFijo !== undefined && { fondo_fijo: new Prisma.Decimal(d.fondoFijo.toFixed(2)) }) } });
        await this.auditoria.registrar(tx, { accion: 'caja.editar', tabla: 'caja', registroId: id, antes, despues });
      });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw new ConflictException(`Ya existe la caja «${nombre}» en esta sucursal`);
      throw e;
    }
    return (await this.cajas(sucursalId)).find((c) => c.id === id);
  }

  // ── Turnos anteriores y liquidación (RF-CAJ-07, spec S-13 D11) ─

  /** Quien no tiene reporte.ver ni supervisa caja solo ve sus propios turnos. */
  private soloPropias(actor: UsuarioSesion) {
    return !actor.permisos.includes('reporte.ver') && !actor.permisos.includes('caja.supervisar');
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
      revision: s.revision_estado,
    }));
  }

  /**
   * Lo que justifica el dinero de uno o varios turnos (D13–D14): ingresos por concepto, ventas por rubro, egresos con su
   * sustento, comprobantes por serie (del–al) y totales por método.
   */
  private async detalleTurnos(sesionIds: bigint[]) {
    const [movs, comprobantes] = await Promise.all([
      this.prisma.caja_movimiento.findMany({
        where: { caja_sesion_id: { in: sesionIds } },
        orderBy: { fecha_hora: 'asc' },
        include: { metodo_pago: true, concepto_movimiento: { include: { tipo_movimiento: true } }, usuario: { select: { username: true } } },
      }),
      this.prisma.comprobante.findMany({
        where: { caja_sesion_id: { in: sesionIds } },
        orderBy: [{ serie: 'asc' }, { numero: 'asc' }],
        include: { tipo_comprobante: { select: { codigo: true, descripcion: true } }, comprobante_detalle: { select: { producto_id: true, estancia_id: true, total: true } } },
      }),
    ]);
    const suma = (m: Map<string, number>, k: string, v: number) => m.set(k, (m.get(k) ?? 0) + v);

    const ingresos = new Map<string, number>();
    const metodos = new Map<string, { metodo: string; efectivo: boolean; ingresos: number; egresos: number }>();
    const egresos: Array<{ fecha: Date; concepto: string; descripcion: string | null; documento: string | null; usuario: string; monto: string }> = [];
    for (const m of movs) {
      const signo = m.concepto_movimiento.tipo_movimiento.signo;
      const cent = Math.round(Number(m.monto) * 100);
      const f = metodos.get(m.metodo_pago.codigo) ?? { metodo: m.metodo_pago.descripcion, efectivo: m.metodo_pago.es_efectivo, ingresos: 0, egresos: 0 };
      if (signo > 0) {
        f.ingresos += cent;
        suma(ingresos, m.concepto_movimiento.descripcion, cent);
      } else {
        f.egresos += cent;
        egresos.push({ fecha: m.fecha_hora, concepto: m.concepto_movimiento.descripcion, descripcion: m.descripcion, documento: m.documento, usuario: m.usuario.username, monto: m.monto.toFixed(2) });
      }
      metodos.set(m.metodo_pago.codigo, f);
    }

    const rubros = new Map<string, number>();
    const series = new Map<string, { serie: string; tipo: string; desde: number; hasta: number; cantidad: number; anulados: number; total: number }>();
    for (const c of comprobantes) {
      const anulado = c.estado_sunat === 'ANULADO';
      const x = series.get(c.serie) ?? { serie: c.serie, tipo: c.tipo_comprobante.descripcion, desde: c.numero, hasta: c.numero, cantidad: 0, anulados: 0, total: 0 };
      x.desde = Math.min(x.desde, c.numero);
      x.hasta = Math.max(x.hasta, c.numero);
      x.cantidad += 1;
      if (anulado) x.anulados += 1;
      else x.total += Math.round(Number(c.total) * 100);
      series.set(c.serie, x);
      if (anulado) continue;
      let lineas = 0;
      for (const l of c.comprobante_detalle) {
        const cent = Math.round(Number(l.total) * 100);
        lineas += cent;
        suma(rubros, l.producto_id ? 'Consumos y tiendita' : 'Hospedaje', cent);
      }
      const descuento = lineas - Math.round(Number(c.total) * 100);
      if (descuento > 0) suma(rubros, 'Descuentos', -descuento);
    }
    const soles = (c: number) => (c / 100).toFixed(2);
    const num = (n: number) => String(n).padStart(8, '0');
    return {
      porMetodo: [...metodos.entries()].map(([codigo, f]) => ({ codigo, metodo: f.metodo, efectivo: f.efectivo, ingresos: soles(f.ingresos), egresos: soles(f.egresos), neto: soles(f.ingresos - f.egresos) })),
      ingresosPorConcepto: [...ingresos.entries()].map(([concepto, c]) => ({ concepto, monto: soles(c) })),
      ventasPorRubro: [...rubros.entries()].map(([rubro, c]) => ({ rubro, monto: soles(c) })),
      egresos,
      comprobantesPorSerie: [...series.values()].map((x) => ({ serie: x.serie, tipo: x.tipo, desde: `${x.serie}-${num(x.desde)}`, hasta: `${x.serie}-${num(x.hasta)}`, cantidad: x.cantidad, anulados: x.anulados, total: soles(x.total) })),
      comprobantes: comprobantes.map((c) => ({
        id: Number(c.id),
        numero: `${c.serie}-${num(c.numero)}`,
        tipo: c.tipo_comprobante.descripcion,
        cliente: c.cliente_nombre,
        total: c.total.toFixed(2),
        estado: c.estado_sunat,
        hora: c.hora_emision.toISOString().slice(11, 16),
      })),
    };
  }

  private async encabezado(sucursalId: number) {
    const s = await this.prisma.sucursal.findUniqueOrThrow({ where: { id: sucursalId }, include: { empresa: { select: { razon_social: true, ruc: true } } } });
    return { empresa: s.empresa.razon_social, ruc: s.empresa.ruc, sucursal: s.nombre };
  }

  async liquidacion(actor: UsuarioSesion, id: number) {
    const s = await this.prisma.caja_sesion.findFirst({
      where: { id: BigInt(id), caja: { sucursal_id: actor.sucursalId } },
      include: {
        caja_arqueo_denominacion: { orderBy: { denominacion: 'desc' } },
        revisado_por_ref: { select: { nombres: true, apellidos: true } },
        usuario: { select: { nombres: true, apellidos: true } },
      },
    });
    if (!s) throw new NotFoundException('El turno de caja no existe en tu sucursal');
    if (this.soloPropias(actor) && s.usuario_id !== actor.sub) throw new ForbiddenException('Solo puedes ver la liquidación de tus turnos');
    const [resumen, arqueo, detalle, cab] = await Promise.all([
      this.resumen(s.id, actor),
      this.prisma.caja_arqueo.findMany({ where: { caja_sesion_id: s.id }, include: { metodo_pago: true }, orderBy: { metodo_pago_id: 'asc' } }),
      this.detalleTurnos([s.id]),
      this.encabezado(actor.sucursalId),
    ]);
    const efectivo = detalle.porMetodo.find((m) => m.efectivo);
    const comprobantesPorTipo = new Map<string, { tipo: string; cantidad: number; total: number }>();
    for (const c of detalle.comprobantes.filter((x) => x.estado !== 'ANULADO')) {
      const x = comprobantesPorTipo.get(c.tipo) ?? { tipo: c.tipo, cantidad: 0, total: 0 };
      comprobantesPorTipo.set(c.tipo, { ...x, cantidad: x.cantidad + 1, total: x.total + Math.round(Number(c.total) * 100) });
    }
    return {
      ...resumen,
      ...cab,
      numero: `LIQ-${String(s.id).padStart(6, '0')}`,
      cierre: s.fecha_cierre,
      esperado: s.monto_cierre_sistema?.toFixed(2) ?? null,
      declarado: s.monto_cierre_declarado?.toFixed(2) ?? null,
      diferencia: s.diferencia?.toFixed(2) ?? null,
      justificacion: s.observaciones,
      resumenEfectivo: resumen.ciego
        ? null
        : { fondo: s.monto_apertura.toFixed(2), ingresos: efectivo?.ingresos ?? '0.00', egresos: efectivo?.egresos ?? '0.00', esperado: s.monto_cierre_sistema?.toFixed(2) ?? resumen.efectivoEsperado },
      denominaciones: s.caja_arqueo_denominacion.map((x) => ({ denominacion: x.denominacion.toFixed(2), tipo: Number(x.denominacion) >= 10 ? 'BILLETE' : 'MONEDA', cantidad: x.cantidad, subtotal: (x.subtotal ?? x.denominacion.mul(x.cantidad)).toFixed(2) })),
      arqueo: arqueo.map((a) => ({ metodo: a.metodo_pago.descripcion, esperado: a.esperado.toFixed(2), declarado: a.declarado.toFixed(2), diferencia: (a.diferencia ?? a.declarado.sub(a.esperado)).toFixed(2) })),
      ingresosPorConcepto: resumen.ciego ? [] : detalle.ingresosPorConcepto,
      ventasPorRubro: detalle.ventasPorRubro,
      egresos: detalle.egresos,
      comprobantesPorSerie: detalle.comprobantesPorSerie,
      comprobantesPorTipo: [...comprobantesPorTipo.values()].map((x) => ({ ...x, total: (x.total / 100).toFixed(2) })),
      comprobantes: detalle.comprobantes,
      revision: s.revision_estado
        ? {
            estado: s.revision_estado,
            revisor: s.revisado_por_ref ? `${s.revisado_por_ref.nombres} ${s.revisado_por_ref.apellidos}` : null,
            fecha: s.revisado_at,
            comentario: s.revision_comentario,
            puedoRevisar: actor.permisos.includes('caja.supervisar') && s.usuario_id !== actor.sub && s.revision_estado !== 'CONFORME',
          }
        : null,
    };
  }

  /** Liquidación diaria (D14): todos los turnos que abrieron ese día de Lima, con el dinero del día justificado. */
  async liquidacionDiaria(actor: UsuarioSesion, fecha: string) {
    const inicio = new Date(`${fecha}T00:00:00-05:00`);
    const fin = new Date(inicio.getTime() + 86_400_000);
    const turnos = await this.prisma.caja_sesion.findMany({
      where: { caja: { sucursal_id: actor.sucursalId }, fecha_apertura: { gte: inicio, lt: fin } },
      orderBy: { fecha_apertura: 'asc' },
      include: { caja: { select: { nombre: true } }, usuario: { select: { nombres: true, apellidos: true } }, revisado_por_ref: { select: { nombres: true, apellidos: true } } },
    });
    const [detalle, cab] = await Promise.all([this.detalleTurnos(turnos.map((t) => t.id)), this.encabezado(actor.sucursalId)]);
    const sumar = (f: (t: (typeof turnos)[number]) => Prisma.Decimal | null) => turnos.reduce((a, t) => a + Math.round(Number(f(t) ?? 0) * 100), 0);
    const cerrados = turnos.filter((t) => t.estado === 'CERRADA');
    return {
      ...cab,
      fecha,
      turnos: turnos.map((t) => ({
        id: Number(t.id),
        numero: `LIQ-${String(t.id).padStart(6, '0')}`,
        caja: t.caja.nombre,
        cajero: `${t.usuario.nombres} ${t.usuario.apellidos}`,
        apertura: t.fecha_apertura,
        cierre: t.fecha_cierre,
        estado: t.estado,
        fondo: t.monto_apertura.toFixed(2),
        esperado: t.monto_cierre_sistema?.toFixed(2) ?? null,
        declarado: t.monto_cierre_declarado?.toFixed(2) ?? null,
        diferencia: t.diferencia?.toFixed(2) ?? null,
        justificacion: t.observaciones,
        revision: t.revision_estado,
        revisor: t.revisado_por_ref ? `${t.revisado_por_ref.nombres} ${t.revisado_por_ref.apellidos}` : null,
      })),
      totales: {
        turnos: turnos.length,
        abiertos: turnos.length - cerrados.length,
        pendientesRevision: turnos.filter((t) => t.revision_estado === 'PENDIENTE' || t.revision_estado === 'OBSERVADA').length,
        fondos: (sumar((t) => t.monto_apertura) / 100).toFixed(2),
        efectivoEsperado: (cerrados.reduce((a, t) => a + Math.round(Number(t.monto_cierre_sistema ?? 0) * 100), 0) / 100).toFixed(2),
        efectivoContado: (cerrados.reduce((a, t) => a + Math.round(Number(t.monto_cierre_declarado ?? 0) * 100), 0) / 100).toFixed(2),
        diferencia: (cerrados.reduce((a, t) => a + Math.round(Number(t.diferencia ?? 0) * 100), 0) / 100).toFixed(2),
        ventas: detalle.comprobantesPorSerie.reduce((a, x) => a + Number(x.total), 0).toFixed(2),
      },
      porMetodo: detalle.porMetodo,
      ingresosPorConcepto: detalle.ingresosPorConcepto,
      ventasPorRubro: detalle.ventasPorRubro,
      egresos: detalle.egresos,
      comprobantesPorSerie: detalle.comprobantesPorSerie,
    };
  }
}
