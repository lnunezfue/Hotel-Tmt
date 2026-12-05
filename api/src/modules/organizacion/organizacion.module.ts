import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { OrganizacionController } from './organizacion.controller';
import { UsuariosService } from './application/usuarios.service';
import { RolesService } from './application/roles.service';
import { EmpresaController } from './empresa.controller';
import { EmpresaService } from './application/empresa.service';

@Module({ imports: [AuthModule], controllers: [OrganizacionController, EmpresaController], providers: [UsuariosService, RolesService, EmpresaService] })
export class OrganizacionModule {}
