UPDATE sesion_usuario SET motivo_revocacion = 'ADMIN' WHERE motivo_revocacion = 'OTRO_DISPOSITIVO';
ALTER TABLE sesion_usuario MODIFY motivo_revocacion
  ENUM('LOGOUT','INACTIVIDAD','REUSO','USUARIO_INACTIVO','EXPIRADA','ADMIN','CAMBIO_CLAVE') NULL;
