# PERSONALIDAD.md y memoria curada

## PERSONALIDAD.md (`<estado>/PERSONALIDAD.md`)
- Tope: 2048 bytes. Si pesa más, entra SOLO el principio (recortado sin partir un
  carácter) y Asistenta avisa al dueño por Telegram **una vez por versión del fichero**
  (marca `.personalidad-aviso` con tamaño y fecha). Si el aviso falla, no se reintenta.
- Sigue pasando por `screenUntrustedText` sobre lo que entra (secretos, inyección).
- Ejemplo aprobado por Nico: `config/PERSONALIDAD.ejemplo.md` (1036 bytes, sin cambios).
- Instalarlo es un paso manual y aparte: `npx tsx scripts/instalar-personalidad.ts`.
  No pisa uno distinto; con `--pisar` hace antes `PERSONALIDAD.md.bak-<fecha>`.

## Memoria curada (`<estado>/MEMORIA-CURADA.md`)
- Siempre en el prompt del chat privado del dueño (`<memoria_curada>`), como datos y no
  órdenes. Nombre distinto de `MEMORIA.md` (legado; en Windows serían el mismo fichero).
- Tope duro: 1536 bytes al leer (recorta) y al escribir (rechaza). Pasa por
  `screenUntrustedText` al leer y al escribir.
- Escritura: herramienta `memory`, acción `save_curated` (reemplaza el fichero entero);
  `curated` la muestra. Solo en el DM del dueño y solo con permiso:
  1. tras una consolidación nocturna: UN guardado, 24 h; o
  2. si el mensaje del dueño de ese turno dice «memoria curada» o «memoria fija».
  Sin permiso se rechaza. No toca las entradas de memoria existentes.
- Tras leer contenido externo, `save_curated` pregunta como un `remember` que copia lo leído
  y como un `forget` (es un reemplazo).
- Límites: el permiso por consolidación no distingue turnos (si hay un turno hostil
  dentro de las 24 h, el guardado pasa por tope y filtro, no por una persona); el permiso
  por petición se detecta por frase en el mensaje del dueño.
