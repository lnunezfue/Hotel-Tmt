import { Module } from '@nestjs/common';
import { PROVEEDOR_FACTURACION } from './domain/proveedor-facturacion.port';
import { SimuladoAdapter } from './infrastructure/pse/simulado.adapter';
import { FacturacionController } from './facturacion.controller';
import { SeriesService } from './application/series.service';
import { NotasService } from './application/notas.service';
import { NotasController } from './notas.controller';
import { ComprasModule } from '../compras/compras.module';

/** El adaptador se elige por configuración (PSE_PROVEEDOR); cambiar de proveedor no toca la lógica de negocio. */
@Module({
  imports: [ComprasModule],
  controllers: [FacturacionController, NotasController],
  providers: [{ provide: PROVEEDOR_FACTURACION, useClass: SimuladoAdapter }, SeriesService, NotasService],
  exports: [PROVEEDOR_FACTURACION, SeriesService],
})
export class FacturacionModule {}
