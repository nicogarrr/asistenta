# Asistenta móvil (cáscara Capacitor)

App nativa iOS/Android que abre **tu** panel: primer uso con tu URL de
Tailscale (`https://tu-pc.tu-red.ts.net`) y tu token. El daemon y tus datos
siguen en tu PC; aquí no hay servidor ni cuentas. Decisión, costes de tiendas
y checklist completa en
[../docs/movil-nativo-tiendas.md](../docs/movil-nativo-tiendas.md).

Nace apagado: nada de esto se instala ni se compila solo, y el generador de
recursos exige `PA_MOVIL_NATIVO=1` exacto.

```sh
# 1. Iconos/splash desde el logo de la PWA (en la raíz primero: npm run build)
PA_MOVIL_NATIVO=1 node movil/generar-recursos.mjs

# 2. Dependencias de la cáscara (solo en movil/, no tocan el daemon)
cd movil && npm install

# 3. Plataformas (Android: Android Studio 2025.2.1+; iOS: Mac con Xcode 26+)
npx cap add android
npx cap add ios
npx @capacitor/assets generate
npx cap sync
```

## Llamada directa y plugins nativos

Con la URL de tu panel ya guardada, el primer uso muestra **«Llamar a
Asistenta»**: abre `<panel>/voz` de un toque (el token solo viaja si lo
escribes en ese momento; nunca se guarda). También acepta deep-links
`asistenta://llamar` y `asistenta://voz` (con `?panel=https://…ts.net`
opcional, validado igual que a mano), que precargan `/voz`.

Plugins oficiales de Capacitor 8 declarados en `package.json`: `app`
(deep-links), `network` (aviso sin conexión), `haptics` (toque al llamar),
`splash-screen` y `status-bar` (fondo/estilo oscuros) y `push-notifications`
(solo configuración de presentación; sin APNs/FCM no hay push real todavía).
`www/` no importa Capacitor: usa `window.Capacitor.Plugins` con guardas y en
un navegador normal degrada sin romperse. Atajos: `npm run add:android`,
`npm run add:ios`, `npm run doctor`, `npm run sync`.

Lo que falta de verdad, al generar las plataformas en tu PC/Mac: registrar el
esquema `asistenta://` (intent-filter en Android, `CFBundleURLTypes` en iOS),
permiso de micrófono nativo para `/voz` (AndroidManifest / `Info.plist`),
compilar en Android Studio/Xcode y probar en móvil real. CallKit/PushKit
(llamada entrante como llamada del sistema en iPhone) y push APNs/FCM no
están hechos: esto es llamada saliente abriendo `/voz`, no telefonía nativa.

Antes de publicar en cualquier tienda: decide el `appId` de
`capacitor.config.json` (hoy `es.asistenta.app` de marcador; es permanente),
lee el checklist de tiendas y no pagues nada sin decidir el modo demo para
revisores. La navegación de la app está limitada a `*.ts.net` a propósito.

La misma cáscara puede abrir la interfaz de `/app` (remota por Tailscale o
empaquetada desde `vendor/openclaw-ui/dist`); ver
[../docs/app-ui.md](../docs/app-ui.md).
