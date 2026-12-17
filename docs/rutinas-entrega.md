# Entrega de rutinas programadas

Cada rutina programada entrega por defecto su resultado en el chat donde se creó. Con
`/cron entrega` puedes cambiarlo sin reiniciar:

- `/cron entrega <nombre>`: dice a dónde entrega ahora.
- `/cron entrega <nombre> chat|fichero|ninguno`: `fichero` añade cada resultado a
  `<estado>/salidas/<rutina>/<AAAA-MM-DD>.md` sin mandarte mensaje; `ninguno` solo deja
  constancia en el log (para rutinas que actúan solas).
- `/cron entrega <nombre> solo-si-cambia` (o `siempre`): no te avisa si el resultado es igual
  (salvo espacios) al último entregado. Útil para vigilar algo que casi nunca cambia.

Si la rutina falla o no devuelve nada, el aviso llega siempre al chat. Los ajustes se guardan en
`<estado>/routine-delivery.json`; el nombre de la carpeta de salida se sanea (sin `..` ni
separadores). Los recordatorios no cambian: siempre llegan al chat.

## Ensayar una rutina de facturas sin activarla

En tu chat privado de Telegram, si eres el titular:

1. Escribe `/cron borrador factura` o `/cron borrador factura desde 30 €`. También vale
   `/cron borrador cuando llegue una factura, prepara un resumen y déjalo aquí`.
2. Revisa qué la dispararía, qué leería y dónde verías el resumen. Para cambiar el mínimo,
   vuelve a escribir la plantilla en el mismo hilo. `/cron borrador` muestra la última válida.
3. Con `/cron borrador ensayar` se procesan seis ejemplos ficticios. Dos contienen una posible
   factura con un único importe claro en el asunto: 19,90 € y 49,90 €. Con el mínimo de 30 €
   solo verías la segunda. Esto no acredita que se haya producido un cobro.
4. `/cron borrador descartar` quita el borrador de ese hilo. También caduca tras diez minutos
   desde su creación o edición, o al reiniciar Asistenta.

El ensayo no accede al correo, no guarda el resultado en el historial de ejecuciones ni configura
ningún aviso. Esta plantilla aún no se puede activar. **No uses `/cron probar` para simular:**
si tienes una rutina programada con ese nombre, ese comando la ejecuta de verdad.
