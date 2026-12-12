# Fiabilidad: feed, ideas, onboarding, dispositivos y salud

`pa fiabilidad` reúne la superficie local de cinco piezas (código en
`src/fiabilidad/`, tests en `test/fiabilidad.test.ts`). Nada de esto manda
mensajes ni toca la red por su cuenta: decide, enseña y persiste estado en
`<estado>/fiabilidad.json` (escritura atómica).

## Feed personal e ideas accionables (`PA_FEED=1`)

Novedades de tus temas a horas fijas (8:00 y 20:00, silencio 23:00–07:00),
sin repetir lo ya entregado y sin duplicados (misma URL con rastreadores
cuenta una vez). El daemon deja los elementos en `<estado>/feed.json`;
`pa fiabilidad feed` selecciona por prioridad y recencia, marca lo
entregado como visto y enseña al final las **ideas accionables**: los
elementos que traen una acción concreta («dime el número y lo hago»). Una
novedad sin acción no se disfraza de idea. `pa fiabilidad feed toca` dice
si toca entregar y cuándo es la próxima.

## Onboarding guiado

`pa fiabilidad onboarding` enseña los primeros pasos en orden, uno cada
vez, con el porqué en llano. Modelo, Telegram y presentarte son lo básico
y no se saltan; recordatorio, feed, dispositivos y copias son opcionales
(`onboarding saltar <paso>`). Se reanuda donde se dejó.

## Dispositivos (`PA_DISPOSITIVOS=1`, apagado por defecto)

Emparejar un dispositivo nuevo con código de un solo uso:
`pa fiabilidad dispositivos codigo móvil` genera un código que caduca a
los 10 minutos; en disco solo vive su SHA-256, canjearlo lo consume y
cinco intentos fallidos lo queman. `dispositivos lista` y
`dispositivos revocar <id>` completan el ciclo. Es un interruptor de
seguridad: solo el valor exacto `1` lo enciende.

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

- El feed selecciona y entrega; recoger novedades de cada fuente sigue
  siendo trabajo del daemon (noticias, vigilancias, correo).
- El emparejamiento registra dispositivos y revoca; darles acceso a una
  superficie concreta (panel, API) es el paso siguiente, no este.
- Las copias cifradas van en su propio frente; aquí el onboarding solo
  exige configurarlas y probar una restauración.
