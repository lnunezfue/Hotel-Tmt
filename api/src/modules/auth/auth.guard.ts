import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService, TokenExpiredError } from '@nestjs/jwt';
import { CLAVE_TEMPORAL_KEY, PERMISO_KEY, PUBLICO_KEY } from './permisos.decorator';
import { COOKIE_ACCESO } from './cookies';
import { errorSesion } from './errores';
import { RevocacionesSesion } from './infrastructure/revocaciones-sesion.redis';
import { contextoActual } from '../../common/contexto-peticion';
import { UsuarioAutenticado } from '../../common/usuario-actual.decorator';

const esEntero = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v);

/** Rechaza tokens con otra forma (p. ej. emitidos antes de S-02, sin `sid`, o sin `exp`). */
function esUsuarioAutenticado(p: object): p is UsuarioAutenticado {
  const u = p as Partial<Record<keyof UsuarioAutenticado, unknown>>;
  return (
    esEntero(u.sub) &&
    esEntero(u.exp) &&
    typeof u.sid === 'string' &&
    /^[1-9]\d{0,18}$/.test(u.sid) &&
    esEntero(u.sucursalId) &&
    esEntero(u.inactividadMin) &&
    Array.isArray(u.permisos) &&
    Array.isArray(u.sucursales)
  );
}

/**
 * Guard global: valida la cookie de acceso y el permiso declarado en el endpoint, sin consultar la base
 * (spec §5.2). Sin cookie o firma inválida → 401 SIN_SESION; JWT vencido → 401 ACCESO_EXPIRADO.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(private readonly jwt: JwtService, private readonly reflector: Reflector, private readonly revocaciones: RevocacionesSesion) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const objetivo = [ctx.getHandler(), ctx.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(PUBLICO_KEY, objetivo)) return true;

    const req = ctx.switchToHttp().getRequest();
    const token: unknown = req.cookies?.[COOKIE_ACCESO];
    if (typeof token !== 'string' || token === '') throw errorSesion('SIN_SESION');
    let usuario: UsuarioAutenticado;
    try {
      usuario = await this.jwt.verifyAsync<UsuarioAutenticado>(token);
    } catch (e) {
      throw errorSesion(e instanceof TokenExpiredError ? 'ACCESO_EXPIRADO' : 'SIN_SESION');
    }
    if (!esUsuarioAutenticado(usuario)) throw errorSesion('SIN_SESION');
    // Sesión revocada (p. ej. el usuario entró en otro dispositivo): que renueve, y la base le dirá por qué se cerró
    if (await this.revocaciones.estaRevocado(usuario.sid, (usuario as { iat?: number }).iat ?? 0)) throw errorSesion('ACCESO_EXPIRADO');

    req.usuario = usuario;
    const contexto = contextoActual();
    if (contexto) {
      contexto.usuarioId = usuario.sub;
      contexto.sucursalId = usuario.sucursalId;
    }

    if (usuario.debeCambiarClave === true && !this.reflector.getAllAndOverride<boolean>(CLAVE_TEMPORAL_KEY, objetivo)) {
      throw new ForbiddenException({ message: 'Cambia tu contraseña temporal para continuar', codigo: 'CAMBIO_CLAVE_REQUERIDO' });
    }

    const permisos = this.reflector.getAllAndOverride<string[] | undefined>(PERMISO_KEY, objetivo);
    if (permisos && !permisos.some((p) => usuario.permisos.includes(p))) {
      throw new ForbiddenException(`Tu rol no tiene el permiso ${permisos.map((p) => `«${p}»`).join(' o ')}`);
    }
    return true;
  }
}
