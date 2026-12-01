import { Body, Controller, Get, Param, ParseIntPipe, Patch, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { RequierePermiso } from '../auth/permisos.decorator';
import { Auditar } from '../auditoria/auditar.decorator';
import { UsuarioActual, UsuarioSesion } from '../../common/usuario-actual.decorator';
import { ZodValidationPipe } from '../../common/zod-validation.pipe';
import { VentasService } from './application/ventas.service';

const Id = z.number().int().positive();
const ProductoSchema = z.object({ nombre: z.string().max(120), categoriaId: Id, precio: z.number().positive().max(99_999), tipo: z.enum(['BIEN', 'SERVICIO']).default('BIEN') });
const EditarProductoSchema = z
  .object({ nombre: z.string().max(120), categoriaId: Id, precio: z.number().positive().max(99_999), activo: z.boolean() })
  .partial()
  .refine((o) => Object.keys(o).length > 0, 'No hay cambios');
const CategoriaSchema = z.object({ nombre: z.string().max(80) });
const VentaSchema = z.object({
  tipoComprobante: z.enum(['BOLETA', 'FACTURA', 'INTERNO']),
  clienteId: Id.optional(),
  serieId: Id.optional(),
  lineas: z.array(z.object({ productoId: Id, cantidad: z.number().int().min(1).max(99) })).min(1).max(40),
  pagos: z.array(z.object({ metodoPagoId: Id, monto: z.number().positive().max(999_999), referencia: z.string().max(60).nullable().optional() })).min(1).max(6),
});

/** Productos de la tiendita y venta directa en recepción (observaciones de gerencia D5–D7). */
@ApiTags('ventas')
@Controller()
export class VentasController {
  constructor(private readonly ventas: VentasService) {}

  @RequierePermiso('config.empresa')
  @Get('productos/catalogo')
  catalogo(@UsuarioActual() u: UsuarioSesion) {
    return this.ventas.catalogo(u.empresaId);
  }

  @RequierePermiso('config.empresa')
  @Auditar('producto.crear')
  @Post('productos/categorias')
  crearCategoria(@UsuarioActual() u: UsuarioSesion, @Body(new ZodValidationPipe(CategoriaSchema)) body: z.infer<typeof CategoriaSchema>) {
    return this.ventas.crearCategoria(u.empresaId, body.nombre);
  }

  @RequierePermiso('config.empresa')
  @Auditar('producto.crear')
  @Post('productos')
  crearProducto(@UsuarioActual() u: UsuarioSesion, @Body(new ZodValidationPipe(ProductoSchema)) body: z.infer<typeof ProductoSchema>) {
    return this.ventas.crearProducto(u.empresaId, body);
  }

  @RequierePermiso('config.empresa')
  @Auditar('producto.editar')
  @Patch('productos/:id')
  editarProducto(@UsuarioActual() u: UsuarioSesion, @Param('id', ParseIntPipe) id: number, @Body(new ZodValidationPipe(EditarProductoSchema)) body: z.infer<typeof EditarProductoSchema>) {
    return this.ventas.editarProducto(u.empresaId, id, body);
  }

  @RequierePermiso('comprobante.emitir')
  @Auditar('venta.directa')
  @Post('ventas')
  vender(@UsuarioActual() u: UsuarioSesion, @Body(new ZodValidationPipe(VentaSchema)) body: z.infer<typeof VentaSchema>) {
    return this.ventas.vender(u, body);
  }
}
