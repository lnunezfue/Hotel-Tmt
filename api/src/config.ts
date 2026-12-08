export interface ConfigAuth {
  jwtSecret: string;
  accesoMin: number;
  sesionMaxHoras: number;
  graciaSeg: number;
  limitePorMin: number;
  trustProxy: false | number;
}

function entero(env: NodeJS.ProcessEnv, nombre: string, defecto: number): number {
  const crudo = env[nombre];
  if (crudo === undefined || crudo.trim() === '') return defecto;
  if (!/^\d+$/.test(crudo.trim()) || Number(crudo) < 1) throw new Error(`${nombre} debe ser un entero positivo`);
  return Number(crudo);
}

/**
 * Número de proxies de confianza delante de la API. `true` no se admite: Express tomaría como IP del cliente
 * el primer valor de `X-Forwarded-For`, que el cliente controla (saltaría el limitador y falsearía la auditoría).
 */
function trustProxy(env: NodeJS.ProcessEnv): false | number {
  const crudo = (env.TRUST_PROXY ?? '').trim().toLowerCase();
  if (crudo === '' || crudo === 'false') return false;
  if (/^\d+$/.test(crudo)) return Number(crudo);
  throw new Error('TRUST_PROXY debe ser false o un número de saltos (p. ej. 1)');
}

export function leerConfigAuth(env: NodeJS.ProcessEnv = process.env): ConfigAuth {
  const secreto = env.JWT_SECRET;
  if (!secreto && env.NODE_ENV === 'production') throw new Error('JWT_SECRET es obligatoria en producción');
  return {
    jwtSecret: secreto || 'solo-desarrollo',
    accesoMin: entero(env, 'JWT_ACCESO_MIN', 15),
    sesionMaxHoras: entero(env, 'SESION_MAX_HORAS', 12),
    graciaSeg: entero(env, 'REFRESH_GRACIA_SEG', 30),
    limitePorMin: entero(env, 'LIMITE_AUTH_POR_MIN', 10),
    trustProxy: trustProxy(env),
  };
}

export interface ConfigRedis {
  url: string;
}

/** Redis reparte los avisos del tablero entre réplicas (S-05) y alojará la cola de emisión (F3). */
export function leerConfigRedis(env: NodeJS.ProcessEnv = process.env): ConfigRedis {
  const url = (env.REDIS_URL ?? '').trim();
  if (url === '') {
    if (env.NODE_ENV === 'production') throw new Error('REDIS_URL es obligatoria en producción');
    return { url: 'redis://localhost:6379' };
  }
  if (!/^rediss?:\/\//.test(url)) throw new Error('REDIS_URL debe empezar por redis:// o rediss://');
  return { url };
}

/**
 * Orígenes de la interfaz cuando se sirve desde otro servidor que la API (CORS_ORIGENES, separados por coma).
 * Vacío = misma ruta (/api) que la interfaz, sin CORS (DT-001 §4.6).
 */
export function leerOrigenesCors(env: NodeJS.ProcessEnv = process.env): string[] {
  const lista = (env.CORS_ORIGENES ?? '').split(',').map((o) => o.trim().replace(/\/$/, '')).filter(Boolean);
  for (const o of lista) if (!/^https?:\/\/[^/\s]+$/.test(o)) throw new Error(`CORS_ORIGENES: «${o}» no es un origen válido (p. ej. https://hotel.midominio.com)`);
  return lista;
}
