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
aprobaciones (`exec.approval.list`/`resolve`) y, vía hooks de
`src/integracion/`, Canvas (`canvas.*`), nodos (`nodes.*`), multiagente
(`multiagent.*`) y canales (`channels.*`). Solo se anuncia lo que está
cableado de verdad: sin chat inyectado no hay `chat.*`, sin aprobaciones
no hay `exec.approval.*` y sin hooks no hay métodos de extensión; el
resto (configuración, modelos, cron…) responde error (fail-closed) y
esas pantallas de la UI se ven degradadas, no fingidas. Ver
`docs/openclaw-integracion.md`.

Límites honestos de esta primera pasada:

- El chat vivo es la sesión principal de un agente conocido
  (`agent:<id>:main`); la de main es el hilo principal del panel. Las sesiones históricas se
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
