# Móvil nativo y camino a tiendas: Capacitor sí, TWA no (todavía)

Decisión preparada el 13-dic-2026 sobre el encaje real de Asistenta, sin crear
cuentas, sin gastar y sin publicar nada. La cáscara vive en `movil/` y nace
apagada: el generador de recursos exige `PA_MOVIL_NATIVO=1` exacto y el daemon
no cambia en nada.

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
no lo guarda la cáscara (se pasa una vez al panel, igual que al abrir
`/?token=…`, y es el panel quien lo recuerda en su origen). La navegación está
limitada a `*.ts.net` en `movil/capacitor.config.json`: la app no puede abrir
cualquier web.

## Plugins nativos y llamada directa (cáscara)

La cáscara declara los plugins oficiales de Capacitor 8 `app`, `network`,
`haptics`, `splash-screen`, `status-bar` y `push-notifications`
(`movil/package.json`, todos `^8.0.0`). Con la URL guardada, el primer uso
ofrece **«Llamar a Asistenta»** hacia `<panel>/voz`, y los deep-links
`asistenta://llamar` / `asistenta://voz` precargan ese destino validando el
panel `*.ts.net` (el token nunca se guarda). `www/` usa
`window.Capacitor.Plugins` con guardas, sin importar Capacitor, porque carga
el panel remoto; en navegador degrada. La navegación sigue limitada a
`*.ts.net` y `push-notifications` solo lleva `presentationOptions`
(badge/sound/alert): sin cuentas APNs/FCM no se registra ni llega push real.

Al generar las plataformas (`npm run add:android` / `add:ios` en `movil/`)
queda por hacer en el proyecto nativo, y no está hecho en esta ronda:
registrar el esquema `asistenta://` (intent-filter en `AndroidManifest.xml`;
`CFBundleURLTypes` en `Info.plist`), declarar el permiso de micrófono para
`/voz` (`RECORD_AUDIO` / `NSMicrophoneUsageDescription`), compilar en Android
Studio/Xcode y probar en móvil real. CallKit/PushKit para que una llamada
entrante suene como llamada del sistema en iPhone, y el push APNs/FCM con su
servidor de envío, son frentes aparte sin hacer.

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
- [ ] Compilar en Android Studio/Xcode y probar en móvil real (tu PC/Mac):
  hasta entonces la cáscara es «preparada», no «probada en tienda».
- [ ] Registrar esquema `asistenta://` y permiso de micrófono nativo al
  generar android/ios; CallKit/PushKit y push APNs/FCM siguen sin hacer
  (la llamada de hoy es saliente: abre `/voz` en tu panel).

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
- [ ] **Función nativa que supere «web envuelta»**: Apple rechaza apps que no
  elevan la experiencia sobre una web reempaquetada (guía 4.2 de revisión).
  Push nativo, compartir, atajos/widgets o voz nativa tienen que ser reales y
  visibles para el revisor, no solo la WebView.
- [ ] **Política de privacidad en URL pública** y declaraciones de datos
  (Play: Data safety; Apple: etiquetas de privacidad). La app en sí solo
  guarda la URL del panel, pero el panel trata datos personales: hay que
  declararlo con honestidad.
- [ ] Capturas, descripción, categoría, clasificación por edad y correo de
  soporte para ambas fichas.

### Google Play (US$25 una vez)

- [ ] Cuenta personal de Play Console + verificación de identidad (y de
  dispositivo Android para cuentas personales nuevas).
- [ ] `cd movil && npm install && npx cap add android` (Android Studio
  2025.2.1+; Capacitor 8 compila con target API 36, que es el mínimo que Play
  exige a apps nuevas desde el 31-ago-2026:
  [target API](https://developer.android.com/google/play/requirements/target-sdk)).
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
- [ ] Mac con Xcode 26+: `cd movil && npm install && npx cap add ios`,
  iconos/splash, `npx cap sync ios`.
- [ ] Permisos con texto claro (micrófono para `/voz`) y nota para el revisor
  explicando el modelo «tu PC es el servidor» + demo.
- [ ] TestFlight primero (interno, sin revisión pública) y solo después
  envío a revisión de la App Store.

### Lo que no se hace sin tu orden

Crear cuentas, pagar los US$25/99 USD, publicar en ninguna tienda, abrir el
panel a Internet (Funnel/dominio) ni activar push nativo. Todo eso es tuyo.

## Límites declarados

- La cáscara está preparada y verificada por tests (flag, config, validación
  de URL, generación de recursos); **no** se ha compilado con Xcode/Android
  Studio ni probado en un móvil real en esta ronda: eso exige tu Mac/tu móvil.
- Con la demo local el revisor puede entrar, pero la ficha pública sigue
  necesitando función nativa real (guía 4.2) y política de privacidad:
  hasta entonces, uso propio (APK directo, TestFlight o prueba interna).

## Pipeline AAB/TestFlight (preparado, sin publicar)

Los comandos exactos y sus bloqueos están en código:
`scripts/tiendas/pipeline.mjs` (`npm run tiendas:plan`). Sin
`PA_TIENDAS=1`, sin plataformas generadas, sin clave de subida/Team ID y
sin Mac para iOS, el plan se declara bloqueado y no construye nada: ver
[packaging-firmado-tiendas.md](packaging-firmado-tiendas.md).
