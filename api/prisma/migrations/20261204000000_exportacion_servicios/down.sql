DROP TRIGGER IF EXISTS trg_comp_bi_tipo;
CREATE TRIGGER trg_comp_bi_tipo BEFORE INSERT ON comprobante
FOR EACH ROW
BEGIN
  DECLARE v_cod VARCHAR(20);
  DECLARE v_envia TINYINT;
  SELECT codigo, envia_sunat INTO v_cod, v_envia FROM tipo_comprobante WHERE id = NEW.tipo_comprobante_id;
  IF (SELECT tipo_comprobante_id FROM serie WHERE id = NEW.serie_id) <> NEW.tipo_comprobante_id THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'La serie no corresponde al tipo de comprobante';
  END IF;
  IF v_envia = 0 THEN
    SET NEW.estado_sunat = 'NO_APLICA';
  ELSEIF NEW.estado_sunat = 'NO_APLICA' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Solo un comprobante INTERNO puede tener estado NO_APLICA';
  END IF;
  IF v_cod = 'FACTURA' AND NEW.cliente_tipo_doc <> '6' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'La factura requiere cliente con RUC';
  END IF;
  IF v_cod IN ('NOTA_CREDITO','NOTA_DEBITO') THEN
    IF NEW.comprobante_ref_id IS NULL OR NEW.motivo_nota_id IS NULL THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'NC/ND requiere comprobante de referencia y motivo';
    END IF;
    IF (SELECT tc.codigo FROM comprobante c JOIN tipo_comprobante tc ON tc.id = c.tipo_comprobante_id
         WHERE c.id = NEW.comprobante_ref_id) NOT IN ('FACTURA','BOLETA') THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'NC/ND solo modifican una FACTURA o BOLETA; un INTERNO se anula directamente';
    END IF;
  END IF;
END;
ALTER TABLE comprobante DROP COLUMN total_exportacion, DROP COLUMN tipo_operacion;
ALTER TABLE estancia DROP COLUMN fecha_ingreso_pais, DROP COLUMN tam_numero;
DELETE FROM tipo_documento_identidad WHERE codigo_sunat = 'B'
  AND NOT EXISTS (SELECT 1 FROM cliente c WHERE c.tipo_documento_id = tipo_documento_identidad.id);
