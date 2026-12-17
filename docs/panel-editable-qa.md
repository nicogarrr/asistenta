# Panel editable: qué se puede hacer y qué no (F1)

El panel edita metas, tareas y rutinas solo con `PA_PANEL_EDIT=1` (apagado por
defecto). Todo es sin modelo y sin coste: las mismas acciones que ya existen
en el chat, desde el móvil. Ver `docs/panel-remoto.md` para encenderlo.

## Qué se puede hacer

| Tarjeta | Acciones en el panel |
| --- | --- |
| Objetivos | Pausar, reanudar, marcar un paso como hecho, cancelar (segundo toque) |
| Tareas de la semana | Completar, posponer a mañana |
| Rutinas | Pausar, reanudar |

## Qué NO se puede hacer desde el panel

- **Activar una meta.** Activar es días de trabajo autónomo: pide el sí
  explícito en Telegram (`/metas`), donde se ve el plan entero antes de
  tocar nada. El panel no tiene botón de activar.
- **Reanudar una meta bloqueada.** Una meta bloqueada espera tu respuesta en
  el chat; un toque en el panel no cuenta como esa respuesta (la herramienta
  lo contaría y decidiría por ti). Respóndela en el chat y reanúdala allí.
- **Crear metas, tareas o rutinas, ni cambiar su horario, su día, su hora o
  su texto.** El panel solo gobierna lo que ya existe. Para crear o cambiar,
  pídelo en el chat.
- **Editar lo que no es del dueño.** Solo el chat privado del dueño o lo
  local; nunca grupos ni chats de otras personas. Un id ajeno o inexistente
  da el mismo 404, para no decir si existe.
- **Tocar rutinas de objetivos ni recordatorios.** La tarjeta Rutinas no las
  enseña y la edición las rechaza (404): las de objetivos las gobierna su
  meta y los recordatorios se gestionan en el chat.
- **Elegir entre dos rutinas con el mismo nombre.** Si dos rutinas visibles
  comparten nombre (p. ej. en dos hilos), el panel no elige ninguna (409):
  se hace desde Telegram, donde se ve de cuál se trata.

## Límites y casos raros

- **Cancelar exige un segundo toque.** El primer toque solo arma el botón
  («¿Seguro? Toca otra vez para cancelar»); el servidor rechaza un cancelar
  sin `confirmado: true` (409), así que un cliente viejo o una llamada a mano
  no cancela nada por accidente.
- **Tope de 3 metas activas.** Reanudar con 3 activas ya falla (409), igual
  que en `/metas`: pausa o cancela una antes.
- **Pausar una meta bloqueada no la reanuda ni la mueve:** falla (409) y la
  meta sigue bloqueada. Pausar solo vale en metas activas.
- **Marcar un paso** solo se ofrece en metas activas o en pausa, y nunca en
  metas cumplidas o canceladas (409). Un paso fuera de rango da 400.
- **Completar una tarea que se repite** apunta la siguiente (como en el
  chat). **Posponer** la mueve a mañana; una tarea hecha no se puede
  completar otra vez ni posponer (409).
- **Concurrencia Telegram ↔ panel.** No hay dos sistemas: el panel llama a
  la misma herramienta `objetivo`, al mismo tablero y a la misma fila de
  rutinas que el chat. Si Telegram y el panel tocan la misma meta a la vez,
  la segunda acción ve el estado que dejó la primera y falla con 409 si ya
  no admite esa acción; nada se escribe por fuera de esa puerta.
- **Cada cambio queda en el ledger** (`actions.jsonl`, actor `panel`): qué se
  cambió, sobre qué y cuándo. El panel nunca escribe en SQLite directamente.
- **Sin token, 401; sin flag, 403; sin cablear, 503.** Los botones están
  siempre en la página; con el flag apagado cada cambio responde 403 y no
  toca nada.
- **El chat del panel no cambia metas.** El enlace «Ir al chat principal»
  sigue llevando al chat; escribir allí no modifica el objetivo
  automáticamente: las acciones son los botones de la tarjeta.

## Rutas nuevas (todas POST, todas con Bearer y Host permitido)

- `POST /api/goals/:id/pausar`, `/reanudar`, `/cancelar` (`{ confirmado: true }`),
  `/avance` (`{ paso: 1 }`)
- `POST /api/tareas/:id/completar`, `/posponer`
- `POST /api/routines/pausar`, `/reanudar` (`{ nombre: "…" }`)

Las rutas GET no cambian, salvo que `GET /api/tareas` ahora trae el `id` de
cada tarea (lo que usa el POST para saber a cuál se refiere).
