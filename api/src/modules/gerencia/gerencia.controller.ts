import { Controller, Get, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { RequierePermiso } from '../auth/permisos.decorator';
import { UsuarioActual, UsuarioSesion } from '../../common/usuario-actual.decorator';
import { ZodValidationPipe } from '../../common/zod-validation.pipe';
import { PanelGerencialService } from './application/panel.service';

const Fecha = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Usa AAAA-MM-DD');
const ResumenQuery = z.object({
  desde: Fecha,
  hasta: Fecha,
  sucursal: z.union([z.literal('todas'), z.coerce.number().int().positive()]).default('todas'),
});

/**
 * Panel gerencial: vista consolidada de todas las sucursales del usuario (actor «Gerencia», DT-001 §01;
 * RF-REP-05/06/07/09/10). Los reportes detallados y exportables de cada sucursal están en /reportes (S-13).
 */
@ApiTags('gerencia')
@Controller('gerencia')
export class GerenciaController {
  constructor(private readonly svc: PanelGerencialService) {}

  @RequierePermiso('reporte.ver')
  @Get('resumen')
  resumen(@UsuarioActual() u: UsuarioSesion, @Query(new ZodValidationPipe(ResumenQuery)) q: z.infer<typeof ResumenQuery>) {
    return this.svc.resumen(u, q);
  }
}
