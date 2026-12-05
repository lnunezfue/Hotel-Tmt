-- S-13/S-12: arqueo de caja por método de pago al cerrar el turno
-- Spec: docs/superpowers/specs/2026-11-28-s13-reportes-caja-design.md

-- Lo que el sistema esperaba y lo que el cajero declaró por cada método (vouchers de tarjeta, Yape, Culqi...).
-- El efectivo sigue en caja_sesion (sp_cerrar_caja); aquí se guarda también para el arqueo completo.
CREATE TABLE caja_arqueo (
  id               BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  caja_sesion_id   BIGINT UNSIGNED NOT NULL,
  metodo_pago_id   TINYINT UNSIGNED NOT NULL,
  esperado         DECIMAL(14,2) NOT NULL,
  declarado        DECIMAL(14,2) NOT NULL,
  diferencia       DECIMAL(14,2) GENERATED ALWAYS AS (declarado - esperado) STORED,
  PRIMARY KEY (id),
  UNIQUE KEY uk_arqueo (caja_sesion_id, metodo_pago_id),
  KEY ix_arqueo_metodo (metodo_pago_id),
  CONSTRAINT fk_arqueo_sesion FOREIGN KEY (caja_sesion_id) REFERENCES caja_sesion (id),
  CONSTRAINT fk_arqueo_metodo FOREIGN KEY (metodo_pago_id) REFERENCES metodo_pago (id),
  CONSTRAINT ck_arqueo_montos CHECK (esperado >= -99999999 AND declarado >= 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
  COMMENT='Arqueo por método de pago al cerrar una sesión de caja';
