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

Abre la URL que imprime (solo `127.0.0.1`, con token). Escribe «tareas,
correo, resultados y música» y pulsa **Abrir** o Intro. Para dictar una
orden, pulsa **Hablar**. Según el navegador, el reconocimiento de voz
puede usar un servicio externo. El texto no necesita cámara ni micrófono.

- **Cerrar todo**, Escape o «cierra todo» cierran los paneles. Cerrar o
  enviar otra orden descarta resultados anteriores aún en tránsito; no
  deshace operaciones que ya se hayan ejecutado.
- **Activar cámara** pide acceso al vídeo y descarga MediaPipe y el modelo
  de manos. La **pinza** hace clic donde apunta el índice y un barrido
  horizontal rápido cierra los paneles. Para detener la captura, pulsa
  **Apagar cámara** u oculta la pestaña. Volver no la enciende.
- Si una consulta falla, Orbit avisa si sigues viendo los paneles
  anteriores. Si la sesión caduca, abre el último enlace de la consola.

## Qué es real y qué no, hoy

- **Real:** servidor local con token, página con webcam, voz del navegador
  (Web Speech API donde exista; si no, texto o dictado del teclado),
  gestos pinza/barrido con MediaPipe cargado desde CDN, plan en paralelo
  con una herramienta por intención y resumen hablado.
- **Honesto, sin inventar:** las herramientas por defecto no fingen tu
  correo ni tus tareas. Música abre la búsqueda de Spotify; tareas, correo
  y resultados dicen que aún no están conectados en directo hasta cablear
  los conectores de Asistenta (Gmail tras su flag, tareas del panel, una
  fuente de resultados) como herramientas Orbit inyectadas en
  `startOrbitServer({ tools })`.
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
- `test/orbit-page.test.ts` — carreras, cierres, errores y permisos con la página y dispositivos simulados.
