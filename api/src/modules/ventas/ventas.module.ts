import { Module } from '@nestjs/common';
import { VentasController } from './ventas.controller';
import { VentasService } from './application/ventas.service';
import { ComprasModule } from '../compras/compras.module';

@Module({ imports: [ComprasModule], controllers: [VentasController], providers: [VentasService] })
export class VentasModule {}
