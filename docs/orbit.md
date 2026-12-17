# Orbit: interfaz espacial tipo Jarvis

Orbit pone paneles flotantes sobre la imagen de tu webcam: le hablas, abre
tareas, correo, resultados y música en paralelo, y cierras todo con un
barrido de la mano. Sin visor, sin gafas y sin pagar nada extra: la cámara
es la tuya, el seguimiento de mano (MediaPipe) corre en tu navegador y la
imagen no sale de tu equipo.

## Arranque

```text
pa orbit            # o: node dist/cli.js orbit [--puerto N]
```

Abre la URL que imprime (solo `127.0.0.1`, con token), permite la cámara y
di o escribe: «tareas, correo, resultados y música». Cada intención abre su
panel a la vez; «cierra todo» —o un barrido horizontal rápido de la mano—
los cierra. La **pinza** (pulgar e índice juntos) hace clic donde apunta tu
índice; sin cámara o sin gestos, ratón, tacto y texto hacen lo mismo.

## Qué es real y qué no, hoy

- **Real:** servidor local con token, página con webcam, voz del navegador
  (Web Speech API donde exista; si no, texto o dictado del teclado),
  gestos pinza/barrido con MediaPipe cargado desde CDN, plan en paralelo
  con una herramienta por intención y resumen hablado.
- **Sin configurar cuentas:** música prepara una búsqueda de Spotify y
  solo abre el enlace al pulsarlo. Correo y resultados no consultan fuentes.
  El modo por defecto no lee tus tareas.
- **Tareas, bajo petición:** con el panel local de esta versión arrancado,
  ejecuta `pa orbit --tareas` y escribe «tareas» o «pendientes». Solo verás
  recuentos de tareas abiertas: hoy, esta semana (incluye hoy) y semanas
  anteriores. «En curso» y «esperan tu respuesta» son subconjuntos, no
  se suman al total. Una pregunta del agente no es una aprobación.
- **En este modo no hay gestos por CDN:** Orbit solo permite el script
  propio de la página y bloquea la carga externa de MediaPipe. Usa texto
  y ratón o teclado. El dictado depende del navegador y puede usar un
  servicio externo; el resumen de tareas no pronuncia cifras.
- **Una sola fuente:** al pedir las tareas, el proceso consulta únicamente
  `GET /api/tareas?vista=resumen` en el puerto local configurado del panel.
  El panel filtra igual que su tarjeta (local y privado del dueño); su
  credencial no llega al navegador de Orbit. No se envían títulos,
  preguntas ni la orden al otro proceso. El enlace de Orbit contiene su
  propio token de sesión: no lo compartas.
- **No disponible no significa cero:** no se reutilizan resultados anteriores
  ni se crea un token. Si el panel no responde, comprueba el panel y repite.
  Si se revoca o cambia su token, vuelve a iniciar Orbit. Para volver al
  modo sin tablero, detén Orbit con Ctrl+C y ejecuta `pa orbit` sin opciones.
- **Seguridad:** solo loopback, token por arranque, sin acciones que
  envíen o modifiquen nada: Orbit muestra paneles y abre enlaces solo con
  tu clic o pinza. Cualquier acción sensible futura pasa por las
  aprobaciones normales de Asistenta.

## Piezas

- `src/orbit/core.ts` — núcleo puro y testeable: descomponer la orden,
  ejecutar en paralelo sin que un fallo tumbe a los demás, detectar
  pinza/barrido desde landmarks.
- `src/orbit/page.ts` — la página: webcam, paneles, voz, manos.
- `src/orbit/server.ts` — HTTP local con token.
- `src/orbit/cli.ts` — `pa orbit`.
- `test/orbit.test.ts` — plan, paralelismo, gestos y servidor con token.
