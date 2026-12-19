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
