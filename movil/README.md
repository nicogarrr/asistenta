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

Antes de publicar en cualquier tienda: decide el `appId` de
`capacitor.config.json` (hoy `es.asistenta.app` de marcador; es permanente),
lee el checklist de tiendas y no pagues nada sin decidir el modo demo para
revisores. La navegación de la app está limitada a `*.ts.net` a propósito.

La misma cáscara puede abrir la interfaz de `/app` (remota por Tailscale o
empaquetada desde `vendor/openclaw-ui/dist`); ver
[../docs/app-ui.md](../docs/app-ui.md).
