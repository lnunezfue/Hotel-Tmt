import { SetMetadata } from '@nestjs/common';
import { AccionAuditoria } from './domain/acciones';

export const AUDITAR_KEY = 'auditar';
/** Acciones que el endpoint debe dejar en la auditoría; con varias, basta una (p. ej. crear o reactivar). */
export const Auditar = (...acciones: [AccionAuditoria, ...AccionAuditoria[]]) => SetMetadata(AUDITAR_KEY, acciones);
