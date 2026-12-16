# Stardive en asistenta: qué se integra y qué no

Origen (16-dic-2026): [DanielOu1208/stardive](https://github.com/DanielOu1208/stardive)
(Apache-2.0), agente de voz que opera un iPhone en tiempo real. Nicolás pidió
integrarlo en asistenta y probarlo en su iPhone personal, gratis si se puede
(Hex para dictar) y con control de pantalla automático.

## La verdad primero

Stardive **no** es «instalar y ya controla tu iPhone gratis»:

- Necesita un **Mac con Xcode 27** para compilar y firmar la app y el runner,
  y un **iPhone con iOS 27** en modo desarrollador.
- El control de pantalla lo hace un **runner XCUITest** (`vendor/iCTRL`,
  Apache-2.0) instalado en el teléfono: es una prueba de interfaz de Apple
  corriendo en el iPhone, con banner «Automation Running» y pantalla atenuada.
  Se arranca desde el Mac y se para al reiniciar el teléfono.
- Oír es **Soniox** (de pago, ~0,12 $/hora, sin free tier) y pensar es un
  modelo de visión vía **OpenRouter** (de pago). Capturas y texto de pantalla
  salen al proveedor del modelo; la voz sale a Soniox.
- Quien tenga la clave emparejada del runner tiene **control total** del
  teléfono. Solo LAN/Tailscale, nunca internet.

Hex, en cambio, es gratis y transcribe en el propio iPhone, pero es un
**teclado de dictado**: inserta texto donde esté el cursor. No ve la pantalla,
no toca botones y no actúa en otras apps.

## Cómo encaja en asistenta (sin duplicar)

| Pieza Stardive | En asistenta |
|---|---|
| Oír (Soniox streaming) | Ya existe tras doble llave (`PA_IPHONE_SKYDIVE=1` + `SONIOX_API_KEY`, PR #2772). Gratis: dictado Hex en `/voz` (cuadro de texto → `/api/chat`), sin claves ni nube. |
| Pensar (DeepSeek visión) | El cerebro ya es `deepseek-v4.1-flash` por OpenCode Go. El bucle pantalla→acción debe pasar por la Gate: nada de tocar sin aprobación o cuenta atrás cancelable en acciones de riesgo (enviar, pagar, borrar). |
| Actuar (runner iCTRL) | Ya existe la vía WDA (`PA_IPHONE_WDA=1`, `docs/iphone-wda.md`, herramienta `iphone_pantalla`): ver/leer sin permiso, tocar/escribir abriendo aprobación cada vez. iCTRL sería un segundo runner tras flag propio, no un sustituto silencioso. |
| Atajos | `iphone_orden` sigue siendo la vía sin Mac ni runner para abrir apps, WhatsApp, recordatorios, etc. |

## Probar hoy, gratis, en tu iPhone

1. Instala **Hex** (App Store), actívalo en Ajustes → General → Teclado →
   Teclados, dale acceso completo y micrófono, y descarga el modelo de español.
2. Actualiza asistenta en tu PC, abre la PWA `/voz` y toca el cuadro
   «Dicta con Hex o escribe aquí…». Dicta la orden con el teclado Hex y envía:
   el texto ya llega transcrito, DeepSeek piensa y la respuesta se lee en voz
   alta. Las órdenes al iPhone (`iphone_orden`) siguen pidiendo aprobación.
3. Esto prueba oído gratis + cerebro + acciones por Atajos. **No** prueba
   control de pantalla: para eso hace falta el runner (WDA hoy, iCTRL si se
   adopta) y el montaje de abajo.

## Control de pantalla automático: montaje real

- **Vía asistenta hoy (sin Mac):** WDA firmado desde Windows con go-ios,
  firma gratuita de 7 días, `PA_IPHONE_WDA=1`. Ver `docs/iphone-wda.md`.
  Probado solo con WDA simulado; falta iPhone real.
- **Vía Stardive (con Mac):** clonar stardive, compilar runner iCTRL y app con
  tu firma, emparejar, claves Soniox + OpenRouter. iOS 27 + Xcode 27.
  Antes de meter sesiones reales: auditar el código (repo de un día, 1 commit)
  y decidir si el runner se habla desde asistenta o se usa la app tal cual.

Ninguna de las dos vías es una función de App Store ni debe exponerse a
internet. Apagar el flag correspondiente devuelve asistenta a su estado normal.

## Avisos de la auditoría del repo (16-dic-2026)

- **RiskGate incompleto:** su lista determinista es solo en inglés y no incluye
  `pay/buy/confirm` ni nada en español (`pagar/comprar/enviar/borrar`). La
  cuenta atrás de 3 s no es una aprobación. En asistenta, enviar/pagar/borrar/
  comprar exige aprobación explícita en la Gate, en español y en inglés.
- **DebugServer sin autenticación:** la build documentada de Stardive
  (`Debug-iphoneos`) deja un servidor en el puerto 8201 sin auth que puede
  inyectar instrucciones y sobrescribir claves. Nunca instalar esa build tal
  cual; si algún día se usa la app, Release o servidor tras llave explícita.
- **Solo el runner iCTRL** (sin la app Stardive) evita Mac/Xcode 27/iOS 27:
  upstream afirma iOS 16+ con SideStore y Apple ID gratuito (firma 7 días,
  máximo 3 apps sideloaded, DDI que remontar tras reiniciar). Descargar e
  instalar ese código externo necesita autorización expresa de Nicolás.
- **Modelo:** Stardive usa DeepSeek V4.1 Flash con visión vía OpenRouter de
  pago. Que el DeepSeek de asistenta vía OpenCode Go acepte imágenes y
  streaming útil no está verificado: probarlo antes de prometer latencias.
  Sin visión, la lista numerada de elementos basta en apps con buen árbol de
  accesibilidad y flojea en canvas/iconos sin etiqueta.
- Ideas a portar a TypeScript con atribución Apache-2.0: líneas de acción en
  texto plano, ScreenTrust (confianza de pantalla tras cada acción),
  comandos locales en español (`para/cancela/inicio/baja/sube`) e inicio
  anticipado solo con Soniox tras su doble llave.


## Vía Windows sin Mac: puente Stardive-Windows (iPhone + Android)

Fork de Nicolás: [nicogarrr/stardive-windows](https://github.com/nicogarrr/stardive-windows),
guía completa en su `docs/WINDOWS.md`. Reparto: oír gratis en el teléfono
(Hex en iPhone, Gboard en Android, cuadro de texto de `/voz`), pensar
DeepSeek aquí, tocar desde el PC Windows con `windows/puente.py`:

- **iPhone:** solo el runner iCTRL (iOS 16+, sin la app Stardive ni iOS 27),
  IPA sin firmar compilada en GitHub Actions (macOS) y firmada en el
  teléfono con SideStore + Apple ID gratuito (7 días, 3 apps), DDI montado
  en el propio iPhone con la app iCTRL. Emparejamiento aprobado en el
  teléfono; clave de 30 días sin uso.
- **Android:** ADB por USB o Wi-Fi (depuración inalámbrica), sin APK ni
  root. Apps con `FLAG_SECURE` salen negras en captura.
- **asistenta:** herramienta `movil_control` tras doble llave
  (`PA_MOVIL_PUENTE=1` + `PA_MOVIL_PUENTE_TOKEN`, el mismo token que
  `STARDIVE_BRIDGE_TOKEN` en el puente; URL por defecto
  `http://127.0.0.1:8790`, solo este PC o Tailscale). `estado/pantalla/leer`
  leen; tocar/escribir/deslizar/abrir/inicio/atras piden aprobación **cada
  vez**: ningún «Siempre», sesión, memo ni control total cubre
  tocar/escribir/deslizar/inicio/atras (abrir una app concreta sí admite un
  «Siempre» exacto, como el resto de herramientas de iPhone). Enviar/pagar/borrar/comprar/confirmar además espera 3 segundos
  cancelables tras la aprobación.
- **Estado:** puente probado con mock y herramienta con puente simulado;
  **sin probar en Windows/iPhone/Android reales**. La VM de trabajo es
  Ubuntu, no Windows. No darlo por activado hasta la prueba en su PC.
