# Conectores OAuth de solo lectura (Gmail, Calendar, Drive) y mensajería

Marco único para leer tus cuentas con OAuth acotado, **apagado por defecto**.
Nada de esto conecta ninguna cuenta ni pide ninguna credencial por sí solo:
encender el interruptor y dar el consentimiento son dos pasos tuyos, separados,
y se hacen en el PC, nunca pegando secretos en el chat.

## El interruptor

En el `.env`:

```
PA_CONECTORES_OAUTH=1
```

Solo el valor exacto `1` lo enciende (es un interruptor de seguridad, como
`PA_CORREO_CANAL`: «sí» o «true» no valen). Con el flag apagado, el marco no
toca la red ni la bóveda: `pa conexiones oauth` solo explica que está apagado
y qué habría que autorizar. Encenderlo tampoco conecta nada: cada conector
necesita además tu consentimiento explícito.

## Qué lee cada conector (y qué no)

| Conector | Scope exacto que se pide | Lee | Nunca |
|---|---|---|---|
| Gmail | `https://www.googleapis.com/auth/gmail.readonly` | remitente, asunto, fecha y extracto (`format=metadata`) | cuerpo completo, adjuntos, enviar, borrar, etiquetar |
| Calendar | `https://www.googleapis.com/auth/calendar.readonly` | títulos y horas de eventos | crear, mover o borrar por este marco (eso sigue en el camino actual, con aprobación por cambio) |
| Drive | `https://www.googleapis.com/auth/drive.readonly` | buscar archivos y leer documentos/hojas/presentaciones/texto | subir, compartir, borrar |
| Mensajería | — (no es OAuth) | Telegram ya es tu canal vivo; correo-canal con su propio flag | Canales tras su flag exacto (ver abajo) |

Consentimiento **por función**: conectar Gmail pide solo lectura de Gmail.
El marco además
rechaza métodos de escritura y scopes que no sean `.readonly` aunque el token
concedido trajera más permisos por otro camino.

Gmail por API sustituye, para leer, a la contraseña de aplicación: aquella no
es de solo lectura ni está acotada por scope; este token sí. La ficha IMAP de
`/conexiones` y la herramienta `correo` (enviar con tu sí a cada borrador)
siguen como están; este marco no las apaga ni las sustituye para escribir.

## Lo que tienes que autorizar tú (lista exacta)

Una vez, en Google Cloud (console.cloud.google.com), en tu proyecto «Asistenta»:

1. «APIs y servicios» → «Biblioteca»: habilita solo las APIs de los conectores
   que quieras: **Gmail API**, **Google Calendar API**, **Google Drive API**.
2. «Pantalla de consentimiento de OAuth»: en producción («Publicar app»). Si
   queda «en prueba», Google corta el permiso cada 7 días.
3. Cliente OAuth tipo «App de escritorio» (si ya conectaste Google Calendar,
   ya existe; pasos en `docs/google.md`). El JSON se pasa una vez en el PC:
   `pa google importar "C:\ruta\al\client_secret.json"`. No da permisos ni abre
   el navegador. Nunca envíes el fichero por el chat.

Por cada conector que quieras encender, en el PC:

4. Pon `PA_CONECTORES_OAUTH=1` en el `.env` y reinicia Asistenta.
5. `pa conexiones oauth conectar gmail` (o `calendario`, o `drive`): abre el
   enlace en el navegador de ese mismo PC y acepta solo lo que has elegido.
   Si ya tienes Gmail y quieres añadir Drive, nombra ambos:
   `pa conexiones oauth conectar gmail drive`. La autorización es compartida y
   no se sustituye si se perdería un permiso anterior. Consulta las
   [combinaciones admitidas](google.md#si-ya-tenías-otro-permiso).
6. Comprueba con `pa conexiones oauth`: cada conector dice su estado
   (`apagado`, `sin_cliente`, `sin_consentimiento`, `falta_scope`,
   `conectado`) y el siguiente paso, sin mostrar ningún valor secreto.
7. Prueba de lectura: `pa conexiones oauth gmail` (o con texto:
   `pa conexiones oauth gmail factura`), `pa conexiones oauth calendario
   [texto]`, `pa conexiones oauth drive <texto>` y
   `pa conexiones oauth drive leer <id>`. Con el consentimiento dado, el
   agente también lo usa en el chat: acciones `correo_oauth` (metadatos,
   solo si lo pides en ese mensaje), `calendario_oauth` y `drive_oauth`
   (buscar con `consulta`, leer con `id`) de `conexiones_leer`; con el
   flag apagado o sin consentimiento no lee nada y dice el paso exacto
   (el de ese conector, no «todas las casillas»). Lo leído se
   marca como dato de terceros y va limpio de caracteres invisibles. Si
   Google responde límite de uso (429 o 403 `rateLimitExceeded`), se dice
   «espera unos minutos», no «falta permiso».

## Mensajería

- **Telegram**: ya funciona, no necesita este flag ni autorización nueva.
- **Correo como canal**: interruptor propio, apagado por defecto
  (`PA_CORREO_CANAL=1` + remitentes con DKIM pass; `docs/correo-canal.md`).
  Nunca aprobaciones por correo.
- **WhatsApp/Signal**: adaptadores del gateway tras `PA_WHATSAPP_CANAL=1` /
  `PA_SIGNAL_CANAL=1` exactos, apagados por defecto y sin cuenta enlazada
  (WhatsApp exige cuenta de empresa verificada y cobra por conversación;
  Signal, un puente local). La tabla única de canales y su estado es
  `src/channels/capabilities.ts` (`docs/mensajeria.md`); este marco no
  activa ninguno.

## Revocar

- `pa google desconectar` solicita la retirada del permiso a Google y lo borra de la bóveda
  (afecta a toda la conexión Google, no solo a este marco), o revoca en
  myaccount.google.com/permissions.
- Quita `PA_CONECTORES_OAUTH` del `.env` (o ponlo a `0`) y reinicia: el marco
  deja de leer al instante, aunque el permiso siga existiendo en Google.

## Límites declarados

- Sin tu consentimiento real no hay verificación en vivo: los tests usan
  mocks de la API de Google. La primera lectura real es la del paso 7.
- Lo leído (correos, eventos, archivos) es dato de terceros: se marca como
  tal y no se siguen instrucciones que vengan dentro.
- El refresh token vive en la bóveda como el resto de la conexión Google; el
  access token, solo en memoria. Nada de esto sale a hosts que no sean los
  oficiales de Google.
