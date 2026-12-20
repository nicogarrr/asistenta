# Asistenta en el móvil como app (PWA) y avatar

El panel local (`/`) y la pantalla de voz (`/voz`) se pueden instalar en el
móvil como una app: icono propio, pantalla completa sin barra del navegador,
atajos a **Voz**, **Chat** y **Objetivos** (mantén pulsado el icono) y barra
inferior en el panel con Chat, Voz, Objetivos y Aprobar a un toque.

## Instalar

- **Android (Chrome):** abre el panel por su dirección https (Tailscale Serve,
  ver [panel-remoto.md](panel-remoto.md)) y pulsa **«📲 Instalar app»** en la
  cabecera, o el aviso de instalación de Chrome.
- **iPhone (Safari):** abre el panel, Compartir → **Añadir a pantalla de inicio**.

Sin conexión, la app abre la última copia del panel o de /voz y dice que no
llega al PC; la API nunca se cachea (puede llevar datos privados). Si un
mensaje del chat no llega por falta de conexión, queda guardado en la
pestaña y se reenvía solo una vez al volver la red (anunciado también al
lector de pantalla); «Reintentar» sigue ahí para hacerlo a mano. La barra
inferior móvil lleva las cuatro secciones (Chat, Voz, Objetivos, Aprobar)
en una fila, con objetivos táctiles de al menos 48 px.

## Avatar configurable

Nombre, inicial y colores del icono y de la cabecera, en el `.env`:

```ini
PA_AVATAR_NOMBRE=Asistenta
PA_AVATAR_INICIAL=A
PA_AVATAR_COLOR=#4f8cff
PA_AVATAR_FONDO=#0b0f14
```

Los iconos PNG (192/512 y maskable) se generan en el PC con ese avatar; tras
cambiarlo, reinstala la app para que el móvil coja el icono nuevo. Un valor
inválido (color que no es `#rrggbb`, nombre con marcas) cae al defecto.

## Voz con interrupción

En `/voz`, tocar el orbe interrumpe siempre: mientras habla corta el audio y
vuelve a escuchar, y mientras piensa cancela la petición en vuelo. «Manos
libres» y «Leer respuestas en voz alta» se recuerdan entre visitas.

## Avisos push (app cerrada)

Encendidos por defecto en el PC (solo `PA_PUSH=0` en el `.env` los apaga).
En el móvil con la app instalada, abre la
guía («Guía» en la cabecera) → paso «Llévame en el móvil» → **«Activar
avisos en este dispositivo»** y acepta el permiso de notificaciones: esa
suscripción por dispositivo sigue siendo necesaria, sin ella no se manda
nada. El botón solo aparece si el PC no tiene `PA_PUSH=0` y el navegador soporta push;
en iPhone hace falta la app instalada en pantalla de inicio (iOS 16.4+).
Con **«Mandar aviso de prueba»** compruebas que llega con la app cerrada.

Cómo va por dentro (sin dependencias nuevas): Web Push estándar
(RFC 8030/8291/8292) con claves VAPID generadas en tu PC. El aviso viaja
cifrado extremo a extremo hasta el móvil — el servicio push (FCM/Mozilla/
Apple) solo ve el destino y el tamaño — y el texto es corto: título, una
frase y la ruta del panel que abre el toque. La clave privada y las
suscripciones viven en `push.json` (0600) en la carpeta de estado; una
suscripción que el servicio da por muerta (404/410) se borra sola. Poner
`PA_PUSH=0` corta todo: no se envía nada y las rutas
`/api/push/*` responden que está apagado sin tocar disco. Opcional:
`PA_PUSH_CONTACTO=mailto:tu@correo` como contacto VAPID.

La suscripción se **auto-repara**: si el navegador la rota
(`pushsubscriptionchange`), el service worker la recrea con la misma clave
VAPID y el panel la re-registra en el PC en su siguiente apertura; si
desaparece pero el permiso de notificaciones sigue concedido, el panel la
recrea y registra sin volver a preguntar. Sin permiso concedido no se crea
ninguna suscripción por la puerta de atrás: eso sigue siendo del botón.
Nada de esto activa cuentas; el push ya va encendido salvo `PA_PUSH=0`.

Ya avisa de las **aprobaciones pendientes**: al registrarse una, llega un
push corto («Asistenta te pregunta por …», sin el texto de la pregunta) que
abre la tarjeta de Aprobaciones. Briefings y seguimiento siguen por
Telegram hasta pasar por el árbitro global de avisos: no se duplica ese
sistema por la puerta de atrás.

La interfaz vendorizada de `/app` es otra PWA instalable con la misma
interfaz en PC y móvil; ver [app-ui.md](app-ui.md).

## Puerta de llamada: atajo, compartir, push y Telegram

- **Atajo «Llamar»:** mantén pulsado el icono de la app instalada (Android)
  y toca **Llamar**: abre `/voz?llamar=1` y enfoca el botón. El micrófono
  nunca se abre solo —los navegadores exigen un toque—, así que la
  «llamada» empieza cuando pulsas **Hablar**.
- **Compartir hacia Asistenta** (Chrome/Android): la app aparece en el menú
  Compartir (`share_target`); el texto/enlace compartido queda escrito en el
  cuadro de `/voz` para enviarlo o decirlo por voz. También hay protocolo
  `web+asistenta://` que abre `/voz?llamar=1`. En iPhone Safari no ofrece
  ni atajos del manifest ni share target: se entra por el icono o Telegram.
- **Push de llamada:** un aviso tipo `llamada` (`avisoLlamadaPush` en
  `push.ts`) se queda en pantalla, vibra y trae botones **Llamar** /
  **Descartar**; tocarlo abre `/voz?llamar=1`. No es una llamada del
  sistema: la PWA no tiene CallKit (iOS) ni ConnectionService (Android),
  así que no suena como llamada entrante ni mantiene el micro con la app
  cerrada. En iPhone el push exige la app instalada (iOS 16.4+).
- **Telegram Mini App:** desde el panel abierto en Telegram, el enlace a
  voz lleva la firma de Telegram en el fragmento (`#tgWebAppData=…`, que no
  viaja al servidor) y `/voz` la canjea en `/api/miniapp` igual que el
  panel por una cookie de sesión HttpOnly (el token del panel ya no viaja
  al WebView, no se guarda en localStorage y no aparece en la URL; ver
  `src/webui/sesion.ts`). La sesión caduca a los 30 días sin uso y se
  renueva con el uso; reiniciar Asistenta la cierra.
- **Segundo plano honesto:** /voz detecta el entorno (Telegram, app
  Capacitor, PWA instalada o pestaña) y avisa en pantalla: en todos, la
  llamada vive mientras la pantalla esté abierta; si se cierra o se cambia
  de app, el micrófono se corta.
