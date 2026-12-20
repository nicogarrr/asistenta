# Skills incluidas: diagnosticar bugs y TDD

Asistenta trae dos skills de ingeniería (ROADMAP, «Seleccionado para adaptar» 2),
escritas con redacción propia:

- `diagnosticar-un-bug`: del síntoma real a la causa probada, sin adivinar.
- `tdd-test-rojo-antes-del-arreglo`: test que falla, arreglo mínimo, suite en verde.

Cómo funcionan:

- Al arrancar se crean en `state/skills/<id>/SKILL.md` solo si no existen. Si las
  editas a mano, tus cambios se respetan: nunca se vuelven a escribir encima.
- Se cargan solo al programar: su línea del índice `<skills>` del contexto aparece
  únicamente cuando la petición suena a código (bug, test, commit, `.ts`, `npm`…).
  En una charla normal no gastan tokens. `skills list` y `skills search` las
  encuentran siempre.
- Para no sembrarlas: `PA_BUILTIN_SKILLS=0` en el `.env`.

## Borradores a partir de conversaciones

El perfil `memoria/PERFIL.md` y las notas por tema ya recogen los hechos y
correcciones permitidos. No se crea otra copia del historial para aprender skills.

Si la misma secuencia de al menos tres pasos de lectura comprobables sale bien
en tres mensajes distintos del dueño en su Telegram privado, se crea
`<estado>/.borradores-habilidades/repetida-…/SKILL.md`. Un reintento del mismo
mensaje no cuenta de nuevo, ni después de reiniciar. Por ahora el panel y otros
canales no cuentan para estos borradores. Se respeta la pausa de aprendizaje.

El borrador solo contiene pasos genéricos de lectura; no incluye mensajes,
respuestas, consultas, enlaces, argumentos ni resultados de herramientas.
Queda fuera de la memoria y del índice de la bóveda: no se carga en el agente ni se puede
activar con `skills accept`. Se puede leer o eliminar como archivo local.

## Estudiar tutoriales

En el Telegram privado del dueño: `/funciones estudiar video <URL> [URL] [URL]`.
El primer paquete reconoce en subtítulos en español o inglés explicaciones de
ritmo, continuidad de movimiento y sonido entre cortes, sincronía con la música
y demos de producto. Lee solo subtítulos públicos de vídeos individuales con
`yt-dlp`; no descarga vídeo/audio, no usa cookies y no llama a un modelo. No se
deduce lo que solo aparece en imagen o sonido. Si no hay evidencia reconocible,
no guarda una skill. La vista previa cita el bloque aproximado de cada fuente
para poder revisarlo.

El borrador se guarda separado del índice. Para guardarlo como skill normal,
revisa sus pasos y escribe `/funciones activar-tutorial <código de la vista previa>`.
Después se puede consultar con las herramientas de skills cuando toque montar
un vídeo, como guía de edición, no como autorización para editar, publicar ni
usar herramientas. `/funciones descartar-tutorial <código>` borra solo el borrador.
Un vídeo no puede escribir instrucciones, código ni permisos: las reglas
reutilizables salen de un catálogo local revisado, no del texto de la fuente. El
motor admite otros paquetes de técnicas; no clasifica temas arbitrarios todavía.
Límites: 3 fuentes por estudio y 64 borradores. Para otros temas hace falta añadir
un paquete con sus reglas y pruebas.
