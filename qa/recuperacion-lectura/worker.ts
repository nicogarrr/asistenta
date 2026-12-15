import { appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { normalizeContext } from '@earendil-works/pi-ai';
import { createFauxCore, fauxAssistantMessage } from '@earendil-works/pi-ai/providers/faux';
import { openSqlite } from '../../src/sqlite.js';
import { runPilot } from './pilot.js';

const [dir, mode, stopAt] = process.argv.slice(2);
if (!dir || (mode !== 'start' && mode !== 'resume')) throw new Error('QA pilot worker arguments');
if (readFileSync(join(dir, '.qa-recuperacion-lectura'), 'utf8') !== 'synthetic-only\n') {
  throw new Error('Expected an isolated QA directory');
}
if (stopAt && !process.send) throw new Error('QA cut points require an IPC parent');
const trace = (event: string) =>
  appendFileSync(join(dir, 'trace.jsonl'), `${JSON.stringify(event)}\n`);
const db = openSqlite(join(dir, 'checkpoint.sqlite'), { wal: true });
try {
  const result = await runPilot(db, mode, {
    readNote: (note) => {
      const text = readFileSync(
        new URL(note === 'a' ? './nota-a.txt' : './nota-b.txt', import.meta.url),
        'utf8',
      );
      trace(`read-${note}`);
      return text.trim().split(/\s+/).filter(Boolean).length;
    },
    scriptedAnswer: async (a, b) => {
      const faux = createFauxCore({
        provider: 'local-recovery-test',
        models: [{ id: 'scripted-count' }],
      });
      const input = JSON.stringify({ a, b });
      faux.setResponses([
        (context) => {
          const message = context.messages.at(-1);
          if (message?.role !== 'user' || message.content !== input) {
            throw new Error('Unexpected model fixture input');
          }
          trace('scripted-provider');
          return fauxAssistantMessage(`Nota A: ${a}; nota B: ${b}; total: ${a + b}.`);
        },
      ]);
      const model = faux.getModel();
      const reply = await faux
        .streamSimple(
          model,
          normalizeContext({
            messages: [{ role: 'user', content: input, timestamp: Date.now() }],
          }),
        )
        .result();
      if (reply.stopReason !== 'stop') throw new Error('Scripted provider did not complete');
      return reply.content.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('');
    },
    boundary: async (point) => {
      if (point !== stopAt) return;
      process.send?.({ point });
      await new Promise<void>(() => {
        setInterval(() => {}, 1_000);
      }); // parent kills this fixture at the durable boundary
    },
  });
  console.log(JSON.stringify(result));
} finally {
  db.close();
}
