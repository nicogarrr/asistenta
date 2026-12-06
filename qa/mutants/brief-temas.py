#!/usr/bin/env python3
"""Inventario ejecutable de mutantes de los pulgares de «Tus temas».

Uso (desde la raíz del repo, con node en el PATH): python3 qa/mutants/brief-temas.py
Cada mutante cambia UNA cadena de uno de FILES, ejecuta
los tests de TESTS y exige que falle (mutante muerto). Restaura los ficheros con
copia byte a byte y comprueba al final que quedan idénticos. Sale 1 si alguno sobrevive.
Opcional: `brief-temas.py 0 5` ejecuta solo los mutantes [0,5) (cada uno tarda ~4 s).
"""
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

N = 'src/noticias-temas.ts'
B = 'src/briefing-daily.ts'
T = 'src/channels/telegram-shared.ts'
FILES = (N, B, T)
TESTS = ['test/noticias-feedback.test.ts', 'test/agente4-temas-resumen.test.ts']
MUTANTS = [
    ('M01 temasOrdenados no filtra silenciados', N, '.filter((x) => !store.muted?.(x.tema))', ''),
    ('M02 temasOrdenados no ordena por saldo', N, '.sort((a, b) => b.net - a.net || a.i - b.i)', '.sort((a, b) => a.i - b.i)'),
    ('M03 un 👍 a un silenciado no lo recupera', N, 'delta > 0 && before <= SILENCIAR_EN\n        ? 0\n        :', 'false\n        ? 0\n        :'),
    ('M04 sin acotar el saldo', N, 'Math.max(-VOTO_MAX, Math.min(VOTO_MAX, before + delta))', 'before + delta'),
    ('M05 umbral de silencio -3', N, 'export const SILENCIAR_EN = -2;', 'export const SILENCIAR_EN = -3;'),
    ('M06 pedir el tema de nuevo no borra el descarte (alta)', N, '    delete this.#data.votos[temaKey(t)];\n    this.#save();\n    return null;', '    this.#save();\n    return null;'),
    ('M07 pedir el tema ya seguido no lo recupera', N, 'if (this.#data.votos[temaKey(t)] !== undefined) {', 'if (false) {'),
    ('M08 botones: enlaces antes que pulgares', B, 'const buttons = [...temasFeedbackBotones(input.temas ?? []), ...temasBotones(input.temas ?? [])];', 'const buttons = [...temasBotones(input.temas ?? []), ...temasFeedbackBotones(input.temas ?? [])];'),
    ('M09 la orden de botón no admite menos', T, "['noticias', new Set(['mas', 'menos'])]", "['noticias', new Set(['mas'])]"),
    ('M10 cleanVotos acepta cualquier clave', N, "if (/^[0-9a-f]{8}$/.test(k) && typeof v === 'number'", "if (typeof v === 'number'"),
    ('M11 un par de botones por tarjeta (sin dedupe)', N, 'if (vistos.has(key)) continue;', ''),
    ('M12 temaKey distingue tildes', N, 'foldAccents(tema).toLowerCase().trim()', 'tema.toLowerCase().trim()'),
    ('M13 tarjetasDeTemas ignora el orden por pulgares', N, '    temasOrdenados(temas, store)\n      .slice(0, TEMAS_POR_RESUMEN)', '    temas\n      .slice(0, TEMAS_POR_RESUMEN)'),
    ('M14 el 👎 suma en vez de restar', N, "const r = store.vote(m[2] as string, up ? 1 : -1, temas);", "const r = store.vote(m[2] as string, 1, temas);"),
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
