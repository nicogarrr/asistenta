# Memoria: vigencia, atribución y coste de lectura

Una preferencia corregida mantiene su último **día local** válido si no se da
otro. Caduca al comenzar el día siguiente, también en el listado de reglas
aprendidas. Una nueva fecha explícita puede acortar o ampliar ese plazo.
Una fecha imposible, p. ej. `2032-02-30`, no cambia el dato existente.
No se reescriben archivos anteriores ni se adivina el plazo de una nota
que haya perdido la fecha antes de este cambio.

- `recall` no aporta notas caducadas, tampoco sin consulta. No amplía los
  ámbitos autorizados; los resultados de otras superficies siguen limitados
  y llevan su origen. Un id puede repetirse en dos ámbitos.
- `get`, `list`, `timeline` y `explicar` permiten consultar el histórico con
  el estado y el plazo visibles. `list` sigue requiriendo
  `include_superseded=true` para incluir también las sustituidas.
- El origen viaja con el resultado desde el ranking. Tras esperar, antes de
  entregar los aciertos, se comprueban ámbito, id, texto y vigencia en lote.
  Si una nota cambió durante la búsqueda se omite; una consulta nueva puede
  recuperar su sustituta. El modo sin consulta no espera ni relee cada id.

## Cómo reproducirlo

Con las dependencias del proyecto instaladas y Node 24:

```sh
npx vitest run --maxWorkers=1 test/memory-validity.test.ts
node --import tsx qa/bench-memoria-vigente.ts
```

Los dos archivos se pueden ejecutar también en una copia de `9a779710`
sin el parche. Solo usan datos sintéticos y directorios temporales. Los
dobles de embeddings comprueban qué pasa durante una espera, no la calidad
de un modelo. No hay llamadas de pago, Telegram, usuarios reales ni red.

**Calidad dirigida:** 28 escenarios definidos antes de cambiar el código y
ejecutados en los dos formatos de disco. En ambos, 15/28 antes y 28/28
después (30/56 y 56/56 ejecuciones). Cubren 5 decisiones por interlocutor y
ámbito, 4 paráfrasis y 4 abstenciones, 2 colisiones de id, 11 controles de
fecha/corrección/historial y 2 cambios mientras se espera. Son regresiones
de casos límite, no una estimación de acierto global ni una nueva prueba
ciega para futuras iteraciones.

**Tiempo local de la herramienta** con 128 notas, mismo número de aciertos
en ambas versiones. Node 24.24.0, Linux, tres pares antes/después alternados,
5 calentamientos y 60 consultas medidas por variante en cada ronda.
Mediana de los tres p50 y de los tres p95, en milisegundos:

| Formato | Consulta | p50 antes → después | p95 antes → después |
| --- | --- | ---: | ---: |
| Chat | 10 resultados | 1,211 → 0,848 | 2,269 → 1,478 |
| Chat | Sin texto, 128 resultados | 8,338 → 0,164 | 9,499 → 0,284 |
| Temas | 10 resultados | 3,224 → 0,993 | 7,239 → 1,524 |
| Temas | Sin texto, 128 resultados | 35,030 → 0,343 | 42,309 → 1,590 |

No se fijan umbrales de tiempo en CI: influyen el disco, la carga y el
calentamiento. La comparación no mide respuesta del modelo, voz o iPhone.

