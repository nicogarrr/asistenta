# Compromisos rastreados y proactividad programada

La herramienta `compromisos` sigue planes concretos hasta que se resuelven:
reservas, entregas, recordatorios con fecha y proyectos. No es `objetivo`
(trabajo autónomo por ticks) ni `repartos` (estado en vivo de paquetes).

- **Apuntar** deduplica por tipo+título normalizado dentro del chat:
  re-apuntar la misma reserva actualiza fecha/detalle, no duplica. Un
  compromiso cerrado no resucita al re-apuntarlo; reabrir exige motivo.
- **Actividad**: cada nota, cierre, reapertura y aviso queda fechado
  (`action=actividad`). Los objetivos tienen la misma historia:
  `objetivo action=actividad` enseña transiciones, ticks y pasos, y con
  `nota` añade progreso sin tocar el plan.
- **Cerrar** exige la evidencia en la nota (entregado, hecho, cancelado).
- **Avisos**: solo vencidos o a ≤48 h, escalado 1 d → 3 d → 7 d y tope de
  4 por compromiso, en un solo digest. Fuera del chat solo salen con
  `PA_COMPROMISOS_AVISOS=1` **y** con el árbitro global de avisos
  aprobando el carril `compromisos`; sin flag o sin árbitro no sale nada
  (se consultan con `action=avisos`). Solo se marca avisado lo que el
  envío confirmó.
- **Programados y disparadores**: `src/proactividad/programados.ts` da la
  vista unificada (rutinas cron, ticks de objetivo, latidos y disparadores
  por evento) con salud: racha de despertares sin cambios → propuesta de
  espaciar/apagar (nunca se aplica sola) y próxima ejecución pasada sin
  correr → atrasado declarado.

## Rutina personal, revisión y anti-spam que aprende

`src/personal/rutina.ts` guarda por persona las franjas de sueño, trabajo,
foco y libre, declaradas («/briefings rutina sueno 23:30-07:30»,
«/briefings rutina foco 09:00-11:00 lun-vie», también con la herramienta
`compromisos action=rutina`) o aprendidas: con ≥10 días de actividad, la
franja larga sin turnos humanos se aprende como sueño (solo marcas de
tiempo de `session_turns`, nunca el texto) y manda como silencio si no hay
sueño declarado; el trabajo solo se propone para confirmarlo y el foco no
se infiere. El árbitro global hace cumplir la rutina en todos los carriles:
lo crítico sale siempre, lo alto espera al sueño, lo normal también al
foco y lo bajo además al trabajo.

El presupuesto de avisos es por persona: cada una puede fijar su tope
(«/briefings rutina presupuesto 5», solo baja el del ritmo) y los descartes
lo estrechan solos; 3 descartes del mismo carril en 48 h pausan ese carril
(normal/baja) una semana para esa persona, y aceptar una idea compensa un
descarte. Descartan el feed («/feed descarta N») y el ojo («/ignora N»).

La revisión personal («/briefings revision» o `compromisos
action=revision`) junta objetivos y compromisos en una pasada —bloqueados,
vencidos, próximos y estancados (≥14 días sin tocar), en ese orden— y dice
la próxima ventana buena según la rutina, fuera de sueño y foco.
