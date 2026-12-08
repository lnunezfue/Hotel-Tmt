-- Franjas de salida por turno (gerencia 8/12): una franja se aplica solo a los turnos elegidos; sin turnos, a todos.
-- Dos franjas pueden compartir horario si son para turnos distintos, así que deja de ser único el inicio por sucursal.
CREATE TABLE sucursal_franja_turno (
  franja_id INT UNSIGNED NOT NULL,
  turno_id  TINYINT UNSIGNED NOT NULL,
  PRIMARY KEY (franja_id, turno_id),
  KEY ix_sft_turno (turno_id),
  CONSTRAINT fk_sft_franja FOREIGN KEY (franja_id) REFERENCES sucursal_franja_salida (id) ON DELETE CASCADE,
  CONSTRAINT fk_sft_turno FOREIGN KEY (turno_id) REFERENCES turno (id)
) ENGINE=InnoDB COMMENT='Turnos a los que se aplica cada franja de salida';

ALTER TABLE sucursal_franja_salida ADD KEY ix_franja_sucursal (sucursal_id, desde), DROP INDEX uk_franja_desde;
