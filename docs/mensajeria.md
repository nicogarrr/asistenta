# Mensajería multicanal

Gateway único sobre los canales (`src/channels/gateway.ts`), tabla de
capacidades (`src/channels/capabilities.ts`) y journal de mensajes
(`src/channels/message-journal.ts`). La tabla es la fuente de verdad; esta
página la resume y un test contrasta que no se desincronicen.

| Canal | Estado | Botones | Streaming (edita) | Aprobaciones | Tope texto |
|---|---|---|---|---|---|
| Telegram | real | sí | sí, borrador vivo | botones | 4096 |
| Correo | tras `PA_CORREO_CANAL=1` | no | no | nunca | 8000 |
| WhatsApp | tras `PA_WHATSAPP_CANAL=1` | sí, máx. 3 | no | código `APROBAR <id>` | 4096 |
| Signal | tras `PA_SIGNAL_CANAL=1` | no | no | código `APROBAR <id>` | 4000 |
| Slack | tras `PA_SLACK_CANAL=1` | no | no | código `APROBAR <id>` | 4000 |
| Discord | tras `PA_DISCORD_CANAL=1` | no | no | código `APROBAR <id>` | 2000 |
| Matrix | tras `PA_MATRIX_CANAL=1` | no | no | código `APROBAR <id>` | 8000 |
| WebChat | tras `PA_WEBCHAT_CANAL=1` | no | no | código `APROBAR <id>` | 8000 |

## Qué hace el gateway

- Trocea el texto saliente al tope del canal; los botones van solo en el
  último trozo. Pedir botones en un canal sin botones es un error claro, no
  un mensaje sin la decisión que llevaba.
- Streaming: en canales editables publica un borrador que se va editando
  (Telegram ya lo usa en el turno con `DraftStream`); en los demás acumula y
  manda una sola vez al final.
- Journal: cada entrante y saliente queda apuntado (canal, chat, id, hora,
  longitud y hash del texto; nunca el texto) en
  `mensajes-journal.jsonl` del directorio de estado. Los canales que
  reentregan (correo, WhatsApp, Signal) deduplican por id aunque el daemon
  reinicie entre entregas.
- Aprobaciones por canal: Telegram con botones; WhatsApp/Signal con código
  textual de un solo uso, solo desde un número autorizado y solo mientras la
  petición está pendiente y sin caducar; correo nunca (un «sí» por correo se
  falsifica demasiado fácil). Si solo hay correo listo, la petición no sale
  y queda registrado el motivo.
- Botones en WhatsApp: mensajes interactivos de la Cloud API, máximo 3
  (título ≤20 caracteres); pedir más es un error claro. La pulsación vuelve
  como texto con el título («👍 Útil») y cita al mensaje de los botones;
  las reacciones 👍/👎 y las respuestas citadas también entran citando el
  mensaje original. Las aprobaciones no usan estos botones: siguen por
  código.
- El dueño es el dueño en cada superficie: con el canal encendido y su
  número en la lista del dueño, el DM de WhatsApp/Signal recibe la misma
  nota personal y preferencias de perfil que Telegram, y `/personal`
  (entrevista, feedback útil/no útil, evals) funciona igual. Sin flag o
  fuera de la lista, nada de eso se aplica (fail-closed); los grupos nunca
  cuentan como superficie del dueño.

## Encender WhatsApp (decisión y cuenta de Nicolás)

Sin flag no se registra adaptador ni se toca ninguna cuenta. Para encenderlo
hace falta, en este orden:

1. Un número de WhatsApp Business en la Cloud API de Meta (puede tener coste
   por conversación según país/categoría) y una app de Meta con WhatsApp.
2. El servidor webhook local encendido: `PA_WEBHOOK_PORT` y
   `PA_WEBHOOK_TOKEN` en el `.env` (el mismo de las rutinas). La ruta
   `/webhook/whatsapp` ya va montada ahí cuando el canal está encendido:
   handshake GET con tu verify token y POST con firma `x-hub-signature-256`
   verificada antes de parsear. Si falta el servidor, el daemon lo dice en
   el log al arrancar.
3. Un proxy/túnel HTTPS público que exponga **solo** `/webhook/whatsapp`
   hacia `127.0.0.1:<PA_WEBHOOK_PORT>` (nunca el panel ni `/hook/*`), y esa
   URL en la configuración del webhook de tu app de Meta.
4. En el `.env`: `PA_WHATSAPP_CANAL=1`, `PA_WHATSAPP_PHONE_ID`,
   `PA_WHATSAPP_TOKEN`, `PA_WHATSAPP_APP_SECRET`, `PA_WHATSAPP_VERIFY_TOKEN`
   y `PA_WHATSAPP_CANAL_DUENO` con tu número (E.164 sin `+`).

## Encender Signal (decisión y cuenta de Nicolás)

1. Un puente `signal-cli` en modo REST en esta máquina, con tu número
   enlazado como dispositivo secundario (QR desde la app de Signal).
2. En el `.env`: `PA_SIGNAL_CANAL=1`, `PA_SIGNAL_NUMERO`,
   `PA_SIGNAL_CANAL_DUENO` con tu número (E.164 con `+`) y, si el puente no
   está en `http://127.0.0.1:8080`, `PA_SIGNAL_PUENTE`. Un puente fuera de
   localhost se rechaza salvo `PA_SIGNAL_PUENTE_REMOTO=1`: exponerlo es
   exponer la cuenta.

## Correo

Ya existía: `PA_CORREO_CANAL=1` y `PA_CORREO_CANAL_REMITENTES`, ver
`docs/correo-canal.md`. Sigue sin poder aprobar nada.

## Encender Slack / Discord / Matrix / WebChat

Adaptadores sobre la API oficial o el protocolo estándar, cada uno tras
su flag apagado y registrado por la puerta del manifiesto
(`src/channels/externos.ts`). Sin flag no se crea adaptador ni se toca
ninguna cuenta; con flag y sin cuenta, el daemon apunta el motivo en el
log. En los cuatro, solo los ids del dueño entran como autorizados y las
aprobaciones van por código `APROBAR <id>`.

- **Slack** (`PA_SLACK_CANAL=1`): app propia con Socket Mode (sin webhook
  público). En el `.env`: `PA_SLACK_APP_TOKEN` (xapp-…),
  `PA_SLACK_BOT_TOKEN` (xoxb-…) y `PA_SLACK_CANAL_DUENO` con tu user id.
- **Discord** (`PA_DISCORD_CANAL=1`): bot propio con el intent
  privilegiado Message Content activado en el portal de desarrollador.
  En el `.env`: `PA_DISCORD_BOT_TOKEN` y `PA_DISCORD_CANAL_DUENO` con tu
  user id.
- **Matrix** (`PA_MATRIX_CANAL=1`): cuenta de bot en un homeserver. En el
  `.env`: `PA_MATRIX_HOMESERVER` (https, o loopback para pruebas),
  `PA_MATRIX_TOKEN`, `PA_MATRIX_CUENTA` (@bot:servidor) y
  `PA_MATRIX_CANAL_DUENO` con tu MXID.
- **WebChat** (`PA_WEBCHAT_CANAL=1`): canal local del panel, sin cuenta
  externa. Residual: la ruta del panel que inyecta mensajes y pinta las
  respuestas es del frente de frontend; el adaptador ya está registrado
  y testeado (`recibir()`/`alEnviar`).

## Nodos emparejados (no es un canal)

Los aparatos emparejados (móvil, reloj, altavoz) se conectan como nodos
por WebSocket loopback/Tailscale tras `PA_NODOS_WS=1`
(`PA_NODOS_WS_HOST`/`PA_NODOS_WS_PORT`, por defecto 127.0.0.1:18790;
nunca una interfaz pública). La identidad es la del registro de
dispositivos (`PA_DISPOSITIVOS=1`): el nodo entra con el secreto del
dispositivo o con el token del grant de pairing, y los comandos
sensibles (cámara, micrófono, ubicación…) preguntan al dueño en cada
invocación. Diseño y protocolo en `docs/openclaw-nodos-pairing.md`.
