# Arquitectura de asistenta

Documento vivo. Recupera las referencias §4/§5 que el código ya citaba
(`src/plugins/types.ts`, `src/daemon/panel-chat.ts`) y fija el plan de
troceo de `src/cli.ts` de la auditoría de arquitectura del 2026-12-12.

## 1. Mapa

- `src/pa.ts` / `src/pa-ligero.ts`: entradas mínimas; difieren el grafo
  completo con `import()` y evitan cargarlo para `pa status`/`autostart`.
- `src/cli.ts`: composición. Despacha subcomandos (`main`) y levanta el
  daemon (`serveCommand`). Es el cuello de botella conocido: ver §6.
- Dominios en `src/<dominio>/` (`memory/`, `channels/`, `voice/`, `tv/`,
  `tools/`, `watch/`, `webui/`…): módulos acotados, mediana ~188 líneas,
  sin ciclos (0 SCC desde 2026-12-18; guarda en `qa/arquitectura.mjs`, la cifra viva sale de ahí). El último ciclo, `daemon-control` <-> `windows-daemon-control`, se rompió moviendo el contrato compartido a `src/daemon-control-shared.ts` (reexportado desde `daemon-control.ts`).
- `src/daemon/`: piezas ya extraídas de `cli.ts` (gate, cron, contexto,
  botones, álbum, avisos…). Patrón de extracción: mover tal cual,
  reexportar desde `cli.ts` para no cambiar imports, retirar el
  reexport en una PR posterior.

## 2. Turno y herramientas (plan de cohesión P0/P1)

- P0: `src/core/tool-registry.ts` unifica la lista base de herramientas
  de `pa chat`/`pa run`.
- P1: `src/core/capabilities.ts` es el catálogo único por herramienta
  (mutex de máquina, escritorio, carga diferida); las listas se derivan.
- Pendiente: el daemon aún monta su propia lista (`threadTools` dentro
  de `serveCommand`); alinearla con P0/P1 y plugins es la fase 5 de §6.

## 3. Canales

`src/channels/types.ts` (`ChannelAdapter`) y `registry.ts` separan el
transporte (Telegram, correo…) del daemon: el adaptador no conoce el
estado del proceso; los comandos del daemon se parsean en
`src/daemon/command-parse.ts`.

## 4. Capacidades como plugins

Una capacidad (Computer Use, tele, iPhone, OCR) es un plugin
(`src/plugins/types.ts`): un `id` y las tools que aporta desde sus
dependencias. Qué modos la usan, si es exclusiva de la máquina o
diferida lo dice solo el catálogo (§2), no el plugin.

## 5. Un solo turno, varios puertos de salida

El panel web no tiene mini-turno propio: corre el turno normal del
daemon (`runTurn`) con un puerto de salida que recoge el texto
(`src/daemon/panel-chat.ts`). Mismo hilo, agente, Gate, cola,
historial y presupuesto que Telegram; nada de lo que el turno diría
por Telegram sale por Telegram cuando el origen es el panel.

## 6. Troceo de `cli.ts` por fases

Principios: movimiento puro por PR (sin cambio de comportamiento),
reexport temporal, los comentarios-incidente viajan con el código,
cada fase deja el sistema desplegable y el orden de registro de
comandos/tools no cambia. Guarda con trinquete:
`node qa/arquitectura.mjs` (líneas de `cli.ts`/`serveCommand`, fan-out
y ciclos solo pueden bajar; bajar el presupuesto en la misma PR que
baja la cifra).

| Fase | Qué | Estado |
|---|---|---|
| 0 | Guardas con trinquete + este documento | Hecha (2026-12-12) |
| 1 | Cola pura y helpers previos a `serveCommand` a `daemon/` (`command-parse`, `turn-helpers`, `watch-buttons`, `watch-replies`, `album`, `owner-notices`); apagado sin TDZ con slots tardíos (`daemon/shutdown-late.ts`) | Hecha (2026-12-12) |
| 2 | Subcomandos de consola (`doctor`, `vault`, `chat`, `run`, evolve, openGym, conexiones, pausa) a `daemon/comandos-locales.ts`; registro de canales a `daemon/canales-serve.ts`; pantalla/voz/presupuesto/expertos a `daemon/superficie-serve.ts` | Hecha (2026-12-18, PR5) |
| 3 | Tipo `Thread` y `ServeContext`/`CommandDeps` (solo tipos) en `daemon/thread.ts`/`daemon/context.ts` | Pendiente |
| 4 | Handlers `cmd*` por dominio a `daemon/comandos-*.ts` (correo/ojo, rutinas, vigila, varios, personales, directo, pantalla/temas) | Hecha (2026-12-13) |
| 5 | `threadTools` a `daemon/thread-tools.ts`; alinear con plugins/capacidades y test de paridad chat/run/daemon | Parcial: extracción hecha, alineación pendiente |
| 6 | Panel web y wake/conversación como subsistemas con `start/stop` | Pendiente |
| 7 | `runTurnInner` a `daemon/run-turn.ts` con dependencias inyectadas | Hecha (2026-12-13) |
| 8 | Bootstrap por subsistemas + registro `start/stop` (timers incluidos); los slots tardíos de la fase 1 son el puente | Parcial (2026-12-18, PR5): bootstrap de almacenes a `daemon/serve-stores.ts`; registro `start/stop` pendiente |
| 9 | Retirar reexports, tests importan del módulo dueño, `cli.ts` < 800 líneas | Pendiente |

Criterio de aceptación por PR de movimiento: diff revisable como
«mover + ajustar imports», typecheck y tests del dominio en verde, sin
cambios de texto visible ni de orden de registro.

## 7. Arranque y apagado

`installLifecycle` se instala a mitad del arranque para que una señal
temprana cierre limpio. Los subsistemas que nacen después (vigilante,
correo IDLE, atención, descargas, rutinas, timer de objetivos, voz) se
registran en slots tardíos (`src/daemon/shutdown-late.ts`) en el mismo
instante en que se crean, sin `await` intermedio: el apagado solo para
lo que ya existe y nunca referencia una `const` aún en TDZ. La fase 8
sustituirá los slots por un registro de subsistemas `start/stop`.
