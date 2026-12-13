# Jugar en PC desde el Home de webOS

Abre **Jugar en PC** con **OK**. Con ↑↓ elige el cliente y confirma con **OK**. **Atrás** vuelve al dock, incluso si la lista tarda en responder. La ficha conserva la posición y el estado visible/oculto del anterior acceso a Moonlight.

El panel consulta las apps disponibles al abrirse. Solo ofrece [Moonlight TV](https://github.com/mariotaku/moonlight-tv/blob/main/CMakeLists.txt#L94) (`com.limelight.webos`) y [Aurora](https://github.com/GuiDev1994/aurora-tv/blob/main/CMakeLists.txt#L95) (`com.aurora.gamestream`) si webOS devuelve esos identificadores. No basta con que otra app tenga un nombre parecido. **Comprobar aplicaciones** repite la consulta, no el lanzamiento. Una consulta fallida o sin permiso no demuestra que falte una app.

## Comparar sin confundir fluidez con latencia

1. Si tu cliente y PC lo admiten, elige 1080p, 60 FPS y HEVC. Ajusta la tasa de bits **después** de la resolución y los FPS.
2. Para comprobar si al bajar la tasa de bits se reducen los tirones, prueba 16, 12 y de nuevo 16 Mb/s. Reconecta antes de cada pasada y repite la misma escena durante un minuto, con el mismo cliente, red, modo de imagen y mando. Es un punto de partida, no una recomendación universal.
3. Anota los tirones y cómo responde el control. Si las dos pasadas de 16 no se parecen, repite antes de sacar conclusiones.

El Home no instala clientes, no empareja dispositivos, no ejecuta herramientas en el PC y no cambia la configuración. Esta guía funciona sin conexión. No lee estadísticas de Android ni mide el tiempo hasta que se ilumina el panel. Para estimar el desfase entre pantallas, una grabación simultánea a alta velocidad con un contador de fotogramas sirve como prueba aparte.

## Pruebas locales

Con las dependencias de la raíz y de `tools/tv-home`, y Chromium de Playwright instalado, desde `tools/tv-home`:

```sh
npm run build
PA_TEST_REAL_BROWSER=1 node --test test/jugar-pc.test.mjs
```

La prueba sirve el propio `dist` por interceptación, simula el mando y las respuestas de webOS. No levanta un servidor ni requiere una tele.
