-- Liquidación de caja formal (observaciones de gerencia del 29/11, D8–D12)
-- Spec: docs/superpowers/specs/2026-11-30-observaciones-gerencia-design.md

-- Conteo del efectivo por denominación al cerrar el turno: el efectivo declarado es la suma de esta tabla.
CREATE TABLE caja_arqueo_denominacion (
  id               BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  caja_sesion_id   BIGINT UNSIGNED NOT NULL,
  denominacion     DECIMAL(6,2)  NOT NULL COMMENT 'Valor del billete o moneda en soles',
  cantidad         INT UNSIGNED  NOT NULL,
  subtotal         DECIMAL(14,2) GENERATED ALWAYS AS (denominacion * cantidad) STORED,
  PRIMARY KEY (id),
  UNIQUE KEY uk_denominacion (caja_sesion_id, denominacion),
  CONSTRAINT fk_denominacion_sesion FOREIGN KEY (caja_sesion_id) REFERENCES caja_sesion (id),
  CONSTRAINT ck_denominacion_valor CHECK (denominacion IN (200, 100, 50, 20, 10, 5, 2, 1, 0.50, 0.20, 0.10))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
  COMMENT='Arqueo del efectivo por billetes y monedas al cerrar una sesión de caja';

-- Revisión del supervisor: pendiente al cerrar, luego conforme (definitivo) u observada con comentario.
ALTER TABLE caja_sesion
  ADD COLUMN revision_estado     ENUM('PENDIENTE','CONFORME','OBSERVADA') NULL AFTER observaciones,
  ADD COLUMN revisado_por        INT UNSIGNED NULL AFTER revision_estado,
  ADD COLUMN revisado_at         DATETIME     NULL AFTER revisado_por,
  ADD COLUMN revision_comentario VARCHAR(500) NULL AFTER revisado_at,
  ADD KEY ix_cs_revisor (revisado_por),
  ADD CONSTRAINT fk_cs_revisor FOREIGN KEY (revisado_por) REFERENCES usuario (id);
UPDATE caja_sesion SET revision_estado = 'PENDIENTE' WHERE estado = 'CERRADA';

-- Sustento de los egresos: número de la boleta, factura o recibo del proveedor.
ALTER TABLE caja_movimiento ADD COLUMN documento VARCHAR(40) NULL AFTER descripcion;

INSERT INTO permiso (codigo, modulo, descripcion)
SELECT 'caja.supervisar', 'CAJA', 'Revisar la liquidación de caja y darle conformidad' FROM DUAL
WHERE NOT EXISTS (SELECT 1 FROM permiso WHERE codigo = 'caja.supervisar');
INSERT INTO rol_permiso (rol_id, permiso_id)
SELECT r.id, p.id FROM rol r JOIN permiso p ON p.codigo = 'caja.supervisar'
WHERE r.nombre IN ('ADMINISTRADOR', 'CONTADOR') AND NOT EXISTS (SELECT 1 FROM rol_permiso x WHERE x.rol_id = r.id AND x.permiso_id = p.id);
