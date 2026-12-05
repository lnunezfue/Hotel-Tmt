-- Compras, proveedores e inventario (S-11 del DT-001: RF-COM-01 a RF-COM-08).
-- Las tablas proveedor, compra, compra_detalle, producto_stock y movimiento_inventario ya vienen del esquema
-- inicial; aquí se completan con lo que exigen los requerimientos.

-- RF-COM-03: cada línea de la compra lleva su tipo de afectación al IGV (catálogo 07)
ALTER TABLE compra_detalle
  ADD COLUMN tipo_afectacion_igv_id TINYINT UNSIGNED NULL AFTER producto_id;
UPDATE compra_detalle SET tipo_afectacion_igv_id = (SELECT id FROM tipo_afectacion_igv WHERE codigo_sunat = '10');
ALTER TABLE compra_detalle
  MODIFY tipo_afectacion_igv_id TINYINT UNSIGNED NOT NULL,
  ADD KEY ix_cd_afec (tipo_afectacion_igv_id),
  ADD CONSTRAINT fk_cd_afec FOREIGN KEY (tipo_afectacion_igv_id) REFERENCES tipo_afectacion_igv (id);

-- Anular una compra deja quién, cuándo y por qué (el documento no se borra)
ALTER TABLE compra
  ADD COLUMN motivo_anulacion VARCHAR(250) NULL AFTER observaciones,
  ADD COLUMN usuario_anulacion_id INT UNSIGNED NULL AFTER motivo_anulacion,
  ADD COLUMN anulada_at DATETIME NULL AFTER usuario_anulacion_id,
  ADD KEY ix_compra_uanul (usuario_anulacion_id),
  ADD CONSTRAINT fk_compra_uanul FOREIGN KEY (usuario_anulacion_id) REFERENCES usuario (id);

-- Salida por consumo de la habitación: el kardex apunta al cargo para devolverlo si el cargo se anula.
-- Transferencia entre sucursales: la salida y el ingreso se enlazan entre sí.
ALTER TABLE movimiento_inventario
  ADD COLUMN estancia_cargo_id BIGINT UNSIGNED NULL AFTER comprobante_detalle_id,
  ADD COLUMN movimiento_par_id BIGINT UNSIGNED NULL
    COMMENT 'Transferencia: el movimiento de la otra sucursal' AFTER estancia_cargo_id,
  ADD KEY ix_mi_cargo (estancia_cargo_id),
  ADD KEY ix_mi_par (movimiento_par_id),
  ADD CONSTRAINT fk_mi_cargo FOREIGN KEY (estancia_cargo_id) REFERENCES estancia_cargo (id),
  ADD CONSTRAINT fk_mi_par FOREIGN KEY (movimiento_par_id) REFERENCES movimiento_inventario (id);

-- RF-COM-06: la transferencia entre sucursales es un egreso en el origen y un ingreso en el destino
INSERT IGNORE INTO concepto_movimiento (tipo_movimiento_id, ambito, codigo, descripcion)
SELECT tm.id, 'INVENTARIO', x.codigo, x.descr FROM tipo_movimiento tm
JOIN (SELECT 'EGRESO' t, 'TRANSFERENCIA_SALIDA' codigo, 'Transferencia a otra sucursal' descr UNION ALL
      SELECT 'INGRESO', 'TRANSFERENCIA_INGRESO', 'Transferencia desde otra sucursal') x
  ON x.t = tm.codigo;

-- RF-COM-02: "factura, boleta, guía de remisión u otro". El tipo «otro» (ticket, recibo) es solo de compras.
INSERT IGNORE INTO tipo_comprobante (codigo, codigo_sunat, descripcion, prefijo_serie, envia_sunat, uso_venta) VALUES
  ('OTRO', '00', 'Otro documento (ticket, recibo)', NULL, 0, 0);

-- RF-COM-04: unidades de medida del catálogo 03 de SUNAT (UN/ECE Rec. 20) usadas en un hotel
INSERT IGNORE INTO unidad_medida (codigo_sunat, descripcion) VALUES
  ('BO', 'Botella'), ('CA', 'Lata'), ('BG', 'Bolsa'), ('PK', 'Paquete'), ('RO', 'Rollo'), ('DZN', 'Docena'),
  ('PR', 'Par'), ('SET', 'Juego'), ('GRM', 'Gramo'), ('MLT', 'Mililitro'), ('GLL', 'Galón'), ('MTR', 'Metro');

-- Permisos: compras (ya existía compra.registrar) e inventario
INSERT IGNORE INTO permiso (codigo, modulo, descripcion) VALUES
  ('inventario.gestionar', 'COMPRAS', 'Ver stock y kardex, ajustar, transferir y anular compras');

INSERT IGNORE INTO rol_permiso (rol_id, permiso_id)
SELECT r.id, p.id
FROM rol r
JOIN permiso p ON p.codigo IN ('compra.registrar', 'inventario.gestionar')
WHERE r.nombre IN ('ADMINISTRADOR', 'ALMACEN');
