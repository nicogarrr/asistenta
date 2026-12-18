# Protocolo de llamada de voz en vivo (v1)

Contrato compartido para la llamada full-duplex con Asistenta: el mismo
protocolo en el PC, en la PWA `/voz`, en la app Capacitor y en la Mini App de
Telegram. Vive en `src/webui/voz-live-protocolo.ts` y es **puro**: tipos,
validación estricta, límites, máquina de estados y redacción para registros.
No abre sockets ni conoce `ws`; el servidor WebSocket lo usa, no al revés.

## Cómo se habla

- Transporte: un WebSocket por llamada, mensajes JSON con `v: 1` y `tipo`.
  Subprotocolo sugerido en el handshake: `asistenta.voz-live.v1`.
- Audio: cada chunk se declara en JSON (`seq`, `ts`, `sampleRate`, `codec`,
  `canales: 1`, `duracionMs`) y lleva los datos en `datosBase64` **o** se
  declara `binario: true` y el marco binario siguiente es su payload. Nunca
  las dos cosas, nunca ninguna.
- Todo lo que no encaje exactamente se rechaza con un error tipado
  (`mensaje-invalido`, `seq-no-monotona`, `chunk-demasiado-grande`,
  `mensaje-caducado`, `presupuesto-agotado`…): campos de más, tipos
  desconocidos, seq repetidas, marcas viejas o del futuro y chunks enormes
  no pasan. Analizar nunca lanza: devuelve `{ ok, valor | error }`.

## Autenticación

El primer mensaje es `hola` con un **token de sesión corto, de un solo uso**,
emitido por el PC por un canal ya autenticado justo antes de llamar. Nunca es
el token del panel, y nunca se registra: para logs se usa
`serializarParaLog`, que redacta cualquier clave secreta y sustituye el audio
por su tamaño. El servidor responde `bienvenida` con `sesionId`, cuándo
caduca la sesión y los límites vigentes (puede bajarlos, nunca subirlos por
encima de los del protocolo).

## Mensajes

Cliente → servidor: `hola`, `iniciar-llamada`, `terminar-llamada`, `audio`
(micrófono), `fin-de-habla`, `interrumpir` (barge-in o botón), `texto`,
`silenciar`, `reproduccion` (cómo va el TTS en el cliente), `ping`/`pong`.

Servidor → cliente: `bienvenida`, `estado` (`escuchando` / `pensando` /
`hablando`), `parcial` y `final` (STT), `respuesta-texto` en streaming,
`audio-tts`, `interrumpido` (acuse del barge-in: descartar el TTS en cola),
`fin-respuesta`, `llamada-terminada`, `aviso`, `error` con código y si es
fatal, `ping`/`pong`.

## Estados

`idle → conectando → escuchando ⇄ pensando ⇄ hablando → terminada / error`,
con `transicionarLlamada` como única puerta: lo inválido se rechaza, no se
ignora. El barge-in (`interrumpir`) vale desde `pensando` y `hablando` y
vuelve a `escuchando`; desde `escuchando` no tiene sentido y se rechaza.

## Límites (v1)

Chunk de audio ≤ 64 KiB decodificados y 10–1000 ms; frecuencias
8000/16000/22050/24000/44100/48000 Hz; códecs `pcm16`, `opus`, `mp3`, `aac`,
`wav`, siempre mono. Llamada ≤ 30 min y ≤ 32 MiB de audio del cliente
(`registrarAudioEnSesion` lleva la cuenta con estado inmutable). Un chunk
con más de 5 s de antigüedad llega tarde y se descarta; un comando, con más
de 10 s. Ping cada 15 s; 45 s de silencio dan la llamada por muerta.

## Quién lo usa y cómo

- **PC / PWA `/voz`**: el servidor WS del PC valida cada mensaje con
  `analizarMensajeCliente`, lleva la máquina de estados y la sesión por
  llamada, y manda el TTS en chunks según se sintetiza. La página valida lo
  que recibe con `analizarMensajeServidor` antes de reproducirlo.
- **Capacitor**: la app pide el token de sesión por su canal autenticado,
  abre el mismo WebSocket y declara `plataforma: 'capacitor'` y sus
  capacidades (audio binario, códecs). El micrófono y el altavoz nativos son
  cosa de la app; el contrato de mensajes no cambia.
- **Telegram Mini App**: tras verificar `initData` como ya hace
  `src/webui/miniapp.ts`, el PC emite el token de sesión y la Mini App llama
  igual que la PWA, con `plataforma: 'telegram-miniapp'`. Sin verificación
  no hay token, y sin token no hay llamada.

## Límites honestos

Esto es el contrato, no la llamada: no incluye el servidor WebSocket, ni el
STT/TTS en streaming, ni la cancelación de eco, ni CallKit/ConnectionService
para que suene como una llamada del sistema, ni reconexión con reanudación
de sesión (si se corta, se vuelve a llamar con un token nuevo). Añadir un
campo nuevo a un mensaje exige subir la versión: la validación rechaza
campos desconocidos a propósito, para que un cliente viejo no mande a ciegas
algo que el servidor no entiende.
