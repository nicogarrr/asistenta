# Resumen de la mañana

Apagado por defecto. Con `PA_BRIEFING=1` Asistenta manda cada día, al DM del dueño
verificado, un resumen corto: agenda de hoy, hasta 3 correos sin leer que parecen
importantes (solo remitente y asunto; fuera boletines y promociones), rutinas y
recordatorios que tocan hoy, seguimientos vencidos y, si se configura, el tiempo.

| Variable | Por defecto | Qué hace |
| --- | --- | --- |
| `PA_BRIEFING` | apagado | `1` lo enciende |
| `PA_BRIEFING_HOUR` | `8` | hora local a partir de la que se manda |
| `PA_BRIEFING_LAT` / `PA_BRIEFING_LON` | sin tiempo | coordenadas para el tiempo (Open-Meteo, gratis y sin clave) |
| `PA_BRIEFING_PLACE` | vacío | etiqueta de la línea del tiempo («Madrid») |

Ritmo, para que no sea spam (`src/briefing-daily.ts`):

- Una vez por día natural; se recupera si el PC estaba apagado a las 08:00.
- Si el PC despierta después de las 12:00 sin haberlo mandado, el de hoy se salta.
- Un día sin nada no manda «no tienes nada».
- Una fuente lenta (calendario, IMAP, tiempo) se omite a los 15 s y el resto sale.
- Si Telegram falla, se reintenta en el siguiente tick (10 min) hasta las 12:00.

`/resumen hoy` lo pide al momento (solo en el chat privado del dueño). `/resumen` sigue
siendo el resumen semanal.

## Cierre mensual de gastos

El día 1 de cada mes (a partir de las 08:00; si el PC estaba apagado, al
arrancar) sale además el **cierre del mes anterior**: total, comercios que más
suben, cargos raros y comparación con el mes anterior. Solo si hay novedad sale
el informe entero; si no, una línea. Detalle y límites en
`docs/cierre-mensual.md`. La página «Mis gastos» del panel lleva la misma
tarjeta («Cierre de …»).

## Objetivos y precios

El resumen incluye también tus **objetivos** activos (con el siguiente paso) y bloqueados (primero, con el motivo), y tus **vigilancias de precio** con objetivo o % de bajada (último precio leído; las que ya están por debajo del objetivo van primero). Un objetivo en marcha o un precio sin novedad no bastan para enviar el resumen; un objetivo bloqueado o un precio ya bajo el objetivo, sí.

## Resumen en voz

`PA_BRIEFING_VOZ=1` (apagado por defecto, solo en el PC con voz) manda además el resumen como nota de voz justo después del texto. La voz nunca retrasa el texto: tiene un tope de 20 s y, si falla, solo se pierde el audio.

## «Tus temas» curados con 👍/👎

Bajo el resumen, cada tema con noticias lleva «👍 Tema» y «👎 Tema». Un 👍 pone el tema por delante (siempre entra en el corte de 3 temas por resumen); dos 👎 lo dejan fuera hasta que le des un 👍 o digas «sígueme el tema de X». Los votos viven en `temas.json` (saldo por tema, de −3 a 3, guardado por una clave corta, no por el nombre). Solo el dueño en el chat privado: el botón equivale a `/noticias mas|menos <clave>`.
