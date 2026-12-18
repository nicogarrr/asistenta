# Canales, plugins y SKILL.md estilo OpenClaw (cimiento seguro)

Cimiento en `src/canales/` para crecer como OpenClaw — muchos canales,
plugins con manifiesto y skills en `SKILL.md` — sin heredar su superficie de
riesgo. No carga código de terceros: deja el SDK, el registro validado, los
bindings y la política que cualquier adaptador tiene que pasar, y la
convergencia (`src/canales/convergencia.ts`) que los conecta con el
`ChannelRegistry` real, con el registro multiagente y con el almacén de
skills. Los adaptadores Slack/Discord/Matrix/WebChat ya entran por esta
puerta, cada uno tras su flag apagado (ver `docs/mensajeria.md`).

## Regla de cimiento: solo canales oficiales

Un canal solo es admisible si usa la **API oficial documentada** del
proveedor o un **protocolo estándar abierto**:

| Canal | Transporte exigido |
|---|---|
| `telegram` | `api-oficial` (Bot API) |
| `whatsapp-cloud` | `api-oficial` (Cloud API de Meta, cuenta Business) |
| `slack` | `api-oficial` |
| `discord` | `api-oficial` |
| `correo` | `protocolo-estandar` (IMAP/SMTP) |
| `matrix` | `protocolo-estandar` |
| `webchat` | `local` (panel propio) |

Los puentes no oficiales — WhatsApp con la cuenta personal, iMessage por
relay, scraping de sesión, Signal sin API oficial de bot — **no son
cimiento**: `validarManifiesto` los rechaza por id, y la política deniega
acciones que lleguen por un canal fuera de la lista. Si algún día se quiere
uno, será una decisión explícita y aislada, nunca la base sobre la que
descansan bindings, aprobaciones o memoria.

## Manifiesto de plugin (`manifiesto.ts`)

Todo plugin declara antes de cargarse:

```json
{
  "id": "telegram-oficial",
  "nombre": "Telegram (Bot API)",
  "version": "1.2.0",
  "apiVersion": 1,
  "tipo": "canal",
  "descripcion": "Canal de Telegram por la Bot API oficial.",
  "licencia": "MIT",
  "sha256": "<64 hex del paquete instalado>",
  "entrypoint": "dist/index.js",
  "capacidades": ["canal.recibir", "canal.enviar", "canal.botones"],
  "canal": {
    "id": "telegram",
    "transporte": "api-oficial",
    "documentacion": "https://core.telegram.org/bots/api",
    "multicuenta": true,
    "peers": ["dm", "grupo", "canal"]
  },
  "requiereSandbox": false
}
```

Validación estricta y con todos los errores de una vez:

- Claves desconocidas fuera (un manifiesto no es un cajón).
- `licencia` SPDX de la lista permitida y `sha256` obligatorios: sin
  licencia o sin hash no hay plugin, igual que con las skills.
- `entrypoint` relativo dentro del paquete; `..`, absolutos y URLs fuera.
- Capacidades de lista cerrada (`canal.*`, `herramientas`, `red.saliente`,
  `ficheros.leer/escribir`, `procesos.ejecutar`, `secretos.leer`,
  `memoria.leer/escribir`) y coherentes con el tipo: un plugin de
  herramienta no declara canal, y `procesos.ejecutar` exige
  `requiereSandbox: true`.

## Registro y ciclo de vida (`registro.ts`)

`RegistroPlugins` es la única puerta:

- Registra solo con manifiesto válido; id único y **un plugin por canal**
  (dos adaptadores del mismo canal se pelean por la sesión; las cuentas se
  separan con bindings).
- Se puede conceder menos capacidad de la declarada, nunca más: pedir una
  no declarada es error, no concesión silenciosa.
- Estados: `registrado → inicializado → activo → detenido`, con `error`
  tras un gancho que explota (con el motivo guardado). Activar inicializa
  si hace falta y es idempotente; detener nunca explota hacia fuera.
- Sin sandbox disponible no se activa quien lo exige.
- Solo un plugin `activo` enruta (`pluginActivoDeCanal`).

## Bindings canal/cuenta/peer → agente (`registro.ts`)

Qué agente atiende cada conversación, estilo OpenClaw:

```ts
bindings.anadir({ id: 'defecto', canal: 'telegram', cuentaId: '*', agenteId: 'principal' });
bindings.anadir({ id: 'trabajo', canal: 'telegram', cuentaId: 'trabajo', agenteId: 'laboral' });
bindings.anadir({
  id: 'familia', canal: 'telegram', cuentaId: 'personal',
  peerId: '-100123', peerTipo: 'grupo', agenteId: 'familia',
});
```

Resolución determinista y que falla cerrada: gana el más específico
(peer > cuenta > tipo de peer), `prioridad` desempata, y una ambigüedad
real — misma especificidad y prioridad con agentes distintos — no enruta a
nadie en vez de elegir al azar. Sin binding tampoco hay ruta.

## SKILL.md (`skill-md.ts`)

Formato agentskills/OpenClaw con subconjunto YAML acotado (sin anclas, sin
claves duplicadas, sin tabuladores; listas en línea o de bloque):

```markdown
---
name: resumir-audio
description: Resume una nota de voz en tres frases.
version: 1.0.0
license: MIT
sha256: <hash del cuerpo, ver hashCuerpoSkill>
scripts: true
requires:
  bins: [ffmpeg]
  env: [OPENAI_API_KEY]
  os: [linux, darwin, win32]
  capabilities: [procesos.ejecutar, ficheros.leer]
---
# Resumir audio

Transcribe con ffmpeg y resume en tres frases claras.
```

- `parsearSkillMd` exige `name` (slug), `description` y cuerpo real, y
  valida requisitos: binarios por nombre (nunca rutas ni shell), variables
  por nombre (nunca valores), sistema y capacidades conocidas.
- `admitirSkill` es la puerta de terceros: **sin licencia permitida o sin
  `sha256` que coincida con el cuerpo, la skill no entra**. El hash se
  calcula sobre el cuerpo normalizado (LF, sin espacios finales), así que
  editar la skill invalida la firma y hay que re-firmarla a conciencia.
- Los requisitos se comprueban contra el entorno real (binarios presentes,
  variables presentes, plataforma, capacidades concedidas) y una skill con
  `scripts: true` sin sandbox tampoco entra.

## Política sandbox/Gate (`politica.ts`)

Declarar una capacidad no es poder usarla sin más. `evaluarAccion` decide
por acción, siempre con motivos:

- **Denegar**: plugin no activo, capacidad no concedida, canal no oficial,
  `procesos.ejecutar`/`ficheros.escribir` sin sandbox, plugin que exige
  sandbox sin sandbox, o acción originada por una skill sin licencia/hash
  válido.
- **Gate** (aprueba el dueño antes de ejecutar): `canal.enviar`,
  `ficheros.escribir`, `procesos.ejecutar`, `secretos.leer` y
  `memoria.escribir`, aunque la capacidad esté concedida. Si lo pidió un
  peer, aprueba el dueño, nunca el peer.
- **Permitir**: lectura de bajo riesgo con capacidad concedida y plugin
  activo.

`canalPuedeAprobar` cierra el círculo: solo el dueño, solo por canal
oficial, y nunca por correo (un «sí» por correo se falsifica demasiado
fácil), en línea con `src/channels/capabilities.ts`.

## Qué falta para cablearlo (residuales)

- Cargador de paquetes desde disco que verifique el `sha256` del manifiesto
  contra los bytes reales antes de importar el entrypoint (los adaptadores
  propios ya entran por manifiesto declarado, ver
  `src/channels/externos.ts`).
- Cuentas del dueño para encender Slack/Discord/Matrix (cada uno tras su
  flag; sin cuenta el motivo queda declarado en el log) y la ruta del
  panel que inyecta/pinta WebChat.
- Configuración persistente de bindings del dueño que alimente el
  `ChannelRegistry` al arrancar (la resolución convergente ya enruta con
  `agenteId` y fail-closed cuando hay bindings configurados, ver
  `src/canales/convergencia.ts`).
- Importación de skills de terceros desde la superficie del dueño pasando
  por `admitirSkillMdParaStore` además del cribado de texto actual
  (`src/skills/import.ts`): la puerta de admisión ya existe y devuelve el
  `SkillDraft`; falta el comando que la llame.
