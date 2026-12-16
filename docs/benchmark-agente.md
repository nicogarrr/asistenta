# Rendimiento y fiabilidad del agente personal

Ejecuta `npm run bench:agente` desde la raíz para medir el enrutamiento, las
herramientas, la memoria y las rutinas. Para revisar solo las decisiones de
turno usa `npm run bench:turno`. No se necesitan credenciales ni modelos.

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
productos. En el corpus original quedan 13 de 28 paráfrasis sin acierto entre
los tres primeros resultados y 2 de 6 preguntas sin respuesta siguen
recuperando alguna nota.

## Cambios de uso

- Tras enviar `/personal no útil resume en una frase`, confirma con
  `/personal aprende esto` en los diez minutos siguientes. Solo se considera la
  última corrección pendiente y se comprueba de nuevo el permiso de aprendizaje.
- Tras un corte con una acción de resultado incierto, comprueba el estado antes
  de repetirla. El agente evita reiniciar automáticamente el encargo completo.
- La revisión de compromisos señala los plazos que vencen antes de la siguiente
  ventana de atención. Mantiene el horario de descanso y foco.
