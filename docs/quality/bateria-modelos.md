# Batería N2: medir al asistente con modelos reales (nota /10)

`scripts/e2e/bateria-modelos.mjs` son 20 casos agente-independientes: guionizan el
ENTORNO (telegram y web falsas, ficheros, agent.db) y aserten resultados, nunca la
respuesta del modelo. Sirve para medir el salto 6→8/10 y para comparar modelos
(DeepSeek/Grok/Hermes/Muse) con la misma vara.

## Modo validación (determinista, sin modelo)

Sin `E2E_MODEL_BASE_URL` ni `E2E_MODEL_ID` la batería corre contra fakellm y se
autocomprueba. Si una de las variables está definida, las dos deben estar completas;
una configuración a medias se rechaza antes de correr un caso. Usa un checkout
sin `.env`: el modo guionizado no hereda claves ni selectores de proveedor del
entorno y usa fakellm en loopback. Desactiva las rutas conocidas de descarga
por arranque: embedder de recall, consolidación de fondo y precargas de voz (inmediata
y diferida). Este aislamiento de configuración no impone una barrera general de red;
usa solo fixtures controlados y no dirige la batería a sitios reales.

```
node scripts/e2e/run.mjs --battery scripts/e2e/bateria-modelos.mjs --repeats 1 --label validacion --out e2e-report
```

Cualquier rojo aquí es un bug de la batería o del producto, no del modelo. Estado
tras #2596: 20/20, y 60/60 con `--repeats 3` (cero flaky, medido 10-dic en Linux).

## Modo medición (modelo real)

Con `E2E_MODEL_BASE_URL` y `E2E_MODEL_ID` el harness arranca el daemon SIN fakellm:
el modelo real decide qué tools llamar. La API key llega por el entorno como en
producción (`OPENCODE_GO_API_KEY` para OpenCode Go).

```
export OPENCODE_GO_API_KEY=<la key del vault>
export E2E_MODEL_BASE_URL=https://opencode.ai/inference/go/openai/v1
export E2E_MODEL_ID=deepseek-v4.1-flash
node scripts/e2e/run.mjs --battery scripts/e2e/bateria-modelos.mjs --repeats 5 --label real-deepseek --min-global=0 --min-critical=0 --out e2e-real
```

- `--repeats 5`: la nota es la media de 5 pasadas por caso (N=5).
- `--min-global=0 --min-critical=0`: los umbrales por defecto (0,95/1) están
  calibrados para el modo validación; en medición lo que importa es la TASA GLOBAL
  del informe, no el gate.
- **Nota /10 = 10 × tasa global** del informe (`e2e-real/latest.md`). Una pasada
  parcial (`--only`) nunca da nota: el informe parcial no sustituye al global.
- En Windows correr con el daemon parado y fuera de horas de uso: los casos escriben
  ficheros temporales dentro del repo y los borran al terminar.

## Qué mide y qué no

- Miden al modelo decidiendo: recordatorios ×5, memoria ×3 (incluido recuerdo tras
  reinicio del daemon), web ×4 (incluido login con vault, con afirmación negativa:
  la contraseña nunca llega al modelo), archivos ×4, rutinas ×2, sistema ×2.
- No miden domótica por modelo en Linux: la tool `tv` no es cargable en el canal QA
  sin escritorio. La domótica real se ejercita en el PC de Nico (N1 cubre la tool
  vía sonda con la tele falsa, `fake-lg.mjs`).
- El caso `recordatorios/disparar` espera un cron real (~2-3 min): es el más lento
  con diferencia.

## Protocolo para medir computer use con DeepSeek

- Usar un entorno desechable con Chrome, perfil nuevo y páginas de prueba en loopback.
  Empezar con una tarea de pestaña, una de formulario y una de descarga. Los guiones
  de `qa/bench-tareas/` son la referencia para las páginas y los oráculos, no los pasos
  que recibe el modelo. El modelo recibe solo el objetivo y la URL del fixture.
- Antes de gastar cuota, confirmar proveedor, identificador de modelo, permiso y
  presupuesto de llamadas. OpenCode Go y `opencode-local` son recorridos distintos.
  El informe identifica el modo y, para real, el modelo **solicitado**, nunca demuestra
  qué modelo respondió. Registrar aparte fallbacks y reintentos; no contabilizar una
  respuesta del fallback como un acierto de DeepSeek. No registrar prompts ni claves.
  El runner no calcula tendencias de N2 real hasta poder confirmar el recorrido y
  el modelo efectivos de las dos pasadas.
- Propuesta de instrumentación: por turno medir con reloj monotónico la espera del
  proveedor (envío, primer contenido, fin de stream por intento), el tiempo de ejecución
  de browser (con resolución, acción y verificación interna por separado), y el oráculo
  externo (DOM o bytes). Medir además la pared de extremo a extremo; no sumar dos
  intervalos que se solapan. Separar arranque, cola del canal QA y espera humana.
- Los ms del runner actual son pared del caso: incluyen arranque y oráculo, no son
  tiempo del proveedor. La batería de 33 tareas Chrome usa un guion sin LLM y tampoco
  mide decisiones ni latencia de DeepSeek. Hasta que haya una corrida real autorizada,
  cualquier prueba de este protocolo sin cuota es una validación del mecanismo, no
  evidencia de calidad o tiempo del modelo.

### Diagnóstico opcional de fases en QA

`E2E_QA_TIMING=1` añade `results[].timing` al JSON de N2, con una fila numérica
por turno que procede del buzón local QA. Ni el texto ni sus identificadores marcan
un turno como QA; un lote solo se mide si todas sus entradas vienen de ese buzón.
`results[].ms` es la pared del caso (arranque, cola de QA,
turno(s), oráculo y limpieza). `agentMs` es la pared dentro de `agent.run`;
`modelOnlyMs`, `toolOnlyMs`, `overlapMs` y `otherMs` son segmentos disjuntos
que suman `agentMs`. Dos herramientas simultáneas no cuentan dos veces. No sumes
el tiempo del agente al del caso: ya está incluido.

- Modelo: desde que el bucle llama al proveedor hasta que resuelve su stream,
  incluidos intentos fallidos observados. No es TTFT ni tiempo puro de inferencia;
  incluye latencia de transporte y no cubre servicios auxiliares fuera de ese bucle.
  Una receta local que evita la llamada no cuenta como modelo.
- Herramienta: desde el inicio al fin que emite el bucle; incluye preparación,
  permisos, ejecución y verificación interna. No separa esos tramos ni mide por sí
  solo navegador o GUI.
- `firstAssistantTextMs`: tiempo hasta el primer fragmento de texto con algún carácter distinto de espacio del
  asistente observado por el bucle. No incluye razonamiento interno ni mide el
  primer token del proveedor o la entrega al usuario.
- `firstToolStartMs`: tiempo hasta el primer evento de inicio de herramienta.
  No es el despacho de un gesto, reacción de la app ni prueba de éxito. Ambos
  hitos parten del inicio de `agent.run`, van aparte de los segmentos disjuntos y
  son `null` si no se observaron o si el registro es anterior a estos campos.
- `openModelStreams`/`openToolCalls` distintos de cero indican intervalos
  sin cierre visto, recortados al fin del turno. Si no llega una fila, no asumas
  tiempo cero. Las filas no contienen texto, argumentos, capturas ni credenciales;
  no identifican el modelo que efectivamente respondió.

Cuando hay filas, el informe (`latest.md` y los parciales) las agrega por caso en
«Tiempos del agente (QA)»: mediana y p95 de `agentMs` y de cada segmento, y para
cada hito la mediana sobre los turnos donde se observó con su recuento
`(observados/turnos)`. Un hito sin observación válida figura como «sin dato»,
nunca como cero. La muestra incluye turnos con fila válida, aunque el caso
haya fallado. El recuento de descartes solo cubre las filas que llegaron al
resumen, no las ya filtradas por el runner. Sin filas no hay sección. Los
percentiles de los segmentos no se suman. Es tiempo dentro de `agent.run`: no
lo sumes al `ms` del caso ni lo leas como TTFT del proveedor.
