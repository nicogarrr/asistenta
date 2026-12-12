# Asistenta en el móvil como app (PWA) y avatar

El panel local (`/`) y la pantalla de voz (`/voz`) se pueden instalar en el
móvil como una app: icono propio, pantalla completa sin barra del navegador,
atajos a **Voz**, **Chat** y **Estado** (mantén pulsado el icono) y barra
inferior en el panel con esas tres secciones a un toque.

## Instalar

- **Android (Chrome):** abre el panel por su dirección https (Tailscale Serve,
  ver [panel-remoto.md](panel-remoto.md)) y pulsa **«📲 Instalar app»** en la
  cabecera, o el aviso de instalación de Chrome.
- **iPhone (Safari):** abre el panel, Compartir → **Añadir a pantalla de inicio**.

Sin conexión, la app abre la última copia del panel o de /voz y dice que no
llega al PC; la API nunca se cachea (puede llevar datos privados).

## Avatar configurable

Nombre, inicial y colores del icono y de la cabecera, en el `.env`:

```ini
PA_AVATAR_NOMBRE=Asistenta
PA_AVATAR_INICIAL=A
PA_AVATAR_COLOR=#4f8cff
PA_AVATAR_FONDO=#0b0f14
```

Los iconos PNG (192/512 y maskable) se generan en el PC con ese avatar; tras
cambiarlo, reinstala la app para que el móvil coja el icono nuevo. Un valor
inválido (color que no es `#rrggbb`, nombre con marcas) cae al defecto.

## Voz con interrupción

En `/voz`, tocar el orbe interrumpe siempre: mientras habla corta el audio y
vuelve a escuchar, y mientras piensa cancela la petición en vuelo. «Manos
libres» y «Leer respuestas en voz alta» se recuerdan entre visitas.
