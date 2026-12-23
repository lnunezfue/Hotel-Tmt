# Sistema de Gestión Hotelera con Facturación Electrónica SUNAT

Repositorio único del proyecto descrito en el documento técnico **DT-001**: API en NestJS y cliente web en React, sobre MySQL 8.

| Paquete | Tecnología |
|---|---|
| `api/` | NestJS 11 · TypeScript estricto · Prisma 6 · MySQL 8 · JWT en cookie httpOnly · Argon2id · Swagger |
| `web/` | React 19 · Vite 6 · Tailwind CSS 4 · React Router 7 · TanStack Query |
| Infraestructura | Docker Compose (MySQL 8 + Redis 7) · GitHub Actions |

## Levantar el proyecto

Requisitos: Node 22, pnpm 10 y Docker Desktop abierto.

En Windows basta con hacer doble clic en `iniciar-demo.bat` (hace todo lo de abajo y abre el navegador).

```bash
cp api/.env.example api/.env
pnpm preparar   # instala, levanta MySQL y Redis, aplica migraciones y carga datos de ejemplo
pnpm dev        # API en http://localhost:3000/api · web en http://localhost:5173
```

- Documentación de la API: http://localhost:3000/api/docs
- Usuarios de ejemplo (clave `Hotel2026!`): `admin` (todas las sucursales), `recepcion1` (Hotel Centro), `recepcion2` (Hostal Alto Tacna), `caja1`, `limpieza1`, `gerencia` y `almacen1` (compras e inventario).
- Los datos de empresa, sucursales, habitaciones, huéspedes y tarifas son **de ejemplo**.

Variables de `api/.env` (ver `api/.env.example`):

| Variable | Por defecto | Nota |
|---|---|---|
| `JWT_SECRET` | valor de respaldo en desarrollo | Obligatoria con `NODE_ENV=production`: la API no arranca sin ella |
| `JWT_ACCESO_MIN` | 15 | Minutos de vida del token de acceso (reemplaza a `JWT_EXPIRES_IN`, eliminada) |
| `SESION_MAX_HORAS` | 12 | Duración máxima de una sesión |
| `REFRESH_GRACIA_SEG` | 30 | Tolerancia para reusar un token de renovación recién rotado |
| `TRUST_PROXY` | `false` | Número de proxies de confianza: `1` detrás de Nginx o Caddy. `true` no se admite (la IP del cliente saldría de `X-Forwarded-For`, que él controla) |
| `LIMITE_AUTH_POR_MIN` | 10 | Límite por IP en login y renovación |

Otros comandos: `pnpm test` (pruebas), `pnpm --filter api test:e2e` (pruebas de integración de la API; requieren MySQL con migraciones y datos de ejemplo), `pnpm typecheck`, `pnpm build`, `pnpm infra:down`.

## Estructura

```
api/
  prisma/
    migrations/
      20261104000000_esquema_inicial/            Esquema v1.1 completo: 54 tablas, CHECK, triggers, procedimientos, vistas, catálogos SUNAT
      20261105000000_sesiones_y_auditoria/       Sesiones revocables, inactividad por empresa, bitácora inmutable (S-02)
      20261109000000_usuarios_y_configuracion/   Contraseña temporal y permisos de usuarios y configuración (S-03/S-04)
    schema.prisma                                Generado desde la BD (scripts/gen-prisma-schema.py)
    seed.ts                                      Datos de ejemplo
  src/
    main.ts · worker.ts                          Arranque en modo API y en modo trabajador
    app.module.ts                                Composición de módulos
    config.ts                                    Configuración validada (JWT, proxy, Redis)
    common/                                      Contexto de petición, decorador del usuario, validación con Zod
    prisma/                                      Servicio de Prisma
    modules/
      auth/            Login, sesiones revocables, guard global de permisos (@RequierePermiso)
      auditoria/       Bitácora inmutable y verificación de @Auditar
      organizacion/    Empresa, sucursales, usuarios y roles
      catalogos/       Catálogos SUNAT y tipos de movimiento
      hospedaje/
        domain/          Estados de la habitación, tarifas, aviso del tablero y su puerto (lógica pura + pruebas)
        application/     Casos de uso, flujo de eventos y avisos del tablero
        infrastructure/  Repositorio Prisma (filtra por sucursal del token) y notificador Redis
        tablero-eventos.controller.ts   Flujo SSE del tablero en vivo
      facturacion/
        domain/          Puerto ProveedorFacturacion
        infrastructure/pse/  Adaptador simulado (NubeFacT / FactuSmart irán aquí)
  test/                Pruebas de integración contra MySQL y Redis reales
web/
  src/pages/          Login, tablero, plano del hotel, reservas, usuarios y roles, hotel y tarifas, cambio de contraseña
  src/demo/           API simulada para la demostración web (solo con VITE_DEMO=1)
  src/features/       Lógica por dominio: sesión e inactividad, hospedaje (incluida la conexión en vivo), organización
  src/components/ui/  Componentes base
  src/lib/api/        Cliente HTTP tipado y tipos compartidos
```

## Avance (semana 5 · al 1 de diciembre)

| Sprint (DT-001) | Alcance | Estado |
|---|---|---|
| S-01 Preparación | Repositorio único, Docker, NestJS, React + Vite, Prisma, migración del esquema, catálogos SUNAT, CI | **Completo** |
| S-02 Seguridad | Login con JWT en cookie httpOnly y Argon2id, bloqueo tras 3 intentos, guard de permisos por rol. Sesiones revocables: token de acceso de 15 min y token de renovación rotativo (sesión máxima de 12 h); un secreto de renovación desconocido se rechaza sin revocar nada, y reusar el token anterior pasados 30 s revoca la sesión. Cierre por inactividad configurable por empresa (15 a 480 min, 30 por defecto) con aviso de 60 s sincronizado entre pestañas. Bitácora de auditoría inmutable (triggers) con códigos `modulo.accion`, que registra sesión y alta de habitaciones. Límite de 10 por minuto por IP en login y renovación | **Completo** |
| S-03 Usuarios y roles | Alta con contraseña temporal (obligatorio cambiarla al primer ingreso), edición de datos, rol y sucursales con principal, activar/desactivar, desbloquear, restablecer contraseña y cerrar sesiones. Desactivar o cambiar rol/sucursales cierra las sesiones del usuario. Roles nuevos y matriz de permisos editable (ADMINISTRADOR protegido). Cambio de la propia contraseña. Todo auditado | **Completo** (series por usuario pasan a S-08 y certificado digital a S-09) |
| S-04 Configuración del hotel | Pantalla *Hotel y tarifas*: habitaciones (alta, edición, desactivar si no está ocupada), pisos, tipos de habitación y tarifas por tipo × canal × turno con vigencia. Un precio nuevo se programa con fecha y cierra el anterior el día previo; historial por celda. API de precio vigente lista para reservas | **Completo** |
| S-05 Tablero en vivo, canales y turnos | Tablero por piso con colores, cambio de estado con reglas y historial, alertas de salida. Los cambios de estado, habitaciones, pisos y tipos llegan a los demás tableros de la sucursal sin recargar (Server-Sent Events, repartidos entre réplicas con Redis), con indicador *En vivo* y consulta de respaldo cada 60 s. Pestaña *Canales*: alta, edición y desactivación de canales de venta con su comisión (permiso `tarifa.editar`; no se desactiva el último activo). Pestaña *Turnos*: alta, edición y desactivación de turnos; la duración no se cambia si el turno ya tiene tarifas o estancias | **Completo** (probado a mano con dos sesiones y con Redis apagado) |
| S-06 Plano del hotel y comodidades | Pantalla *Plano del hotel*: fachada del edificio con un piso por banda y ventanas del color de cada estado; plano de cada piso con las habitaciones dibujadas desde arriba (camas según el tipo, baño, puerta hacia el pasillo, ventana) y sus íconos de comodidades. Modo *Diseñar*: agregar un piso con vista previa, agregar habitaciones, pasillos, escaleras, ascensor, recepción y áreas comunes, arrastrar y redimensionar con validación de choques. Comodidades por habitación (aire acondicionado, wifi, TV, jacuzzi…, 12 de partida y se pueden crear más) o para todas las de un tipo | **Completo** (pedido de gerencia del 23/11) |
| S-06 Reservas y check-in | Calendario de 14 días por habitación, llegadas y salidas de hoy, reserva con búsqueda o alta de huésped (DNI, RUC con dígito verificador, CE, pasaporte), habitación libre y precio de la tarifa vigente; el sistema impide fechas que se cruzan. Confirmar, cancelar con motivo, «no se presentó» y check-in que crea la estancia y ocupa la habitación. También se reserva haciendo clic en una habitación libre del plano, filtrando por comodidades | **Completo** |
| S-07 Estadía, cobro y caja | Reservas de varias habitaciones con adelanto (entra a caja) y comisión del canal fijada al reservar; check-in con acompañantes por habitación; check-in directo sin reserva (por noche o por horas); consumos del frigobar y servicios; check-out con cuenta (hospedaje + consumos − adelanto), pago dividido con vuelto en efectivo, boleta, factura o nota interna con IGV y ticket imprimible, habitaciones a limpieza. Caja: apertura, gastos y retiros, cierre con arqueo (faltante o sobrante) | **Completo** (el envío a SUNAT es F3) |
| S-06/S-07 Complementos de la estadía | Extensión por turnos al precio pactado y traslado a otra habitación con motivo (la que se deja pasa a limpieza). La cuenta cobra los turnos consumidos si se sale pasados 30 min de la salida prevista. Destino y motivo del viaje en el check-in y pantalla *Libro de huéspedes*. Cancelar y «no se presentó» guardan motivo y responsable. Pantalla *Clientes* con ficha editable (el documento no cambia si ya tiene historia) y permiso `cliente.gestionar` para caja. Reservas y walk-in se cruzan contra estadías y reservas con la habitación bloqueada; un huésped no se aloja dos veces y una empresa no se aloja. Turnos de cualquier duración | **Completo** (spec `2026-11-25-estadia-complementos-design.md`) |
| S-07 Series, totales y descuento global | Pantalla *Series de comprobantes*: series por sucursal con el prefijo de SUNAT (F, B, I; F/B en notas), número inicial para continuar otro sistema, activar o desactivar sin dejar un tipo de venta sin serie. Series asignadas a usuarios: cada caja numera con la suya; quien no tiene una usa una compartida. Check-out con descuento global en soles o % (motivo y permiso `descuento.aplicar`), restado de la base y del IGV sin tocar las líneas; boleta a nombre de otra persona y boleta de más de S/ 700 solo con comprador identificado. Estructura del comprobante para el proveedor (`GET /comprobantes/:id/estructura`) verificada. Correlativo probado con 20 emisiones simultáneas sin saltos | **Completo** (spec `2026-11-25-s07-comprobantes-design.md`) |
| Operación real del hotel | Con el plano y la información del cuartelero: *Hotel Centro* del seed es el local real de 2 niveles (13 matrimoniales y 1 doble). Pestaña *Operación* por sucursal: cobro al ingreso, interruptor de la tiendita (desactivada no se venden productos a las habitaciones, ni por la API; los cargos libres siguen), minutos de limpieza, salida de la noche (9:00), turno sugerido (4 h) y hora máxima de salida según la hora del check-in (madrugada → 12:00, mañana → 18:00, tarde y noche → 6:00 del día siguiente). El check-in cobra por adelantado (efectivo, Culqi u otros) y muestra a qué hora sale; no vende horas que pasen la hora máxima; la extensión cobra la diferencia; el check-out de una cuenta pagada solo cierra. El tablero cuenta el tiempo de limpieza y avisa las demoradas. Reservas sin adelanto: el tiempo corre desde que llegan | **Completo** (spec `2026-11-26-operacion-real-design.md`; reglas a confirmar con el hotel) |
| S-12/S-13 Reportes y liquidación de caja | Pantalla *Reportes* (permiso `reporte.ver`) con 9 reportes de la sucursal: indicadores de ocupación por horas (ocupación, rotación, tarifa media, RevPAR, estadía media), ventas resumido y detallado (sin anulados ni rechazados), estadístico comparativo contra el periodo anterior, reservas, libro de huéspedes con filtro de no domiciliados, liquidación de cajeros, comprobantes por estado SUNAT y estado de habitaciones. Periodos rápidos (hoy, 7 y 30 días, mes), tarjetas con variación, gráficos con detalle al pasar el mouse y tabla con totales; **Descargar Excel** (.xlsx con formatos de número y fecha) e **Imprimir / PDF**. Caja: cierre con arqueo por método (vouchers, Yape, Culqi contra lo esperado), pestaña *Turnos anteriores* con la liquidación imprimible del cajero, elegir la caja al abrir y pantalla *Configuración → Cajas* (crear, renombrar, activar o desactivar) | **Completo** (spec `2026-11-28-s13-reportes-caja-design.md`; compras y registro de ventas, en la fila «Reportes de compras y registro de ventas») |
| Observaciones de gerencia (29/11) | Tablero: filtros por estado grandes y con color, y al lado de cada piso «3 de 9 ocupadas · 33 % del piso» con el conteo de cada estado. Las habitaciones con reserva de hoy muestran el titular y la hora de llegada; el panel trae todos los datos de la reserva y permite completar teléfono, código del canal y observaciones. **Tiendita de las habitaciones**: bebidas, snacks, aseo y servicios que pide el huésped se cargan a la cuenta de su habitación (desde el tablero o desde la habitación ocupada) y se cobran con la estadía; pantalla *Configuración → Productos*. **Liquidación de caja formal**: cierre a ciegas con conteo por billetes y monedas, toda diferencia justificada, gastos con su documento de sustento, revisión del supervisor (permiso `caja.supervisar`: conforme u observada; nadie revisa su propio turno), documento N.º LIQ con ocho secciones y firmas, y *Liquidación diaria* del día completo | **Completo** (spec `2026-11-30-observaciones-gerencia-design.md`; los tres pendientes, en la fila siguiente) |
| Fondo fijo de caja (gerencia 1/12) | La caja abre siempre con su fondo fijo (S/ 100 por defecto); recepción solo pulsa «Abrir caja». Solo administración (`config.empresa`) lo cambia en Configuración → Cajas, con auditoría, y rige desde el próximo turno | **Completo** (migración `20261201100000_fondo_fijo_caja`) |
| Correcciones de la estadía (pendientes del 29/11) | **Anular un check-in** dentro de la primera hora y sin consumos (el huésped no se quedó): con permiso `estancia.anular` o la clave de un supervisor; devuelve el pago desde la caja, anula el comprobante y la habitación pasa a limpieza. **Corregir un check-out** hasta 24 h después (permiso `estancia.corregir`): reabre la estadía para cargar y cobrar un incidente sin volver a cobrar lo pagado; el tablero y el plano muestran el último check-out. **Check-in de reserva con pago adelantado** en el mismo paso | **Completo** (spec `2026-12-01-correcciones-estadia-design.md`) |
| Gerencia (adelanto de F5) | **Panel gerencial**: ventas, ocupación por horas, tarifa media, RevPAR, rotación y estadía promedio, comparados con el periodo anterior (cortado a la misma hora si incluye hoy); ventas por día, llegadas por hora, turnos, métodos de pago, canales, tipos de habitación, comprobantes por estado SUNAT y comparativo de sucursales; exporta a Excel (CSV) e imprime. **Ventas y comprobantes** por periodo, tipo, estado SUNAT y búsqueda, con reimpresión. **Reservas · Día por horas**. Ingreso rediseñado. Rol y usuario `gerencia`; 60 días de historia de ejemplo | **Completo** (spec `2026-11-30-panel-gerencial-design.md`; los doce reportes completos siguen en F5) |
| S-11 Compras e inventario | Pantallas *Compras* (registrar facturas, boletas, notas de venta o tickets de proveedores en soles o dólares, con IGV incluido o no; anular con motivo; proveedores con RUC validado) e *Inventario* (stock por sucursal y categoría, valorizado a costo promedio, alertas de stock mínimo, kardex con saldo, ajustes y mermas con motivo, transferencias entre sucursales). La tiendita descuenta stock y lo devuelve si se anula el cargo; sin stock no se carga. Productos con unidad, control de stock y stock mínimo. Rol y usuario `almacen1` (permisos `compra.registrar`, `inventario.gestionar`) | **Completo** (migración `20261202000000_compras_inventario`; RF-COM-01 a 08) |
| Notas de crédito y débito (adelanto de F3) | Desde *Ventas y comprobantes*, sobre una factura o boleta vigente (permiso `comprobante.anular`): nota de crédito por anulación, corrección, devolución total (catálogo 09: 01, 02, 06), devolución o descuento por ítem (05, 07), descuento global o disminución de valor (04, 09); nota de débito por intereses, aumento de valor o penalidad (catálogo 10: 01, 02, 03). Serie que empieza con F o B según el comprobante (FC01, BC01, FD01, BD01 por sucursal), sustento obligatorio, no se acredita más que el saldo, las devoluciones vuelven al almacén. Impresas con el comprobante que modifican; ventas, reportes y panel restan las notas de crédito | **Completo** (envío a SUNAT en F3; motivos 03 y 13 no se ofrecen) |
| Exportación de hospedaje a no domiciliados | En el cobro, *Huésped extranjero no domiciliado*: factura al pasaporte o documento del país del huésped (catálogo 06: 7 o B) con su TAM y fecha de ingreso, hasta 60 días desde el ingreso; el hospedaje va sin IGV por su valor de venta (afectación 40, operación 0202) y lo de la tiendita sigue gravado; leyenda del D. Leg. 919 en el comprobante. No admite boleta (RCP art. 4 num. 1.1 inc. d) ni descuento global | **Completo** (migración `20261204000000_exportacion_servicios`; criterios a confirmar con el contador, ver *Próximos pasos*) |
| Empresa, sucursales, certificado y tipo de cambio | Pantalla *Configuración → Empresa y sucursales* (`config.empresa`): datos del emisor (el RUC no cambia), ubigeo, entorno SUNAT (producción exige certificado vigente) y cierre por inactividad; sucursales con código de establecimiento (no cambia si ya emitió), tipo y ubigeo (si no está en el catálogo se registra con sus nombres), desactivar solo sin estadías ni caja abierta; vigencia del certificado digital con aviso a administración desde 30 días antes; tipo de cambio diario del dólar, que usan las compras en USD | **Completo** (RF-SEG-01, 02 y 07; el archivo del certificado lo custodia el proveedor en F3) |
| Reportes de compras y registro de ventas | Tres reportes nuevos en *Reportes*: compras resumido (en soles, por día y por proveedor, con el IGV de compras) y detallado (cada producto con su costo), y **registro de ventas** con las columnas del formato 14.1 para toda la empresa: notas de crédito en negativo con el comprobante que modifican, anulados en cero, sin notas internas; sirve para cuadrar la propuesta del SIRE antes de aceptarla. Ventas resumido muestra la exportación | **Completo** (RF-REP-04; RF-REP-12 como cuadre, el SIRE arma la propuesta desde los comprobantes enviados) |
| F3 Facturación (S-08 en adelante) | Puerto del proveedor y adaptador simulado; envío a SUNAT, resumen diario y baja (las notas ya se emiten localmente) | **Pendiente** |

Requerimientos cubiertos o iniciados: RF-SEG-01 a 05; RF-RES-01 a 18; RNF-12, 13, 14, 15, 16, 19 (bloqueo de serie ya en BD), 27, 30, 32, 34.

Pruebas: 285 unitarias de API, 169 de integración contra MySQL y Redis reales (`pnpm --filter api test:e2e`, con `pnpm infra:up` antes) y 88 del cliente.

**Demostración web** (sin instalar nada, publicada en https://lnunezfue.github.io/Hotel-Tmt/ desde la rama `gh-pages`): `pnpm --filter web build:demo` genera en `web/dist-demo` el cliente con una API simulada en el navegador, cargada con una foto del seed. La pantalla de ingreso tiene accesos de un clic como **Gerencia**, **Administración** o **Recepción** (`gerencia`, `admin`, `recepcion1` · `Hotel2026!`); los cambios quedan solo en ese navegador y *Reiniciar demo* vuelve al inicio. El build normal no la incluye. Trae un **recorrido guiado** de 10 pasos con el día del hotel real: abrir caja → check-in por horas con pago adelantado (efectivo o Culqi) → anular un check-in con la clave del supervisor → extender y cobrar la diferencia → check-out sin cobro → corregir un check-out por un daño → limpieza de 30 min → reserva que llega y paga al ingresar → cierre de caja → ver el resultado en el panel gerencial. También responde la tiendita, los reportes, los turnos anteriores y la liquidación diaria de caja. La foto se vuelve a tomar con `node web/scripts/capturar-demo.mjs` (API en marcha y base recién sembrada).

### Qué mostrar a gerencia

1. **Ingreso → Gerencia**: entra directo al panel. «30 días»: ventas, ocupación, tarifa media y RevPAR con su variación; ventas por día y a qué hora llegan.
2. Cambiar a **Hostal Alto Tacna** o **Todas**: el comparativo de sucursales.
3. **Exportar Excel** e **Imprimir / PDF**.
4. **Ventas y comprobantes**: filtrar por periodo o tipo, abrir y reimprimir una boleta.
5. Cerrar sesión → **Recepción**: el día por horas en Reservas, el check-in con cobro y el tablero (recorrido guiado).
6. **Los tres pendientes del 29/11**: en Recepción, la reserva de hoy de la 202 → *Hacer check-in y cobrar*; un walk-in → *Ver estadía* → *¿No se queda? Anular* con la clave de `admin`; como Administración, la 103 en limpieza → *Corregir check-out* → cargar el daño y cobrarlo.
7. **Administración → Caja**: *Turnos anteriores* con la liquidación de cada turno y *Liquidación diaria*; **Reportes** con Excel y PDF.

### Qué mostrar de la operación real

1. **Plano del hotel**: los 2 niveles del local (garaje, recepción, sala-comedor, patio, SS.HH. y las 14 habitaciones).
2. Clic en una libre → **Check-in directo**: propone 4 horas, dice a qué hora sale y la hora máxima de su franja; cobra por adelantado (efectivo con vuelto o Culqi con n.º de operación) y emite la boleta.
3. Elegir 2 turnos de 12 h: el sistema avisa que pasa la hora máxima y cuántos turnos caben.
4. **Tablero** → la habitación → *Ver estadía* → *Extender estadía* → *Cobrar* la diferencia. Luego *Check-out · la cuenta está pagada*: no emite otro comprobante.
5. El tablero muestra «Limpiando hace N min»; la 103 ya pasó los 30 y sale *Limpieza demorada*.
6. **Reservas** → la 202 de hoy no llegó → *No se presentó*.
7. **Hotel y tarifas → Operación**: cambiar las horas o el tiempo de limpieza sin tocar código.

### Qué mostrar de la semana 4

1. **Plano del hotel → Ver estado**: el edificio muestra la ocupación de cada piso. Clic en la 101: dibujo, estado, huésped y comodidades.
2. **Diseñar plano → + Agregar piso**: elegir 6 habitaciones Doble; la vista previa se arma sola y el piso «cae» sobre el edificio. Arrastrar una habitación, agregar un ascensor, guardar.
3. Clic en una habitación → marcar *Jacuzzi* y *Aplicar a todas las Doble* → el dibujo cambia.
4. **Reservar**: fecha de mañana, filtrar por aire acondicionado, clic en una libre → buscar huésped o registrarlo → el precio sale de la tarifa → registrar.
5. **Reservas**: la reserva aparece en el calendario; abrir una de las que *llegan hoy* → *Hacer check-in* → la habitación pasa a OCUPADA en el tablero y en el plano.
6. Intentar reservar la misma habitación en fechas que se cruzan: el sistema lo impide.

### Qué mostrar del S-07

1. **Series de comprobantes** (como `admin`): *+ Nueva serie* B002 → *Editar* → asignarla a `recepcion1`. Desde ahí `recepcion1` emite sus boletas con B002 y los demás siguen con B001.
2. **Check-out** de una habitación ocupada: se ve con qué número saldrá («Se emitirá como B001-…»). Marcar *Descuento global*, S/ 20 con motivo: el saldo baja y el ticket muestra el descuento aparte, con la base y el IGV recalculados.
3. Intentar una serie `F001` como boleta o un descuento mayor que el saldo de una reserva con adelanto: el sistema lo impide.

### Qué mostrar de lo agregado el 1/12

1. **Compras** como `almacen1`: registrar una factura de un proveedor; en **Inventario** sube el stock y el kardex muestra la entrada. Cargar dos aguas desde la tiendita: el stock baja.
2. **Ventas y comprobantes** como `admin`: abrir una boleta → *Emitir nota de crédito o débito* → anulación de la operación con su sustento. La nota se imprime con la boleta que modifica y el total del día baja.
3. **Check-out** de un huésped con pasaporte → *Huésped extranjero no domiciliado* → TAM y fecha de ingreso: el comprobante pasa a factura y se cobra sin el IGV del hospedaje.
4. **Configuración → Empresa y sucursales**: intentar pasar a producción sin certificado (lo impide); registrar uno que vence en 20 días: aparece el aviso arriba en todas las pantallas. Registrar el tipo de cambio del día.
5. **Reportes → Registro de ventas** y **Compras (resumido)**; descargar a Excel.

La demostración web (`web/src/demo`) todavía no simula compras, inventario, notas, exportación ni la configuración de la empresa: esas pantallas necesitan la API real.

### Qué mostrar de reportes y caja

1. **Reportes** (como `admin`): *Indicadores de ocupación* con *Últimos 7 días* → pasar el mouse por el gráfico; *Estadístico comparativo* muestra este periodo contra el anterior. **Descargar Excel** y abrir el archivo; **Imprimir / PDF** sale sin el menú.
2. **Caja**: abrir, cobrar un check-out con Yape y al cerrar declarar lo que muestra la app; la diferencia se ve al escribir. *Ver liquidación del turno* → imprimir con las firmas.
3. **Caja → Turnos anteriores**: elegir fechas y abrir la liquidación de cualquier turno (un cajero sin `reporte.ver` solo ve los suyos).
4. **Configuración → Cajas**: crear «Recepción 2»; al abrir caja se elige en cuál. Intentar desactivar la única caja activa o una con turno abierto: el sistema lo impide.

### Qué mostrar de las observaciones de gerencia

1. **Tablero**: los filtros grandes por estado; al lado de cada piso, cuántas están ocupadas y el porcentaje. La habitación reservada muestra quién llega y a qué hora; en su panel, *Completar datos* (teléfono y notas).
2. **Tiendita**: clic en la 102 (ocupada) → *Tiendita* → dos aguas y un snack → *Cargar a la habitación 102*. En *Ver estadía* aparecen en la cuenta y se cobran con el check-out.
3. **Caja** como `recepcion1`: no ve cuánto debería haber (cierre a ciegas). Un gasto pide el número de boleta o recibo. Al cerrar, contar billetes y monedas; si no cuadra, el sistema exige explicar la diferencia.
4. Como `admin`: **Caja → Turnos anteriores → Liquidación** del turno de `recepcion1` → *Dar conformidad* (o *Observar* con comentario) e imprimir. **Liquidación diaria** muestra el día completo.

### Qué mostrar de los complementos

1. **Tablero** → una habitación ocupada → *Ver cuenta*: *Extender estadía* un turno (sube la salida y la cuenta) y *Cambiar de habitación* con un motivo: la anterior queda en limpieza.
2. **Reservas** → una llegada de hoy → el check-in pide procedencia, destino y motivo del viaje; después se ve en **Libro de huéspedes**.
3. *No se presentó…* pide el motivo y deja registrado quién lo marcó.
4. **Clientes**: buscar, editar la ficha; intentar cambiar el DNI de alguien que ya se alojó (el sistema lo impide).

### Qué mostrar de la semana 2

1. **Usuarios y roles** (como `admin`): *+ Nuevo usuario* → la contraseña temporal se genera sola. Cerrar sesión e ingresar con ese usuario: pide crear su contraseña antes de mostrar el menú.
2. En otra ventana, iniciar sesión como `recepcion1`; como `admin`, menú **⋯ → Desactivar**. La sesión de `recepcion1` termina con el aviso "Tu usuario fue desactivado" cuando vence su acceso (15 min como máximo; ya no puede renovarlo ni volver a ingresar).
3. **Roles y permisos**: quitarle un permiso a RECEPCIONISTA y guardar.
4. **Hotel y tarifas → Tarifas**: clic en una celda, programar un precio con fecha futura. La celda muestra el cambio programado; con *Ver precios al* en esa fecha se ve el precio nuevo.
5. **Habitaciones**: agregar la 109 al piso 1 y verla en el tablero; intentar desactivar una ocupada (el sistema lo impide).

## Decisiones técnicas de esta semana

- **El esquema SQL es la fuente de verdad.** La migración inicial es el script v1.1 completo (triggers, procedimientos, vistas y CHECK que Prisma no modela). `schema.prisma` se genera desde la base con `python3 api/scripts/gen-prisma-schema.py hotel_dev` (equivalente a `prisma db pull`). Cambios futuros: nueva migración SQL y volver a generar. Sin cliente mysql local (p. ej. Windows con Docker): `MYSQL_CMD="docker exec -i hotel-mysql mysql -uroot -proot_dev_pass" python api/scripts/gen-prisma-schema.py hotel_dev`; `MYSQL_CMD` admite cualquier comando de cliente mysql.
- **Prisma sin binarios nativos.** Se usa `engineType = "client"` con el adaptador `@prisma/adapter-mariadb` (compatible con MySQL 8). La imagen Docker queda más liviana y no depende de descargar el motor de Prisma.
- **Fechas en UTC en la base**, mostradas en hora de Lima en la interfaz.
- **`argon2` fijado en 0.44.** El binario de 0.45.x para Windows falla al cargar; no subir de versión sin probar en Windows.
- **La sucursal activa sale del token**, nunca de un parámetro del navegador (DT-001 §4.4).
- **Tablero en vivo con Server-Sent Events, no WebSocket.** El tablero solo necesita avisos del servidor al navegador; SSE reutiliza la cookie y el guard existentes, mientras que WebSocket exigiría otra ruta de autenticación sobre las sesiones revocables. El aviso no lleva datos: el navegador vuelve a pedir el tablero. Redis reparte los avisos entre réplicas (`REDIS_URL`, obligatoria en producción). Detalle en `docs/superpowers/specs/2026-11-09-s05-tablero-en-vivo-design.md`.

## Próximos pasos

1. Confirmar con el hotel la salida de la noche (9:00) frente a la hora máxima de 6:00 para quien entra en la tarde o noche, y los precios reales por turno (spec de la operación real, §7).
1. Revisar con recepción la regla D10 del S-06: una reserva hecha antes para hoy no pinta la habitación de reservada hasta que alguien la toque.
2. `build:demo` usa `VITE_DEMO=1 …`, que no funciona en la consola de Windows; en Windows se corre desde Git Bash.
3. S-08: adaptador del proveedor, cola y trabajador, envío al ambiente beta y CDR, usando `GET /comprobantes/:id/estructura` como entrada.
4. Resumen diario y comunicación de baja (S-09); las notas de crédito y débito ya se emiten y quedan pendientes de envío.
6. Confirmar con el contador: (a) que la factura de exportación lleve el hospedaje (afectación 40) junto con la tiendita gravada en el mismo comprobante; (b) que al huésped no domiciliado se le cobre la tarifa sin IGV (hoy el precio de lista incluye IGV y la exportación cobra su valor de venta); (c) el plazo de 60 días, que el sistema cuenta desde el último ingreso (DT-001 dice «acumulados en el año»); (d) cómo se devuelve el dinero de una nota de crédito (hoy se registra a mano como egreso de caja).
7. Cargar el catálogo completo de ubigeos del INEI (hoy se registran a medida que se necesitan).
5. Pendiente de gerencia para F3: elegir proveedor (NubeFacT o FactuSmart) y volumen mensual de comprobantes (A-01, A-03).
