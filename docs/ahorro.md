# Ahorro: suscripciones y reembolsos desde el correo

Estado: conectado al daemon. El escáner corre con un tick propio cada 6 h
(`AhorroEscaneo`, apagado salvo `PA_AHORRO_ESCANEO=1`) y en cada barrido del
vigilante (cada 30 min, `src/vigilante.ts`, dep `ahorroMail` puesta en
`src/cli.ts`), con la misma fuente de correo y la misma marca; las
suscripciones nuevas se proponen en el aviso del vigilante. La herramienta
`ahorro` (`src/tools/ahorro.ts`) lista suscripciones y reembolsos, descarta,
marca en uso, lee extractos CSV y escanea bajo demanda. Coste 0 EUR: solo lee
el correo que Asistenta ya lee, sin servicios de pago.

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
3. **Scanner periódico** (conectado): recorre correo nuevo desde la última marca, pasa `detectSignal`,
   guarda y regroupa. Dos ticks comparten fuente (`imapMailSource`, ventanas de 30 días de lo más
   antiguo a lo más nuevo, fail-closed si una ventana es demasiado grande) y marca: el tick
   propio cada 6 h (`AhorroEscaneo`, hasta 5 pasadas) y el barrido del vigilante cada 30 min.
   Apagado salvo `PA_AHORRO_ESCANEO=1`. Sin acciones.
4. **Estimación de uso**: sin acceso a la cuenta del servicio, el uso es indirecto: correos de actividad
   del mismo remitente (no solo recibos) en los últimos 90 días, y mención en el historial de chat. Se dice
   siempre «estimado, inferido del correo»; nunca «no la usas».
5. **Propuestas en el chat** (conectado: van dentro del aviso del vigilante,
   una sección por suscripción, máx. 3 por barrido): un mensaje por suscripción con importe, periodo, próximo cargo (marcado
   «estimado» si sale de sumar el periodo), coste anual, motivo de la propuesta (poco uso, duplicada,
   subida de precio) y condiciones que consten en el correo (permanencia, fecha límite). Sin
   botones todavía: descartar o marcar en uso se hace con la herramienta `ahorro`
   («descarta netflix.com»). **Sin botón ni acción de cancelar en esta fase.**
6. **Reembolsos** (hecho en parte: (a) y (b); falta (c)): reglas con prueba positiva, como el vigilante: (a) mismo comercio, mismo importe y
   asunto en 48 h (ya hay `REPEAT_WINDOW_MS`), (b) cargo posterior a un correo de baja confirmada del
   mismo remitente, (c) devolución anunciada sin abono en 30 días. Cada caso redacta el borrador de la
   reclamación (la herramienta lo enseña con `ver=reembolsos`, sin destinatario);
   **enviarlo requiere aprobación del texto exacto y del destinatario**.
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

## Cómo corre en producción

- **Ticks**: el tick propio cada 6 h (`AhorroEscaneo`, hasta 5 pasadas por tick)
  y el barrido del vigilante cada 30 min comparten la fuente (`imapMailSource`)
  y la marca de escaneo; ambos apagados salvo `PA_AHORRO_ESCANEO=1`. La primera
  pasada solo siembra el historial (lo antiguo no se propone). El tick no avisa
  ni propone nada; las propuestas salen del barrido del vigilante: cada
  suscripción nueva se propone UNA vez en el aviso, con importe, periodo,
  próximo cargo y motivo (`revisar`, sin estimación de uso todavía: la pieza 4
  del diseño no existe como módulo). Solo un envío confirmado la marca como
  `propuesta`; si el envío falla, si hay silencio o si hay más de 3 nuevas,
  quedan pendientes (`ahorro_pendientes` en `ahorro_settings`) y se reintentan
  en el próximo barrido. El aviso del vigilante pasa por el árbitro global
  (`src/arbitro-avisos.ts`): un digest solo de ahorro es prioridad baja y es
  el primero en esperar si el día ya va cargado de avisos. Una suscripción que el dueño descartó o marcó en uso
  no se vuelve a proponer.
- **Herramienta `ahorro`** (solo el DM del dueño): `listar` (por defecto,
  `ver=suscripciones` o `ver=reembolsos`), `descartar` / `en_uso` (seguimiento
  local), `extracto` (CSV bancario que pasa Nico: `parseExtractoCsv` +
  `saveSignals`) y `escanear` (el mismo `scanMail` del vigilante, bajo demanda).
- **Lo que NO hace**: cancelar ni reclamar nada. No hay botón ni acción de
  cancelar en esta fase; la pieza 7 del diseño sigue sin hacerse.

## Qué no se ha verificado
- Precisión con correos reales (los fixtures son sintéticos, en español e inglés). Hace falta medirla con
  correo real de Nico, que no se ha leído ni se ha tocado.
- Formatos de otras divisas y de importes con varias líneas (se descartan, no se leen).
