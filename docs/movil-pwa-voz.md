# Móvil: PWA, voz, avatar y primer uso

El panel local es una PWA instalable y `/voz` es la pantalla de conversación
por voz. Todo sigue siendo local: la cáscara (panel, `/voz`, manifest e
iconos) se cachea en el navegador; la API nunca se cachea.

## Instalar en el móvil

- Android/Chrome: botón «Instalar app» del panel (o menú ⋮ → «Instalar
  aplicación»). El manifest trae iconos PNG 192/512 y maskable, y atajos a
  Voz, Chat y Objetivos.
- iPhone/Safari: Compartir → «Añadir a pantalla de inicio» (icono
  `apple-touch-icon.png` de 180 px).
- Para usarla fuera de casa hace falta llegar al panel por HTTPS (p. ej.
  Tailscale Serve): el micrófono y la instalación lo exigen.

En pantallas estrechas el panel muestra navegación inferior fija
(Chat · Voz · Objetivos · Aprobar) con zona segura inferior.

## Voz con interrupción (barge-in)

`/voz` responde en flujo (frases según llegan, con la voz del PC o la del
móvil de reserva). Para interrumpir:

- Tocando el orbe mientras habla: corte inmediato y vuelve a escuchar.
- Hablando encima, con «Manos libres» + «Interrumpir hablando» activados: el
  micrófono sigue abierto con cancelación de eco y un detector exige voz
  sostenida muy por encima del eco residual antes de cortar, para no
  interrumpirse a sí misma ni con una tos. En altavoz muy alto o con eco
  fuerte puede fallar: el toque sigue funcionando siempre.
- Con manos libres se pide Wake Lock para que la pantalla no se duerma a
  mitad de conversación (si el navegador lo permite).

## Avatar y guía de primer uso

La primera vez que abres el panel con token sale una guía de 5 pasos
(bienvenida/avatar, instalar, voz, objetivos, listo). Saltarla cuenta como
vista; se reabre con el botón «Guía».

El avatar (nombre, estilo orbe/inicial/emoji y color) se guarda solo en el
navegador (`localStorage`, clave `asistenta.avatar.v1`), sin imágenes
externas, y se aplica al panel y a `/voz`. Los valores se normalizan contra
listas cerradas: nada de lo guardado llega tal cual al DOM.

## Llamar desde el móvil

Atajo **Llamar** del icono (Android), compartir texto/enlaces hacia `/voz`,
push tipo llamada con botones Llamar/Descartar y enlace de voz dentro de la
Mini App de Telegram (firma en el fragmento, sin token en la URL) abren
`/voz?llamar=1`. Límites: el micrófono no se abre sin un toque, no hay
timbre de llamada del sistema (sin CallKit/ConnectionService en la PWA) y
en segundo plano el micro se corta en Telegram, Capacitor, PWA y pestaña;
`/voz` lo avisa según el entorno detectado. Detalle en
[pwa-movil.md](pwa-movil.md).
