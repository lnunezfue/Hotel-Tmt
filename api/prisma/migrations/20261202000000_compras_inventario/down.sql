DELETE rp FROM rol_permiso rp JOIN permiso p ON p.id = rp.permiso_id WHERE p.codigo = 'inventario.gestionar';
DELETE FROM permiso WHERE codigo = 'inventario.gestionar';
DELETE FROM unidad_medida WHERE codigo_sunat IN ('BO', 'CA', 'BG', 'PK', 'RO', 'DZN', 'PR', 'SET', 'GRM', 'MLT', 'GLL', 'MTR');
DELETE FROM tipo_comprobante WHERE codigo = 'OTRO';
DELETE FROM concepto_movimiento WHERE ambito = 'INVENTARIO' AND codigo IN ('TRANSFERENCIA_SALIDA', 'TRANSFERENCIA_INGRESO');

ALTER TABLE movimiento_inventario
  DROP FOREIGN KEY fk_mi_par,
  DROP FOREIGN KEY fk_mi_cargo,
  DROP KEY ix_mi_par,
  DROP KEY ix_mi_cargo,
  DROP COLUMN movimiento_par_id,
  DROP COLUMN estancia_cargo_id;

ALTER TABLE compra
  DROP FOREIGN KEY fk_compra_uanul,
  DROP KEY ix_compra_uanul,
  DROP COLUMN anulada_at,
  DROP COLUMN usuario_anulacion_id,
  DROP COLUMN motivo_anulacion;

ALTER TABLE compra_detalle
  DROP FOREIGN KEY fk_cd_afec,
  DROP KEY ix_cd_afec,
  DROP COLUMN tipo_afectacion_igv_id;
