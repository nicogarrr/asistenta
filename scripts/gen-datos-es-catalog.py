#!/usr/bin/env python3
"""Genera src/tools/datos-es-catalog.ts desde una copia local de
https://reforma-digital.es/developers/instinct.md (se lee a mano, solo como datos).

Después: `npx biome format --write src/tools/datos-es-catalog.ts`.

Solo se guardan nombres, tipos, obligatoriedad y valores de listas cerradas, validados con una
lista estricta de caracteres. Las descripciones y cualquier texto libre de la página NO se
copian: son contenido de un tercero y no deben llegar al prompt."""
import json, re, sys

src = open(sys.argv[1], encoding="utf-8").read()
NAME = re.compile(r"^[a-z0-9_]{1,40}$")
SERVER = re.compile(r"^[a-z0-9-]{1,30}$")
ENUMV = re.compile(r"^[A-Za-z0-9_.-]{1,40}$")
servers = {}
cur = None
for line in src.splitlines():
    m = re.match(r"^`GET https://reforma-digital\.es/mcp/([a-z0-9-]+)/([a-z0-9_]+)(\?[^`]*)?`$", line)
    if m:
        s, t = m.group(1), m.group(2)
        assert SERVER.match(s) and NAME.match(t), (s, t)
        cur = servers.setdefault(s, {}).setdefault(t, [])
        continue
    if line.startswith("### ") or line.startswith("## "):
        cur = None if line.startswith("## ") else cur
        continue
    p = re.match(r"^- `([a-z0-9_]+)` \(([^)]*)\)", line)
    if p and cur is not None:
        name, spec = p.group(1), p.group(2)
        assert NAME.match(name), name
        req = "obligatorio" in spec
        spec = spec.replace(", obligatorio", "").strip()
        if "|" in spec:
            vals = [v.strip() for v in spec.split("|")]
            assert all(ENUMV.match(v) for v in vals), vals
            cur.append({"n": name, "t": "enum", "r": req, "v": vals})
        else:
            tipo = {"texto": "texto", "entero": "entero", "fecha": "fecha", "sí/no": "bool", "número": "numero", "objeto": "json", "lista": "json"}.get(spec)
            if tipo is None:
                raise SystemExit("tipo desconocido: %s %s" % (name, spec))
            cur.append({"n": name, "t": tipo, "r": req})
out = ["// GENERADO por scripts/gen-datos-es-catalog.py: no editar a mano.",
       "// Fuente de los nombres: https://reforma-digital.es/developers/instinct.md (copia leída a mano).",
       "// Solo nombres, tipos y listas cerradas; ninguna descripción de la página.",
       "export type DatosEsTipo = 'texto' | 'entero' | 'numero' | 'fecha' | 'bool' | 'enum' | 'json';",
       "export interface DatosEsParam { n: string; t: DatosEsTipo; r: boolean; v?: string[] }",
       "export const DATOS_ES_CATALOGO: Readonly<Record<string, Readonly<Record<string, readonly DatosEsParam[]>>>> = " + json.dumps(servers, ensure_ascii=False, indent=1) + ";", ""]
open(sys.argv[2], "w", encoding="utf-8").write("\n".join(out))
print(len(servers), "servidores", sum(len(v) for v in servers.values()), "herramientas")
