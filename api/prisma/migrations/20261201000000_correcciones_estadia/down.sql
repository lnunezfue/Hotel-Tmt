-- Reversión manual: ejecutar con el cliente mysql y borrar la fila de _prisma_migrations.
DELETE rp FROM rol_permiso rp JOIN permiso p ON p.id = rp.permiso_id WHERE p.codigo IN ('estancia.anular', 'estancia.corregir');
DELETE FROM permiso WHERE codigo IN ('estancia.anular', 'estancia.corregir');
