# Repos evaluados — diciembre de 2026

Evaluación realizada el 2026-12-14 a partir de los README públicos de cada
proyecto. No se clonó ni se ejecutó código externo para esta evaluación.
Este documento recoge qué patrones se adoptan en asistenta, cuáles quedan
como referencia y qué límites legales y de producto aplican antes de
implementar cada pieza.

## Resumen de decisiones

| Proyecto | Licencia | Decisión para asistenta |
|---|---|---|
| AlexsJones/llmfit | MIT | Adoptar en `doctor`/onboarding local, junto a tintero, tras flag |
| GodGMN/tintero | Verificar antes de integrar | Evaluar junto a llmfit en `doctor`; sin integración aprobada todavía |
| mksglu/context-mode | ELv2 (source-available, no OSS) | Adoptar solo el patrón; no copiar código |
| NousResearch/hermes-agent | MIT (badge del repo) | Adoptar patrones de skill-creation y búsqueda FTS5; revisar cualquier código antes de reutilizarlo |
| pacocartones/free-llm-api-hub | MIT | Usar como catálogo de candidatos fallback, verificando términos por proveedor |
| Alishahryar1/free-claude-code | AGPL-3.0 | Solo referencia de diseño de fallback; no copiar código |
| KeygraphHQ/shannon | AGPL-3.0 | Herramienta externa de pentest solo contra staging propio; no forma parte del producto |

## 1. llmfit + tintero en `doctor`

llmfit detecta CPU, RAM, GPU y VRAM y recomienda el modelo local que cabe en
el equipo (calidad, velocidad, ajuste y contexto), con CLI JSON y API.

Aplicación prevista:

- En el onboarding y en el comando `doctor`, detectar el hardware del usuario
  y recomendar un modelo local viable en lugar de exigirle que lo elija a
  ciegas.
- Evaluar tintero en el mismo frente de `doctor`, verificando antes su
  licencia, mantenimiento y superficie de ejecución. Hasta completar esa
  verificación no se integra ni se declara dependencia.
- Todo tras flag y con degradación limpia: si la detección falla o no hay
  modelo viable, asistenta sigue funcionando con el proveedor configurado y
  el `doctor` lo explica en lenguaje claro.
- La recomendación debe mostrar el porqué (memoria disponible, contexto
  esperado, velocidad estimada) y dejar la decisión final al usuario.

## 2. Patrón context-mode para salidas >10 KB

context-mode envía la salida de las herramientas a un sandbox con índice
SQLite FTS5 y devuelve al contexto solo lo que se pide; su benchmark reporta
una mediana de −99,4 % en salidas de 10 KB o más.

Aplicación prevista (patrón propio, sin código ELv2):

- Salidas de herramientas superiores a 10 KB no entran enteras al contexto:
  se guardan localmente, se indexan (FTS5) y el modelo consulta fragmentos
  con operaciones equivalentes a `ctx_execute` / `ctx_index` / `ctx_search`.
- El resultado visible para el usuario conserva la salida completa accesible;
  lo que se reduce es lo que consume contexto, no la información disponible.
- Límites de retención y borrado configurables; el índice local no sale del
  equipo del usuario.
- Medir antes/después en tokens por turno y en calidad de respuesta; el
  patrón solo se activa por defecto si la medición lo respalda.

## 3. Patrones Hermes: skill-creation y FTS5 de sesiones

Hermes Agent es un agente personal con learning loop: crea y mejora skills,
mantiene memoria curada, busca en sesiones con FTS5 y unifica gateways de
mensajería. Es el benchmark más útil para asistenta; no lo sustituye.

Aplicación prevista:

- **Skill-creation tras tarea compleja**: al cerrar una tarea larga o repetida,
  proponer al usuario guardar el procedimiento como skill reutilizable, con
  revisión previa y veto explícito («no lo guardes»). Nada se guarda sin
  pasar la puerta de pausa/revocación ya existente.
- **Búsqueda FTS5 de sesiones**: indexar sesiones pasadas en local para
  recuperar decisiones y contexto sin cargar historiales enteros.
- **Nudges de memoria**: sugerencias puntuales de qué merece guardarse, una
  sola vez y donde se decide, sin avisos repetidos.
- Copiar ideas, no código sin revisar: aunque el badge indica MIT, cualquier
  reutilización de código exige verificar licencia y atribución archivo a
  archivo.

## 4. Catálogo free-llm-api-hub como fuente fallback

free-llm-api-hub es un dataset verificado de proveedores con free tier (95 en
la fecha de evaluación), fechado, con fuente oficial y JSON legible por
máquina, con colecciones como «sin tarjeta», «comercial OK», «EU» y
«embeddings».

Aplicación prevista:

- Usarlo como catálogo de candidatos para el fallback de proveedores cuando
  el principal no tiene cuota o cae: candidatos EU/comercial (OVH, Scaleway,
  Infomaniak), volumen (Groq, OpenRouter, Cloudflare) y embeddings (Jina),
  siempre tras flag y con la elección visible para el usuario.
- **Aviso EEA/comercial**: el free tier de Gemini no sirve a usuarios finales
  del EEA según los términos citados en el catálogo; Cohere y NVIDIA son
  eval-only. Ningún proveedor eval-only entra en producción comercial.
- Antes de activar cualquier proveedor hay que verificar sus términos
  vigentes en su documentación oficial (uso comercial, región, retención de
  datos, límites). El catálogo orienta; no sustituye esa verificación.
- El fallback nunca debe fingir disponibilidad: si no hay proveedor válido,
  asistenta lo dice y ofrece reintentar o cambiar de proveedor.

## 5. Licencias: qué no se copia

asistenta es MIT. Reglas para todo lo anterior:

- **No copiar código ELv2** (context-mode) ni **AGPL-3.0**
  (free-claude-code, shannon) en asistenta. De esos proyectos solo se adoptan
  patrones e ideas reimplementados de forma propia.
- Código MIT (llmfit, free-llm-api-hub, Hermes) solo se reutiliza tras
  verificar la licencia en el repo y conservar la atribución exigida.
- Tintero: licencia por verificar antes de cualquier integración.
- Los términos de los tiers gratuitos de proveedores son un límite adicional
  a la licencia del código: uso comercial y región (EEA) se comprueban por
  proveedor antes de activar un fallback.

## Orden de implementación sugerido

1. llmfit en `doctor`/onboarding tras flag, con tintero en evaluación.
2. Patrón de salidas >10 KB con índice FTS5 local y medición de tokens.
3. Skill-creation tras tarea compleja y búsqueda FTS5 de sesiones.
4. Catálogo fallback con verificación de términos EEA/comercial por
   proveedor.

Cada paso requiere sus tests y verificación como usuario real antes de
activarse por defecto. Este documento es solo la evaluación y el plan; no
implementa ninguna de las piezas.
