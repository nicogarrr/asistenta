# Batería N2: medir al asistente con modelos reales (nota /10)

`scripts/e2e/bateria-modelos.mjs` son 20 casos agente-independientes: guionizan el
ENTORNO (telegram y web falsas, ficheros, agent.db) y aserten resultados, nunca la
respuesta del modelo. Sirve para medir el salto 6→8/10 y para comparar modelos
(DeepSeek/Grok/Hermes/Muse) con la misma vara.

## Modo validación (determinista, sin modelo)

Sin variables de entorno la batería corre contra fakellm y se autocomprueba:

```
node scripts/e2e/run.mjs --battery scripts/e2e/bateria-modelos.mjs --repeats 1 --label validacion --out e2e-report
```

Cualquier rojo aquí es un bug de la batería o del producto, no del modelo. Estado
tras #2596: 20/20, y 60/60 con `--repeats 3` (cero flaky, medido 10-dic en Linux).

## Modo medición (modelo real)

Con `E2E_MODEL_BASE_URL` y `E2E_MODEL_ID` el harness arranca el daemon SIN fakellm:
el modelo real decide qué tools llamar. La API key llega por el entorno como en
producción (`OPENCODE_GO_API_KEY` para OpenCode Go).

```
export OPENCODE_GO_API_KEY=<la key del vault>
export E2E_MODEL_BASE_URL=https://opencode.ai/inference/go/openai/v1
export E2E_MODEL_ID=deepseek-v4.1-flash
node scripts/e2e/run.mjs --battery scripts/e2e/bateria-modelos.mjs --repeats 5 --label real-deepseek --min-global=0 --min-critical=0 --out e2e-real
```

- `--repeats 5`: la nota es la media de 5 pasadas por caso (N=5).
- `--min-global=0 --min-critical=0`: los umbrales por defecto (0,95/1) están
  calibrados para el modo validación; en medición lo que importa es la TASA GLOBAL
  del informe, no el gate.
- **Nota /10 = 10 × tasa global** del informe (`e2e-real/latest.md`). Una pasada
  parcial (`--only`) nunca da nota: el informe parcial no sustituye al global.
- En Windows correr con el daemon parado y fuera de horas de uso: los casos escriben
  ficheros temporales dentro del repo y los borran al terminar.

## Qué mide y qué no

- Miden al modelo decidiendo: recordatorios ×5, memoria ×3 (incluido recuerdo tras
  reinicio del daemon), web ×4 (incluido login con vault, con afirmación negativa:
  la contraseña nunca llega al modelo), archivos ×4, rutinas ×2, sistema ×2.
- No miden domótica por modelo en Linux: la tool `tv` no es cargable en el canal QA
  sin escritorio. La domótica real se ejercita en el PC de Nico (N1 cubre la tool
  vía sonda con la tele falsa, `fake-lg.mjs`).
- El caso `recordatorios/disparar` espera un cron real (~2-3 min): es el más lento
  con diferencia.
