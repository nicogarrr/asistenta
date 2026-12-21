# Túnel de viento local de Asistenta

Una sola pasada de bancos sintéticos para comparar dos cambios sin gastar
cuota de modelos ni usar datos personales. Desde un checkout de confianza, con
Node 24+ y las dependencias del proyecto **ya instaladas**:

```sh
node scripts/tunel-viento.mjs > tunel.json
node scripts/tunel-viento.mjs --solo=turno,memoria,voz > tres-bancos.json
```

No ejecuta npm, no instala nada y no arranca el daemon. Cada banco corre en un
proceso aparte, secuencialmente, con HOME, estado y temporales aislados; no
hereda claves, variables del puente, proxies ni `NODE_OPTIONS`. Stardive
requiere además Python 3.10+ y usa únicamente el puente **mock** en
`127.0.0.1`, puerto efímero. No controla el iPhone o Android, no conecta
con servicios externos y no pide acceso al micrófono. No es un sandbox para
código ajeno: solo ejecuta los cinco ficheros auditados de este checkout.

| Banco | Qué mide | Unidades y límite |
| --- | --- | --- |
| `turno` | Aciertos en enrutamiento, escalado y afirmaciones sin verificar | Recuentos; no mide la latencia de un modelo |
| `proactividad` | Reloj local, rutina aprendida, silencio y siguiente ventana | Mediana y p90 en ms; el banco no recoge p95 |
| `memoria` | Recuperación de notas sintéticas, con y sin temas | n y p50/p95 en ms para los cuatro escenarios |
| `voz` | Interrumpir, decidir, aprobar, gesto falso, verificación y primera frase simulada | p50/p95 en ms; reloj PCM simulado y pared local separados; no mide STT, micrófono ni altavoces reales |
| `stardive` | RPC loopback, ciclo leer/gesto/verificar y respuesta perdida | n y p50/p95 en ms, más los resultados de idempotencia; no mide red doméstica ni teléfono |

## Qué se puede comparar

- `sha` identifica HEAD si hay Git; `cambios_rastreados` indica si hay
  cambios en archivos rastreados. Si el código se extrajo sin `.git`, puedes
  indicar `--sha=<40 caracteres hexadecimales>`: la salida lo marca
  **declarado**, no verificado. Sin SHA conocido el valor es `null`.
- `semilla: null` significa que los bancos usan casos fijos, no una semilla
  inventada. Los nombres temporales y tokens mock aleatorios no son el corpus.
- `metricas` conserva los resultados nativos de cada banco; no rellena un p95
  que el banco no calcula. `duracion_ms` es la duración del subproceso y sí incluye
  el arranque: no la confundas con sus percentiles internos.
- Compara dos pasadas con la misma máquina, Node, Python cuando aplica y
  selección de bancos. Repite ante un cambio pequeño de tiempos. Estos son
  regresiones y medidas de código, no una prueba para comparar asistentes
  comerciales ni una tasa de éxito de acciones reales.

## Lectura de la salida

Cada banco figura como `ok`, `fallo` o `no-ejecutado`, y solo hay estado
global `ok` si pasaron todos. Una selección explícita (“solo voz”) puede
salir 0 con estado global **parcial**, porque aprobó lo pedido y no la batería
entera. Si falta alguna dependencia solicitada, el informe la marca como no
ejecutada. El resto sigue siendo útil.

| Código | Significado |
| --- | --- |
| 0 | Pasaron todos los bancos pedidos |
| 1 | Falló un banco ejecutado, incluido timeout o métricas incompletas |
| 2 | Argumentos inválidos o no se pudo preparar el entorno |
| 3 | No falló ninguno ejecutado, pero faltó ejecutar un banco pedido |

Para ver el diagnóstico original de un banco fallido, usa el comando y la
ruta indicados en su fichero de `qa/`. El runner no copia su stderr o trazas al
informe JSON. La [puerta local](puerta-local.md) y el
[benchmark del agente](benchmark-agente.md) mantienen sus ámbitos originales:
el túnel no sustituye los tests completos.

Para computer use, consulta el [informe hermano por evidencia](cua-evidence.md).
No mezcla medidas de simulación, fixture controlada y Windows nativo ni cambia
este JSON.
