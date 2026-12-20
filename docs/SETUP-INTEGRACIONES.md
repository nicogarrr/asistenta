# Integraciones: lo que tienes que hacer tú (Windows)

Asistenta ya trae el código; cada integración necesita un paso tuyo una sola vez. Si algo falta, Asistenta lo dice en castellano y no se rompe nada.

## 1. Tailscale: el panel y la voz desde el móvil

Sirve para abrir el panel dentro de Telegram (`/panel`) y hablar con Asistenta desde el móvil (`/voz`), estés donde estés, sin abrir puertos del router. Gratis para uso personal.

1. **PC**: descarga e instala Tailscale desde https://tailscale.com/download/windows. Al terminar, pulsa el icono de la bandeja → «Log in» e inicia sesión (por ejemplo con tu cuenta de Google).
2. **Móvil**: instala la app «Tailscale» (App Store / Google Play) e inicia sesión **con la misma cuenta**. Déjala conectada.
3. **Navegador** (en el PC): entra en https://login.tailscale.com/admin/dns y pulsa:
   - «Enable MagicDNS» (si no está ya activo).
   - Más abajo, en «HTTPS Certificates», «Enable HTTPS».
4. **PC**, en una terminal (PowerShell): `tailscale serve --bg 8787` (si cambiaste `PA_WEB_PORT`, pon ese número). La primera vez puede tardar un minuto en sacar el certificado.
5. Escribe `/tailscale` en Telegram. Te dirá el nombre de tu PC (algo como `tu-pc.tu-red.ts.net`) y la línea exacta que falta en `.env`:
   `PA_WEB_ALLOWED_HOSTS=tu-pc.tu-red.ts.net`
   Pégala en el `.env` de Asistenta y reinicia Asistenta (en una terminal: `pa restart`).
6. Vuelve a escribir `/tailscale`: todo debe salir con ✅. Ahora `/panel` te da el botón «📱 Abrir panel».
7. **Voz desde el móvil**: escribe `/voz` y pulsa «🎙️ Hablar». La primera vez el móvil pide permiso para el micrófono (acéptalo para Telegram). Pulsas, hablas, pulsas otra vez y te contesta en voz alta. Con «Manos libres» corta sola cuando te callas y vuelve a escucharte tras responder. Si Telegram no deja usar el micro en tu móvil, abre `https://tu-pc.tu-red.ts.net/voz` en Chrome o Safari (antes abre el panel una vez allí con tu token).
8. **Llamada en primer plano**: con `PA_VOZ_LIVE=1` en el PC y Asistenta reiniciada, escribe `/llamar` en tu chat privado. Abre la llamada y toca «Hablar». Con «Manos libres» el silencio marca el fin de turno. Mantén Telegram o el navegador en primer plano: no es una llamada del sistema, no mantiene el micrófono con la pantalla bloqueada y no vuelve a enviar una orden al perder conexión. `/voz` queda disponible por HTTP.

Atajo (opcional): en vez de los pasos 5 y 6 puedes poner en `.env` la dirección que te dio `tailscale serve`, por ejemplo
`PA_PANEL_PUBLIC_URL=https://tu-pc.tu-red.ts.net/`
y reiniciar. Con eso `/panel` y `/voz` usan esa dirección directamente y el panel ya acepta ese nombre (no hace falta `PA_WEB_ALLOWED_HOSTS`). Tiene que ser `https://`: Telegram no abre Mini Apps por http.

Notas:
- Por qué Tailscale Serve y no Funnel: la Mini App se abre en el propio móvil (en el iPhone es una vista de Telegram, no un iframe), así que basta con que el móvil tenga Tailscale conectado. Funnel la publicaría en Internet para cualquiera.
- En Telegram Web (web.telegram.org, en el navegador del PC) la Mini App va dentro de un iframe: el panel solo deja enmarcarse a telegram.org; cualquier otra web sigue bloqueada.
- Nunca uses `tailscale funnel`: eso publica el panel en Internet. `/tailscale` avisa si está encendido.
- El panel solo se abre desde tus dispositivos con Tailscale conectado. En el móvil, si no carga, abre la app Tailscale y comprueba que está «Connected».
- Dentro de Telegram entra sin pedir token: Telegram firma que eres tú (solo el dueño del bot).

## 2. Spotify (necesita Spotify Premium)

Con esto le dices «pon Bad Bunny», «pausa», «siguiente», «¿qué suena?», «pon la música en la tele» o `/spotify`. Gratis; el control de la música lo exige Spotify Premium.

1. Entra en https://developer.spotify.com/dashboard con tu cuenta de Spotify (la Premium) y acepta las condiciones.
2. «Create app»:
   - App name: `Asistenta`; App description: `Asistente personal`.
   - Redirect URIs: escribe exactamente `http://127.0.0.1:8888/callback` y pulsa «Add».
   - En «Which API/SDKs are you planning to use?» marca «Web API».
   - Acepta y pulsa «Save».
3. Dentro de la app, «Settings»: copia el **Client ID** (no hace falta el secret).
4. En el PC, abre el `.env` de Asistenta y añade una línea: `PA_SPOTIFY_CLIENT_ID=<el Client ID>`. Guarda y reinicia Asistenta (`pa restart`).
5. Escribe `/spotify conectar` en Telegram **estando en el PC**: se abre el navegador del PC con el permiso de Spotify; pulsa «Aceptar». Te llegará «✅ Spotify conectado».
6. Abre Spotify en el PC o el móvil y dale a play una vez (Spotify necesita un dispositivo encendido). Prueba «pon Coldplay».

Si algo falla:
- «hace falta una cuenta Premium»: la cuenta conectada no es Premium, o tu correo no está en la app → en el dashboard, tu app → «User Management» → añade tu nombre y correo de Spotify.
- «el puerto 8888 está ocupado»: pon `PA_SPOTIFY_REDIRECT_PORT=8889` en `.env` y cambia la Redirect URI de la app a `http://127.0.0.1:8889/callback`.
- `/spotify desconectar` olvida el permiso.

## 3. Google: Calendar (apuntar, mover, borrar), Contactos y Drive

Con esto le dices «apunta dentista el jueves a las 10» (sale en el calendario del móvil), «mueve la ITV al lunes», «¿cuál es el teléfono de Ana?» o «búscame en Drive los apuntes de civil». Cada cambio en el calendario te lo pregunta antes con botones. Gratis.

**A. En Google Cloud (5 min, en el PC):**
1. Entra en https://console.cloud.google.com con tu cuenta y elige tu proyecto «Asistenta» (si no tienes, créalo y sigue también el paso B).
2. «APIs y servicios» → «Biblioteca». Habilita solo lo que necesites: **Google Calendar API** (agenda), **People API** (contactos) o **Google Drive API** (archivos).
3. «APIs y servicios» → «Pantalla de consentimiento de OAuth»: comprueba que está «En producción» (botón «Publicar app»). Si está «En prueba», Google corta el permiso cada 7 días.

**B. Solo si nunca conectaste Google (si ya lo hiciste, salta a C):**
1. «APIs y servicios» → «Credenciales» → «Crear credenciales» → «ID de cliente de OAuth» → tipo «App de escritorio» → «Crear» → «Descargar JSON».
2. En el PC, en una terminal: `pa google importar "C:\Users\<tú>\Downloads\client_secret_….json"`. Solo guarda el cliente, sin solicitar permisos.

**C. Dar permiso solo para lo que necesitas:**
1. En la terminal elige `pa google conectar calendario` (consulta), `pa google conectar editar-calendario` (cambios con confirmación), `pa google conectar contactos` o `pa google conectar drive`.
2. Abre el enlace en ese mismo PC, comprueba la cuenta y revisa los permisos antes de aceptar. Si necesitas varios a la vez, [nómbralos juntos](google.md#si-ya-tenías-otro-permiso).
3. Revisa `pa google estado` y prueba la función en tu chat privado.

Si algo falla:
- «Falta activar la People API» (o Drive/Calendar): repite el paso A.2.
- Para cambiar los permisos, vuelve a C. `pa google desconectar` afecta a toda la conexión de Google.

## 4. GerarAI en el resumen de la mañana (conector opcional)

Con esto el resumen de la mañana añade al final una sección **GerarAI** con tus tesis con novedad o alertas de GerarAI (tu Research OS). Es solo lectura: Asistenta no escribe nada allí. Apagado por defecto.

GerarAI es un conector opcional como Gmail/Calendar: sin él, Asistenta
funciona igual y el resumen sale sin su sección. El endpoint
`GET /api/asistenta/resumen` ya existe en GerarAI (#8440), tras su flag
`ASISTENTA_LECTURA_ENABLED` (apagado por defecto). Sirve
`{ "version": 1, "items": [{ "title", "kind": "alerta" | "novedad", "note", "ticker" }] }`
solo con alertas graves o tesis publicadas esa semana, y exige la firma v2
método+ruta con un secreto **nuevo y distinto** del de `/link` y del de
lectura (`ASISTENTA_RESUMEN_SECRET` allí, `gerarai:resumen-secret` aquí).
La activación completa, con la lectura de tesis/cartera/alertas, está en
[gerarai-prueba-en-vivo.md](gerarai-prueba-en-vivo.md); con `mock` se ven
dos tesis de ejemplo marcadas como `[demo]` sin tocar GerarAI.

**Después, en el PC:**

1. En el `.env` de Asistenta, añade: `PA_GERARAI_URL=https://<tu-gerarai>` (https; en local vale `http://127.0.0.1:<puerto>`), `PA_GERARAI_LECTURA_V2=1` (firma v2; sin ella GerarAI rechaza la firma) y `PA_GERARAI_RESUMEN=1` (o `mock` para ver la sección con datos de ejemplo).
2. Guarda el secreto nuevo en el vault, en una terminal: `pa vault set-stdin gerarai:resumen-secret` y pega el secreto (32+ caracteres al azar, el mismo que GerarAI espera). El valor no queda en el historial.
3. Reinicia Asistenta (`pa restart`). Al día siguiente, si GerarAI devuelve tesis con novedad, salen en la sección **GerarAI** del resumen.

Si algo falla:
- «GerarAI sin URL válida»: revisa `PA_GERARAI_URL` en el `.env`.
- «GerarAI sin secreto en el vault»: repite el paso 2 con `pa vault set-stdin gerarai:resumen-secret`.
- El resumen sale sin la sección y sin error visible: GerarAI está caído, tiene la lectura apagada o respondió algo raro (el log dice el código: 404 flag apagado, 401 firma, 403 sin vínculo, 503 sin secreto en GerarAI). Es a propósito: un conector caído nunca tumba el resumen.
- Si el secreto cambia o se filtra: genera uno nuevo, repite el paso 2 con el mismo nombre y reinicia. No hace falta tocar nada más.
