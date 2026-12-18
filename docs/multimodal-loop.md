# Sesión multimodal única (loop + voz + móvil)

Un solo motor de control continuo (`LoopEngine`, el loop tipo Skydive de
`docs/loop-skydive.md`) para todas las superficies. No hay un motor por
canal: `src/screen/multimodal.ts` unifica entrada, guardas, latencia y
dashboard sobre ese motor.

## Entradas (mismo `LoopSpeech`, misma cola de frames)

- **Voz**: parciales de Soniox (`pa loop`), mensajes `parcial`/`final`/`texto`
  del protocolo voz-live (`VozLiveALoop`: seq que no avanza se ignora, turno
  nuevo reinicia, `final` cierra la frase) y órdenes escritas del daemon
  (`ordenDaemonALoop`). El parcial prepara; solo el final manda.
- **Pantalla PC**: frames de `WindowsScreen` con el foco capturado junto a
  cada frame.
- **Pantalla móvil continua**: `frameDesdePuente` convierte la captura PNG
  del PuenteMovil Stardive en frame del loop (misma caducidad por secuencia
  que en PC) y `executorMovil` traduce comandos a gestos del puente.

## Guardas

- **Foco/ventana/UAC** (`src/screen/foco.ts`, sonda
  `WindowsScreen.focoActual()`): si la ventana en primer plano ya no es la
  del frame que vio el modelo, clic/scroll/tecla/tecleo se descartan
  (`descartado-foco`); sin foco probado, igual (fail-closed). Si el primer
  plano es el escritorio seguro (UAC `consent.exe`, bloqueo
  `LogonUI.exe`/`LockApp.exe`), no se toca nada, ni mover: aprobar un UAC es
  del dueño, nunca del loop. La Gate de lo irreversible sigue además.
- **Móvil**: cada gesto mutante exige confirmación (política de
  `movil_control`, sin «Siempre»); sin confirmador no corre. Sin espacio de
  coordenadas del dispositivo conocido (puntos iPhone / píxeles Android) no
  se toca: la captura puede venir a otra escala.

## Latencia instrumentada

Por etapa y fuente (`pc`/`iphone`/`android`) sobre el mismo `LatencyStats`
del daemon: `captura`, `modelo-primer-comando`, `ejecucion` e
`instruccion-accion`, con mediana y p95. Etapa sin muestras = sin dato, no
un cero. `pa loop` imprime el dashboard de su sesión al parar.

## Skills S5

`sugerirSkillsMultimodal` sugiere skill para la orden en curso con el ranking
híbrido léxico+coseno de `memory/semantic.ts` (el mismo de
`tools/skills.ts`), con caída a léxico si el embedder falla y abstención si
nada encaja. Solo sugiere nombres; el contenido lo carga el camino de
siempre, nunca la pantalla.

## Dashboard evals/latencias/failover

`GET /api/multimodal` (panel, solo lectura; 503 si el daemon no lo provee)
devuelve nota de evals si este proceso la tiene (si no, `null` dicho en el
propio dashboard, sin inventar), latencias del loop medidas en este proceso
y foto del circuit breaker de failover (`ModelCircuitBreaker.snapshot()`:
modelo, clase de fallo, fallos y enfriamiento restante).

## Límites honestos

- Sin probar en el Windows ni en el iPhone/Android reales de Nico en esta
  ronda: tests con puente/modelo/ejecutor/sonda simulados. La latencia
  instrucción→clic real y la sonda de foco en su PC siguen pendientes de
  medir; el servidor WebSocket de voz-live sigue sin existir (esto consume
  su protocolo, no lo sustituye).
- Las latencias son por proceso: un `pa loop` en otra terminal no se ve en
  el dashboard del daemon.
- Todo sigue detrás de las llaves de siempre: `PA_LOOP=1` para el loop y
  doble llave del PuenteMovil. Nada se enciende solo.
