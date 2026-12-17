# Memoria entre superficies, objetivos y compromisos (frente A)

Orden de Nicolás (2026-12-12): meter en asistenta lo que Muse tiene y a
ella le faltaba en memoria, objetivos y seguimiento.

## Memoria compartida

Antes el «dueño» solo se reconocía con un mensaje vivo de Telegram
(`isOwnerDm` exige el userId del inbound). Un turno del panel, una rutina o
un tick de objetivo corren sobre el hilo privado del dueño pero sin inbound
vivo, así que perdían perfil, memoria curada y recall transversal: la misma
persona, varias memorias.

Ahora la regla es de ámbito (`src/memory/superficies.ts`): un hilo cuyo
ámbito es el chat privado del dueño —o `local`, su máquina— es una
superficie del dueño venga el turno de Telegram, panel, voz o rutina. Un
grupo o el privado de otra persona nunca lo es, y nada sale hacia fuera:
solo se amplía lo que las superficies del dueño leen de sí mismas. Las
acciones sensibles siguen exigiendo `isOwnerDm` en vivo.

Explicación de origen: `memory action=explicar id=…` cuenta cuándo se
guardó un hecho, en qué superficie/ámbito/tema, si sigue vigente y la
cadena de sustituciones. El recall transversal anota el origen de cada
hecho de otro ámbito. Explicar solo busca en ámbitos visibles desde esa
superficie: nunca filtra.

## Objetivos con actividad

`goal_activity` (SQLite, junto a `goals`): cada transición
(propuesto/activado/pausado/reanudado/bloqueado/cerrado/cancelado), avance
y nota queda registrada con fecha y superficie de origen. Herramienta
`objetivo`: nuevas acciones `actividad`, `registrar`
(progreso/retroceso/decision/nota), `cerrar` (cumplido, exige evidencia en
`nota`) y `buscar`. Desde una superficie del dueño, los objetivos de todas
sus superficies se ven y se gestionan; los de un grupo no salen de su grupo.

## Compromisos / seguimiento

Nueva pieza (`src/compromisos/store.ts`, herramienta `compromiso`):
reservas, entregas, proyectos y compromisos que nacen abiertos, acumulan
actividad y se cierran solo al resolverse con evidencia escrita (o
cancelación con motivo). Una fecha pasada no cierra nada por sí sola.
Crear dos veces lo mismo (misma reserva contada por Telegram y por voz) no
duplica. Puede colgar de un objetivo (`objetivoId`); al resolverse, la
actividad se anota también en el objetivo.

El bloque `<seguimiento>` de la nota de contexto (solo vista del dueño,
parte volátil para no romper la caché) muestra objetivos en marcha y
compromisos abiertos igual en Telegram, panel, voz y rutinas.

## Qué necesita Nicolás

Nada para que funcione: sin flags nuevos ni secretos. Las tablas se crean
solas en `goals.db`. Decisiones suyas si quiere afinar: si el seguimiento
debe avisar proactivamente al vencer (hoy solo se ve en contexto y con
`listar`), y si las reservas detectadas en correo/calendario deben crear
compromisos automáticamente (hoy los crea el agente al confirmarse).
