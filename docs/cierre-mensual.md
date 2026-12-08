# Cierre mensual de gastos

El día 1 de cada mes Asistenta manda al DM del dueño el cierre del mes que acaba
de cerrar: total, comercios que más suben, cargos raros de ese mes y comparación
con el mes anterior. Nadie le enseña a Nicolás el cierre sin que lo pregunte:
«¿cuánto he gastado este mes?» ya se responde bajo demanda (`src/tools/gastos.ts`,
«Mis gastos»); esto es la versión que llega sola.

## Límite central: es lectura heurística del correo

Los números salen **solo** de los cargos que el Ojo de águila ya registró en
`vigilante_charges` al leer correos de cobro (`src/ojo-charges.ts`). No hay otra
fuente de verdad financiera: no es el banco, no es un extracto y no es una
suscripción detectada. Cada mensaje lleva la etiqueta
«Inferido de tus correos de cobro, no del banco: puede faltar algo o contar dos
veces un mismo pago».

Lo que eso implica en la práctica:

- Un correo cuenta como cargo solo si tiene una palabra de cobro y **exactamente
  un importe distinto en euros**. Varios importes, otra divisa o un formato raro
  = ambiguo = no se infiere nada (se descarta, no se adivina).
- Un pedido repetido en 48 h (mismo comercio, importe y asunto) cuenta **una
  sola vez** en los totales, pero sí sale listado como cargo raro.
- Un cargo se marca raro solo con prueba positiva: subida de más de 1,5× la
  mediana del remitente (con ≥ 3 cargos anteriores), primer cargo del remitente
  o posible duplicado en 48 h.

## Qué sale en el mensaje

- **Total del mes cerrado** y número de cobros, con la comparación frente al
  mes anterior (en € y en %).
- **Comercios que más suben** (hasta 3): los que gastan más que el mes anterior.
- **Top comercios** del mes (hasta 3).
- **Cargos raros** del mes (hasta 5): subidas, primeros cargos y duplicados,
  con su motivo.
- **Sin novedad** (ni cargos raros, ni subida del total de más del 10 %, ni
  primer mes con cobros): sale **una sola línea**, no el informe entero.
- **Sin cobros**: «sin cobros apuntados», también con la etiqueta de inferido.

## Ritmo (que no sea spam)

- Encendido con el mismo permiso que el resumen diario: `PA_BRIEFING=1`
  (`docs/resumen-diario.md`). Apagado por defecto.
- **Una vez al mes**: el envío se marca en `weekly_state` (ámbito
  `cierre-mensual`) y no se repite aunque el daemon reinicie.
- Sale a partir de las **08:00** hora local. Si el PC estaba apagado el día 1,
  sale al arrancar, cualquier día del mes: el cierre es del mes que acaba de
  cerrar, no del día 1 en sí.
- Solo se marca enviado si el envío funcionó; si Telegram falla, se reintenta
  en el siguiente tick.
- Solo al DM del dueño verificado. Sin dueño, no sale nada.

## Dónde vive

| Pieza | Fichero |
| --- | --- |
| Agregación + comparación + texto + ritmo (puro y testeable) | `src/cierre-mensual.ts` |
| Gancho (una llamada en el temporizador del resumen diario) | `src/briefing-daily.ts` |
| Cableado al daemon (lee `vigilante_charges`, manda al DM) | `src/cli.ts` (`briefingDeps.cierreMensual`) |
| Tarjeta en la página «Mis gastos» del panel | `src/tools/gastos.ts` (`gastosPaginaTexto`, sección «Cierre de …») |
| Tests | `test/cierre-mensual.test.ts` |

## Qué NO es

- **No es el carril de ahorro** (`src/ahorro/`, `docs/ahorro.md`): no detecta
  suscripciones, no propone bajas, no caza reembolsos y no parsea extractos
  CSV. Eso es otra línea de decisión, aún sin conectar al daemon, a propósito.
- **No es presupuesto** (F2): no hay límite ni aviso de «te pasaste»; solo
  agrega y compara lo ya gastado.
- **No es un hecho bancario**: si una cifra no cuadra con el banco, la
  explicación es que el correo no es el banco; el cierre nunca afirma lo
  contrario.
