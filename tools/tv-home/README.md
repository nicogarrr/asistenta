# Custom webOS Home

[Validación local del IPK, versiones y avisos de webOS](docs/PAQUETE.md)

## Glasshouse Home → Custom (ZIP independiente)

Para [Glasshouse 0.170](https://github.com/rorygallagher2024/glasshouse/blob/v0.170.0/docs/development/WRITING-LAUNCHERS.md)
en webOS reciente, **no instales el servicio ni el hook** de la versión standalone de abajo.
Desde `tools/tv-home`, con las dependencias del repositorio y del launcher, Python 3.10+ y Chromium de Playwright:

```sh
npm run build:glasshouse   # Asistenta-Home-Custom-1.zip y SHA-256
npm run test:glasshouse    # reconstruye y prueba el ZIP con el kit simulado
```

- El ZIP contiene una página y recursos relativos; no incluye servicios, instalador ni puente Luna.
  Objetivo Chromium 108 o posterior. Las pruebas de navegador **no certifican la TV**.
- Si ya tienes un launcher Custom, **conserva su archivo antes de sustituirlo**.
  En [Home → Custom](https://github.com/rorygallagher2024/glasshouse/blob/v0.170.0/docs/dashboard/launchers.md#custom-launcher)
  elige el ZIP, no una URL. Para salir selecciona **Glasshouse Minimal** en Home.
  Esto cambia de launcher; no restaura el ZIP anterior.
- El orden, las entradas, las apps ocultas y «Más apps» proceden de Glasshouse. **↓** abre
  Todas las apps; desde la primera fila, **↑ → OK** abre Actualizaciones. **Atrás** vuelve;
  **Home** reinicia la vista. Se pausa al quedar cubierta sin abandonar la página del kit.
- La ficha permite comprobar publicaciones bajo demanda y abrir Homebrew si está visible.
  El kit no informa de la versión instalada ni acepta parámetros de instalación: no se añade
  ningún catálogo, no hay actualizaciones silenciosas. Si falta Nuvio, usa su instalador oficial.
  Moonlight y Aurora se abren por separado, sin alterar la sesión del PC.
- Ajustes guarda preferencias de pantalla en el kit, no claves. El tiempo usa Open-Meteo,
  como en la app independiente. Sin conexión, las apps siguen disponibles.

## Standalone (IPK)

A replacement home screen for LG webOS TVs — no ads, no recommendation rows, no
carousel of things you'll never watch. Just your apps, a clock, and the weather,
on an OLED-friendly near-black background.

It runs as a sideloaded web app and (optionally) takes over the **Home button** and
**boot** so the TV comes up straight into it. Everything lives inside the app
package: it bind-mounts nothing, edits no OS files, and a plain uninstall reverts
the TV completely.

> Screenshots and animations from upstream are not included in this tree
> (the image files were never committed here), so this README describes the
> screens in words instead of linking to missing files.

> Built and proven on an **LG OLED, webOS 24 (Rockhopper 9.2.1), Chromium 108**.
> Other rooted webOS 9/10 models should work; the Home-button key code may differ
> (see [Troubleshooting](#troubleshooting)).

---

## What you get

- **[Jugar en PC](docs/JUEGO_PC.md)** — one entry for installed Moonlight TV and
  Aurora clients, plus a manual A/B/A comparison. No pairing or settings changes.

- **Todas las apps** — press **↓** from the five-tile dock for a paged view
  of webOS launch points. **Homebrew Channel** appears in the first five on
  a default layout only when webOS reports its exact ID. It is not installed
  by the launcher.
- **Real launches** — tiles launch the TV's actually-installed apps and switch
  HDMI inputs via LunaService (`applicationManager/launch`).
- **Widgets** — analog + digital clock, date, and current temperature/conditions
  from [Open-Meteo](https://open-meteo.com/) (no API key). Set your city in
  **Settings → Location** (city search, saved on-device) — no rebuild needed.
- **Ambient mode** — after 60s idle it fades to a screensaver-style clock; the
  TV's own screensaver is vetoed so this replaces it.
- **eARC audio guard** — keeps audio on your configured output (e.g. an eARC/ARC
  receiver), which a bare app launch or a cold power-cycle can otherwise drop to
  the TV speakers. It *subscribes* to the live sound output and re-asserts the
  moment it drifts, and keeps retrying through the cold-boot window while the
  receiver's eARC link is still coming up. See
  [`src/service/luna.ts`](src/service/luna.ts).
- **Home button + autostart** — an in-package LunaService watches the remote's
  HOME key and relaunches the app; a webosbrew init.d hook boots into it. See
  [How the Home takeover works](#how-the-home-takeover-works).
- **Hide and restore apps** in Settings. Preferences persist locally.

## Screens

- **← / →** on the dock moves between apps. **OK** opens the selected tile.
  **↑** moves to recommendations when enabled.
- **↓ Todas las apps** shows up to twelve apps per page, with a count. Use
  the arrows to change rows and pages. **OK** launches a visible app;
  **Back** returns to the original dock tile. The grid remembers its selection
  until the launcher closes. Moonlight and Aurora appear separately here;
  the dock keeps the shared **Jugar en PC** guide.
- **Ajustes → Gestionar apps** shows or hides entries with **OK**. Hiding
  **Jugar en PC** also hides both clients in the grid. Hidden entries, the
  launcher itself, internal shortcuts and services do not count as launchable apps.
- The grid reuses the normal launch points query at startup and on return.
  If that query fails, unconfirmed shortcuts like Homebrew and Nuvio are
  removed until a successful refresh. No new permissions or icon service required.

## Actualizaciones

From **↓ Todas las apps**, move **↑** from the first row and press **OK**.
Choose an app with **↑↓**, then **→** for its options. **Back** cancels a
check or returns to the list. Only visible launch points are offered.

- The Home displays the installed version if webOS supplies it. On demand only,
  it can request just the selected ID and version with
  [getAppInfo](https://www.webosose.org/docs/reference/ls2-api/com-webos-service-applicationmanager/#getappinfo).
  TV support varies. Missing permissions leave the version unknown.
- **Comprobar en GitHub** requests public release metadata for the chosen app:
  [Nuvio TV](https://github.com/NuvioMedia/NuvioTVSmart/releases/latest),
  [Moonlight](https://github.com/mariotaku/moonlight-tv/releases/latest),
  [Aurora](https://github.com/GuiDev1994/aurora-tv/releases/latest) or
  [Homebrew](https://github.com/webosbrew/webos-homebrew-channel/releases/latest).
  No installed list, version, account or credentials are sent. The source sees
  a request for its project. No background checks, package downloads or redirects.
- For Nuvio the [publisher's catalog](https://github.com/NuvioMedia/NuvioTVWebOS#homebrew-channel)
  and release must match by ID, version, package, size and SHA-256 metadata.
  This is not a binary verification. If the Homebrew listing is missing, choose
  **Preparar catálogo de Nuvio**. **No añadir** is the default. The other option
  only opens [Homebrew's confirmation](https://github.com/webosbrew/webos-homebrew-channel#repository-management)
  with the publisher's fixed URL. Check it there, then select **Nuvio TV → Update**
  if offered. Starting in [1.5.5](https://github.com/NuvioMedia/NuvioTVSmart/pull/2030),
  Nuvio itself may also offer Install if Homebrew responds and the release qualifies.
- The [LG store](https://forum.webostv.developer.lge.com/t/is-it-possible-to-launch-lg-store-directly-to-the-publisher-app/325)
  opens at its home page, not an invented app link. Routes are places to check,
  not proof of installation origin. The Home never uninstalls or installs apps.
  On network, TLS or package errors, no update is certified. After returning,
  check again to see what the TV reports.

## Tech stack

Vite + React + TypeScript + Tailwind v4 + Framer Motion, packaged with the
webOS `ares` CLI.

> **Critical build detail:** this TV is **Chromium 108**, below Tailwind v4's
> native baseline (Chrome 111, which needs `oklch()` and `color-mix()`).
> [`vite.config.ts`](vite.config.ts) runs **Lightning CSS** as the transformer
> targeting `chrome >= 108`, which downlevels `oklch()`→hex and
> `color-mix()`→`rgba()`. **Do not remove this** or colors break on the panel.

---

## Quick install (one-click)

> **Nota (fork Home de Nico):** los instaladores prefabricados de upstream
> (`install.bat`, `install.command`, `tv-install*.sh`, que hacian `curl | ssh root@TV`)
> se han retirado de este arbol. La instalacion es solo con el build propio,
> segun [`installer/RUNBOOK_ES.md`](installer/RUNBOOK_ES.md). El desinstalador local
> esta en `installer/tv-uninstall.sh`.

The app starts on a placeholder location — **set your own city right in
the app** (Settings → Location → search), no rebuild needed. The default app
list is baked in; to change which apps appear, edit
[`src/lib/apps.ts`](src/lib/apps.ts) and build from source (below).

---

## Prerequisites

1. **A rooted / dev-mode LG webOS TV.** Root via the
   [Homebrew Channel](https://github.com/webosbrew/webos-homebrew-channel) is
   recommended (needed for boot autostart). Plain LG Developer Mode works for
   sideloading and running, but **not** for boot persistence — see
   [`docs/TUTORIAL.md`](docs/TUTORIAL.md).
2. **Node.js 18+** on your computer.
3. **The webOS CLI:** `npm i -g @webos-tools/cli` (provides `ares-*`).
4. **An ares device profile** pointing at your TV — see below.

## Setup

```bash
git clone https://github.com/zzeppieri/webos-custom-home.git
cd webos-custom-home
npm install
```

### Point ares at your TV

Register your TV once (root SSH key or dev-mode passphrase):

```bash
ares-setup-device        # interactive: add a device named e.g. "tv" @ your TV's IP
ares-setup-device --list # confirm it's there
```

The deploy script assumes the profile is called **`tv`** and reads the TV's IP
for the post-install autostart step. Override either without editing code:

```bash
TV_DEVICE=mytv TV_IP=192.168.1.50 npm run deploy
```

### Configure what shows up

| What | Where |
|------|-------|
| App tiles, categories, brand colors | [`src/lib/apps.ts`](src/lib/apps.ts) |
| Weather location (lat/lon) | [`src/service/weather.ts`](src/service/weather.ts) |
| App icons (bundled `.png`) | [`public/icons/`](public/icons/) |
| HOME remote key code | `HOME_CODE` in [`service/service.js`](service/service.js) |

> App IDs must match apps **actually installed on your TV**. List them with
> `ares-launch --device tv --listApp`, or let the app merge your real launch
> points at runtime (it calls `listLaunchPoints` and adds unknown apps to Misc).

---

## Develop

```bash
npm run dev      # design in a desktop browser (luna calls no-op off-TV)
```

## Deploy to the TV

```bash
npm run deploy   # build → package → install → launch + re-arm Home watcher
```

> Note: `package.json` points `deploy` at `scripts/deploy.mjs`, but that script
> is not in this tree, so `npm run deploy` fails as-is; use the manual
> equivalent below until the script is restored.

The deploy loop packages the web app (`dist/`) **and** the service together with
`ares-package --no-minify` (ares' legacy minifier chokes on Vite's modern output;
Vite already minifies), installs, then runs the service's `autostart.sh` over SSH
— because `ares-install` kills the running service, and without re-arming it the
Home button stays dead until the next reboot.

Manual equivalent:

```bash
npm run build
ares-package dist service -o . --no-minify
ares-install --device tv tld.my.customhome_*.ipk
ares-launch  --device tv tld.my.customhome
```

---

## How the Home takeover works

Making a sideloaded app the *real* Home on webOS is normally impossible — Home is
a signed, read-only Flutter app. This project sidesteps that without touching any
OS files:

- **A registered in-package LunaService** ([`service/service.js`](service/service.js)).
  Registration is what grants it permission to call `applicationManager/launch`
  (a bare script can't). It:
  - `--boot`: on cold boot, launches the app, retrying until the app manager is
    ready.
  - `--watch`: does a **non-blocking poll** of every `/dev/input/event*` device
    and relaunches the app when it sees the HOME key (code `773` on this remote).
    (Non-blocking is essential — blocking reads across ~32 input nodes exhaust
    libuv's 4-thread pool and starve the device that actually carries HOME.)
  - A 1s heartbeat detects **wake-from-standby** (a big wall-clock gap) and
    relaunches, since init.d autostart only fires on cold boot.
- **A webosbrew init.d hook** ([`service/autostart.sh`](service/autostart.sh)),
  symlinked into `/var/lib/webosbrew/init.d/`, starts that service at boot.

Uninstalling the app (and removing the init.d symlink) restores stock behavior.
Nothing here is destructive.

## Troubleshooting

- **Home button does nothing / app doesn't relaunch** — your remote's HOME key
  code may differ from `773`. SSH in, run `cat /dev/input/event*` (or the
  project's capture approach), press HOME, and read the code; set `HOME_CODE` in
  [`service/service.js`](service/service.js).
- **Colors look washed out / wrong** — the Lightning CSS downlevel isn't running.
  Confirm [`vite.config.ts`](vite.config.ts) targets `chrome >= 108` and rebuild.
- **"Failed to minify code" when packaging** — you dropped `--no-minify`. Keep it.
- **Home dies after every deploy** — the install killed the service and it wasn't
  re-armed. `npm run deploy` handles this; if deploying manually, re-run
  `autostart.sh` on the TV afterward.
- **App won't launch a tile** — that app ID isn't installed on your TV. Check
  `ares-launch --device tv --listApp`.

## Credits

- The animated constellation background is a from-scratch Canvas-2D rewrite
  inspired by the *"Calm Space | Constellations | Minimalism"* Wallpaper Engine
  scene by **Volpots** (Steam Workshop item `3323607194`). No original assets are
  used — the look is reimplemented in code.
- Weather data from [Open-Meteo](https://open-meteo.com/).
- Built on the [webOS Homebrew](https://www.webosbrew.org/) project's tooling.

## License

[MIT](LICENSE). Bundled third-party app icons under `public/icons/` are the
property of their respective owners and are included only for interoperability;
replace them with your own if you prefer.
