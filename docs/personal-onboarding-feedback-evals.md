# Onboarding personal, feedback y evals personales

Piezas genéricas para cualquier usuario de Asistenta, no atadas a una
persona concreta. Todo vive en local (`personal.json` en el directorio de
estado): nada se sube a ningún servidor.

## Entrevista breve (≤5 minutos, saltable)

`pa personal entrevista` hace 11 preguntas cortas (identidad, estilo,
rutinas, intereses, proactividad y aprendizaje; ~250 s estimados). Se
responde con `pa personal responder <texto>`, se salta una con
`pa personal saltar` y toda con `pa personal saltar-todo`. Saltar no
guarda texto alguno y ninguna pregunta pide secretos.

Responder no basta: cada categoría necesita consentimiento explícito
(`pa personal consentir <categoría> sí|no`) para que sus respuestas se
apliquen al perfil personal. Sin consentimiento quedan inertes.
`pa personal revocar <categoría>` revoca y **borra** las respuestas de esa
categoría en el acto.

## Feedback tras acciones, con puerta

Tras una acción, la superficie pregunta «¿te ha servido? útil / no útil»
(`promptFeedback` en `src/personal/feedback.ts`). Por CLI:
`pa personal feedback <id> util|no-util [corrección…] [--confirmada]`.

La corrección solo se aprende como regla (la misma vía que las
correcciones en chat, `memory/learned-rules.ts`) si pasa la puerta:
veredicto «no útil» con corrección, consentimiento de la categoría
«aprendizaje», confirmación expresa, turno sin contenido externo (taint)
y regla que no toca permisos ni seguridad. Si no pasa, el feedback se
guarda con el motivo y no se aprende nada. «Útil» refuerza sin crear
reglas y repetir el mismo feedback es idempotente.

## Evals personales (tu batería, en local)

`pa personal evals` (o `npm run eval:personal` para la puerta de tests)
genera una batería desde tu propio estado: lo consentido y lo aprendido
debe estar en el contexto personal; lo saltado, lo no consentido y lo
rechazado por la puerta no debe estar. La primera corrida fija una línea
base local (solo ids de caso y booleanos); las siguientes avisan de
regresiones —un caso antes verde ahora rojo— y salen con código 1. El
informe nunca lleva textos personales.

## Ver y borrar

`pa personal estado` resume entrevista, consentimientos, feedback y
línea base. `pa personal borrar --confirmar` borra todo lo personal.

## Límites honestos

- La superficie cableada es la CLI (`pa personal`); el botón «útil/no
  útil» en Telegram/panel y la entrevista conversacional en el chat son
  el siguiente paso sobre estas mismas piezas (`promptFeedback`,
  `renderPregunta`, `registrarFeedback` ya son reutilizables).
- La eval mide la fontanería de la personalización (que el contexto
  contiene lo que debe), no la obediencia de un modelo vivo; para eso se
  inyecta otro `responder` en `correrEvalsPersonales`.
