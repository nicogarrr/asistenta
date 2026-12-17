/**
 * node --import tsx qa/bench-voz-inicio.ts [resultado-base.json]
 * Ejecutar el mismo archivo en ambos árboles. En el primero redirigir stdout al
 * JSON de referencia. eSpeak NG 1.52.0, voz es. Sin grabar ni reproducir audio.
 * Mide qué PCM de las frases generadas alcanza el transcriptor del PC, no WER.
 * La salida solo contiene cifras y la huella de las entradas, nunca audio.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resampleLinear, wavToPcm } from '../src/voice/audio.js';
import { ConversationSession, SAMPLE_RATE } from '../src/voice/conversation.js';

const version = execFileSync('espeak-ng', ['--version'], { encoding: 'utf8' })
  .split(/\s+Data at:/)[0]
  ?.trim();
if (!version?.endsWith(' 1.52.0')) throw new Error('Requiere espeak-ng 1.52.0');
const corpus = createHash('sha256');
const porMs = SAMPLE_RATE / 1000;
function generar(texto: string, ritmo: number) {
  const wav = execFileSync('espeak-ng', ['-v', 'es', '-s', String(ritmo), '--stdout', texto], {
    timeout: 5000,
  });
  if (wav.length <= 44 || wav.toString('ascii', 36, 40) !== 'data')
    throw new Error('WAV inesperado');
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.writeUInt32LE(wav.length - 44, 40);
  const raw = wavToPcm(wav);
  const s = resampleLinear(raw.samples, raw.sampleRate, SAMPLE_RATE);
  let a = 0,
    b = s.length;
  while (a < b && Math.abs(s[a] ?? 0) < 0.003) a++;
  while (b > a && Math.abs(s[b - 1] ?? 0) < 0.003) b--;
  if (b <= a) throw new Error('Sin voz de referencia');
  return s.slice(a, b);
}
interface Fila {
  muestras: number;
  completa: boolean;
  finMs: number | null;
}
async function medir(voz: Float32Array, bloqueMs: number, desfaseMs: number): Promise<Fila> {
  const paso = bloqueMs * porMs,
    inicio = (300 + desfaseMs) * porMs;
  const pista = new Float32Array(inicio + voz.length + 2 * SAMPLE_RATE);
  pista.set(voz, inicio);
  corpus
    .update(JSON.stringify([bloqueMs, desfaseMs, voz.length]))
    .update(Buffer.from(voz.buffer, voz.byteOffset, voz.byteLength));
  const r: Fila = { muestras: 0, completa: false, finMs: null };
  let hasta = 0;
  const s = new ConversationSession({
    transcriber: async (pcm) => {
      r.muestras = pcm.length;
      const offset = inicio - (hasta - pcm.length);
      r.completa =
        offset >= 0 &&
        offset + voz.length <= pcm.length &&
        voz.every((v, n) => v === pcm[offset + n]);
      r.finMs = (hasta - inicio - voz.length) / porMs;
      return '';
    },
    onUtterance: async () => {
      throw new Error('No debe ejecutar acciones');
    },
    onClose: () => {},
  });
  for (let i = 0; i < pista.length && !r.muestras; i += paso) {
    hasta = Math.min(i + paso, pista.length);
    s.feed(pista.subarray(i, hasta));
  }
  await new Promise<void>((ok) => setImmediate(ok));
  s.close('apagado');
  return r;
}
async function serie(
  textos: string[],
  ritmos: number[],
  ganancias: number[],
  bloques: number[],
  desfases: number[],
) {
  const filas: Fila[] = [];
  for (const texto of textos)
    for (const ritmo of ritmos) {
      const pcm = generar(texto, ritmo);
      for (const g of ganancias) {
        const voz = Float32Array.from(pcm, (x) => Math.min(1, Math.max(-1, x * g)));
        for (const b of bloques) for (const d of desfases) filas.push(await medir(voz, b, d));
      }
    }
  return filas;
}
const inicial = await serie(
  ['Baja una pantalla en el iPhone', 'Desliza la pantalla hacia abajo en el iPhone'],
  [145, 180, 215],
  [0.75, 1, 1.3],
  [50, 100],
  [0, 25],
);
const control = await serie(
  [
    'Abre el mapa sin iniciar una ruta',
    'Consulta las tareas de mañana',
    'Qué tengo pendiente en mi agenda',
    'Lee el último aviso y no lo borres',
    'Para, espera y no toques nada',
    'Dime si hay reuniones esta tarde',
  ],
  [140, 190],
  [0.8, 1.15],
  [20, 40, 80, 120],
  [0, 10, 20, 35],
);
const huella = corpus.digest('hex');
// Una instalación con otros datos de voz puede producir otra señal aun con el mismo binario.
if (huella !== '33c1e0c31e880055007daba1a77ee446cae9a0668bdd29db582d94c5fbd63410')
  console.warn(
    'Otra huella de eSpeak NG: comparar solo contra una base generada en el mismo entorno.',
  );
function resumen(filas: Fila[], base?: Fila[]) {
  const n = filas.length;
  const capturadas = filas.filter((f) => f.muestras > 0).length;
  const completas = filas.filter((f) => f.completa).length;
  if (!base) return { n, capturadas, completas };
  if (base.length !== n) throw new Error('Serie incompatible');
  const extra = filas
    .map((f, i) => (f.muestras - (base[i]?.muestras ?? NaN)) / porMs)
    .sort((a, b) => a - b);
  if (!extra.every(Number.isFinite)) throw new Error('Medidas de referencia inválidas');
  const nuevosCortes = filas.filter((f, i) => !f.completa && base[i]?.completa).length;
  const finDistinto = filas.filter((f, i) => f.finMs !== base[i]?.finMs).length;
  if (nuevosCortes || finDistinto) process.exitCode = 1;
  const entregadas = filas
    .flatMap((f, i) => (f.muestras > 0 ? [(f.muestras - (base[i]?.muestras ?? NaN)) / porMs] : []))
    .sort((a, b) => a - b);
  return {
    n,
    capturadas,
    completas,
    nuevosCortes,
    finDistinto,
    // Por todas las entradas (incluye no disparos) y por llamadas efectivas al STT.
    pcmAdicionalTranscritasMs: {
      n: entregadas.length,
      ampliadas: entregadas.filter((x) => x > 0).length,
      p50: entregadas[Math.ceil(0.5 * entregadas.length) - 1] ?? null,
      p95: entregadas[Math.ceil(0.95 * entregadas.length) - 1] ?? null,
    },
    pcmAdicionalMs: {
      p50: extra[Math.ceil(0.5 * n) - 1],
      p95: extra[Math.ceil(0.95 * n) - 1],
      max: extra.at(-1),
    },
  };
}
const base = process.argv[2]
  ? (JSON.parse(readFileSync(process.argv[2], 'utf8')) as {
      huella: string;
      inicial: Fila[];
      control: Fila[];
    })
  : null;
if (base && base.huella !== huella) throw new Error('Corpus de referencia diferente');
console.log(
  JSON.stringify({
    version,
    huella,
    resumen: { inicial: resumen(inicial, base?.inicial), control: resumen(control, base?.control) },
    inicial,
    control,
  }),
);
