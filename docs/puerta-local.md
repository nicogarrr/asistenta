# Puerta local de tests/CI

Un solo comando reproduce la CI (`.github/workflows/ci.yml`) en local, sin
depender de Actions: es la verdad antes de fusionar.

```bash
npm run puerta              # completa: typecheck → lint → build → test → evals --dry
npm run puerta -- --rapida  # typecheck + lint + evals --dry
npm run puerta -- --solo test
```

- Falla al primer rojo, con resumen por fase y tiempos; salida ≠0 si algo falla.
- La fase de tests corre con `CI=1` y `TZ=Europe/Madrid`, como en CI.
- Los tests de navegador real solo corren si hay Chromium de Playwright
  instalado (`PA_TEST_REAL_BROWSER=1`); sin él se declara **omitido**, nunca
  verde encubierto.
- Requiere dependencias instaladas (`npm ci --ignore-scripts`, como en CI).
- La fase `evals` valida la batería completa (7 categorías) e imprime la
  suite y la huella de la nota comparable (`src/evals/nota.ts`); la nota
  numérica sale de `node scripts/run-evals.mjs --live [--min-nota=N]`.

La puerta no sustituye a la CI de GitHub cuando Actions funciona; la espeja
para que un rojo se vea antes de abrir o fusionar la PR.
