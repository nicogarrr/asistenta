# Nodos y pairing

Un **nodo** es un aparato emparejado que sabe ejecutar capacidades concretas
—hablar, foto, pantalla, ubicación, notificaciones, canvas, datos del
aparato— y al que el núcleo invoca comandos de un catálogo cerrado. El diseño
toma ideas de los sistemas de nodos con pairing tipo OpenClaw (MIT),
reimplementadas desde cero en `src/nodos/`, sin copiar código ni marca.

El transporte ya está cableado (`src/nodos/transporte-ws.ts`, arranque en
el daemon tras `PA_NODOS_WS=1`): WebSocket solo en loopback o en la IP de
Tailscale de la máquina, nunca en una interfaz pública. La identidad
persistente del aparato es `src/dispositivos/registro.ts` (interruptor
`PA_DISPOSITIVOS`, secreto hasheado, capacidades) y es la MISMA identidad
del nodo: el `nodoId` del hello es el id del dispositivo. El nodo entra
por el secreto del dispositivo (los scopes salen de las capacidades que
el dueño aprobó al emparejar; revocar el dispositivo corta la sesión
viva) o por el token del grant de pairing. Esta capa añade la **sesión
del nodo**: qué puede ejercer ahora mismo, con qué scopes y bajo qué
aprobación. La Gate de lo sensible es la pregunta al dueño del daemon,
en cada invocación y sin alcance reutilizable
(`src/daemon/nodos-wiring.ts`).

## Piezas

| Módulo | Qué hace |
|---|---|
| `src/nodos/protocolo.ts` | Catálogo cerrado de capacidades/comandos con sensibilidad declarada, scopes, mensajes versionados (`hello`/`heartbeat`/`result`) validados y params acotados. |
| `src/nodos/pairing.ts` | Código corto hasheado que caduca y se quema; grant de sesión con scopes, caducidad y revocación inmediata. |
| `src/nodos/registro.ts` | Nodos en línea (presencia por heartbeat) e invocación con timeout, idempotencia y Gate fail-closed para lo sensible. |
| `src/nodos/transporte-ws.ts` | WebSocket loopback/Tailscale: hello autenticado (secreto de dispositivo o token de grant), correlación invoke/result, heartbeat y corte al revocar. |
| `src/daemon/nodos-wiring.ts` | Arranque tras `PA_NODOS_WS=1` y aprobador de la Gate sobre la pregunta al dueño. |
| `src/nodos/index.ts` | Reexporta todo lo anterior. |

## Capacidades y comandos

| Capacidad | Comandos | Sensibles (Gate) |
|---|---|---|
| `talk` | `talk.speak`, `talk.listen` | `talk.listen` (micrófono) |
| `camera` | `camera.snapshot`, `camera.clip` | ambos |
| `screen` | `screen.snapshot`, `screen.record` | ambos |
| `location` | `location.get` | sí |
| `notifications` | `notifications.send`, `notifications.list` | `notifications.list` |
| `canvas` | `canvas.present`, `canvas.clear` | — |
| `device` | `device.info`, `device.vibrate`, `device.open-url`, `device.clipboard-read`, `device.clipboard-write` | `open-url` y portapapeles |

Sensible = toca micrófono, cámara, pantalla, ubicación, contenido privado o
produce un efecto visible fuera. El llamante puede escalar un comando normal
a sensible (`sensible: true`); nunca puede rebajar uno del catálogo.

## Pairing

1. El dueño emite un código con los scopes techo:
   `pairing.emitirCodigo(['talk', 'camera.snapshot'])` → código tipo
   `K7QX-3M9P` (8 símbolos sin ambiguos, 40 bits). Solo se guarda su hash
   SHA-256 con sal; el código se enseña una vez.
2. El aparato lo canjea con su `nodoId` y, si quiere, menos scopes de los
   emitidos (intersección; pedir más no amplía nada). Recibe un token de
   sesión que también se guarda solo hasheado.
3. El código caduca a los 5 minutos (tope 10), es de un solo uso y se quema
   a los 5 intentos fallidos. Emitir otro invalida el pendiente: un pairing
   a la vez, como el registro de dispositivos.
4. El grant caduca a las 24 h (tope 7 días). `revocar(grantId)` y
   `revocarNodo(nodoId)` cortan en el acto: el registro comprueba el grant
   en **cada invocación**, no solo al registrar.
5. Todo vive en memoria: reiniciar el proceso quema códigos y grants y los
   nodos vuelven a emparejar. Es fail-closed a propósito; persistir grants
   exigiría guardarlos cifrados junto a la identidad del dispositivo.

Scopes: una capacidad entera (`camera`) o un comando concreto
(`camera.snapshot`, mínimo privilegio). Un scope de comando permite anunciar
la capacidad, pero solo invocar ese comando.

## Registro e invocación

El transporte entrega el `hello` validado, el token del grant y un manejador
que sabe llevar invocaciones al aparato:

```ts
registro.registrar(hello, token, async (invocacion, signal) => {
  // enviar invocacion por el cable y esperar su result, respetando signal
});
registro.heartbeat('movil-nico'); // cada ~15 s; presencia TTL 45 s
```

Anunciar una capacidad sin scope que la cubra deniega el registro entero, no
lo recorta en silencio.

`registro.invocar({ nodoId, comando, params, idempotencyKey, timeoutMs })`
comprueba en orden: comando del catálogo y params objeto acotado (64 KiB) →
nodo registrado, capacidad anunciada y presencia vigente → grant vigente con
scope → Gate si es sensible → entrega con timeout (100 ms–120 s, 15 s por
defecto, con `AbortSignal`).

- **Gate fail-closed.** Sin aprobador conectado, con denegación o con error
  del aprobador, lo sensible no se invoca. La costura es
  `AprobadorGateNodo`: en el daemon se cablea a la Gate real para que cada
  invocación sensible pregunte por esa acción exacta. Una denegación no
  consume la clave de idempotencia.
- **Idempotencia.** La clave es obligatoria y reserva antes de tocar el
  nodo (también antes que la Gate: dos invocaciones idénticas en paralelo
  comparten aprobación y entrega). Repetir misma clave + mismo
  comando/params devuelve el resultado sin re-ejecutar; misma clave con otro
  contenido es `idempotencia-conflicto`. El resultado —incluido un timeout,
  cuyo efecto es desconocido— se recuerda 10 minutos: reintentar de verdad
  exige otra clave tras verificar el aparato.
- **Errores con código.** Todo fallo es `ErrorNodo` con `codigo` estable
  (`gate-denegado`, `sin-scope`, `grant-revocado`, `timeout`,
  `nodo-no-disponible`, …) para que la superficie lo explique sin parsear
  texto.

## Mensajes en el cable (v1)

```json
{ "tipo": "hello", "v": 1, "nodoId": "movil-nico", "nombre": "Móvil",
  "plataforma": "ios", "capacidades": ["talk", "camera", "location"] }
{ "tipo": "heartbeat", "v": 1, "nodoId": "movil-nico" }
{ "tipo": "invoke", "v": 1, "invocacionId": "…", "nodoId": "movil-nico",
  "comando": "camera.snapshot", "params": {}, "idempotencyKey": "foto-1",
  "timeoutMs": 15000 }
{ "tipo": "result", "v": 1, "invocacionId": "…", "ok": true, "datos": {} }
```

`parseMensajeNodo` valida lo entrante (`hello`/`heartbeat`/`result`) y
rechaza versiones, capacidades y tipos desconocidos antes de tocar nada.

## Lo que falta por cablear (residuales)

- Superficie CLI/panel para emitir códigos de pairing de nodo, listar
  nodos en línea y revocar grants (hoy: código por API interna y
  revocación del dispositivo, que corta la sesión).
- Herramienta del agente que invoque nodos (con su clasificación en la
  Gate general) y clientes de nodo (móvil/reloj/altavoz). El transporte y
  la invocación ya existen y están testeados con un cliente de mentira.
- Persistencia cifrada de grants si se quiere sobrevivir a reinicios sin
  re-emparejar ni re-presentar el secreto del dispositivo.
- Límites de params por comando (hoy: objeto acotado genérico) y
  troceado de resultados grandes (foto/clip) por encima del tope de
  mensaje de 1 MiB.

## Tests

`test/openclaw-nodos-pairing.test.ts` cubre protocolo, pairing
(caducidad/quema/scopes/revocación), registro, Gate fail-closed,
idempotencia (secuencial y en paralelo), timeout con aborto y presencia.
`test/pr8-nodos-canales.test.ts` cubre el transporte WS real en
loopback (token, secreto de dispositivo unificado, revocación en
caliente, Gate del daemon) y el arranque tras flag.
