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
apliquen. Sin consentimiento quedan inertes y ni se mencionan. Con
consentimiento, las respuestas llegan a cada turno del dueño como nota
`<perfil-personal>` (`src/personal/contexto.ts`, inyectada en
`daemon/run-turn.ts` solo en su hilo y nunca con contenido externo):
idioma, estilo, rutinas, intereses y cuánta proactividad quiere se
aplican en la respuesta, y una orden suya en el momento manda sobre la
entrevista. `pa personal revocar <categoría>` revoca y **borra** las
respuestas de esa categoría en el acto; el siguiente turno ya no las ve.

Revocar vale en todas las superficies: revocar aquí apaga también el
aprendizaje solo de la categoría equivalente del perfil vivo
(identidad↔identidad, estilo↔preferencias, rutinas, intereses), y
`/perfil consentimiento <categoría> no` revoca y borra la parte
equivalente de la entrevista. Conceder, en cambio, es por alcance:
consentir que se apliquen tus respuestas no autoriza a aprender hechos
solo, ni al revés. `pa personal borrar --confirmar` borra lo personal y
apaga el aprendizaje solo; lo que declaraste en tu perfil sigue hasta
que lo olvides con `/perfil olvidar`.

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
debe estar en la misma nota `<perfil-personal>` que inyecta el turno
real; lo saltado, lo no consentido y lo rechazado por la puerta no debe
estar. La primera corrida fija una línea
base local (solo ids de caso y booleanos); las siguientes avisan de
regresiones —un caso antes verde ahora rojo— y salen con código 1. El
informe nunca lleva textos personales.

## Ver y borrar

`pa personal estado` resume entrevista, consentimientos, feedback y
línea base. `pa personal borrar --confirmar` borra todo lo personal.

## En el chat, hablando (`/personal`)

En el chat privado del dueño, `/personal` hace la entrevista
conversando (`src/personal/chat.ts` sobre las mismas piezas): la
siguiente respuesta en texto normal es la respuesta, «saltar» salta
(sin guardarse como texto) y «saltar todo» cierra. Al terminar,
«identidad sí» / «estilo no» (o un «sí» a secas para la primera
pendiente) decide consentimientos, `/personal revocar <categoría>`
revoca y borra, y «útil» / «no útil <corrección> aprende esto»
registra feedback con la misma puerta de aprendizaje que por CLI.
Texto libre sin entrevista en curso no guarda nada.

La nota `<perfil-personal>` del turno se selecciona por relevancia
con el mensaje delante (tokens volátiles de cada turno): identidad y
estilo van siempre porque afectan a toda respuesta; rutinas,
intereses y proactividad solo cuando el mensaje toca ese terreno o
solapa con lo declarado; «aprendizaje» es un permiso interno y no
viaja como instrucción. Sin mensaje (evals) la nota sigue completa.

## Límites honestos

- El botón «útil/no útil» en Telegram/panel sigue pendiente; en el
  chat se responde hablando (`/personal útil`, `/personal no útil …`).
- La respuesta conversacional hereda los límites de la pregunta
  pendiente (una línea, ≤300 caracteres, caduca a los 10 minutos):
  una respuesta más larga sigue su camino normal al modelo y no se
  guarda en la entrevista.
- Las respuestas de proactividad y horarios ya gobiernan el árbitro de
  avisos, no solo orientan al modelo: `src/personal/proactividad.ts`
  parsea solo frases claras («mínima» → máx 3/día y ≥2 h entre avisos,
  «solo lo urgente», «nada de resúmenes», «no molestar después de las
  23» → silencio 23:00–08:00, «máximo N avisos al día») y el árbitro lo
  hace cumplir en todos los carriles. Solo estrecha, nunca afloja
  («mucha» no sube topes; para eso `/avisos`), lo alto/crítico sigue
  pasando y lo ambiguo no inventa política. La nota del turno lleva la
  línea auditable `proactividad aplicada: …` cuando habla de ese tema,
  y las evals personales la miden (dimensión `proactividad-aplica`);
  revocar la categoría borra las respuestas y la política desaparece
  en el siguiente intento.
- La eval mide la fontanería de la personalización (que el contexto
  contiene lo que debe), no la obediencia de un modelo vivo; para eso se
  inyecta otro `responder` en `correrEvalsPersonales`.
