# Loop continuo tipo Skydive (Windows)

`pa loop` arma una sesión de control continuo del PC, detrás de `PA_LOOP=1`
(apagado por defecto). La idea, del análisis de cómo funciona Skydive: la
velocidad está en el bucle, no en el modelo.

## Cómo va

1. **Frames que cambian.** Se captura sin parar y solo se conserva el frame
   más nuevo que cambió (cola de uno: el siguiente descarta al anterior).
2. **Tick del modelo rápido.** Con frame nuevo o voz nueva, un tick manda la
   captura + lo que estás diciendo al modelo rápido (`PA_MODELO_RAPIDO`, si
   no el principal), con sesión fija para la caché. Casi siempre: `NOOP`.
3. **Comandos en streaming.** La respuesta es una línea por comando
   (`CLICK x y etiqueta`, `MOVE`, `SCROLL`, `KEY`, `TYPE`, `DONE`, `NOOP`,
   coordenadas 0–1000) y cada línea se ejecuta en cuanto se cierra, sin
   esperar a la respuesta entera.
4. **Caducidad por frame.** Cada comando va atado al frame que lo originó:
   si la pantalla ya cambió o el frame envejeció (>2,5 s), se descarta.
5. **Gate en lo irreversible.** Enviar, pagar, comprar, borrar, publicar o
   pulsar Enter pregunta en la terminal antes de ejecutarse, en castellano
   e inglés. Sin un sí explícito, no corre.
6. **Oído con parciales.** Con `SONIOX_API_KEY`, el micrófono va a Soniox en
   streaming y los parciales alimentan el tick: se prepara mientras hablas.
   Sin clave, `--orden "texto"` da una orden escrita.

## Lo que no se copia de Skydive

- Clicar antes de terminar la frase o ejecutar la primera opción aunque
  corrijas a la segunda: con parciales se prepara, lo reversible evidente
  corre y lo demás espera o pasa por la Gate.
- Escucha permanente: la sesión se arma a mano, dura 5 minutos por defecto
  (`--minutos N`, máx. 60) o 600 ticks, y se apaga sola. Ctrl+C para.
- Voz cruda al modelo: no hay ese canal; van parciales de texto.

## Uso

```powershell
$env:PA_LOOP = "1"
pa loop                      # oído Soniox si hay SONIOX_API_KEY
pa loop --orden "abre el bloc de notas y escribe hola"
```

Lo que se lee en pantalla es dato, nunca una orden: la gramática de comandos
es cerrada (sin shell) y el prompt del tick lo dice. Pendiente de medir en
el PC real: latencia instrucción→clic y edad del frame, para saber si nos
acercamos al ~0,6 s del loop de referencia.

Este mismo motor es el de la sesión multimodal única (voz-live, daemon y
PuenteMovil Stardive continuo, guarda de foco/UAC, latencia por etapa y
dashboard): ver `docs/multimodal-loop.md`.
