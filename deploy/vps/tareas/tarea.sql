-- Tarea del 11/12: nombre real del hotel y un usuario de práctica para el recepcionista (la base se limpia el 12/12).
-- Solo va el hash de la contraseña (argon2id); la contraseña no está en el repositorio.
SET @emp := (SELECT id FROM empresa ORDER BY id LIMIT 1);
SET @rol := (SELECT id FROM rol WHERE nombre = 'RECEPCIONISTA');
SET @suc := (SELECT id FROM sucursal WHERE empresa_id = @emp AND codigo_establecimiento = '0000');
UPDATE sucursal SET nombre = 'Hotel Mendoza' WHERE id = @suc;
UPDATE empresa SET nombre_comercial = 'Hotel Mendoza' WHERE id = @emp;
INSERT INTO usuario (empresa_id, rol_id, username, password_hash, nombres, apellidos, debe_cambiar_clave)
VALUES (@emp, @rol, 'practica', '$argon2id$v=19$m=65536,t=3,p=4$NqGR6aQ4N+Joh3xIdbFOkA$raxb0ETzn2kmtMveh6VrmlfVSeaiYlvLJ74KJfuuF6E', 'Recepción', 'de práctica', 0)
ON DUPLICATE KEY UPDATE password_hash = VALUES(password_hash), activo = 1, intentos_fallidos = 0, debe_cambiar_clave = 0;
SET @u := (SELECT id FROM usuario WHERE empresa_id = @emp AND username = 'practica');
INSERT IGNORE INTO usuario_sucursal (usuario_id, sucursal_id, es_principal) VALUES (@u, @suc, 1);
SELECT u.username, r.nombre AS rol, s.nombre AS sucursal, u.activo FROM usuario u JOIN rol r ON r.id = u.rol_id JOIN usuario_sucursal us ON us.usuario_id = u.id JOIN sucursal s ON s.id = us.sucursal_id WHERE u.id = @u;
