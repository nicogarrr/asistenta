# UI vendorizada en /app (OpenClaw Control UI)

La interfaz que se sirve en `/app` es la Control UI exacta de
[openclaw/openclaw](https://github.com/openclaw/openclaw), fijada por SHA
en `pin.json` (MIT, ver `LICENSE` y `THIRD_PARTY_NOTICES.md`). No se
reescribe ni se copia a mano en este repo: se descarga, se verifica y se
construye con scripts reproducibles.

```sh
npm run app:sync    # descarga el tarball fijado, verifica SHA-256 y extrae
npm run app:build   # sync si falta + pnpm install --frozen-lockfile + build oficial
```

- `upstream/` y `dist/` están gitignored: el fuente y el bundle se
  regeneran; lo que se versiona es el pin, los scripts y la licencia.
- El build usa el camino oficial de upstream (`node scripts/ui.js build`)
  con base `/app/`. La UI del pin es Solid + Vite (ya no Lit).
- Rebrand mínimo y determinista (`sync.mjs` + `build.mjs`): fuera marca,
  logo, mascota y arte promocional de OpenClaw; dentro nombre, wordmark
  de texto e iconos de Asistenta y manifest PWA con scope `/app/`. Si un
  ancla del rebrand cambia al subir el pin, el sync falla a propósito.
- El servidor sirve `dist/` en `/app` si existe; si no, responde 503 con
  el comando de build. El panel de siempre sigue en `/`.
- Los datos van por el adaptador Gateway WebSocket v4 de
  `src/webui/openclaw-gateway.ts` (mismo servidor y puerto, token del
  panel). Solo se anuncian en `hello-ok.features` los métodos, eventos y
  capacidades con cableado real detrás; el resto responde error.
  Nodos/Canvas/multiagente se enchufarán por hooks tipados cuando su
  core exista, sin anunciar métodos huérfanos mientras tanto.

Guía de uso en PC, móvil, PWA y Capacitor: `docs/app-ui.md`.
