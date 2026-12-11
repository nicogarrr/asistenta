/**
 * Prueba manual de la recuperación semántica con MiniLM Q8 local y chat simulado.
 * Uso: sh scripts/e2e/memoria-semantica.sh /ruta/al/cache-de-modelos (Linux aislado)
 * El directorio debe contener Xenova/paraphrase-multilingual-MiniLM-L12-v2.
 * No usa la memoria habitual, Telegram ni un modelo remoto de conversación.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { startQaDaemon } from './qa-harness.mjs';

const espacioPadre = process.env.PA_QA_PARENT_NETNS;
if (process.platform !== 'linux' || !/^net:\[\d+\]$/.test(espacioPadre ?? '')) {
  throw new Error('Ejecuta la prueba con el lanzador Linux aislado; no hay modo con red.');
}
assert.notEqual(readlinkSync('/proc/self/ns/net'), espacioPadre, 'Falta el espacio de red privado');
const status = readFileSync('/proc/self/status', 'utf8');
assert.match(status, /^CapBnd:\s+0+$/m, 'La sonda no debe poder configurar interfaces');
assert.match(status, /^NoNewPrivs:\s+1$/m, 'La sonda no debe poder elevar privilegios');
// La marca del lanzador por sí sola no acredita aislamiento. Verifica enlaces
// y rutas antes de aceptar la caché, crear estado o arrancar subprocesos de QA.
const estadoRed = (...args) =>
  JSON.parse(execFileSync('ip', ['-j', ...args], { encoding: 'utf8' }));
const levantados = estadoRed('link', 'show').filter((enlace) => enlace.flags.includes('UP'));
assert.deepEqual(
  levantados.map((enlace) => enlace.ifname),
  ['lo'],
  'Solo se permite loopback',
);
for (const familia of ['-4', '-6']) {
  const rutas = estadoRed(familia, 'route', 'show', 'table', 'all');
  assert.ok(
    rutas.every((ruta) => ruta.dev === 'lo'),
    'La prueba no admite rutas fuera de loopback',
  );
}

const cache = process.argv[2];

// El daemon y el servidor simulado heredan este preload solo en la sonda.
const preload = pathToFileURL(join(import.meta.dirname, 'memoria-semantica-local.mjs')).href;
const modelo = 'Xenova/paraphrase-multilingual-MiniLM-L12-v2';
const archivos = [
  'config.json',
  'tokenizer.json',
  'tokenizer_config.json',
  'special_tokens_map.json',
  'onnx/model_quantized.onnx',
];
if (!cache || !archivos.every((f) => existsSync(join(resolve(cache), modelo, f)))) {
  throw new Error('Falta el caché local de MiniLM Q8; indica su directorio como único argumento.');
}

async function prueba(mode) {
  const workDir = mkdtempSync(join(tmpdir(), 'pa-sem-probe-'));

  const query = 'automóvil averiado';
  const facts = [
    'El coche se estropeó',
    'El gato duerme en el sofá',
    'El informe trimestral está archivado',
  ];
  const env = {
    PA_SEMANTIC_RECALL: mode,
    PA_MEMORY_CONSOLIDATE: '0',
    PA_MEMORY_TEMAS: '1',
    PA_OBSIDIAN_VAULT: '',
    PA_EMPLEO: '0',
    PA_REA: '0',
    PA_MCP_HTTP: '0',
    PA_MCP_SERVERS: '',
    NODE_OPTIONS: `--import=${preload}`,
  };
  let qa;
  try {
    for (const f of archivos) {
      const destino = join(workDir, 'state', 'models', modelo, f);
      mkdirSync(dirname(destino), { recursive: true });
      copyFileSync(join(resolve(cache), modelo, f), destino);
    }
    qa = await startQaDaemon({ env, workDir, bootTimeoutMs: 20_000 });
    if (mode === '1') {
      const deadline = Date.now() + 12_000;
      while (
        !readFileSync(join(workDir, 'daemon.log'), 'utf8').includes('semantic recall: modelo listo')
      ) {
        assert.ok(Date.now() < deadline, 'El modelo no llegó a ready');
        await wait(100);
      }
    }
    const log = join(workDir, 'requests.jsonl');
    for (const [i, text] of facts.entries()) {
      const reply = `Guardado ${i}.`;
      qa.setScript([{ tool: 'memory', args: { action: 'remember', text } }, { text: reply }]);
      qa.say('semantic', `Guarda el hecho de prueba ${i}.`);
      await qa.waitOutbox((r) => r.kind === 'text' && r.text.includes(reply), 10_000, reply);
    }
    const offset = readFileSync(log).length;
    qa.setScript([
      { tool: 'memory', args: { action: 'recall', query } },
      { text: 'Consulta terminada.' },
    ]);
    const start = Date.now();
    qa.say('semantic', query);
    await qa.waitOutbox(
      (r) => r.kind === 'text' && r.text.includes('Consulta terminada.'),
      10_000,
      'recall',
    );
    const requests = readFileSync(log)
      .subarray(offset)
      .toString('utf8')
      .trim()
      .split('\n')
      .map(JSON.parse);
    const output = [];
    for (const { messages } of requests) {
      const ids = new Set();
      for (const m of messages) {
        for (const tc of m.tool_calls ?? []) {
          ids.delete(tc.id);
          const { name, arguments: args } = tc.function;
          const a = JSON.parse(args);
          if (name === 'memory' && a.action === 'recall' && a.query === query) ids.add(tc.id);
        }
        if (m.role === 'tool' && ids.delete(m.tool_call_id)) output.push(JSON.stringify(m.content));
      }
    }
    assert.ok(output.length > 0, 'Falta resultado de la herramienta exacta');
    if (mode === '1') {
      assert.ok(
        output.some((o) => o.includes(facts[0]) && !o.includes(facts[1]) && !o.includes(facts[2])),
        'No recuperó el objetivo sin ruido',
      );
    } else {
      assert.ok(
        output.every((o) => !o.includes(facts[0])),
        'El objetivo se recuperó también sin semántica',
      );
    }
    const dir = join(qa.stateDir, 'recall-metrics');
    const eventos = readdirSync(dir)
      .filter((name) => /^recall-\d{4}-\d{2}-\d{2}\.jsonl$/.test(name))
      .flatMap((name) => readFileSync(join(dir, name), 'utf8').trim().split('\n').map(JSON.parse))
      .filter((evento) => evento.source === 'memory');
    assert.equal(eventos.length, 1, 'Falta la telemetría exacta de recall de la prueba');
    const [evento] = eventos;
    assert.equal(evento.mode, mode === '1' ? 'hybrid' : 'lexical');
    assert.equal(evento.fallback, false, 'El fallback léxico no acredita el modelo');
    assert.equal(evento.returned, mode === '1' ? 1 : 0);
    console.log(
      JSON.stringify({
        modo: evento.mode,
        encontrados: evento.returned,
        recallMs: evento.ms,
        turnoMs: Date.now() - start,
      }),
    );
  } finally {
    try {
      await qa?.stop();
    } finally {
      rmSync(workDir, { recursive: true, force: true });
    }
  }
}

await prueba('0');
await prueba('1');
