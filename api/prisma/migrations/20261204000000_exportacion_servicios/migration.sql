-- Exportación de servicios de hospedaje a no domiciliados (Ley del IGV art. 33 num. 4; Reglamento art. 9 num. 9.4;
-- tipo de operación 0202 del catálogo 51, afectación 40). Sin IGV, al pasaporte o documento de identidad del país del
-- huésped, con su Tarjeta Andina de Migración (TAM) y por no más de 60 días desde su ingreso al país.

-- Documento de identidad del país de residencia (catálogo 06, código B): con él ingresan al Perú, por convenio,
-- los ciudadanos de la Comunidad Andina y de Chile.
INSERT INTO tipo_documento_identidad (codigo_sunat, abreviatura, descripcion, longitud)
SELECT 'B', 'DOC EXT', 'Doc. de identidad del país de residencia (no domiciliado)', NULL
 WHERE NOT EXISTS (SELECT 1 FROM tipo_documento_identidad WHERE codigo_sunat = 'B');

-- Datos de ingreso al país del titular, por estadía (cada ingreso tiene su propia TAM)
ALTER TABLE estancia
  ADD COLUMN tam_numero         VARCHAR(20) NULL COMMENT 'Tarjeta Andina de Migración del titular' AFTER placa_vehiculo,
  ADD COLUMN fecha_ingreso_pais DATE        NULL COMMENT 'Fecha de ingreso al Perú según la TAM' AFTER tam_numero;

ALTER TABLE comprobante
  ADD COLUMN tipo_operacion    CHAR(4)        NOT NULL DEFAULT '0101' COMMENT 'Catálogo 51: 0101 venta interna, 0202 exportación de hospedaje' AFTER tipo_comprobante_id,
  ADD COLUMN total_exportacion DECIMAL(14,2)  NOT NULL DEFAULT 0.00 COMMENT 'Valor de venta de operaciones de exportación (afectación 40)' AFTER total_inafecta;

-- La factura de exportación se emite al pasaporte o documento del país del huésped (no tiene RUC)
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
  -- INTERNO: no se firma ni se envía a SUNAT
  IF v_envia = 0 THEN
    SET NEW.estado_sunat = 'NO_APLICA';
  ELSEIF NEW.estado_sunat = 'NO_APLICA' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Solo un comprobante INTERNO puede tener estado NO_APLICA';
  END IF;
  IF NEW.tipo_operacion = '0202' THEN
    -- Reglamento de Comprobantes de Pago, art. 4 num. 1.1 inc. d); sus notas heredan la operación
    IF v_cod NOT IN ('FACTURA','NOTA_CREDITO','NOTA_DEBITO') THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'La exportación de hospedaje se emite en factura';
    END IF;
    IF NEW.cliente_tipo_doc NOT IN ('7','B') OR NEW.total_exportacion <= 0 THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'La exportación de hospedaje requiere pasaporte o documento del país del huésped y un importe exportado';
    END IF;
  ELSEIF v_cod = 'FACTURA' AND NEW.cliente_tipo_doc <> '6' THEN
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
