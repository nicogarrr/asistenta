# Conéctate a la TV: primera vez

Asistenta puede buscar sola tu tele en la wifi, emparejarla y dejarla lista sin
que tengas que saber su IP. Lo normal es no tocar la terminal:

1. Enciende la tele y deja el PC en la **misma wifi** (no la red de invitados).
2. Dile a Asistenta, con tus palabras: **«Conéctate a la TV»**, «conecta la
   televisión», «configura la tele» o simplemente «enciende la tele» con la tele
   apagada de la app.
3. Asistenta busca en la red (unos 3 s), te enseña lo que ha visto y:
   - si hay **una sola** tele, la elige sola;
   - si hay **varias**, te las lista (marca, modelo e IP) y te dice el comando
     exacto para elegir;
   - si no ve ninguna, te da una lista de comprobaciones (tele apagada, otra
     red, firewall…).
4. En **LG webOS** sale un aviso en la pantalla: acéptalo con el mando (es el
   emparejamiento). En **Samsung** sale «Permitir». En **Roku** no hay que
   emparejar. En **Sony** hay que activar IP control y una clave PSK.
5. A partir de ahí ya puedes decir «enciende la tele», «abre Netflix», «baja el
   volumen» o «¿qué está viendo?».

También se puede hacer desde la terminal:

```
pa tv conectar         # primera conexión guiada (igual que setup sin IP)
pa tv setup            # busca y empareja (sin IP: cualquier marca; con IP: una LG)
pa tv buscar           # solo mirar qué teles hay (no toca nada)
pa tv teles            # teles ya guardadas (la activa, marcada)
pa tv usar <ip|nombre> # cambiar la tele activa sin volver a emparejar
```

## Qué activar en cada tele

| Marca | Antes / al conectar | Modo extra (opcional) |
|---|---|---|
| **LG webOS** | Acepta con el mando el aviso de emparejamiento. | Para captura de pantalla y Glasshouse: app «Developer Mode» de LG (webOS) con sesión iniciada. Para encender apagada del todo: «Encender con Wi-Fi» y `pa tv mac auto`. |
| **Samsung Tizen** | Pulsa «Permitir» en la tele. Si no sale: Ajustes > General > Gestor de dispositivos externos > Gestor de conexión de dispositivos. | — |
| **Roku** (o tele con Roku) | No se empareja: Ajustes > Sistema > Ajustes avanzados > Control por apps móviles > Acceso a la red. | — |
| **Sony Bravia** | Ajustes > Red > Home network setup > IP control, con una clave PSK. Luego `pa tv setup-sony <ip>`. | — |

## Dónde se guarda

La tele elegida queda en el **almacén privado (vault)** de Asistenta, no en un
`.env` ni en texto plano:

- `tv:host`, `tv:clientKey`, `tv:secure`, `tv:activeBrand`, `tv:mac`: la tele activa.
- `tv:tvs`: registro de todas las teles guardadas (nombre, modelo, MAC, UUID).
- La clave PSK de cada Sony: `tv:sonyPsk:<ip>`.

En Windows el vault es `vault.enc` dentro de la carpeta de estado y va protegido
con DPAPI (solo tu usuario de Windows puede abrirlo). No se registran claves ni
tokens en los logs.

## Si algo falla (en castellano)

- **«No veo ninguna tele…»**: enciéndela, misma wifi (no invitados), permite
  Node.js en redes privadas en el Firewall de Windows y que la wifi sea de tipo
  «Privada». Si sigue, dame su IP: `pa tv setup <ip>`.
- **No llego / puerto cerrado**: revisa que no haya otra red o un firewall entre
  el PC y la tele (LG: 3000/3001; Samsung: 8001/8002; Roku: 8060).
- **Emparejamiento rechazado**: en LG borra Asistenta de la lista de dispositivos
  conectados y repite; en Samsung pulsa «Permitir» al salir el aviso.
- **Timeout esperando el aviso**: repite y acepta en la tele con el mando. En LG,
  para las funciones avanzadas, comprueba el modo desarrollador.
- **Varias teles**: elige con el comando que te indique (`pa tv setup <ip>`,
  `pa tv setup-samsung <ip>`, `pa tv setup-roku <ip>` o `pa tv setup-sony <ip>`).

## Variables de entorno de la tele

No hacen falta para conectarla; solo ajustan tiempos si tu tele es lenta:

- `PA_TV_KEY_TIMEOUT_MS`: cuánto espera una tecla del mando (1000–30000 ms).
- `PA_TV_CMD_TIMEOUT_MS`: cuánto espera la respuesta de una orden (2000–60000 ms).
- `PA_TV_KEY_GRACE_MS`: margen extra tras enviar una tecla.
- `PA_TV_KEY_GAP_MS`: pausa entre teclas de una ráfaga (0–2000 ms).
- `PA_TV_SESSION_IDLE_MS`: reutiliza la conexión con la LG y la cierra tras ese
  tiempo sin uso (0 = abrir y cerrar en cada orden).
