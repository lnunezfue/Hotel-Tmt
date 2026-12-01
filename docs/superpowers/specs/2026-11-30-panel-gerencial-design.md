# Panel gerencial, ventas y liquidación de cajas

| | |
|---|---|
| Fecha | 2026-11-30 |
| Estado | Implementado en la rama `gerencia-demo` (sobre `operacion-real`) |
| Origen | Gerencia pidió ver el aplicativo completo (revisión del 1/12) |
| Requerimientos | RF-REP-05, 06, 07, 08, 09, 10 y 11 (parcial); actor «Gerencia» del DT-001 §01 |

Adelanta parte de la fase F5 (reportes) porque es lo que gerencia necesita para evaluar el sistema. Los doce reportes completos, con PDF nativo y el registro de ventas SIRE, siguen en F5.

## 1. Qué se agrega

| Pantalla | Quién | Qué responde |
|---|---|---|
| **Panel gerencial** (`/gerencia`) | `reporte.ver` (Gerencia, Administración, Contador) | ¿Cuánto vendimos, qué tan ocupado estuvo el hotel y cómo vamos contra el periodo anterior? Por sucursal o todas juntas |
| **Ventas y comprobantes** (`/ventas`) | `comprobante.emitir`, `reporte.ver` o `caja.abrir` | ¿Qué se emitió en el periodo, a quién, cómo pagó y en qué estado está ante SUNAT? Reimpresión de cada comprobante |
| **Cierres recientes** (en Caja) | `caja.abrir` | Liquidación de cada turno: ventas por método de pago, efectivo esperado, contado y diferencia |
| **Reservas · Día por horas** | `reserva.ver` | El día de 06:00 a 06:00 con la hora actual; reservar desde una hora libre. Vista por defecto en sucursales con franjas de salida |
| **Ingreso** | — | Pantalla de bienvenida con la propuesta del sistema; en la demo y en desarrollo, accesos rápidos por rol |

## 2. Indicadores (RF-REP-09)

El hotel vende por horas, así que los indicadores clásicos (por noche) se adaptan:

| Indicador | Cálculo |
|---|---|
| Ventas | Suma de comprobantes no anulados del periodo (por fecha y hora de emisión) |
| Ocupación | Horas-habitación ocupadas dentro del periodo ÷ (habitaciones activas × horas del periodo). Una estadía que cruza el borde cuenta solo su parte |
| Tarifa media por estadía | Ingreso de hospedaje (líneas ZZ) ÷ estadías que empezaron en el periodo |
| RevPAR | Ingreso de hospedaje ÷ (habitaciones × días) |
| Rotación | Estadías ÷ (habitaciones × días) |
| Estadía promedio | Duración media de las estadías terminadas |

**Comparación**: contra el periodo anterior del mismo largo. Si el periodo llega a hoy, ambos se cortan a la misma hora («hoy hasta las 10:00 vs ayer hasta las 10:00»): el día en curso no se compara contra días completos. La variación es `null` si antes no hubo nada.

Además: ventas por día (serie temporal), llegadas por hora del día, turnos más vendidos, cobros por método de pago, hospedaje por canal y por tipo de habitación, comprobantes por estado SUNAT y por tipo, comparativo de sucursales y arqueos del periodo. Exporta a CSV (Excel) e imprime/PDF con el navegador.

## 3. API

| Método | Ruta | Permiso |
|---|---|---|
| GET | `/reportes/resumen?desde&hasta&sucursal=todas\|id` | `reporte.ver`. Alcance: sucursales asignadas al usuario; otra → 403. Periodo de hasta un año |
| GET | `/comprobantes/ventas?desde&hasta&tipo&estado&q` | `comprobante.emitir`, `reporte.ver` o `caja.abrir`. Hasta 1000 filas y totales del filtro completo |
| GET | `/caja/cierres` | `caja.abrir` o `reporte.ver`. Últimas 15 cajas cerradas de la sucursal |

Dominio puro en `reportes/domain/indicadores.ts` (rango de Lima, periodo anterior, horas dentro del periodo, indicadores, variación, agrupación) con pruebas unitarias.

## 4. Datos de ejemplo

- `prisma/seed-historial.ts`: 60 días de operación determinista (semilla fija). Hotel Centro: parejas por horas, llegadas concentradas de tarde y noche, más movimiento los fines de semana, pago adelantado (efectivo, Culqi, Yape) y alguna factura a empresas. Hostal: estadías largas, cobro al salir, Booking. Cada estadía tiene su comprobante numerado sin saltos en orden de cobro, su pago y su movimiento en la caja del turno; las cajas de cada día se cierran con su arqueo (casi siempre cuadran). La historia llega hasta 45 minutos antes y no pisa las habitaciones ocupadas o en limpieza.
- Rol **GERENCIA** (`reporte.ver`, `reserva.ver`) y usuario `gerencia`, que entra directo a su panel.

## 5. Demo web

La captura (`web/scripts/capturar-demo.mjs`) guarda los cinco periodos rápidos del panel para todas las sucursales y cada una, 30 días de ventas, el detalle de los comprobantes recientes y los cierres. La API simulada busca el periodo capturado que coincide con las fechas pedidas, corrido a hoy (o sin correr, para un mes cerrado). Recorrido guiado de 8 pasos (el último: ver el resultado como gerencia).

## 6. Calidad de interfaz

- Sin desborde horizontal en el celular: pestañas y filtros con desplazamiento propio; verificado pantalla por pantalla en iPhone 13.
- Gráficos con Recharts (el del DT-001), sin animación para que se impriman completos, con tooltip y vista de tabla; colores validados para daltonismo.
- Variaciones con flecha y signo, no solo color.

## 7. Pendiente (F5)

Los doce reportes con filtros completos, exportación nativa a XLSX y PDF, registro de ventas SIRE, reporte de compras (depende de F4) y libro de huéspedes con filtro de no domiciliados.
