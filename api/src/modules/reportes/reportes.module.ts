import { Module } from '@nestjs/common';
import { ReportesController } from './reportes.controller';
import { ReportesService } from './application/reportes.service';

@Module({ controllers: [ReportesController], providers: [ReportesService] })
export class ReportesModule {}
