# GerarAI en Asistenta: prueba en vivo en tu PC, paso a paso

GerarAI es un **conector opcional** de Asistenta, como Gmail o Calendar:
fuera del núcleo y del camino crítico. Sin GerarAI —sin configurar, caído o
con el flag apagado— Asistenta arranca y responde igual; un fallo de GerarAI
nunca bloquea el arranque ni un turno (la herramienta `gerarai` solo llama
cuando la pides, con tope de 10 s, y la sección del resumen de la mañana se
omite si algo falla). Esta guía es solo para encenderlo y probarlo; si no la
sigues, no pasa nada.

Estado a 2026-12-13: los cuatro endpoints (`GET /api/asistenta/tesis`,
`/cartera`, `/alertas`, `/resumen`) existen en el `main` de GerarAI (#8440)
y están desplegados, pero **apagados** (`ASISTENTA_LECTURA_ENABLED` sin
encender): hoy responden `404 {"detail":"No encontrado"}` con y sin firma.
En Asistenta el cliente firma v2 (método+ruta) tras `PA_GERARAI_LECTURA_V2=1`,
también apagado. Encenderlo exige los dos lados a la vez y secretos espejo:
eso lo haces tú, en este orden. Ningún secreto va por el chat ni en un
fichero del repo.

## 0. Antes de empezar

- [ ] GerarAI en marcha y accesible por HTTPS (tu URL pública).
- [ ] Asistenta en marcha en tu PC y tu chat privado con ella funcionando.
- [ ] Reloj del PC en hora automática (la firma vale ±120 s; un reloj
      torcido da 401).
- [ ] Dos secretos nuevos y distintos, de 32+ caracteres al azar cada uno:
      uno de **lectura** y uno de **resumen**, distintos también del secreto
      de `/link`. Genéralos en tu gestor de contraseñas y guárdalos ahí;
      los pegarás en los pasos 2 y 3 sin que queden en historiales.

## 1. Vincular el chat (si aún no lo está)

La lectura sirve los datos del dueño del chat vinculado y confirmado; sin
vínculo, GerarAI responde 403 y no adivina de quién es la cartera.

1. En GerarAI: Ajustes → Telegram → genera el código de vinculación.
2. En tu chat privado con Asistenta: `/link <código>`.
3. En GerarAI: comprueba que el chat candidato es el tuyo y confírmalo.
4. Si ya recibes alertas de GerarAI en ese chat, este paso ya está hecho.

## 2. Secretos y flag en GerarAI

En el entorno de GerarAI (su `.env` de producción / panel de despliegue),
añade sin tocar nada más:

```text
ASISTENTA_LECTURA_ENABLED=true
ASISTENTA_LECTURA_SECRET=<secreto de lectura del paso 0>
ASISTENTA_RESUMEN_SECRET=<secreto de resumen del paso 0>
```

Reinicia/re-despliega GerarAI. Comprobación rápida desde tu PC (sin
secretos): abre `https://<tu-gerarai>/api/asistenta/tesis` en el navegador.
Ya no debe dar `404 No encontrado`; sin firma debe dar **401** (firma no
válida). Si sigue 404, el flag no llegó al proceso: revisa el entorno y el
reinicio antes de seguir.

## 3. Secretos y flags en Asistenta (tu PC)

En una terminal, en la carpeta de Asistenta, guarda los mismos valores en la
bóveda (te los pide sin que se vean; no quedan en el historial):

```powershell
pa vault set-stdin gerarai:url
pa vault set-stdin gerarai:lectura-secret
pa vault set-stdin gerarai:resumen-secret
```

- `gerarai:url`: tu URL pública de GerarAI, HTTPS, sin barra final.
- `gerarai:lectura-secret`: el mismo valor que `ASISTENTA_LECTURA_SECRET`.
- `gerarai:resumen-secret`: el mismo valor que `ASISTENTA_RESUMEN_SECRET`.

En el `.env` de Asistenta añade:

```text
PA_GERARAI_LECTURA_V2=1
PA_GERARAI_URL=https://<tu-gerarai>
PA_GERARAI_RESUMEN=1
```

`PA_GERARAI_LECTURA_V2` solo vale con el valor exacto `1`. Las dos últimas
líneas son solo para la sección GerarAI del resumen de la mañana; si no la
quieres, déjalas fuera y la lectura bajo demanda funciona igual.

Reinicia Asistenta (`pa restart` o tu lanzador habitual).

## 4. Prueba, en este orden

En tu chat privado con Asistenta:

1. «¿Está configurado GerarAI?» (acción `estado`): debe decir configurado,
   firma v2 método+ruta. Si dice que falta algo, te nombra la clave exacta
   de la bóveda; vuelve al paso 3.
2. «Enséñame mis tesis de GerarAI»: lista de tesis publicadas (o «no
   devuelve ninguna tesis» si no hay publicadas: eso también es éxito).
3. «¿Cómo va mi cartera en GerarAI?»: posiciones y, si todas tienen valor
   en EUR, el total. Si falta el valor de alguna, no hay total: es a
   propósito, no un fallo.
4. «Alertas de GerarAI»: alertas abiertas recientes, con severidad.
5. «Sincroniza GerarAI en mis documentos» y luego busca una tesis con
   `documents`: debe encontrarla sin volver a llamar a GerarAI.
6. Resumen de la mañana (si activaste `PA_GERARAI_RESUMEN=1`): al día
   siguiente, sección **GerarAI** solo si hay alertas graves o tesis
   publicadas esa semana; si no hay novedades, la sección no sale y el
   resumen sale igual.

## 5. Si algo falla, el mensaje dice qué es

| Lo que dice Asistenta | Qué pasa | Arreglo |
| --- | --- | --- |
| «aún no expone este endpoint o tiene la lectura apagada» (404) | Flag de GerarAI apagado o despliegue viejo | Paso 2: flag + reinicio de GerarAI |
| «firma o reloj no válido» (401) | Secreto distinto en un lado, v2 sin encender aquí, o reloj torcido | Compara que pegaste el mismo valor en los pasos 2 y 3; `PA_GERARAI_LECTURA_V2=1`; hora automática |
| «no sabe de quién es la cartera» (403) | Chat sin vincular/confirmar, o más de un vínculo | Paso 1, y deja un solo vínculo confirmado |
| «sin secreto configurado en su lado» (503) | Flag encendido en GerarAI pero falta su secreto (o <32) | Paso 2: los dos secretos, 32+ |
| «no está configurado» | Falta URL o secreto en la bóveda de Asistenta | Paso 3; `estado` nombra la clave |
| «no he podido llegar» | GerarAI caído o URL mal | Abre tu GerarAI en el navegador; revisa `gerarai:url` |

En todos los casos Asistenta sigue funcionando para todo lo demás: esto es
un conector, no una dependencia.

## 6. Apagarlo o rotar un secreto

- Apagar: quita `PA_GERARAI_LECTURA_V2` (o ponlo a `0`) y reinicia
  Asistenta, o apaga `ASISTENTA_LECTURA_ENABLED` en GerarAI. Con un solo
  lado apagado ya no se lee nada.
- Rotar: genera un secreto nuevo, ponlo en GerarAI y en la bóveda con el
  mismo nombre (`pa vault set-stdin gerarai:lectura-secret`), reinicia
  ambos. Lectura y resumen rotan por separado; `/link` no se toca.
