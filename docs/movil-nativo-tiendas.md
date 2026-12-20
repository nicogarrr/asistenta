# Móvil nativo y camino a tiendas: Capacitor sí, TWA no (todavía)

Decisión preparada el 13-dic-2026 sobre el encaje real de Asistenta, sin crear
cuentas, sin gastar y sin publicar nada. La cáscara vive en `movil/` con los
proyectos `movil/ios/` y `movil/android/` ya generados (Capacitor 8) y código
de llamada nativa; el generador de recursos exige `PA_MOVIL_NATIVO=1` exacto
y el emisor APNs/FCM del daemon nace apagado (`PA_PUSH_NATIVO=1` exacto y
credenciales del dueño). No se ha compilado con Xcode/Android Studio ni
probado en móvil real: eso exige tu Mac/tu móvil.

## El encaje real manda

Asistenta no es un servicio web público: es un daemon en tu PC, con el panel en
`127.0.0.1:8787` tras token, accesible desde el móvil por Tailscale Serve
(`https://tu-pc.tu-red.ts.net`, solo tus dispositivos; ver
[panel-remoto.md](panel-remoto.md)). No hay cuentas de usuario, ni servidor
multiusuario, ni URL pública. Eso decide la vía:

| Vía | Encaje | Por qué |
| --- | --- | --- |
| PWA instalada (ya en main) | **Hoy, 0 €** | Icono, pantalla completa, atajos y voz sin tienda ni cuentas. Ver [pwa-movil.md](pwa-movil.md). |
| Capacitor (cáscara en `movil/`) | **Preparada** | App nativa iOS/Android con pantalla de primer uso: pegas tu URL de Tailscale y tu token una vez y la WebView abre tu panel. No exige publicar el panel. |
| TWA (Trusted Web Activity) | **Descartada hoy** | Solo Android y exige un origen HTTPS **público** con `/.well-known/assetlinks.json` verificable por Chrome. Publicar el panel (Funnel o dominio abierto) rompe el modelo de seguridad actual: está prohibido en [panel-remoto.md](panel-remoto.md). Si algún día hay dominio público con login de verdad, se reevalúa. |

La cáscara de `movil/` guarda **solo la URL** de tu panel en el móvil; el token
no lo guarda la cáscara (se pasa una vez en el fragmento `#paToken=` y el
panel lo canjea por una cookie de sesión HttpOnly en su origen, sin guardarlo
en localStorage ni en la URL). La navegación está
limitada a `*.ts.net` en `movil/capacitor.config.json`: la app no puede abrir
cualquier web.

## Plugins nativos, llamada entrante y push APNs/FCM

La cáscara declara los plugins oficiales de Capacitor 8 `app`, `network`,
`haptics`, `splash-screen`, `status-bar` y `push-notifications`
(`movil/package.json`, todos `^8.0.0`, con `movil/package-lock.json`). Con la
URL guardada, el primer uso ofrece **«Llamar a Asistenta»** hacia
`<panel>/voz` y **«Activar llamadas y avisos»** (permisos nativos). `www/`
usa `window.Capacitor.Plugins` con guardas; en navegador degrada.

Ya hecho en código (sin compilar en Xcode/Android Studio ni probar en móvil
real, ver límites):

- **Proyectos generados**: `movil/ios/` y `movil/android/` versionados
  (sin los PNG de icono/splash, que se generan; ver abajo), con
  `movil/verificar-nativo.mjs` como chequeo estructural en Linux.
- **Deep-links y permisos**: esquema `asistenta://llamar|voz` registrado en
  `AndroidManifest.xml` e `Info.plist`; micrófono, notificaciones, Bluetooth
  de audio, `MANAGE_OWN_CALLS` y `USE_FULL_SCREEN_INTENT` declarados.
- **iOS CallKit/PushKit** (`AsistentaLlamada.swift`): el push VoIP despierta
  la app y se reporta a CallKit en el acto (obligación de Apple); al
  contestar abre `/voz` con audio Bluetooth. Entitlements `aps-environment`
  en `App.entitlements`; modos de fondo `voip`/`audio`/`remote-notification`.
- **Android ConnectionService/FullScreenIntent**: cuenta autogestionada,
  pantalla de llamada sobre el bloqueo y reserva con notificación de
  pantalla completa si Telecom la rechaza; audio por auriculares
  Bluetooth/cable o altavoz (`setCommunicationDevice`).
- **Emisor del daemon** (`src/movil/push-nativo.ts`, cableado al mismo
  `ServicioPush` de aprobaciones/prueba): APNs HTTP/2 con JWT ES256 de tu
  `.p8` (alerta y VoIP con topic `<appId>.voip`) y FCM HTTP v1 con OAuth2 de
  tu cuenta de servicio. Solo con `PA_PUSH_NATIVO=1` exacto; sin
  credenciales cuenta `sinCredenciales` y no manda nada. Registro de tokens
  desde la guía del panel (`/api/push/nativo/registrar`, con sesión) a
  `push-nativo.json` 0600. `PA_PUSH=0` apaga también el nativo.

Lo que sigue sin hacer porque necesita tus cuentas/hardware: compilar en
Xcode/Android Studio, firmar, probar push/llamada en iPhone y Android
reales, y publicar en tiendas. Sin tu clave `.p8` ni tu Firebase, el código
está completo pero inerte a propósito.

## Privacidad y appId (para las fichas de tienda)

- **appId**: hoy `es.asistenta.app` de marcador en
  `movil/capacitor.config.json`, `PRODUCT_BUNDLE_IDENTIFIER` (iOS) y
  `applicationId` (Android). Es permanente una vez publicado: decidirlo es
  tuyo, y si cambia hay que tocar los tres sitios + `PA_APNS_BUNDLE_ID`.
- **Qué guarda la app**: solo la URL de tu panel (nunca el token; sin copia
  de seguridad en Android, `allowBackup=false`). Sin cuentas, sin analítica,
  sin publicidad, sin rastreo.
- **Qué sale a Apple/Google**: solo si enciendes `PA_PUSH_NATIVO=1` con tus
  claves: el token del dispositivo y el título/cuerpo corto del aviso o la
  llamada (en aprobaciones, solo el nombre de la herramienta). Declarado en
  el panel en Privacidad > salidas (categoría «Avisos y llamadas al móvil»).
- **Declaraciones de tienda**: Play Data safety y etiquetas de privacidad de
  Apple deben decir: identificadores de dispositivo (token push) solo para
  notificaciones/llamadas, micrófono solo en `/voz` con tu permiso, datos
  del panel en tu propio PC (no en un servidor del desarrollador). La URL
  pública de política de privacidad sigue pendiente antes de publicar.

## Iconos y splash

Sin binarios en el repo (como la PWA): se generan desde el mismo logo que dibuja
`src/webui/pwa.ts`, para que icono de PWA y de app nunca diverjan.

```sh
npm run build                      # en la raíz: deja dist/webui/pwa.js
PA_MOVIL_NATIVO=1 node movil/generar-recursos.mjs
# -> movil/assets/icon-only.png, icon-foreground.png, icon-background.png (1024)
# -> movil/assets/splash.png, splash-dark.png (2732, logo centrado)
```

Con las plataformas añadidas, `npx @capacitor/assets generate` (en `movil/`)
reparte esos fuentes a todos los tamaños de iOS/Android. Sin el flag exacto el
generador se niega y no escribe nada.

## Costes exactos verificados (13-dic-2026, fuentes oficiales)

| Concepto | Coste | Fuente |
| --- | --- | --- |
| Google Play Console (cuenta de desarrollador) | **US$25, una sola vez**, sin renovación; tarjeta no prepago; si la identidad no valida, no se devuelve | [Play Console Help](https://support.google.com/googleplay/android-developer/answer/6112435?hl=en) |
| Apple Developer Program | **99 USD por año** de membresía (el precio en moneda local puede variar y se ve al inscribirse) | [Apple Developer](https://developer.apple.com/programs/enroll/) |
| Ambas tiendas, primer año | **US$124** (25 + 99); después 99 USD/año solo por Apple | suma de lo anterior |
| PWA instalada / APK propio en tu Android | **0 €** | ya funciona / instalación directa |
| Capacitor, @capacitor/assets, Android Studio, Xcode | **0 €** (herramientas gratuitas) | [Capacitor](https://capacitorjs.com/docs/v8/getting-started/environment-setup) |

No están en la tabla porque no hay precio que verificar sin decidir antes:
un Mac si no tienes (imprescindible para compilar iOS: macOS + Xcode 26 mínimo
con Capacitor 8), un dominio/hosting público si algún día se quiere TWA o
página de privacidad, y push nativo (APNs/FCM exigen cuentas de Apple/Firebase;
hoy el push es el de la PWA). Nadie debe pagar nada de esto sin tu sí expreso.

## Checklist de tiendas (en orden, con dueño)

### Verificable hoy sin cuentas ni gasto (tests en main)

- [x] Primer uso: solo `https://*.ts.net`, guarda solo la URL (nunca el
  token), Enter entra igual que el botón, sin autocapitalizar la dirección
  (`test/movil-nativo-conectores.test.ts` + `test/frente-d-conectores-movil.test.ts`).
- [x] Panel a 390px: aprobaciones en una columna con botones táctiles de
  44px y texto que envuelve sin desbordar; guía/push sin scroll horizontal.
- [x] Iconos/splash generados tras `PA_MOVIL_NATIVO=1` exacto; sin flag, el
  generador se niega y no escribe.
- [x] Proyectos `movil/ios/` y `movil/android/` generados y versionados,
  esquema `asistenta://`, permisos, CallKit/PushKit,
  ConnectionService/FullScreenIntent, audio Bluetooth y emisor APNs/FCM tras
  flag sin credenciales (tests estructurales y del emisor en main).
- [ ] Compilar en Android Studio/Xcode y probar en móvil real (tu PC/Mac):
  hasta entonces es código completo sin verificar en hardware, no «probado
  en tienda». Incluye generar iconos/splash antes de compilar.

### Antes de pagar nada (código/decisión)

- [ ] **Decidir el `appId`** (hoy `es.asistenta.app` de marcador en
  `movil/capacitor.config.json`): es permanente en ambas tiendas una vez
  publicado. Decisión tuya.
- [x] **Modo demo para revisores** (hecho en la cáscara): el primer uso trae
  «Ver demo sin conectar nada», una muestra local con datos de ejemplo
  marcados DEMO (chat y tarjeta de aprobación), sin red, sin cuentas y sin
  guardar nada. Un revisor ya puede recorrer la app sin tu PC ni tu token;
  en la nota de revisión hay que decirlo y explicar el modelo «tu PC es el
  servidor» para el uso real.
- [x] **Función nativa que supere «web envuelta»** en código: llamada entrante
  CallKit/ConnectionService, push APNs/FCM, deep-links y demo local. Falta
  que sea real y visible para el revisor: compilar, firmar con tus cuentas y
  demostrarla en dispositivo (guía 4.2 de Apple).
- [ ] **Política de privacidad en URL pública** y declaraciones de datos
  (Play: Data safety; Apple: etiquetas de privacidad). La app en sí solo
  guarda la URL del panel, pero el panel trata datos personales: hay que
  declararlo con honestidad.
- [ ] Capturas, descripción, categoría, clasificación por edad y correo de
  soporte para ambas fichas.

### Google Play (US$25 una vez)

- [ ] Cuenta personal de Play Console + verificación de identidad (y de
  dispositivo Android para cuentas personales nuevas).
- [ ] `cd movil && npm install` y abrir `movil/android/` en Android Studio
  2025.2.1+ (ya generado; Capacitor 8 compila con target API 36, que es el
  mínimo que Play exige a apps nuevas desde el 31-ago-2026:
  [target API](https://developer.android.com/google/play/requirements/target-sdk)).
- [ ] Proyecto Firebase tuyo: `google-services.json` en `movil/android/app/`
  (ignorado por git) y cuenta de servicio para el daemon
  (`PA_FCM_CUENTA_SERVICIO`, fuera del repo).
- [ ] Generar iconos/splash (arriba) y `npx cap sync android`.
- [ ] Firmar el AAB y guardar la clave de subida en sitio seguro (perderla
  bloquea actualizaciones).
- [ ] **Prueba cerrada obligatoria** si la cuenta personal es posterior al
  13-nov-2023: mínimo **12 testers** con opt-in continuo **14 días** antes de
  pedir acceso a producción
  ([Play Console Help](https://support.google.com/googleplay/android-developer/answer/14151465?hl=en)).
  Reclutar 14–15 por si alguien se cae.
- [ ] Ficha, Data safety, clasificación y credenciales de prueba para el
  revisor; enviar a revisión.

### App Store (99 USD/año)

- [ ] Inscripción individual en el Apple Developer Program (Apple Account con
  2FA y nombre legal; ese nombre sale como vendedor).
- [ ] Mac con Xcode 26+: `cd movil && npm install`, abrir `movil/ios/`
  (ya generado), iconos/splash, `npx cap sync ios`, tu equipo de firma.
- [ ] Capacidad Push Notifications en el App ID, clave `.p8` APNs y
  `PA_APNS_*` en el `.env` del PC (sandbox/producción según build).
- [x] Permisos con texto claro (micrófono y Bluetooth en `Info.plist`).
- [ ] Nota para el revisor explicando el modelo «tu PC es el servidor» + demo.
- [ ] TestFlight primero (interno, sin revisión pública) y solo después
  envío a revisión de la App Store.

### Lo que no se hace sin tu orden

Crear cuentas, pagar los US$25/99 USD, publicar en ninguna tienda, abrir el
panel a Internet (Funnel/dominio) ni activar push nativo. Todo eso es tuyo.

## Límites declarados

- Los proyectos nativos y el emisor están verificados por tests en Linux
  (estructura, payloads, JWT, flags, registro); **no** se ha compilado con
  Xcode/Android Studio ni probado push/llamada en un móvil real: eso exige
  tu Mac, tus cuentas Apple/Firebase y tu móvil. Sin credenciales, el push
  nativo no manda nada aunque el flag esté a 1.
- Con la demo local el revisor puede entrar, pero la ficha pública sigue
  necesitando función nativa real (guía 4.2) y política de privacidad:
  hasta entonces, uso propio (APK directo, TestFlight o prueba interna).

## Pipeline AAB/TestFlight (preparado, sin publicar)

Los comandos exactos y sus bloqueos están en código:
`scripts/tiendas/pipeline.mjs` (`npm run tiendas:plan`). Sin
`PA_TIENDAS=1`, sin plataformas generadas, sin clave de subida/Team ID y
sin Mac para iOS, el plan se declara bloqueado y no construye nada: ver
[packaging-firmado-tiendas.md](packaging-firmado-tiendas.md).
