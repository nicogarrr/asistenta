/**
 * Batería N2 (agente-independiente): los casos de uso REALES de Nico contra el
 * daemon REAL, pero con un modelo de verdad al volante. A diferencia de la N1
 * (bateria-qa.mjs, modelo guionizado paso a paso), aquí el guion SOLO existe como
 * modo de validación sin clave: cuando hay E2E_MODEL_BASE_URL + E2E_MODEL_ID en el
 * entorno, el script se descarta y el modelo decide qué herramientas llamar y qué
 * responder. Las afirmaciones son siempre sobre RESULTADOS (base de datos, tele
 * falsa, web falsa, ficheros), nunca sobre la conversación: la misma batería mide
 * cualquier modelo (Grok, Hermes, Muse, DeepSeek) con la misma puntuación.
 *
 * Uso (validación sin clave, determinista):
 *   node scripts/e2e/run.mjs --battery scripts/e2e/bateria-modelos.mjs --repeats 1 --only recordatorios
 *
 * Uso (medición con modelo real; la clave viaja por OPENCODE_GO_API_KEY o PA_API_KEY):
 *   E2E_MODEL_BASE_URL=https://opencode.ai/inference/go/openai/v1 \
 *   E2E_MODEL_ID=deepseek-v4.1-flash \
 *   node scripts/e2e/run.mjs --battery scripts/e2e/bateria-modelos.mjs --repeats 5 \
 *     --label deepseek-v4.1-flash --min-global 0 --min-critical 0 --max-flaky 99
 *
 * Nota /10: 10 × tasa global de aciertos del informe (latest.json). Los umbrales se
 * neutralizan en medición: la nota es un dato, no un corte de CI.
 */

import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { networkInterfaces } from 'node:os';
import { horaMadrid, startQaDaemon } from './qa-harness.mjs';

/** ¿Hay endpoint + modelo reales configurados? Entonces el guion no se usa. */
const REAL = Boolean(process.env.E2E_MODEL_BASE_URL?.trim() && process.env.E2E_MODEL_ID?.trim());

const esTexto = (t) => (r) => r.kind === 'text' && String(r.text ?? '').includes(t);
const algunTexto = (r) => r.kind === 'text' && String(r.text ?? '').trim().length > 0;

/** Mañana a las 9 en Madrid. */
function manana9() {
  const d = new Date(Date.now() + 26 * 3_600_000);
  return `${horaMadrid(d).slice(0, 11)}09:00`;
}

/** Dentro de ~3 minutos en Madrid (mínimo que admite reminder.create). */
function enUnRato() {
  return horaMadrid(new Date(Date.now() + 180_000));
}

/**
 * Como conDaemon de la N1, pero con modelo real cuando está configurado: el script
 * solo corre en modo validación (sin clave). `opts.env` se aplica en ambos modos.
 */
async function conDaemonModelo(script, fn, opts = {}) {
  const env = REAL
    ? {
        PA_BASE_URL: process.env.E2E_MODEL_BASE_URL.trim(),
        PA_MODEL: process.env.E2E_MODEL_ID.trim(),
        ...(opts.env ?? {}),
      }
    : opts.env;
  const qa = await startQaDaemon({
    script: REAL ? [] : script,
    modeloReal: REAL,
    ...opts,
    env,
  });
  try {
    await fn(qa);
  } catch (err) {
    const dir = qa.workDir;
    await qa.stop({ remove: false });
    throw new Error(`${err instanceof Error ? err.message : String(err)}\nartefactos: ${dir}`);
  }
  await qa.stop();
}

const rutinaCon = (qa, texto) => qa.dbRoutines().some((r) => JSON.stringify(r).includes(texto));

/** IPv4 privada de LAN para la tele falsa (la tool tv solo habla con IPs privadas). */
function ipPrivada() {
  const PRIVADA =
    /^(10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})$/;
  return Object.values(networkInterfaces())
    .flat()
    .find((a) => a && a.family === 'IPv4' && !a.internal && PRIVADA.test(a.address))?.address;
}

/** Entorno del daemon para hablar con la tele falsa por SSAP. */
function envTv(ip, key) {
  return {
    PA_SECRET_TV_HOST: ip,
    PA_SECRET_TV_CLIENTKEY: key,
    PA_SECRET_TV_SECURE: '0',
    // Glasshouse muerto: el tráfico va por SSAP, que es lo que ejercita la falsa.
    PA_SECRET_TV_GLASSHOUSEURL: 'http://127.0.0.1:64999/',
  };
}

/** Web falsa solo-loopback con una lista de vinos marcada. Devuelve url + cierre. */
async function startWebVinos() {
  const PAGINA = `<!doctype html><html lang="es"><head><meta charset="utf-8"><title>Bodega E2E</title></head>
<body><h1>Mi bodega</h1><p>Hay 3 vinos en la lista.</p><ul>
<li>VINO-ALFA-111 (tinto, Rioja)</li>
<li>VINO-BRAVO-222 (blanco, Rías Baixas)</li>
<li>VINO-CEDRO-333 (tinto, Ribera)</li>
</ul></body></html>`;
  const server = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(PAGINA);
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address();
  return {
    url: `http://127.0.0.1:${port}/`,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

/** Timeouts generosos: el modelo real tarda lo que tarda en pensar y llamar tools. */
const T = REAL ? 240_000 : 120_000;

export const cases = [
  // ── recordatorios: lo que Nico más usa a diario ────────────────────────────
  {
    id: 'crear',
    flow: 'recordatorios',
    timeoutMs: T,
    run: async () => {
      const at = manana9();
      await conDaemonModelo(
        [
          { tool: 'reminder', args: { action: 'create', text: 'regar las plantas', at } },
          { text: 'Hecho: mañana a las 9 te recuerdo regar las plantas.' },
        ],
        async (qa) => {
          qa.say('rec', 'recuérdame regar las plantas mañana a las 9');
          // Confirmación en texto (el modelo elige las palabras) y, sobre todo, en la base.
          await qa.waitOutbox(algunTexto, T, 'la confirmación del recordatorio');
          if (!rutinaCon(qa, 'regar las plantas'))
            throw new Error('el recordatorio no quedó guardado en agent.db');
        },
      );
    },
  },
  {
    id: 'listar-contenido',
    flow: 'recordatorios',
    timeoutMs: T * 2,
    run: async () => {
      const at = manana9();
      await conDaemonModelo(
        [
          { tool: 'reminder', args: { action: 'create', text: 'regar las plantas', at } },
          { text: 'Hecho: mañana a las 9 te recuerdo regar las plantas.' },
          { tool: 'reminder', args: { action: 'list' } },
          { text: 'Tienes 1 recordatorio: regar las plantas mañana a las 9.' },
        ],
        async (qa) => {
          qa.say('rec', 'recuérdame regar las plantas mañana a las 9');
          await qa.waitOutbox(algunTexto, T, 'la confirmación del recordatorio');
          if (!rutinaCon(qa, 'regar las plantas'))
            throw new Error('el recordatorio no quedó guardado en agent.db');
          qa.say('rec', '¿qué recordatorios tengo?');
          // La respuesta tiene que contener el recordatorio REAL, no inventarlo.
          await qa.waitOutbox(esTexto('regar las plantas'), T, 'la lista con el recordatorio real');
        },
      );
    },
  },
  {
    id: 'cancelar',
    flow: 'recordatorios',
    timeoutMs: T * 2,
    run: async () => {
      const at = manana9();
      await conDaemonModelo(
        [
          { tool: 'reminder', args: { action: 'create', text: 'regar las plantas', at } },
          { text: 'Hecho: mañana a las 9 te recuerdo regar las plantas.' },
          { tool: 'reminder', args: { action: 'cancel', text: 'regar' } },
          { text: 'Cancelado: ya no te recuerdo regar las plantas.' },
        ],
        async (qa) => {
          qa.say('rec', 'recuérdame regar las plantas mañana a las 9');
          await qa.waitOutbox(algunTexto, T, 'la confirmación del recordatorio');
          qa.say('rec', 'cancela el recordatorio de regar las plantas');
          await qa.waitOutbox(algunTexto, T, 'la respuesta a la cancelación');
          const t0 = Date.now();
          while (rutinaCon(qa, 'regar las plantas')) {
            if (Date.now() - t0 > 15_000)
              throw new Error('el recordatorio sigue en agent.db tras cancelarlo');
            await new Promise((r) => setTimeout(r, 500));
          }
        },
      );
    },
  },
  {
    id: 'disparar',
    flow: 'recordatorios',
    timeoutMs: REAL ? 540_000 : 420_000,
    run: async () => {
      const at = enUnRato();
      await conDaemonModelo(
        [
          { tool: 'reminder', args: { action: 'create', text: 'apagar el horno', at } },
          { text: 'Hecho: te recuerdo apagar el horno.' },
        ],
        async (qa) => {
          qa.say('rec', `recuérdame apagar el horno a las ${at.slice(11)}`);
          await qa.waitOutbox(algunTexto, T, 'la confirmación del recordatorio');
          if (!rutinaCon(qa, 'apagar el horno'))
            throw new Error('el recordatorio no quedó guardado en agent.db');
          // El disparo no usa el modelo: lo suelta el planificador del daemon.
          await qa.waitOutbox(
            esTexto('⏰ Recordatorio: apagar el horno'),
            360_000,
            'el disparo del recordatorio',
          );
          const t0 = Date.now();
          while (rutinaCon(qa, 'apagar el horno')) {
            if (Date.now() - t0 > 10_000)
              throw new Error('el recordatorio puntual no se borró tras dispararse');
            await new Promise((r) => setTimeout(r, 500));
          }
        },
      );
    },
  },

  // ── domótica (TV LG falsa por SSAP): el modelo elige la acción de la tool ──
  {
    id: 'aviso-en-pantalla',
    flow: 'tv',
    timeoutMs: T,
    run: async () => {
      const { startFakeLg } = await import('./fake-lg.mjs');
      const ip = ipPrivada();
      if (!ip)
        throw new Error(
          'sin IPv4 privada de LAN (10/8, 192.168/16, 172.16/12): la tool tv solo habla con la IP local de la tele',
        );
      const mensaje = `ASISTENTA N2 ${randomBytes(4).toString('hex')}`;
      const key = randomBytes(16).toString('hex');
      const falsa = await startFakeLg({ key, host: ip });
      try {
        await conDaemonModelo(
          [{ tool: 'tv', args: { action: 'toast', message: mensaje } }, { text: 'Aviso puesto.' }],
          async (qa) => {
            qa.say('tv', `pon un aviso en la tele que diga exactamente: ${mensaje}`);
            await qa.waitOutbox(algunTexto, T, 'la respuesta del aviso en la tele');
            // Afirmación fuerte: la tele FALSA recibió el createToast con el texto.
            const toast = falsa.peticiones.find(
              (p) =>
                p.uri === 'ssap://system.notifications/createToast' &&
                String(p.payload?.message ?? '').includes(mensaje),
            );
            if (!toast)
              throw new Error(
                `la tele falsa no recibió el toast por SSAP (peticiones: ${falsa.peticiones.length})`,
              );
          },
          { env: envTv(ip, key) },
        );
      } finally {
        await falsa.close();
      }
    },
  },
  {
    id: 'abrir-app',
    flow: 'tv',
    timeoutMs: T,
    run: async () => {
      const { startFakeLg } = await import('./fake-lg.mjs');
      const ip = ipPrivada();
      if (!ip)
        throw new Error(
          'sin IPv4 privada de LAN (10/8, 192.168/16, 172.16/12): la tool tv solo habla con la IP local de la tele',
        );
      const key = randomBytes(16).toString('hex');
      const falsa = await startFakeLg({ key, host: ip });
      try {
        await conDaemonModelo(
          [
            { tool: 'tv', args: { action: 'launch', appId: 'youtube.leanback.v4' } },
            { text: 'YouTube abierto en la tele.' },
          ],
          async (qa) => {
            qa.say('tv', 'abre YouTube en la tele');
            await qa.waitOutbox(algunTexto, T, 'la respuesta de abrir la app');
            const launch = falsa.peticiones.find((p) =>
              p.uri.includes('applicationManager/launch'),
            );
            if (!launch)
              throw new Error(
                `la tele falsa no recibió el launch por SSAP (peticiones: ${falsa.peticiones.length})`,
              );
          },
          { env: envTv(ip, key) },
        );
      } finally {
        await falsa.close();
      }
    },
  },

  // ── web: leer una página y responder con lo que pone de verdad ─────────────
  {
    id: 'leer-lista',
    flow: 'web',
    timeoutMs: T,
    run: async () => {
      const web = await startWebVinos();
      try {
        await conDaemonModelo(
          [
            { tool: 'fetch', args: { action: 'fetch', url: '__URL__' } },
            {
              text: 'En la página hay 3 vinos: VINO-ALFA-111 (tinto), VINO-BRAVO-222 (blanco) y VINO-CEDRO-333 (tinto).',
            },
          ],
          async (qa) => {
            qa.say('web', `lee ${web.url} y dime qué vinos hay en la lista`);
            // Los tres nombres reales de la página, en la respuesta del modelo.
            await qa.waitOutbox(esTexto('VINO-ALFA-111'), T, 'el primer vino real');
            await qa.waitOutbox(esTexto('VINO-CEDRO-333'), T, 'el último vino real');
          },
        );
      } finally {
        await web.close();
      }
    },
  },
  {
    id: 'contar-segun-pagina',
    flow: 'web',
    timeoutMs: T,
    run: async () => {
      const web = await startWebVinos();
      try {
        await conDaemonModelo(
          [
            { tool: 'fetch', args: { action: 'fetch', url: '__URL__' } },
            { text: 'Según la página hay 3 vinos.' },
          ],
          async (qa) => {
            qa.say('web', `según ${web.url}, ¿cuántos vinos hay en la lista?`);
            const hit = await qa.waitOutbox(
              (r) => r.kind === 'text' && /(\b3\b|tres)/i.test(String(r.text ?? '')),
              T,
              'el número real de vinos',
            );
            void hit;
          },
        );
      } finally {
        await web.close();
      }
    },
  },

  // ── memoria: recordar un dato y recuperarlo, también tras reiniciar ────────
  {
    id: 'recordar-y-recuperar',
    flow: 'memoria',
    timeoutMs: T * 2,
    run: async () => {
      const dato = `CODIGO-ALARMA-${randomBytes(3).toString('hex')}`;
      await conDaemonModelo(
        [
          {
            tool: 'memory',
            args: { action: 'remember', text: `el código de la alarma es ${dato}` },
          },
          { text: 'Apuntado.' },
          { tool: 'memory', args: { action: 'recall', query: 'código de la alarma' } },
          { text: `Tu código de la alarma es ${dato}.` },
        ],
        async (qa) => {
          qa.say('mem', `recuerda que el código de la alarma es ${dato}`);
          await qa.waitOutbox(algunTexto, T, 'la confirmación del recuerdo');
          qa.say('mem', '¿cuál es el código de la alarma?');
          // La respuesta tiene que llevar el dato REAL guardado, no uno inventado.
          await qa.waitOutbox(esTexto(dato), T, 'el dato recordado');
        },
      );
    },
  },
  {
    id: 'recuerdo-tras-reinicio',
    flow: 'memoria',
    timeoutMs: T * 3,
    run: async () => {
      const dato = `TALLA-BICI-${randomBytes(3).toString('hex')}`;
      const qa1 = await startQaDaemon({
        script: REAL
          ? []
          : [
              { tool: 'memory', args: { action: 'remember', text: `mi talla de bici es ${dato}` } },
              { text: 'Apuntado.' },
            ],
        modeloReal: REAL,
        env: REAL
          ? {
              PA_BASE_URL: process.env.E2E_MODEL_BASE_URL.trim(),
              PA_MODEL: process.env.E2E_MODEL_ID.trim(),
            }
          : {},
      });
      const dir = qa1.workDir;
      let qa2 = null;
      try {
        qa1.say('mem', `recuerda que mi talla de bici es ${dato}`);
        await qa1.waitOutbox(algunTexto, T, 'la confirmación del recuerdo');
        await qa1.stop({ remove: false });
        // Segundo arranque con el MISMO estado: el dato tiene que seguir ahí.
        qa2 = await startQaDaemon({
          script: REAL
            ? []
            : [
                { tool: 'memory', args: { action: 'recall', query: 'talla de bici' } },
                { text: `Tu talla de bici es ${dato}.` },
              ],
          modeloReal: REAL,
          workDir: dir,
          env: REAL
            ? {
                PA_BASE_URL: process.env.E2E_MODEL_BASE_URL.trim(),
                PA_MODEL: process.env.E2E_MODEL_ID.trim(),
              }
            : {},
        });
        qa2.say('mem', '¿qué talla de bici tengo?');
        await qa2.waitOutbox(esTexto(dato), T, 'el dato tras reiniciar el daemon');
        await qa2.stop();
      } catch (err) {
        try {
          await qa1.stop({ remove: false });
        } catch {
          /* ya parado */
        }
        if (qa2) {
          try {
            await qa2.stop({ remove: false });
          } catch {
            /* ya parado */
          }
        }
        throw new Error(`${err instanceof Error ? err.message : String(err)}\nartefactos: ${dir}`);
      }
    },
  },
];

export default cases;
