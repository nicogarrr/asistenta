# Navegador: descargas, subidas y dominios aprobados

## Descargar y subir (preguntan cada vez)

- `browser action=download selector=…` pulsa el enlace/botón de descarga y
  guarda el fichero en la carpeta acotada de Asistenta
  (`<perfiles>/descargas/<ámbito>/`), nunca en una ruta que dé el modelo ni
  en tu carpeta Descargas. El nombre que propone la página se sanea (sin
  rutas, sin caracteres de control) y los ejecutables y scripts
  (`.exe`, `.msi`, `.ps1`, `.bat`, …) se rechazan sin guardarse. Tope: 50 MB.
- `browser action=upload selector=… file=…` pone un fichero en el campo de
  fichero de la página. Solo salen ficheros de Documentos, Escritorio,
  Descargas o lo creado por Asistenta (la misma cerca que los adjuntos de
  correo): nada oculto, nada de claves ni de la bóveda, nada del estado
  interno. La pregunta de aprobación enseña nombre, tamaño y ruta; si el
  fichero cambia después de aprobarlo, no sube. Poner el fichero no envía
  nada: el botón de envío de la página pregunta aparte.
- Escribir un secreto del vault (`fill secret_key=…`), descargar y subir
  preguntan **cada vez**: ni «Siempre», ni sesión, ni control total, ni una
  aprobación idéntica anterior los cubren. El valor del vault nunca pasa por
  el modelo ni se enseña en la pregunta (solo el nombre de la clave).

## Dominios aprobados: caducan y se pueden revocar

El sí a un dominio dura 90 días (`grants.json` guarda fecha y caducidad; el
formato viejo sin fechas se migra contando desde la primera lectura). Al
caducar se vuelve a preguntar. Revocar un dominio quita también los
subdominios concedidos aparte, y vale con la sesión abierta o cerrada
(`BrowserService.revokeDomain` / `listDomainGrants`).
