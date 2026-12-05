import { BadRequestException, Body, Controller, Get, Param, ParseIntPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { RequierePermiso } from '../auth/permisos.decorator';
import { Auditar } from '../auditoria/auditar.decorator';
import { UsuarioActual, UsuarioSesion } from '../../common/usuario-actual.decorator';
import { ZodValidationPipe } from '../../common/zod-validation.pipe';
import { hoyLima } from '../hospedaje/domain/tarifa';
import { EmpresaService } from './application/empresa.service';

const Fecha = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Fecha AAAA-MM-DD');
const Ubigeo = z.object({ codigo: z.string().max(6), departamento: z.string().max(80).optional(), provincia: z.string().max(80).optional(), distrito: z.string().max(80).optional() });
const EmpresaSchema = z
  .object({
    razonSocial: z.string().max(200), nombreComercial: z.string().max(200).nullable(), direccionFiscal: z.string().max(250), ubigeo: Ubigeo,
    telefono: z.string().max(20).nullable(), email: z.string().max(120).nullable(), sunatEntorno: z.enum(['BETA', 'PRODUCCION']), inactividadMin: z.number().int(),
  })
  .partial()
  .strict()
  .refine((o) => Object.keys(o).length > 0, 'No hay cambios');
const SucursalSchema = z.object({
  nombre: z.string().max(120), codigoEstablecimiento: z.string().max(4), tipo: z.enum(['HOTEL', 'HOSTAL', 'APART']), direccion: z.string().max(250), ubigeo: Ubigeo,
  telefono: z.string().max(20).nullable().optional(),
}).strict();
const EditarSucursalSchema = SucursalSchema.extend({ activo: z.boolean() }).partial().strict().refine((o) => Object.keys(o).length > 0, 'No hay cambios');
const CertificadoSchema = z.object({
  alias: z.string().max(80), numeroSerie: z.string().max(64).nullable().optional(), emisor: z.string().max(200).nullable().optional(), fechaEmision: Fecha, fechaVencimiento: Fecha,
}).strict();
const TipoCambioSchema = z.object({ fecha: Fecha, compra: z.number(), venta: z.number() }).strict();

/** Configuración de la empresa emisora (RF-SEG-01, RF-SEG-02, RF-SEG-07) y tipo de cambio. */
@ApiTags('empresa')
@Controller('empresa')
export class EmpresaController {
  constructor(private readonly svc: EmpresaService) {}

  @RequierePermiso('config.empresa')
  @Get()
  ficha(@UsuarioActual() u: UsuarioSesion) {
    return this.svc.empresa(u.empresaId);
  }

  @RequierePermiso('config.empresa')
  @Auditar('empresa.editar')
  @Patch()
  editar(@UsuarioActual() u: UsuarioSesion, @Body(new ZodValidationPipe(EmpresaSchema)) d: z.infer<typeof EmpresaSchema>) {
    return this.svc.editarEmpresa(u, d);
  }

  @RequierePermiso('config.empresa')
  @Get('sucursales')
  sucursales(@UsuarioActual() u: UsuarioSesion) {
    return this.svc.sucursales(u.empresaId);
  }

  @RequierePermiso('config.empresa')
  @Auditar('sucursal.crear')
  @Post('sucursales')
  crearSucursal(@UsuarioActual() u: UsuarioSesion, @Body(new ZodValidationPipe(SucursalSchema)) d: z.infer<typeof SucursalSchema>) {
    return this.svc.crearSucursal(u, d);
  }

  @RequierePermiso('config.empresa')
  @Auditar('sucursal.editar')
  @Patch('sucursales/:id')
  editarSucursal(@UsuarioActual() u: UsuarioSesion, @Param('id', ParseIntPipe) id: number, @Body(new ZodValidationPipe(EditarSucursalSchema)) d: z.infer<typeof EditarSucursalSchema>) {
    return this.svc.editarSucursal(u, id, d);
  }

  @RequierePermiso('config.empresa')
  @Get('ubigeos')
  ubigeos(@Query('q') q?: string) {
    return this.svc.ubigeos((q ?? '').slice(0, 60));
  }

  @RequierePermiso('config.empresa')
  @Get('certificados')
  certificados(@UsuarioActual() u: UsuarioSesion) {
    return this.svc.certificados(u.empresaId);
  }

  @RequierePermiso('config.empresa')
  @Get('certificados/alerta')
  alerta(@UsuarioActual() u: UsuarioSesion) {
    return this.svc.alertaCertificado(u.empresaId);
  }

  @RequierePermiso('config.empresa')
  @Auditar('certificado.registrar')
  @Post('certificados')
  registrarCertificado(@UsuarioActual() u: UsuarioSesion, @Body(new ZodValidationPipe(CertificadoSchema)) d: z.infer<typeof CertificadoSchema>) {
    return this.svc.registrarCertificado(u, d);
  }

  /** Lo consultan también quienes registran compras en dólares. */
  @RequierePermiso('config.empresa', 'compra.registrar')
  @Get('tipos-cambio')
  tiposDeCambio(@Query('desde') desde?: string, @Query('hasta') hasta?: string) {
    const hoy = hoyLima();
    const h = hasta ?? hoy;
    const d = desde ?? new Date(Date.parse(`${h}T00:00:00Z`) - 30 * 86_400_000).toISOString().slice(0, 10);
    if (!Fecha.safeParse(d).success || !Fecha.safeParse(h).success || d > h) throw new BadRequestException('Rango de fechas no válido');
    return this.svc.tiposDeCambio(d, h);
  }

  @RequierePermiso('config.empresa')
  @Auditar('tipo_cambio.registrar')
  @Post('tipos-cambio')
  registrarTipoCambio(@UsuarioActual() u: UsuarioSesion, @Body(new ZodValidationPipe(TipoCambioSchema)) d: z.infer<typeof TipoCambioSchema>) {
    return this.svc.registrarTipoCambio(u, d);
  }
}
