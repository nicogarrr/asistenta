#!/usr/bin/env python3
"""Banco de latencia del daemon real: arranque y turnos por herramienta, sin red.

Levanta `cli.js serve` (canal de QA, grammy sin red, modelo falso local a 0 ms, vault portable,
secretos falsos; igual que scripts/qa-daemon/run.sh) y mide:
  - arranque: del proceso al canal de QA listo (inbox creado);
  - turno: el `ms` que el propio daemon apunta en «task done», por número de herramientas, con el
    dueño aprobando (`owner`) y cada turno esperado hasta su «task done» (sin mezclar mensajes).
No mide la latencia del modelo real ni herramientas de red, navegador o escritorio. Tampoco `write`:
el aprobador de QA (channels/qa.ts, `toolOfQuestion`) no reconoce la pregunta «¿Permito escribir?» y la deniega.
(El inbox de QA se lee cada ~1 s, por eso NO se mide el turno desde fuera.)
Además de la latencia, comprueba que cada herramienta salió bien: sale 1 si algún turno acabó con
error de herramienta o bloqueo (si no, se estaría midiendo el camino de error).

Uso: python3 qa/bench-turno.py [CARPETA_CON_cli.js] [TURNOS_POR_CASO]
  CARPETA: por defecto `dist` (npm run build). Sin build (tsc no cabe en poca RAM):
  npx esbuild $(git ls-files 'src/**/*.ts' 'src/*.ts') --outdir=/tmp/bdist/src --outbase=src \\
      --format=esm --platform=node --target=node24 && ln -s $PWD/node_modules /tmp/bdist/node_modules \\
      && cp package.json /tmp/bdist/ && cp src/browser/*.js /tmp/bdist/src/browser/
  y pasar /tmp/bdist/src. Sale 1 si el daemon no arranca o no contesta algún turno.
"""
import atexit
import datetime
import json
import os
import random
import signal
import shutil
import statistics
import subprocess
import sys
import tempfile
import time

REPO = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
BUILD = os.path.abspath(sys.argv[1]) if len(sys.argv) > 1 else os.path.join(REPO, 'dist')
N = int(sys.argv[2]) if len(sys.argv) > 2 else 5
CLI = os.path.join(BUILD, 'cli.js')
if not os.path.exists(CLI):
    sys.exit(f'No existe {CLI}: compila (npm run build) o pasa la carpeta con cli.js')

os.umask(0o077)
W = tempfile.mkdtemp(prefix='pa-bench-turno-')
os.makedirs(W + '/state/qa')
os.makedirs(W + '/home')
open(W + '/state/qa/SANDBOX', 'w').close()
os.makedirs(W + '/work')
open(W + '/work/notas.txt', 'w').write('hola mundo\n' * 50)
# El daemon corre con W/work de carpeta de trabajo (las herramientas de ficheros no salen de ella);
# el preload resuelve grammy desde ahí.
os.symlink(REPO + '/node_modules', W + '/work/node_modules')
shutil.copy(REPO + '/package.json', W + '/work/package.json')
port = 20000 + random.randint(0, 19999)
llm = None
daemon = None


def limpiar():
    # Idempotente: lo llaman parar(), atexit (excepcion o salida) y las senales.
    global llm, daemon
    for p, esperar in ((daemon, True), (llm, False)):
        if p is None or p.poll() is not None:
            continue
        p.terminate()
        if esperar:
            try:
                p.wait(timeout=2)
            except subprocess.TimeoutExpired:
                pass
        if p.poll() is None:
            p.kill()
        p.wait()
    daemon = llm = None
    if W is not None and os.path.isdir(W):
        if os.environ.get('PA_BENCH_KEEP'):
            print('datos en', W)
        else:
            shutil.rmtree(W, ignore_errors=True)


atexit.register(limpiar)
for _sig in (signal.SIGINT, signal.SIGTERM):
    signal.signal(_sig, lambda n, f: sys.exit(128 + n))

CASOS = [
    ('texto', None),
    ('read', {'tool': 'read', 'args': {'path': 'notas.txt'}}),
    ('list', {'tool': 'list', 'args': {'path': '.'}}),
    ('reminder', {'tool': 'reminder', 'args': {'action': 'create', 'text': 'regar', 'at': (datetime.date.today() + datetime.timedelta(days=90)).isoformat() + 'T09:00'}}),
]
guion = []
for nombre, paso in CASOS:
    for _ in range(N):
        if paso:
            guion.append(paso)
        guion.append({'text': 'ok ' + nombre})
json.dump(guion, open(W + '/script.json', 'w'))

llm = subprocess.Popen(
    ['node', REPO + '/scripts/qa-daemon/fakellm.mjs', str(port), W + '/script.json', W + '/req.jsonl'],
    stderr=open(W + '/llm.log', 'w'),
)
env = dict(
    os.environ, PA_STATE_DIR=W + '/state', PA_QA_CHANNEL='1', PA_VAULT_BACKEND='portable', PA_DESKTOP='0',
    TZ='Europe/Madrid', PA_SECRET_TELEGRAM_BOTTOKEN='123456:fake-token-never-used',
    PA_SECRET_TELEGRAM_ALLOWEDUSERIDS='4242', PA_SECRET_TELEGRAM_OWNERID='4242',
    PA_SECRET_PROVIDER_APIKEY='fake', PA_API_KEY='fake', PA_PROVIDER_PRESET='openrouter',
    PA_BASE_URL=f'http://127.0.0.1:{port}/v1', PA_MODEL='test/model', HOME=W + '/home',
)
time.sleep(0.5)
t0 = time.perf_counter()
daemon = subprocess.Popen(
    ['node', '--import', REPO + '/scripts/qa-daemon/preload.mjs', CLI, 'serve'],
    cwd=W + '/work',
    env=env, stdout=open(W + '/d.log', 'w'), stderr=subprocess.STDOUT,
)
inbox = W + '/state/qa/inbox.jsonl'


def parar(codigo):
    limpiar()
    sys.exit(codigo)


while not os.path.exists(inbox):
    time.sleep(0.01)
    if time.perf_counter() - t0 > 60:
        print('El daemon no arrancó en 60 s')
        parar(1)
arranque = time.perf_counter() - t0
time.sleep(2)


def hechos():
    try:
        return sum(1 for linea in open(W + '/d.log') if '"msg":"task done"' in linea)
    except FileNotFoundError:
        return 0


fallos = 0
for nombre, _ in CASOS:
    for k in range(N):
        antes = hechos()
        t = time.perf_counter()
        with open(inbox, 'a') as f:
            f.write(json.dumps({'case': nombre, 'text': f'prueba {nombre} {k}', 'owner': True}) + '\n')
        while hechos() <= antes and time.perf_counter() - t < 30:
            time.sleep(0.02)
        if hechos() <= antes:
            fallos += 1
time.sleep(1)

turnos = {}
malos = 0
for linea in open(W + '/d.log'):
    if '"task done"' in linea:
        r = json.loads(linea)
        turnos.setdefault(r['toolCalls'], []).append(r['ms'])
        malos += r['toolErrors'] + r['blocked']

print(f'arranque hasta canal listo: {arranque:.2f} s  (build: {BUILD})')
# Un «task done» por turno y en el orden en que se enviaron (se espera cada uno): se reparten por caso.
filas = []
for linea in open(W + '/d.log'):
    if '"task done"' in linea:
        filas.append(json.loads(linea)['ms'])
print(f'{"caso":>10} {"turnos":>6} {"mediana ms":>11} {"min":>6} {"max":>6}')
for i, (nombre, _) in enumerate(CASOS):
    v = filas[i * N : (i + 1) * N]
    if v:
        print(f'{nombre:>10} {len(v):>6} {statistics.median(v):>11.0f} {min(v):>6} {max(v):>6}')
esperados = N * len(CASOS)
total = sum(len(v) for v in turnos.values())
print(f'turnos contestados: {total}/{esperados}; sin respuesta en 30 s: {fallos}; herramientas con error o bloqueadas: {malos}')
parar(1 if fallos or total < esperados or malos else 0)
