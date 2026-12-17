# Eval del bucle de memoria

Puerta reproducible y offline del bucle **aprender → aplicar**: sin
modelo, sin red y sin datos del dueño, ejercitando los componentes
reales (`MemoryStore`, reglas aprendidas, render de contexto,
`InstinctStore`, lecciones) en directorios temporales.

## Cómo correrla

```sh
npm run eval:memoria
```

Imprime el informe con números por dimensión y por superficie, por
ejemplo `memoria-bucle: 30/30 (100.0%)` y el desglose
`aprender-aplicar`, `recall-relevancia`, `instintos-gobierno`,
`superficies` × `telegram`, `panel`, `hilo`, `grupo`, `local`.
También corre dentro de la suite normal (`npm test`), así que una
regresión del bucle pone CI en rojo sin acordarse de lanzar nada.

## Qué mide

- **aprender-aplicar**: una corrección se guarda, entra entera en el
  contexto siguiente, sustituye a la anterior del mismo tema, se puede
  olvidar; lo inseguro, lo contaminado y lo no pedido no se aprende;
  una lección fallo→arreglo queda visible y no se duplica.
- **recall-relevancia**: el hecho que responde sale primero, sin
  acentos también, lo superado y lo caducado no responden, una
  pregunta sin respuesta no arrastra notas, y una batería con
  respuesta conocida exige recall@3 ≥ 0,9.
- **instintos-gobierno**: una vez no es regla, las variantes
  fortalecen el mismo instinto, a las diez es regla sin duplicarse en
  la nota, una corrección lo baja, promover es del dueño, el decay es
  un barrido al día y un secreto no se guarda.
- **superficies**: el hilo hereda lo del chat, el panel ve lo de
  Telegram, el grupo no hereda el DM (hechos, reglas ni instintos) y
  todo sobrevive a reabrir el almacén.

La puntuación y los umbrales viven en `src/evals/memoria-bucle.ts`
(global ≥ 0,9, cada dimensión ≥ 0,8); los casos, en
`test/memoria-bucle-evals.test.ts`.

## Qué no mide

No mide el recall semántico con modelo (eso es
`test/recall-bench.test.ts` con `PA_TEST_SEMANTIC=1`), ni que un LLM
vivo obedezca la regla en su respuesta (eso es la batería de
`src/evals/battery.ts` en modo live), ni superficies cuyo aprendizaje
esté en otros frentes (rutinas, objetivos, subagentes): cuando esos
cierren, sus casos entran aquí como dimensión/superficie nuevas y el
número pasa a cubrirlos.
