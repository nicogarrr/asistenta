# Batería de tareas del navegador (SINTÉTICA, repetible, €0, sin red ni claves)

Mide si las acciones de la tool `browser` (click, fill, hover, drag, upload, wait_for...)
pueden completar tareas que dieron problemas en sitios reales: calendarios que no son un
`<input>`, `<input type=date>`, aviso de cookies que tapa la página, login con redirección
tardía, asistente por pasos con carga diferida, `<select>` nativo, formulario en un iframe,
máscara de fecha, filtro de precio con deslizador (range), lista ordenable arrastrando
(pointer events), menú que solo se abre al pasar el ratón, scroll infinito dentro de un
contenedor, input de fichero oculto detrás de una etiqueta, formulario dentro de shadow DOM
y enlace que abre una pestaña nueva (`target=_blank`).

Un agente ideal guionizado hace las llamadas; el resultado lo decide el DOM final (oráculo), no el
mensaje de la tool. Mide las PRIMITIVAS, no al modelo. NO demuestra que Renfe, Uber o Cabify
funcionen: son páginas locales (`fixtures.ts`).

    PA_TEST_REAL_BROWSER=1 PA_BROWSER_CHANNEL=chrome PA_BENCH_OUT=/tmp/bench.json \
      npx vitest run test/bench-tareas.test.ts

- `PA_BENCH_OUT`: guarda el informe JSON (id, ok, ms, detalle por tarea).
- `PA_BENCH_STRICT=1`: la prueba falla si alguna tarea no pasa (por defecto solo informa).
- `PA_BROWSER_CHANNEL`: `chrome` | `msedge` | `chromium`.
- Sin `PA_TEST_REAL_BROWSER=1` sale como «skipped» (como el resto de pruebas con navegador real).
