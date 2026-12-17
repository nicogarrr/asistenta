# Skydive en el iPhone, probado en asistenta

Origen (16-dic-2026): un post que dice «I just build Skydive but for iPhone,
the video is not sped up and it runs on the iphone, no mac, no screen
mirroring, using soniox for stt and deepseek 1214 for actions». Skydive es el
operador agéntico de ChatGPT en Mac: le hablas, ve la pantalla y hace clic y
teclea entre apps. Esto es qué de eso se puede probar hoy en asistenta, en tu
iPhone personal, sin Mac y sin mirroring — y qué no, dicho claro.

## Qué ya había y qué añade esta prueba

| Pieza del vídeo | En asistenta |
|---|---|
| Soniox para oír (STT) | **Nuevo**: `src/voice/soniox.ts`, modelo `stt-rt-v6` por WebSocket, detrás de la interfaz `Stt` de siempre. Apagado por defecto. |
| DeepSeek 1214 para acciones | Ya era el cerebro: `deepseek-v4.1-flash` por OpenCode Go es el modelo por defecto (la revisión 1214 va tras ese alias). No hace falta tocar nada; si quieres fijarlo, `PA_MODEL=deepseek-v4.1-flash`. |
| Corre en el iPhone | La PWA instalada (`/voz`, micrófono, manos libres) hablando con tu daemon por Tailscale. El iPhone oye y muestra; el daemon piensa y actúa. Sin Mac en ningún paso. |
| Actuar en el teléfono | Ya existía `iphone_orden`: órdenes por correo que una automatización de Atajos ejecuta en el iPhone (abrir app, WhatsApp, iMessage, recordatorio, evento, música), cada una con tu aprobación en la Gate. |
| Ver la pantalla y tocar donde sea | **No replicable** en una app normal de iOS: una app de terceros no puede hacer tap/swipe dentro de otra app (no hay equivalente público del AccessibilityService de Android). Si el vídeo toca apps ajenas con coordenadas dinámicas, detrás hay Atajos/Voice Control pregrabados, un runner de tests (XCUITest/WebDriverAgent) con host externo, o jailbreak. |

## Cómo probarlo en tu iPhone

1. Cuenta Soniox y clave API (consola de Soniox). Coste publicado del STT en
   tiempo real: ~0,12 $/hora de audio. La clave va **solo** en el `.env` del
   daemon, nunca en el teléfono ni en el repo.
2. En el `.env` de asistenta:

   ```ini
   PA_IPHONE_SKYDIVE=1
   SONIOX_API_KEY=<tu clave>
   # PA_MODEL=deepseek-v4.1-flash   # ya es el defecto por OpenCode Go
   ```

   La doble llave es a propósito: sin el flag exacto `1` o sin clave, el oído
   sigue siendo Whisper local y ningún audio sale de tu PC. Con la prueba
   encendida, el audio de las notas/turnos de voz va a Soniox; si Soniox no
   contesta, esa nota la transcribe Whisper y te avisa.
3. Reinicia el daemon y abre la PWA de asistenta en el iPhone (Safari →
   Añadir a pantalla de inicio, ver `docs/pwa-movil.md`), entra en `/voz` y
   habla. Pruebas que ejercitan el bucle entero oído → DeepSeek → iPhone:
   - «Abre WhatsApp en mi iPhone» (orden `abrir_app`, te pide aprobación).
   - «Pon un recordatorio mañana a las nueve: llamar a mamá».
   - «Manda un WhatsApp a … diciendo …» (la Gate pregunta siempre).
   - Una frase con cambio de idioma: «pon en YouTube una canción de …».

   Para que las órdenes lleguen hacen falta la automatización y el atajo
   «Orden de Asistenta» de `docs/atajos-iphone.md` (sin comprobar aún en
   iPhone real: latencia del correo y si WhatsApp pide confirmación son lo
   primero a medir en esta prueba).

## Límites honestos de esta primera prueba

- **Oído por turnos, no escucha continua.** La PWA graba en primer plano y
  sube el audio al soltar; Soniox lo transcribe en streaming desde el daemon,
  pero los parciales aún no se pintan en la página ni hay escucha con la app
  cerrada (iOS no deja a una PWA oír en segundo plano). Paso siguiente si la
  prueba convence: WebSocket de micrófono PWA → daemon → Soniox con parciales
  en vivo, y botón de acción/Siri → atajo que abre `/voz`.
- **Sin ojos sobre otras apps.** Sin app nativa con ReplayKit (Broadcast
  Upload Extension, indicador rojo y tu consentimiento cada vez) asistenta no
  ve la pantalla del iPhone; actúa a ciegas con acciones que Atajos/App
  Intents exponen, y confirmando contigo. La cáscara Capacitor de `movil/`
  no tiene código nativo y compilarla pide Mac o un runner macOS en la nube
  con firma gratuita (caduca a los 7 días) o cuenta de pago/TestFlight.
- **Taps reales solo con montaje personal.** WebDriverAgent ya está en el
  repo (`PA_IPHONE_WDA=1`, `docs/iphone-wda.md`) y da ver/tocar de verdad,
  pero necesita el agente firmado y un host manteniendo la conexión: es tu
  teléfono y tu montaje, no una función para usuarios ni para la App Store.
  Nunca expongas ese HTTP a internet; solo LAN/Tailscale.
- **Privacidad.** Con la prueba encendida tu voz sale a Soniox (y las
  capturas, si algún día las hay, al proveedor del modelo). Revisa retención
  y región en tu cuenta Soniox antes de usarlo a diario; apagando el flag
  vuelves a Whisper local sin tocar nada más.

## Qué medir en la prueba

Latencia oído→respuesta frente a Whisper local, aciertos con nombres propios
y cambio es/en, latencia real de la orden por correo hasta que el iPhone la
ejecuta, y qué acciones echas en falta en el catálogo de `iphone_orden`
(`src/iphone/ordenes.ts`): cada acción nueva nace preguntando en la Gate.
