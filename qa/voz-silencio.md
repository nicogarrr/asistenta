# /voz: cuánto esperar antes de enviar una nota

**Mantener 1,4 s.** En «Envía el mensaje… no, espera, solo léelo», el perfil adaptativo cortó 142 de las 501 rectificaciones que el actual sí capturaba completas. En 138 de ellas ni siquiera comenzó a entrar la segunda parte. Se trata de audio sintético, no de mensajes ni acciones enviadas.

## Repetir sin micrófono

Desde la raíz, con las dependencias del repositorio y eSpeak NG 1.52.0 en PATH:

```sh
node --import tsx qa/bench-voz-silencio.ts > resultado.json
```

Referencia: `9e886fe9`, Node 24.24.0, tsx 4.23.15, Debian 13 amd64, [espeak-ng](https://packages.debian.org/trixie/espeak-ng), [datos](https://packages.debian.org/trixie/espeak-ng-data) y [libespeak-ng1](https://packages.debian.org/trixie/libespeak-ng1) 1.52.0+dfsg-5, voz `es` (España). El banco verifica versión y SHA-256 del corpus generado (`c6667e12c35c46760381d176856b46335dde71e832afe075d9a12d351e72852a`). Si cambia la huella no compara voces distintas. Dos ejecuciones dieron JSON idéntico: `1b3ec3a5ad44516813623c0811406e85c87e64d2f66ca76b3843f8e42364b678`.

No descarga nada ni añade una dependencia de producción. Toma la función `vigilarNivelYSilencio` de la página renderizada y la ejecuta con reloj virtual y analizador simulado. No abre un micro, reproduce audio, transcribe, consulta un modelo ni llama a herramientas.

## Qué se mide

- Cuatro órdenes cortas, solas y con continuación a los 350, 700, 900, 1100, 1250 o 1500 ms. El prefijo usa **el mismo PCM** en ambas versiones. Cada pausa suma 432 combinaciones: 4 frases × 3 velocidades × 2 ganancias × 2 frecuencias (44,1/48 kHz) × 3 desfases del muestreo × 3 entornos. Son **3024 casos de estrés**, no una estimación de la frecuencia de errores en conversaciones reales.
- Cada 100 ms se leen 1024 muestras de 8 bits, igual que en /voz. Hay huecos entre lecturas. El ruido es uniforme y determinista (±0,032). El eco se aproxima con otra frase sintetizada al 20 % de amplitud que entra a los 200 ms. No se simula la cancelación acústica del teléfono.
- El perfil **actual** usa el código de la página. **Fijo** baja el cierre a 900 ms. **Adaptativo** baja a 900 ms solo con fondo inicial menor de 0,015 RMS, al menos tres lecturas de voz y ninguna pausa previa ya concluida de 300 ms o más. En otro caso mantiene 1400 ms. Los candidatos solo leen el pasado.
- Se retira el silencio inicial y final de cada segmento (amplitud absoluta menor de 0,003). **Truncado**: se llama a `parar()` antes de acabar el último segmento de voz. **Corte nuevo**: truncado en una frase que el perfil actual sí completó. No presupone cuántas palabras reconocería el STT.
- Latencia: desde el final de la voz sintética hasta `parar()`, solo en frases completas y sin agotar el tope de 60 s. Percentiles por rango más próximo. No incluye subida, reconocimiento, modelo, respuesta ni gesto. La espera actual puede no ser exactamente 1400 ms desde el último fonema: se cuenta desde la última lectura que superó el umbral.

## Resultado

| Perfil | p50 / p95 en las mismas 432 cortas | Truncadas de 3024 | Nuevos cortes de 2367 completas de referencia |
|---|---:|---:|---:|
| Actual | 1338 / 1398 ms | 657 | 0 |
| Fijo 900 ms | 838 / 898 ms | 1855 | 1198 |
| Adaptativo | 1219 / 1398 ms | 1140 | 483 |

La diferencia entre las medianas de las cortas es **119 ms** a favor del adaptativo, sin mejora del p95. No equivale al ahorro por frase: 255/432 no cambian, 177 ahorran 500 ms y el ahorro mediano emparejado es **0 ms**. De los 483 nuevos cortes del adaptativo, 431 preceden a la segunda parte.

| Pausa | Actual | Fijo 900 ms | Adaptativo |
|---|---:|---:|---:|
| 350 ms | 0 | 2 | 0 |
| 700 ms | 0 | 125 | 55 |
| 900 ms | 6 | 432 | 179 |
| 1100 ms | 33 | 432 | 192 |
| 1250 ms | 186 | 432 | 282 |
| 1500 ms | 432 | 432 | 432 |

Cortes por cada 432 frases. El actual tampoco cubre pausas largas. En otros 24 controles sin orden, los tres perfiles cierran antes del tope con 6/6 golpes y 0/18 silencios, ruidos o ecos. El resto llega al tope. Es una señal de energía, **no** una prueba de voz humana.

## Criterio para probar hardware

1. Repetir la misma secuencia A/B/A en el teléfono y el navegador objetivo, con los mismos ajustes y posiciones de altavoz y micro. Usar material de prueba, sin destinatarios, herramientas ni efectos reales. Separar auriculares, altavoz, ruido y silencios.
2. Marcar en una referencia local el último fonema y las correcciones. Registrar por separado corte, transcripción y primera voz; comparar p50/p95 solo en frases completas comunes. Anotar también cortes, pérdida de negaciones, falsos inicios y topes. No conservar audio personal en el repositorio.
3. No habilitar un candidato con cortes nuevos, pérdida de negaciones, más falsos inicios o más topes. Exigir reducción repetible de la espera sin empeorar el p95. Este adaptativo **no pasa**. Para acelerar sin adivinar si la frase ha acabado, el envío manual ya permite cerrar con un toque.
