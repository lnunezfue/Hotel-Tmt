import { Body, Controller, Get, HttpCode, Param, ParseIntPipe, Patch, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { RequierePermiso } from '../auth/permisos.decorator';
import { Auditar } from '../auditoria/auditar.decorator';
import { UsuarioActual, UsuarioSesion } from '../../common/usuario-actual.decorator';
import { ZodValidationPipe } from '../../common/zod-validation.pipe';
import { VentasService } from './application/ventas.service';

const Id = z.number().int().positive();
// Precio 0: insumo de uso interno que no se vende (se compra y se consume en el hotel)
const ProductoSchema = z.object({
  nombre: z.string().max(120), categoriaId: Id, precio: z.number().min(0).max(99_999), tipo: z.enum(['BIEN', 'SERVICIO']).default('BIEN'),
  unidadId: Id.optional(), controlaStock: z.boolean().optional(), stockMinimo: z.number().min(0).max(999_999).optional(),
});
const EditarProductoSchema = z
  .object({
    nombre: z.string().max(120), categoriaId: Id, precio: z.number().min(0).max(99_999), activo: z.boolean(),
    unidadId: Id, controlaStock: z.boolean(), stockMinimo: z.number().min(0).max(999_999),
  })
  .partial()
  .refine((o) => Object.keys(o).length > 0, 'No hay cambios');
const CategoriaSchema = z.object({ nombre: z.string().max(80) });
const ConsumosSchema = z.object({ lineas: z.array(z.object({ productoId: Id, cantidad: z.number().int().min(1).max(99) })).min(1).max(40) });

/** Productos de la tiendita y consumos de cada habitación (observaciones de gerencia D5–D6). */
@ApiTags('ventas')
@Controller()
export class VentasController {
  constructor(private readonly ventas: VentasService) {}

  // Almacén (RF-COM-04) mantiene el catálogo y lo usa para registrar compras
  @RequierePermiso('config.empresa', 'inventario.gestionar', 'compra.registrar')
  @Get('productos/catalogo')
  catalogo(@UsuarioActual() u: UsuarioSesion) {
    return this.ventas.catalogo(u.empresaId);
  }

  @RequierePermiso('config.empresa', 'inventario.gestionar')
  @Auditar('producto.crear')
  @Post('productos/categorias')
  crearCategoria(@UsuarioActual() u: UsuarioSesion, @Body(new ZodValidationPipe(CategoriaSchema)) body: z.infer<typeof CategoriaSchema>) {
    return this.ventas.crearCategoria(u.empresaId, body.nombre);
  }

  @RequierePermiso('config.empresa', 'inventario.gestionar')
  @Auditar('producto.crear')
  @Post('productos')
  crearProducto(@UsuarioActual() u: UsuarioSesion, @Body(new ZodValidationPipe(ProductoSchema)) body: z.infer<typeof ProductoSchema>) {
    return this.ventas.crearProducto(u.empresaId, body);
  }

  @RequierePermiso('config.empresa', 'inventario.gestionar')
  @Auditar('producto.editar')
  @Patch('productos/:id')
  editarProducto(@UsuarioActual() u: UsuarioSesion, @Param('id', ParseIntPipe) id: number, @Body(new ZodValidationPipe(EditarProductoSchema)) body: z.infer<typeof EditarProductoSchema>) {
    return this.ventas.editarProducto(u.empresaId, id, body);
  }

  @RequierePermiso('estancia.checkout')
  @Auditar('estancia.cargo')
  @Post('estancias/:id/consumos')
  @HttpCode(200)
  consumos(@UsuarioActual() u: UsuarioSesion, @Param('id', ParseIntPipe) id: number, @Body(new ZodValidationPipe(ConsumosSchema)) body: z.infer<typeof ConsumosSchema>) {
    return this.ventas.cargarConsumos(u, id, body.lineas);
  }
}
