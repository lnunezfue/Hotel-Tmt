-- Una sola sesión por usuario (gerencia 8/12): al ingresar en otro dispositivo se cierran las demás con este motivo.
ALTER TABLE sesion_usuario MODIFY motivo_revocacion
  ENUM('LOGOUT','INACTIVIDAD','REUSO','USUARIO_INACTIVO','EXPIRADA','ADMIN','CAMBIO_CLAVE','OTRO_DISPOSITIVO') NULL;
