-- Pendientes de gerencia del 29/11: anular un check-in (con autorización) y corregir un check-out por incidente.
-- Spec: docs/superpowers/specs/2026-12-01-correcciones-estadia-design.md
INSERT INTO permiso (codigo, modulo, descripcion)
SELECT 'estancia.anular', 'RESERVAS', 'Anular un check-in recién hecho o autorizar que otro lo anule' FROM DUAL
WHERE NOT EXISTS (SELECT 1 FROM permiso WHERE codigo = 'estancia.anular');
INSERT INTO permiso (codigo, modulo, descripcion)
SELECT 'estancia.corregir', 'RESERVAS', 'Reabrir un check-out para corregirlo por un incidente' FROM DUAL
WHERE NOT EXISTS (SELECT 1 FROM permiso WHERE codigo = 'estancia.corregir');
INSERT INTO rol_permiso (rol_id, permiso_id)
SELECT r.id, p.id FROM rol r JOIN permiso p ON p.codigo IN ('estancia.anular', 'estancia.corregir')
WHERE r.nombre = 'ADMINISTRADOR' AND NOT EXISTS (SELECT 1 FROM rol_permiso x WHERE x.rol_id = r.id AND x.permiso_id = p.id);
