import { Module } from '@nestjs/common';
import { CajaModule } from '../caja/caja.module';
import { FacturacionModule } from '../facturacion/facturacion.module';
import { VentasController } from './ventas.controller';
import { VentasService } from './application/ventas.service';

@Module({ imports: [CajaModule, FacturacionModule], controllers: [VentasController], providers: [VentasService] })
export class VentasModule {}
