# Mensajería multicanal

Gateway único sobre los canales (`src/channels/gateway.ts`), tabla de
capacidades (`src/channels/capabilities.ts`) y journal de mensajes
(`src/channels/message-journal.ts`). La tabla es la fuente de verdad; esta
página la resume y un test contrasta que no se desincronicen.

| Canal | Estado | Botones | Streaming (edita) | Aprobaciones | Tope texto |
|---|---|---|---|---|---|
| Telegram | real | sí | sí, borrador vivo | botones | 4096 |
| Correo | tras `PA_CORREO_CANAL=1` | no | no | nunca | 8000 |
| WhatsApp | tras `PA_WHATSAPP_CANAL=1` | no | no | código `APROBAR <id>` | 4096 |
| Signal | tras `PA_SIGNAL_CANAL=1` | no | no | código `APROBAR <id>` | 4000 |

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

## Encender WhatsApp (decisión y cuenta de Nicolás)

Sin flag no se registra adaptador ni se toca ninguna cuenta. Para encenderlo
hace falta, en este orden:

1. Un número de WhatsApp Business en la Cloud API de Meta (puede tener coste
   por conversación según país/categoría) y una app de Meta con WhatsApp.
2. Un webhook HTTPS público que apunte a esta máquina (túnel o dominio) y
   verifique firma `x-hub-signature-256` con el app secret.
3. En el `.env`: `PA_WHATSAPP_CANAL=1`, `PA_WHATSAPP_PHONE_ID`,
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
