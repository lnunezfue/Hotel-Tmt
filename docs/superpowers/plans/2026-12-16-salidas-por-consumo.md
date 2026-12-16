# Salidas por consumo: plan de implementación

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Que cada salida del almacén por consumo diga a qué huésped, en qué habitación y con qué comprobante se vendió; un
reporte de lo vendido con costo y margen; editar categorías y ver el historial de precios.

**Architecture:** Al emitir el comprobante de una estadía, cada salida `VENTA` del kardex se enlaza con su línea del
comprobante (`movimiento_inventario.comprobante_detalle_id`). La lectura (kardex y reporte) va por el consumo
(`estancia_cargo` → estancia, huésped titular y comprobante), así que los cobros anteriores también se ven. Sin
migración. Las reglas de formato y cálculo van en funciones puras de `domain/` con su prueba unitaria; el resto se prueba
de punta a punta.

**Tech Stack:** NestJS 10 + Prisma (MySQL), zod, Jest (unitarias `*.spec.ts` con `npm test`; e2e con
`npm run test:e2e`), React + TanStack Query + Vitest en `web/`.

**Spec:** `docs/superpowers/specs/2026-12-16-salidas-por-consumo-design.md`

## Global Constraints

- El cliente es siempre el huésped; no hay venta sin habitación (D7).
- Sin migración de base de datos y sin tabla nueva.
- Números de comprobante en pantalla y en el reporte: `SERIE-NNNNNNNN` (correlativo a 8 dígitos, como en `estancias.service.ts`).
- El huésped de un consumo es el titular de la estadía (`estancia_huesped.es_titular`); sin titular marcado, el primero.
- Reporte: código `salidas-consumo`, título «Salidas por consumo», permiso `reporte.ver`, días de Lima.
- Categorías: `PATCH /productos/categorias/:id`, permisos `config.empresa` o `inventario.gestionar`, auditado como `producto.editar` (tabla `categoria_producto`).
- Historial: `GET /productos/:id/precios`, mismos permisos que `GET /productos/catalogo`.
- El modo demo (`web/src/demo/servidor.ts`) no cubre catálogo ni inventario hoy: no se toca.
- Textos de la interfaz en español, con el tono de las pantallas vecinas.

## Review Focus

1. **Hospedaje cobrado al ingresar y consumos cobrados después:** cada salida queda con el comprobante que la cobró, no con el primero de la estadía (Task 1, prueba `dos cobros`).
2. **Producto sin control de stock:** no tiene salida; el cobro no falla y el reporte lo muestra con costo 0 (Tasks 1 y 3).
3. **Consumo anulado:** no sale en el reporte; en el kardex la devolución dice «consumo anulado» (Tasks 2 y 3).
4. **Categoría desactivada que ya tiene productos:** esos productos se siguen vendiendo en la tiendita; solo no se puede elegir para crear o mover productos (Task 4).
5. **Edición que no toca el precio** (solo nombre o stock mínimo): no aparece en el historial (Task 5).

---

### Task 1: Enlazar cada salida con su línea del comprobante

**Files:**
- Modify: `api/src/modules/compras/application/inventario.service.ts`
- Modify: `api/src/modules/estancias/application/estancias.service.ts` (método privado `cobrar`, después de `crearComprobante`)
- Create: `api/test/venta-productos.e2e-spec.ts`

**Interfaces:**
- Produces: `InventarioService.enlazarComprobante(tx: Tx, enlaces: Array<{ cargoId: bigint; detalleId: bigint }>): Promise<void>`
- Produces (e2e, reutilizado en Tasks 2–5): en `venta-productos.e2e-spec.ts`, el `beforeAll` crea un usuario con
  `['estancia.checkin', 'estancia.checkout', 'caja.abrir', 'habitacion.gestionar', 'cliente.gestionar', 'compra.registrar', 'inventario.gestionar', 'config.empresa', 'reporte.ver']`,
  un piso nuevo con 2 habitaciones (como `checkout.e2e-spec.ts`), abre caja aceptando 200 o 409, crea una categoría y
  dos productos: `agua` (BIEN, precio 5, controla stock) y `lavanderia` (SERVICIO, precio 12), una compra de 20 aguas a
  costo 2 (como `compras.e2e-spec.ts`) y un huésped titular «Rosa Kardex». Helpers `post/patch/get`.

- [ ] **Step 1: Escribir la prueba e2e que falla**

```ts
it('dos cobros: el hospedaje al ingresar y los consumos después, cada salida con su comprobante', async () => {
  const e = await checkin(habs[0].id, rosa.id);                       // estadía de 24 h (POST /estancias)
  const saldo = Number((await get(`/estancias/${e}`)).body.cuenta.saldo);   // hospedaje por cobrar
  const c1 = await post(`/estancias/${e}/cobro`, { tipoComprobante: 'BOLETA', pagos: [{ metodoPagoId: metodo.EFECTIVO, monto: saldo }] });
  expect(c1.status).toBe(200);
  await post(`/estancias/${e}/consumos`, { lineas: [{ productoId: agua, cantidad: 2 }, { productoId: lavanderia, cantidad: 1 }] });
  const c2 = await post(`/estancias/${e}/cobro`, { tipoComprobante: 'BOLETA', pagos: [{ metodoPagoId: metodo.EFECTIVO, monto: 22 }] });
  expect(c2.status).toBe(200);
  const salida = await prisma.movimiento_inventario.findFirstOrThrow({ where: { producto_id: agua, estancia_cargo: { estancia_id: BigInt(e) } }, include: { comprobante_detalle: true } });
  expect(salida.comprobante_detalle?.comprobante_id).toBe(BigInt(c2.body.comprobanteId));
  expect(salida.comprobante_detalle?.producto_id).toBe(agua);
  expect(await prisma.movimiento_inventario.count({ where: { producto_id: lavanderia } })).toBe(0);
});
```

- [ ] **Step 2: Correr y ver que falla**

Run: `cd api && npx jest --config test/jest-e2e.json --runInBand test/venta-productos.e2e-spec.ts`
Expected: FAIL en `comprobante_detalle?.comprobante_id` (es `undefined`).

- [ ] **Step 3: Implementar `enlazarComprobante` y llamarlo desde `cobrar`**

`enlazarComprobante` busca una vez el `concepto_movimiento` `INVENTARIO/VENTA` y por cada enlace hace `updateMany`
con `estancia_cargo_id = cargoId` y ese concepto, poniendo `comprobante_detalle_id = detalleId`. En `cobrar`, después de
crear el comprobante, lee sus detalles (`id`, `item`) y arma los enlaces con las líneas emitidas
(`exportacion?.lineas ?? cuenta.pendientes`): la línea `i` es el detalle con `item = i + 1`; solo las que tienen `cargoId`.

- [ ] **Step 4: Correr la e2e y las de checkout y compras**

Run: `cd api && npx jest --config test/jest-e2e.json --runInBand test/venta-productos.e2e-spec.ts test/checkout.e2e-spec.ts test/compras.e2e-spec.ts test/notas-exportacion.e2e-spec.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add -- api/src/modules/compras/application/inventario.service.ts api/src/modules/estancias/application/estancias.service.ts api/test/venta-productos.e2e-spec.ts
git commit -m "feat(api): cada salida por consumo queda enlazada con su línea del comprobante" -- api/src/modules/compras/application/inventario.service.ts api/src/modules/estancias/application/estancias.service.ts api/test/venta-productos.e2e-spec.ts
```

---

### Task 2: Huésped, habitación y comprobante en el kardex

**Files:**
- Modify: `api/src/modules/compras/domain/compra.ts`, `api/src/modules/compras/domain/compra.spec.ts`
- Modify: `api/src/modules/compras/application/inventario.service.ts` (método `kardex`)
- Modify: `api/test/venta-productos.e2e-spec.ts`

**Interfaces:**
- Produces: `documentoConsumo(d: { habitacion: string; huesped: string | null; comprobante: { serie: string; numero: number } | null; anulado: boolean }): string`
- Produces: `numeroComprobante(serie: string, numero: number): string` → `'B001-00000123'` (también lo usa Task 3).
- El campo `documento` del kardex ya existe y la pantalla de Inventario ya lo muestra en lugar de la observación: no cambia `web/`.

- [ ] **Step 1: Pruebas unitarias que fallan (`compra.spec.ts`)**

```ts
describe('documentoConsumo', () => {
  it('cobrado', () => expect(documentoConsumo({ habitacion: '101', huesped: 'Juan Pérez', comprobante: { serie: 'B001', numero: 123 }, anulado: false })).toBe('Hab. 101 · Juan Pérez · B001-00000123'));
  it('pendiente', () => expect(documentoConsumo({ habitacion: '101', huesped: 'Juan Pérez', comprobante: null, anulado: false })).toBe('Hab. 101 · Juan Pérez · pendiente de cobro'));
  it('anulado', () => expect(documentoConsumo({ habitacion: '101', huesped: 'Juan Pérez', comprobante: null, anulado: true })).toBe('Hab. 101 · Juan Pérez · consumo anulado'));
  it('sin huésped', () => expect(documentoConsumo({ habitacion: '205', huesped: null, comprobante: { serie: 'F001', numero: 7 }, anulado: false })).toBe('Hab. 205 · F001-00000007'));
});
```

- [ ] **Step 2: Correr y ver que fallan**

Run: `cd api && npx jest src/modules/compras/domain/compra.spec.ts`
Expected: FAIL «documentoConsumo is not a function».

- [ ] **Step 3: Implementar las dos funciones en `compra.ts`**

- [ ] **Step 4: Usarlas en `kardex`**

Incluir en la consulta `estancia_cargo` (habitación, titular de la estadía, `comprobante` serie/número) y
`comprobante_detalle.comprobante` (serie/número). Para un movimiento con `estancia_cargo_id`: comprobante = el del
enlace si existe, si no el del cargo; `anulado` = concepto `DEVOLUCION_CLIENTE`. Los movimientos de compra siguen igual.

- [ ] **Step 5: Prueba e2e (agregar a `venta-productos.e2e-spec.ts`)**

```ts
it('kardex: cada venta dice habitación, huésped y comprobante; lo no cobrado, pendiente', async () => {
  // usa la estadía de la prueba anterior y un consumo nuevo sin cobrar en habs[1], más uno anulado
  const k = (await get(`/inventario/kardex/${agua}`)).body;
  const ventas = k.movimientos.filter((m) => m.concepto === 'VENTA').map((m) => m.documento);
  expect(ventas).toContain(`Hab. ${habs[0].numero} · Rosa Kardex · ${numeroC2}`);
  expect(ventas).toContain(`Hab. ${habs[1].numero} · Rosa Kardex · pendiente de cobro`);
  expect(k.movimientos.find((m) => m.concepto === 'DEVOLUCION_CLIENTE').documento).toMatch(/· consumo anulado$/);
});
```

- [ ] **Step 6: Correr unitarias y e2e**

Run: `cd api && npx jest src/modules/compras && npx jest --config test/jest-e2e.json --runInBand test/venta-productos.e2e-spec.ts test/compras.e2e-spec.ts`
Expected: PASS

- [ ] **Step 7: Commit** (por ruta, los archivos de esta tarea) — `feat(api): el kardex muestra huésped, habitación y comprobante de cada venta`

---

### Task 3: Reporte «Salidas por consumo»

**Files:**
- Create: `api/src/modules/reportes/domain/salidas.ts`, `api/src/modules/reportes/domain/salidas.spec.ts`
- Modify: `api/src/modules/reportes/application/reportes.service.ts` (`CATALOGO`, `FiltrosReporte.categoriaId?: number`, `cuerpo`, nuevo `salidasConsumo(p)`)
- Modify: `api/src/modules/reportes/reportes.controller.ts` (`FiltrosSchema.categoriaId: z.coerce.number().int().positive().optional()`)
- Modify: `web/src/pages/ReportesPage.tsx` (filtro `'categoria'`)
- Modify: `api/test/venta-productos.e2e-spec.ts`

**Interfaces:**
- Consumes: `numeroComprobante` (Task 2), `desglosarIgv`, `aCentimos` de `estancias/domain/cobro`.
- Produces: `margenConsumo(d: { totalCentimos: number; cantidad: number; costoUnitario: number }): { valorVenta: number; costo: number; margen: number }` (en soles, 2 decimales). Margen = valor de venta sin IGV − cantidad × costo unitario.

- [ ] **Step 1: Pruebas unitarias que fallan (`salidas.spec.ts`)**

```ts
it('agua: 2 × S/ 5 con IGV, costo 2', () => expect(margenConsumo({ totalCentimos: 1000, cantidad: 2, costoUnitario: 2 })).toEqual({ valorVenta: 8.47, costo: 4, margen: 4.47 }));
it('servicio sin costo', () => expect(margenConsumo({ totalCentimos: 1200, cantidad: 1, costoUnitario: 0 })).toEqual({ valorVenta: 10.17, costo: 0, margen: 10.17 }));
```

- [ ] **Step 2: Correr y ver que fallan** — `cd api && npx jest src/modules/reportes/domain/salidas.spec.ts` → FAIL.

- [ ] **Step 3: Implementar `margenConsumo`**

- [ ] **Step 4: Implementar `salidasConsumo(p)` en el servicio**

Fuente: `estancia_cargo` con `anulado: false`, `producto_id` no nulo, `producto.es_hospedaje: false`,
`estancia.sucursal_id = p.sucursalId`, `created_at` en `[inicioDiaLima(desde), inicioDiaLima(sumarDias(hasta, 1)))`,
y `producto.categoria_id = f.categoriaId` si viene. Costo unitario: el de su movimiento `VENTA`, o 0 si no tiene.
Columnas en este orden, con su clave: Fecha `fecha` (tipo `fecha`), Habitación `habitacion`, Huésped `huesped`,
Código `codigo`, Producto `producto`, Categoría `categoria`, Cantidad `cantidad` (`numero`), Precio unit. S/ `precio`,
Venta S/ `venta`, Costo unit. S/ `costoUnitario`, Costo S/ `costo`, Margen S/ `margen` (`moneda`), Comprobante
`comprobante` (`numeroComprobante` o «pendiente»), Cliente del comprobante `cliente` (`comprobante.cliente_nombre`). Totales de Venta, Costo y Margen. Serie
«Margen por categoría». Con categoría filtrada, agregar `{ etiqueta: 'Categoría', valor: nombre }` a `filtros`.
Catálogo: `{ codigo: 'salidas-consumo', titulo: 'Salidas por consumo', descripcion: 'Lo vendido a cada huésped, con su costo, margen y comprobante', rango: true }`, después de `compras-detalle`.

- [ ] **Step 5: Filtro en la pantalla**

`FILTROS['salidas-consumo'] = ['categoria']`; selector «Categoría» con las categorías de `/productos/catalogo`, consultado
solo si la sesión tiene `config.empresa`, `inventario.gestionar` o `compra.registrar` (si no, el filtro no aparece).

- [ ] **Step 6: Prueba e2e**

```ts
it('reporte de salidas: huésped, costo, margen y comprobante; sin anulados; filtro por categoría', async () => {
  const r = (await get(`/reportes/salidas-consumo?desde=${hoy}&hasta=${hoy}`)).body;
  const aguaC2 = r.filas.find((f) => f.producto === nombreAgua && f.comprobante === numeroC2);
  expect(aguaC2).toMatchObject({ huesped: 'Rosa Kardex', cantidad: 2, venta: 10, costoUnitario: 2, costo: 4, margen: 4.47 });
  expect(r.filas.find((f) => f.producto === nombreLavanderia)).toMatchObject({ costo: 0, margen: 10.17 });
  expect(r.filas.filter((f) => f.producto === nombreAgua)).toHaveLength(2);          // cobrado + pendiente; el anulado no
  expect((await get(`/reportes/salidas-consumo?desde=${hoy}&hasta=${hoy}&categoriaId=${otraCategoria}`)).body.filas).toHaveLength(0);
  expect((await get(`/reportes/salidas-consumo/xlsx?desde=${hoy}&hasta=${hoy}`)).status).toBe(200);
});
```

- [ ] **Step 7: Correr** — `cd api && npx jest src/modules/reportes && npx jest --config test/jest-e2e.json --runInBand test/venta-productos.e2e-spec.ts test/reportes.e2e-spec.ts` y `cd web && npm run typecheck && npm test` → PASS.

- [ ] **Step 8: Commit** (por ruta) — `feat: reporte de salidas por consumo con costo, margen y comprobante`

---

### Task 4: Editar y desactivar categorías

**Files:**
- Modify: `api/src/modules/ventas/application/ventas.service.ts`, `api/src/modules/ventas/ventas.controller.ts`
- Modify: `web/src/pages/ProductosPage.tsx`
- Modify: `api/test/venta-productos.e2e-spec.ts`

**Interfaces:**
- Produces: `VentasService.editarCategoria(empresaId: number, id: number, d: { nombre?: string; activo?: boolean }): Promise<{ id: number; nombre: string; activo: boolean }>`
- Endpoint: `PATCH /productos/categorias/:id`, body zod `{ nombre: z.string().max(80), activo: z.boolean() }.partial()` con al menos un campo; `@Auditar('producto.editar')`.

- [ ] **Step 1: Prueba e2e que falla**

```ts
it('categorías: renombrar, desactivar; desactivada no se elige pero sus productos se siguen vendiendo', async () => {
  expect((await patch(`/productos/categorias/${categoria}`, { nombre: 'Bebidas frías' })).body).toMatchObject({ nombre: 'Bebidas frías', activo: true });
  expect((await patch(`/productos/categorias/${categoria}`, { activo: false })).body.activo).toBe(false);
  expect((await post('/productos', { nombre: 'Otro', categoriaId: categoria, precio: 1 })).status).toBe(400);
  expect((await patch(`/productos/${lavanderia}`, { categoriaId: categoria })).status).toBe(400);
  expect((await post(`/estancias/${estadiaPendiente}/consumos`, { lineas: [{ productoId: agua, cantidad: 1 }] })).status).toBe(200);
  expect((await patch(`/productos/categorias/${categoriaOtraEmpresaOInexistente}`, { activo: true })).status).toBe(404);
  expect((await patch(`/productos/categorias/${categoria}`, { activo: true })).body.activo).toBe(true);
});
```

- [ ] **Step 2: Correr y ver que falla** (404 de ruta inexistente).

- [ ] **Step 3: Implementar**

`editarCategoria` valida que sea de la empresa (404 «La categoría no existe»), normaliza el nombre con
`normalizarNombre(nombre, 'El nombre de la categoría')`, audita antes y después (tabla `categoria_producto`), nombre
repetido → 409 vía `traducir`. En `crearProducto` y en `editarProducto` (al cambiar `categoriaId`), una categoría
inactiva → `ReglaVentaError('La categoría está desactivada')` (400).

- [ ] **Step 4: Pantalla**

En el encabezado de cada categoría de Productos: botón «Renombrar» (campo en línea con Guardar/Cancelar) y
«Desactivar»/«Activar». Las categorías desactivadas también se listan, con la píldora «Desactivada». El selector de
categoría de `FilaProducto` ofrece las activas más la actual del producto.

- [ ] **Step 5: Correr** — e2e de `venta-productos`, `compras` y `observaciones`; `cd web && npm run typecheck && npm test` → PASS.

- [ ] **Step 6: Commit** (por ruta) — `feat: renombrar y desactivar categorías de productos`

---

### Task 5: Historial de precios

**Files:**
- Modify: `api/src/modules/ventas/domain/venta.ts`, `api/src/modules/ventas/domain/venta.spec.ts`
- Modify: `api/src/modules/ventas/application/ventas.service.ts`, `api/src/modules/ventas/ventas.controller.ts`
- Modify: `web/src/pages/ProductosPage.tsx`
- Modify: `api/test/venta-productos.e2e-spec.ts`

**Interfaces:**
- Produces: `cambiosDePrecio(registros: Array<{ accion: string; antes: unknown; despues: unknown; fecha: Date; usuario: string | null }>): Array<{ fecha: Date; usuario: string | null; antes: string | null; despues: string }>` — más reciente primero; precios con 2 decimales; `producto.crear` da `antes: null`; un `producto.editar` cuyo `precio` no cambió no entra.
- Produces: `VentasService.historialPrecios(empresaId: number, id: number)` y `GET /productos/:id/precios`.

- [ ] **Step 1: Pruebas unitarias que fallan (`venta.spec.ts`)**

```ts
it('creación y cambios, el más reciente primero; ediciones sin cambio de precio no cuentan', () => {
  const r = cambiosDePrecio([
    { accion: 'producto.crear', antes: null, despues: { precio: '5.00' }, fecha: new Date('2026-12-01T10:00:00Z'), usuario: 'ana' },
    { accion: 'producto.editar', antes: { precio: '5' }, despues: { precio: '5' }, fecha: new Date('2026-12-02T10:00:00Z'), usuario: 'ana' },
    { accion: 'producto.editar', antes: { precio: '5' }, despues: { precio: '6.5' }, fecha: new Date('2026-12-03T10:00:00Z'), usuario: 'luis' },
  ]);
  expect(r).toEqual([
    { fecha: new Date('2026-12-03T10:00:00Z'), usuario: 'luis', antes: '5.00', despues: '6.50' },
    { fecha: new Date('2026-12-01T10:00:00Z'), usuario: 'ana', antes: null, despues: '5.00' },
  ]);
});
```

- [ ] **Step 2: Correr y ver que falla** — `cd api && npx jest src/modules/ventas/domain/venta.spec.ts` → FAIL.

- [ ] **Step 3: Implementar `cambiosDePrecio` y `historialPrecios`**

`historialPrecios`: 404 si el producto no es de la empresa; lee `auditoria` con `tabla: 'producto'`,
`registro_id: id`, `accion in ['producto.crear', 'producto.editar']`, con `usuario.username`; devuelve
`{ producto: { id, nombre, precio }, cambios: cambiosDePrecio(...) }` con fechas en ISO.

- [ ] **Step 4: Pantalla**

En `FilaProducto`, botón «Precios» que despliega debajo la lista «fecha · usuario · S/ antes → S/ después» (o
«precio inicial S/ X» para la creación), consultada solo al abrirla (`enabled`).

- [ ] **Step 5: Prueba e2e**

```ts
it('historial de precios: el inicial y cada cambio, sin las ediciones que no tocan el precio', async () => {
  await patch(`/productos/${agua}`, { stockMinimo: 3 });
  await patch(`/productos/${agua}`, { precio: 5.5 });
  const h = (await get(`/productos/${agua}/precios`)).body;
  expect(h.cambios.map((c) => [c.antes, c.despues])).toEqual([['5.00', '5.50'], [null, '5.00']]);
  expect((await get('/productos/999999/precios')).status).toBe(404);
});
```

- [ ] **Step 6: Correr todo**

Run: `cd api && npm test && npm run test:e2e` y `cd web && npm run typecheck && npm test`
Expected: PASS

- [ ] **Step 7: Commit** (por ruta) — `feat: historial de precios de cada producto`
