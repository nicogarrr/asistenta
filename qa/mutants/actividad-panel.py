#!/usr/bin/env python3
"""Inventario ejecutable de mutantes de la vista de actividad del panel.

Uso (desde la raíz del repo, con node en el PATH): python3 qa/mutantsla vista de actividad del panel-comando.py
Cada mutante cambia UNA cadena de uno de FILES, ejecuta
los tests de TESTS y exige que falle (mutante muerto). Restaura los ficheros con
copia byte a byte y comprueba al final que quedan idénticos. Sale 1 si alguno sobrevive.
Opcional: `actividad-panel.py 0 5` ejecuta solo los mutantes [0,5) (cada uno tarda ~3 s).
"""
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

A = 'src/webui/actividad.ts'
SV = 'src/webui/server.ts'
PG = 'src/webui/page.ts'
CLI = 'src/cli.ts'
FILES = (A, SV, PG, CLI)
TESTS = ['test/webui-actividad.test.ts']
MUTANTS = [
    ('M01 el orden no es el más reciente primero', A, 'filtradas.slice(-limite).reverse()', 'filtradas.slice(-limite)'),
    ('M02 el límite coge las más antiguas', A, 'filtradas.slice(-limite).reverse()', 'filtradas.slice(0, limite).reverse()'),
    ('M03 el límite no tiene tope', A, 'ACTIVIDAD_LIMITE_MAX,\n  );', '1e9,\n  );'),
    ('M04 el motivo se pierde', A, "...(l.reason ? { motivo: l.reason.slice(0, 200) } : {}),", ''),
    ('M05 se cuela el id de la llamada', A, "ts: l.ts,\n  herramienta", "ts: l.ts,\n  callId: l.callId,\n  herramienta"),
    ('M06 se cuela el hash de argumentos', A, "ts: l.ts,\n  herramienta", "ts: l.ts,\n  argsHash: l.argsHash,\n  herramienta"),
    ('M07 un registro corrupto se lee como vacío y bueno', A, 'return { ok: false, error: error instanceof Error ? error.message : String(error) };', 'todas = [];'),
    ('M08 la ventana de 24 h no mira la fecha', A, 'Date.parse(l.ts) >= desde', 'true'),
    ('M09 el filtro de veredicto se ignora', A, "...(opts.verdict ? { verdict: opts.verdict } : {}),", ''),
    ('M10 el filtro de herramienta se ignora', A, "...(opts.tool ? { tool: opts.tool } : {}),", ''),
    ('M11 sin lector no da 503', SV, "if (!deps.actividad) throw new HttpError(503, 'Actividad aún no disponible');", ''),
    ('M12 verdict raro pasa', SV, "verdict !== 'allow' && verdict !== 'deny'", 'false'),
    ('M13 limit raro pasa', SV, "!/^\\d{1,3}$/.test(limitRaw)", 'false'),
    ('M14 tool con caracteres raros pasa', SV, '!/^[\\w.:-]{1,64}$/.test(tool)', 'false'),
    ('M15 la ruta no está registrada', SV, "case '/api/actividad':", "case '/api/actividadx':"),
    ('M16 la tarjeta no se refresca con el botón', PG, 'actividad: cargarActividad,', ''),
    ('M17 la tarjeta no entra en refrescar todo', PG, '          cargarActividad(),\n', ''),
    ('M18 el filtro de la tarjeta no pide deny', PG, "(filtro === 'deny' ? '?verdict=deny' : '')", "''"),
    ('M19 un registro corrupto no avisa', PG, "'El registro de llamadas no es fiable: '", "''"),
    ('M20 el panel no conecta el lector', CLI, 'actividad: (q) => panelActividad(undefined, q),', ''),
]


def run() -> bool:
    r = subprocess.run(
        ['npx', 'vitest', 'run', *TESTS],
        capture_output=True, text=True, timeout=120,
    )
    return r.returncode == 0  # True = tests verdes = mutante sobrevive


def main() -> int:
    tmp = Path(tempfile.mkdtemp())
    originals = {}
    for f in FILES:
        shutil.copy(f, tmp / Path(f).name)
        originals[f] = Path(f).read_bytes()
    survivors = []
    lo = int(sys.argv[1]) if len(sys.argv) > 2 else 0
    hi = int(sys.argv[2]) if len(sys.argv) > 2 else len(MUTANTS)
    chosen = MUTANTS[lo:hi]
    try:
        for name, f, old, new in chosen:
            src = Path(f).read_text()
            if old not in src:
                print(f'{name}: NO APLICA (cadena no encontrada)')
                survivors.append(name)
                continue
            Path(f).write_text(src.replace(old, new, 1))
            try:
                alive = run()
            except subprocess.TimeoutExpired:
                alive = False  # se cuelga: lo detecta
            finally:
                shutil.copy(tmp / Path(f).name, f)
            print(f'{name}: {"SOBREVIVE" if alive else "muerto"}', flush=True)
            if alive:
                survivors.append(name)
    finally:
        for f in FILES:
            shutil.copy(tmp / Path(f).name, f)
    for f, data in originals.items():
        assert Path(f).read_bytes() == data, f'{f} no quedó restaurado'
    print(f'{len(chosen) - len(survivors)}/{len(chosen)} muertos; ficheros restaurados')
    return 1 if survivors else 0


sys.exit(main())
