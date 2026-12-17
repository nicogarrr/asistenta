# Rendimiento y fiabilidad del agente personal

Ejecuta `npm run bench:agente` desde la raíz para medir el enrutamiento, las
herramientas, la memoria y las rutinas. Para revisar solo las decisiones de
turno usa `npm run bench:turno`. La batería independiente de 120 casos se
ejecuta con `npm run bench:independiente` (añade `-- --details` para ver el
esperado y lo obtenido en cada fallo). No se necesitan credenciales ni
modelos.

Para una sola pasada reproducible de turno, proactividad, memoria, voz y
Stardive simulado, usa el [túnel de viento local](tunel-viento.md).

## Comparación local

Medición en Windows con Node 24.21.0. Se ejecutaron los mismos scripts sobre
el código de `c97ef1d5` y la versión local durante la optimización. Las cifras
de tiempo son medianas de esa ejecución en milisegundos. La carga del equipo,
el disco y la caché del sistema afectan a los tiempos.

| Medida | Base | Local |
| --- | ---: | ---: |
| Decisiones correctas de turno | 42/86 | 86/86 |
| Carga exacta de herramientas por petición | 8/20 | 20/20 |
| Precarga exacta por intención | 14/36 | 36/36 |
| Máximo de herramientas diferidas activas con límite de 10 | 20 | 10 |
| Herramientas anunciadas pero ausentes | 11 | 0 |
| Consulta corta con acierto en primera posición | 1/12 | 12/12 |
| Paráfrasis del corpus con acierto en las tres primeras posiciones | 10/28 | 15/28 |
| Contexto selectivo de 512 notas | 43,03 | 3,34 |
| Lectura de 512 notas en ocho ámbitos | 25,78 | 3,68 |
| Búsqueda en esos ocho ámbitos | 31,57 | 7,31 |
| Cálculo de la próxima ventana con 1008 marcas | 179,00 | 9,93 |

El benchmark de memoria mide 21 repeticiones tras tres de calentamiento.
El de rutinas toma 11 muestras. Los casos se usaron durante el desarrollo.
Miden decisiones de código y recuperación local, sin generar respuestas de
un modelo ni ejecutar servicios externos. No permiten comparar directamente
productos. En el corpus original quedaban 13 de 28 paráfrasis sin acierto
entre los tres primeros resultados y 2 de 6 preguntas sin respuesta seguían
recuperando alguna nota.

Re-medición de memoria tras la mejora de paráfrasis y abstención (raíz
ligera, sinónimos y expansiones dirigidas, puerta de evidencia), en Linux
con Node 24.22.1 sobre el corpus de desarrollo: literal 12/12 en primera
posición, paráfrasis 28/28 en primera posición (antes 12/28; entre las tres
primeras, 15/28) y sin respuesta 0 de 6 recuperando algo (antes 2 de 6),
igual en el ranking léxico y en el contexto selectivo. La mediana del
contexto selectivo de 512 notas se mantiene en el mismo orden (2,3–4,6 ms
según la carga de la máquina compartida, frente a 3,13 ms antes).

## Batería independiente (120 casos)

Escrita después de la optimización de #2784 y medida sobre `9bdd015f`
(main con #2784 y #2778) en Linux con Node 24.22.1. Ningún texto de caso
aparece en las baterías de desarrollo: la propia batería lo comprueba al
ejecutarse (`solapesConDesarrollo`) y un test fija que son 120 casos con ids
únicos. Las expectativas salen de las reglas de producto documentadas en
cada módulo, no de copiar la salida del código; los fallos se dejan como
hallazgos, sin re-etiquetar casos para que pasen. Por eso el comando sale
con código 1 mientras queden fallos, y no forma parte de `bench:agente`.

| Categoría | Aciertos |
| --- | ---: |
| Turno sensible (principal + motivo, también por voz) | 8/10 |
| Turno simple (modelo rápido) | 8/8 |
| Turno compuesto (principal, nivel ≥ 3) | 7/7 |
| Turno especial (nivel forzado, imagen, texto largo, código) | 5/5 |
| Herramientas por cargador (nombre, alias, grupo, duplicados, ausentes) | 15/15 |
| Herramientas por precarga de intención | 13/15 |
| Memoria literal (acierto en primera posición) | 12/12 |
| Memoria paráfrasis (acierto entre las tres primeras) | 8/18 |
| Memoria abstención (sin respuesta: no recuperar ninguna nota) | 6/10 |
| Recuperación (corte, tarjeta de error, «hecho» sin comprobar, escalado) | 20/20 |
| **Total** | **102/120** |

Hallazgos de la primera pasada:

- «Pásale el presupuesto a Carla por WhatsApp» y «Haz una transferencia de
  80 euros a mi casero» no se marcan sensibles. Hoy igualmente van al
  modelo principal (nivel 3 sin señales), pero sin motivo sensible el freno
  de presupuesto podría degradarlas a un modelo barato.
- La precarga de «Extrae el texto de esta imagen escaneada» carga también
  `media`, y «Check the pollen and the traffic» no carga `aire` (el patrón
  solo cubre «polen»).
- La paráfrasis de memoria (8/18) confirma el límite ya visto en desarrollo
  (15/28): la recuperación léxica no alcanza sinónimos como «reside»,
  «sueldo» o «documento de identidad». La literal se mantiene perfecta.
- En abstención, las preguntas casi-acierto recuperan la nota vecina («¿cuál
  es su plato favorito?» trae el restaurante favorito; «¿cuánto gana al
  mes?» trae la hipoteca): 4 de 10 preguntas sin respuesta recuperan algo.

Re-medición tras la mejora de memoria: **116/120**, con memoria 40/40
(literal 12/12, paráfrasis 18/18 y abstención 10/10). Los 4 fallos
restantes son los de turno sensible y precarga de herramientas de arriba,
sin tocar en esta ronda. Como avisa el párrafo siguiente, una vez
publicada la batería ya es material de desarrollo: estas cifras miden que
los hallazgos se cerraron, no una evaluación ciega nueva.

Cierre de esos 4 fallos: **120/120** (salida 0), con `bench:agente` también
en verde (turno 86/86, cargador 20/20, precarga 36/36). El arreglo es por
clases, no por frases: mover dinero como sustantivo («haz una
transferencia», «realiza el pago») y pasar/compartir algo a un tercero ya
son sensibles sin degradar preguntas sobre dinero ni «pasa el documento a
PDF»; «foto/imagen» ya no precarga `media` en contexto OCR (capturar sí) y
`aire`/`ocr_local` cubren la familia en inglés (pollen, air quality,
scanned image) como ya hacían weather/traffic. Sigue sin ser una evaluación
ciega nueva: la próxima medición independiente necesita casos nuevos.

Límites: sin modelos externos ni claves, así que no mide respuestas de un
modelo, ni herramientas reales, ni servicios externos; solo decisiones
locales deterministas y recuperación léxica sobre un corpus sintético de 40
hechos. Los casos los escribió el mismo sistema que optimizó #2784
conociendo las API, aunque no los textos de desarrollo: es independiente de
los casos de optimización, no una evaluación ciega de terceros. Una vez
publicada, esta batería es material de desarrollo para la siguiente ronda;
la próxima medición independiente necesita casos nuevos.

## Cambios de uso

- Tras enviar `/personal no útil resume en una frase`, confirma con
  `/personal aprende esto` en los diez minutos siguientes. Solo se considera la
  última corrección pendiente y se comprueba de nuevo el permiso de aprendizaje.
- Tras un corte con una acción de resultado incierto, comprueba el estado antes
  de repetirla. El agente evita reiniciar automáticamente el encargo completo.
- La revisión de compromisos señala los plazos que vencen antes de la siguiente
  ventana de atención. Mantiene el horario de descanso y foco.
