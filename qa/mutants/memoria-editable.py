#!/usr/bin/env python3
"""Inventario ejecutable de mutantes de la memoria editable del panel.

Uso (desde la raíz del repo, con node en el PATH): python3 qa/mutants/memoria-editable.py
Cada mutante cambia UNA cadena de uno de FILES, ejecuta
los tests de TESTS y exige que falle (mutante muerto). Restaura los ficheros con
copia byte a byte y comprueba al final que quedan idénticos. Sale 1 si alguno sobrevive.
Opcional: `memoria-editable.py 0 5` ejecuta solo los mutantes [0,5) (cada uno tarda ~3 s).
"""
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

M = 'src/memoria-panel.ts'
S = 'src/webui/server.ts'
C = 'src/webui/client-format.ts'
P = 'src/webui/page.ts'
FILES = (M, S, C, P)
TESTS = ['test/memoria-panel.test.ts']
MUTANTS = [
    ('M01 corregir no comprueba texto vacío', M, "if (!limpio) return { ok: false, estado: 400, mensaje: 'El recuerdo no puede quedar vacío.' };", ''),
    ('M02 corregir acepta varias líneas', M, "if (/[\\r\\n]/.test(limpio)) {", 'if (false) {'),
    ('M03 corregir no limita el largo', M, 'if (limpio.length > MAX_ENTRY_CHARS) {', 'if (false) {'),
    ('M04 corregir acepta claves', M, 'if (looksLikeCredential(limpio)) {', 'if (false) {'),
    ('M05 corregir un sustituido no da 409', M, 'if (actual.supersededBy) {', 'if (false) {'),
    ('M06 corregir BORRA en vez de sustituir (mismo id)', M, 'const nuevo = memory.supersede(scope, id, limpio, {', 'const nuevo = memory.remember(scope, limpio, { id,'),
    ('M08 la corrección pierde la caducidad', M, "...(actual.caduca ? { caduca: actual.caduca } : {}),", ''),
    ('M09 la corrección pierde las etiquetas', M, 'tags: actual.tags,', 'tags: [],'),
    ('M10 mismo texto crea duplicado', M, "if (actual.text === limpio) return { ok: true, id, mensaje: 'Sin cambios.' };", ''),
    ('M11 olvidar no borra de verdad', M, 'return memory.forgetIn(scopes, id)\n    ?', 'return (true || memory.forgetIn(scopes, id))\n    ?'),
    ('M12 el id acepta rutas', M, '/^[A-Za-z0-9_-]{1,64}$/', '/^.{1,64}$/'),
    ('M13 /api/memory/forget no valida el id', S, "if (!idMemoriaValido(id)) throw new HttpError(400, 'Falta el id del recuerdo');", ''),
    ('M14 /api/memory/edit no exige texto', S, "if (typeof body.text !== 'string') throw new HttpError(400, 'Falta el texto');", "body.text = body.text ?? '';"),
    ('M15 un fallo se devuelve como 200', S, 'if (!r.ok) throw new HttpError(r.estado ?? 400, r.mensaje);', ''),
    ('M16 la ruta de olvidar no existe', S, "case '/api/memory/forget':", "case '/api/memory/forget-x':"),
    ('M17 agrupar incluye sustituidos', C, "if (typeof e.supersededBy === 'string' && e.supersededBy) continue;\n    if (typeof e.id", "if (typeof e.id"),
    ('M18 «Sin tema» no va al final', C, "if (a === SIN_TEMA) return b === SIN_TEMA ? 0 : 1;", "if (a === SIN_TEMA) return -1;"),
    ('M19 lo antiguo primero', C, "(x.f.fecha < y.f.fecha ? 1 : x.f.fecha > y.f.fecha ? -1 : x.i - y.i)", "(x.f.fecha < y.f.fecha ? -1 : x.f.fecha > y.f.fecha ? 1 : x.i - y.i)"),
    ('M20 la página no llama a olvidar', P, "enviar('/api/memory/forget'", "enviar('/api/memory/forgetx'"),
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
