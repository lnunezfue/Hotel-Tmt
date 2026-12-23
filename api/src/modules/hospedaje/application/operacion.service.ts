import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import { PrismaService } from '../../../prisma/prisma.service';
import { AuditoriaService } from '../../auditoria/application/auditoria.service';
import { AvisosTablero } from './avisos-tablero.service';
import { Franja, minutosDe, Operacion, OPERACION_POR_DEFECTO, ReglaOperacionError, validarFranjas, validarMinutosLimpieza } from '../domain/operacion';

const aHora = (t: Date) => t.toISOString().slice(11, 16);
const aTime = (h: string) => new Date(`1970-01-01T${h}:00Z`);

/** Cómo trabaja la sucursal (spec 2026-11-26 operación real): cobro al ingreso, consumos, limpieza, salida de la noche y franjas. */
@Injectable()
export class OperacionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditoria: AuditoriaService,
    private readonly avisos: AvisosTablero,
  ) {}

  async obtener(sucursalId: number): Promise<Operacion & { configurada: boolean }> {
    const [op, franjas] = await Promise.all([
      this.prisma.sucursal_operacion.findUnique({ where: { sucursal_id: sucursalId } }),
      this.prisma.sucursal_franja_salida.findMany({
        where: { sucursal_id: sucursalId },
        orderBy: [{ desde: 'asc' }, { id: 'asc' }],
        include: { turnos: { include: { turno: { select: { duracion_horas: true } } }, orderBy: { turno_id: 'asc' } } },
      }),
    ]);
    if (!op) return { ...OPERACION_POR_DEFECTO, configurada: false };
    return {
      configurada: true,
      cobroAlIngreso: op.cobro_al_ingreso,
      vendeConsumos: op.vende_consumos,
      minutosLimpieza: op.minutos_limpieza,
      horaSalidaNoche: aHora(op.hora_salida_noche),
      turnoSugeridoId: op.turno_sugerido_id,
      franjas: franjas.map((f) => ({
        nombre: f.nombre, desde: aHora(f.desde), hasta: aHora(f.hasta), salidaMaxima: aHora(f.salida_maxima), diasDespues: f.dias_despues,
        turnoIds: f.turnos.map((t) => t.turno_id), horas: f.turnos.map((t) => t.turno.duracion_horas),
      })),
    };
  }

  /** La sucursal vende productos a las habitaciones. Se lee aparte porque lo consulta cada cargo. */
  async vendeConsumos(sucursalId: number): Promise<boolean> {
    const op = await this.prisma.sucursal_operacion.findUnique({ where: { sucursal_id: sucursalId }, select: { vende_consumos: true } });
    return op?.vende_consumos ?? OPERACION_POR_DEFECTO.vendeConsumos;
  }

  async exigirTiendita(sucursalId: number): Promise<void> {
    if (!(await this.vendeConsumos(sucursalId))) throw new ConflictException('La tiendita está desactivada en esta sucursal');
  }

  /**
   * Activa o desactiva la tiendita sin tocar el resto de la operación: así funciona aunque el turno sugerido o el de una
   * franja ya no esté activo. Sin operación guardada no hay dónde anotarlo y crear la fila cambiaría las reglas de salida.
   */
  async activarTiendita(sucursalId: number, activa: boolean) {
    const antes = await this.prisma.sucursal_operacion.findUnique({ where: { sucursal_id: sucursalId }, select: { vende_consumos: true } });
    if (!antes) throw new ConflictException('Guarda primero la operación de la sucursal');
    await this.prisma.$transaction(async (tx) => {
      await tx.sucursal_operacion.update({ where: { sucursal_id: sucursalId }, data: { vende_consumos: activa } });
      await this.auditoria.registrar(tx, { accion: 'operacion.configurar', tabla: 'sucursal_operacion', registroId: sucursalId, antes: { vendeConsumos: antes.vende_consumos }, despues: { vendeConsumos: activa } });
    });
    await this.avisos.avisar(sucursalId, 'estado');
    return this.obtener(sucursalId);
  }

  async guardar(sucursalId: number, d: Omit<Operacion, 'horaSalidaNoche'> & { horaSalidaNoche: string }) {
    let franjas: Franja[];
    try {
      validarMinutosLimpieza(d.minutosLimpieza);
      minutosDe(d.horaSalidaNoche);
      franjas = validarFranjas(d.franjas);
    } catch (e) {
      if (e instanceof ReglaOperacionError) throw new BadRequestException(e.message);
      throw e;
    }
    if (d.turnoSugeridoId !== null && !(await this.prisma.turno.findFirst({ where: { id: d.turnoSugeridoId, activo: true } }))) {
      throw new BadRequestException('El turno sugerido no existe o está inactivo');
    }
    // Las franjas son para turnos por horas: la noche completa tiene su propia hora de salida
    const elegidos = [...new Set(franjas.flatMap((f) => f.turnoIds ?? []))];
    if (elegidos.length) {
      const validos = await this.prisma.turno.findMany({ where: { id: { in: elegidos }, activo: true, duracion_horas: { lt: 24 } }, select: { id: true } });
      if (validos.length !== elegidos.length) throw new BadRequestException('Una franja tiene un turno que no existe, está inactivo o es la noche completa');
    }
    const antes = await this.obtener(sucursalId);
    await this.prisma.$transaction(async (tx) => {
      const datos = {
        cobro_al_ingreso: d.cobroAlIngreso, vende_consumos: d.vendeConsumos, minutos_limpieza: d.minutosLimpieza,
        hora_salida_noche: aTime(d.horaSalidaNoche), turno_sugerido_id: d.turnoSugeridoId,
      };
      await tx.sucursal_operacion.upsert({ where: { sucursal_id: sucursalId }, create: { sucursal_id: sucursalId, ...datos }, update: datos });
      await tx.sucursal_franja_salida.deleteMany({ where: { sucursal_id: sucursalId } });
      for (const f of franjas) {
        await tx.sucursal_franja_salida.create({
          data: {
            sucursal_id: sucursalId, nombre: f.nombre, desde: aTime(f.desde), hasta: aTime(f.hasta), salida_maxima: aTime(f.salidaMaxima), dias_despues: f.diasDespues,
            turnos: { create: (f.turnoIds ?? []).map((turno_id) => ({ turno_id })) },
          },
        });
      }
      await this.auditoria.registrar(tx, { accion: 'operacion.configurar', tabla: 'sucursal_operacion', registroId: sucursalId, antes, despues: { ...d, franjas } });
    });
    // El tablero muestra el tiempo de limpieza con este valor
    await this.avisos.avisar(sucursalId, 'estado');
    return this.obtener(sucursalId);
  }
}
