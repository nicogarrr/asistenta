# Privacidad local, control de datos y accesibilidad

Asistenta es 100 % personal: todo vive en tu máquina y lo que sale a un
proveedor está declarado. El panel de control está en `/privacidad`
(enlace desde el panel local) y lo mismo se puede pedir por voz.

## Qué sabe y de dónde

`/privacidad` lista cada categoría de datos —memoria, conversaciones,
objetivos, tareas y rutinas, aprendizaje, auditoría, archivos creados,
conexiones, copias, ajustes y credenciales— con qué es, de dónde salió,
cuánto ocupa en local y qué sale de esta máquina. La misma lista alimenta
el inventario, la exportación y el borrado (`src/privacidad/categorias.ts`):
si un dato no está en el registro, el panel no lo toca; si está, se declara.

## Todo local por defecto; qué sale, declarado

El panel escucha en loopback y el estado vive en el directorio local.
Por defecto solo sale el fragmento necesario para cada turno al proveedor
del modelo configurado, y los mensajes de Telegram por Telegram. Los
conectores solo envían lo que necesitan cuando los enciendes y apruebas
su uso. Aprendizaje, tareas, auditoría, creados y copias nunca salen.
La declaración completa está en `/privacidad` y en
`GET /api/privacidad/salidas`.

## Exportar

«Exportar todos mis datos» (o por categoría) descarga un JSON con el
manifiesto y los ficheros (texto tal cual; binarios como las bases de
datos, en base64). Las credenciales nunca se exportan y las copias
cifradas tampoco; lo omitido por secreto o por tamaño se declara en el
propio manifiesto, no se calla.

## Borrar por categoría o todo

Borrar es en dos pasos, como `/borrar_chat`: primero se pide la
confirmación y solo la palabra exacta `BORRAR` junto al token de un solo
uso (caduca en 2 minutos y está ligado a esa categoría) ejecuta el
borrado. «Borrar todo» quita las categorías borrables y declara las que
se quedan: credenciales y ajustes de privacidad nunca se borran desde
este panel. Cada exportación y borrado queda en el registro de auditoría
del panel.

## Pausar el aprendizaje

«Pausar el aprendizaje» guarda la pausa en local y sobrevive a reinicios:
el post-turno (`daemon/learn-from-run.ts`) deja de guardar lecciones
nuevas hasta que lo reanudes. Lo ya aprendido se queda hasta que borres
la categoría Aprendizaje. Si el fichero de ajustes se rompe, el
aprendizaje queda en pausa en vez de reanudarse en silencio.

## Accesibilidad

- **Teclado**: todo son botones, enlaces y casillas reales; enlace de
  salto al contenido y foco visible grueso.
- **Lector de pantalla**: landmarks, tabla con caption y encabezados,
  etiquetas en cada acción y una sola región viva para resultados.
- **Contraste**: paleta normal y de contraste alto medidas con la fórmula
  WCAG en los tests (texto ≥ 4,5:1; alto ≥ 7:1; foco ≥ 3:1), y respeto a
  `prefers-contrast` del sistema.
- **Texto grande**: 125 % y objetivos de al menos 48 px; por defecto,
  objetivos de 44 px. Menos movimiento respeta también
  `prefers-reduced-motion`.
- **Voz como alternativa completa**: «qué sabes de mí», «qué sale a
  proveedores», «pausa el aprendizaje», «exporta mis datos», «borra la
  memoria», «texto grande» o «contraste alto» hacen lo mismo que los
  botones (`POST /api/privacidad/voz` devuelve texto listo para leer).
  El borrado por voz sigue pidiendo la palabra exacta.

## API local

Todas con el token del panel, como el resto de `/api/*`:
`GET /api/privacidad`, `GET /api/privacidad/salidas`,
`POST /api/privacidad/exportar`, `POST /api/privacidad/borrar/confirmar`,
`POST /api/privacidad/borrar`, `POST /api/privacidad/aprendizaje`,
`POST /api/privacidad/accesibilidad`, `POST /api/privacidad/voz`.
