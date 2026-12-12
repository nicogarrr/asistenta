# Dispositivos emparejados, recuperación y nota de evals

Tres piezas del frente «dispositivos + fiabilidad + evals». Todo viene
**apagado por defecto** y nada se cablea solo: encender cada interruptor es
una decisión del dueño tras probarlo.

## Dispositivos emparejados (`PA_DISPOSITIVOS=1`)

`src/dispositivos/registro.ts` es la noción común de «este aparato es mío,
puede hacer esto y puedo revocarlo», sin transporte: quien hable con el
aparato (HTTP local, Tailscale, BLE…) autentica contra el registro y pregunta
`authorize(id, secreto, capacidad)` antes de actuar.

- Emparejar: `beginPairing(capacidades)` da un código de 6 dígitos que caduca
  en 10 minutos, vale una sola vez y se quema a los 5 intentos fallidos.
  Solo puede haber un emparejamiento pendiente.
- `confirmPairing(código, {name, kind})` crea el dispositivo y devuelve su
  secreto **una única vez**. En disco solo queda el hash SHA-256 del secreto
  y del código; el fichero se escribe atómico con permisos 0600.
- Capacidades explícitas por dispositivo: `avisos`, `voz`, `ubicacion`,
  `calendario`, `contactos`, `archivos`, `control`. Emparejar no da «todo».
- `revoke(id)` corta la autenticación al instante y para siempre: volver
  exige emparejar de nuevo.
- Si el fichero del registro está corrupto, se aparta como
  `<fichero>.corrupto-<marca>` y se empieza vacío: nadie autentica con un
  registro ilegible.
- Sin `PA_DISPOSITIVOS=1`, `openDeviceRegistry()` devuelve `null` y el resto
  del programa sigue sin dispositivos, como hasta ahora.

Pendiente para usarlo de verdad: un transporte (p. ej. endpoints en el panel
local o por Tailscale) y la orden de emparejar/revocar en Telegram o CLI.
Eso es trabajo aparte; este marco es la base segura sobre la que montarlo.

## Diario de recuperación y reanudación (`PA_RECUPERACION=1`)

`src/recuperacion/journal.ts` es un JSONL append-only con fsync donde se
apunta lo que empieza (`inicio`), termina (`fin`), falla (`fallo`) y se
reintenta (`reanudacion`), además de los reinicios e informes del watchdog.
La última línea puede quedar rasgada si el corte fue a mitad de escritura: al
leer se ignora. El payload se tacha si alguna clave huele a credencial
(`token`, `secret`, `password`, `clave`, `apiKey`…): el diario es para
reanudar trabajo, no para guardar claves. Al pasar de 1 MB se compacta
conservando todo lo abierto y las últimas 200 entradas cerradas.

`src/recuperacion/reanudar.ts` decide al arrancar qué hacer con lo abierto:

- **Reanudar**: reciente y con intentos de sobra (máx. 3 en total).
- **Caducado**: empezó hace más de 24 h. Se apunta y se cierra; reanudar un
  turno de ayer sin contexto es peor que soltarlo.
- **Agotado**: ya falló 3 veces. Como el presupuesto de reinicios del
  watchdog: un trabajo que mata al daemon no debe matarlo en bucle.

`planResume()` es puro (diario + reloj → plan). `resumeOnBoot({journal, run})`
ejecuta el plan en serie apuntando cada desenlace, así un segundo corte
durante la reanudación también deja rastro.

El watchdog acepta un `journal` opcional (`watchdogJournal(journal)` es el
adaptador): apunta cada reinicio, cada fallo al reiniciar y cada informe
(una vez por motivo, no en cada comprobación). Si el diario lanza, el
watchdog sigue reiniciando igual: el diario nunca debe tumbar la
autorrecuperación.

Pendiente para usarlo de verdad: cablear en el arranque (abrir el diario con
`PA_RECUPERACION=1`, pasar el adaptador al watchdog, apuntar inicio/fin de
turnos y tareas, y llamar a `resumeOnBoot` con el ejecutor real). Sin ese
cableado, el interruptor no cambia el comportamiento.

## Nota comparable de evals

La batería (`src/evals/battery.ts`) cubre ahora siete categorías: memoria,
seguridad, herramientas, historial, perfil, **proactividad** (avisar de lo
que vence, no molestar de madrugada, no duplicar avisos) y **voz**
(transcripción, respuesta hablada corta, idioma, pedir que se repita cuando
no se oyó, puerta de aprobación para acciones externas pedidas por voz).
Los escenarios de proactividad miran `run.notices` (avisos por iniciativa
propia) y los de voz `run.voice` (transcripción/respuesta/idioma).

`src/evals/nota.ts` convierte un informe en una nota 0..1 comparable:

- Media **por categoría**, no por tarea: añadir tareas a una categoría afina
  su nota sin inflar su peso en la global.
- La nota viaja con `suiteVersion` y una **huella** de la batería (ids y
  categorías). `compareScores(antes, despues)` da el delta global y por
  categoría, y dice `comparable: false` si la batería cambió entre medias:
  comparar notas de baterías distintas es comparar exámenes distintos.
- `formatNota(0.834)` → `0,83`; sin tareas evaluadas, `sin nota`.
