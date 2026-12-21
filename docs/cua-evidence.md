# Computer use: informe por evidencia (v1)

Informe **hermano** del [túnel de viento](tunel-viento.md). No cambia los
bancos existentes ni el programa de uso del ordenador. Desde un checkout
limpio con Node 24+ y sus dependencias ya disponibles:

```sh
node scripts/cua-evidence.mjs > /tmp/cua-evidence.json
node scripts/cua-evidence.mjs --controlled-fixture > /tmp/cua-evidence-fixture.json
node scripts/tunel-viento.mjs --solo=turno > /tmp/tunel-turno.json
```

El informe v1 identifica el SHA de Git, sistema/build, Node y arquitectura.
Cada variante declara `model_mode`, `input_driver`, `oracle`, caché, DPI y
resolución (null sin medición). Calcula éxitos de intentadas y cobertura con
cuatro casos previstos por grupo. No suma grupos ni mezcla medidas de casos.
`p50_ms`/`p95_ms` se emiten solo con 20 o más medidas válidas de la misma
variante caliente; con menos se da n/mediana. Los skips no son intentos ni
ceros. El exit code es 1 si hay fallo/timeout, 2 para informe inválido, 3
si falta cobertura y 0 solo si todo lo declarado pasó.

- `simulation`: lote real de la herramienta `computer`, backend y entrada
  creadores de un estado sintético. Mide primera escritura simulada (solo
  `mock_first_action_ms`) y dos cancelaciones en la frontera de la herramienta:
  señal de aborto equivalente al efecto de `/stop`, no su comando completo,
  y cursor simulado con takeover activo. El acuse es el resultado del lote en
  la simulación, no un mensaje visible. El primer texto se omite: no hay UI.
- `controlled_fixture` (solo con `--controlled-fixture`): Chrome instalado y
  Playwright local, perfil efímero, sin servicio ni navegador personal. La página
  real `/voz` en modo texto recibe una respuesta HTTP fija; el oráculo observa
  un texto no vacío dentro de la respuesta del asistente, con tamaño y visibilidad
  en pantalla, dos frames después del cambio. El reloj empieza en el submit del
  turno; no mide inferencia ni primer token en streaming. En otro caso Chrome
  despacha un clic real de navegador (no un script `click()` ni ratón Windows):
  el marcador solo cambia si el evento es confiable y el oráculo confirma su
  efecto visible. Se bloquea todo acceso fuera de la fixture y no se abre el
  micrófono. Para cancelación, el `batch` real usa un backend de Chrome con tres
  botones y un oráculo independiente de su resultado. Un control sin parada
  confirma los tres cambios. En cada prueba, la barrera se suelta tras observar
  el primer cambio y pasar un `/stop` de un titular ficticio a `PanelStop`, o
  mover el puntero de Chrome por fuera del backend para activar takeover. No hay
  transporte Telegram, ratón físico ni sesión Windows. Se registra el despacho
  y su efecto por separado, se espera el resultado real de la cola y la fixture
  muestra un acuse visible solo si ese resultado confirma la parada. El acuse
  de la fixture no es un mensaje del producto. Se observan al menos dos segundos
  más sin nuevos despachos ni efectos sin despacho registrado.
  `qa/bench-tareas` sigue siendo un banco independiente; no se importa su total.
- `windows_real`: no ejecutable en este runner; ver guion inferior. Se informa
  `skipped: no_windows_interactive_host`, incluso en Windows si se limita a
  correr este script, que no toma control de ningún escritorio.

## Guion pendiente: sesión Windows desechable y sin red externa

1. Usar VM/sesión Windows **interactiva dedicada**, sin escritorio activo,
   cuenta personal, navegador personal ni datos reales. Bloquear red externa,
   y usar una aplicación local con un área de respuesta y tres botones que
   cambian exclusivamente tres marcadores en un archivo temporal. Un proceso
   aparte de la herramienta observa los cambios con reloj monotónico común,
   registra timestamps de entrada enviada y cambio efectivo y guarda la
   evidencia local. No automatizar este guion fuera de un perfil de prueba.
2. Registrar SHA limpio, Windows/build, Node, DPI efectivo, resolución,
   modelo/versión (o `scripted`), estado de caché y ajustes. Repetir en 100% y
   150% de escala si el host permite verificar cada valor; en caso contrario
   marcar como omitida la variante que falta. Ejecutar antes/después en la
   misma sesión, máquina y configuración; intercalar el orden. Separar las
   corridas frías y reunir al menos 20 calientes por caso y variante para p95.
3. `first_text`: el reloj empieza al aceptar el turno y para al observar el
   primer texto de respuesta visible no vacío. Excluir logs, estados y salidas
   de herramienta. `first_action`: parar solo cuando el observador independiente
   ve el primer cambio causado por la entrada nativa, no al planearlo, enviar
   el input ni recibir un OK de la herramienta.
4. `cancel_stop` y `cancel_takeover`: pedir tres cambios y usar una barrera
   entre el primero, ya observado, y el segundo, aún no enviado. Registrar el
   instante de pedir `/stop` o mover el ratón, el acuse visible (desde aceptación
   del turno), la cola drenada y al menos 2 s de observación desde la orden de
   parar. Registrar por separado entrada previa que se observó después, no
   contarla como nueva. Cero envíos tras cancelar, sin éxito total falso; si
   ya salió el segundo, no pasa el caso. Escape solo si la superficie lo soporta
   y como caso distinto, no sustituye `/stop` ni el gesto. Borrar solo los
   archivos temporales de la fixture al cerrar la sesión.

No declarar mejora sin evidencia comparable. Un falso éxito, regresión
funcional, timeout o acción enviada tras cancelar bloquea el resultado
independientemente de la velocidad. Las cifras del mock no son un resultado del
producto ni una medición en Windows.
