#!/usr/bin/env python3
"""Inventario ejecutable de mutantes de OAuth MCP (PR #2462).

Uso (desde la raíz del repo, con node en el PATH): python3 qa/mutants/mcp-oauth.py
Cada mutante cambia UNA cadena de src/mcp/oauth.ts o src/mcp/http-client.ts, ejecuta
test/mcp-oauth.test.ts y exige que falle (mutante muerto). Restaura los ficheros con
copia byte a byte y comprueba al final que quedan idénticos. Sale 1 si alguno sobrevive.
Opcional: `mcp-oauth.py 0 5` ejecuta solo los mutantes [0,5) (cada uno tarda ~8 s).
"""
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

O = 'src/mcp/oauth.ts'
H = 'src/mcp/http-client.ts'
MUTANTS = [
    ('M01 sin comprobar state', O, "u.searchParams.get('state') !== state", 'false'),
    ('M02 no exige S256 anunciado', O, "if (Array.isArray(methods) && !methods.includes('S256'))", 'if (false)'),
    ('M03 sigue redirecciones', O, "redirect: 'manual'", "redirect: 'follow'"),
    ('M04 sin single-flight', H, 'this.#refreshing ??= refreshMcpToken(', 'this.#refreshing = refreshMcpToken('),
    ('M05 sin comparar token usado', H, 'this.#token !== undefined && this.#token !== usedToken', 'false'),
    ('M06 invalid_grant no borra tokens', O, "if (r.error === 'invalid_grant') {", 'if (false) {'),
    ('M07 acepta pista de otro origen', O, 'if (new URL(hinted).origin === origin) candidates.push(hinted);', 'candidates.push(hinted);'),
    ('M08 sin resource en authorize', O, "      resource: serverUrl,\n    })) {", '    })) {'),
    ('M09 token_endpoint sin validar', O, "tokenEndpoint: okUrl(j.token_endpoint, 'token_endpoint'),", 'tokenEndpoint: String(j.token_endpoint),'),
    ('M10 challenge plain', O, "code_challenge_method: 'S256',", "code_challenge_method: 'plain',"),
    ('M11 no verifica resource de los metadatos (RFC 9728)', O, 'if (!sameId(r.json.resource, serverUrl)) {', 'if (false) {'),
    ('M12 resource ausente se tolera', O, 'if (typeof a !== \'string\' || typeof b !== \'string\') return false;', 'if (typeof a !== \'string\' || typeof b !== \'string\') return true;'),
    ('M13 no verifica issuer (RFC 8414)', O, 'if (!sameId(j.issuer, issuer)) {', 'if (false) {'),
    ('M14 comparación de ids siempre cierta', O, 'return norm(a) === norm(b);', 'return true;'),
]


def run() -> bool:
    r = subprocess.run(
        ['npx', 'vitest', 'run', 'test/mcp-oauth.test.ts'],
        capture_output=True, text=True, timeout=120,
    )
    return r.returncode == 0  # True = tests verdes = mutante sobrevive


def main() -> int:
    tmp = Path(tempfile.mkdtemp())
    originals = {}
    for f in (O, H):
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
        for f in (O, H):
            shutil.copy(tmp / Path(f).name, f)
    for f, data in originals.items():
        assert Path(f).read_bytes() == data, f'{f} no quedó restaurado'
    print(f'{len(chosen) - len(survivors)}/{len(chosen)} muertos; ficheros restaurados')
    return 1 if survivors else 0


sys.exit(main())
