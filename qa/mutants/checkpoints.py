#!/usr/bin/env python3
"""Inventario ejecutable de mutantes de /deshacer por turno.

Uso (desde la raíz del repo, con node en el PATH): python3 qa/mutants/deshacer por turno-comando.py
Cada mutante cambia UNA cadena de uno de FILES, ejecuta
los tests de TESTS y exige que falle (mutante muerto). Restaura los ficheros con
copia byte a byte y comprueba al final que quedan idénticos. Sale 1 si alguno sobrevive.
Opcional: `checkpoints.py 0 5` ejecuta solo los mutantes [0,5) (cada uno tarda ~3 s).
"""
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

U = 'src/undo.ts'
CLI = 'src/cli.ts'
FILES = (U, CLI)
TESTS = ['test/undo-turno.test.ts', 'test/undo.test.ts']
MUTANTS = [
    ('M01 la copia no lleva el turno', U, '...(cp ? { cp } : {}),\n    };', '};'),
    ('M02 turno no filtra por turno', U, 'if (onlyCp !== undefined && meta.cp?.id !== onlyCp) return NO(\'\');', ''),
    ('M04 N acepta 0', U, 'n < 1 ||', ''),
    ('M05 N sin tope', U, 'n > UNDO_MAX_VARIAS', 'false'),
    ('M06 lista sin estado', U, ': ${estadoEntrada(e.meta, e.dir)}', ''),
    ('M07 lista sin turno', U, "const turno = e.meta.cp?.label ? ` · turno «${e.meta.cp.label}»` : '';", "const turno = '';"),
    ('M08 undoOne ignora writtenSha', U, 'borrado || (now !== null && sha(now) !== expected)', 'borrado'),
    ('M15 borrado a mano se resucita', U, 'const borrado = now === null && meta.existed;', 'const borrado = false;'),
    ('M09 undoOne sale de cwd', U, 'if (!insideCwd(meta.path)) {\n    return {', 'if (false) {\n    return {'),
    ('M10 turno sin id del último', U, 'return undoVarias(UNDO_MAX_VARIAS, cp.id);', 'return undoVarias(UNDO_MAX_VARIAS);'),
    ('M11 argumento raro deshace', U, "return 'Uso: /deshacer", "return undoLast() + 'Uso: /deshacer"),
    ('M12 los turnos comparten id', U, 'id: `${Date.now()}-${cpSeq++}`', "id: 'x'"),
    ('M13 runTurn sin punto de control', CLI, 'withCheckpoint(text, () => runTurnInner(thread, inbound, text, opts));', 'runTurnInner(thread, inbound, text, opts);'),
    ('M14 /deshacer ignora args', CLI, 'undoCommand(args)', "undoCommand('')"),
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
