import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { PrismaModule } from './prisma/prisma.module';
import { AuditoriaModule } from './modules/auditoria/auditoria.module';
import { AuthModule } from './modules/auth/auth.module';
import { OrganizacionModule } from './modules/organizacion/organizacion.module';
import { CatalogosModule } from './modules/catalogos/catalogos.module';
import { HospedajeModule } from './modules/hospedaje/hospedaje.module';
import { ReservasModule } from './modules/reservas/reservas.module';
import { CajaModule } from './modules/caja/caja.module';
import { EstanciasModule } from './modules/estancias/estancias.module';
import { FacturacionModule } from './modules/facturacion/facturacion.module';
import { ReportesModule } from './modules/reportes/reportes.module';
import { GerenciaModule } from './modules/gerencia/gerencia.module';
import { VentasModule } from './modules/ventas/ventas.module';
import { ComprasModule } from './modules/compras/compras.module';
import { HealthController } from './health.controller';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    PrismaModule,
    AuditoriaModule,
    AuthModule,
    OrganizacionModule,
    CatalogosModule,
    HospedajeModule,
    ReservasModule,
    CajaModule,
    EstanciasModule,
    FacturacionModule,
    ReportesModule,
    GerenciaModule,
    VentasModule,
    ComprasModule,
  ],
  controllers: [HealthController],
})
export class AppModule {}
