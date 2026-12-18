// Pipeline de tiendas: AAB (Google Play) y TestFlight (Apple), PREPARADO.
//
// La cáscara Capacitor vive en movil/ y el camino a tiendas está decidido
// en docs/movil-nativo-tiendas.md (costes, checklist, demo para
// revisores). Lo que faltaba era el pipeline en código: qué comandos
// exactos construyen el AAB firmado y el archivo de TestFlight, y qué
// bloquea cada uno hoy. Este módulo lo deja escrito y comprobable:
//
// - Sin PA_TIENDAS=1 exacto no se construye nada para tiendas: publicar
//   es una decisión del dueño (cuentas de 25 USD y 99 USD/año), no un
//   efecto secundario de un script.
// - AAB: exige la plataforma android/ generada (cap add android), la
//   clave de subida fuera del repo (ruta y alias por entorno, contraseñas
//   solo por entorno, nunca en argv ni en ficheros del repo) y Gradle.
// - TestFlight: exige macOS con Xcode, la plataforma ios/ generada y el
//   Team ID de la cuenta Apple Developer del dueño.
// - `planAab` / `planTestFlight` devuelven los bloqueos en palabras y,
//   si no hay ninguno, los comandos exactos. Los tests fijan ese
//   contrato sin necesitar ni Android Studio ni un Mac.
//
// Uso: node scripts/tiendas/pipeline.mjs --plan
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const raiz = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

/**
 * Plan del AAB firmado para Google Play. `existe` inyectable para tests.
 * Las contraseñas de la clave de subida viajan por entorno
 * (PA_UPLOAD_STORE_PASSWORD / PA_UPLOAD_KEY_PASSWORD) al proceso de
 * Gradle; aquí solo se comprueba que están, nunca se leen ni se imprimen.
 */
export function planAab(env = process.env, existe = existsSync, base = raiz) {
  const bloqueos = [];
  if (env.PA_TIENDAS !== '1') {
    bloqueos.push('PA_TIENDAS no es «1» exacto: el pipeline de tiendas viene apagado.');
  }
  if (!existe(join(base, 'movil', 'android'))) {
    bloqueos.push(
      'Falta movil/android: genera la plataforma con `cd movil && npm install && npx cap add android` ' +
        '(Android Studio; ver docs/movil-nativo-tiendas.md).',
    );
  }
  if (!env.PA_UPLOAD_KEYSTORE) {
    bloqueos.push(
      'Falta PA_UPLOAD_KEYSTORE: la clave de subida de Play (cuenta de 25 USD del dueño) ' +
        'vive fuera del repo; perderla bloquea las actualizaciones.',
    );
  } else if (!existe(env.PA_UPLOAD_KEYSTORE)) {
    bloqueos.push('PA_UPLOAD_KEYSTORE apunta a un fichero que no existe.');
  }
  if (!env.PA_UPLOAD_KEY_ALIAS) {
    bloqueos.push('Falta PA_UPLOAD_KEY_ALIAS (alias de la clave de subida).');
  }
  if (!env.PA_UPLOAD_STORE_PASSWORD || !env.PA_UPLOAD_KEY_PASSWORD) {
    bloqueos.push(
      'Faltan PA_UPLOAD_STORE_PASSWORD / PA_UPLOAD_KEY_PASSWORD en el entorno ' +
        '(nunca en el repo ni en la línea de comandos).',
    );
  }
  const comandos =
    bloqueos.length === 0
      ? [
          ['npx', ['cap', 'sync', 'android'], join(base, 'movil')],
          [
            join(base, 'movil', 'android', 'gradlew'),
            ['bundleRelease'],
            join(base, 'movil', 'android'),
          ],
        ]
      : [];
  return {
    listo: bloqueos.length === 0,
    bloqueos,
    comandos,
    artefacto: 'movil/android/app/build/outputs/bundle/release/app-release.aab',
  };
}

/**
 * Plan de TestFlight: archivar con Xcode y subir con altool/notarytool
 * usando una clave de API de App Store Connect del dueño (ruta por
 * entorno). Sin Mac no hay build de iOS: eso no lo arregla ningún script.
 */
export function planTestFlight(
  env = process.env,
  existe = existsSync,
  base = raiz,
  platform = process.platform,
) {
  const bloqueos = [];
  if (env.PA_TIENDAS !== '1') {
    bloqueos.push('PA_TIENDAS no es «1» exacto: el pipeline de tiendas viene apagado.');
  }
  if (platform !== 'darwin') {
    bloqueos.push(
      `TestFlight exige macOS con Xcode (esto es ${platform}): compila en un Mac, ` +
        'no hay forma honesta de hacerlo desde Linux/Windows.',
    );
  }
  if (!existe(join(base, 'movil', 'ios'))) {
    bloqueos.push(
      'Falta movil/ios: genera la plataforma con `cd movil && npm install && npx cap add ios` ' +
        '(Xcode 26+ con Capacitor 8).',
    );
  }
  if (!env.PA_APPLE_TEAM_ID) {
    bloqueos.push(
      'Falta PA_APPLE_TEAM_ID: hace falta la cuenta Apple Developer del dueño (99 USD/año).',
    );
  }
  if (!env.PA_ASC_API_KEY_PATH || !env.PA_ASC_API_KEY_ID || !env.PA_ASC_ISSUER_ID) {
    bloqueos.push(
      'Falta la clave de API de App Store Connect (PA_ASC_API_KEY_PATH / PA_ASC_API_KEY_ID / ' +
        'PA_ASC_ISSUER_ID, fuera del repo) para subir a TestFlight sin teclear contraseñas.',
    );
  }
  const comandos =
    bloqueos.length === 0
      ? [
          ['npx', ['cap', 'sync', 'ios'], join(base, 'movil')],
          [
            'xcodebuild',
            [
              '-workspace',
              join(base, 'movil', 'ios', 'App', 'App.xcworkspace'),
              '-scheme',
              'App',
              '-configuration',
              'Release',
              '-destination',
              'generic/platform=iOS',
              '-archivePath',
              join(base, 'var', 'Asistenta.xcarchive'),
              `DEVELOPMENT_TEAM=${env.PA_APPLE_TEAM_ID}`,
              'archive',
            ],
            base,
          ],
          [
            'xcrun',
            [
              'altool',
              '--upload-app',
              '-f',
              join(base, 'var', 'Asistenta.ipa'),
              '-t',
              'ios',
              '--apiKey',
              env.PA_ASC_API_KEY_ID,
              '--apiIssuer',
              env.PA_ASC_ISSUER_ID,
            ],
            base,
          ],
        ]
      : [];
  return { listo: bloqueos.length === 0, bloqueos, comandos, artefacto: 'var/Asistenta.ipa' };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  for (const [nombre, plan] of [
    ['AAB (Google Play)', planAab()],
    ['TestFlight (Apple)', planTestFlight()],
  ]) {
    if (plan.listo) {
      console.log(`${nombre}: listo. Artefacto: ${plan.artefacto}`);
      for (const [cmd, args, cwd] of plan.comandos) {
        console.log(`  (cd ${cwd}) ${cmd} ${args.join(' ')}`);
      }
    } else {
      console.log(`${nombre}: BLOQUEADO (preparado, no publicado). Falta:`);
      for (const b of plan.bloqueos) console.log(`- ${b}`);
    }
  }
}
