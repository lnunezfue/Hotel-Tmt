# Salidas por consumo: cliente y comprobante en el almacén (16/12)

Aprobado el 16/12. Cierra el requerimiento «Venta de productos en hotel»: el registro de productos y categorías, las
compras con proveedor y costo, y el precio de venta por producto ya estaban hechos (S-11, 01/12). Faltaba que cada
salida del almacén muestre a quién se vendió y con qué comprobante.

## Intención

- Del lado del almacén, saber a qué huésped y a qué habitación se le vendió cada producto, y con qué boleta o factura.
- Un reporte de lo vendido con su costo y su margen.
- Poder ordenar el catálogo (renombrar o desactivar categorías) y ver cómo cambió el precio de cada producto.

**El cliente es siempre el huésped.** Se mantiene D7 (30/11): no hay venta en mostrador a quien no está hospedado.

## No es parte de esto

- Venta directa sin habitación (D7).
- Precio distinto por sucursal o listas de precios: el precio sigue siendo uno por producto.
- Elegir la afectación del IGV del producto (sigue gravado, código 10).
- Reponer un consumo devuelto con nota de crédito al costo de su salida original (sigue al costo promedio vigente).

## Cómo se arma (decisión de diseño)

**Opciones consideradas:**

1. *Solo leer la cadena que ya existe*: consumo (`estancia_cargo`) → comprobante (`estancia_cargo.comprobante_id`), y
   consumo → salida (`movimiento_inventario.estancia_cargo_id`). No escribe nada nuevo, pero la salida no queda
   enlazada con su línea del comprobante.
2. *Escribir el enlace al emitir y leer por la cadena*: al emitir, cada salida apunta a su línea del comprobante
   (`movimiento_inventario.comprobante_detalle_id`, campo que ya existe y hoy solo usan las notas de crédito). La
   lectura del kardex y del reporte va por el consumo, así que los cobros anteriores se ven igual sin corregir datos.
3. *Escribir el enlace y corregir los datos viejos con una migración*: el detalle del comprobante no guarda de qué
   consumo viene, así que habría que adivinar por producto y cantidad.

**Elegida: 2.** Cada consumo sale como una línea propia del comprobante (`emision.ts` crea una línea por cada
pendiente, en orden), así que el enlace es exacto. Sin migración de base de datos.

## Diseño

1. **Enlace al emitir.** En `cobrar` (cobro adelantado y check-out), después de crear el comprobante, cada línea que
   viene de un consumo (`cargoId`) enlaza su salida `VENTA` del kardex con la línea del comprobante
   (`comprobante_detalle_id`). Mismo enlace en la exportación (las líneas conservan `cargoId`). Los consumos sin
   control de stock no tienen salida: no se enlaza nada.
2. **Kardex.** Cada salida por consumo muestra «Hab. 101 · Juan Pérez · B001-00000123», o «pendiente de cobro» si el
   consumo aún no se cobró. La devolución por consumo anulado muestra la habitación y el huésped. El huésped es el
   titular de la estadía.
3. **Reporte «Salidas por consumo»** en Reportes, con su Excel como los demás. Rango de fechas y filtro por categoría.
   Columnas: fecha, habitación, huésped, producto, categoría, cantidad, precio de venta, costo unitario, margen,
   comprobante y cliente del comprobante (difiere del huésped cuando la factura va a una empresa). Los consumos
   anulados no salen. Entran los consumos de productos sin control de stock, con costo 0 (no tienen salida en el
   kardex). Permiso `reporte.ver`.
4. **Categorías.** En Productos: cambiar el nombre y activar o desactivar
   (`PATCH /productos/categorias/:id`, permisos `config.empresa` o `inventario.gestionar`, auditado). Una categoría
   desactivada no se ofrece al crear o mover productos; sus productos no cambian.
5. **Historial de precios.** Al abrir un producto en Productos: fecha, usuario y precio de antes y de después de
   cada cambio, más el precio con que se creó. Sale de la auditoría (`producto.crear` y `producto.editar` de la tabla
   `producto`), sin tabla nueva (`GET /productos/:id/precios`).

## Queda para quien lo construya

- Cómo mostrar la línea del kardex en pantallas angostas.
- El orden de las columnas del Excel.
- El modo demo (`web/src/demo/servidor.ts`) acompaña los endpoints nuevos.
