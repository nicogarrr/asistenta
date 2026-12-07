# Ciclo semanal de calidad

`npm run calidad:semanal` corre en local, sin coste y sin cuentas reales:

1. **propiedades**: los tests de propiedades (`test/prop-*.test.ts`: aprobaciones, egress/taint, recordatorios).
2. **e2e**: la batería end-to-end (`scripts/e2e/bateria-qa.mjs`) con 3 repeticiones por caso y los umbrales de `scripts/e2e/run.mjs` (95 % global, 100 % en lo crítico, 0 flaky).
3. **bench-tareas**: tareas de navegador sobre páginas sintéticas. Pide navegador real: solo corre con `--navegador`. Sin él sale como **omitido**, que no es un aprobado.

Todo con modelo falso: mide el código, no al modelo real.

## Salida

En `calidad/` (o `--out=`): `ciclo-latest.json` y `.md`, y `ciclo-history.jsonl` (una línea por ciclo). Cada ciclo se compara con el anterior: el informe dice las regresiones (ok a fallo) y los arreglos. El e2e guarda además su propia historia en `calidad/e2e/`.

Código de salida: 0 si nada falla, 1 si algo falla (o hay omitidos con `--estricto`), 2 si los argumentos no valen.

`--solo=e2e,propiedades` hace una pasada parcial: escribe `ciclo-parcial.*` y no toca el último informe ni la historia.

## Programarlo cada semana

El script no se programa solo. Ejemplo con cron (domingos a las 03:00):

```
0 3 * * 0 cd /ruta/asistenta && npm run build && npm run calidad:semanal >> calidad/cron.log 2>&1
```

Con el temporizador de systemd o el Programador de tareas de Windows es el mismo comando. Mira `calidad/ciclo-latest.md` el lunes.
