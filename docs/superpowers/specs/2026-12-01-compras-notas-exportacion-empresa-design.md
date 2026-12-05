# Compras, notas, exportación, empresa y reportes de compras (1/12/2026)

Avance de lo que el DT-001 pide fuera de la conexión con SUNAT (que sigue en F3). Todo queda listo para que el
proveedor de facturación lo envíe: los comprobantes nuevos salen por `GET /comprobantes/:id/estructura`.

## 1. Compras e inventario (S-11, RF-COM-01 a 08)

- Módulo `api/src/modules/compras`. Migración `20261202000000_compras_inventario`.
- Compra: proveedor (RUC con dígito verificador), tipo de documento, serie y número únicos por proveedor, moneda PEN o
  USD (con tipo de cambio; si no se indica se toma el último registrado), precios con o sin IGV, afectación por línea.
- Stock por sucursal y producto; costo promedio ponderado en soles; kardex con saldo. Conceptos: compra, consumo,
  ajuste positivo/negativo, merma, transferencia, devolución al proveedor, devolución del cliente.
- Anular una compra devuelve la mercadería al proveedor; si ya se consumió, no se anula (409).
- La tiendita descuenta stock al cargar y lo repone si se anula el cargo. Un producto con precio 0 es un insumo.

## 2. Notas de crédito y débito (RF-FAC-12, 15)

- Dominio puro `facturacion/domain/nota.ts`. Cada motivo tiene una forma: TOTAL (NC 01, 02, 06), ÍTEMS (NC 05, 07) o
  MONTO (NC 04, 09; ND 01, 02, 03). NC 03 (corrección de descripción) y 13 (ajuste de fechas o montos de pago a
  crédito) no se ofrecen: no aplican al hotel hoy.
- La serie empieza con la letra del comprobante modificado (F o B). Seed: FC0n, BC0n, FD0n, BD0n por sucursal.
- No se acredita más que el saldo (total − notas de crédito previas); TOTAL solo si no hubo notas de crédito.
- Devolución (06, 07): los bienes con control de stock vuelven al almacén (`DEVOLUCION_CLIENTE`).
- `comprobante_detalle.item_ref` (migración `20261203000000_notas_credito_debito`) enlaza la línea con la del origen.
- Ventas, reportes y panel gerencial restan las NC. La cuenta de la estadía no cuenta las notas como cobro.
- El dinero que se devuelva se registra a mano como egreso de caja (pendiente de definir con el hotel).

## 3. Exportación de hospedaje a no domiciliados

Fuentes: Ley del IGV art. 33 num. 4 y Apéndice V; Reglamento de la Ley del IGV art. 9 num. 9.4; DS 342-2017-EF;
Reglamento de Comprobantes de Pago art. 4 num. 1.1 inc. d); catálogos 51 (0202), 07 (40) y 06 (7, B); informes SUNAT
170-2015, 101-2016 y 050-2017.

- Solo **factura** (RCP art. 4 num. 1.1 inc. d: las boletas solo sirven para exportaciones del Nuevo RUS), a nombre del
  pasaporte o documento del país del huésped (sin RUC), con su TAM y fecha de ingreso.
- Hasta 60 días desde el ingreso al país (se valida contra la salida). El DT-001 dice «acumulados en el año»: queda
  por confirmar con el contador.
- El hospedaje va con afectación 40 por su valor de venta (precio de lista ÷ 1,18); lo de la tiendita sigue gravado.
  Tipo de operación 0202, `total_exportacion`, leyenda del D. Leg. 919 en observaciones. Sin descuento global.
- El trigger `trg_comp_bi_tipo` lo exige en la base (migración `20261204000000_exportacion_servicios`).
- A confirmar con el contador: mezclar afectación 40 y 10 en la misma factura, y que el huésped pague el valor sin IGV.

## 4. Empresa, sucursales, certificado y tipo de cambio (RF-SEG-01, 02, 07)

- `organizacion/empresa.controller.ts` (`/empresa`, permiso `config.empresa`).
- El RUC no cambia. Pasar a PRODUCCIÓN exige un certificado vigente registrado.
- Sucursal: código de establecimiento de 4 dígitos (no cambia si ya emitió), ubigeo (si no está en el catálogo se
  registra con sus nombres), desactivar solo sin estadías en curso ni caja abierta y si no es la última activa.
  Quien la crea queda asignado. Una sucursal desactivada sale de las sesiones de sus usuarios.
- Certificado digital: solo su vigencia (alias, emisor, serie, fechas); el archivo .pfx y su clave los custodia el
  proveedor (RNF-17). Aviso en el encabezado desde 30 días antes, si venció, o si se emite en producción sin certificado.
- Tipo de cambio del dólar: uno por día (corregible), compra ≤ venta, 4 decimales, no futuro.

## 5. Reportes (RF-REP-04, RF-REP-12)

- `compras` y `compras-detalle`: solo compras registradas, convertidas a soles al tipo de cambio del documento.
- `registro-ventas`: columnas del formato 14.1 para toda la empresa (RUC). NC en negativo con su referencia,
  anulados en cero, sin internos ni rechazados. Con el SIRE, SUNAT arma la propuesta desde los comprobantes enviados:
  este reporte sirve para cuadrarla, no para cargarla.
