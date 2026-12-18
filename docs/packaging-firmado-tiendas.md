# Packaging firmado y tiendas: preparado, bloqueado en cuentas

Lo que hay hoy: instalador NSIS de Windows sin firmar con huella
SHA-256 publicada ([app-windows.md](app-windows.md)) y cáscara
Capacitor en `movil/` sin publicar
([movil-nativo-tiendas.md](movil-nativo-tiendas.md)). Este documento es
el camino preparado para firmar y publicar, con los bloqueos dichos en
voz alta: **nada de esto está firmado ni publicado**, y no puede estarlo
sin cuentas y pagos del dueño.

## Windows: firma Authenticode, MSIX e Inno Setup

`scripts/windows-app/firmar.mjs` deja listo el paso de firma:

```sh
npm run firmar:plan   # dice si se puede firmar y qué falta, sin firmar nada
```

- Sin `PA_FIRMAR=1` exacto y sin `PA_SIGN_CERT_THUMBPRINT` (huella de un
  certificado Authenticode de una CA o de Azure Trusted Signing,
  instalado en el almacén de certificados de Windows) el plan es
  **bloqueado** y el script se niega a firmar. La clave privada nunca
  pasa por la línea de comandos ni por el repo: solo certificado del
  almacén (`signtool /sha1 <huella> /fd SHA256 /tr <timestamp>`).
- `renderAppxManifest()` genera el `AppxManifest.xml` de MSIX desde la
  versión; la identidad (`Name`/`Publisher`) la asigna la Microsoft
  Store al registrar la app en la cuenta del dueño: con los marcadores
  actuales el paquete no se puede publicar.
- `renderInnoScript()` genera el `.iss` de Inno Setup equivalente al
  NSIS actual (carpeta por usuario, sin administrador, conserva `.env`
  y datos), por si se cambia de instalador sin mantener dos scripts a
  mano.

Bloqueo real: el certificado. Es una cuenta y un pago (CA o Azure
Trusted Signing) a nombre del dueño; hasta entonces SmartScreen seguirá
avisando y la comprobación honesta sigue siendo la huella SHA-256.

## Google Play (AAB) y TestFlight

`scripts/tiendas/pipeline.mjs` deja escritos los comandos exactos y sus
bloqueos:

```sh
npm run tiendas:plan  # AAB y TestFlight: listo o bloqueado, y por qué
```

- Sin `PA_TIENDAS=1` exacto no se construye nada para tiendas.
- **AAB**: exige `movil/android` generado (`cap add android`), la clave
  de subida fuera del repo (`PA_UPLOAD_KEYSTORE`, `PA_UPLOAD_KEY_ALIAS`
  y las contraseñas solo por entorno) y la cuenta de Play Console del
  dueño (25 USD una vez; ver costes y prueba cerrada de 12 testers en
  [movil-nativo-tiendas.md](movil-nativo-tiendas.md)).
- **TestFlight**: exige macOS con Xcode (desde Linux/Windows no hay
  build de iOS honesto), `movil/ios` generado, `PA_APPLE_TEAM_ID` de la
  cuenta Apple Developer del dueño (99 USD/año) y la clave de API de
  App Store Connect fuera del repo.

Bloqueos reales: cuentas de tienda, clave de subida, Mac con Xcode y la
decisión del `appId` permanente. El pipeline comprueba todo eso antes
de lanzar un solo comando y nunca imprime un secreto.

## Lo que no se hace sin orden del dueño

Crear cuentas, pagar certificado/tiendas, firmar, publicar en
Microsoft Store/Google Play/App Store ni subir a TestFlight. Todo eso
es suyo; el código solo deja el camino comprobable.
