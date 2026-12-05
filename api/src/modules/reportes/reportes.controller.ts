import { Controller, Get, Param, Query, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { z } from 'zod';
import { RequierePermiso } from '../auth/permisos.decorator';
import { UsuarioActual, UsuarioSesion } from '../../common/usuario-actual.decorator';
import { ZodValidationPipe } from '../../common/zod-validation.pipe';
import { ReportesService } from './application/reportes.service';
import { reporteAXlsx } from './application/exportar-xlsx';

const Fecha = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Usa AAAA-MM-DD');
const FiltrosSchema = z.object({
  desde: Fecha.optional(),
  hasta: Fecha.optional(),
  canalId: z.coerce.number().int().positive().optional(),
  estado: z.enum(['PENDIENTE', 'CONFIRMADA', 'EN_CURSO', 'FINALIZADA', 'CANCELADA', 'NO_SHOW']).optional(),
  tipo: z.enum(['FACTURA', 'BOLETA', 'INTERNO', 'NOTA_CREDITO', 'NOTA_DEBITO']).optional(),
  usuarioId: z.coerce.number().int().positive().optional(),
  soloExtranjeros: z.enum(['true', 'false']).optional(),
});
type Filtros = z.infer<typeof FiltrosSchema>;

const filtros = (q: Filtros) => ({ ...q, soloExtranjeros: q.soloExtranjeros === 'true' });

/** Reportes de la sucursal del token (spec S-13): JSON para la pantalla y .xlsx para la hoja de cálculo. */
@ApiTags('reportes')
@Controller('reportes')
export class ReportesController {
  constructor(private readonly reportes: ReportesService) {}

  @RequierePermiso('reporte.ver')
  @Get()
  catalogo() {
    return this.reportes.catalogo();
  }

  @RequierePermiso('reporte.ver')
  @Get(':codigo/xlsx')
  async xlsx(@UsuarioActual() u: UsuarioSesion, @Param('codigo') codigo: string, @Query(new ZodValidationPipe(FiltrosSchema)) q: Filtros, @Res() res: Response) {
    const rep = await this.reportes.generar(u.sucursalId, codigo, filtros(q));
    const archivo = `${codigo}_${q.desde ?? ''}${q.hasta ? `_${q.hasta}` : ''}.xlsx`.replace(/_+\.xlsx$/, '.xlsx');
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${archivo}"`);
    res.send(await reporteAXlsx(rep));
  }

  @RequierePermiso('reporte.ver')
  @Get(':codigo')
  generar(@UsuarioActual() u: UsuarioSesion, @Param('codigo') codigo: string, @Query(new ZodValidationPipe(FiltrosSchema)) q: Filtros) {
    return this.reportes.generar(u.sucursalId, codigo, filtros(q));
  }
}
