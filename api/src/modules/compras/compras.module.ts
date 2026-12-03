import { Module } from '@nestjs/common';
import { ComprasController } from './compras.controller';
import { ComprasService } from './application/compras.service';
import { InventarioService } from './application/inventario.service';

/** Compras e inventario (S-11). Exporta el inventario para que la tiendita y los consumos descuenten stock. */
@Module({ controllers: [ComprasController], providers: [ComprasService, InventarioService], exports: [InventarioService] })
export class ComprasModule {}
