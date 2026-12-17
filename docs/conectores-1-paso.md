# Conectar una app desde Telegram y el PC

En el chat privado del dueño: **/conexiones → Conectar una app → GitHub,
Gmail, Calendario, Drive o Telegram (bot)**. Elegir una app no accede a tus
cuentas. La autorización se completa en el PC. No pegues claves en el chat.

1. Sigue la guía de la app en el PC. Para GitHub, por ejemplo, usa
   `pa conexiones conectar github dueño/repo` con un token de solo lectura.
2. Pulsa **Ya lo he hecho** para actualizar las fichas locales. No abre la
   bóveda, no autoriza nada y no comprueba el acceso en el proveedor.
3. **Probar lectura** consulta solo la ficha elegida. GitHub pide hasta una
   PR abierta del primer repositorio; Gmail por IMAP, hasta una cabecera;
   las API de Google, un contador o el tipo de lista. El bot de Telegram
   solo se identifica con `getMe`: no comprueba la recepción de mensajes.
   No se publican correos, títulos ni contenido en el chat. La prueba puede
   renovar un token de acceso existente, pero no pide permisos nuevos.
   El botón es de un solo uso y caduca a los dos minutos. Si se actualizan
   las credenciales, vuelve a abrir la ficha para obtener un botón nuevo.
4. Si necesitas acceder de nuevo, sigue **Cómo reconectar**. **Desconectar…**
   pide confirmación para quitar la ficha local. No equivale necesariamente
   a retirar el permiso en el proveedor.

Para el detalle, consulta [conectores-oauth.md](conectores-oauth.md),
[conectores-reales.md](conectores-reales.md) y [google.md](google.md).

## Los dos flags (no son lo mismo)

| Flag exacto | Qué abre | Si falta |
| --- | --- | --- |
| `PA_CONECTORES_OAUTH=1` | Consentimiento y lectura Google solo-lectura (Gmail/Calendar/Drive por API) | No se toca red ni bóveda Google |
| `PA_CONECTORES_REALES=1` | Catálogo unificado, búsqueda en metadatos y propuestas de escritura (sin ejecutor) | No se lee Drive/mensajería ni se propone nada |

Solo vale el valor exacto `1` («true»/«sí» no encienden). Ponlos en el `.env`
del PC y reinicia Asistenta (`pa restart`). Encender un flag **no conecta
ninguna cuenta**: cada consentimiento sigue siendo un paso tuyo.

## Google (Gmail, Calendar, Drive) — una vez, en el PC

1. En [Google Cloud Console](https://console.cloud.google.com), tu proyecto
   «Asistenta» (créalo si no existe): «APIs y servicios» → «Biblioteca» →
   habilita solo las API que vayas a usar: **Gmail API**, **Google Calendar API**
   o **Google Drive API**.
2. Configura la pantalla de consentimiento. Para probar con tu cuenta no
   tienes que publicar la app: añádete como usuario de prueba. En proyectos
   externos en pruebas, el permiso de estas API
   [caduca a los siete días](https://developers.google.com/identity/protocols/oauth2#expiration).
3. «Credenciales» → «ID de cliente de OAuth» tipo **App de escritorio** →
   descarga el JSON. Si ya conectaste Google antes, este cliente ya existe y
   te saltas el paso.
4. Si no está guardado, usa `pa google importar "C:\ruta\al\client_secret.json"`
   en el PC. Solo guarda el cliente, sin navegador ni permisos.
5. Pon `PA_CONECTORES_OAUTH=1` en el `.env`, reinicia y elige qué leer.
   Si quieres varias funciones, nómbralas juntas, por ejemplo
   `pa conexiones oauth conectar gmail drive`. Para una sola:
   - `pa conexiones oauth conectar gmail` → `gmail.readonly`
   - `pa conexiones oauth conectar calendario` → `calendar.readonly`
   - `pa conexiones oauth conectar drive` → `drive.readonly`

   Comprueba que sea tu cliente y tu cuenta. Si ya tenías otro permiso,
   [indica también las funciones que quieres conservar](google.md#si-ya-tenías-otro-permiso).
6. Para la prueba de Drive en el panel o la búsqueda unificada de metadatos,
   añade `PA_CONECTORES_REALES=1` y reinicia. No hace falta para probar Gmail
   o Calendario desde el panel.
7. Comprueba el consentimiento guardado con `pa conexiones oauth`. Tanto el
   diagnóstico como la ficha son locales: para comprobar el acceso actual,
   pulsa **Probar lectura** en el panel. Gmail OAuth no entra en la búsqueda
   unificada de cabeceras IMAP. Drive necesita los dos flags.

Revocar: usa **Desconectar…** en la ficha o `pa conexiones desconectar <id>`
en el PC. Las fichas vinculadas a Google no guardan un token propio. Para
retirar el permiso compartido de todas las apps de Google, usa
`pa google desconectar` y revisa los
[permisos de Google](https://myaccount.google.com/permissions). Si cambias
los flags en el archivo de configuración, reinicia Asistenta.

## Telegram — bot principal y bot de mensajería

**Bot principal (tu canal con Asistenta).** Si ya hablas con ella por Telegram,
ya está hecho y no necesitas nada de esta sección. Si no:

1. En Telegram, con el perfil verificado de **@BotFather**: `/newbot`, nombre
   y usuario del bot. Te da un token (formato `123456:ABC…`).
2. En el PC, guarda el token en la bóveda **sin pegarlo en el chat ni como
   argumento**: `pa vault set-stdin telegram:botToken` y pégalo en esa
   terminal privada. Tu ID numérico de Telegram va en
   `telegram:allowedUserIds` (mismo método).
3. Reinicia y comprueba con `pa doctor`: la línea de Telegram debe decir que
   el token está guardado y confirmado.

**Bot de mensajería (ficha de solo metadatos).** Ya está cableado: la ficha
`mensajeria` (canal/chat/fecha, nunca el texto) lee un **segundo bot propio**
de BotFather (0 €) con `getUpdates` sin confirmar, para no consumir las
actualizaciones del canal principal. Pasos exactos, en el PC:

1. @BotFather → `/newbot` (otro nombre/usuario, distinto del principal).
2. `.env`: `PA_CONECTORES_REALES=1` y reinicia (sin el flag exacto el comando
   se niega antes de pedir el token y sin tocar red).
3. `pa conexiones conectar mensajeria` → pega el token sin eco (o por pipe
   con `--si`); se prueba con `getMe`, te dice qué podrá y qué no, y solo con
   tu sí guarda la ficha. Añade el bot a los chats que quieras vigilar: sin
   mensajes recibidos no hay metadatos que enseñar.
4. Comprueba con la búsqueda unificada (`conexiones_leer` acción `buscar`):
   la fuente `mensajeria` debe salir `ok`. Si Telegram dice que el bot ya
   está en uso (409), ese token es del canal principal o tiene webhook: crea
   uno dedicado de verdad.

WhatsApp queda fuera de esta ficha: la API oficial exige cuenta de empresa
verificada y cobra por conversación (canal tras `PA_WHATSAPP_CANAL=1`, ver
[mensajeria.md](mensajeria.md)).

## Lista exacta de lo que solo puedes hacer tú

- [ ] Google (solo si lo usas): habilita las API elegidas. Si aún no tienes
  el cliente guardado, descarga el JSON de escritorio e impórtalo en el PC:
  `pa google importar "C:\ruta\al\client_secret.json"`. Aún no has dado acceso.
- [ ] Activa `PA_CONECTORES_OAUTH=1` para Google en el panel. Para Drive,
  añade `PA_CONECTORES_REALES=1`. Reinicia Asistenta si has hecho cambios.
- [ ] Ejecuta solo el comando de las funciones elegidas en el paso 5,
  revisa el permiso en el navegador y pulsa **Probar lectura** en la ficha.
- [ ] Telegram (solo si el bot principal no existe): `/newbot` en BotFather y
  token + tu ID a la bóveda con `pa vault set-stdin` (0 €).
- [ ] Mensajería metadatos (opcional): segundo `/newbot` dedicado +
  `PA_CONECTORES_REALES=1` + `pa conexiones conectar mensajeria` (0 €).
- [ ] Decisión sin gasto: dejar los flags encendidos tras la prueba de
  lectura del paso 7, o apagarlos.

Nada de esto crea cuentas de pago ni gasta dinero. Si un paso falla, el
comando dice en castellano qué falta; no se rompe nada por intentarlo.
