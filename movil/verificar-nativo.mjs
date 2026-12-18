#!/usr/bin/env node
/**
 * Verificación estructural de los proyectos nativos sin Xcode/Android Studio:
 * que existan los ficheros, que el manifiesto/plist declaren permisos y
 * deep-links, y que el proyecto de Xcode referencie el código Swift. No
 * compila nada nativo: eso exige Mac/Android Studio y móvil real.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const raiz = dirname(fileURLToPath(import.meta.url));
const fallos = [];

function exige(ruta, ...trozos) {
  const completa = join(raiz, ruta);
  if (!existsSync(completa)) {
    fallos.push(`falta ${ruta}`);
    return;
  }
  const texto = readFileSync(completa, 'utf8');
  for (const trozo of trozos) {
    if (!texto.includes(trozo)) fallos.push(`${ruta} no contiene «${trozo}»`);
  }
}

exige('capacitor.config.json', '"appId": "es.asistenta.app"', '"webDir": "www"');
exige(
  'android/app/src/main/AndroidManifest.xml',
  'android:scheme="asistenta"',
  'RECORD_AUDIO',
  'MANAGE_OWN_CALLS',
  'USE_FULL_SCREEN_INTENT',
  'BLUETOOTH_CONNECT',
  'AsistentaConnectionService',
  'AsistentaMessagingService',
);
exige(
  'android/app/src/main/java/es/asistenta/app/AsistentaConnectionService.java',
  'extends ConnectionService',
  'onAnswer',
);
exige(
  'android/app/src/main/java/es/asistenta/app/PresentadorLlamada.java',
  'addNewIncomingCall',
  'setFullScreenIntent',
  'CAPABILITY_SELF_MANAGED',
);
exige('android/gradle/wrapper/gradle-wrapper.properties', 'distributionUrl');
exige(
  'ios/App/App/Info.plist',
  '<string>asistenta</string>',
  'NSMicrophoneUsageDescription',
  'NSBluetoothAlwaysUsageDescription',
  '<string>voip</string>',
);
exige('ios/App/App/App.entitlements', 'aps-environment');
exige(
  'ios/App/App/AsistentaLlamada.swift',
  'PKPushRegistry',
  'reportNewIncomingCall',
  'allowBluetooth',
);
exige(
  'ios/App/App.xcodeproj/project.pbxproj',
  'AsistentaLlamada.swift in Sources',
  'CODE_SIGN_ENTITLEMENTS = App/App.entitlements',
  'PRODUCT_BUNDLE_IDENTIFIER = es.asistenta.app',
);

if (fallos.length > 0) {
  console.error(`movil nativo: ${fallos.length} problema(s)`);
  for (const fallo of fallos) console.error(`- ${fallo}`);
  process.exit(1);
}
console.log('movil nativo: estructura OK (sin compilar Xcode/Android)');
