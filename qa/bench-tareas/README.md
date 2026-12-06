# Batería de tareas del navegador (SINTÉTICA, repetible, €0, sin red ni claves)

Mide si las acciones de la tool `browser` (click, fill, wait_for...) pueden completar tareas
que dieron problemas en sitios reales: calendarios que no son un `<input>`, `<input type=date>`,
aviso de cookies que tapa la página, login con redirección tardía, asistente por pasos con carga
diferida, `<select>` nativo, formulario en un iframe y máscara de fecha.

Un agente ideal guionizado hace las llamadas; el resultado lo decide el DOM final (oráculo), no el
mensaje de la tool. Mide las PRIMITIVAS, no al modelo. NO demuestra que Renfe, Uber o Cabify
funcionen: son páginas locales (`fixtures.ts`).

    PA_TEST_REAL_BROWSER=1 PA_BROWSER_CHANNEL=chrome PA_BENCH_OUT=/tmp/bench.json \
      npx vitest run test/bench-tareas.test.ts

- `PA_BENCH_OUT`: guarda el informe JSON (id, ok, ms, detalle por tarea).
- `PA_BENCH_STRICT=1`: la prueba falla si alguna tarea no pasa (por defecto solo informa).
- `PA_BROWSER_CHANNEL`: `chrome` | `msedge` | `chromium`.
- Sin `PA_TEST_REAL_BROWSER=1` sale como «skipped» (como el resto de pruebas con navegador real).
