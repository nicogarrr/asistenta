# Aislamiento de credenciales

Qué impide hoy que una contraseña, un token o una clave de Asistenta acabe donde no debe: el
chat, el modelo, el registro, un proceso hijo o una web. Escrito leyendo el código de `main`; cada
fila cita el fichero que lo hace y el test que lo fija. Si una fila no tiene test, lo dice.

Amenazas que cubre: (1) una web, un correo o un documento con instrucciones escondidas
(prompt injection) que intentan sacar un secreto; (2) el propio modelo equivocándose (imprimir
el entorno, leer un fichero de claves, escribir una contraseña en el sitio equivocado);
(3) un programa externo que registra su entorno o falla con un volcado.
No cubre: alguien con acceso a tu cuenta de Windows o Linux, ni el proveedor del modelo
(ver «Límites»).

## 1. Dónde viven los secretos

| Qué | Cómo | Código | Test |
|---|---|---|---|
| Vault en Windows | AES-256-GCM con una clave aleatoria envuelta con DPAPI (ligada a tu usuario y a este PC). Sin recuperación a propósito. | `src/vault.ts` | `test/vault-dpapi-damaged.test.ts`, `test/vault-atomic-failure.test.ts` | <!--k:dpapi-->
| Vault portátil (Linux, macOS, Docker) | Variables `PA_SECRET_*` y, opcional, un JSON de secretos. Si el fichero es legible por otros usuarios se rechaza (`chmod 600`). Se escribe con modo 0600 y de forma atómica. | `src/vault.ts` | `test/vault-portable.test.ts`, `test/vault-portable-hand-edited.test.ts` | <!--k:chmod-->
| Entrada de un secreto | `pa vault set-stdin <clave>`: te lo pide sin que se vea y no queda en el historial (`pa vault set <k> <v>` existe, pero deja el valor en el historial de la terminal). | `src/vault-stdin.ts` | `test/cli-vault-castellano.test.ts` | <!--k:set-stdin-->

## 2. Lo que el modelo no puede leer

| Qué | Cómo | Código | Test |
|---|---|---|---|
| Leer el vault, la base de aprobaciones o el `.env` con las herramientas `read` y `write` | Denegado siempre (no es una pregunta). El fichero de secretos del vault portátil también, esté donde esté (`PA_SECRETS_FILE`). | regla `deny-read-secrets` en `src/permissions.ts` | `test/gate-portable-secrets-file.test.ts`, `test/permissions.test.ts` | <!--k:secrets.json-->
| Leer ese fichero de secretos **por el shell** (`cat $PA_SECRETS_FILE`, `type secrets.json`, `cat <ruta>`, `%PA_SECRETS_FILE%`, nombre suelto) | **Pregunta siempre**, también con control total, sin ventana de aprobación y aunque la orden parezca de solo lectura. No se deniega: tú decides con la orden exacta delante. Solo cubre órdenes que nombran el fichero; ver límite 1. | `ask-credential-file` y `secretFiles` en `src/permissions.ts`, `secretFilePaths` en `src/daemon/gate.ts` | `test/gate-secrets-file-shell.test.ts` | <!--k:PA_SECRETS_FILE-->
| `pa vault get`, `pa cuentas copiar` y `exportar` desde el shell del modelo | Denegado siempre, también con control total y también tecleado en una terminal. | regla `deny-secret-cli` en `src/permissions.ts` | `test/gate-secret-cli.test.ts` | <!--k:vault-->
| La misma orden escondida (codificada, construida en una variable, escrita en un script) | Denegada: si no se puede saber qué saca, no corre. | regla `deny-hidden-cli` en `src/permissions.ts` | `test/gate-hidden-cli.test.ts`, `test/gate-script-files.test.ts`, `test/gate-shell-escapes.test.ts` | <!--k:base64-->
| Un shell que lee un almacén de credenciales (`id_rsa`, `vault.enc`, `secrets.json`, `Login Data`) | Pregunta siempre. No hay opción para aprobarlo de forma automática ni con control total. | regla `ask-credential-file` en `src/permissions.ts` | `test/fullcontrol.test.ts` | <!--k:id_rsa-->

## 3. Procesos hijos y shell sin credenciales en el entorno

| Qué | Cómo | Código | Test |
|---|---|---|---|
| El shell del modelo (`printenv`, `Get-ChildItem env:`) | Corre con el entorno del daemon sin las variables con nombre de credencial (TOKEN, SECRET, PASSWORD, API_KEY, COOKIE…). PATH, TEMP y demás pasan. | `shellEnv()` en `src/tools/shell.ts`, `src/child-env.ts` | `test/shell-env-secrets.test.ts` | <!--k:printenv-->
| ffmpeg, yt-dlp, conversores de libros, voz, OCR, TV | Lo mismo con `childEnv()`. | `src/child-env.ts` | `test/child-env-secrets.test.ts` | <!--k:secret-->
| Sandbox opcional del shell (`PA_SHELL_SANDBOX=docker`) | Contenedor desechable: sin red, raíz de solo lectura, sin capacidades, solo la carpeta de trabajo. Sin docker no cae al PC: rechaza. Está **apagado por defecto**. | `src/tools/shell-sandbox.ts` | `test/shell-sandbox.test.ts` | <!--k:docker-->

## 4. Navegador: la contraseña se escribe por nombre, el modelo no la ve

| Qué | Cómo | Código | Test |
|---|---|---|---|
| `fill` con `secret_key` (`site:<dominio>:<campo>`) | El modelo da solo el nombre; el valor sale del vault dentro de la herramienta. No admite `text` a la vez. | `src/tools/browser.ts` | `test/gestor-login.test.ts` | <!--k:secret_key-->
| Atado al sitio | Antes de tocar el vault se comprueba que la página es ese dominio (o un subdominio suyo); otro origen se rechaza sin escribir nada. Se vuelve a comprobar dentro de la página (cambio de frame entre medias aborta). | `src/tools/browser.ts`, `src/gestor/login.ts` | `test/gestor-login.test.ts` | <!--k:origen-->
| Canal cerrado | La respuesta es un mensaje fijo de un conjunto cerrado y los detalles van en lista blanca. Un error que cita el valor sale como error genérico; un fragmento del valor no atraviesa. | `src/tools/browser.ts` | `test/gestor-login.test.ts` | <!--k:allowlist-->
| Lo que el modelo lee de la página | El «snapshot» enmascara campos de contraseña, tarjeta, código de un solo uso y ocultos (`[sensible]`, `value="***"`). | `src/browser/scan-page.js` | `test/browser-snapshot-secrets.test.ts` | <!--k:sensible-->
| Aprobación | Cualquier `fill` con `secret_key` pregunta, también el usuario, también con control total. | regla `ask-credential-field` en `src/permissions.ts` | `test/gestor-login.test.ts` | <!--k:secret_key-->

## 5. Registro, errores y mensajes

| Qué | Cómo | Código | Test |
|---|---|---|---|
| Registro (`log/*.jsonl` y consola) | Se tapan los campos con nombre de secreto (`token`, `password`, `apiKey`, `cookie`, `cvv`, `clave`…) y los formatos reconocibles (token de bot de Telegram, `AIza…`, `Bearer …`, `clave=valor`). | `src/log.ts` | `test/log-redact-keys.test.ts`, `test/log-redaction-tokens.test.ts`, `test/log-redact-es.test.ts` | <!--k:redact-->
| Errores de procesos hijos | La línea de órdenes de un hijo que falla (puede llevar texto privado) se quita antes de registrarse, también si el error viene re-envuelto. | `src/log.ts` | `test/log-rewrapped-child-error.test.ts`, `test/log-child-error-cmd.test.ts` | <!--k:Command failed-->
| Registro de acciones (auditoría) | Pasa por el mismo tapado. | `src/audit/log.ts` | `test/audit-log-redact.test.ts` | <!--k:redact-->
| Texto de una aprobación | Enseña la acción exacta sin enmascarar lo que corre: un comando o texto que el tapado alteraría se deniega en vez de mostrarse tapado, y teclear un secreto (`type` con `secret: true`) se deniega. El tapado queda solo como red de seguridad para el motivo, no como protección de datos. | `src/approval-text.ts` | `test/approval-text.test.ts` | <!--k:redact-->
| Correo | Los errores de IMAP (que pueden citar el `LOGIN`) se tapan antes de registrarse. | `src/mail/types.ts`, `src/mail/client.ts` | `test/mail-types.test.ts` | <!--k:redact-->

## 6. Que no salga: contenido externo y exfiltración

| Qué | Cómo | Código | Test |
|---|---|---|---|
| Tras leer contenido externo | La conversación queda marcada; mientras tanto ningún permiso guardado cubre acciones que no sean de solo lectura y se pide aprobación expresa. Caduca a los 30 min o con tu siguiente mensaje. | `src/permissions.ts`, `docs/taint-gate.md` | `test/taint-gate.test.ts`, `test/e2e-taint.test.ts` | <!--k:taint-->
| Tras leer algo privado | Una petición saliente a un host nuevo que lleva datos (query, ruta larga, usuario en la URL, subdominio largo) pregunta enseñando la URL completa. Solo endurece. | `src/egress-taint.ts` | `test/egress-taint-gate.test.ts`, `test/prop-egress-taint.test.ts` | <!--k:taint-->
| Eco de lo leído | Un trozo literal de algo privado ya leído (correo, etc.) que aparece en una búsqueda, la tienda, un argumento MCP o un `fill` del navegador pregunta antes de salir. | `src/egress-taint.ts` | `test/egress-echo-browser-fill.test.ts`, `test/egress-echo-mcp-args.test.ts`, `test/egress-echo-search.test.ts` | <!--k:correo-->

## 7. Cuentas conectadas (`/conexiones`)

| Qué | Cómo | Código | Test |
|---|---|---|---|
| Token pegado en el chat | Se reconoce por su forma (GitHub, Google, claves `sk-`, Slack, AWS, claves privadas, contraseña de aplicación junto a su nombre) y el mensaje se corta ANTES de registrarlo o dárselo al modelo. El aviso es texto fijo, no repite el token y manda a la terminal. | `src/conexiones/token-pegado.ts` | `test/conexiones-token-pegado.test.ts` | <!--k:github_pat-->
| Enmascarado de punta a punta | El token no sale en la terminal, ni en el chat (panel y herramienta), ni en el log, ni en errores, ni en disco fuera del almacén de secretos; tras revocar no sale ninguna llamada. | `src/conexiones/ficha.ts`, `src/conexiones/persistencia.ts` | `test/conexiones-e2e-enmascarado.test.ts`, `test/conexiones-persistencia.test.ts` | <!--k:TOKEN-->
| Gmail: solo lectura y solo bajo petición | La contraseña de aplicación va al vault local; el buzón se abre en solo lectura (`EXAMINE`, `readOnly: true` en `src/mail/client.ts`) y pide solo `UID FLAGS ENVELOPE`, sin el mensaje completo (`source`), así que el cuerpo no se descarga; devuelve remitente, asunto y fecha, nunca cuerpo, destinatarios ni adjuntos; el servidor es siempre el de Gmail. | `src/conexiones/gmail.ts`, `src/mail/client.ts` | `test/conexiones-gmail-imap.test.ts`, `test/conexiones-gmail.test.ts` | <!--k:EXAMINE-->
| Revocar | Tras revocar, ninguna llamada sale; el uso queda registrado sin secretos. | `src/conexiones/ficha.ts` | `test/conexiones-revocar.test.ts`, `test/conexiones-historial.test.ts` | <!--k:revoc-->

## Límites conocidos (lo que esto NO garantiza)

1. **Mismo usuario del sistema.** El vault portátil y `PA_SECRET_*` protegen contra otros
   usuarios y contra los hijos, no contra un proceso que corra como tú. Un shell que tú
   apruebes podría leer el fichero de secretos: preguntar solo está garantizado cuando la orden
   *nombra* el fichero (sección 2); una orden que lo alcance sin nombrarlo (`cat *.json` en su
   carpeta, un script que lo abre, una ruta construida) no se reconoce por el texto. Con
   control total esas órdenes corren **sin enseñarse ni preguntar**; lo único que queda es el
   sandbox de docker, que está **apagado por defecto**. Además, un fichero de secretos con
   nombre de 4 caracteres o menos (`a.js`) solo se detecta si la orden lleva la ruta completa;
   desde 5 caracteres basta el nombre suelto. En sentido contrario, `secrets.json` y
   `PA_SECRETS_FILE` preguntan en cualquier herramienta cuyos argumentos los nombren (más
   preguntas, nunca menos).
2. **El daemon guarda los secretos en memoria y, en el modo portátil, en su propio entorno.**
   Los hijos y el shell reciben el entorno ya limpio; el proceso principal no.
3. **Lo que escribes en el chat llega al proveedor del modelo.** Si pegas una clave en la
   conversación, ya salió. Los secretos se dan por `pa vault set-stdin`, no por el chat.
4. **Reconocimiento por forma.** El tapado de logs y mensajes reconoce nombres de campo y
   formatos conocidos; una clave con otro formato dentro de un texto libre no se puede inferir.
5. **Tras escribir, la web ve la contraseña.** La atadura al dominio impide escribirla en otra
   página, pero la página correcta, y su JavaScript, reciben lo que se teclea (es lo que hace
   un gestor de contraseñas).
6. **Sesiones del navegador.** Las cookies del perfil con sesión iniciada no están en el vault y
   no las cubre este documento; las páginas privadas conocidas (correo, nube) marcan el turno
   como privado (sección 6), pero no es un listado completo de la web.
7. **Las aprobaciones son del dueño.** Todo lo anterior que «pregunta» depende de que lo leas;
   el texto de la pregunta enseña el argumento exacto precisamente por eso.
8. **Las conexiones de cuentas** (sección 7) dan por filtrado un token que llegue por el chat y lo
   dicen; no pueden deshacer que ya pasara por los servidores del chat.
