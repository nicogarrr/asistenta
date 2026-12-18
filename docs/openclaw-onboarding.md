# Onboarding, doctor y auditoría de seguridad (estilo OpenClaw)

Tres piezas puras en `src/onboarding/` que reproducen la experiencia de
`openclaw onboard`, `openclaw doctor` y `openclaw security audit` sin
tocar `cli.ts`: el cableado de comandos (`pa onboard`, `pa doctor`,
`pa security audit`) va en una PR aparte que solo pinte y recoja
respuestas. Ninguna pieza lee disco, ni red, ni secretos.

## La regla: nunca se guarda un secreto

Todo trabaja sobre una **foto de configuración** (`ConfigSnapshot` en
`src/onboarding/types.ts`) ya resumida por quien llama:

- de un token solo se conserva su veredicto (`assessToken`: presente /
  débil / motivo, sin el valor);
- de la allowlist solo cuántas personas tiene;
- de la clave del modelo solo si ya vive en la caja fuerte.

Así el resultado se puede imprimir, guardar en un informe o mandar por
chat sin filtrar nada. Los secretos se siguen guardando como siempre:
`pa vault set-stdin <clave>`, sin verse ni quedar en el historial.

## Wizard (`src/onboarding/wizard.ts`)

Cinco pasos en orden, como el de OpenClaw:

| Paso | Qué se decide | Regla que impone |
| --- | --- | --- |
| 1. Modelo | Proveedor y modelo | Sin clave en la caja fuerte no se avanza; la clave nunca se escribe en el wizard |
| 2. Gateway | Host y puerto del panel (defecto `127.0.0.1:8787`) | Fuera de este PC exige token fuerte guardado antes |
| 3. Canales | telegram / whatsapp / signal / correo / panel | Con canales externos, la allowlist no puede quedar vacía |
| 4. Daemon | Arranque automático y sandbox docker | Recomendado sí a las dos; la Gate sigue puesta igual |
| 5. Health | Doctor + auditoría al terminar | Salir sabiendo qué falta, no descubrirlo luego |

Es una máquina de estados pura: `pasoActual` dice qué toca,
`descripcionPaso` da el texto en castellano (con el comando de la caja
fuerte si el paso necesita un secreto), `aplicarRespuesta` valida y
avanza —copiando solo los campos conocidos, así que una clave colada en
la respuesta se queda fuera del estado— y `pasoAtras` permite corregir.
Al terminar, `resumenWizard` da el plan accionable, `envSugerido` las
líneas no secretas para el `.env` y `snapshotDesdeWizard` la foto para
pasarla al doctor y a la auditoría en el paso health.

## Doctor (`src/onboarding/doctor.ts`)

`runDoctor(snapshot)` repasa de una vez Node (≥ 24), modelo, gateway,
canales, daemon, ejecución y health, con el vocabulario de `pa iniciar`
(`ok` / `aviso` / `fallo`) y el arreglo al lado de cada fallo.
`renderDoctor` lo pinta en castellano y `codigoSalida` vale 1 si hay
algún fallo, para poder usarlo en scripts. El doctor busca «¿esto va a
arrancar y a atenderte?»; los riesgos los busca la auditoría.

## Auditoría de seguridad (`src/onboarding/security-audit.ts`)

`securityAudit(snapshot)` devuelve hallazgos ordenados del más grave al
menos grave, cada uno con código estable, qué pasa y qué hacer:

| Código | Severidad | Cuándo salta |
| --- | --- | --- |
| `host-publico` | crítica/alta | El gateway escucha fuera de este PC (`0.0.0.0`, IP de red, URL pública) |
| `token-debil` | crítica/alta | Token corto (< 24), de diccionario, secuencial o con pocos tipos de caracteres |
| `token-ausente` | crítica | Gateway expuesto sin token |
| `exec-sin-gate` | crítica | La shell corre sin tarjeta de aprobación (Gate) |
| `sandbox-off` | alta/media | `PA_SHELL_SANDBOX=off`: la shell corre en tu PC (ver `shell-sandbox.md`) |
| `allowlist-vacia` | alta | Canales externos encendidos y nadie en la lista de permitidos |
| `sin-dueno` | media | Nadie marcado como dueño para aprobar acciones sensibles |

`renderSecurityAudit` lo pinta accionable en castellano sin imprimir
ningún secreto, y `resumenAuditoria` da la peor severidad y el código de
salida (1 si hay algo crítico o alto).

`snapshotFromEnv(env, extra)` construye la foto desde el entorno
(`PA_WEB_TOKEN`/`PA_WEBHOOK_TOKEN` se juzgan al vuelo y no se conservan;
`PA_WEB_PORT`, `PA_PANEL_PUBLIC_URL`, `PA_SHELL_SANDBOX`,
`PA_WHATSAPP_CANAL`/`PA_SIGNAL_CANAL`/`PA_CORREO_CANAL`). Lo que el env
no sabe —allowlist y dueño viven en la caja fuerte; daemon y Gate los
conoce quien arranca— llega en `extra` ya resumido.

## Tests

`test/openclaw-onboarding-doctor.test.ts` cubre el recorrido completo
del wizard, que ningún secreto entra en el estado ni sale en los textos,
cada hallazgo de la auditoría y el doctor en foto sana y en foto por
defecto.
