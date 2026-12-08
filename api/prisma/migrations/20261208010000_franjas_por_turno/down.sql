DROP TABLE sucursal_franja_turno;
-- Si quedaron dos franjas con el mismo inicio, se conserva la primera
DELETE f2 FROM sucursal_franja_salida f2 JOIN sucursal_franja_salida f1
  ON f1.sucursal_id = f2.sucursal_id AND f1.desde = f2.desde AND f1.id < f2.id;
ALTER TABLE sucursal_franja_salida ADD UNIQUE KEY uk_franja_desde (sucursal_id, desde), DROP INDEX ix_franja_sucursal;
