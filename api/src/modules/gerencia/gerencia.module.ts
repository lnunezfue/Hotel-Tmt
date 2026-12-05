import { Module } from '@nestjs/common';
import { GerenciaController } from './gerencia.controller';
import { PanelGerencialService } from './application/panel.service';

@Module({ controllers: [GerenciaController], providers: [PanelGerencialService] })
export class GerenciaModule {}
