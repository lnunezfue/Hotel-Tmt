import { Module } from '@nestjs/common';
import { VentasController } from './ventas.controller';
import { VentasService } from './application/ventas.service';
import { ComprasModule } from '../compras/compras.module';
import { HospedajeModule } from '../hospedaje/hospedaje.module';

@Module({ imports: [ComprasModule, HospedajeModule], controllers: [VentasController], providers: [VentasService] })
export class VentasModule {}
