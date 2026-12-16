# Control de Android y iPhone desde Asistenta

El puente se incluye en este repositorio. Usa el modelo que tengas configurado en Asistenta. No requiere la app de voz de Stardive, OpenRouter ni Soniox. El modelo puede recibir texto y capturas del teléfono y aplicar sus tarifas normales.

## Voz sin otra API de pago

- En /voz toca el cuadro de texto y usa el micrófono del teclado de iOS, [Hex](https://apps.apple.com/us/app/hex-voice-dictation-keyboard/id6836837368) o Gboard. Revisa y pulsa Enviar. A Asistenta solo llega el texto. El procesamiento del teclado depende de su configuración. Hex es opcional, funciona en el dispositivo y pide acceso completo para dictar.
- El botón Hablar de Asistenta manda audio a tu PC. Con PA_MOVIL_PUENTE=1 la transcripción de Asistenta usa Whisper local incluso si antes activaste [Soniox](https://soniox.com/pricing). Afecta también a las notas de voz del daemon. La primera descarga del modelo necesita Internet. No hay transcripción anticipada de frases por Soniox.
- Para usar solo el dictado sin controlar teléfonos, deja PA_IPHONE_SKYDIVE apagado. El teclado no necesita acceso al puente.

## Arranque desde la raíz de Asistenta

1. Python 3.10+ y Node 24. Genera un secreto local con `node -p "require('node:crypto').randomBytes(32).toString('hex')"`. Guárdalo en el .env privado de la raíz como PA_MOVIL_PUENTE_TOKEN y añade PA_MOVIL_PUENTE=1. Reinicia Asistenta. El lanzador lee ese mismo token. No lo compartas.
2. Prueba primero `npm run movil -- --mock`. Desde el chat privado del dueño configurado o /voz asociado a él pide «Lee la pantalla de mi Android con movil_control». Debe aparecer Aceptar en (100, 200). Detén la simulación con Ctrl+C.
3. **Android**. Instala [Platform Tools](https://developer.android.com/tools/releases/platform-tools), añade adb al PATH, activa depuración USB y autoriza el PC. Comprueba `adb devices`. Ejecuta `npm run movil -- --android`. Si hay varios, añade `--android-serial SERIAL`. Una vez elegido, el dispositivo queda fijado hasta reiniciar el puente. La escritura ADB admite ASCII imprimible sin %. Para acentos usa el teclado del teléfono. Algunas apps bloquean capturas.
4. **iPhone**. Necesitas el runner iCTRL firmado, instalado, iniciado y con acceso remoto autorizado. Consulta la [guía del fork](https://github.com/nicogarrr/stardive-windows/blob/5db30f4/docs/WINDOWS.md) para firma y montaje de la imagen de desarrollo. La ruta sin Mac personal mediante SideStore sigue pendiente de validación física. Sustituye la IP de ejemplo y ejecuta `python -X utf8 deploy/stardive/vendor/iCTRL/Scripts/ictrl_rpc.py --host 192.168.1.20:8200 pair --name asistenta`. Compara la huella y aprueba en el teléfono. Protege ~/.ictrl/token.json. Luego `npm run movil -- --iphone 192.168.1.20:8200`. Si el árbol no ofrece etiquetas o valores, se intenta OCR local con Vision salvo si se detecta un campo seguro. Se puede añadir --android al mismo comando. Tras reiniciar el iPhone comprueba el runner y la firma. [WDA](iphone-wda.md) sigue disponible por separado.
5. Con el teléfono desbloqueado prueba estado, leer, captura y Calculadora (12 × 12). Comprueba 144. Las acciones pasan por las autorizaciones de Asistenta. Revisa la app y el destino antes de aprobar. En caso de error vuelve a leer antes de repetir. La espera de tres segundos depende de la etiqueta, no detecta todos los riesgos.

Mantén el puente en 127.0.0.1:8790. Quien tenga el token y acceso al puerto puede controlar el teléfono. No expongas el puente ni el runner a Internet. Para detenerlo usa Ctrl+C y desactiva PA_MOVIL_PUENTE en el daemon.

## Procedencia y pruebas

Importación parcial de [Stardive-Windows 5db30f4](https://github.com/nicogarrr/stardive-windows/tree/5db30f4) en deploy/stardive, con licencias y avisos Apache-2.0. Incluye puente, emparejamiento y cliente iCTRL adaptados. El runner iOS se instala aparte. Sin servidor de depuración de la app (8201).

Pruebas reproducibles sin hardware con `python -B deploy/stardive/windows/test_puente.py` y `npx vitest run test/movil-control.test.ts test/movil-puente-http.test.ts test/iphone-stardive-hex.test.ts test/soniox-skydive.test.ts`. Verifican contratos y HTTP local, no una sesión con un teléfono real.
