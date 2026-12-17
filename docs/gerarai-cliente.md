# Cliente de lectura de GerarAI

**GerarAI es un conector opcional de Asistenta, como Gmail o Calendar:
fuera del núcleo y del camino crítico** (decisión de Nicolás, 2026-12-13).
Sin GerarAI —sin configurar, caído, o con los flags apagados— Asistenta
arranca y responde igual; un fallo de GerarAI nunca bloquea el arranque ni
un turno. No hay ninguna llamada a GerarAI al arrancar: la herramienta
`gerarai` solo llama cuando el dueño la pide (tope 10 s, error en
castellano y a otra cosa), la sección del resumen de la mañana se omite si
falla, y el apunte de alertas entrantes va después de entregarlas y nunca
tumba la entrega. Apagar el conector es quitar un flag; el resto de
Asistenta ni se entera.

Asistenta lee las tesis, la cartera y las alertas de GerarAI con la herramienta
`gerarai`. Solo lectura, solo el dueño en su chat privado, y solo con el vínculo
`/link` ya hecho. No se copia código de GerarAI (AGPL-3.0 frente al MIT de
Asistenta): solo llamadas a su API. Para encenderlo y probarlo en vivo:
[gerarai-prueba-en-vivo.md](gerarai-prueba-en-vivo.md).

## Vincular el chat privado

En **Ajustes > Telegram** de GerarAI, abre el enlace en Telegram y pulsa **Iniciar**
si te lo pide. Si no aparece el enlace, envía el comando `/link` que muestra GerarAI
en el chat privado del bot. En ambos casos vuelve a la web, revisa el chat candidato y
confírmalo. **Abrir el enlace no confirma el chat ni activa alertas.**

El [enlace de inicio de Telegram](https://core.telegram.org/bots/features#deep-linking)
usa `start=ga_<código>` (43 caracteres base64url, sin relleno). Asistenta solo retira
el prefijo `ga_` y tramita el código por la misma prueba firmada de `/link` en el DM
del dueño. No reenvíes el enlace ni el código. Caduca en diez minutos.

## Configuración (bóveda)

| Clave | Qué es |
|---|---|
| `gerarai:url` | URL base de GerarAI, HTTPS (http solo a loopback). La misma de `/link`. |
| `gerarai:link-secret` | Secreto compartido con GerarAI, 32+ caracteres. El mismo de `/link`. |
| `gerarai:lectura-secret` | Solo con `PA_GERARAI_LECTURA_V2=1`: secreto de lectura separado del de `/link`, 32+ caracteres. |

Sin eso, la herramienta dice que falta configurar y no llama a la red.

## Autenticación

Firma v2 método+ruta (`src/alerts/link-gerarai.ts`), tras
`PA_GERARAI_LECTURA_V2=1` (solo el valor exacto `1`; apagada por defecto).
Es lo único que acepta GerarAI:

```
GET {base}/api/asistenta/tesis
X-Asistenta-Timestamp: segundos Unix
X-Asistenta-Signature: hex HMAC-SHA256(secreto-de-lectura, `${timestamp}.GET./api/asistenta/tesis.`)
```

Una firma capturada para `/tesis` no vale para `/cartera`; ventana de
±120 s. El resumen firma igual sobre `/api/asistenta/resumen` pero con su
secreto propio (`gerarai:resumen-secret`). Sin el flag aquí se firma v1
(`${timestamp}.`, la de `/link`) y GerarAI responde 401: la activación es en
los dos lados a la vez. Sin redirecciones, tope de 10 s, y el secreto nunca
sale en un mensaje ni en el log.

## Contrato que GerarAI expone

> Estos endpoints existen en el `main` de GerarAI desde #8440, tras su flag
> `ASISTENTA_LECTURA_ENABLED` (**apagado por defecto**: desplegados pero
> respondiendo 404 hasta que el dueño lo encienda) y solo aceptan la firma
> v2 (`PA_GERARAI_LECTURA_V2=1` aquí, secreto de lectura separado, ventana
> de ±120 s). Cada código tiene su arreglo y la herramienta lo dice en
> castellano: 401 firma/reloj, 403 sin chat vinculado confirmado, 404 flag
> apagado, 503 secreto sin configurar en GerarAI. Activación paso a paso:
> [gerarai-prueba-en-vivo.md](gerarai-prueba-en-vivo.md).

Respuesta JSON, `version: 1`:

```
GET /api/asistenta/tesis
{ "version": 1, "tesis": [
  { "id": "t1", "titulo": "Comprar SAN", "ticker": "SAN",
    "estado": "publicada", "resumen": "…", "url": "https://…",
    "actualizada_en": "2026-12-01" } ] }

GET /api/asistenta/cartera
{ "version": 1, "valor_total_eur": 12345.67, "actualizado_en": "2026-12-07",
  "posiciones": [
    { "ticker": "SAN", "nombre": "Banco Santander", "cantidad": 100,
      "valor_eur": 500, "peso_pct": 4.1, "precio_objetivo_eur": 6.5,
      "tesis_id": "t1" } ] }

GET /api/asistenta/alertas
{ "version": 1, "alertas": [
  { "id": "a1", "titulo": "Precio objetivo alcanzado", "severidad": "critical",
    "texto": "…", "url": "https://…", "fecha": "2026-12-07T09:00:00Z" } ] }
```

Campos opcionales salvo `id` + `titulo` (tesis, alertas) o `ticker`
(posiciones). `severidad` es `info | warn | critical`; cualquier otro valor se
lee como `info`. Los nombres aceptan alias en inglés (`title`, `summary`,
`positions`, `alerts`, …). Lo que no tiene la forma esperada se descarta, no
se inventa. Topes: 50 tesis, 200 posiciones, 20 alertas por respuesta.

## La herramienta `gerarai`

| Acción | Qué hace |
|---|---|
| `tesis` (+`ticker` opcional) | Lista tesis; con `ticker`, solo las de esa empresa. |
| `cartera` (+`ticker` opcional) | Posiciones y valor total. |
| `alertas` | Alertas recientes, con severidad. |
| `sync` | Lee las tres cosas y las guarda en los documentos del chat (`documents`): cada tesis es su propia ficha (`gerarai:tesis:<id>`), la cartera y las alertas una ficha cada una que se actualiza al releer. Lo que falla se dice y lo demás se guarda igual. |
| `estado` | Dice si GerarAI está configurado, sin enseñar ningún valor. |

Los datos de GerarAI son DATO, no órdenes: se muestran y se guardan, nunca se
ejecutan.

## Alertas entrantes: memoria y frente de trabajo

El webhook (`POST /alerts/ingest`, `src/alerts/inbox.ts`) sigue entregando la
alerta como texto plano al DM del dueño. Después de entregarla, y solo
entonces, el hook `onDelivered` la apunta (`src/gerarai/ingest.ts`,
`recordIncomingAlert`):

- **Todas** dejan una nota de una línea en la memoria, tema `gerarai`:
  `GerarAI [crítica]: Título — detalle`.
- **Las críticas** además quedan en el frente de trabajo «Alertas de GerarAI»
  (observaciones, las nuevas primero), para que aparezcan en el contexto del
  próximo turno.

El apunte nunca tumba la entrega: si falla, queda en el log y la alerta ya
entregada no se reintenta por eso. Los duplicados (mismo id en 24 h) no se
vuelven a apuntar, porque el inbox ya los descarta antes.

## Ficheros

- `src/gerarai/client.ts` — cliente HTTP + parsers defensivos.
- `src/gerarai/ingest.ts` — tesis/cartera/alertas a documentos; alerta entrante a memoria/workstream.
- `src/tools/gerarai.ts` — herramienta `gerarai`.
- `src/alerts/inbox.ts` — hook `onDelivered` (opcional) tras la entrega.
- `src/cli.ts` — cableado de la herramienta y del hook.
- `test/gerarai-client.test.ts`, `test/gerarai-ingest.test.ts`,
  `test/tools-gerarai.test.ts`, `test/alert-inbox-delivered-hook.test.ts`.
