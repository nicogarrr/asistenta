# Canvas/A2UI y multiagente estilo OpenClaw

Piezas nuevas, sin cablear todavía al daemon: protocolo y estado Canvas
(`src/canvas/`) y la base multiagente (`src/multiagente/`). Están pensadas
para que el cableado posterior (canales, panel web, delegate) las use tal
cual, con los tests de `test/openclaw-canvas-multiagente.test.ts` como
contrato.

## Canvas: paneles declarativos, nunca HTML

El agente presenta paneles hechos de componentes de una lista cerrada
(`heading`, `text`, `badge`, `metric`, `list`, `table`, `progress`,
`divider`, `button`) y el cliente los pinta con sus propios widgets. No hay
`html`, `script` ni `iframe`, y el validador rechaza también HTML o esquemas
`javascript:`/`data:` colados dentro de un texto, para que ningún render
futuro pueda interpretarlos por accidente.

Mensajes (`src/canvas/protocol.ts`, versión 1):

- `canvas.present` — canvas completo con `revision` monótona por sesión.
- `canvas.patch` — `upsertPanels` / `removePanelIds` sobre el canvas visible.
- `canvas.dismiss` — retira el canvas.
- `canvas.action` — pulsación del usuario. Solo puede invocar acciones que
  el panel declaró, con el payload tipado que declaró (`fields`), y cada
  `eventId` se ejecuta una sola vez aunque el cliente reenvíe el evento.

`CanvasStore` (`src/canvas/store.ts`) guarda el estado por `sessionKey`,
descarta revisiones obsoletas (un agente lento no pisa el panel nuevo) y
valida cada acción contra el panel visible antes de entregarla.

Ejemplo:

```json
{
  "type": "canvas.present",
  "version": 1,
  "sessionKey": "agent:main:telegram:direct:12345",
  "canvasId": "resumen",
  "revision": 1,
  "panels": [{
    "id": "estado",
    "title": "Estado",
    "components": [
      { "kind": "metric", "label": "Tareas", "value": "3" },
      { "kind": "button", "actionId": "confirmar" }
    ],
    "actions": [{ "id": "confirmar", "label": "Confirmar" }]
  }]
}
```

## Session keys jerárquicas

`src/multiagente/session-key.ts`:

```
agent:<agentId>:main
agent:<agentId>:<channel>:<direct|group|channel|thread>:<id>[:thread:<threadId>]
agent:<agentId>:subagent:<id>
agent:<agentId>:cron:<jobId>
```

La clave lleva el agente dentro, así que la pertenencia se comprueba sin
consultar registros (`sessionBelongsToAgent`). Los segmentos son slugs
cerrados: nada de `..`, mayúsculas ni separadores extra.

## Lanes: serie por sesión, paralelo explícito

`LaneQueue` (`src/multiagente/lanes.ts`): dentro de una sesión los turnos
van en serie; entre sesiones, en paralelo. El paralelismo dentro de una
misma sesión solo existe si se pide con una lane nombrada y su concurrencia:

```ts
lanes.enqueue(sessionKey, turno); // serie
lanes.enqueue(sessionKey, descargar, { lane: 'media', maxConcurrent: 4 });
```

Un fallo no atasca la lane: la siguiente tarea entra igual.

## Bindings: agentes aislados

`AgentRegistry` (`src/multiagente/bindings.ts`): cada agente tiene workspace
y estado propios (compartirlos es error de configuración), allow/deny de
herramientas (deny gana) y un binding decide qué agente atiende cada
canal/cuenta/par. Gana el binding más específico
(`peerId` > `peerKind` > `accountId` > `channel`); sin binding, el agente
por defecto. El `AgentContext` es la puerta de aislamiento:
`assertOwnsSession`, `workspacePath`/`statePath` (sin salir del directorio
del agente) y `canUseTool`.

## Subagentes: spawn/announce con presupuesto

`SubagentCoordinator` (`src/multiagente/subagentes.ts`): `spawn` devuelve el
registro al momento con su session key hija
(`agent:<id>:subagent:<hijo>`); al terminar, el anuncio vuelve a la sesión
padre por callback (`onAnnounce`) y queda en cola para `drainAnnouncements`,
sin polling.

Presupuesto: `maxTokens`/`maxToolCalls` se reservan contra el presupuesto
del padre al lanzar y se liquidan con el consumo real al terminar, así lo no
gastado vuelve a estar disponible. Pasarse marca el hijo como
`budget-exceeded`; `timeoutMs` lo marca `timeout` y aborta la señal del
runner. Techos configurables: profundidad de anidamiento y hijos vivos por
padre.

## Qué falta para cablearlo

- Que el daemon enrute cada canal por `AgentRegistry.resolveAgent` y ejecute
  los turnos a través de `LaneQueue` con la session key jerárquica.
- Que el panel web y los canales con botones pinten Canvas y devuelvan
  `canvas.action` al `CanvasStore`.
- Que la herramienta de delegación use `SubagentCoordinator` (hoy el pool de
  `src/core/subagent.ts` sigue siendo el que corre; este coordinador aporta
  session keys, presupuesto del padre y anuncio, y puede envolverlo).
