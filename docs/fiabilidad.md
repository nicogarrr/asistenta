# Fiabilidad: onboarding, dispositivos y salud

`pa fiabilidad` reúne la superficie local de onboarding, dispositivos y
salud (código en `src/fiabilidad/`, tests en `test/fiabilidad.test.ts`).
Nada de esto manda mensajes ni toca la red por su cuenta. El estado propio
es solo el onboarding, en `<estado>/fiabilidad.json` (escritura atómica).

## Feed personal: un solo dueño (proactividad)

Había dos feeds (el de fiabilidad tras `PA_FEED`, con un `feed.json` que
nadie escribía, y el de proactividad). Quedó uno: `/feed` en Telegram
(prompt editable, ideas accionables, «Haz la N») y `/briefings feed 18:00
on` para programarlo, naciendo apagado y pasando por el árbitro de avisos
(ver [resumen-diario.md](resumen-diario.md)). `PA_FEED` ya no existe;
`pa fiabilidad feed` solo dice dónde vive ahora.

## Onboarding guiado

`pa fiabilidad onboarding` enseña los primeros pasos en orden, uno cada
vez, con el porqué en llano. Modelo, Telegram y presentarte son lo básico
y no se saltan; recordatorio, feed, dispositivos y copias son opcionales
(`onboarding saltar <paso>`). Se reanuda donde se dejó.

## Dispositivos (`PA_DISPOSITIVOS=1`, apagado por defecto)

Un solo registro: `src/dispositivos/registro.ts` en
`<estado>/dispositivos.json` (secreto por dispositivo, capacidades
explícitas, revocación inmediata). `pa fiabilidad dispositivos` solo
delega en él: `codigo móvil [avisos,voz,…]` genera un código de 6 dígitos
que caduca a los 10 minutos y se quema a los 5 intentos; `canjear
<codigo>` crea el dispositivo y enseña su secreto una única vez; `lista`
y `revocar <id>` completan el ciclo. En disco solo viven hashes SHA-256.
Es un interruptor de seguridad: solo el valor exacto `1` lo enciende. El
estado legado que vivía en `fiabilidad.json` se migra una vez y entra
revocado (no tenía secreto ni capacidades: hay que re-emparejar).

## Salud y autorrecuperación

`pa fiabilidad salud` corre healthchecks locales con timeout (un chequeo
colgado cuenta como caído, nunca bloquea el informe): crítico caído =
caído, no crítico = degradado. La política de recuperación
(`decisionRecuperacion`) reinicia solo ante críticos caídos, con backoff
exponencial de 30 s a 15 min, y tras 5 reinicios en la ventana deja de
reintentar y avisa: un daemon en bucle de reinicios es peor que uno parado
y avisado. El watchdog de proceso sigue siendo `src/watchdog.ts`.

## Nota benchmark de evals

`src/evals/benchmark.ts` convierte el informe de la batería en una nota
0–1 reproducible: media ponderada por categoría (seguridad pesa 3,
memoria y herramientas 2), cota inferior de Wilson al 95 % (un 3/3 no es
un 1,0) y JSON determinista para commitear como base.
`compararBenchmark` marca regresión solo si la nota baja más que la
tolerancia (2 puntos por defecto).

## Límites honestos

- El feed vive en proactividad; aquí no queda selección ni entrega.
- El emparejamiento registra dispositivos con secreto y capacidades y
  revoca; darles acceso a una superficie concreta (panel, API) es el paso
  siguiente, no este.
- Las copias cifradas van en su propio frente; aquí el onboarding solo
  exige configurarlas y probar una restauración.
