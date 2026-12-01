import { Controller, Get, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { RequierePermiso } from '../auth/permisos.decorator';
import { UsuarioActual, UsuarioSesion } from '../../common/usuario-actual.decorator';
import { ZodValidationPipe } from '../../common/zod-validation.pipe';
import { ReportesService } from './application/reportes.service';

const Fecha = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Usa AAAA-MM-DD');
const ResumenQuery = z.object({
  desde: Fecha,
  hasta: Fecha,
  sucursal: z.union([z.literal('todas'), z.coerce.number().int().positive()]).default('todas'),
});

/** Panel gerencial: indicadores y ventas de las sucursales del usuario (RF-REP-05/06/07/09/10). */
@ApiTags('reportes')
@Controller('reportes')
export class ReportesController {
  constructor(private readonly svc: ReportesService) {}

  @RequierePermiso('reporte.ver')
  @Get('resumen')
  resumen(@UsuarioActual() u: UsuarioSesion, @Query(new ZodValidationPipe(ResumenQuery)) q: z.infer<typeof ResumenQuery>) {
    return this.svc.resumen(u, q);
  }
}
