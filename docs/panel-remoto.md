# Panel desde el móvil, sin abrir puertos (F14)

El panel web está encendido por defecto, solo escucha en `127.0.0.1:8787` y pide token. En el PC, `pa panel` (o «Abrir panel» en el icono de la bandeja) lo abre en el navegador ya con su token. Sin `PA_WEB_TOKEN` en `.env`, Asistenta genera uno al azar la primera vez y lo guarda en su carpeta de estado (solo lo lee tu usuario). `PA_WEB_PORT=0` lo apaga; otro número lo cambia de puerto.

Para abrirlo desde el móvil fuera de casa, la vía recomendada es **Tailscale Serve**: el panel queda accesible solo para tus dispositivos de tu red Tailscale, con https, y el router no abre nada.

1. Pon tu propio token en `.env`: `PA_WEB_TOKEN=` con 24+ caracteres al azar (lo pegarás una vez en el móvil). Si cambiaste el puerto, usa ese número en el paso 3.
2. Instala Tailscale en el PC y en el móvil, con la misma cuenta.
3. En el PC: `tailscale serve --bg 8787`. Tailscale te dice la dirección, del estilo `https://tu-pc.tu-red.ts.net`.
4. Añade ese nombre (sin `https://` ni puerto) a `PA_WEB_ALLOWED_HOSTS=tu-pc.tu-red.ts.net` y reinicia Asistenta. Sin esto el panel rechaza la petición (defensa contra DNS rebinding).
5. `pa doctor` debe mostrar `panel remoto    tu-pc.tu-red.ts.net (Tailscale: solo tus dispositivos)`.

No uses `tailscale funnel` ni abras el puerto en el router: eso lo publica en Internet. `pa doctor` avisa si en `PA_WEB_ALLOWED_HOSTS` hay un nombre que no es de Tailscale, si el token es corto o si hay comodines (se ignoran).

## Editar desde el panel: metas, tareas y rutinas

Apagado por defecto. Para encenderlo, en `.env`:

```env
PA_PANEL_EDIT=1
```

y reinicia Asistenta. Con el flag apagado los botones están, pero cada cambio responde 403 («La edición desde el panel está apagada»).

Lo que se puede hacer desde el panel (sin modelo, sin coste):

- **Metas:** pausar, reanudar, marcar un paso como hecho y cancelar (con un segundo toque). Activar sigue siendo en Telegram (`/metas`): activar es días de trabajo autónomo y pide el sí explícito allí. Una meta bloqueada no se reanuda desde el panel: espera tu respuesta en el chat.
- **Tareas de la semana:** completar y posponer a mañana. Apuntar una tarea nueva o cambiar su día y su hora sigue siendo en el chat.
- **Rutinas:** pausar y reanudar. Crear una rutina o cambiar su horario sigue siendo en el chat.

Solo se toca lo del dueño (su chat privado o lo local), nunca grupos ni chats de otras personas. Cada cambio pasa por la misma herramienta o el mismo almacén que el chat — no hay un segundo sistema — y queda registrado en el ledger de acciones (`actions.jsonl`, actor `panel`), así que se puede ver qué se cambió desde el móvil y cuándo. Los límites y casos raros están en `docs/panel-editable-qa.md`.
