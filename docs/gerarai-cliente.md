# Cliente de lectura de GerarAI

Asistenta lee las tesis, la cartera y las alertas de GerarAI con la herramienta
`gerarai`. Solo lectura, solo el dueño en su chat privado, y solo con el vínculo
`/link` ya hecho. No se copia código de GerarAI (AGPL-3.0 frente al MIT de
Asistenta): solo llamadas a su API.

## Configuración (bóveda)

| Clave | Qué es |
|---|---|
| `gerarai:url` | URL base de GerarAI, HTTPS (http solo a loopback). La misma de `/link`. |
| `gerarai:link-secret` | Secreto compartido con GerarAI, 32+ caracteres. El mismo de `/link`. |
| `gerarai:lectura-secret` | Solo con `PA_GERARAI_LECTURA_V2=1`: secreto de lectura separado del de `/link`, 32+ caracteres. |

Sin eso, la herramienta dice que falta configurar y no llama a la red.

## Autenticación

La misma firma HMAC-SHA256 de `/link` (`src/alerts/link-gerarai.ts`), con
cuerpo vacío porque son GET sin cuerpo — el mismo esquema que el puente del
resumen (F5, `src/alerts/gerarai-resumen.ts`):

```
GET {base}/api/asistenta/tesis
X-Asistenta-Timestamp: segundos Unix
X-Asistenta-Signature: hex HMAC-SHA256(secreto, `${timestamp}.`)
```

Sin redirecciones, tope de 10 s, y el secreto nunca sale en un mensaje ni en
el log.

## Contrato que GerarAI debe exponer

> Estos endpoints existen en GerarAI tras su flag
> `ASISTENTA_LECTURA_ENABLED` (**apagado por defecto**, como el
> `/api/asistenta/resumen` de F5) y solo aceptan la firma v2
> (`PA_GERARAI_LECTURA_V2=1` aquí, secreto de lectura separado, ventana de
> ±120 s). Sin activar ambos lados —decisión del dueño— la herramienta
> responde «GerarAI aún no expone este endpoint», que es distinto de «no hay
> datos». Activación: secreto nuevo en GerarAI (`ASISTENTA_LECTURA_SECRET`,
> y `ASISTENTA_RESUMEN_SECRET` para el resumen) y el mismo valor en el vault
> (`gerarai:lectura-secret` / `gerarai:resumen-secret`), chat vinculado con
> `/link` confirmado, y los dos flags a 1.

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
