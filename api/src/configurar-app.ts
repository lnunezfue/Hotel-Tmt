import type { NestExpressApplication } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import { middlewareContexto } from './common/contexto-peticion';
import { leerConfigAuth, leerOrigenesCors } from './config';

// Prisma devuelve BIGINT como bigint; JSON no lo soporta.
(BigInt.prototype as unknown as { toJSON: () => string }).toJSON = function () {
  return this.toString();
};

/** Configuración común de la app (la usan main.ts y las pruebas e2e). */
export function configurarApp(app: NestExpressApplication): void {
  app.setGlobalPrefix('api');
  // Interfaz en otro servidor (p. ej. cPanel) y API en el VPS: se permite solo el origen de la interfaz, con cookies.
  // Mejor en el mismo dominio principal (hotel.dominio.com y api-hotel.dominio.com): así las cookies siguen siendo SameSite=Lax.
  const origenes = leerOrigenesCors();
  if (origenes.length) app.enableCors({ origin: origenes, credentials: true, methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'], maxAge: 600 });
  app.use(helmet({ crossOriginResourcePolicy: { policy: origenes.length ? 'same-site' : 'same-origin' } }));
  app.use(cookieParser());
  app.set('trust proxy', leerConfigAuth().trustProxy);
  app.use(middlewareContexto);
}
