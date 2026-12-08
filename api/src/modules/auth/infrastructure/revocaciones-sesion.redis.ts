import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import Redis from 'ioredis';
import { describirError } from '../../../common/describir-error';
import { leerConfigAuth, leerConfigRedis } from '../../../config';

const clave = (sid: string) => `sesion:revocada:${sid}`;

/**
 * Aviso rápido de sesiones revocadas para el guard (una sola sesión por usuario, gerencia 8/12).
 *
 * El guard valida el JWT de acceso sin ir a la base (spec §5.2), así que una sesión revocada seguiría entrando hasta
 * que su acceso venza (JWT_ACCESO_MIN). Al revocar se deja aquí una marca que dura lo mismo que un acceso; con ella el
 * guard responde ACCESO_EXPIRADO y el navegador intenta renovar: la base, que es la que decide, le dice SESION_CERRADA
 * con el motivo. Si la renovación sale bien (la revocación no se confirmó), la marca se borra.
 *
 * La marca guarda cuándo se revocó: solo cae un acceso emitido antes. Así un número de sesión reutilizado (una base
 * restaurada) o un acceso nuevo de una sesión que sigue viva no quedan bloqueados por una marca vieja.
 *
 * Con Redis caído no se bloquea a nadie: el guard sigue como antes y la sesión cae al vencer su acceso.
 */
@Injectable()
export class RevocacionesSesion implements OnModuleDestroy {
  private readonly logger = new Logger(RevocacionesSesion.name);
  private readonly redis: Redis;
  private readonly duracionSeg = leerConfigAuth().accesoMin * 60 + 60;

  constructor() {
    this.redis = new Redis(leerConfigRedis().url, { enableOfflineQueue: false, maxRetriesPerRequest: 1, lazyConnect: false });
    this.redis.on('error', (e) => this.logger.warn(`Redis de sesiones: ${describirError(e)}`));
  }

  marcar(sid: string): void {
    this.redis.set(clave(sid), String(Date.now()), 'EX', this.duracionSeg).catch((e) => this.logger.warn(`No se marcó la sesión ${sid}: ${describirError(e)}`));
  }

  desmarcar(sid: string): void {
    this.redis.del(clave(sid)).catch(() => undefined);
  }

  /** El acceso de esa sesión, emitido en `emitidoSeg` (iat del JWT), se dio antes de que la sesión se revocara. */
  async estaRevocado(sid: string, emitidoSeg: number): Promise<boolean> {
    try {
      const revocadaMs = Number(await this.redis.get(clave(sid)));
      return revocadaMs > 0 && emitidoSeg * 1000 <= revocadaMs;
    } catch {
      return false;
    }
  }

  async onModuleDestroy(): Promise<void> {
    this.redis.disconnect();
  }
}
