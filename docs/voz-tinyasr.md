# Oído pequeño: TinyASR para las notas de voz

TinyASR ([github.com/dkaraush/tinyasr](https://github.com/dkaraush/tinyasr)) es un
reconocedor de voz en Rust con modelos cuantizados INT4 de ~30 MB por familia de idiomas.
Asistenta lo usa como **oído local opcional** para las notas de voz de Telegram, al lado
de whisper y sin quitarle el sitio.

## Qué aporta y qué no

Lo que aporta, medido en el portátil de desarrollo el 2026-12-27 (una sola hebra,
WebAssembly sin relaxed SIMD, 2 núcleos):

| | whisper-large-v3-turbo (lo de siempre) | TinyASR en-es-it-pt |
|---|---|---|
| Descarga | 1,1 GB | 32 MB (+ 1,9 MB de VAD + 0,9 MB de .wasm) |
| RAM | ~3 GB | ~40 MB |
| Carga del modelo | varios segundos | ~0,6 s |
| 15 s de audio | ~3-5 s | 1,7 s (~9x tiempo real) |
| Castellano | mejor en nombres propios | muy bueno en habla clara |

Prueba real: 15 s de una lectura de la Wikipedia en castellano salen palabra por palabra
(«Caracas es la capital y la ciudad más poblada de Venezuela. Desde el siglo XIX es
considerada el centro del poder político y Económico de Venezuela…»).

Lo que **no** aporta: no es un sustituto de turbo en precisión. En nombres propios y
audio difícil turbo sigue oyendo mejor, y por eso el camino por defecto no cambia. Donde
sí gana es en arrancar rápido (la primera nota tras encender el PC no espera 1,1 GB de
modelo) y en no comerse 3 GB de RAM en un equipo justo.

## Cómo se enciende

Apagado por defecto. Con `PA_STT_TINYASR=1` (o `PA_STT=tinyasr`) la nota de voz pasa
primero por TinyASR; si algo falla (descarga, huella, modelo, idioma) la nota la
transcribe whisper y el chat lo dice. Variables:

- `PA_STT_TINYASR=1` — enciende el oído pequeño.
- `PA_STT_TINYASR_LANG=es|en|it|pt` — idioma de la nota. TinyASR exige **un** idioma por
  reconocimiento: no adivina. Por defecto `es`.
- `PA_STT_TINYASR_CONTEXTO="Chochi, Movistar, Enrique Iglesias"` — sesgo de contexto
  opcional: los nombres que se quieren favorecer.

## Cómo se ejecuta sin compilador

El repositorio publica el `.wasm` ya compilado y Node lo carga igual que un navegador:
`WebAssembly.instantiate` más la API C de `include/tinyasr.h`. No hace falta rustup ni
MSVC en el PC, y no hay DLL de onnxruntime que pueda chocar con la de sherpa o whisper
(el choque de versiones que ya rompió la voz una vez en Windows). El `.wasm` de una hebra
sólo importa un reloj; los núcleos SIMD van dentro.

Los ficheros se bajan **la primera vez** a `<estado>/models/tinyasr/`, fijados por commit
(`TINYASR_COMMIT`, no `main`) y comprobados con su SHA-256 antes de usarlos. Un fichero
que no cuadra no se guarda: se borra el `.part` y se dice por qué.

## Licencia (importante)

TinyASR, modelos incluidos, es **GPL-3.0-or-later**. Asistenta es MIT. Para que las dos
cosas convivan:

- En el repositorio **no hay nada de tinyasr**: ni código, ni `.wasm`, ni modelos. Lo que
  hay es un descargador y un adaptador (`src/voice/tinyasr.ts`), que son nuestros.
- El `.wasm` y los modelos los baja el usuario a su máquina desde el repositorio original.
  Esa combinación la hace él, en local, y la GPL no obliga a nada mientras no se
  distribuya.
- **Si algún día se empaqueta el `.wasm` o un modelo dentro de un instalador**, ese
  paquete pasa a ser GPL-3.0 entero: o se cambia la licencia de lo distribuido, o no se
  empaqueta.

## Lo que queda por probar

- La batería de 74 notas con la voz de Nico (la misma que decidió turbo frente a small).
  Aquí sólo se ha medido habla clara de una lectura; falta su voz real y sus nombres.
- La palabra de activación «Chochi». Hoy whisper-small se queda en RAM (0,7-1,2 GB) para
  contestar cada 1,5 s. TinyASR tiene sesiones en streaming con detección de fin de turno
  y sesgo de contexto, que es justo lo que necesita un «Chochi» que hoy se oye «Choci»;
  pero eso es reescribir `src/voice/wake.ts` y se decide con medidas, no de golpe.
- El dictado en vivo (`/voz`): tinyasr da parciales en streaming; habría que compararlo
  con lo que hace hoy el dictado antes de tocar nada.
