# Correcciones de la estadía: pendientes de gerencia del 29/11

| | |
|---|---|
| Fecha | 2026-12-01 |
| Estado | Implementado en la rama `revision-gerencia` |
| Origen | Los tres puntos que quedaron pendientes en `2026-11-30-observaciones-gerencia-design.md` |

## 1. Qué pidió gerencia

1. **Pago adelantado en el check-in con reserva.** El hotel cobra al ingresar; con una reserva había que hacer el check-in y luego buscar la estadía para cobrar.
2. **Editar un check-out por incidente**, con permiso de administrador: al revisar la habitación aparece algo roto o un consumo sin cobrar.
3. **Anular un check-in** porque al huésped no le gustó la habitación, con autorización.

## 2. Decisiones

- **D1 Reserva con pago adelantado.** Si la sucursal cobra al ingreso y la reserva tiene saldo, el botón dice «Hacer check-in y cobrar» y al terminar abre el cobro de esa estadía (boleta, factura o nota interna, pago dividido, vuelto). El adelanto que dejó al reservar ya está descontado. Si el cobro no se completa, la estadía queda en curso con su aviso de «falta el pago adelantado», como antes.
- **D2 Anular un check-in** (`POST /estancias/:id/anular`, `{ motivo, autorizacion?: { usuario, clave } }`):
  - Solo una estadía en curso, dentro de los **60 minutos** del check-in y **sin consumos** (si los hay, se anulan primero). Pasado ese plazo es un check-out normal.
  - Motivo de 10 caracteres o más.
  - Quien tiene el permiso nuevo `estancia.anular` (ADMINISTRADOR) anula directamente. Recepción (`estancia.checkin`) necesita el **usuario y la contraseña de un supervisor** con ese permiso, de la misma empresa y distinto de quien pide. Errores `REQUIERE_AUTORIZACION` y `AUTORIZACION_INVALIDA` (403).
  - En una transacción: un movimiento **DEVOLUCION** en la caja abierta por cada pago (no se devuelve lo cobrado por la OTA), los comprobantes pasan a **ANULADO** (la comunicación de baja ante SUNAT es F3), la estadía a ANULADA, la habitación a limpieza y la reserva a CANCELADA si no le queda otra estadía.
  - Si el comprobante también cubre otra habitación de la reserva, no se anula aquí (409).
  - Auditoría `estancia.anular` con motivo, quién autorizó, minutos, comprobantes y monto devuelto.
- **D3 Corregir un check-out** (`POST /estancias/:id/reabrir`, `{ motivo }`, permiso nuevo `estancia.corregir`, ADMINISTRADOR):
  - Solo una estadía FINALIZADA, hasta **24 horas** después del check-out, si la habitación está en limpieza o libre y no tiene otra estadía.
  - La estadía vuelve a ACTIVA, la habitación a OCUPADA, la reserva a EN_CURSO y la salida prevista es la que tenía o dentro de 2 h, lo que sea más tarde.
  - Lo ya cobrado no se vuelve a cobrar: se carga el incidente como consumo y el check-out emite un comprobante solo por eso.
  - Auditoría `estancia.reabrir`.
  - `GET /estancias/habitacion/:id/ultima` devuelve el último check-out de la habitación dentro de las 24 h (o nada) para mostrarlo en el tablero y el plano.

## 3. Pantallas

| Dónde | Qué |
|---|---|
| Estadía en curso | Enlace «¿No se queda? Anular el check-in (quedan N min)». Explica qué se devuelve, qué comprobante se anula y que la habitación pasa a limpieza. Motivos rápidos y, sin el permiso, usuario y contraseña del supervisor. Botón rojo «Anular y devolver S/ …» |
| Tablero y plano | En una habitación libre o en limpieza: «Último check-out» (titular y hora). Administración ve «Corregir check-out» con motivos rápidos; al reabrir se abre la estadía para cargar el incidente. Recepción ve que administración puede corregirlo |
| Reservas | Saldo a cobrar en el check-in, «Hacer check-in y cobrar» y el cobro en el mismo paso |

## 4. Base de datos

Migración `20261201000000_correcciones_estadia` (con `down.sql`): permisos `estancia.anular` y `estancia.corregir` asignados a ADMINISTRADOR. No hay tablas nuevas: se usan los estados existentes (estancia ANULADA, comprobante ANULADO) y el concepto de caja DEVOLUCION.

## 5. Pruebas

`api/test/correcciones.e2e-spec.ts`: anular sin autorización (403), con clave equivocada (403), motivo corto (400) y con el supervisor (devolución en caja, comprobante anulado, habitación en limpieza, auditoría); no se anula con consumos ni pasada la hora; reabrir sin permiso (403), con permiso y cobrar solo el incidente (segundo comprobante por S/ 35); no se reabre pasadas 24 h.

## 6. Demo web

La API simulada reproduce las tres reglas. El recorrido guiado pasa de 8 a 10 pasos: «El huésped no se quedó» (recepción pide la clave de `admin`) y «Corregir un check-out» (la 103 trae su último check-out); «Llega una reserva» cobra el pago adelantado en el check-in.

## 7. A confirmar con el hotel

- Los 60 minutos para anular y las 24 horas para corregir.
- Si la devolución puede salir de otra caja o solo de la abierta.
- Si un check-in anulado por «no le gustó» debe quedar en algún reporte aparte.
