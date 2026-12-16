import { ExecutionContext, InternalServerErrorException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request, Response } from 'express';
import { lastValueFrom, of } from 'rxjs';
import { contextoActual, middlewareContexto } from '../../common/contexto-peticion';
import { Auditar } from './auditar.decorator';
import { AuditoriaInterceptor } from './auditoria.interceptor';
import { AccionAuditoria } from './domain/acciones';

class Controlador {
  @Auditar('habitacion.crear')
  crear() {}

  @Auditar('habitacion.crear', 'habitacion.reactivar')
  crearOReactivar() {}
}

/** Corre el endpoint dentro del contexto de una petición, registrando `registradas` como hace el servicio. */
function responder(metodo: keyof Controlador, registradas: AccionAuditoria[]): Promise<unknown> {
  const ctx = { getHandler: () => Controlador.prototype[metodo], getClass: () => Controlador } as unknown as ExecutionContext;
  const interceptor = new AuditoriaInterceptor(new Reflector());
  return new Promise((resolve, reject) => {
    const req = { ip: '127.0.0.1', get: () => undefined } as unknown as Request;
    middlewareContexto(req, {} as Response, () => {
      contextoActual()!.registros.push(...registradas);
      lastValueFrom(interceptor.intercept(ctx, { handle: () => of('ok') })).then(resolve, reject);
    });
  });
}

describe('AuditoriaInterceptor', () => {
  it('responde cuando el endpoint registró su acción', async () => {
    await expect(responder('crear', ['habitacion.crear'])).resolves.toBe('ok');
  });

  it('falla si el endpoint no registró su acción', async () => {
    await expect(responder('crear', [])).rejects.toBeInstanceOf(InternalServerErrorException);
  });

  it('con varias acciones posibles basta con que se registre una de ellas', async () => {
    await expect(responder('crearOReactivar', ['habitacion.reactivar'])).resolves.toBe('ok');
    await expect(responder('crearOReactivar', ['habitacion.crear'])).resolves.toBe('ok');
    await expect(responder('crearOReactivar', [])).rejects.toThrow('Falta registrar la auditoría de habitacion.crear o habitacion.reactivar');
  });
});
