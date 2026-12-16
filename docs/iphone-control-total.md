# iPhone: control total activado (gratis)

Guía única para Nicolás. Todo lo que se puede encender en código sin claves de
pago ya va encendido por defecto; lo que queda son pasos con tus manos en el
iPhone (y, solo para el control total tipo Stardive, una instalación única
desde el PC). **Soniox no se activa**: es de pago y no hace falta — Hex (que ya
tienes instalado) dicta gratis en el iPhone y Whisper local transcribe gratis
en el PC.

Qué significa «activado por defecto» en esta versión:

- **Push**: encendido salvo `PA_PUSH=0`. Cada dispositivo sigue necesitando su
  suscripción con el permiso de notificaciones aceptado en el propio iPhone;
  sin suscripción no se manda nada.
- **Órdenes al iPhone** (`iphone_orden`): catálogo ampliado — abrir app, abrir
  dirección web, WhatsApp, iMessage, llamada, recordatorio, evento, música,
  alarma, temporizador, nota, linterna, foco, brillo, portapapeles y `ping`
  de comprobación. Cada orden te pide aprobación salvo `ping`/`estado`;
  WhatsApp, iMessage y llamada preguntan **cada vez** (sin «Siempre»
  reutilizable). El «Siempre» del resto vale solo para esa acción exacta con
  esos mismos argumentos, nunca para la herramienta entera.
- **Polling de respaldo**: si el correo tarda o falla, el iPhone puede recoger
  las órdenes pendientes en `GET /api/atajo/ordenes` (mismo token del panel).
  Cada orden se entrega por polling una sola vez y caduca a los 30 minutos sin
  ejecutarse; el atajo apunta los `id` ya ejecutados para no repetir una orden
  que llegó por las dos vías.
- **Gestos sueltos** (puente ESP32/BLE): encendidos por defecto cuando ya hay
  puente configurado (`iphone:url` en el vault o `PA_IPHONE_URL`), como ya
  pasaba con BLE. `PA_IPHONE_GESTOS=0` los apaga. Cada paso sigue pidiendo
  permiso en la Gate.

Nada de esto está probado en un iPhone real todavía: el paso `ping` de abajo
es justo la comprobación de que tu montaje contesta.

---

## A. Hoy, sin instalar nada delicado

### A1. Hex para dictar (gratis, sustituye a Soniox)

Hex ya está instalado en tu iPhone y solo dicta: úsalo como teclado de voz en
cualquier campo (Telegram, la PWA, Notas…). Para hablar con Asistenta sin
teclear tienes dos vías gratis, sin Soniox:

- Dictar con Hex en el chat de Telegram o en el panel/PWA.
- La PWA `/voz` (A3), que transcribe con Whisper local en tu PC.

No pongas `PA_IPHONE_SKYDIVE=1` ni ninguna `SONIOX_API_KEY`: esa doble llave
es la única puerta a Soniox y queda apagada a propósito.

### A2. Atajo Siri / botón de acción «Pregunta a Asistenta»

En la app **Atajos** crea **Pregunta a Asistenta** (detalle y token exactos:
escribe `/atajos` en Telegram; ver también [atajos-iphone.md](atajos-iphone.md)):

1. **Dictar texto** (español).
2. **Obtener contenido de URL**: `POST https://tu-pc.tu-red.ts.net/api/atajo`,
   encabezado `Authorization: Bearer …`, cuerpo JSON `text` = Texto dictado,
   `modo` = `voz`.
3. **Leer texto** con Contenido de la URL.

- Siri: «Oye Siri, pregunta a Asistenta».
- Botón de acción: Ajustes → Botón de acción → Atajo → *Pregunta a Asistenta*.

Necesita el panel por Tailscale funcionando y Tailscale conectado en el
iPhone (conexión bajo demanda activada).

### A3. PWA `/voz` instalada + push

1. En Safari abre el panel por su dirección https de Tailscale, Compartir →
   **Añadir a pantalla de inicio** (iOS 16.4+ para push).
2. Abre la app instalada → Guía → paso «Llévame en el móvil» → **«Activar
   avisos en este dispositivo»** y acepta el permiso de notificaciones. El
   push ya va encendido en el PC (solo `PA_PUSH=0` lo apaga); este paso es la
   suscripción de tu iPhone, que nadie puede hacer por ti.
3. Pulsa **«Mandar aviso de prueba»** y comprueba que llega con la app cerrada.
4. Entra en `/voz` y habla: Whisper local en el PC transcribe gratis.

### A4. Automatización de correo «Orden de Asistenta» + polling

Escribe `/atajos` en Telegram: te manda remitente, clave `ASIS-…` y URLs
exactas. Monta:

1. Atajo **Orden de Asistenta** según la receta de `/atajos` (diccionario de
   entrada, anti-duplicados por `id` en `asistenta-ordenes.txt` de iCloud
   Drive, un *Si* por acción, y confirmación final a
   `POST /api/atajo/resultado`). Ojo con **foco**: el modo concreto (p. ej. No
   molestar) se elige al montar el atajo, porque Atajos no deja pasarlo como
   texto; la orden solo dice encender/apagar.
2. Automatización → Nueva → **Correo electrónico**: remitente = el correo de
   Asistenta, asunto contiene `ASIS-<clave>`, **Ejecutar inmediatamente** →
   Ejecutar atajo «Orden de Asistenta». Necesitas ese correo en la app Mail.
3. Automatización de respaldo (polling): Hora del día, cada hora, **Ejecutar
   inmediatamente** → Obtener contenido de URL `GET …/api/atajo/ordenes` con
   el mismo encabezado → recorrer `ordenes` ejecutando «Orden de Asistenta»
   con cada elemento. iOS no deja un polling cada pocos minutos sin tu mano:
   cada hora (o al abrir una app que uses mucho) es el compromiso gratis; el
   correo sigue siendo la vía rápida.
4. Comprueba el montaje entero sin tocar nada en el teléfono: pídeme
   **«haz un ping a mi iPhone»**. Si contesta «✅ Hecho en el iPhone:
   comprobar que el atajo contesta (ping)», correo/polling + atajo +
   confirmación funcionan. Después prueba una orden inocua («enciende la
   linterna de mi iPhone») y una con aprobación («manda un WhatsApp a…»).

---

## B. Voice Control: comandos personalizados (gratis, en el propio iPhone)

Ajustes → Accesibilidad → **Control por voz** → activar. En **Comandos →
Personalizados** puedes crear comandos de voz que ejecutan gestos grabados o
un atajo. Útil como manos libres local sin PC: por ejemplo, un comando
«pregunta a asistenta» que ejecute el atajo de A2, o gestos grabados para
tocar siempre el mismo sitio de una app. Límites honestos: los gestos son
coordenadas fijas (si la app cambia de diseño, se rompen), solo funciona con
la pantalla encendida y desbloqueada, y no ve la pantalla ni decide nada: es
un disparador, no un agente.

---

## C. Control total tipo Stardive, gratis y sin Mac

Stardive controla el iPhone con un runner XCUITest (iCTRL, Apache-2.0) que
corre **en el propio teléfono**: ve el árbol de accesibilidad y toca/escribe
en cualquier app. La ruta gratis sin Mac es sideload con Apple ID gratuito.
Esto sí es instalar algo delicado: hazlo solo si quieres ese nivel, y asume
los límites de abajo. **El cliente iCTRL dentro de asistenta es el siguiente
paso tras instalarlo**: hasta que el runner esté en tu iPhone y emparejado,
asistenta no puede hablar con él, y esta guía no finge lo contrario.

### C1. Instalación única desde el PC (Windows)

1. Instala **iLoader** (o el instalador de SideStore) en el PC y conecta el
   iPhone por cable una vez: instala **SideStore** en el iPhone firmándolo
   con tu Apple ID gratuito.
2. En el iPhone: Ajustes → General → **VPN y gestión de dispositivos** →
   confía en tu Apple ID de desarrollador.
3. Activa **Developer Mode**: Ajustes → Privacidad y seguridad → Modo de
   desarrollador → activar y reiniciar. Sin esto, el runner XCUITest no corre.
4. Desde SideStore instala el **runner iCTRL** y su **app compañera**
   (Stardive/iCTRL). Con Apple ID gratuito caben **3 apps sideload a la vez**
   (SideStore + runner + compañera ya son las 3) y la firma **caduca a los
   7 días**: hay que refrescarla desde SideStore (con el PC o con el método de
   refresco en segundo plano que SideStore permita en tu iOS); si caduca, el
   runner deja de abrir hasta refrescar.
5. En la app compañera, descarga/instala el **DDI** (Developer Disk Image)
   que te pida para tu versión de iOS: sin DDI el runner no puede controlar
   otras apps. Se hace en el teléfono, una vez por versión de iOS.

### C2. Emparejamiento y red

1. Abre la compañera, activa **Remote Access** y empareja siguiendo su flujo
   (código/QR) con el cliente que la controle.
2. Red: solo **LAN de casa o Tailscale**. El runner escucha en el puerto
   **8200**: **nunca lo expongas a internet** (nada de abrir el puerto en el
   router ni túneles públicos); quien llegue a ese puerto controla tu
   teléfono. Con Tailscale, el PC llega al iPhone sin abrir nada.
3. Espera el **banner** de iOS indicando que una automatización/control está
   activo mientras el runner corre: es normal y no se puede quitar; si no lo
   ves, el runner no está controlando nada.
4. Deja el iPhone desbloqueado y con la app compañera/runner en marcha
   durante el control; iOS puede parar el runner si bloqueas o si la firma
   caduca.

### C3. Límites que no se pueden maquillar

- 3 apps / 7 días con Apple ID gratuito (cuenta de pago de desarrollador lo
  quita, pero eso ya no es gratis y no se activa sin tu orden).
- El control es por accesibilidad (tocar/escribir donde el árbol lo permite),
  no magia: apps que dibujan todo en canvas se ven peor.
- Cada toque que asistenta haga por esta vía seguirá pasando por la Gate,
  igual que los gestos ESP32/BLE/WDA de hoy.
- Siguiente paso tras C1–C2: cliente iCTRL en asistenta (hablar con el runner
  en LAN/Tailscale, ver pantalla, tocar/escribir con aprobación por acción).
  Hasta entonces, el control real de hoy es A (órdenes Atajos) + puentes
  ESP32/BLE/WDA si los montas.

---

## Qué sigue necesitando tus manos (resumen)

1. A2: crear el atajo «Pregunta a Asistenta» (o confirmar que ya existe) y, si
   quieres, asignarlo al botón de acción.
2. A3: instalar la PWA y aceptar el permiso de notificaciones (suscripción
   push) + aviso de prueba.
3. A4: montar «Orden de Asistenta» + automatización de correo + automatización
   de polling, y pedir el `ping` de comprobación.
4. B (opcional): activar Voice Control y sus comandos personalizados.
5. C (opcional, control total): SideStore/iLoader desde el PC, Developer
   Mode, iCTRL runner + compañera, DDI, emparejamiento por LAN/Tailscale y
   refresco de firma cada 7 días.
