# La app en /app: misma interfaz en PC y móvil

Además del panel de siempre (`/`), Asistenta puede servir en `/app` la
Control UI vendorizada de OpenClaw (ver `vendor/openclaw-ui/README.md`):
la misma interfaz exacta en el navegador del PC y en el móvil, instalable
como PWA y reutilizable en la cáscara Capacitor.

## Construirla (una vez por actualización del pin)

```sh
npm run app:build
```

Descarga el fuente fijado por SHA, verifica su SHA-256, instala con
`pnpm install --frozen-lockfile` y compila con el build oficial de
upstream. El resultado queda en `vendor/openclaw-ui/dist` (gitignored).
Sin dist, `/app` responde 503 explicando este comando y el panel sigue
funcionando igual.

## Entrar

1. Arranca Asistenta como siempre y abre `http://127.0.0.1:<puerto>/app/`
   en el PC, o la dirección https de Tailscale Serve terminada en `/app/`
   desde el móvil (mismo host permitido que el panel).
2. La UI pide la URL del gateway y el token: la URL ya es la de la propia
   página (`ws(s)://<host>/app`) y el token es **el token del panel**, el
   mismo de `/`. No hay emparejamiento de dispositivo ni cuentas nuevas.
3. En el móvil, «Añadir a pantalla de inicio» / «Instalar app» la deja
   como PWA con scope `/app/`, icono de Asistenta y pantalla completa.

## Qué funciona hoy (adaptador Gateway v4)

El adaptador (`src/webui/openclaw-gateway.ts`) implementa sobre lo que
Asistenta ya expone: `health`, `status`, `agents.list`, `sessions.list`,
suscripciones de sesiones, `chat.history`/`chat.startup`, `chat.send`
con streaming (`chat` delta/final), `chat.abort`/`sessions.abort` y
aprobaciones (`exec.approval.list`/`resolve`). Solo se anuncia lo que
está cableado de verdad: sin chat inyectado no hay `chat.*`, sin
aprobaciones no hay `exec.approval.*`, y aprobaciones de plugin/sistema,
configuración, modelos, canales, cron, nodos, Canvas y multiagente no
se anuncian y responden error (fail-closed): esas pantallas de la UI se
ven degradadas, no fingidas.

Nodos, Canvas/A2UI y multiagente tienen hooks tipados
(`GatewayExtensionHooks` en el adaptador, inyectables vía
`gatewayExtensions` de `WebUiDeps`/`startWebUi`) para enchufar su core
cuando exista, sin duplicar su lógica en el gateway. Hasta que un hook
se inyecte, su método y sus eventos no existen para la UI; al inyectarlo
se anuncian solo ese método, sus eventos declarados y sus capacidades,
con el ámbito que declare. La integración con ese core es posterior a
que aterrice; esta PR no la anticipa ni la simula.

Límites honestos de esta primera pasada:

- El chat vivo es el hilo principal del panel. Las sesiones históricas se
  listan como solo lectura y no exponen transcript; el historial que se
  ve en `/app` es el de los turnos hechos desde `/app` en esta ejecución.
- Los adjuntos del compositor se rechazan con error visible: el chat del
  panel aún no los recibe por esta vía. Imágenes y archivos de la
  respuesta se anuncian en texto, sin descargar desde `/app`.
- «Permitir siempre» equivale al `always` de Asistenta; no hay decisión
  «por ahora» (`session`) en esta UI. Lo que solo admite «una vez» lo
  sigue imponiendo el broker.
- La identidad de dispositivo que firma la UI se acepta pero no es
  credencial: manda el token del panel y no se emite token de dispositivo.

## Capacitor (app nativa)

La misma UI, dos caminos en `movil/`:

- **Remoto (recomendado):** la cáscara abre tu `/app` por Tailscale. En
  `movil/capacitor.config.json` añade tu URL como `server.url`
  (`https://tu-pc.tu-red.ts.net/app/`) y mantén `allowNavigation`
  limitado a `*.ts.net`. Actualizar la UI no exige recompilar la app.
- **Empaquetado:** copia `vendor/openclaw-ui/dist` a `movil/www`, haz
  `npx cap sync` y, al abrir, apunta la URL del gateway a
  `wss://tu-pc.tu-red.ts.net/app` con el token del panel. El adaptador
  acepta el origen local de la webview de Capacitor; la autenticación
  sigue siendo el token.

Nada de esto se instala ni se publica solo: tiendas y firma siguen el
checklist de `docs/movil-nativo-tiendas.md`.
