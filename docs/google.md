# Elegir qué puede hacer Asistenta con Google

Hazlo en el PC donde se ejecuta Asistenta. **Importar el cliente no conecta ninguna cuenta**. Si ya lo tienes guardado, ve al paso 2.

## 1. Guardar el cliente en el PC una sola vez

1. En [Google Cloud](https://console.cloud.google.com), elige tu proyecto o crea uno. En la biblioteca, habilita solo la API que necesites (tabla de abajo).
2. Configura la pantalla de consentimiento y, si usas el modo de prueba, añade tu cuenta como usuario de prueba. En ese modo el permiso puede caducar a los siete días.
3. En Credenciales, crea un cliente OAuth de tipo **App de escritorio** y descarga el JSON. No sirve el de aplicación web. No lo compartas por chat.
4. Abre una terminal en ese PC y ejecuta:

```powershell
pa google importar "C:\ruta al fichero\client_secret.json"
```

Esto guarda el identificador y el secreto en la bóveda sin abrir el navegador, solicitar permisos ni sustituir la autorización de una cuenta ya vinculada.

## 2. Pedir solo lo que uses

| Si quieres… | Comando en el PC | API |
|---|---|---|
| Consultar la agenda | `pa google conectar calendario` | Google Calendar API |
| Crear, mover o borrar eventos | `pa google conectar editar-calendario` | Google Calendar API |
| Buscar contactos | `pa google conectar contactos` | People API |
| Buscar y leer archivos | `pa google conectar drive` | Google Drive API |
| Consultar Gmail por API | `pa conexiones oauth conectar gmail` con `PA_CONECTORES_OAUTH=1` | Gmail API |

Abre el enlace temporal en el navegador de **ese mismo PC**, comprueba el cliente y la cuenta y acepta solo los permisos elegidos. El permiso de edición no elimina la confirmación de cada cambio en el calendario.

**Si ya usabas Asistenta:** `pa google conectar` y `pa google conectar client_secret.json` ahora piden únicamente lectura de calendario. Para una ruta sin extensión `.json`, usa `importar` y después `conectar`. El comando `/google conectar` del chat conserva el conjunto amplio anterior: usa la terminal para pedir una sola función.

### Si ya tenías otro permiso

La bóveda guarda una autorización compartida. [Google no garantiza la ampliación progresiva en aplicaciones de escritorio](https://developers.google.com/identity/protocols/oauth2/native-app#identify-access-scopes). Por eso no se suman en local los permisos de dos autorizaciones distintas.

- Para conservar el calendario al añadir Drive, escribe `pa google conectar calendario drive`.
- Para combinar dos o tres conectores de lectura, por ejemplo, `pa conexiones oauth conectar gmail drive`. Usa [el modo de solo lectura](conectores-oauth.md) con su interruptor activo.
- Ese modo no admite **editar el calendario** ni **Contactos**. Si ya cuentas con uno de ellos y quieres añadir Gmail, no hay una combinación segura en esta versión. Se mantiene la configuración anterior.
- Si no has nombrado todos los permisos anteriores, el programa se detiene antes de abrir el navegador. Si Google devuelve permisos distintos, no se sustituye la autorización local. No desconectes la cuenta para probar: la retirada afecta a todas sus funciones.

## 3. Comprobar el resultado

`pa google estado` intenta renovar el acceso y muestra los permisos registrados. **No demuestra que se haya leído ningún dato.** Prueba la función elegida, por ejemplo «¿Qué tengo esta semana?» en tu chat privado o las [consultas de los conectores](conectores-oauth.md).

`pa google desconectar` solicita la retirada a Google y borra la autorización local, no el cliente. Comprueba los permisos remotos en [tu cuenta de Google](https://myaccount.google.com/permissions).
