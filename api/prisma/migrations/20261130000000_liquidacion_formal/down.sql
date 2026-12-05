-- Reversión manual: ejecutar con el cliente mysql y borrar la fila de _prisma_migrations
DELETE rp FROM rol_permiso rp JOIN permiso p ON p.id = rp.permiso_id WHERE p.codigo = 'caja.supervisar';
DELETE FROM permiso WHERE codigo = 'caja.supervisar';
ALTER TABLE caja_movimiento DROP COLUMN documento;
ALTER TABLE caja_sesion
  DROP FOREIGN KEY fk_cs_revisor,
  DROP KEY ix_cs_revisor,
  DROP COLUMN revision_comentario,
  DROP COLUMN revisado_at,
  DROP COLUMN revisado_por,
  DROP COLUMN revision_estado;
DROP TABLE caja_arqueo_denominacion;
