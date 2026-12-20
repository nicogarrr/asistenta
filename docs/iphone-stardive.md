# Control de Android y iPhone desde Asistenta

## Órdenes directas

Con control total y `PA_ORDEN_DIRECTA=1`, el mensaje del dueño en su chat privado de Telegram o en el panel principal autenticado autoriza los pasos del turno. Esto incluye acciones que pueden tener efectos permanentes, como enviar o borrar. Antes de actuar, el asistente debe aclarar los datos esenciales que falten. La interpretación de la intención depende del modelo.

La autorización termina al cancelar o cerrar el turno. No se aplica a reenvíos, mensajes citados de terceros, agentes secundarios o trabajos de fondo. Los pagos detectados piden confirmación cada vez. Siguen vigentes los bloqueos y las comprobaciones independientes de contenido externo y datos privados. Para desactivarla, configura `PA_ORDEN_DIRECTA=0` y reinicia Asistenta.

## Navegación del iPhone desde el panel y Telegram

El chat y la voz del panel autenticado y el chat privado del dueño en Telegram reconocen órdenes como «Entra en mi iPhone y empieza a scrollar en X». Para iniciar el puente local junto con Asistenta, configura `PA_STARDIVE_AUTO=1` y `STARDIVE_IPHONE=IP:8200` con la dirección emparejada. Mantén activado el puente y configurado su token.

Con control total del dueño, `PA_TURBO_IPHONE=1` permite deslizar, ir al inicio y tocar controles de navegación reconocidos sin aprobar cada paso. Los gestos se ejecutan en la pantalla actual, que puede cambiar. La etiqueta declarada por el modelo no garantiza qué hay bajo las coordenadas. Las operaciones finales y la escritura mantienen sus controles. Para volver a confirmar cada gesto, usa `PA_TURBO_IPHONE=0` y reinicia Asistenta.

En Asistenta, Stardive usa `movil_control` y no necesita ESP32. La antigua herramienta `iphone` solo se conserva en [`archive/iphone-esp32`](https://github.com/nicogarrr/asistenta/tree/archive/iphone-esp32).


El puente se incluye en este repositorio. Usa el modelo que tengas configurado en Asistenta. No requiere la app de voz de Stardive, OpenRouter ni Soniox. Revisado contra Stardive upstream `815b825` (release 0.1.0-beta.1, 18-dic-2026, Apache-2.0): su selector de modelos y claves en la app iPhone no hace falta aquí porque el cerebro y las claves viven en tu PC; de ese update sí se tomó la transcripción OpenRouter tras pausa como oído opcional (abajo). El modelo puede recibir texto y capturas del teléfono y aplicar sus tarifas normales.

## Voz sin otra API de pago

- En /voz toca el cuadro de texto y usa el micrófono del teclado de iOS, [Hex](https://apps.apple.com/us/app/hex-voice-dictation-keyboard/id6836837368) o Gboard. Revisa y pulsa Enviar. A Asistenta solo llega el texto. El procesamiento del teclado depende de su configuración. Hex es opcional, funciona en el dispositivo y pide acceso completo para dictar.
- El botón Hablar de Asistenta manda audio a tu PC. Con PA_MOVIL_PUENTE=1 la transcripción de Asistenta usa Whisper local incluso si antes activaste [Soniox](https://soniox.com/pricing). Afecta también a las notas de voz del daemon. La primera descarga del modelo necesita Internet. No hay transcripción anticipada de frases por Soniox.
- Para usar solo el dictado sin controlar teléfonos, deja PA_IPHONE_SKYDIVE apagado. El teclado no necesita acceso al puente.
- **Oído opcional OpenRouter tras pausa** (update Stardive 0.1.0-beta.1): con `PA_STT_OPENROUTER=1` y `OPENROUTER_API_KEY` en el daemon, las notas wav/mp3 se transcriben en OpenRouter (por defecto `openai/whisper-large-v3-turbo`; `PA_STT_OPENROUTER_MODEL` admite también `openai/gpt-4o-mini-transcribe`, `deepgram/nova-3` y `elevenlabs/scribe-v2`). Es de pago por uso y el audio sale del PC, por eso nace apagado; los modelos live quedan fuera porque facturan el silencio. Soniox streaming manda si está activado, y si OpenRouter falla se cae a Whisper local avisando. Con `PA_MOVIL_PUENTE=1` no se usa: el control móvil sigue con Whisper local.

## Arranque desde la raíz de Asistenta

1. Python 3.10+ y Node 24. Genera un secreto local con `node -p "require('node:crypto').randomBytes(32).toString('hex')"`. Guárdalo en el .env privado de la raíz como PA_MOVIL_PUENTE_TOKEN y añade PA_MOVIL_PUENTE=1. Reinicia Asistenta. El lanzador lee ese mismo token. No lo compartas.
2. Prueba primero `npm run movil -- --mock`. Desde el chat privado del dueño configurado o /voz asociado a él pide «Lee la pantalla de mi Android con movil_control». Debe aparecer Aceptar en (100, 200). Detén la simulación con Ctrl+C.
3. **Android**. Instala [Platform Tools](https://developer.android.com/tools/releases/platform-tools), añade adb al PATH, activa depuración USB y autoriza el PC. Comprueba `adb devices`. Ejecuta `npm run movil -- --android`. Si hay varios, añade `--android-serial SERIAL`. Una vez elegido, el dispositivo queda fijado hasta reiniciar el puente. La escritura ADB admite ASCII imprimible sin %. Para acentos usa el teclado del teléfono. Algunas apps bloquean capturas.
4. **iPhone**. Necesitas el runner iCTRL firmado, instalado, iniciado y con acceso remoto autorizado. Consulta la [guía del fork](https://github.com/nicogarrr/stardive-windows/blob/5db30f4/docs/WINDOWS.md) para firma y montaje de la imagen de desarrollo. Desde la release 0.1.0-beta.1 upstream también publica los dos IPA (`Stardive.ipa` e `iCTRLUITests-Runner.ipa`) con checksums para firmarlos con tu cuenta Apple; para Asistenta solo necesitas el runner iCTRL, no la app de voz. Su guía de instalación usa Mac con Xcode 27 e iOS 27; Windows/Linux sin verificar por upstream. La ruta sin Mac personal mediante SideStore sigue pendiente de validación física. Si emparejas por USB, usa el UDID de hardware del iPhone, no el UUID CoreDevice que muestra `devicectl` por defecto: con el UUID, `iproxy` acepta la conexión local pero la resetea. Antes de emparejar, `curl --max-time 5 http://127.0.0.1:8200/whoami` debe devolver un `device_id`; si da `Connection reset by peer`, revisa que el runner corre y que el UDID es el de hardware. Sustituye la IP de ejemplo y ejecuta `python -X utf8 deploy/stardive/vendor/iCTRL/Scripts/ictrl_rpc.py --host 192.168.1.20:8200 pair --name asistenta`. Compara la huella y aprueba en el teléfono. Protege ~/.ictrl/token.json. Luego `npm run movil -- --iphone 192.168.1.20:8200`. Si el árbol no ofrece etiquetas o valores, se intenta OCR local con Vision salvo si se detecta un campo seguro. Se puede añadir --android al mismo comando. Tras reiniciar el iPhone comprueba el runner y la firma. [WDA](iphone-wda.md) sigue disponible por separado.
5. Con el teléfono desbloqueado prueba estado, leer, captura y Calculadora (12 × 12). Comprueba 144. Las acciones pasan por las autorizaciones de Asistenta. Revisa la app y el destino antes de aprobar. En caso de error vuelve a leer antes de repetir. La espera de tres segundos depende de la finalidad declarada y de la etiqueta, no detecta todos los riesgos.

Mantén el puente en 127.0.0.1:8790. Quien tenga el token y acceso al puerto puede controlar el teléfono. No expongas el puente ni el runner a Internet. Para detenerlo usa Ctrl+C y desactiva PA_MOVIL_PUENTE en el daemon.

## Seguridad del run

Cada toque que mueve el teléfono pide aprobación en ese momento: ningún permiso «Siempre» lo cubre y, sin aprobador disponible, se deniega. Encima, el contrato de run (`src/movil/run-guard.ts`) pone cerrojos contra el doble toque y los runs cruzados:

- **Un run por dispositivo.** Si otro run está moviendo el mismo teléfono, la respuesta es `busy` con su id y su objetivo, y no se toca nada. Mirar la pantalla nunca se bloquea.
- **La acción final, una sola vez.** Enviar, pagar, comprar, borrar, publicar o confirmar se registra con una clave de idempotencia por objetivo: repetir el mismo toque final no lo vuelve a hacer, ni siquiera tras verificarlo. Hacerlo de verdad otra vez exige otro objetivo y otra aprobación.
- **Estado `needs`.** Tras una acción final, o si no se sabe si se hizo, el run queda en `needs` hasta leer la pantalla y declarar si cambió. Que no se vea cambio no autoriza a repetir: queda en `needs` para que lo mires tú.
- **Corrección que revoca.** Si corriges el rumbo, el run anterior queda revocado y no puede seguir moviendo el teléfono; lo ya enviado sigue registrado, para que corregir no abra la puerta a un doble envío.
- **Códigos prohibidos.** Asistenta no escribe códigos de un solo uso ni contraseñas por el puente: los tecleas tú en el teléfono y luego sigue.

## Control desde el PC y verificación

- Windows puede leer la ventana activa con `computer` y `{"action":"screenshot","mapOnly":true}`. Devuelve texto y números de control sin capturar píxeles. La siguiente acción por `element` vuelve a localizar el control. Para una interfaz visual usa una captura normal. El texto de los controles puede contener datos privados.
- Las peticiones que mencionan un móvil se dejan al agente para evitar enviar automáticamente una foto del escritorio. Al pedir una pantalla remota se evita cargar de entrada el controlador del PC salvo que también se indique el escritorio.
- En el móvil, tras una acción final lee la pantalla. Si el resultado es visible, indica `verificacion=cambio` y el `run_id` en la siguiente lectura. Una consulta de conexión o una lectura fallida no confirma nada. Si hay varias operaciones pendientes al empezar o terminar la lectura es obligatorio distinguirlas por identificador. Una lectura tardía no confirma otro gesto aunque se reutilice el mismo `run_id`.
- Los locks, objetivos y correcciones del run siguen en memoria. Para un gesto final del daemon, se reserva un recibo local **después** de la aprobación, la cuenta atrás y la comprobación de `vista`, justo **antes** del RPC. Si no se puede escribir, no se hace el gesto. Una entrega inequívocamente no enviada libera la reserva; una respuesta perdida no.
- El recibo no es un permiso ni una cola de reintentos. Bloquea la misma acción durante **15 minutos** en el mismo estado local, incluso tras reiniciar Asistenta o con dos procesos sobre el mismo archivo. Un recibo pendiente permite mirar inmediatamente; si el RPC quedó en vuelo, se deja asentar hasta **90 segundos desde la reserva** antes de aceptar una verificación. Usa el identificador `recibo-…` que devuelve `leer` o el aviso de duplicado como `run_id` al verificar. Sin evidencia, no lo marques como hecho ni reenvíes.
- `movil/recibos.sqlite3` de la carpeta de estado guarda una huella con HMAC, dispositivo, referencia opaca, tiempos y estado. No guarda token, nombres, órdenes, pantalla ni el identificador de conversación. Los recibos vencidos se ignoran y se purgan en la siguiente reserva. Si cambias la llave del puente con recibos vigentes, se mantienen las lecturas y se bloquean los gestos finales hasta que venzan.
- No es entrega «exactamente una vez»: no cubre otro estado local, copias antiguas, relojes desajustados ni órdenes reformuladas como otro objetivo. Tras una respuesta incierta, la regla sigue siendo **mirar antes de decidir y nunca reenviar automáticamente**.
- Una corrección durante la cuenta atrás cancela la acción pendiente. Si el envío ya salió del PC, parar no puede deshacerlo. Comprueba el resultado antes de continuar.

## Lecturas compactas y control de cambios

Con el puente simulado, pide primero una lectura de Android con filtro. Los campos siguientes son argumentos de la herramienta movil_control.

    {"plataforma":"android","action":"leer","buscar":"aceptar"}

Si intentas verificar con `leer` y `buscar` y no aparece ninguna coincidencia, el gesto sigue pendiente aunque otra parte de la pantalla haya cambiado. Esto incluye los recibos recuperados al reiniciar. Vuelve a leer sin filtro y comprueba el resultado antes de declarar `verificacion=cambio`. No repitas el gesto. Encontrar texto no demuestra por sí solo que se haya entregado un mensaje.

La búsqueda sigue mostrando la línea completa. Para verificar con `leer`, en cambio, importan las etiquetas y valores de la aplicación. Ejemplo: al pedir 12 × 12, «Atrás» en `centro (144, 116)` no acredita **144**. Tampoco sirven un identificador interno, la hora, «Cargando…» o una lectura parcial. El gesto sigue pendiente y `problema_lectura` señala el motivo. El puente actualizado indica si recortó texto o recibió una vista incompleta; los anteriores no avisan de todos los recortes. No hay sondeo ni reenvío automático: solo declara el cambio si observas el resultado esperado.

La respuesta incluye la referencia vista calculada sobre el texto completo recibido del puente. Copia esa referencia en el siguiente gesto. La herramienta vuelve a leer tras la aprobación y frena el gesto si cambia el contenido, incluso fuera del filtro.

    {"plataforma":"android","action":"tocar","x":100,"y":200,"etiqueta":"Aceptar","vista":"<referencia de leer>","look":true}

La comprobación es opcional y no detecta cambios fuera del texto que devuelve el puente. Una animación todavía puede desplazar un control entre la comprobación y el toque. Una lectura vacía no genera una referencia ni confirma un gesto. Si falla la lectura posterior, el gesto sigue constando como enviado, pero pendiente de comprobar. Usa `leer` o `pantalla` con el mismo `run_id` para verificarlo sin repetirlo, incluso si solo era un desplazamiento. Una acción final sigue pendiente de verificación explícita.

En PC, combina look y mapOnly para recibir los controles tras una acción sin adjuntar la imagen posterior. La verificación interna puede seguir comparando imágenes en el equipo. Si el mapa no está disponible, pide una captura por separado.

## Cuando falta un rótulo en el árbol del iPhone

Si `leer` encuentra botones de la aplicación pero falta un texto dibujado dentro de una web o un mapa, puedes pedir una **posición aproximada**, no un toque. Esta opción está apagada por defecto. Con el puente privado ya autorizado, actualiza **Asistenta y su puente Python** y activa `PA_MOVIL_VISION_LOCAL=1` al arrancar Asistenta. Para desactivarla quita la variable y reinicia. Ejemplo de llamada a `movil_control`:

    {"plataforma":"iphone","action":"leer","localizar":"Estación"}

- No combines `localizar` con otros parámetros. Si aparece una sola vez, la herramienta puede indicar, por ejemplo, «(190, 316) en puntos». No lo dividas por dos ni por tres. Comprueba de nuevo la pantalla antes de decidir: **no es una referencia de vista, un permiso, un acuse ni una prueba de que el texto sea pulsable**. Una acción posterior sigue necesitando su propia aprobación. No se repite ningún gesto.
- El puente consulta `device_info`, dos pares de `page_source` visible y `screen_text` y de nuevo `device_info`: como máximo seis lecturas, con presupuesto de 10 s en el puente y 12 s en el cliente, sin reintentos. Vision reconoce en el iPhone el texto que se ve. El árbol y las líneas reconocidas pasan por el puente privado; esta operación no devuelve al modelo imágenes, textos de la pantalla ni sus huellas. No llama a servicios externos de visión.
- Se exige nombre completo, conservando tildes, confianza de Vision de al menos 0,8 y dos muestras coincidentes. Sin propuesta si faltan datos, hay duplicados, teclado, bloqueo, campo protegido, carga o superposición detectados, o si cambian la app, el tamaño, el árbol o el OCR. Tampoco se aprovecha una respuesta tardía tras una cancelación, corrección o movimiento concurrente en el mismo controlador.
- Requiere que el [runner iCTRL](https://github.com/nicogarrr/stardive-windows/blob/5db30f46d5c62d6a09132596fd75f8fb8eae4dca/vendor/iCTRL/iCTRLUITests/ActionHandler.swift) ya emparejado exponga esas operaciones y sus metadatos. Un puente o runner incompatible no da posición. Sin garantías sobre iconos, textos mal reconocidos, cambios entre muestras o tras la segunda, ni superposiciones que iCTRL no detecte. Validado con respuestas simuladas, no en un iPhone físico.

## Procedencia y pruebas

Importación parcial de [Stardive-Windows 5db30f4](https://github.com/nicogarrr/stardive-windows/tree/5db30f4) en deploy/stardive, con licencias y avisos Apache-2.0. Incluye puente, emparejamiento y cliente iCTRL adaptados. El runner iOS se instala aparte. Sin servidor de depuración de la app (8201).

Pruebas reproducibles sin hardware con `python -B deploy/stardive/windows/test_puente.py` y `npx vitest run test/movil-control.test.ts test/movil-localizar.test.ts test/movil-run-guard.test.ts test/movil-recibo-final.test.ts test/movil-puente-http.test.ts test/iphone-stardive-hex.test.ts test/soniox-skydive.test.ts`. Verifican contratos y HTTP local, no una sesión con un teléfono real.

### Medir el puente sin teléfono

Desde la raíz: `node --import tsx qa/bench-stardive.ts` (Node 24+, Python 3.10+). El banco levanta su propio puente `--mock` en un puerto de loopback y no usa el emparejamiento ni la configuración de tu teléfono.

- Tras 20 ciclos de calentamiento, mide p50 y p95 de 120 ciclos: lectura inicial, relectura de la vista, toque, lectura posterior y verificación declarada. Son 600 RPC locales. La pantalla simulada es estática: no mide reconocimiento visual, voz, modelo, aprobación, espera humana ni latencia de un dispositivo real.
- Descarta una respuesta después de que el simulador acepte un gesto. Al reiniciar el puente con la misma guardia, un intento repetido antes del vencimiento debe añadir cero gestos. También mide qué pasa con una guardia nueva y al expirar la reserva (reloj simulado). Los reintentos son explícitos del banco, no del producto.
