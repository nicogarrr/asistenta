# Asistenta móvil (Capacitor iOS/Android)

App nativa que abre **tu** panel: primer uso con tu URL de Tailscale
(`https://tu-pc.tu-red.ts.net`) y tu token. El daemon y tus datos siguen en
tu PC; aquí no hay servidor ni cuentas. Decisión, costes de tiendas,
privacidad y checklist completa en
[../docs/movil-nativo-tiendas.md](../docs/movil-nativo-tiendas.md).

Los proyectos nativos **ya están generados y versionados** en `ios/` y
`android/` (Capacitor 8, `cap add` real), con código propio de llamada:
CallKit/PushKit en iOS y ConnectionService/FullScreenIntent en Android.
No se ha compilado con Xcode ni Android Studio en el repo (la máquina de
desarrollo es Linux): compilar y probar en móvil real es tu paso, abajo.

## Puesta en marcha (tu PC/Mac)

```sh
# 1. Dependencias de la cáscara (solo en movil/, no tocan el daemon)
cd movil && npm install

# 2. Iconos/splash desde el logo de la PWA (sin binarios en el repo:
#    sin este paso faltan los PNG y la compilación falla)
#    en la raíz primero: npm run build
PA_MOVIL_NATIVO=1 node generar-recursos.mjs
npx @capacitor/assets generate

# 3. Sincronizar www/ y plugins a los proyectos nativos
npx cap sync

# 4. Verificación estructural sin compilar (vale en Linux)
npm run verificar

# 5. Abrir y compilar (Android Studio 2025.2.1+ / Mac con Xcode 26+)
npm run android   # o: npm run ios
```

## Qué hace cada pieza

- **Deep-links** `asistenta://llamar` y `asistenta://voz`: registrados en
  `AndroidManifest.xml` (intent-filter) e `Info.plist` (`CFBundleURLTypes`).
  Con panel guardado abren `/voz`; `?panel=https://…ts.net` opcional se
  valida igual que a mano. La navegación sigue limitada a `*.ts.net`.
- **Permisos**: micrófono (`RECORD_AUDIO` / `NSMicrophoneUsageDescription`),
  notificaciones, Bluetooth para el audio de la llamada
  (`BLUETOOTH_CONNECT` / `NSBluetoothAlwaysUsageDescription`),
  `MANAGE_OWN_CALLS` y `USE_FULL_SCREEN_INTENT` en Android. Se piden desde
  «Activar llamadas y avisos» en la cáscara y desde la guía del panel.
- **Llamada entrante iOS**: PushKit despierta la app y CallKit pinta la
  pantalla de llamada del sistema (`AsistentaLlamada.swift`); al contestar
  se abre `/voz` con audio `playAndRecord` + Bluetooth. Entitlements en
  `ios/App/App/App.entitlements` (`aps-environment`).
- **Llamada entrante Android**: cuenta telefónica autogestionada con
  ConnectionService (`AsistentaConnectionService.java`) y pantalla propia
  sobre el bloqueo; si Telecom la rechaza, notificación con
  FullScreenIntent y botones Contestar/Rechazar. El servicio FCM propio
  hereda del plugin de Capacitor y desvía solo el push de llamada.
- **Audio Bluetooth**: iOS `allowBluetooth`/`allowBluetoothA2DP` +
  altavoz por defecto; Android `setCommunicationDevice` (auriculares
  SCO/BLE/cable si los hay, si no altavoz) y foco de audio de voz.
- **Emisor en el daemon** (`src/movil/push-nativo.ts`): APNs HTTP/2 con JWT
  de tu clave `.p8` (alerta y VoIP, topic `<appId>.voip`) y FCM HTTP v1 con
  tu cuenta de servicio. Apagado salvo `PA_PUSH_NATIVO=1` exacto y sin
  credenciales no manda nada. Los tokens se registran desde la guía del
  panel (hay sesión) en `/api/push/nativo/registrar` y viven en
  `push-nativo.json` (0600) en tu PC.

## Lo que solo puedes hacer tú

1. **Decidir el `appId`** (hoy `es.asistenta.app` de marcador en
   `capacitor.config.json`, `PRODUCT_BUNDLE_IDENTIFIER` y `applicationId`):
   es permanente en ambas tiendas. Si lo cambias, cambia los tres sitios y
   `PA_APNS_BUNDLE_ID`, y vuelve a `npx cap sync`.
2. **Apple**: cuenta Apple Developer (99 USD/año), Mac con Xcode 26+,
   capacidad Push Notifications en tu App ID, clave `.p8` APNs y rellenar
   `PA_APNS_*` en el `.env` del PC (sandbox para Xcode, producción para
   TestFlight/App Store). Probar en tu iPhone real: el simulador no recibe
   push VoIP.
3. **Android/Firebase**: proyecto Firebase tuyo, `google-services.json` en
   `android/app/` (ignorado por git), JSON de cuenta de servicio fuera del
   repo y `PA_FCM_CUENTA_SERVICIO` en el `.env`. Compilar en Android Studio
   y probar en tu Android real; en Android 14+ puede tocar conceder el
   permiso de pantalla completa en Ajustes.
4. **Tiendas**: nada publicado ni pagado desde aquí; ver checklist en
   [../docs/movil-nativo-tiendas.md](../docs/movil-nativo-tiendas.md).
