# Producto Asistenta: superficie y primera configuración

Fecha de la auditoría: 20 de diciembre de 2026. Objetivo de la v1.0: **Windows 10/11 x64**, instalación y primer uso sin tocar archivos de configuración. Linux y una VM se mantienen como modo servidor (`PA_DESKTOP=off`), no como experiencia principal.

## Decisión

Asistenta ya tiene más capacidades de las que un producto debería enseñar a la vez. La limpieza de superficie separa tres capas:

| Capa | Qué significa | Regla de producto |
| --- | --- | --- |
| **Esencial** | Lo que necesita alguien que acaba de instalar | Se entrega funcionando tras el asistente; sin flags ni documentación previa |
| **Complemento** | Funciones reales que dependen de una cuenta, un dispositivo o una decisión del dueño | Se activan cuando se necesitan; el panel y el chat dicen cómo |
| **Experimental** | Integraciones o modos que aún cambian o exigen montaje especial | Oculto en la configuración inicial; nunca se presenta como estable |

La lista viva está en `src/producto/superficie.ts` y se puede consultar sin gastar modelo:

```powershell
node dist\cli.js producto
node dist\cli.js producto --json
```

`PA_PRODUCT_PROFILE=esencial|avanzado` guarda el perfil elegido. El perfil no activa permisos peligrosos: solo decide el punto de partida y qué complementos se presentan primero. Las protecciones de la puerta de permisos siguen igual.

## Auditoría de superficie

### Esencial (v1.0)

| Capacidad | Activación | Decisión |
| --- | --- | --- |
| Telegram | Token + ID guardados por el asistente | Canal principal y aprobaciones |
| Panel web local | `127.0.0.1:8787`, `pa panel` | Centro de estado, chat y configuración visible |
| Modelo y proveedor | Clave en la caja fuerte, `PA_PROVIDER_PRESET` | Se elige en el asistente; el preset se puede cambiar en `.env` |
| Memoria, perfil y aprendizaje | Encendido por defecto | Sin configuración adicional |
| Recordatorios, tareas, objetivos y rutinas | Incluido con Telegram; `PA_TIMEZONE` | El asistente guarda la zona horaria |
| Buscar y leer en la web | Incluido | Sin cuenta adicional |
| Control básico del PC (Windows) | `PA_DESKTOP=on` en Windows | El asistente lo activa; en servidor queda `off` |
| Copias y restauración | `pa backup` | Visible desde el primer día |
| Estado, diagnóstico y auditoría | `pa status`, `pa doctor`, `pa diagnose`, `pa auditoria` | Para saber qué falta y qué pasó |

### Complementos

| Capacidad | Activación | Por qué es complemento |
| --- | --- | --- |
| Voz local y llamada en el panel | `PA_VOZ_LIVE=1`, `/voz` | Necesita micrófono, modelo de voz y permiso del navegador |
| Dictado en cualquier app | `PA_DICTADO=1` | Atajo de teclado opcional |
| Correo | `/conexiones` o SMTP + vault | Requiere cuenta y consentimiento |
| Calendario, contactos y Drive | `PA_CONECTORES_OAUTH=1`, `pa google conectar` | OAuth externo |
| Tele LG webOS | «Conéctate a la TV» o `pa tv conectar` | Depende de la red y del televisor |
| Bandeja, Kindle y vigilancia de precios | Uso desde Telegram; `PA_BANDEJA_HORA` | Flujo opcional de lectura y compras |
| OCR y documentos locales | `PA_OCR_LOCAL=1` | Algunas variantes necesitan Python y pesos locales |
| Orbit (Jarvis con webcam) | `pa orbit --abrir`; `PA_ORBIT_CONECTORES=1`, `PA_ORBIT_VOZ_LIVE=1` | Interfaz espacial opcional |
| iPhone y Android (Stardive) | `PA_MOVIL_PUENTE=1`, token del puente y emparejamiento | Depende de un teléfono y del puente local |
| Servidores MCP | `PA_MCP_HTTP=1`, `pa mcp conectar` | Herramientas externas |
| Shell aislada en Docker | `PA_SHELL_SANDBOX=docker` | Requiere Docker y es una decisión de seguridad |
| Móvil, PWA y avisos | Tailscale + PWA; `PA_PUSH` | Requiere configurar el acceso remoto |
| GerarAI y alertas externas | `PA_GERARAI_URL` y vault; `/alerts/ingest` | Integraciones de terceros |

### Experimental (fuera de la configuración inicial)

| Capacidad | Activación | Decisión |
| --- | --- | --- |
| Multiusuario y roles | `PA_MULTIUSUARIO=1` | No mostrar hasta tener flujo de invitaciones probado |
| Dispositivos emparejados | `PA_DISPOSITIVOS=1` | Sin transporte de producto cerrado |
| Control UI `/app` (OpenClaw) | `npm run app:build`, `PA_APP_UI_DIST` | Interfaz alternativa en construcción |
| iPhone por BLE o WebDriverAgent | `PA_IPHONE_BLE=1` o `PA_IPHONE_WDA=1` | Montaje especial; Stardive es la vía principal |
| WhatsApp, Signal y correo como canal | `PA_WHATSAPP_CANAL=1`, `PA_SIGNAL_CANAL=1`, `PA_CORREO_CANAL=1` | Canales en evolución |
| Webhooks y scripts propios | `PA_WEBHOOK_PORT`, `PA_SCRIPTS=1` | Potencia para usuarios avanzados |
| Equipo multiagente y autoevolución | `PA_EQUIPO=1`, `PA_EVOLVE_PROPOSER` | Flujos que aún cambian |
| REA y modelo local Tintero | `PA_REA`, `PA_TINTERO=1` | Dependencias y hardware específicos |
| Skydive y bucle continuo | `PA_IPHONE_SKYDIVE=1`, `PA_LOOP=1` | Modo de laboratorio |
| Autoformación diaria | `PA_AUTOFORMACION=1` | Se puede apagar con `0`; no es parte del núcleo diario |
| Servidor señuelo | `PA_SENUELO=1` | Solo para escenarios de seguridad |

## Asistente único de primera configuración

El asistente es `instalar.bat` en una copia del repositorio, o «Configurar Asistenta» en el instalador `.exe`. Ambos usan `scripts/instalar.mjs` como única implementación. En una terminal, `node scripts/instalar.mjs` hace lo mismo. `pa setup` en Windows deriva al mismo instalador; `pa onboard` queda como guía de diagnóstico, sin guardar cambios.

Recorrido implementado (`test/instalar-producto.test.ts` lo cubre):

1. Comprueba Node 24, npm, internet, permisos y que la carpeta sea segura (fuera de OneDrive, ZIP o carpeta del sistema).
2. Instala dependencias y compila si hace falta.
3. Crea `.env` desde `.env.example` sin copiar secretos.
4. Crea o abre la caja fuerte.
5. Pide token de Telegram y lo valida; detecta tu ID cuando le escribes al bot o lo pide a mano.
6. Pide la clave del modelo (salvo `opencode-local`) y la guarda en la caja fuerte.
7. Pregunta nombre y perfil (Esencial por defecto; Avanzado opcional).
8. Guarda la zona horaria del sistema y, en Windows, activa `PA_DESKTOP=on`.
9. Instala el arranque automático con Windows y enciende Asistenta por la tarea programada (por defecto sí).
10. Deja claro el siguiente paso: escribir al bot o abrir el panel con `pa panel`.

Defaults de seguridad que no cambia el asistente:

- `PA_SHELL_SANDBOX` sigue en `off` salvo que el usuario lo active.
- El control total, `PA_ORDEN_DIRECTA`, `PA_TURBO_IPHONE`, los pagos y las credenciales siguen pasando por la puerta de permisos.
- Las claves y tokens nunca se imprimen ni se guardan en `.env`.
- Los complementos y lo experimental no se encienden solos.

Los detalles de instalación, problemas frecuentes y recuperación están en [`app-windows.md`](app-windows.md) y [`windows-startup.md`](windows-startup.md).

## Criterios para dar por cerrada la v1.0

- [ ] Instalador limpio en Windows 10/11 sin administrador, con prueba real en VM limpia.
- [ ] Primera conversación de extremo a extremo: asistente, Telegram, mensaje de prueba y panel.
- [ ] `npm run build` y la batería de pruebas en verde en CI Windows y Linux.
- [ ] Instalador firmado o plan de firma publicado; nunca pedir saltarse SmartScreen.
- [ ] Autoactualización por releases estables con rollback, no por la rama `main` del usuario.
- [ ] Panel con estado de configuración comprensible: conectado, falta configurar, experimental oculto.
- [ ] Documentación de usuario separada de notas de QA y de documentación de desarrollo.
- [ ] Política de privacidad y borrado/exportación de datos revisadas antes de distribuir.

Lo que no promete la v1.0: macOS, escritorio Linux completo ni que todas las integraciones externas funcionen sin cuenta, dispositivo o montaje propio.

## Estado de la limpieza

- `.env.example` se queda como referencia técnica completa, pero el usuario normal no lo edita: lo hace el asistente. La limpieza también corrigió las variables de voz en vivo, Orbit, agentes y STT OpenRouter que faltaban, y retiró las antiguas de iPhone que ya no lee el código.
- `pa producto` enseña la clasificación vigente sin leer secretos y `PA_PRODUCT_PROFILE` guarda el perfil elegido.
- Las capacidades experimentales siguen en el repositorio, pero no aparecen en la ruta de primera configuración.
- La documentación de producto manda sobre notas antiguas de QA cuando hay conflicto; las notas de QA se conservan como evidencia, no como guía de usuario.
