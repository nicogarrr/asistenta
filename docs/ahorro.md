# Ahorro: suscripciones y reembolsos desde el correo (diseño)

Estado: diseño + pieza 1 (detector puro). Nada de esto está conectado al daemon todavía
(`src/ahorro/detector.ts` figura en `KNOWN_UNWIRED` de `test/orphan-modules.test.ts`).
Coste 0 EUR: solo lee el correo que Asistenta ya lee, sin servicios de pago.

## Lo que pidió Nico
1. Detectar suscripciones recurrentes desde el correo (recibos, renovaciones, cargos) y estimar uso.
2. Proponer bajas con importe, motivo y condiciones delante. NUNCA cancelar sin su OK explícito.
3. Cazar reembolsos elegibles (devoluciones, cargos duplicados).

## Qué se reutiliza
- `src/mail/*` y `src/tools/mail.ts`: lectura IMAP existente (solo lectura en esta fase).
- `src/ojo-charges.ts`: lectura estricta de importes (`scanMoney`), remitente estable
  (`senderKey`), detección de pedido repetido en 48 h. El detector nuevo no reescribe nada de eso.
- `src/preguntar-antes.ts` y el gate de `permissions.ts`: cualquier acción con efecto pasa por
  aprobación en el chat.

## Piezas (cada una, un PR pequeño con test rojo primero)
1. **Detector puro** (hecho): `detectSignal(MailMessage) -> Signal | null` y
   `groupSubscriptions(Signal[]) -> Subscription[]`. Sin red ni base de datos.
2. **Registro SQLite local** (`ahorro_signals`, `ahorro_subs`): guarda señales por `msgId` (idempotente) y
   el estado de cada suscripción (`vista`, `propuesta`, `descartada`, `en_uso`). Mismo patrón que
   `initChargeStore`. Primera ejecución solo siembra el historial: no avisa de lo antiguo.
3. **Scanner periódico** (solo lectura): recorre correo nuevo desde la última marca, pasa `detectSignal`,
   guarda y regroupa. Se engancha donde ya corre el vigilante de cargos. Sin acciones.
4. **Estimación de uso**: sin acceso a la cuenta del servicio, el uso es indirecto: correos de actividad
   del mismo remitente (no solo recibos) en los últimos 90 días, y mención en el historial de chat. Se dice
   siempre «estimado, inferido del correo»; nunca «no la usas».
5. **Propuestas en el chat**: un mensaje por suscripción con importe, periodo, próximo cargo (marcado
   «estimado» si sale de sumar el periodo), coste anual, motivo de la propuesta (poco uso, duplicada,
   subida de precio) y condiciones que consten en el correo (permanencia, fecha límite). Botones
   «Descartar» y «Recuérdamelo». **Sin botón ni acción de cancelar en esta fase.**
6. **Reembolsos**: reglas con prueba positiva, como el vigilante: (a) mismo comercio, mismo importe y
   asunto en 48 h (ya hay `REPEAT_WINDOW_MS`), (b) cargo posterior a un correo de baja confirmada del
   mismo remitente, (c) devolución anunciada sin abono en 30 días. Cada caso redacta el borrador de la
   reclamación; **enviarlo requiere aprobación del texto exacto y del destinatario**.
7. **Cancelar (fase posterior, no hecha)**: solo con OK explícito de Nico a ESA baja, y por la vía que el
   correo del comercio indique. Nunca con credenciales en el chat; la política de pagos y de cuentas
   no se amplía.

## Reglas que no se negocian
- Solo con prueba positiva: importe ilegible, ambiguo (varios) o en otra divisa queda `null`, no se adivina.
- Todo es lectura heurística del correo, no un hecho bancario. Las fechas por intervalo van `estimated: true`.
- Promociones, abonos y reembolsos nunca cuentan como cargo.
- Un correo suelto (una compra) no es una suscripción: hace falta palabra de suscripción o periodo declarado
  (un cargo sin ninguna de las dos es solo un candidato neutro, que no vale por sí solo),
  o al menos dos cargos iguales a intervalo regular (semanal 6-8 d, mensual 26-35 d, anual 350-380 d).
- Confianza `alta` = 3 o más cargos regulares; `media` = 2 cargos, un periodo declarado, o un aviso de renovación.
- No hay acción de cancelar ni de reclamar sin OK explícito; esta fase no tiene ninguna.

## Qué no se ha verificado
- Precisión con correos reales (los fixtures son sintéticos, en español e inglés). Hace falta medirla con
  correo real de Nico, que no se ha leído ni se ha tocado.
- Formatos de otras divisas y de importes con varias líneas (se descartan, no se leen).
