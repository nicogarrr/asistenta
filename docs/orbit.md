# Orbit: interfaz espacial tipo Jarvis

Orbit pone paneles flotantes sobre la imagen de tu webcam: le hablas, abre
tareas, correo, calendario y música en paralelo, y cierras todo con un
barrido de la mano. Sin visor, sin gafas y sin pagar nada extra: la cámara
es la tuya, el seguimiento de mano (MediaPipe) corre en tu navegador y la
imagen no sale de tu equipo.

## Arranque

```text
pa orbit                 # paneles sin cuentas; gestos locales
pa orbit --conectores    # + tareas/correo/calendario/Spotify en solo lectura
pa orbit --voz-live      # Hablar por /api/voz/live del panel (PA_VOZ_LIVE=1 en Asistenta)
pa orbit --abrir         # además abre su página en el navegador (bandeja de Windows)
```

Los flags también valen como `PA_ORBIT_CONECTORES=1` y `PA_ORBIT_VOZ_LIVE=1`
(solo el `1` exacto). Todo nace apagado: sin flag no se lee ninguna cuenta.

Abre la URL que imprime (solo `127.0.0.1`, con token). Escribe «tareas,
correo, calendario y música» y pulsa **Abrir** o Intro. Para dictar una
orden, pulsa **Hablar**. El texto no necesita cámara ni micrófono.

- **Cerrar todo**, Escape o «cierra todo» cierran los paneles. Cerrar o
  enviar otra orden descarta resultados anteriores aún en tránsito; no
  deshace operaciones que ya se hayan ejecutado.
- **Activar cámara** pide acceso al vídeo y carga MediaPipe **local**:
  JS y WASM salen de la dependencia instalada `@mediapipe/tasks-vision` y
  el modelo de manos se descarga una sola vez (sha256 fijado) a la carpeta
  de modelos; después todo es offline y same-origin bajo la CSP local.
  Sin paquete o sin modelo, la página lo dice y sigues con ratón/teclado:
  no hay caída a ningún CDN. La **pinza** hace clic donde apunta el índice
  y un barrido horizontal rápido cierra los paneles. Para detener la
  captura, pulsa **Apagar cámara** u oculta la pestaña. Volver no la enciende.
- Si una consulta falla, Orbit avisa si sigues viendo los paneles
  anteriores. Si la sesión caduca, abre el último enlace de la consola.

## Qué es real y qué no, hoy

- **Real:** servidor local con token y CSP local siempre, página con
  webcam, gestos pinza/barrido con MediaPipe local, plan en paralelo con
  una herramienta por intención y resumen hablado. Cada panel es también
  un panel **Canvas A2UI** declarativo (`canvas.present` validado): la
  misma declaración la pintan Orbit y la tarjeta Canvas del panel web
  (`GET /api/canvas`), y sus botones solo invocan acciones declaradas,
  con idempotencia por `eventId`. Las URL no viajan en A2UI.
- **Conectores (`--conectores`), solo lectura:** tareas (recuentos del
  panel, sin títulos), correo (cabeceras de la ficha Gmail conectada en
  `/conexiones`, o Gmail OAuth con `PA_CONECTORES_OAUTH=1`; nunca cuerpos
  ni extractos), calendario (próximos eventos de la ficha/OAuth) y Spotify
  (qué suena, por su API oficial). Sin cuenta conectada, cada panel lo
  dice con el paso exacto; no finge vacío. **Escribir no existe en
  Orbit:** poner música, enviar correo o crear eventos pasan por la Gate
  del daemon (chat/voz/panel), no por estos paneles. Resultados sigue
  sin fuente conectada y lo dice.
- **Sin flag:** música prepara una búsqueda de Spotify y solo abre el
  enlace al pulsarlo; correo/calendario explican cómo encender los
  conectores; el modo por defecto no lee tus tareas (`--tareas` sigue
  valiendo para solo recuentos).
- **Voz en vivo (`--voz-live`):** Hablar abre `/api/voz/live` contra el
  propio Orbit y su puente pide al panel una sesión de un solo uso
  (`POST /api/voz/live/sesion`, con el token del panel solo entre
  procesos) y reenvía el protocolo v1 validado. El micrófono va en PCM16
  al whisper local, la respuesta sale del chat del core (misma Gate y
  memoria) en texto y audio. Hace falta Asistenta en marcha con
  `PA_VOZ_LIVE=1`; si no, Orbit lo dice al arrancar y Hablar usa el
  dictado del navegador (que según el navegador puede usar un servicio
  externo). Sin `--voz-live`, Hablar es ese dictado.
- **No disponible no significa cero:** no se reutilizan resultados
  anteriores ni se crea un token. Si el panel no responde, comprueba el
  panel y repite. Si se revoca o cambia su token, vuelve a iniciar Orbit.
- **Seguridad:** solo loopback, token por arranque, CSP sin scripts de
  terceros conviviendo con datos de cuentas, MediaPipe con cookie
  HttpOnly acotada a `/mediapipe`, y ningún token del panel ni de sesión
  de voz llega al navegador. Orbit muestra paneles y abre enlaces solo
  con tu clic o pinza.

## Piezas

- `src/orbit/core.ts` — núcleo puro: intenciones, plan en paralelo,
  paneles Canvas A2UI, gestos desde landmarks.
- `src/orbit/conectores.ts` — tareas/correo/calendario/Spotify en solo
  lectura sobre los conectores existentes, tras flag.
- `src/orbit/mediapipe.ts` — MediaPipe local: paquete instalado + modelo
  con huella fijada, lista blanca de ficheros.
- `src/orbit/voz-live.ts` — puente Orbit ↔ panel para `/api/voz/live`.
- `src/webui/voz-live-server.ts` — servidor del protocolo voz-live v1 en
  el panel (sesiones de un solo uso, turno real, barge-in).
- `src/orbit/page.ts` — la página: webcam, paneles A2UI, voz, manos.
- `src/orbit/server.ts` — HTTP/WS local con token y CSP.
- `src/orbit/cli.ts` — `pa orbit [--conectores] [--voz-live]`.
- `test/orbit-pr7.test.ts` — conectores, Canvas, MediaPipe local,
  voz-live y puente Orbit con panel real.
- `test/orbit.test.ts`, `test/orbit-page.test.ts` — plan, gestos,
  carreras y permisos con dispositivos simulados.
