import { BadRequestException, ForbiddenException, Injectable } from '@nestjs/common';
import { PrismaService } from '../../../prisma/prisma.service';
import type { UsuarioSesion } from '../../../common/usuario-actual.decorator';
import { OPERACION_POR_DEFECTO } from '../../hospedaje/domain/operacion';
import { desalojoYLimpieza } from '../domain/desalojo-limpieza';
import { agrupar, diasDe, fechaLima, horaLima, horasDentro, indicadores, Medida, periodoAnterior, rangoLima, ReglaReporteError, variacion } from '../domain/panel';

type Rango = { inicio: Date; fin: Date; dias: number };
const cent = (d: { toFixed(n: number): string }) => Math.round(Number(d.toFixed(2)) * 100);
const soles = (c: number) => (c / 100).toFixed(2);
const ETIQUETA_SUNAT: Record<string, string> = {
  PENDIENTE: 'Pendiente de envío', ENVIADO: 'Enviado', ACEPTADO: 'Aceptado', OBSERVADO: 'Aceptado con observaciones',
  RECHAZADO: 'Rechazado', ANULADO: 'Anulado', POR_ANULAR: 'Por anular', NO_APLICA: 'Interno (no va a SUNAT)',
};

/**
 * Panel gerencial (spec 2026-11-30): indicadores de gestión (RF-REP-09), ventas por periodo, canal, tipo de
 * habitación y comprobante (RF-REP-05/06), series temporales (RF-REP-07) y comprobantes por estado ante SUNAT
 * (RF-REP-10). Gerencia ve todas sus sucursales juntas o una por una (DT-001 §01).
 */
const signo = (c: { tipo_comprobante: { codigo: string } }) => (c.tipo_comprobante.codigo === 'NOTA_CREDITO' ? -1 : 1);

@Injectable()
export class PanelGerencialService {
  constructor(private readonly prisma: PrismaService) {}

  /** Sucursales que el usuario puede consultar: las asignadas. */
  private async alcance(actor: UsuarioSesion) {
    const asignadas = await this.prisma.usuario_sucursal.findMany({
      where: { usuario_id: actor.sub, sucursal: { activo: true } },
      include: { sucursal: { select: { id: true, nombre: true } } },
      orderBy: { sucursal_id: 'asc' },
    });
    return asignadas.map((a) => a.sucursal);
  }

  private async datos(sucursales: number[], r: Rango, ahora: Date) {
    const [comprobantes, estancias] = await Promise.all([
      this.prisma.comprobante.findMany({
        where: { sucursal_id: { in: sucursales }, fecha_emision: { gte: new Date(`${fechaLima(r.inicio)}T00:00:00Z`), lte: new Date(`${fechaLima(new Date(r.fin.getTime() - 1))}T00:00:00Z`) } },
        select: {
          sucursal_id: true, total: true, estado_sunat: true, fecha_emision: true, hora_emision: true,
          tipo_comprobante: { select: { codigo: true, descripcion: true } },
          comprobante_detalle: { select: { total: true, unidad_medida: { select: { codigo_sunat: true } } } },
          comprobante_pago: { select: { monto: true, metodo_pago: { select: { descripcion: true } } } },
        },
      }),
      this.prisma.estancia.findMany({
        where: { sucursal_id: { in: sucursales }, estado: { not: 'ANULADA' }, checkin_at: { lt: r.fin }, OR: [{ checkout_at: null }, { checkout_at: { gt: r.inicio } }] },
        select: {
          sucursal_id: true, checkin_at: true, checkout_at: true, checkout_previsto: true, cantidad_turnos: true, precio_unitario: true,
          canal_venta: { select: { nombre: true } }, turno: { select: { duracion_horas: true } },
          habitacion: { select: { tipo_habitacion: { select: { nombre: true } } } },
        },
      }),
    ]);
    // Hora de emisión como instante (fecha y hora de Lima): el periodo puede cortarse a una hora (comparar hoy con ayer a la misma hora)
    const emitido = (c: (typeof comprobantes)[number]) => Date.parse(`${c.fecha_emision.toISOString().slice(0, 10)}T${c.hora_emision.toISOString().slice(11, 19)}Z`) + 5 * 3_600_000;
    const enRango = comprobantes.filter((c) => emitido(c) >= r.inicio.getTime() && emitido(c) < r.fin.getTime());
    const validos = enRango.filter((c) => c.estado_sunat !== 'ANULADO');
    // Una estadía en curso ocupa hasta ahora
    const fin = (e: (typeof estancias)[number]) => e.checkout_at ?? (e.checkout_previsto < ahora ? e.checkout_previsto : ahora);
    const delPeriodo = estancias.filter((e) => e.checkin_at >= r.inicio);
    return { comprobantes: enRango, validos, estancias, delPeriodo, fin };
  }

  private medir(d: Awaited<ReturnType<PanelGerencialService['datos']>>, r: Rango, habitaciones: number): Medida {
    const terminadas = d.delPeriodo.filter((e) => e.checkout_at);
    return {
      // Una nota de crédito resta de lo vendido (vw_ventas, signo −1)
      ventas: d.validos.reduce((s, c) => s + signo(c) * cent(c.total), 0),
      hospedaje: d.validos.reduce((s, c) => s + signo(c) * c.comprobante_detalle.filter((x) => x.unidad_medida.codigo_sunat === 'ZZ').reduce((a, x) => a + cent(x.total), 0), 0),
      comprobantes: d.validos.filter((c) => !c.tipo_comprobante.codigo.startsWith('NOTA_')).length,
      estadias: d.delPeriodo.length,
      horasOcupadas: d.estancias.reduce((s, e) => s + horasDentro(e.checkin_at, d.fin(e), r), 0),
      horasEstadias: terminadas.reduce((s, e) => s + (e.checkout_at!.getTime() - e.checkin_at.getTime()) / 3_600_000, 0),
      estadiasTerminadas: terminadas.length,
      habitaciones,
      dias: r.dias,
    };
  }

  /**
   * Tiempos de desalojo y limpieza del periodo (observaciones 09/12). Los cambios de estado se leen desde poco
   * antes del periodo hasta dos días después: una limpieza que empieza al final del periodo termina fuera de él.
   */
  private async desalojoYLimpieza(ids: number[], r: Rango, ahora: Date) {
    const H = 3_600_000;
    const [estancias, cambios, habitaciones, operaciones] = await Promise.all([
      this.prisma.estancia.findMany({
        where: { sucursal_id: { in: ids }, estado: { not: 'ANULADA' }, checkout_at: { gte: r.inicio, lt: r.fin } },
        select: {
          sucursal_id: true, habitacion_id: true, checkout_previsto: true, checkout_at: true,
          habitacion: { select: { numero: true } },
          usuario_checkout: { select: { username: true } },
          estancia_huesped: { where: { es_titular: true }, select: { cliente: { select: { nombre_completo: true } } } },
        },
      }),
      this.prisma.habitacion_estado_historial.findMany({
        where: { habitacion: { sucursal_id: { in: ids } }, fecha_hora: { gte: new Date(r.inicio.getTime() - H), lt: new Date(r.fin.getTime() + 48 * H) } },
        // En orden de registro: varios cambios pueden caer en el mismo segundo
        orderBy: { id: 'asc' },
        select: { habitacion_id: true, fecha_hora: true, estado_nuevo: { select: { codigo: true } }, usuario: { select: { username: true } } },
      }),
      this.prisma.habitacion.findMany({ where: { sucursal_id: { in: ids } }, select: { id: true, numero: true, sucursal_id: true } }),
      this.prisma.sucursal_operacion.findMany({ where: { sucursal_id: { in: ids } }, select: { sucursal_id: true, minutos_limpieza: true } }),
    ]);
    const esperados = new Map(operaciones.map((o) => [o.sucursal_id, o.minutos_limpieza]));
    return desalojoYLimpieza(
      estancias.map((e) => ({
        sucursalId: e.sucursal_id, habitacionId: e.habitacion_id, numero: e.habitacion.numero,
        huesped: e.estancia_huesped[0]?.cliente.nombre_completo ?? null,
        previsto: e.checkout_previsto, real: e.checkout_at!, usuario: e.usuario_checkout?.username ?? null,
      })),
      cambios.map((c) => ({ habitacionId: c.habitacion_id, hacia: c.estado_nuevo.codigo, fecha: c.fecha_hora, usuario: c.usuario?.username ?? null })),
      new Map(habitaciones.map((h) => [h.id, { numero: h.numero, sucursalId: h.sucursal_id }])),
      (sucursalId) => esperados.get(sucursalId) ?? OPERACION_POR_DEFECTO.minutosLimpieza,
      r,
      ahora,
    );
  }

  async resumen(actor: UsuarioSesion, q: { desde: string; hasta: string; sucursal: 'todas' | number }) {
    let r: Rango;
    try {
      r = rangoLima(q.desde, q.hasta);
    } catch (e) {
      if (e instanceof ReglaReporteError) throw new BadRequestException(e.message);
      throw e;
    }
    const alcance = await this.alcance(actor);
    if (q.sucursal !== 'todas' && !alcance.some((s) => s.id === q.sucursal)) throw new ForbiddenException('No tienes asignada esa sucursal');
    const ids = q.sucursal === 'todas' ? alcance.map((s) => s.id) : [q.sucursal];
    const ahora = new Date();
    // Si el periodo llega a hoy, se mide hasta ahora y el anterior se corta a la misma hora: el día en curso no se
    // compara contra días completos
    const corte = ahora < r.fin ? ahora : null;
    const medido: Rango = corte ? { inicio: r.inicio, fin: corte, dias: (corte.getTime() - r.inicio.getTime()) / 86_400_000 } : r;
    const antCompleto = periodoAnterior(r);
    const ant: Rango = corte ? { inicio: antCompleto.inicio, fin: new Date(antCompleto.inicio.getTime() + (corte.getTime() - r.inicio.getTime())), dias: medido.dias } : antCompleto;
    const habitaciones = await this.prisma.habitacion.groupBy({ by: ['sucursal_id'], where: { sucursal_id: { in: ids }, activo: true }, _count: { _all: true } });
    const habsDe = (suc: number[]) => habitaciones.filter((h) => suc.includes(h.sucursal_id)).reduce((s, h) => s + h._count._all, 0);
    const [actual, anterior] = await Promise.all([this.datos(ids, medido, ahora), this.datos(ids, ant, ahora)]);
    const iActual = indicadores(this.medir(actual, medido, habsDe(ids)));
    const iAnterior = indicadores(this.medir(anterior, ant, habsDe(ids)));
    const comparar = Object.fromEntries(Object.keys(iActual).map((k) => [k, variacion(iActual[k as keyof typeof iActual], iAnterior[k as keyof typeof iAnterior])]));

    // Serie diaria: ventas y estadías de cada día del periodo
    const porDia = new Map(diasDe(r).map((f) => [f, { fecha: f, ventas: 0, estadias: 0 }]));
    // fecha_emision es la fecha de Lima guardada como fecha
    for (const c of actual.validos) {
      const x = porDia.get(c.fecha_emision.toISOString().slice(0, 10));
      if (x) x.ventas += signo(c) * cent(c.total);
    }
    for (const e of actual.delPeriodo) {
      const x = porDia.get(fechaLima(e.checkin_at));
      if (x) x.estadias += 1;
    }

    const importe = (e: (typeof actual.delPeriodo)[number]) => cent(e.precio_unitario) * e.cantidad_turnos;
    const turnoDe = (e: (typeof actual.delPeriodo)[number]) => (e.turno.duracion_horas === 24 ? 'Noche' : `${e.turno.duracion_horas} h`);
    const llegadasPorHora = Array.from({ length: 24 }, (_, h) => ({ hora: h, estadias: 0 }));
    for (const e of actual.delPeriodo) llegadasPorHora[horaLima(e.checkin_at)].estadias += 1;

    const pagos = actual.validos.flatMap((c) => c.comprobante_pago);
    const porSucursal = await Promise.all(
      alcance.filter((s) => ids.includes(s.id)).map(async (s) => {
        const d = { ...actual, validos: actual.validos.filter((c) => c.sucursal_id === s.id), estancias: actual.estancias.filter((e) => e.sucursal_id === s.id), delPeriodo: actual.delPeriodo.filter((e) => e.sucursal_id === s.id) };
        const i = indicadores(this.medir(d, medido, habsDe([s.id])));
        return { id: s.id, nombre: s.nombre, habitaciones: habsDe([s.id]), ventas: soles(i.ventas), estadias: i.estadias, ocupacion: i.ocupacion, tarifaMedia: soles(i.tarifaMedia), revpar: soles(i.revpar) };
      }),
    );
    const tiempos = await this.desalojoYLimpieza(ids, medido, ahora);
    const cajas = await this.prisma.caja_sesion.findMany({
      where: { caja: { sucursal_id: { in: ids } }, estado: 'CERRADA', fecha_cierre: { gte: r.inicio, lt: r.fin } },
      select: { diferencia: true },
    });

    const aSoles = (x: { clave: string; total: number; cantidad: number }) => ({ nombre: x.clave, total: soles(x.total), cantidad: x.cantidad });
    return {
      periodo: {
        desde: q.desde, hasta: q.hasta, dias: r.dias,
        anterior: { desde: fechaLima(ant.inicio), hasta: fechaLima(new Date(ant.fin.getTime() - 1)) },
        // Hora de Lima a la que se cortan ambos periodos (null si el periodo ya terminó)
        corte: corte ? new Date(corte.getTime() - 5 * 3_600_000).toISOString().slice(11, 16) : null,
      },
      sucursal: q.sucursal,
      sucursales: alcance,
      generado: ahora.toISOString(),
      indicadores: {
        ...iActual,
        ventas: soles(iActual.ventas), hospedaje: soles(iActual.hospedaje), ticketPromedio: soles(iActual.ticketPromedio), tarifaMedia: soles(iActual.tarifaMedia), revpar: soles(iActual.revpar),
        habitaciones: habsDe(ids),
      },
      variacion: comparar,
      serieDiaria: [...porDia.values()].map((x) => ({ ...x, ventas: soles(x.ventas) })),
      llegadasPorHora,
      porMetodo: agrupar(pagos, (p) => p.metodo_pago.descripcion, (p) => cent(p.monto)).map(aSoles),
      porCanal: agrupar(actual.delPeriodo, (e) => e.canal_venta.nombre, importe).map(aSoles),
      porTipoHabitacion: agrupar(actual.delPeriodo, (e) => e.habitacion.tipo_habitacion.nombre, importe).map(aSoles),
      porTurno: agrupar(actual.delPeriodo, turnoDe, () => 0).sort((a, b) => b.cantidad - a.cantidad).map((x) => ({ nombre: x.clave, cantidad: x.cantidad })),
      porComprobante: agrupar(actual.validos, (c) => c.tipo_comprobante.descripcion, (c) => cent(c.total)).map(aSoles),
      sunat: agrupar(actual.comprobantes, (c) => c.estado_sunat, (c) => cent(c.total)).map((x) => ({ estado: x.clave, nombre: ETIQUETA_SUNAT[x.clave] ?? x.clave, total: soles(x.total), cantidad: x.cantidad })),
      porSucursal,
      tiempos,
      cajas: { cerradas: cajas.length, cuadradas: cajas.filter((c) => Number(c.diferencia ?? 0) === 0).length, diferencia: cajas.reduce((s, c) => s + Number(c.diferencia ?? 0), 0).toFixed(2) },
    };
  }
}
