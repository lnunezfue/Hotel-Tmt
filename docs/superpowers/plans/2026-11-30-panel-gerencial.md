# Plan: panel gerencial y calidad de la demo

Spec: `docs/superpowers/specs/2026-11-30-panel-gerencial-design.md` · Rama: `gerencia-demo` (base `operacion-real`)

- [x] Historia de 60 días en el seed (`seed-historial.ts`) y rol/usuario de gerencia.
- [x] Dominio `reportes/domain/indicadores.ts` con pruebas; `GET /reportes/resumen`; e2e de permisos, alcance y forma.
- [x] Comparación a la misma hora cuando el periodo incluye hoy.
- [x] `GET /comprobantes/ventas` y página Ventas y comprobantes; e2e.
- [x] `GET /caja/cierres` y cierres recientes en Caja.
- [x] Página Panel gerencial con Recharts; ingreso de gerencia directo al panel.
- [x] Reservas: vista del día por horas.
- [x] Ingreso rediseñado con accesos por rol (solo demo y desarrollo).
- [x] Sin desborde horizontal en el celular (medido en todas las pantallas).
- [x] Demo: captura ampliada, API simulada para panel, ventas y cierres; recorrido de 8 pasos; publicada en `gh-pages`.

Verificación: `pnpm typecheck`, `pnpm --filter api test`, `pnpm --filter api test:e2e`, `pnpm --filter web test`, `pnpm build`, y recorridos de la demo con Playwright (escritorio y móvil).
