import { Body, Controller, Get, Param, ParseIntPipe, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { RequierePermiso } from '../auth/permisos.decorator';
import { Auditar } from '../auditoria/auditar.decorator';
import { UsuarioActual, UsuarioSesion } from '../../common/usuario-actual.decorator';
import { ZodValidationPipe } from '../../common/zod-validation.pipe';
import { NotasService } from './application/notas.service';

const NotaSchema = z.object({
  tipo: z.enum(['NOTA_CREDITO', 'NOTA_DEBITO']),
  motivo: z.string().regex(/^\d{2}$/),
  sustento: z.string().max(250),
  items: z.array(z.object({ item: z.number().int().positive(), cantidad: z.number().positive().max(99_999) })).max(200).optional(),
  monto: z.number().positive().max(999_999).optional(),
  serieId: z.number().int().positive().optional(),
});

/** Notas de crédito y débito sobre los comprobantes de la sucursal (RF-FAC-12, RF-FAC-15). */
@ApiTags('facturación · notas')
@Controller('comprobantes/:id/notas')
export class NotasController {
  constructor(private readonly notas: NotasService) {}

  @RequierePermiso('comprobante.anular')
  @Get('opciones')
  opciones(@UsuarioActual() u: UsuarioSesion, @Param('id', ParseIntPipe) id: number) {
    return this.notas.opciones(u, id);
  }

  @RequierePermiso('comprobante.anular')
  @Auditar('comprobante.nota')
  @Post()
  emitir(@UsuarioActual() u: UsuarioSesion, @Param('id', ParseIntPipe) id: number, @Body(new ZodValidationPipe(NotaSchema)) body: z.infer<typeof NotaSchema>) {
    return this.notas.emitir(u, id, body);
  }
}
