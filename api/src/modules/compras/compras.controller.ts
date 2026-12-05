import { Body, Controller, Get, HttpCode, Param, ParseIntPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { RequierePermiso } from '../auth/permisos.decorator';
import { Auditar } from '../auditoria/auditar.decorator';
import { UsuarioActual, UsuarioSesion } from '../../common/usuario-actual.decorator';
import { ZodValidationPipe } from '../../common/zod-validation.pipe';
import { hoyLima, sumarDias } from '../hospedaje/domain/tarifa';
import { ComprasService } from './application/compras.service';
import { InventarioService } from './application/inventario.service';
import { TIPOS_DOCUMENTO_COMPRA } from './domain/compra';

const Id = z.number().int().positive();
const Fecha = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const Texto = (max: number) => z.string().max(max).nullable().optional();

const ProveedorSchema = z.object({
  tipoDocumento: z.enum(['RUC', 'DNI']),
  numeroDocumento: z.string().max(15),
  razonSocial: z.string().max(200),
  direccion: Texto(250),
  telefono: Texto(20),
  email: Texto(120),
  contacto: Texto(120),
});
const EditarProveedorSchema = ProveedorSchema.extend({ activo: z.boolean() })
  .partial()
  .refine((o) => Object.keys(o).length > 0, 'No hay cambios');
const BuscarProveedorSchema = z.object({ q: z.string().trim().max(60).optional(), todos: z.enum(['0', '1']).optional() });

const CompraSchema = z.object({
  proveedorId: Id,
  tipoDocumento: z.enum(TIPOS_DOCUMENTO_COMPRA),
  serie: z.string().max(4),
  numero: z.string().max(10),
  fechaEmision: Fecha,
  moneda: z.enum(['PEN', 'USD']).default('PEN'),
  tipoCambio: z.number().positive().max(99).optional(),
  preciosIncluyenIgv: z.boolean().default(false),
  guiaRemision: Texto(20),
  observaciones: Texto(500),
  lineas: z.array(z.object({ productoId: Id, cantidad: z.number().positive().max(999_999), costo: z.number().min(0).max(999_999), afectacion: z.enum(['10', '20', '30']).default('10') })).min(1).max(100),
});
const ListarComprasSchema = z.object({ desde: Fecha.optional(), hasta: Fecha.optional(), proveedorId: z.coerce.number().int().positive().optional(), estado: z.enum(['REGISTRADA', 'ANULADA']).optional() });
const AnularSchema = z.object({ motivo: z.string().max(250) });

const StockSchema = z.object({ q: z.string().trim().max(60).optional(), bajoMinimo: z.enum(['0', '1']).optional() });
const KardexSchema = z.object({ desde: Fecha.optional(), hasta: Fecha.optional() });
const AjusteSchema = z.object({
  productoId: Id,
  concepto: z.enum(['AJUSTE_POSITIVO', 'AJUSTE_NEGATIVO', 'MERMA', 'CONSUMO_INTERNO']),
  cantidad: z.number().positive().max(999_999),
  observacion: z.string().max(200),
});
const TransferenciaSchema = z.object({ productoId: Id, sucursalDestinoId: Id, cantidad: z.number().positive().max(999_999), observacion: Texto(150) });

/** Compras, proveedores e inventario (S-11 del DT-001: RF-COM-01 a RF-COM-08). Todo en la sucursal del token. */
@ApiTags('compras')
@Controller()
export class ComprasController {
  constructor(
    private readonly compras: ComprasService,
    private readonly inventario: InventarioService,
  ) {}

  // Proveedores
  @RequierePermiso('compra.registrar', 'inventario.gestionar')
  @Get('proveedores')
  proveedores(@UsuarioActual() u: UsuarioSesion, @Query(new ZodValidationPipe(BuscarProveedorSchema)) q: z.infer<typeof BuscarProveedorSchema>) {
    return this.compras.proveedores(u.empresaId, q.q, q.todos === '1');
  }

  @RequierePermiso('compra.registrar')
  @Auditar('proveedor.crear')
  @Post('proveedores')
  crearProveedor(@UsuarioActual() u: UsuarioSesion, @Body(new ZodValidationPipe(ProveedorSchema)) body: z.infer<typeof ProveedorSchema>) {
    return this.compras.crearProveedor(u.empresaId, body);
  }

  @RequierePermiso('compra.registrar')
  @Auditar('proveedor.editar')
  @Patch('proveedores/:id')
  editarProveedor(@UsuarioActual() u: UsuarioSesion, @Param('id', ParseIntPipe) id: number, @Body(new ZodValidationPipe(EditarProveedorSchema)) body: z.infer<typeof EditarProveedorSchema>) {
    return this.compras.editarProveedor(u.empresaId, id, body);
  }

  // Compras
  @RequierePermiso('compra.registrar', 'inventario.gestionar')
  @Get('compras')
  listar(@UsuarioActual() u: UsuarioSesion, @Query(new ZodValidationPipe(ListarComprasSchema)) q: z.infer<typeof ListarComprasSchema>) {
    const hasta = q.hasta ?? hoyLima();
    return this.compras.listar(u.sucursalId, { desde: q.desde ?? sumarDias(hasta, -30), hasta, proveedorId: q.proveedorId, estado: q.estado });
  }

  @RequierePermiso('compra.registrar', 'inventario.gestionar')
  @Get('compras/:id')
  detalle(@UsuarioActual() u: UsuarioSesion, @Param('id', ParseIntPipe) id: number) {
    return this.compras.detalle(u.sucursalId, id);
  }

  @RequierePermiso('compra.registrar')
  @Auditar('compra.registrar')
  @Post('compras')
  registrar(@UsuarioActual() u: UsuarioSesion, @Body(new ZodValidationPipe(CompraSchema)) body: z.infer<typeof CompraSchema>) {
    return this.compras.registrar(u, body);
  }

  @RequierePermiso('inventario.gestionar')
  @Auditar('compra.anular')
  @Post('compras/:id/anular')
  @HttpCode(200)
  anular(@UsuarioActual() u: UsuarioSesion, @Param('id', ParseIntPipe) id: number, @Body(new ZodValidationPipe(AnularSchema)) body: z.infer<typeof AnularSchema>) {
    return this.compras.anular(u, id, body.motivo);
  }

  // Inventario
  @RequierePermiso('inventario.gestionar', 'compra.registrar')
  @Get('inventario/stock')
  stock(@UsuarioActual() u: UsuarioSesion, @Query(new ZodValidationPipe(StockSchema)) q: z.infer<typeof StockSchema>) {
    return this.inventario.stock(u.empresaId, u.sucursalId, { q: q.q, soloBajoMinimo: q.bajoMinimo === '1' });
  }

  @RequierePermiso('inventario.gestionar', 'compra.registrar')
  @Get('inventario/kardex/:productoId')
  kardex(@UsuarioActual() u: UsuarioSesion, @Param('productoId', ParseIntPipe) productoId: number, @Query(new ZodValidationPipe(KardexSchema)) q: z.infer<typeof KardexSchema>) {
    const hasta = q.hasta ?? hoyLima();
    return this.inventario.kardex(u.empresaId, u.sucursalId, productoId, q.desde ?? sumarDias(hasta, -30), hasta);
  }

  @RequierePermiso('inventario.gestionar')
  @Auditar('inventario.ajuste')
  @Post('inventario/ajustes')
  ajustar(@UsuarioActual() u: UsuarioSesion, @Body(new ZodValidationPipe(AjusteSchema)) body: z.infer<typeof AjusteSchema>) {
    return this.inventario.ajustar(u, body);
  }

  @RequierePermiso('inventario.gestionar')
  @Auditar('inventario.transferencia')
  @Post('inventario/transferencias')
  transferir(@UsuarioActual() u: UsuarioSesion, @Body(new ZodValidationPipe(TransferenciaSchema)) body: z.infer<typeof TransferenciaSchema>) {
    return this.inventario.transferir(u, body);
  }
}
