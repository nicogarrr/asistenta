# Integración OpenClaw sobre el core

Los módulos de #2885–#2889 (nodos, canales/plugins, onboarding/doctor,
Canvas/multiagente y la Control UI en `/app`) están cableados al core real
desde `src/integracion/`. Nada de esto duplica rutas existentes: el turno
es el del panel/Telegram, la Gate es la del daemon y el broker de
aprobaciones, la memoria es la de ámbitos por hilo y las sesiones son las
del `SessionStore`.

## Gateway de /app: solo se anuncia lo cableado

`IntegracionOpenClaw.gatewayHooks()` se inyecta en `startWebUi`
(`gatewayExtensions`) y `agents.list`/health salen de los agentes reales.
Métodos anunciados en `hello-ok.features`:

- **Canvas**: `canvas.get/present/patch/dismiss/action` + eventos
  `canvas.changed`/`canvas.action`. El estado vive por session key y una
  acción del panel corre un turno real en esa sesión (una vez por
  `eventId`).
- **Nodos**: `nodes.list`, `nodes.pairing.create/redeem`, `nodes.hello`,
  `nodes.heartbeat`, `nodes.result`, `nodes.invoke`, `nodes.revoke` +
  evento `nodes.invoke`. El transporte es el WebSocket del gateway: el
  nodo se registra con su grant y recibe invocaciones por su conexión; si
  cae, se desregistra y lo en vuelo se rechaza. Lo sensible pregunta por
  el broker de aprobaciones (panel y `exec.approval.*`), una vez o
  denegar, nunca «Siempre»; sin respuesta, denegado.
- **Multiagente**: `multiagent.agents/resolve/sessions/chat/spawn/
  children/announcements` + evento `multiagent.announced`. `chat.send`
  también acepta la sesión principal de un agente conocido
  (`agent:<id>:main`), con historial por sesión.
- **Canales**: `channels.list/policy` sobre los adaptadores reales.

## Multiagente y bindings unificados

Una sola configuración (`<estado>/agentes.json` o `PA_AGENTES_JSON`)
alimenta el registro de agentes aislados y los bindings
canal/cuenta/peer → agente; la resolución es única (`BindingsAgente`,
fail-closed en empate) y la usa también `AgentRegistry.resolveAgent`.
Sin fichero: un agente `main` y el comportamiento de siempre. Con
bindings, el inbound del daemon enruta al hilo del agente
(`agent:<id>:<canal>:<kind>:<peer>`), con su Gate (la pregunta va al DM
del dueño, sin heredar ownerChat ni fullControl), su ámbito de memoria y
solo las herramientas que su definición permite (deny gana). Un destino
sin binding o ambiguo no abre turno y se dice por qué.

Los turnos de una sesión van en serie (`LaneQueue`) y los subagentes
(`multiagent.spawn`) corren el chat del core en su sesión hija con
presupuesto y anuncio de vuelta, sin polling.

## Canales: política en rutas reales

Los adaptadores reales registrados (Telegram, correo, WhatsApp Cloud,
webchat/panel) entran en el SDK como plugins oficiales activos. Un canal
sin API oficial (Signal, QA) queda fuera del cimiento: se lista como no
oficial y la política le deniega lo privilegiado. En concreto, aprobar
por código («APROBAR <id>») solo vale desde WhatsApp Cloud autorizado;
por Signal o correo no aprueba nada. Una skill importada que declara
licencia/hash/scripts/requisitos pasa la admisión estricta (licencia
permitida, sha256 del cuerpo, requisitos contra el entorno, scripts solo
con sandbox) y la política sandbox/Gate antes de guardarse.

## Onboarding, doctor y seguridad

- `pa onboard [--check]`: wizard de 5 pasos sobre la foto real (sin
  terminal o con `--check`, pinta doctor + auditoría). Nunca pide
  secretos: para claves, `pa setup` / `pa vault set-stdin`.
- `pa doctor`: al final, doctor + auditoría sobre la foto real.
- `pa security audit`: hallazgos ordenados por severidad; código de
  salida 1 si hay crítico/alto.

La foto sale del entorno y de la caja fuerte resumida (nombres y conteos,
veredicto del token): ningún secreto entra en el estado ni sale en los
textos.

## Residuales honestos

- No hay cargador de plugins de terceros desde disco ni adaptadores
  Slack/Discord/Matrix: el SDK juzga los integrados y la admisión de
  skills; cargar código ajeno sigue fuera.
- Los grants de nodo viven en memoria: reiniciar quema sesiones y toca
  re-emparejar (fail-closed a propósito).
- El presupuesto de subagentes se liquida con estimación de tokens
  (caracteres/4); las herramientas del turno ya pasaron por la Gate.
- La Control UI vendorizada puede no pintar Canvas/nodos con sus
  pantallas upstream: los métodos existen y se anuncian; la UI degrada
  por capacidades donde no los use.
