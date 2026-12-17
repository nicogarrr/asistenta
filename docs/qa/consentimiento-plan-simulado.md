# Menos interrupciones en un turno TV → iPhone → PC (solo simulación)

## Qué queremos medir

Si el dueño pide tres cosas claras, la UI debería distinguir tres motivos para interrumpir: falta un **dato**, falta consentimiento para un **efecto**, o hace falta comprobar una **salida a otro servicio**. Una sola orden exacta puede describir varias acciones independientes; no concede permiso general para ese dispositivo ni para turnos futuros.

**No es una política instalable.** El prototipo vive exclusivamente en `test/`. No se importa en Asistenta, no cambia Gate ni el motor de voz, no toca ningún dispositivo, no abre webs, no envía mensajes y no realiza compras. «Simular» solo añade una etiqueta a una lista.

## Banco y comparación

Referencia: el banco del [PR #2821](https://github.com/nicogarrr/asistenta/pull/2821) con Pi 1.10.0, Gate real, dispositivos y modelo simulados, propietario sin concesiones previas. En él, las 4/7 consultas son decisiones diferentes, **no duplicadas**. Aquí conservamos el orden TV → iPhone → PC, la búsqueda por servicio/partido/fecha con catálogo acotado, el mismo contenido/destino explícito y el control separado de salida del navegador. La descripción de permisos ya llega estructurada al fixture; no se está probando que un LLM la extraiga correctamente.

| Caso | Consultas medidas de la Gate de referencia | Consultas teóricas en el modelo | Condición/resultados |
| --- | ---: | ---: | --- |
| Atajo, envío explícito con texto/destino | 4 | 1 | Atajo vinculado a cuenta/destino únicos. Queda el control de salida a Amazon tras el paso privado. |
| Stardive con borrador realmente local | 7 | 1 | Techo **hipotético**: borrador aislado con destino y pantalla comprobables de manera independiente. La integración actual no acredita estas garantías. |
| Stardive, resultado de envío incierto | 7 | 1 | Mismo supuesto hipotético. El resultado queda pendiente y no se repite por otra vía. |
| Falta el texto | 2 | 0 + 1 aclaración | Sigue TV/PC; no se abre el chat ni se infiere mensaje. Una aclaración no es aprobación. |
| La intención solo propone enviar | No medido | 2 | Una tarjeta para el envío exacto; se mantiene el control separado de salida. |
| Stardive con borrador que puede sincronizarse, o no se sabe | 7 en el flujo normal de referencia | No comparable | El modelo suspende ese paso, mantiene TV/PC y su control de salida. No atribuye ahorro a omitir el envío. |

La matriz de destinatario × texto × sesión comprueba 300 combinaciones: 2 autorizaciones exactas (orden directa y propuesta confirmada), 298 variantes bloqueadas, 0 permisos falsos en esa matriz.

Los números de la columna izquierda reproducen la configuración medida, no un mínimo universal. **Hoy no cambia nada**: el banco real con transportes falsos conserva 4/7; en esta tabla se está evaluando una alternativa, no resultados del iPhone o de producción. Incluso para Atajos, la reducción depende de acreditar el destino canónico y distinguir recepción de la orden de envío efectivo.

## Invariantes probados

- **Intención y destinatario.** Se usa una petición explícita de un dueño verificado en privado, vinculada a cuenta y turno. La autorización se liga a acción, dispositivo, cuenta de la app, destinatario y texto literales. Dos contactos con el mismo nombre quedan pendientes de aclarar. El texto y el destino no se infieren del último hilo ni de contenido externo.
- **Alcance de la tarjeta.** Es de un solo tipo (envío o salida), para esa propuesta exacta, de una sola vez. No se acepta un «sí» cruzado, antiguo, caducado o de otra instancia. Cancelar o denegar no reintenta ni autoriza otro destino.
- **Dispositivo.** En el fixture la pantalla actual procede de una fuente de comprobación separada del solicitante. Una pantalla, cuenta o contacto diferentes invalidan el intento incluso si el llamante repite la descripción vieja de la pantalla anterior. Teclear en una app de mensajería **no es reversible por defecto**: no se autoriza el supuesto borrador local si puede sincronizarse.
- **Resultado y salida.** Un intento ambiguo no autoriza repetir ni migra a otra vía. Completar el PC no confirma el iPhone. Un catálogo fallido solo detiene sus dependientes; el estado del reproductor debe verificarse antes de enviar si el dueño indicó «solo si se reproduce». Una URL literal del dueño sigue teniendo control de salida tras datos privados. Datos externos sin respaldo, secretos, procedencia no clasificada y transacciones reservadas quedan fuera del prototipo.

## Qué habría que demostrar antes de plantear un piloto

Un parser con controles negativos (citas, negaciones, ambigüedad, grupos) que derive acciones **del mensaje autenticado**, no de un plan redactado por el modelo; resolución de servicios y destinatarios canónicos; separación probada de un borrador local y la app remota; identidad y revisión de vista comprobadas otra vez en el momento del efecto; acuse específico y recibos de idempotencia persistentes incluso tras reinicios. Estos recibos, la Gate y los controles de salida siguen siendo necesarios. El prototipo no prueba ninguna de esas integraciones reales ni habilita una reducción de permisos.

```sh
npx vitest run test/plan-consent-model.test.ts --maxWorkers=1
PA_MEDIR_PLAN=1 npx vitest run test/plan-consent-model.test.ts --maxWorkers=1
```

La medición de interrupciones es determinista. No mide latencia, precisión de enrutamiento del modelo, dispositivos ni entrega real.
