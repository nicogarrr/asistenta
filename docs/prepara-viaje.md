# Prepara el viaje (`/viaje`)

Un día fuera con tren, carretera, tiempo y calendario en una sola orden:

```
/viaje Oviedo Madrid 2026-12-20 desde 08:00 A-8
/viaje Gijón a Madrid mañana
```

También vale en palabras: «prepárame el viaje a Madrid el sábado», «¿qué trenes
hay el viernes y qué tengo ese día?». La fecha puede ser `AAAA-MM-DD`,
`DD/MM/AAAA`, `hoy` o `mañana`. Si el origen o el destino tienen varias palabras,
sepáralos con « a » (`/viaje San Sebastián a Madrid 2026-12-20`) o con comillas.

## Qué devuelve

- **Trenes Renfe**: salidas, llegadas, duración y precio «desde», según Renfe en
  ese momento. Sin inicio de sesión ni compra de billetes: los compras tú en
  renfe.com.
- **Carretera**: incidencias de la DGT **ahora mismo** en las carreteras que digas
  (`A-8`, `AS-II`…), o en la provincia del dueño (`PA_TRAFICO_PROVINCIA`,
  Asturias) si no dices ninguna. Por defecto, las de `PA_VIAJE_CARRETERAS`
  (p. ej. `A-8, AS-II`).
- **Tiempo**: previsión en origen y destino para ese día (Open-Meteo).
- **Festivo**: si ese día es festivo (nacional, de la comunidad o local).
- **Agenda**: lo que tienes ese día, marcando con `CHOCA` el evento que se pisa
  con la ventana de un tren.

## La decisión sobre Renfe

`src/tools/renfe.ts` figuraba en `KNOWN_UNWIRED` («falta decidir si se ofrece al
agente»). Esta funcionalidad ES esa decisión, acotada:

- Renfe **no** es una herramienta genérica del agente: `createRenfeTool` sigue sin
  cablearse. Solo se llama a `searchRenfe` desde `src/tools/prepara-viaje.ts`.
- Solo lectura, sin inicio de sesión ni compra. El propio `renfe.ts` lo fija:
  «se queda en la lista de trenes».
- El resto de `KNOWN_UNWIRED` no se toca (señuelo, ahorro, evals, battery,
  recall-metrics, tv/diagnostics).

## Límites honestos

- **Renfe es scraping y se rompe**: si la web cambia o no responde, la sección de
  trenes dice el paso que falló (`paso origen: …`, `paso fecha: …`) y no se
  devuelve ningún horario inventado. El resto de secciones sigue saliendo.
- **Horarios y precios, «según Renfe en ese momento»**: Renfe puede cambiarlos;
  si la venta aún no está abierta, no hay trenes que mostrar.
- **El tráfico es el de ahora**: la DGT no prevé el día del viaje. Si el viaje es
  en el futuro, la respuesta lo dice («míralo de nuevo antes de salir»).
- **El tiempo solo llega a 7 días**: para más allá, no hay previsión que dar.
- **La agenda puede llevar hasta ~24 h de retraso** si viene del feed iCal
  secreto de Google (límite documentado en `src/tools/calendar.ts`); el calendario
  local y Google Calendar son en vivo. La herramienta es de solo lectura: no crea
  ni mueve eventos.
- **Sin compra de billetes**: ni Renfe ni nada. Tampoco reserva hoteles ni
  coches.

## Antes del evento: la rutina `prepara-salida`

`/viaje` es bajo demanda. Para que te avise solo antes de salir, crea una rutina
llamada `prepara-salida` con el disparador de eventos
(ver `docs/disparador-evento.md`):

```
/disparador evento antes:120 tren | prepara-salida
```

y una rutina `prepara-salida` cuyo prompt diga algo como: «Mira el evento que
disparó esto (título, hora y lugar) y prepárame el viaje de ese día con
`prepara_viaje`: trenes desde mi ciudad al lugar del evento, tráfico de mis
carreteras, tiempo y choques de agenda». El disparador es código (sin modelo) y
la rutina recibe el evento marcado como contenido de terceros.

## Fase 2 (no en esta PR)

- Aviso la víspera por la noche («mañana sales a las 06:27, el tiempo es…»):
  tocaría `src/briefing-daily.ts`, que esta fase no toca.
- Vuelta: mismo viaje al revés, o ida y vuelta en una sola orden.
- Coche: duración estimada del trayecto por carretera (hoy solo hay incidencias,
  no tiempos de viaje).
