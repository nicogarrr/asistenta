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
| `PA_GERARAI_RESUMEN` | apagado | `1` lee el resumen de GerarAI; `mock` muestra datos de ejemplo |
| `PA_GERARAI_URL` | vacío | URL base de tu GerarAI (https) para el puente de solo lectura |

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

## GerarAI (fase 1: contrato + mock)

Apagado por defecto. Con `PA_GERARAI_RESUMEN=1` el resumen añade al final una sección **GerarAI** con tus tesis con novedad o alertas de GerarAI (tu Research OS), como mucho 5. Una tesis con novedad o una alerta bastan para que el resumen se envíe ese día. Es solo lectura: Asistenta no escribe nada en GerarAI ni reenvía su contenido a terceros.

- **Configuración**: `PA_GERARAI_URL` con la URL base de tu GerarAI (https) y el secreto HMAC en el vault (`gerarai:resumen-secret`, 32+ caracteres, distinto del de `/link`); pasos en `docs/SETUP-INTEGRACIONES.md`, apartado 4.
- **Contrato (propuesto)**: `GET {base}/api/asistenta/resumen`, firmado con HMAC-SHA256 igual que `/link` (cabeceras `X-Asistenta-Timestamp` y `X-Asistenta-Signature`). Respuesta JSON `{ "version": 1, "items": [{ "title", "kind": "alerta" | "novedad", "note", "ticker", "url" }] }`. El código está en `src/alerts/gerarai-resumen.ts`.
- **Conector opcional**: el endpoint existe en GerarAI (#8440) tras su flag `ASISTENTA_LECTURA_ENABLED`, apagado por defecto; aquí hace falta además `PA_GERARAI_LECTURA_V2=1`. Sin activar los dos lados, o con GerarAI caído, la sección se omite sin romper el resumen (el resto sale igual). Guía: [gerarai-prueba-en-vivo.md](gerarai-prueba-en-vivo.md).
- **Modo `mock`**: `PA_GERARAI_RESUMEN=mock` muestra dos tesis de ejemplo para ver la sección sin GerarAI. Salen marcadas como `[demo]` en el texto: nunca son tesis reales.

## Briefings de tarde/noche, seguimiento y feed (`/briefings`, `/feed`)

Además del de la mañana hay proactividad programada configurable, apagada por
defecto salvo el seguimiento (`src/proactividad.ts`):

- `/briefings tarde 15:30` y `/briefings noche 21:00` encienden esas franjas
  (misma composición que el resumen de la mañana, una vez por día, con ventana
  de recuperación de 3 h; pasada la ventana, ese día se salta).
  `/briefings manana 9:00` mueve la hora del de la mañana y
  `/briefings manana off` lo apaga aunque `PA_BRIEFING=1` siga puesto.
- Seguimiento tras conversación: si quedó un hilo abierto explícito («luego lo
  vemos», «queda pendiente», una pregunta de decisión sin responder), Asistenta
  pregunta una vez pasadas 24 h (`/briefings seguimiento 12h|off`). Si el dueño
  vuelve a escribir antes, se cancela.
- `/feed` es un feed personal con prompt editable (`/feed prompt …`): ordena
  temas, metas bloqueadas, seguimientos, tareas atrasadas y precios alcanzados
  según ese prompt y da hasta 5 ideas accionables; «Haz la N» (o `/feed haz N`)
  convierte una idea en tarea de hoy. `/briefings feed 18:00 on` lo manda solo
  a esa hora.

Todo lo que sale sin pedirlo pasa por un árbitro de avisos: respeta las horas
de silencio del dueño (en silencio espera dentro de su ventana, no se pierde ni
se acumula), el ritmo de `/avisos` (presupuesto y separación entre avisos) y
no repite la misma franja/edición/seguimiento dos veces.
