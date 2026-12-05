import { Body, Controller, Get, HttpCode, Param, ParseIntPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { RequierePermiso } from '../auth/permisos.decorator';
import { Auditar } from '../auditoria/auditar.decorator';
import { UsuarioActual, UsuarioSesion } from '../../common/usuario-actual.decorator';
import { ZodValidationPipe } from '../../common/zod-validation.pipe';
import { CajaService, CONCEPTOS_MANUALES } from './application/caja.service';

// El monto de apertura es el fondo fijo de la caja (lo configura administración); si el cliente manda «monto», se ignora
const AbrirSchema = z.object({ cajaId: z.number().int().positive().optional() });
const CerrarSchema = z.object({
  /** Conteo del efectivo por billetes y monedas: la suma es el efectivo declarado (observaciones de gerencia D8). */
  conteo: z.array(z.object({ denominacion: z.number().positive().max(200), cantidad: z.number().int().min(0).max(100_000) })).max(11),
  declarados: z.array(z.object({ metodoPagoId: z.number().int().positive(), monto: z.number().min(0).max(1_000_000) })).max(10).default([]),
  justificacion: z.string().max(500).nullable().optional(),
});
const RevisionSchema = z.object({ estado: z.enum(['CONFORME', 'OBSERVADA']), comentario: z.string().max(500).nullable().optional() });
const DiaSchema = z.object({ fecha: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Usa AAAA-MM-DD') });
const FondoFijo = z.number().min(0).max(10_000);
const CajaSchema = z.object({ nombre: z.string().max(120), fondoFijo: FondoFijo.optional() });
const EditarCajaSchema = z.object({ nombre: z.string().max(120), activo: z.boolean(), fondoFijo: FondoFijo }).partial().refine((o) => Object.keys(o).length > 0, 'No hay cambios');
const Fecha = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Usa AAAA-MM-DD');
const SesionesSchema = z.object({ desde: Fecha, hasta: Fecha, usuarioId: z.coerce.number().int().positive().optional() });
const MovimientoSchema = z.object({ concepto: z.enum(CONCEPTOS_MANUALES), monto: z.number().positive().max(100_000), descripcion: z.string().trim().min(3).max(250), documento: z.string().max(40).nullable().optional() });

/** Caja de recepción de la sucursal del token (spec S-07 §5). */
@ApiTags('caja')
@Controller('caja')
export class CajaController {
  constructor(private readonly caja: CajaService) {}

  @Get()
  actual(@UsuarioActual() u: UsuarioSesion) {
    return this.caja.actual(u);
  }

  @Get('metodos-pago')
  metodos() {
    return this.caja.metodos();
  }

  @RequierePermiso('caja.abrir')
  @Auditar('caja.abrir')
  @Post('abrir')
  @HttpCode(200)
  abrir(@UsuarioActual() u: UsuarioSesion, @Body(new ZodValidationPipe(AbrirSchema)) body: z.infer<typeof AbrirSchema>) {
    return this.caja.abrir(u, body);
  }

  @RequierePermiso('caja.abrir')
  @Auditar('caja.movimiento')
  @Post('movimientos')
  @HttpCode(200)
  movimiento(@UsuarioActual() u: UsuarioSesion, @Body(new ZodValidationPipe(MovimientoSchema)) body: z.infer<typeof MovimientoSchema>) {
    return this.caja.movimientoManual(u, body);
  }

  @RequierePermiso('caja.cerrar')
  @Auditar('caja.cerrar')
  @Post('cerrar')
  @HttpCode(200)
  cerrar(@UsuarioActual() u: UsuarioSesion, @Body(new ZodValidationPipe(CerrarSchema)) body: z.infer<typeof CerrarSchema>) {
    return this.caja.cerrar(u, body);
  }

  // ── Cajas físicas (RF-CAJ-01) ───────────────────────────────────

  @RequierePermiso('config.empresa', 'caja.abrir')
  @Get('cajas')
  cajas(@UsuarioActual() u: UsuarioSesion) {
    return this.caja.cajas(u.sucursalId);
  }

  @RequierePermiso('config.empresa')
  @Auditar('caja.crear')
  @Post('cajas')
  crearCaja(@UsuarioActual() u: UsuarioSesion, @Body(new ZodValidationPipe(CajaSchema)) body: z.infer<typeof CajaSchema>) {
    return this.caja.crearCaja(u.sucursalId, body.nombre, body.fondoFijo);
  }

  @RequierePermiso('config.empresa')
  @Auditar('caja.editar')
  @Patch('cajas/:id')
  editarCaja(@UsuarioActual() u: UsuarioSesion, @Param('id', ParseIntPipe) id: number, @Body(new ZodValidationPipe(EditarCajaSchema)) body: z.infer<typeof EditarCajaSchema>) {
    return this.caja.editarCaja(u.sucursalId, id, body);
  }

  // ── Turnos anteriores y liquidación del cajero (RF-CAJ-07) ─────

  @RequierePermiso('reporte.ver', 'caja.cerrar', 'caja.supervisar')
  @Get('sesiones')
  sesiones(@UsuarioActual() u: UsuarioSesion, @Query(new ZodValidationPipe(SesionesSchema)) q: z.infer<typeof SesionesSchema>) {
    return this.caja.sesiones(u, q);
  }

  @RequierePermiso('caja.supervisar')
  @Auditar('caja.revisar')
  @Patch('sesiones/:id/revision')
  revisar(@UsuarioActual() u: UsuarioSesion, @Param('id', ParseIntPipe) id: number, @Body(new ZodValidationPipe(RevisionSchema)) body: z.infer<typeof RevisionSchema>) {
    return this.caja.revisar(u, id, body);
  }

  @RequierePermiso('reporte.ver', 'caja.supervisar')
  @Get('liquidacion-diaria')
  liquidacionDiaria(@UsuarioActual() u: UsuarioSesion, @Query(new ZodValidationPipe(DiaSchema)) q: z.infer<typeof DiaSchema>) {
    return this.caja.liquidacionDiaria(u, q.fecha);
  }

  @RequierePermiso('reporte.ver', 'caja.cerrar', 'caja.supervisar')
  @Get('sesiones/:id/liquidacion')
  liquidacion(@UsuarioActual() u: UsuarioSesion, @Param('id', ParseIntPipe) id: number) {
    return this.caja.liquidacion(u, id);
  }
}
