# Equipo de build (EXPLORER → PLANNER → IMPLEMENTER)

Modo multi-agente para builds grandes de código que tocan varios archivos
(ROADMAP.md, «Multi-agente», patrón Hermes). Apagado por defecto: se enciende
con `PA_EQUIPO=1`.

## Qué hace

Una sola llamada a la herramienta `equipo` con el objetivo del build:

1. **EXPLORER** lee el proyecto (solo lectura) y devuelve hechos: archivos,
   funciones, convenciones y lo que no pudo comprobar.
2. **PLANNER** recibe el objetivo y esos hechos, y devuelve un plan numerado
   (máximo 6 pasos).
3. **IMPLEMENTER** propone el cambio de cada paso como bloques por archivo
   (`Archivo: ruta` + bloque de código con el contenido completo).
4. **REVISIÓN CRUZADA**: un subagente distinto (rol planner, solo lectura)
   contrasta las propuestas con el plan y los hechos. Si encajan responde
   «OK»; si no, sus notas van a UNA ronda acotada de re-propuesta de los pasos
   afectados (`maxReparaciones`, por defecto 1; 0 apaga la revisión). No hay
   segunda revisión: el bucle está cerrado por construcción.

El resultado llega al hilo principal como **plan + propuestas, sin aplicar**.
El equipo **no escribe ni ejecuta nada**: aplicar es cosa del agente principal,
que enseña el plan si procede y escribe cada archivo con su `write` de
siempre, pasando por la puerta de permisos habitual.

## Qué NO es

- No es un segundo agente con permisos. Es una orquestación sobre la
  herramienta `delegate` ya existente: mismo pool de subagentes, mismos
  límites (profundidad, concurrencia 2, timeout de 5 min por fase), mismas
  herramientas de solo lectura.
- No sirve para cambios de un archivo (usa las herramientas normales) ni para
  nada que no sea código.
- No recuerda nada entre builds: cada llamada empieza de cero. Si el proceso
  cae a mitad, el build se repite entero (los subagentes son de solo lectura:
  repetir no duplica efectos).

## Defensas

- Las rutas propuestas se validan (`validarRutaPropuesta`): solo relativas al
  proyecto, sin `..`, sin absolutas, sin `~`, y nunca secretos (`.env`,
  vault, credenciales, claves). Una propuesta con ruta mala se descarta
  contada, nunca se «corrige».
- El texto de cada fase entra recortado en la siguiente (6 KB de contexto,
  60 KB por archivo propuesto, 12 archivos, 6 pasos): un hijo verboso no
  infla el build.
- Las pistas del usuario («usa vitest», «no toques cli.ts») llegan a las
  cuatro fases —explorer, planner, implementer y revisión— recortadas como
  el objetivo:
  ninguna fase trabaja sin ellas.
- Cada fase consume presupuesto del run como una llamada suelta y pasa por la
  guarda de bucle; `/stop` corta el build al momento.
- La revisión ve como mucho 4 KB por archivo y sus notas entran recortadas en
  la re-propuesta: tampoco puede inflar el build ni encadenar rondas.
- La herramienta es diferida (grupo `dev`): no pesa en el contexto por turno
  hasta que el mensaje la pide.
- Un build en marcha sobrevive a un reinicio: el diario (`equipo-builds.json`
  bajo el dir de estado, 0600, escritura atómica, máximo 5 builds, entradas
  de 24 h) guarda cada fase completada CON sus métricas y la misma petición
  (mismo objetivo, pistas y chat) retoma por la primera fase sin hacer, con los
  tiempos de lo ya hecho. Un build terminado sale del diario; uno cortado
  por `/stop` queda para retomarlo. El diario nunca lanza: no puede tumbar
  ni el build ni el daemon.
- Cada llamada a subagente queda cronometrada (`performance.now`) y el
  resultado enseña los tiempos reales por fase, también si el build falla a
  mitad («Tiempos medidos hasta el fallo»).
- La re-propuesta tras la revisión es selectiva: solo se re-hacen los pasos
  cuyos archivos nombran las notas; si ninguno casa, se re-proponen todos y
  se confiesa (anclado por test contra el mutante del mapeo roto).

## Medidas (scripts/equipo-bench.ts, corpus sintético)

Runner: `npx vitest run test/equipo-bench.test.ts`. Valores de referencia
(10 dic 2026, Node 24): prompt PLANNER con exploración de 100 KB = 6,3 KB
(tope aplicado; con pistas de 1 MB queda en 8.355 chars, tope de pistas
aplicado); parseo de 720 KB de texto hijo ≈ 0,1 ms; orquestación de 6
pasos ≈ 0,3 ms; texto al hilo principal 124,8 KB (flujo manual) → 25,4 KB
(equipo) ≈ −80 %; schema de la tool cargada = 1,0 KB. Reanudación medida en
llamadas a subagente: build completo de 6 pasos = 9 (explorer + planner +
6 implementer + revisión); retomado tras caída con 3 de 6 pasos hechos = 4
(3 implementer + revisión); con la revisión ya hecha = 0; objetivo vacío =
0 (confiesa el error sin gastar llamadas). Diario: un estado saturado ocupa
733,8 KB y el peor caso (5 builds saturados) 3.669,1 KB; un build de 6 pasos
guarda 8 veces (explorer + planner + cada paso) y escribe 92,4 KB en total.

## Activación

```sh
# .env
PA_EQUIPO=1
```

Tras activarla, pide el build en lenguaje normal («refactoriza X en varios
archivos», «migra Y»): el patrón de carga diferida ofrece `equipo` al modelo,
y el resultado siempre dice qué se propuso, qué quedó fuera y qué falló, sin
dar nada por aplicado.
