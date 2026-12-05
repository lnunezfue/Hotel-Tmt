# S-13 (adelantado) — Reportes, indicadores y liquidación de caja

| | |
|---|---|
| Sprint | S-13 (F5) del DT-001, adelantado mientras se elige el proveedor de facturación; más lo que faltaba del S-12 (caja) |
| Fecha | 2026-11-28 |
| Estado | En implementación en la rama `s13-reportes` (sobre `operacion-real`, PR #8) |
| Requerimientos | RF-REP-01, 02, 03, 05, 06, 07, 08, 09, 10, 11 · RF-CAJ-01, 06, 07 |
| Fuera | RF-REP-04 compras (no hay módulo de compras: S-11) · RF-REP-12 registro de ventas SIRE (depende del formato de SUNAT: con el S-08 en adelante) |

## Objetivo

Que gerencia vea cómo va el hotel con los datos que ya genera la operación (reservas, estadías, cobros y caja) y pueda llevárselos a una hoja de cálculo o a PDF. Y que cada cajero cierre su turno con un arqueo por método de pago y una liquidación imprimible.

## Decisiones

| # | Decisión | Motivo |
|---|---|---|
| D1 | Un **contrato único de reporte**: título, filtros aplicados, columnas con su tipo (texto, número, moneda, fecha, porcentaje), filas, totales, tarjetas de resumen y, si aplica, series para gráficos. La pantalla y la exportación usan el mismo contrato | Un solo camino para 9 reportes; exportar es otra forma de mostrar lo mismo |
| D2 | **Hoja de cálculo**: la API genera un `.xlsx` real (`exceljs`) con formatos de moneda, fecha y porcentaje. **PDF**: vista de impresión del navegador (*Imprimir / Guardar como PDF*) con un estilo de impresión | Excel abre el archivo con números de verdad; el PDF del navegador evita una librería pesada en el servidor |
| D3 | Los reportes son de la **sucursal del token**, como todo el sistema (DT-001 §4.4). Para ver otra sucursal se cambia de sucursal arriba | La sucursal nunca sale de un parámetro del navegador |
| D4 | Fechas por **día de Lima**. El rango admite hasta 366 días | Los totales del día coinciden con el cierre del hotel |
| D5 | **Indicadores para un hotel por horas** (la estadía media es de 4 h): ocupación = horas ocupadas ÷ (habitaciones × 24 h); rotación = estadías ÷ habitaciones ÷ días; tarifa media = ingreso de hospedaje ÷ estadías; RevPAR = ingreso de hospedaje ÷ (habitaciones × días); estadía media en horas. El ingreso se toma de las estadías (precio × turnos) por fecha de ingreso, sin anuladas | La ocupación por noches diría «100 %» con una pareja de 4 h; las horas reflejan el uso real. La tarifa media por noche no tiene sentido aquí y se reemplaza por la media por estadía |
| D6 | **Ventas** desde los comprobantes emitidos (sin anulados ni rechazados), con nota de crédito en negativo, y el canal de la estadía cuando lo hay | Es lo que se cobró y se declara |
| D7 | **Estadístico**: el periodo elegido contra el periodo anterior de igual largo, por canal, tipo de habitación y turno, con variación porcentual | RF-REP-06 pide comparativos por periodo, canal y tipo |
| D8 | Libro de huéspedes con filtro **«solo no domiciliados»**: nacionalidad distinta de Perú | RF-REP-03; es el dato que pedirá la exportación sin IGV |
| D9 | **Cajas físicas** por sucursal (crear, renombrar, activar o desactivar). No se desactiva una caja con sesión abierta ni la última activa. Permiso `config.empresa` | RF-CAJ-01 |
| D10 | **Arqueo por método** al cerrar: además del efectivo contado, el cajero puede declarar lo de tarjeta, Yape, Culqi, etc. (lo que dicen sus vouchers). Se guarda esperado, declarado y diferencia por método en `caja_arqueo`. El efectivo sigue cerrando con `sp_cerrar_caja` | RF-CAJ-06 pide arqueo por método; hoy solo se contaba el efectivo |
| D11 | **Liquidación del cajero**: por sesión, con apertura y cierre, arqueo por método, comprobantes emitidos por tipo, movimientos y quién los hizo. Se imprime. La ve quien tiene `reporte.ver` o el propio cajero (`caja.cerrar`, solo las suyas) | RF-CAJ-07 y RF-REP-08 |
| D12 | Permiso de los reportes: `reporte.ver` (ADMINISTRADOR, CONTADOR, ALMACEN en el seed) | Ya existe y es el de reportes del DT-001 |

## Reportes

| Código | Requerimiento | Filtros | Contenido |
|---|---|---|---|
| `estado-habitaciones` | RF-REP-01 | — | Por piso: habitación, tipo, estado, desde cuándo, huésped, salida prevista |
| `reservas` | RF-REP-02 | desde, hasta (llegada), canal, estado | Código, llegada, salida, titular, habitaciones, canal, estado, total, adelanto |
| `libro-huespedes` | RF-REP-03 | desde, hasta (ingreso), solo no domiciliados | Los campos del libro |
| `ventas` | RF-REP-05 | desde, hasta, canal, tipo de comprobante | Resumido: documento, fecha, cliente, tipo, canal, base, IGV, descuento, total, estado SUNAT; serie diaria |
| `ventas-detalle` | RF-REP-05 | ídem | Línea por línea con categoría |
| `estadistico` | RF-REP-06, 07 | desde, hasta | Periodo vs. anterior por canal, tipo de habitación y turno; series para gráficos |
| `liquidacion-cajero` | RF-REP-08 | desde, hasta, usuario | Sesiones con apertura, cierre, ingresos y egresos por método, esperado, declarado, diferencia |
| `indicadores` | RF-REP-09 | desde, hasta | Ocupación, rotación, tarifa media, RevPAR, estadía media; serie diaria |
| `comprobantes-sunat` | RF-REP-10 | desde, hasta | Conteo e importe por estado SUNAT y lista de los no aceptados |

Exportación (RF-REP-11): `GET /reportes/:codigo` (JSON) y `GET /reportes/:codigo/xlsx` (archivo).

## Caja

| Método y ruta | Permiso | Auditoría |
|---|---|---|
| `GET /caja/cajas` | `config.empresa` o `caja.abrir` | — |
| `POST /caja/cajas` `{ nombre }` · `PATCH /caja/cajas/:id` `{ nombre?, activo? }` | `config.empresa` | `caja.crear` · `caja.editar` |
| `POST /caja/cerrar` agrega `declarados?: [{ metodoPagoId, monto }]` | `caja.cerrar` | `caja.cerrar` |
| `GET /caja/sesiones?desde&hasta&usuarioId` | `reporte.ver` o `caja.cerrar` (solo las propias) | — |
| `GET /caja/sesiones/:id/liquidacion` | ídem | — |

Migración `20261128000000_caja_arqueo`: tabla `caja_arqueo` (sesión, método, esperado, declarado, diferencia generada, único por sesión y método).

## Pantallas

- **Reportes** (menú, permiso `reporte.ver`): lista de reportes a la izquierda; a la derecha, filtros, tarjetas de resumen, gráfico si aplica, tabla, y *Descargar Excel* / *Imprimir o PDF*.
- **Caja**: al cerrar, el arqueo por método; pestaña *Turnos anteriores* con la liquidación de cada sesión, imprimible.
- **Configuración → Cajas**: alta, renombrar y activar o desactivar.

## Pruebas

- Unitarias: dominio de indicadores (horas ocupadas recortadas por día, rotación, tarifa media, RevPAR), comparación entre periodos, arqueo por método, rango de fechas.
- Integración: cada reporte responde con columnas y filas coherentes con datos creados en la prueba; filtros; `.xlsx` válido (tipo y firma ZIP); permisos 403; cajas (alta, duplicada, no desactivar con sesión abierta); cierre con arqueo por método; liquidación con comprobantes y movimientos; un cajero no ve la liquidación de otro.
