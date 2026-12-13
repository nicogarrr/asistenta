# Conectores reales tras flag

Catálogo unificado de correo, calendario, Drive y mensajería en **solo
lectura**, con estado de conexión, búsqueda unificada de metadatos y
propuestas de escritura. Todo lo nuevo nace **apagado** y ninguna cuenta se
activa desde el código: conectar sigue siendo el flujo manual con
confirmación explícita (`/conexiones`, `pa conexiones conectar …`,
`pa google conectar`).

## El flag

`PA_CONECTORES_REALES=1` (solo el valor exacto `1`; cualquier otra cosa, o su
ausencia, apaga). Con el flag apagado:

- no se lee Drive ni mensajería,
- no hay búsqueda unificada,
- no se registran propuestas de escritura.

GitHub, Gmail y Calendario ya existían antes del flag y no cambian: siguen
con sus fichas de solo lectura, su tope horario y su registro de uso.

**GerarAI es otro conector opcional más, en la misma categoría que Gmail o
Calendar** (decisión de Nicolás, 2026-12-13): fuera del núcleo y del camino
crítico, con su propio flag (`PA_GERARAI_LECTURA_V2=1`) y su guía
([gerarai-cliente.md](gerarai-cliente.md),
[gerarai-prueba-en-vivo.md](gerarai-prueba-en-vivo.md)). Sin GerarAI
—sin configurar, caído o apagado— Asistenta funciona igual: ninguna llamada
a GerarAI en el arranque, la herramienta solo llama bajo petición y la
sección del resumen se omite si falla. Nunca bloquea el arranque ni un
turno.

## Catálogo (solo lectura, metadatos)

| Conector | Qué lee | Cuenta exacta | Gasto |
| --- | --- | --- | --- |
| Gmail (correo) | Remitente, asunto, fecha y si está leído. Cabeceras IMAP, solo bajo petición; nunca el cuerpo | Cuenta de Google propia con contraseña de aplicación | 0 € |
| Google Calendar | Título y horas de los próximos eventos; nunca asistentes, enlaces ni descripciones | Cuenta de Google propia, OAuth PKCE, scope `calendar.readonly` | 0 € |
| Google Drive | Nombre, tipo, fecha de modificación y tamaño; nunca descarga ni exporta contenido | Cuenta de Google propia, OAuth PKCE, scope `drive.readonly` | 0 € |
| Mensajería | Canal, chat y fecha; nunca el texto del mensaje | Bot de Telegram propio. **WhatsApp no se activa por esta ficha** (canal tras `PA_WHATSAPP_CANAL`) | 0 € (Telegram) |
| GitHub | Número, título, estado y fecha de las PR abiertas de los repos elegidos | Token fine-grained propio, solo lectura, solo repos elegidos | 0 € |

Notas de gasto y cuentas, exactas:

- **Google OAuth readonly: 0 €.** El cliente OAuth es propio («App de
  escritorio» en Google Cloud, flujo PKCE con redirección a 127.0.0.1; ver
  `docs/google.md`). Los scopes de esta capa son solo de lectura
  (`calendar.readonly`, `drive.readonly`, `contacts.readonly` ya existía).
  No hay claves de terceros ni facturación.
- **Telegram bot: 0 €.** La fuente de mensajería es un bot **dedicado**
  (segundo bot de BotFather, nunca el del canal principal), conectado con
  `pa conexiones conectar mensajeria` tras `PA_CONECTORES_REALES=1`: se lee
  con `getUpdates` sin `offset` (mirar sin confirmar, no se consume nada) y
  solo salen canal/chat/fecha. Sin ficha conectada o con el flag apagado no
  se toca red ni bóveda. Pasos en [conectores-1-paso.md](conectores-1-paso.md).
- **WhatsApp: no activar por esta ficha.** Como canal vive tras
  `PA_WHATSAPP_CANAL=1` en el gateway (tabla única
  `src/channels/capabilities.ts`); la API oficial exige una cuenta de
  empresa verificada y cobra por conversación, y las vías no oficiales
  arriesgan el número personal.
- Gmail por IMAP y el token de GitHub también son 0 € con cuentas propias.

## Búsqueda unificada

`buscarUnificado` (acción `buscar` de `conexiones_leer`) busca el texto solo
en **metadatos**: asunto/remitente del correo, título del evento, nombre del
archivo y nombre del chat. Nunca busca dentro de cuerpos ni contenidos (eso
revelaría su texto por acierto o fallo) y nunca devuelve cuerpos. Cada fuente
declara su estado (`ok`, `sin_ficha_conectada`, `no_activada`, `error`); una
fuente que falla no tumba a las demás ni se disfraza de «sin resultados».

## Estado de conexión

`estadoConexiones` (acción `catalogo`) devuelve, sin red y sin tokens, cada
entrada del catálogo con su estado (`apagado`, `sin_ficha`, `conectada`,
`pendiente`, `caducada`, `revocada`), sus fichas y si cada una puede leerse
ahora mismo (conectada + alcance `leer` + flag si la entrada lo requiere).

## Escritura: solo propuesta, sin ejecutor

No existe ninguna acción que escriba en una cuenta. Lo único posible es
**proponer** (`enviar_correo`, `crear_evento`, `compartir_drive`,
`enviar_mensaje`) con destino y resumen. La propuesta pide **aprobación
única** al broker de aprobaciones (`onceOnly`: ni «por ahora» ni «siempre»,
una sola decisión y caduca). Aunque se apruebe, queda marcada
`aprobada_sin_ejecutor` y `ejecutada: false` para siempre: **no hay ejecutor**
que la lleve a cabo. Si algún día se quiere ejecutar, será otra pieza, con su
propio diseño y su propia aprobación.

## Seguridad heredada de las fichas

Cada lectura pasa por `conToken`: ficha `conectada`, alcance `leer` exacto
(confirmar una ficha con alcance de escritura sigue denegado), recurso
elegido si lo hay, tope de lecturas por hora y registro de uso sin tokens ni
contenido. Un 401 del proveedor marca la ficha `caducada` y borra el token.
Los tokens viven solo en el vault local; ni el catálogo, ni la búsqueda, ni
las propuestas los ven.
