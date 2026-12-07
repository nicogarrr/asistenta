# Despertares por reloj y propuesta de espaciar el latido

`/consumo` (y `/uso`) añade, si hubo, un bloque «Despertares por reloj»: cuántos turnos con
modelo lanzó el reloj (rutinas y latidos) y cuántos tuvieron trabajo, no tuvieron cambios o
fallaron. Se guarda en `log/despertares-<día>.jsonl` (solo hora, fuente y resultado; nunca
texto ni nombres). No cuentan recordatorios, rutinas de comando, paradas con /cron parar ni
metas. Es solo medición: no cambia cuándo corre nada.

Latido: tras 6 comprobaciones seguidas sin novedad (un fallo del modelo no cuenta), Asistenta
avisa UNA vez por racha y propone pasar a cada 30 min. El intervalo solo cambia si el dueño
responde en su chat privado con un «sí» corto (≤5 palabras: sí, vale, ok, dale, de acuerdo,
hazlo) dentro de los 30 min siguientes. «No» cierra la propuesta; silencio u otra frase no
tocan nada. Con varias propuestas abiertas hay que nombrar la tarea («sí, banco»). Una
novedad reinicia la racha. No se propone si ya mira cada 30 min o más.

Límites: un «sí» corto dicho por otra cosa dentro de esos 30 min se tomaría como respuesta
(el cambio es reversible: se vuelve a pedir el latido con otro intervalo). Precheck sin modelo
para rutinas y latidos: no se hace, porque la comprobación es texto libre; solo se mide.
