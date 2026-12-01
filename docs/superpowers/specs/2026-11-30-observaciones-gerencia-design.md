# Observaciones de gerencia del 29/11 — diseño

Lista recibida de gerencia y lo que se atiende ahora. Quedan **fuera por ahora** (pedido explícito): pago adelantado en
el check-in con reserva, editar un check-out por incidentes (con permiso de administrador) y anular un check-in porque
al huésped no le gustó la habitación (con autorización).

## 1. Tablero de habitaciones

- **D1 Filtros más notorios.** Los filtros por estado pasan a ser fichas grandes (44 px) con el color del estado: punto
  grande, conteo en negrita y, al elegirla, el fondo del color del estado. Encima, la etiqueta «Ver solo:».
- **D2 Leyenda por piso.** Al lado del nombre de cada piso: «3 de 7 ocupadas · 43 %» y el conteo de cada estado con su
  color (libres, reservadas, limpieza…). Siempre cuenta el piso entero, aunque haya un filtro.

## 2. Datos de la reserva en el tablero

- **D3** El tablero trae, por habitación, la reserva vigente de hoy (pendiente o confirmada, que llega antes de que
  termine el día de Lima y aún no sale): código, titular, documento, teléfono, llegada, salida, personas, canal,
  adelanto y observaciones. La tarjeta muestra el nombre y la hora de llegada; el panel lateral, todos los datos.
- **D4** Desde el panel se completan los datos: teléfono del titular, código del canal y observaciones
  (`PATCH /reservas/:id/datos`, permiso `reserva.crear`, auditado como `reserva.editar`).

## 3. Consumibles (tiendita)

- **D5 Catálogo general.** Categorías Bebidas, Snacks y golosinas, Aseo personal y Servicios con productos de partida
  (agua, gaseosa, cerveza, jugo, energizante, papas, galletas, chocolate, caramelos, cepillo y pasta, jabón, máquina de
  afeitar, toalla higiénica, desayuno, lavandería, cochera). Pantalla *Configuración → Productos*: crear, cambiar
  nombre, precio y categoría, activar o desactivar. Permiso `config.empresa`. Sin control de stock (llega con inventario).
- **D6 Tiendita en el tablero.** Botón «Tiendita» en el encabezado: se eligen productos y cantidades y se decide:
  - **Cargar a una habitación ocupada**: se suma a la cuenta y se cobra con la estadía (como hoy dentro de la cuenta).
  - **Cobrar ahora (venta directa)**: boleta o nota interna al momento, con caja abierta. Sin comprador, la boleta sale a
    «CLIENTES VARIOS» (documento SUNAT 0), salvo que pase de S/ 700, donde se exige el documento (regla existente).
- **D7** La venta directa usa la misma emisión que el check-out (serie del usuario, correlativo con bloqueo, IGV
  incluido por línea, pagos con vuelto, movimiento de caja `VENTA`). El comprobante no tiene estadía: en los reportes
  de ventas aparece con el canal «Mostrador».

## 4. Liquidación de caja formal

Práctica habitual en arqueo de caja y cierre de turno de recepción (auditoría nocturna): conteo por denominación,
conteo «a ciegas», diferencia siempre explicada, revisión y firma del supervisor, documento numerado.

- **D8 Conteo por denominación obligatorio.** Billetes de 200, 100, 50, 20 y 10; monedas de 5, 2, 1, 0.50, 0.20 y 0.10.
  El efectivo declarado es la suma (ya no se escribe un total suelto). Tabla `caja_arqueo_denominacion`.
- **D9 Cierre a ciegas.** El formulario de cierre no muestra lo esperado ni la diferencia: se ven al cerrar. En el
  turno, «efectivo que debe haber» y los totales por método solo los ve quien puede supervisar caja.
- **D10 Diferencia justificada.** Si cualquier método no cuadra, el cierre exige una justificación (10 a 500
  caracteres), guardada en `caja_sesion.observaciones`.
- **D11 Egresos con sustento.** Un gasto exige el número del documento del proveedor (boleta, factura o recibo):
  `caja_movimiento.documento`. Un retiro exige a quién se entregó (en el detalle).
- **D12 Revisión del supervisor.** Permiso nuevo `caja.supervisar` (ADMINISTRADOR y CONTADOR). Un turno cerrado queda
  «Pendiente de revisión»; el supervisor lo marca **Conforme** u **Observado** (con comentario). Nadie revisa su propio
  turno. Conforme es definitivo.
- **D13 Documento formal** «Liquidación de caja N.º LIQ-000007» con: I. Resumen del efectivo (fondo + ingresos −
  egresos = esperado; contado; diferencia), II. Arqueo por denominación, III. Otros medios de pago, IV. Ingresos por
  concepto (hospedaje, consumos, adelantos, ingreso de sencillo), V. Comprobantes emitidos por serie (del–al, cantidad,
  total), VI. Egresos con su sustento, VII. Justificación de diferencias, VIII. Revisión, y firmas del cajero y del
  supervisor con sus nombres.
- **D14 Liquidación diaria** (pestaña de Caja, `GET /caja/liquidacion-diaria?fecha=`): todos los turnos del día de
  Lima con su resultado y revisión, totales del día por método y por concepto, egresos con sustento y comprobantes por
  serie; es el dinero del día justificado documento por documento. Imprimible.
