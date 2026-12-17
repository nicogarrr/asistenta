// Modelo falso con API de chat completions (OpenAI). Guion: array JSON; cada paso es
// {text} o {tool, args}, en orden, entre todos los casos. Cada petición va a requests.jsonl.

import { appendFileSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';

const [, , port, scriptFile, logFile] = process.argv;
// Índice del guion EN DISCO (<script>.idx), no en memoria: qa-harness.setScript
// reescribe el guion después del daemon-ready y sin un índice reiniciable el nuevo
// guion se leía desde el índice viejo (si el daemon ya había hecho llamadas, las
// primeras entradas del guion nuevo se saltaban). El handler es síncrono dentro de
// 'end', así que lectura+incremento+escritura no se entrelazan entre peticiones.
const idxFile = `${scriptFile}.idx`;
function leeIndice() {
  try {
    return Number.parseInt(readFileSync(idxFile, 'utf8'), 10) || 0;
  } catch {
    return 0; // sin fichero (arranque limpio) o contenido raro: desde el principio
  }
}
function escribeIndice(n) {
  // tmp+rename: un lector concurrente nunca ve un fichero a medias.
  const tmp = `${idxFile}.tmp`;
  writeFileSync(tmp, String(n));
  renameSync(tmp, idxFile);
}
createServer((req, res) => {
  let body = '';
  req.on('data', (c) => {
    body += c;
  });
  req.on('end', () => {
    appendFileSync(logFile, `${body.replace(/\n/g, ' ')}\n`);
    if (!req.url.includes('chat/completions')) {
      res.writeHead(404);
      res.end();
      return;
    }
    const script = JSON.parse(readFileSync(scriptFile, 'utf8'));
    const i = leeIndice();
    escribeIndice(i + 1);
    const step = script[i] ?? { text: 'FIN_GUION' };
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const base = { id: `c${i + 1}`, object: 'chat.completion.chunk', created: 1, model: 'test' };
    const send = (o) => res.write(`data: ${JSON.stringify({ ...base, ...o })}\n\n`);
    if (step.tool) {
      send({
        choices: [
          {
            index: 0,
            delta: {
              role: 'assistant',
              tool_calls: [
                {
                  index: 0,
                  id: `call${i + 1}`,
                  type: 'function',
                  function: { name: step.tool, arguments: JSON.stringify(step.args ?? {}) },
                },
              ],
            },
            finish_reason: null,
          },
        ],
      });
      send({ choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] });
    } else {
      send({
        choices: [
          { index: 0, delta: { role: 'assistant', content: step.text }, finish_reason: null },
        ],
      });
      send({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] });
    }
    send({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } });
    res.write('data: [DONE]\n\n');
    res.end();
  });
}).listen(Number(port), '127.0.0.1', () => process.stderr.write(`[fakellm] ${port}\n`));
