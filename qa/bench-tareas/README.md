# Batería de tareas del navegador (SINTÉTICA, repetible, €0, sin red ni claves)

Mide si las acciones de la tool `browser` (click, fill, hover, drag, upload, wait_for...)
pueden completar tareas que dieron problemas en sitios reales, Y CUÁNTO TARDAN: la nota del
benchmark es el tiempo por tarea y total manteniendo el 100 % de aciertos. 33 tareas:
calendarios que no son un `<input>`, `<input type=date>`, aviso de cookies, login con
redirección tardía, asistente por pasos, `<select>` nativo, iframe, máscara de fecha,
deslizador (range), lista ordenable por pointer events y por drag&drop HTML5, menú hover
y menú hover de dos niveles, scroll infinito en contenedor, lista virtualizada, input de
fichero oculto, shadow DOM y shadow DOM anidado, iframe cross-origin (segundo puerto) e
iframe dentro de iframe, `target=_blank`, descarga CSV generada con blob, diálogo de
confirmación, tabla ordenable, carrito ficticio, búsqueda con Enter y navegación, botón
deshabilitado hasta validar, contenido que aparece tarde, objetivo que se mueve con hover,
botón solo-icono (aria-label), radios y textarea, y campo con corrección asíncrona (la página
reformatea el valor después de escribir; la tool debe verificar el estado final).

El informe JSON (`PA_BENCH_OUT`) incluye `latency`: p50/p95 por acción y global. Una
mejora que baje del 100 % de aciertos no entra aunque sea más rápida.

Precisiones sobre la medición: la tarea de descarga CSV verifica los BYTES del fichero
bajado (contenido real en disco), no el DOM; y los percentiles por acción solo cuentan
llamadas que no lanzaron excepción — el tiempo por tarea sí incluye los timeouts que
acaban en excepción (p. ej. los 15 s del combobox en la base). El caso de arrastre
HTML5 comprueba el orden visible: un widget puede cambiarlo durante la previsualización
sin llegar a guardar en `drop`. No mide persistencia del arrastre. El aviso al
revisar la respuesta se limita a cuando el arrastre es la última acción que
cambió algo; no atribuye a un arrastre anterior lo que pasó tras otras escrituras.

Un agente ideal guionizado hace las llamadas; el resultado lo decide el DOM final (oráculo), no el
mensaje de la tool. Mide las PRIMITIVAS, no al modelo. NO demuestra que Renfe, Uber o Cabify
funcionen: son páginas locales (`fixtures.ts`).

    PA_TEST_REAL_BROWSER=1 PA_BROWSER_CHANNEL=chrome PA_BENCH_OUT=/tmp/bench.json \
      npx vitest run test/bench-tareas.test.ts

- `PA_BENCH_OUT`: guarda el informe JSON (id, ok, ms, detalle por tarea).
- `PA_BENCH_STRICT=1`: la prueba falla si alguna tarea no pasa (por defecto solo informa).
- `PA_BROWSER_CHANNEL`: `chrome` | `msedge` | `chromium`.
- Sin `PA_TEST_REAL_BROWSER=1` sale como «skipped» (como el resto de pruebas con navegador real).
