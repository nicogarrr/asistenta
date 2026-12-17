# /consumo: tokens y coste estimado

`/consumo` en Telegram muestra lo que ha gastado Asistenta en llamadas al modelo, leído de
los ficheros `log/usage-<día>.jsonl` del directorio de estado. Es solo lectura.

- `/consumo` (o `/consumo semana`): hoy, los últimos 7 días (solo los días con consumo) y el
  desglose por modelo.
- `/consumo hoy`, `/consumo mes` (30 días) o `/consumo <1-31>`.
- Alias: `/uso`.

Si `PA_DAILY_BUDGET_EUR` está configurado, muestra el gasto de hoy frente al presupuesto y
marca «superado» con la misma regla que el aviso diario. El coste es una estimación con la
tabla de precios del catálogo o de `PA_PRICE_*` (que solo valen para `PA_MODEL`; un turno con otro modelo elegido con `/modelo` se cobra con la ficha de ese modelo en el catálogo): 0 € no garantiza que el proveedor sea
gratis. Un gasto real menor de un céntimo se muestra como «<0,01 €».

Las delegaciones de solo lectura se incluyen tanto en el total como en su propio
desglose. Se suman los tokens observados por modelo (también los del respaldo), no
el texto del encargo, de las herramientas ni de la respuesta. Si caduca o se
cancela un hijo y el proveedor devuelve datos al terminar, se anotan sin enviar su
resultado. Se señala si los datos son parciales o no llegaron: la parte desconocida
no se suma como si no hubiera costado nada. El día es el del cierre efectivo, no el
del lanzamiento. Este registro es posterior a la ejecución, no una reserva de
presupuesto ni una verificación de cuota del proveedor.

## Freno de presupuesto diario (`PA_BUDGET_MODO`)

El aviso llega tarde si solo avisa: mientras, el gasto de fondo (bandeja, filtro de
relevancia del ojo, consolidación nocturna, batería de evolve) crece solo. Con
`PA_BUDGET_MODO=frenar`, al superar el presupuesto el comportamiento cambia antes de
gastar más:

- **Turnos nuevos al modelo barato**: el primero configurado de `PA_MODELO_RAPIDO`,
  `PA_UTILITY_MODEL`, `PA_FALLBACK_MODEL`. Solo el turno nuevo; el modelo elegido con
  `/modelo` manda sobre el freno, y un turno con una aprobación pendiente nunca se degrada.
  Si el modelo barato falla, ese turno se repite una vez con el principal, como en la
  ruta rápida: el freno nunca deja un turno sin respuesta.
- **Consultas públicas delegadas**: un subagente nuevo aplica el mismo freno si su
  encargo es una sola consulta explícitamente pública, sin contexto adjunto y con
  una lista de herramientas expresamente vacía. Las demás conservan su enrutado
  habitual, igual que si la alternativa es de otro proveedor o carece de precio
  en el catálogo. No corta tareas iniciadas ni bloquea una consulta si falta
  un modelo alternativo.
- **Trabajo de fondo aplazado, no perdido**: el resumen de la noche de la bandeja, el
  filtro de relevancia del ojo (el correo no avanza su cursor: se reintenta luego), la
  consolidación nocturna de la memoria y la batería de evolve se aplazan hasta que el
  freno se levante o llegue el día siguiente. La cola de aplazados tiene tope (50 al día)
  y el resumen de la mañana avisa de lo aplazado ayer.
- **El dueño lo levanta para hoy** diciendo «seguir igual hoy» o tocando el botón del
  aviso. Mañana el freno vuelve solo. Con `PA_BUDGET_MODO=avisar` (default) no hay
  freno: solo el aviso de siempre, una vez al día.

**Qué nunca se frena**: responder al dueño y los avisos de seguridad. El freno solo baja
el modelo y aplaza fondo; nada de lo que el dueño pide se bloquea.

**El coste es estimado, siempre**: el catálogo que alimenta `/consumo` estima, no es la
factura del proveedor. Por eso el aviso y `/consumo` dicen «estimado», y un presupuesto
muy bajo puede frenar con un gasto real distinto al estimado.
