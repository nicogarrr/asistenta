# Asistenta como app de Windows

Asistenta se instala como cualquier programa (siguiente, siguiente, listo), corre en segundo plano sin ventanas de consola y tiene un icono junto al reloj. No hace falta tener Node instalado: el instalador lo trae dentro.

## Instalar

1. Descarga el `.exe` y `Asistenta-Instalador.sha256` de la [misma versión en GitHub Releases](https://github.com/nicogarrr/asistenta/releases). Si falta uno, no instales desde esa versión.
2. Antes de abrir el `.exe`, [comprueba su SHA-256](#descargar-el-exe-ya-hecho). El instalador no está firmado, así que SmartScreen puede avisar con «Windows protegió su PC»: no elijas «Ejecutar de todas formas». Si la huella no coincide, el nombre no aparece en el fichero o Windows bloquea la ejecución, no continúes ni desactives la protección. La huella confirma que el archivo coincide con el publicado; no sustituye una firma digital.
3. Elige la carpeta (de serie `%LOCALAPPDATA%\Asistenta`, sin pedir permisos de administrador).
4. Deja marcada «Arrancar Asistenta al encender el PC» si quieres que se encienda sola (usa el mismo arranque automático de siempre: tarea programada y vigilante).
5. Al terminar, «Configurar Asistenta ahora» abre el mismo asistente único que `instalar.bat`: pide el token de Telegram, la clave del modelo, tu nombre y el perfil (Esencial por defecto o Avanzado), guarda tu zona horaria y activa el control del escritorio. Después Asistenta se queda en segundo plano.

En el menú Inicio quedan «Asistenta», «Configurar Asistenta» y «Desinstalar Asistenta». También sale en «Agregar o quitar programas».

Instalar encima de una versión anterior conserva tu `.env`, tus claves y tu memoria.

## El icono junto al reloj

Verde: Asistenta está en marcha y conectada a Telegram. Ámbar: en marcha, pero sin conexión con Telegram (reintenta sola). Rojo: parada o sin dar señales. Clic derecho:

- **Abrir panel**: abre el panel en `http://127.0.0.1:<puerto>/` (solo en este PC, encendido por defecto; `PA_WEB_PORT=0` en el `.env` lo apaga). Se abre ya con su token y el navegador lo recuerda. El icono no lee ni pasa el token.
- **Llamar a Asistenta**: abre la pantalla de voz (`/voz` del panel local) en el navegador de este PC, ya con el token, igual que «Abrir panel». Hablas por el micrófono del PC y Asistenta responde con su voz en esa pestaña: no es una llamada telefónica ni suena en el móvil. El navegador te pedirá permiso de micrófono la primera vez. Si Asistenta está parada o el panel está apagado, el icono lo dice y no abre una página muerta.
- **Abrir Orbit**: arranca Orbit (paneles flotantes sobre tu webcam, ver [orbit.md](orbit.md)) y abre su página en el navegador. Orbit es un servidor local aparte, con su propio token por arranque: el icono lo lanza oculto (`pa orbit --abrir`) y es Orbit quien abre la página. Un segundo clic con Orbit abierto avisa en vez de abrir otro; «Salir» cierra el Orbit que abrió el icono (un `pa orbit` abierto a mano en una consola no se toca, y si ese ya ocupa el puerto, ciérralo con Ctrl+C antes de usar el menú). La cámara y el micrófono los pide el navegador solo si activas la cámara o dictas.
- **Pausar / Reanudar**: la apaga (`pa stop`) o la vuelve a encender.
- **Reiniciar**: la apaga y la enciende.
- **Ver estado**: verde, ámbar o rojo, con el detalle de `pa status`.
- **Ver registro**: abre la carpeta de registros.
- **Salir**: apaga Asistenta y quita el icono.

Si el arranque automático está instalado, el icono enciende Asistenta por su tarea, así el vigilante la sigue cuidando. Doble clic en el icono = «Ver estado».

## Actualizar

La carpeta instalada no viene de git: se actualiza con el instalador que GitHub adjunta a cada versión publicada. En PowerShell:

```
& "$env:LOCALAPPDATA\Asistenta\node\node.exe" "$env:LOCALAPPDATA\Asistenta\app\dist\cli.js" autoupdate now
```

Si hay una versión nueva con instalador y su huella coincide, el comando inicia el instalador en segundo plano. «Instalando» indica que ha arrancado, no que haya terminado. Antes de dar la actualización por hecha, usa «Ver estado» en el icono y comprueba la versión en «Agregar o quitar programas». Si la descarga o la verificación fallan, el comando no inicia la instalación.

### Si la actualización no termina

La copia instalada con `.exe` no tiene un rollback automático de la aplicación. No desinstales ni marques «Borrar también mis datos, claves y configuración» para intentar reparar el arranque. Conserva `.env` (en `app` bajo la carpeta de instalación) y la carpeta de datos (`%USERPROFILE%\.local\share\personal-agent`, o `PA_STATE_DIR` si la cambiaste). No compartas esos archivos. Si necesitas reparar la instalación, verifica el instalador de la versión que quieres recuperar antes de volver a instalar en la misma carpeta. Una versión anterior puede no ser compatible con datos escritos por la nueva: no la reinstales encima sin comprobar esa compatibilidad y tener una copia de seguridad.

## Desinstalar

Desde «Agregar o quitar programas» o «Desinstalar Asistenta». Quita el programa y el arranque con Windows. Tu `.env`, tus claves y tu memoria **se quedan**, salvo que marques «Borrar también mis datos, claves y configuración» (desmarcada de serie).

## Descargar el .exe ya hecho

En [GitHub Releases](https://github.com/nicogarrr/asistenta/releases), busca ambos archivos adjuntos a la misma versión: `Asistenta-Instalador-<versión>.exe` y `Asistenta-Instalador.sha256`. La publicación de la etiqueta no garantiza que los dos archivos ya estén disponibles.

Abre PowerShell en la carpeta de descarga y ejecuta lo siguiente, sustituyendo el nombre del ejemplo por el del archivo descargado:

```powershell
Get-FileHash -Algorithm SHA256 -LiteralPath '.\Asistenta-Instalador-0.2.0.exe'
```

Compara el valor de `Hash` con los 64 caracteres de la línea que lleva exactamente el mismo nombre de archivo en `Asistenta-Instalador.sha256` (las mayúsculas no importan). Si la línea falta o no coincide, no abras el instalador. Esta comprobación confirma que el archivo coincide con la huella publicada, no que esté firmado.

## Construir el .exe (para quien desarrolla)

En Linux o Windows con NSIS (`sudo apt-get install nsis` en Debian/Ubuntu):

```
npm ci
npm run build
npm run build:instalador
```

Sale `var/Asistenta-Instalador-<versión>.exe`. El script baja el Node portable oficial de nodejs.org (versión fija y SHA-256 comprobado) y las dependencias de producción para Windows x64. Nada de esto se sube a git.

## Límites de la llamada y de Orbit en el PC

- La llamada vive en una pestaña del navegador de este PC: si cierras la pestaña, se acaba. No hay llamada entrante ni aviso en el móvil por esta vía.
- Sin micrófono (o sin dar permiso en el navegador) la pantalla de voz no puede oírte; el panel y el texto siguen funcionando.
- Orbit y la llamada solo escuchan en `127.0.0.1`: desde el móvil no se llega por aquí (para el móvil, el panel por Tailscale, ver [panel-remoto.md](panel-remoto.md)).

## Lo que aún no hace

- Dictado: mientras exista `dictado.grabando` en la carpeta de datos, el punto se pone naranja (lo escribe el dictado por voz, `PA_DICTADO=1`, mientras graba). La bandeja solo lo mira cada segundo si el dictado está encendido (`dictado.activo`); si no, no se despierta cada segundo.

`instalar.bat` y `levantar.bat` siguen funcionando igual para quien prefiera la carpeta con Node propio.

## Firma y MSIX/Inno (preparado, sin firmar)

El instalador sigue sin firmar. El camino a firma Authenticode, MSIX e
Inno Setup está preparado en `scripts/windows-app/firmar.mjs`
(`npm run firmar:plan` dice qué falta) y bloqueado en el certificado,
que es cuenta y pago del dueño: ver
[packaging-firmado-tiendas.md](packaging-firmado-tiendas.md).
