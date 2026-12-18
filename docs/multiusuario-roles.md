# Multiusuario: roles, scopes y dispositivos por persona

Asistenta nace de una sola persona y sigue siéndolo por defecto. Con
`PA_MULTIUSUARIO=1` exacto en el `.env` se enciende el registro de
usuarios (`src/usuarios/roles.ts`): otras personas de la casa con su
rol, su memoria aislada y sus dispositivos, sin darles las llaves de
todo. Apagado, nada cambia: no hay registro ni invitaciones.

## Roles y scopes

| Rol | Scopes |
| --- | --- |
| `dueno` | todos, incluido `admin:usuarios` y `control` |
| `admin` | chat, avisos, memoria leer/escribir, dispositivos, control, `admin:config` |
| `miembro` | chat, avisos, memoria leer/escribir, dispositivos |
| `invitado` | chat, avisos |

Una invitación puede recortar los scopes del rol, nunca ampliarlos.
Nadie se asciende a sí mismo: solo un dueño cambia roles, un admin solo
invita miembros e invitados, y la casa nunca se queda sin dueño activo
(el último dueño no se revoca ni se degrada).

## Uso

```sh
# En el .env: PA_MULTIUSUARIO=1 (exacto; cualquier otro valor lo apaga)
pa usuarios dueno <nombre>              # solo con el registro vacío; enseña el token una vez
pa usuarios invitar <actorId> miembro   # código de un solo uso, 72 h, 5 intentos
pa usuarios canjear <codigo> <nombre>   # crea el usuario; enseña su token una vez
pa usuarios lista
pa usuarios rol <actorId> <id> admin    # solo un dueño
pa usuarios revocar <actorId> <id>      # deja de autenticar en el acto
pa usuarios vincular <actorId> <usuarioId> <dispositivoId>
```

Ni la invitación ni el token se guardan en claro: en
`<estado>/usuarios.json` (0600) solo van hashes con sal. Perder el token
es pedir una invitación nueva; no hay forma de recuperarlo, a propósito.

## Memoria y dispositivos

- Cada usuario tiene su scope de memoria `usuario:<id>`. Leer el de otro
  solo puede el dueño: un admin administra la casa, no lee la memoria de
  quien vive en ella.
- Un dispositivo emparejado puede llevar `usuarioId`
  (`dispositivos/registro.ts`). Autorizar una acción exige las dos
  mitades: secreto + capacidad del aparato
  (`DeviceRegistry.authorize`) y usuario activo + aparato vinculado +
  scope del rol para esa capacidad
  (`RegistroUsuarios.autorizarDispositivo`). Revocar al usuario corta
  sus dispositivos en el acto, aunque el aparato siga emparejado.

## Límites declarados

Esto es el registro y la autorización, cableados a la CLI (`pa
usuarios`) y al registro de dispositivos. Las superficies (panel,
Telegram, voz) siguen siendo del dueño: que un miembro entre por su
propio chat/panel con su token es el siguiente frente, no está hecho ni
se finge. Sin `PA_MULTIUSUARIO=1` no se crea ni el fichero.
