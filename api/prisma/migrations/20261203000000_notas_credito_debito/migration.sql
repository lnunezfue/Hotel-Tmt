-- Notas de crédito y débito (RF-FAC-12, RF-FAC-15)
-- La línea de una nota por ítem recuerda qué línea del comprobante de origen acredita: así se sabe cuánto queda
-- por devolver de cada una y una segunda nota no puede pasarse.
ALTER TABLE comprobante_detalle
  ADD COLUMN item_ref SMALLINT UNSIGNED NULL COMMENT 'NC/ND: item del comprobante de origen que modifica' AFTER item;
