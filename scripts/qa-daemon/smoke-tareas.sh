#!/bin/bash
# Humo del ejecutor de «tareas al agente» en el daemon REAL (canal de QA, modelo falso, estado
# temporal): Nico pasa una tarea al agente, el ejecutor la toma en el siguiente tick
# (PA_TAREAS_AGENTE_TICK_MS=1000) y le avisa de lo que le falta. Sale con 1 si algo no cuadra.
# Las horas de silencio del dueño (22:00-08:00) frenan al ejecutor a propósito: en esa franja
# el humo no puede medirse y sale con 0 diciendo SKIP, para no dar un rojo falso de noche.
# Uso: npm run build && npm run qa:tareas
set -u
REPO=$(cd "$(dirname "$0")/../.." && pwd)
H=$(TZ=Europe/Madrid date +%H); H=$((10#$H))
if [ "$H" -ge 22 ] || [ "$H" -lt 8 ]; then echo "SKIP horas de silencio del dueño (22-08, Europe/Madrid)"; exit 0; fi
T=$(mktemp -d /tmp/pa-qa-tareas-XXXXXX); chmod 700 $T
cat > $T/script.json <<'JSON'
[{"tool":"tareas","args":{"action":"apuntar","titulo":"mirar vuelos a Roma","dia":"viernes"}},
 {"tool":"tareas","args":{"action":"al_agente","tarea":"mirar vuelos a Roma"}},
 {"text":"Hecho: se la he pasado al agente."},
 {"text":"PREGUNTA: ¿Qué fechas quieres para el viaje a Roma?"},
 {"text":"FIN_GUION"}]
JSON
cat > $T/inbox.jsonl <<'EOF2'
{"case":"pasar","text":"pasa al agente: mirar vuelos a Roma para el viernes","owner":true}
EOF2
PA_QA_OWNER_DM=1 PA_TAREAS_AGENTE_TICK_MS=1000 PA_QA_TAIL=6 \
  bash "$REPO/scripts/qa-daemon/run.sh" $T/w $T/script.json $T/inbox.jsonl 60 >/dev/null
OUT=$T/w/state/qa/outbox.jsonl
fail=0
check() { if grep -q -- "$2" "$OUT"; then echo "ok   $1"; else echo "FAIL $1"; fail=1; fi; }
check 'el chat confirma que la pasó al agente' '"case":"pasar","kind":"text","text":"Hecho: se la he pasado al agente'
check 'el ejecutor avisa de lo que le falta, con la pregunta' '❓ Sobre «mirar vuelos a Roma» me falta algo: ¿Qué fechas quieres para el viaje a Roma?'
J=$T/w/state/tareas.json
if [ -f "$J" ] && node -e "const d=JSON.parse(require('fs').readFileSync('$J','utf8'));const t=d.tasks.find(x=>x.title==='mirar vuelos a Roma');process.exit(t&&t.agent&&t.agent.phase==='needs_help'?0:1)"; then echo 'ok   tablero: la tarea queda en needs_help'; else echo 'FAIL tablero: la tarea no quedó en needs_help'; fail=1; fi
if grep -q '"kind":"error"' "$OUT"; then echo 'FAIL errores en el canal'; fail=1; fi
[ $fail = 0 ] && rm -rf $T || echo "artefactos: $T"
exit $fail
