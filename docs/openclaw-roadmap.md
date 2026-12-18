# Roadmap estilo OpenClaw: PR4–PR10

Serie de piezas estilo OpenClaw (ideas MIT reimplementadas desde cero, sin
copiar código ni marca salvo la Control UI vendorizada con atribución).
Regla de la serie: cada PR deja el cimiento probado y, si toca superficie
real, tras flag apagado por defecto y con la Gate para lo sensible. Nada se
da por «activado» hasta probarlo en el PC/móvil de Nico.

## Estado: PR1–PR5 en `main`

| PR | Pieza | Estado |
|---|---|---|
| PR1 (#2885) | Nodos y pairing: protocolo de capacidades, código corto con scopes, registro con Gate fail-closed (`src/nodos/`, [openclaw-nodos-pairing.md](openclaw-nodos-pairing.md)) | Núcleo puro, sin transporte ni CLI |
| PR2 (#2886) | Canales/plugins/SKILL.md: manifiesto validado, registro, bindings, política sandbox/Gate (`src/canales/`, [openclaw-canales-plugins.md](openclaw-canales-plugins.md)) | Cimiento, sin cargador ni adaptadores nuevos |
| PR3 (#2887) | Onboarding + doctor + auditoría de seguridad puros (`src/onboarding/`, [openclaw-onboarding.md](openclaw-onboarding.md)) | Sin cablear a comandos `pa` |
| PR4 (#2888) | Canvas/A2UI declarativo + multiagente: session keys, lanes, bindings, subagentes con presupuesto (`src/canvas/`, `src/multiagente/`, [openclaw-canvas-multiagente.md](openclaw-canvas-multiagente.md)) | Sin cablear al daemon |
| PR5 (#2889) | Control UI exacta vendorizada en `/app` con gateway WS v4 fail-closed ([app-ui.md](app-ui.md)) | Servida; falta que pinte Canvas y nodos reales |

Superficies de llamada ya en `main` que PR10 debe unir, no duplicar:
protocolo de voz en vivo v1 (#2883), puerta de llamada PWA/Mini App
(#2899), app móvil Capacitor (#2881), bandeja de Windows con «Llamar» y
«Abrir Orbit» (#2900) y loop tipo Skydive tras `PA_LOOP=1` (#2880).

## PR6 — Cablear onboarding, doctor y auditoría a la CLI

- `pa onboard`, `pa doctor` y `pa security audit` como capa fina que pinta
  y recoge respuestas sobre `src/onboarding/`; ninguna pieza nueva lee
  secretos: la foto de configuración sigue sin valores.
- Doctor y auditoría en el arranque (`pa iniciar`) solo como aviso, sin
  bloquear, y código de salida usable en scripts.
- Depende de: PR3. Toca `cli.ts`: va después de cualquier PR de voz/loop
  que también lo toque, para no pelear por el mismo fichero.
- Hecho cuando: recorrido completo en terminal limpia y en instalación
  existente, sin que ningún secreto aparezca en pantalla, logs ni `.env`
  sugerido.

## PR7 — Nodos con transporte real

- Transporte WebSocket local/Tailscale que autentica el `hello` contra el
  grant, correlaciona `invoke`/`result` por `invocacionId` y respeta
  presencia por heartbeat.
- Aprobador conectado a la Gate real del daemon y superficie CLI/panel
  para emitir códigos, listar nodos y revocar grants.
- Herramienta del agente para invocar nodos, clasificada en la Gate
  general; primer cliente de nodo: el móvil (talk/notifications/canvas).
- Depende de: PR1. La identidad sigue siendo `src/dispositivos/registro.ts`;
  no crear una segunda identidad de aparato. Persistir grants, si se hace,
  cifrado y coordinado con ese registro.
- Hecho cuando: emparejar el móvil real, invocar `talk.speak` y
  `notifications.send`, denegar una cámara en la Gate y revocar el grant
  cortando la siguiente invocación en el acto.

## PR8 — Canales y plugins de verdad, un solo sistema de bindings

- Cargador de paquetes desde disco que verifica el `sha256` del manifiesto
  contra los bytes reales antes de importar el entrypoint; sin sandbox no
  se activa quien lo exige.
- Bindings persistentes del dueño y enrutado de `src/channels/registry.ts`
  a través de ellos. **Convergencia obligada**: hoy hay dos sistemas de
  bindings (PR2 en `src/canales/` y PR4 en `src/multiagente/`); esta PR
  deja uno solo como fuente de verdad y el otro como vista, o los fusiona.
- Importación de skills de terceros pasando por `admitirSkill` además del
  cribado de texto actual.
- Un adaptador nuevo como prueba (Slack, Discord o Matrix), tras su flag y
  con la cuenta del dueño, solo por API oficial o protocolo estándar.
- Depende de: PR2; antes que PR9, porque el daemon debe enrutar por el
  binding ya convergido.
- Hecho cuando: un plugin con hash alterado no carga, un mensaje del canal
  nuevo llega al agente correcto y una ambigüedad de bindings no enruta a
  nadie en vez de elegir al azar.

## PR9 — Multiagente y Canvas cableados al daemon

- El daemon enruta cada canal por `AgentRegistry.resolveAgent` y ejecuta
  los turnos por `LaneQueue` con la session key jerárquica: serie por
  sesión, paralelo entre sesiones.
- La herramienta de delegación usa `SubagentCoordinator` (presupuesto del
  padre, anuncio a la sesión padre) envolviendo el pool actual, sin dos
  coordinadores vivos a la vez.
- El panel web, `/app` y los canales con botones pintan Canvas y devuelven
  `canvas.action` al `CanvasStore`, con revisión monótona e idempotencia.
- Depende de: PR4 y PR8 (bindings convergidos).
- Hecho cuando: dos conversaciones en paralelo no se pisan, un subagente
  que se pasa de presupuesto se corta y un botón de Canvas ejecuta su
  acción una sola vez aunque el cliente reenvíe el evento.

## PR10 — Superficie unida: `/app`, voz en vivo y nodos

- Servidor WebSocket de voz en vivo sobre el protocolo v1 (#2883):
  token de sesión corto de un solo uso (nunca el token del panel, que
  viaja solo en el fragmento `#paToken=…`), barge-in, límites y redacción
  de logs tal como define el protocolo.
- `/app` y la PWA muestran el mismo Canvas, los nodos emparejados y el
  estado de la llamada; la puerta de llamada (#2899), la app Capacitor
  (#2881) y la bandeja de Windows (#2900) abren la misma sesión.
- Doctor + auditoría de seguridad (PR6) como puerta de salida: sin
  hallazgos críticos no se anuncia la superficie como lista.
- Depende de: PR5, PR6, PR7 y PR9.
- Hecho cuando: llamada de voz en vivo desde el móvil y desde el PC contra
  el mismo daemon, interrupción funcionando, Canvas visible en ambas
  superficies y prueba en los dispositivos reales de Nico.

## Orden y riesgos conocidos

Orden de merge recomendado: PR6 → PR7 → PR8 → PR9 → PR10. PR6 y PR7 son
independientes entre sí; PR8 debe preceder a PR9 por la convergencia de
bindings, y PR10 cierra porque consume todo lo anterior.

- `cli.ts` es el fichero caliente: PR6 y cualquier frente de voz/loop se
  secuencian, no se paralelizan sobre él.
- El token del panel solo viaja en el fragmento `#paToken=…` (#2897,
  #2900); ninguna superficie nueva lo pone en la consulta HTTP.
- Los checks de GitHub Actions no arrancan por el bloqueo de facturación:
  cada PR de la serie declara sus tests focales corridos en local y lo que
  falta por probar en hardware real, sin darlo por verificado en CI.
- Biome: la configuración de `main` es la de la versión fijada en el
  lockfile; subir Biome exige su migración propia, no colarla en una PR
  de la serie.
