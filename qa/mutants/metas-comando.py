#!/usr/bin/env python3
"""Inventario ejecutable de mutantes de /metas.

Uso (desde la raíz del repo, con node en el PATH): python3 qa/mutants/metas-comando.py
Cada mutante cambia UNA cadena de uno de FILES, ejecuta
los tests de TESTS y exige que falle (mutante muerto). Restaura los ficheros con
copia byte a byte y comprueba al final que quedan idénticos. Sale 1 si alguno sobrevive.
Opcional: `metas-comando.py 0 5` ejecuta solo los mutantes [0,5) (cada uno tarda ~3 s).
"""
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

G = 'src/goals/metas.ts'
S = 'src/channels/telegram-shared.ts'
CLI = 'src/cli.ts'
FILES = (G, S, CLI)
TESTS = ['test/metas-comando.test.ts']
MUTANTS = [
    ('M01 la barra se llena con algo pendiente', G, 'Math.min(llenas, BARRA_CELDAS - 1)', 'llenas'),
    ('M02 la barra no se llena al terminar', G, ': BARRA_CELDAS;', ': BARRA_CELDAS - 1;'),
    ('M03 la vista incluye metas de otros chats', G, 'splitGoalScope(g.scope).chatKey === chatKey &&', 'true &&'),
    ('M04 la vista incluye metas cerradas', G, "g.status !== 'done' &&\n        g.status !== 'cancelled'", 'true'),
    ('M05 una bloqueada ofrece reanudar', G, "if (g.status === 'paused') out.push", "if (g.status === 'paused' || g.status === 'blocked') out.push"),
    ('M06 activar activa sin segundo toque', G, "if (accion === 'activar') {", "if (false) {"),
    ('M07 cancelar cancela sin segundo toque', G, "if (accion === 'cancelar') {", "if (false) {"),
    ('M08 reanudar una bloqueada llega a la herramienta', G, "if (accion === 'reanudar' && meta.status === 'blocked') {", 'if (false) {'),
    ('M09 no se comprueba el estado actual', G, 'if (!permitida[accion]?.includes(meta.status)) {', 'if (false) {'),
    ('M10 cancelarsi no sirve en bloqueadas', G, "cancelarsi: ['proposed', 'active', 'paused', 'blocked'],", "cancelarsi: ['proposed', 'active', 'paused'],"),
    ('M11 prefijo ambiguo elige la primera', G, 'return hits.length === 1 ? (hits[0] as Goal) : null;', 'return hits[0] ?? null;'),
    ('M12 prefijo de 1 carácter vale', G, 'if (p.length < 4) return null;', ''),
    ('M13 acepta acciones desconocidas', G, 'if (!ACCIONES.includes(accion)) return { kind: \'mal\' };', ''),
    ('M14 el error de la herramienta se muestra como éxito', G, 'return { text: r.error ? `No se pudo: ${r.text}` : r.text, buttons: [] };', 'return { text: r.text, buttons: [] };'),
    ('M15 el botón activarsi no está permitido', S, "'activarsi', ", ''),
    ('M16 /metas no exige dueño', CLI, "const cmdMetas = async (inbound: Inbound, args: string): Promise<void> => {\n    if (!isOwnerDm(inbound, vigilanteOwnerId)) {", "const cmdMetas = async (inbound: Inbound, args: string): Promise<void> => {\n    if (false) {"),
    ('M17 la herramienta cree que hubo respuesta humana', CLI, 'humanRepliedAfter: () => false,', 'humanRepliedAfter: () => true,'),
    ('M18 /metas no está registrado', CLI, "{ names: ['metas']", "{ names: ['metasx']"),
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
