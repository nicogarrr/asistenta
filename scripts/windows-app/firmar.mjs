// Firma de Windows, MSIX e Inno Setup: PREPARADO, no firmado.
//
// Hoy el instalador es NSIS sin firmar (build-installer.mjs) y la huella
// SHA-256 es la comprobación que se pide al usuario (docs/app-windows.md).
// Firmar de verdad exige un certificado Authenticode de una CA (o Azure
// Trusted Signing) a nombre de una persona/empresa: eso es una cuenta y
// un pago del dueño, no algo que este repo pueda inventar. Este módulo
// deja el camino listo y honesto:
//
// - `planFirma(env)`: dice si se puede firmar y, si no, qué falta
//   exactamente (interruptor, certificado, herramienta). Sin
//   PA_FIRMAR=1 exacto y sin huella de certificado en el almacén de
//   Windows, el plan es «bloqueado» y no se firma nada.
// - Solo certificado del almacén (signtool /sha1 <huella>): la clave
//   privada nunca pasa por argv ni por el repo. Un .pfx con contraseña
//   en la línea de comandos queda descartado a propósito.
// - `renderAppxManifest` / `renderInnoScript`: manifiestos MSIX e Inno
//   Setup generados desde los mismos datos que el NSIS (versión, nombre,
//   carpeta), para cuando haya certificado y se quiera publicar en la
//   Microsoft Store o cambiar de instalador sin reescribir a mano.
//
// Uso: node scripts/windows-app/firmar.mjs --plan
//      PA_FIRMAR=1 PA_SIGN_CERT_THUMBPRINT=<huella> node scripts/windows-app/firmar.mjs <exe>
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Servidor de sellado de tiempo RFC 3161 por defecto (DigiCert). */
export const TIMESTAMP_URL = 'http://timestamp.digicert.com';

/**
 * ¿Se puede firmar con este entorno? Devuelve los bloqueos en palabras:
 * vacío = listo. Nunca mira el valor de ningún secreto, solo si la
 * huella tiene forma de huella SHA-1 (40 hex).
 */
export function planFirma(env = process.env, platform = process.platform) {
  const bloqueos = [];
  if (env.PA_FIRMAR !== '1') {
    bloqueos.push('PA_FIRMAR no es «1» exacto: la firma viene apagada por defecto.');
  }
  const huella = (env.PA_SIGN_CERT_THUMBPRINT ?? '').replace(/\s/g, '');
  if (!huella) {
    bloqueos.push(
      'Falta PA_SIGN_CERT_THUMBPRINT: hace falta un certificado Authenticode ' +
        '(CA o Azure Trusted Signing, cuenta y pago del dueño) instalado en el ' +
        'almacén de certificados de Windows. Sin certificado no hay firma.',
    );
  } else if (!/^[0-9a-fA-F]{40}$/.test(huella)) {
    bloqueos.push('PA_SIGN_CERT_THUMBPRINT no tiene forma de huella SHA-1 (40 hexadecimales).');
  }
  if (platform !== 'win32') {
    bloqueos.push(
      `signtool solo corre en Windows (esto es ${platform}): firma en el PC de Windows o en un runner windows.`,
    );
  }
  return { listo: bloqueos.length === 0, bloqueos, huella: huella || null };
}

/** Argumentos de signtool para firmar con el certificado del almacén. */
export function argumentosSigntool(archivo, huella, timestampUrl = TIMESTAMP_URL) {
  return [
    'sign',
    '/sha1',
    huella,
    '/fd',
    'SHA256',
    '/tr',
    timestampUrl,
    '/td',
    'SHA256',
    '/d',
    'Asistenta',
    archivo,
  ];
}

/** Argumentos para verificar una firma ya hecha (lo que mira SmartScreen). */
export function argumentosVerificar(archivo) {
  return ['verify', '/pa', '/v', archivo];
}

const xml = (v) =>
  String(v)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

/**
 * AppxManifest.xml para empaquetar como MSIX. La identidad (Name y
 * Publisher) la asigna la Microsoft Store al registrar la app: los
 * valores de marcador hay que sustituirlos por los de la cuenta del
 * dueño; con marcadores el paquete no se puede publicar.
 */
export function renderAppxManifest({
  version,
  identityName = 'Asistenta.Asistenta',
  publisher = 'CN=Asistenta',
  displayName = 'Asistenta',
}) {
  const versionMsix = /^\d+\.\d+\.\d+$/.test(version) ? `${version}.0` : version;
  return `<?xml version="1.0" encoding="utf-8"?>
<Package
  xmlns="http://schemas.microsoft.com/appx/manifest/foundation/windows10"
  xmlns:uap="http://schemas.microsoft.com/appx/manifest/uap/windows10"
  xmlns:rescap="http://schemas.microsoft.com/appx/manifest/foundation/windows10/restrictedcapabilities"
  IgnorableNamespaces="uap rescap">
  <Identity Name="${xml(identityName)}" Publisher="${xml(publisher)}" Version="${xml(versionMsix)}" ProcessorArchitecture="x64" />
  <Properties>
    <DisplayName>${xml(displayName)}</DisplayName>
    <PublisherDisplayName>${xml(displayName)}</PublisherDisplayName>
    <Logo>assets\\StoreLogo.png</Logo>
  </Properties>
  <Dependencies>
    <TargetDeviceFamily Name="Windows.Desktop" MinVersion="10.0.17763.0" MaxVersionTested="10.0.26100.0" />
  </Dependencies>
  <Resources>
    <Resource Language="es-ES" />
  </Resources>
  <Applications>
    <Application Id="Asistenta" Executable="app\\node\\node.exe" EntryPoint="Windows.FullTrustApplication">
      <uap:VisualElements DisplayName="${xml(displayName)}" Description="Asistente personal siempre encendido"
        BackgroundColor="transparent" Square150x150Logo="assets\\Square150x150Logo.png"
        Square44x44Logo="assets\\Square44x44Logo.png" />
    </Application>
  </Applications>
  <Capabilities>
    <rescap:Capability Name="runFullTrust" />
    <Capability Name="internetClient" />
  </Capabilities>
</Package>
`;
}

/**
 * Script de Inno Setup (.iss) equivalente al instalador NSIS actual:
 * misma carpeta por usuario, sin administrador, conservando .env y
 * datos al actualizar. Generado, no mantenido a mano en dos sitios.
 */
export function renderInnoScript({ version, stageDir = 'var\\instalador' }) {
  return `; Generado por scripts/windows-app/firmar.mjs — no editar a mano.
; Equivalente Inno Setup del instalador NSIS (asistenta.nsi).
#define AppName "Asistenta"
#define AppVersion "${version}"

[Setup]
AppId={{8E2B7C41-6A5D-4E2F-9B31-000000000001}
AppName={#AppName}
AppVersion={#AppVersion}
DefaultDirName={localappdata}\\Asistenta
PrivilegesRequired=lowest
OutputDir=var
OutputBaseFilename=Asistenta-Instalador-{#AppVersion}
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
; La firma la aplica signtool después (firmar.mjs); Inno no firma solo.

[Files]
Source: "${stageDir}\\app\\*"; DestDir: "{app}\\app"; Flags: recursesubdirs ignoreversion
Source: "${stageDir}\\node\\*"; DestDir: "{app}\\node"; Flags: recursesubdirs ignoreversion

[Icons]
Name: "{autoprograms}\\Asistenta"; Filename: "wscript.exe"; Parameters: """{app}\\app\\scripts\\windows-app\\asistenta.vbs"""
Name: "{autoprograms}\\Configurar Asistenta"; Filename: "{app}\\node\\node.exe"; Parameters: """{app}\\app\\scripts\\windows-app\\configurar.mjs"""

[Run]
Filename: "{app}\\node\\node.exe"; Parameters: """{app}\\app\\scripts\\windows-app\\configurar.mjs"""; Description: "Configurar Asistenta ahora"; Flags: postinstall nowait skipifsilent
`;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const plan = planFirma();
  if (process.argv.includes('--plan') || process.argv.length < 3) {
    if (plan.listo) {
      console.log('Firma lista: PA_FIRMAR=1 y certificado en el almacén de Windows.');
    } else {
      console.log('Firma BLOQUEADA (preparada, no firmada). Falta:');
      for (const b of plan.bloqueos) console.log(`- ${b}`);
    }
    process.exit(plan.listo ? 0 : 1);
  }
  const archivo = process.argv[2];
  if (!plan.listo) {
    console.error('No firmo:');
    for (const b of plan.bloqueos) console.error(`- ${b}`);
    process.exit(1);
  }
  if (!existsSync(archivo)) {
    console.error(`No existe ${archivo}: construye antes el instalador.`);
    process.exit(1);
  }
  const r = spawnSync('signtool', argumentosSigntool(archivo, plan.huella), { stdio: 'inherit' });
  process.exit(r.status ?? 1);
}

export const __dirname = dirname(fileURLToPath(import.meta.url));
