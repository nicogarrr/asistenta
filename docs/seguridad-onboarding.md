# Seguridad y primer uso

Cómo se juntan la caja fuerte, las tarjetas de aprobación y el arranque guiado.
El detalle de amenazas y límites está en `aislamiento-credenciales.md`; esto es
el resumen que se le enseña a quien arranca por primera vez.

## La caja fuerte: el modelo nunca ve el secreto

- Los secretos viven en el vault cifrado (`src/vault.ts`) y se guardan con
  `pa vault set-stdin <clave>`, sin que el valor se vea ni quede en el
  historial de la terminal. Nunca se pega una contraseña o una clave en el chat.
- Cuando el navegador rellena un campo de credencial, el modelo da solo el
  nombre (`secret_key`, p. ej. `site:<dominio>:password`) y el valor sale del
  vault dentro de la herramienta, atado a ese dominio. El valor no pasa por el
  modelo ni por la respuesta de la herramienta.
- El gestor de cuentas (`src/credentials/store.ts`) enseña cuentas sin
  contraseña; solo la CLI local puede revelar una, y la puerta de permisos
  deniega esa orden cuando la pide el modelo.

## Tarjeta siempre para lo sensible y los pagos

- Una acción sensible (credenciales, shell arriesgado, envío a terceros) o un
  pago pasa siempre por tarjeta de aprobación con la acción exacta delante,
  también con control total.
- En esas tarjetas solo cabe aprobar **una vez** o denegar: no hay «por ahora»
  ni «siempre» que deje un pago o un secreto aprobado para más tarde
  (`decisionSensiblePermitida` en `src/onboarding/primer-uso.ts` fija esa
  regla; quien la impone es la puerta, `src/permissions.ts`).

## Primer uso guiado (tras flag)

Con `PA_ONBOARDING_GUIADO=1`, `pa iniciar` añade tras la lista de
comprobaciones los pasos que faltan, en orden: caja fuerte, clave del modelo,
bot de Telegram y dueño, y cierra con el paso de aprobaciones y pagos. La guía
sale de `src/onboarding/primer-uso.ts`, solo mira el estado de cada
comprobación (nunca copia su detalle) y no crea ninguna cuenta nueva: usa el
bot y las claves que ya tengas. Apagado por defecto; el JSON de
`pa iniciar --json` no cambia.
