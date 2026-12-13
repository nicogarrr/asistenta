# Verificar el paquete del Home

**Destino:** `tld.my.customhome` y su servicio `tld.my.customhome.service`. No es `tld.my.customlauncher`. Este proceso solo genera archivos locales: no instala, firma, cambia permisos ni activa el botón Home.

Antes, npm y el lock indicaban 0.4.2, mientras el manifiesto seguía en 0.2.0 y Ajustes mostraba 0.2.0-nico. Desde 0.4.3, Ajustes lee la versión npm y el test la compara con el manifiesto empaquetado. Para una versión nueva, actualiza el manifiesto y la versión npm con su lock a la vez.

## Build y comprobaciones

Desde `tools/tv-home`, con las dependencias del lock y [webOS CLI](https://github.com/webos-tools/cli) 3.2.6 disponibles:

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm run test:bundle
```

El test comprueba identidad y versión, el registro del servicio, el HTML y sus recursos relativos y los [PNG de 80 y 130 px](https://webostv.developer.lge.com/develop/getting-started/app-resources). Para auditar también el IPK en una carpeta temporal sin incluir pruebas del servicio, usa una copia de distribución:

```sh
out=$(mktemp -d)
mkdir -p "$out/service/homehook"
cp service/autostart.sh service/package.json service/service.js service/services.json "$out/service/"
cp service/homehook/apply.sh service/homehook/diagnose.sh service/homehook/lib.sh service/homehook/stock.sh service/homehook/watch.sh "$out/service/homehook/"
ares-package --check dist "$out/service"
ares-package dist "$out/service" --no-minify -o "$out"
ares-package -i "$out"/*.ipk
```

Para comparar dos builds, usa dos carpetas limpias. Compara los nombres, permisos y SHA-256 de los archivos de `data.tar.gz` y los metadatos de `ares-package -i`. Las marcas temporales del contenedor pueden cambiar su hash incluso con los mismos archivos internos.

## Qué no prueba el empaquetador

- **Permisos.** El Home consulta y lanza apps, utiliza audio, salvapantallas y un servicio propio. No declares una lista de permisos vacía ni concedas accesos amplios para silenciar avisos. [LG documenta ACG](https://webostv.developer.lge.com/develop/guides/acg-guide) como opcional en webOS TV 26 Re:New y obligatorio para la elegibilidad en Seller Lounge en TV 27 o posterior. Verifica los métodos concretos en la plataforma de destino antes de cambiar el manifiesto.
- **Node.** El aviso corresponde a `service/service.js`, no a la UI compilada por Vite. La versión de Node del equipo de desarrollo no es la del televisor. [Comprueba la matriz de LG](https://webostv.developer.lge.com/develop/guides/js-service-basics#supported-nodejs-version). Pasar `node --check service/service.js` no acredita que el bus Luna ni los permisos funcionen en el equipo.
- **Actualización.** Verifica por separado la identidad y versión instaladas, una copia recuperable y el retorno al Home antes de plantear un cambio en el televisor.

## Criterio de vuelta atrás

Antes de sustituir nada, registra el ID, la versión y la forma de entrada actuales. Conserva aparte el paquete previo **verificado para ese ID** y su huella; un archivo del mismo nombre o la etiqueta 0.2.0 no garantizan la misma compilación. Si necesitas preservar preferencias, verifica también cómo se restauran sin compartir los datos del usuario.

No cambies el inicio automático ni la asociación del botón Home durante la comprobación. Primero hay que confirmar que el Home de LG sigue accesible con el mando por una vía independiente y que la versión anterior se puede restaurar. Si no se conoce la vía de retorno, no se acepta la versión anterior o falla la prueba del mando, detente. Nunca uses la desinstalación de otro launcher como método de recuperación.
