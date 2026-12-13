# Perfil vivo

El perfil que Asistenta aprende de su dueño, genérico para cualquier
persona. Implementación: `src/memory/perfil-vivo.ts` sobre el perfil v2
(`src/memory/profile.ts`). Ningún conector (GerarAI incluido) interviene:
son opcionales y ajenos a este módulo.

## Reglas

- **Consentimiento explícito por categoría.** Por defecto no se aprende
  nada solo. Categorías: identidad, preferencias, relaciones, rutinas,
  trabajo, hogar, intereses, salud, finanzas, creencias.
  `/perfil consentimiento` las lista; `/perfil consentimiento <categoría>
  sí|no` concede o revoca. Revocar olvida además lo aprendido solo de esa
  categoría (lo declarado por el dueño se queda hasta que lo borre) y
  revoca y borra la parte equivalente de la entrevista de onboarding
  (`pa personal`): un «no» vale en todas las superficies. Conceder es por
  alcance y no se propaga entre perfil y entrevista.
- **Lo declarado entra siempre.** «Recuerda que…» o `/perfil guardar …` es
  consentimiento explícito para ese hecho: procedencia `declarado`,
  confianza 100 %.
- **Lo sensible nunca se infiere.** Salud, finanzas y creencias solo entran
  declaradas por el propio dueño, ni con consentimiento de categoría.
- **Procedencia y confianza por hecho.** Cada hecho lleva categoría,
  confianza (0–100 %) y procedencia (`declarado`, `confirmado`,
  `repetido`, `inferido`, `importado`, con detalle y fecha). Se ve en
  `/perfil listar` y en el bloque `<perfil>` del prompt.
- **Corrección y olvido fáciles.** `/perfil corregir <id> <texto nuevo>`
  sustituye conservando el historial exportable y marca el hecho como
  `confirmado`; `/perfil olvidar <id|texto>` borra.
- **Relaciones declaradas, nunca deducidas.**
  `/perfil relaciones persona Lucía | mi hermana`,
  `/perfil relaciones grupo Equipo | mi grupo de los jueves`. Sin
  declaración del dueño no hay relación, y nunca se infieren atributos
  sensibles de terceros.
- **Preferencias aplicadas y demostradas.** Cuando una preferencia del
  perfil cambia una respuesta (idioma, brevedad, formato, horas de
  silencio…), queda registrada con su efecto concreto y la superficie.
  `/perfil aplicaciones` enseña qué preferencia cambió qué y cuándo.

El autoguardado por repetición (el mismo hecho varios días) pasa por esta
misma puerta: sin consentimiento de su categoría se pregunta, no se guarda.

Estado por propietario, junto a su fichero de perfil:
`consentimientos.json` y `aplicaciones.json`.
