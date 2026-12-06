# /metas: tus metas con avance y botones

`/metas` (solo en tu chat privado) muestra las metas vivas, sin modelo y sin coste: estado, barra de avance del plan (`▓▓▓░░░░░ 3/8`), el siguiente paso y el último resultado. Cada meta lleva botones:

- **Propuesta:** «✅ Activar» enseña lo que se va a activar (lo que pediste, el plan y la cadencia) y pide un segundo toque («✅ Sí, activar»). Un toque suelto no activa nada.
- **Activa:** «⏸ Pausar».
- **En pausa:** «▶️ Reanudar».
- **Bloqueada:** enseña la pregunta que espera y NO ofrece reanudar: respóndele en el chat. El mensaje de `/metas` no cuenta como esa respuesta.
- **Cancelar / Descartar:** pide un segundo toque («🗑️ Sí, cancelar»); se borra su programación y no se recupera.

Los botones llaman a la misma herramienta `objetivo` que usa el modelo (tope de 3 activas, programación, proyección), así que sus reglas no se duplican. Solo se tocan metas de este chat; el botón lleva un prefijo de 8 caracteres del id y, si dos coincidieran, no se elige ninguna.
