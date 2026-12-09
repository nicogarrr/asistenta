# Decisión: módulos sin cablear (19)

Nota de decisión propuesta, no un cambio de código. Nada de lo aquí escrito
cablea ni borra ningún módulo: solo recoge qué es cada grupo, por qué sigue sin
cablear y qué se propone hacer con él. La decisión final es de Nico.

## Origen

`test/orphan-modules.test.ts` comprueba que todo módulo de `src/` es alcanzable
por imports desde el binario `pa` (`src/cli.ts` / `src/pa.ts`) o figura en
`KNOWN_UNWIRED` con su motivo. Hoy hay **19 módulos** en esa lista. El propio
test impone que la lista solo encoge: al cablear o borrar un módulo hay que
quitar su entrada, y si una entrada sobra (módulo borrado o ya cableado) el test
falla. Cualquier decisión de esta nota que se ejecute debe ir acompañada de ese
ajuste en el test.

Regla de fondo: «sin cablear» no significa «roto» ni «basura». Varios grupos
están sin cablear a propósito (herramientas de evals, rescates manuales,
carriles en construcción). Borrar por borrar perdería trabajo terminado y
testeado.

## Los 19 módulos

### 1. Señuelo — 6 módulos (`src/senuelo/*`)

| Módulo | Motivo en el test |
|---|---|
| `src/senuelo/index.ts` | Señuelo fase 2, pieza 1: el núcleo aislado; el daemon lo arranca con `PA_SENUELO=1` en la pieza de aviso |
| `src/senuelo/rutas.ts` | Señuelo fase 2, pieza 2: rutas falsas; cuelga de `index.ts`, sin cablear |
| `src/senuelo/tarpit.ts` | Señuelo fase 2, pieza 2: topes del tarpit; cuelga de `index.ts`, sin cablear |
| `src/senuelo/canarios.ts` | Señuelo fase 2, pieza 3: canarios; cuelga de `index.ts`, sin cablear |
| `src/senuelo/aviso.ts` | Señuelo fase 2, pieza 4: aviso con interfaz inyectada; sin cablear al daemon |
| `src/senuelo/registro.ts` | Señuelo fase 2, pieza 4: registro en anillo; sin cablear al daemon |

**Qué es:** un listener propio y aislado que actúa de señuelo (fase 2). Por
construcción solo importa `node:http` y `node:crypto` (lo vigila
`test/senuelo-nucleo.test.ts`), no abre conexiones salientes, no lee disco,
entorno ni datos del dueño, da respuestas deterministas con tope de bytes, y
está apagado salvo `PA_SENUELO=1`, solo en loopback salvo LAN explícita. No
tiene guía de usuario en `docs/` ni mención en el README.

**Por qué sigue sin cablear:** es una pieza de seguridad en espera: el núcleo
está terminado y testeado, pero la fase 2 no se ha activado en el daemon.

**Propuesta: mantener como rescate / pieza en espera, sin borrar.** Es una
función de seguridad, no un experimento caducado: borrarla sin decisión
explícita perdería trabajo terminado. Decisión pendiente de Nico: o se cablea
cuando se active la fase 2 del señuelo, o se fija una fecha de borrado si se
decide no activarla nunca. Mientras tanto, que siga en `KNOWN_UNWIRED` con su
motivo.

### 2. Carril de ahorro — 5 módulos (`src/ahorro/*`)

| Módulo | Motivo en el test |
|---|---|
| `src/ahorro/detector.ts` | Pieza 1: detector puro de suscripciones; aún sin conectar al daemon, a propósito |
| `src/ahorro/registro.ts` | Pieza 2: registro SQLite; aún sin conectar al daemon, a propósito |
| `src/ahorro/escaner.ts` | Pieza 3: escáner de solo lectura; aún sin conectar al daemon, a propósito |
| `src/ahorro/propuesta.ts` | Pieza 4: redactor de propuestas; aún sin conectar al daemon, a propósito |
| `src/ahorro/extracto.ts` | Pieza B: parser de extractos CSV; aún sin conectar al daemon, a propósito |

**Qué es:** el carril de ahorro — detectar suscripciones recurrentes desde el
correo, proponer bajas con importe y motivo, y cazar reembolsos elegibles. El
diseño está en [docs/ahorro.md](ahorro.md) y el README lo confirma: las piezas
en solo lectura «no están conectadas al daemon todavía: nada se escanea ni se
propone hoy».

**Por qué sigue sin cablear:** a propósito, por fases. Es el único grupo en el
que el «aún sin conectar» es una decisión de diseño declarada, no un resto.

**Propuesta: cablear por fases cuando Nico lo pida, sin fecha de borrado.**
El orden natural es detector → escáner → propuesta, con la regla ya escrita en
el diseño: nunca cancelar sin su OK explícito. No borrar: el carril está
pedido por Nico y en construcción.

### 3. Evals — 3 módulos (`src/evals/*`)

| Módulo | Motivo en el test |
|---|---|
| `src/evals/battery.ts` | Solo evals (`scripts/run-evals.mjs`), no es del daemon |
| `src/evals/harness.ts` | Solo evals (`scripts/run-evals.mjs`), no es del daemon |
| `src/evals/live.ts` | Solo evals (`scripts/run-evals.mjs`), no es del daemon |

**Qué es:** la batería de evaluaciones y su arnés, que se ejecutan con
`scripts/run-evals.mjs`, fuera del daemon.

**Por qué sigue sin cablear:** no le corresponde estar cableado. Su «cableado»
es el script de evals, no el daemon. Es un falso positivo de la lista: el test
los necesita ahí solo para no marcarlos como huérfanos.

**Propuesta: mantener permanentemente.** No cablear al daemon y no borrar.
Si algún día se retiran las evals, borrar estos tres módulos con ellas (y sus
entradas en `KNOWN_UNWIRED`).

### 4. Batería de evolve — 2 módulos (`src/evolve/battery-*`)

| Módulo | Motivo en el test |
|---|---|
| `src/evolve/battery-case.ts` | Evaluador de la batería: lo carga `scripts/evolve-battery-case.mjs` en la copia que se mide |
| `src/evolve/battery-case-env.ts` | Lector del caso de la batería: `scripts/evolve-battery-case.mjs` lo carga antes que el asistente |

**Qué es:** el evaluador y el lector del caso de la batería del ciclo semanal
de auto-mejora (evolve), cargados por `scripts/evolve-battery-case.mjs` sobre
la copia de código que se mide. Su guía es
[docs/evolve-bateria.md](evolve-bateria.md).

**Por qué sigue sin cablear:** como las evals, no son del daemon: son
herramienta del ciclo de medida.

**Propuesta: mantener permanentemente.** No cablear al daemon y no borrar
mientras exista la batería de evolve.

### 5. Métricas de recall — 1 módulo

| Módulo | Motivo en el test |
|---|---|
| `src/memory/recall-metrics.ts` | Métricas de la batería de recall (#2459): solo la usa `test/recall-bench.test.ts`, no el daemon |

**Qué es:** métricas puras (no cargan el modelo) de la batería de recall de
memoria, alimentadas por la batería real en `test/recall-bench.test.ts`.

**Por qué sigue sin cablear:** es código de medida, no de producto: solo lo
usa el test de la batería.

**Propuesta: mantener mientras viva la batería de recall.** Si la batería se
retira, borrar este módulo con ella (y su entrada en `KNOWN_UNWIRED`).

### 6. Renfe — 1 módulo

| Módulo | Motivo en el test |
|---|---|
| `src/tools/renfe.ts` | Herramienta usada solo por las evals; falta decidir si se ofrece al agente |

**Qué es:** herramienta de solo lectura de horarios y precios de Renfe. Existe
porque el flujo genérico con el navegador fallaba en silencio (el modelo
rellenaba mal el autocompletado y contaba como buena una búsqueda que no
ocurrió); aquí el recorrido es determinista y cada paso se comprueba. No
inicia sesión ni compra nada: se queda en la lista de trenes. Hoy solo la usan
las evals (`src/evals/battery.ts`, `src/evals/live.ts`).

**Por qué sigue sin cablear:** falta la decisión, no el trabajo. El propio
test lo dice: «falta decidir si se ofrece al agente».

**Propuesta: decidir, no borrar.** Es el único módulo de los 19 cuya decisión
está explícitamente pendiente. Opciones: (a) ofrecerla al agente como
herramienta de solo lectura; (b) mantenerla solo para evals como referencia de
un flujo determinista. En ningún caso borrarla: cubre un fallo real del flujo
genérico. Decisión de Nico.

### 7. Diagnóstico de la tele — 1 módulo

| Módulo | Motivo en el test |
|---|---|
| `src/tv/diagnostics.ts` | Rescate telnet de la tele (#145), solo manual; no se toca la TV |

**Qué es:** rescate de solo lectura por telnet para la tele (issue #145). Sin
login, sin instalar nada, sin arrancar servicios ni entrada arbitraria de
shell.

**Por qué sigue sin cablear:** es un rescate manual, no una función del día a
día: no se toca la TV salvo para rescatarla.

**Propuesta: mantener como rescate manual, permanentemente.** No cablear al
daemon y no borrar. Su valor está precisamente en existir aparte para cuando
haga falta.

## Resumen de decisiones propuestas

| Grupo | Módulos | Propuesta |
|---|---|---|
| Señuelo (`src/senuelo/*`) | 6 | Mantener en espera; Nico decide cablear o fijar fecha de borrado |
| Ahorro (`src/ahorro/*`) | 5 | Cablear por fases cuando Nico lo pida; no borrar |
| Evals (`src/evals/*`) | 3 | Mantener permanentemente (su cableado es `scripts/run-evals.mjs`) |
| Batería de evolve (`src/evolve/battery-*`) | 2 | Mantener permanentemente mientras exista la batería |
| Recall (`src/memory/recall-metrics.ts`) | 1 | Mantener mientras viva la batería de recall |
| Renfe (`src/tools/renfe.ts`) | 1 | **Decisión pendiente de Nico**: ofrecer al agente o mantener solo-evals |
| Diagnóstico TV (`src/tv/diagnostics.ts`) | 1 | Mantener como rescate manual, permanentemente |

Ninguna propuesta de esta nota borra código. Si se ejecuta un borrado o un
cableado, hay que quitar la entrada correspondiente de `KNOWN_UNWIRED` en
`test/orphan-modules.test.ts` (el test lo exige) y actualizar esta nota.
