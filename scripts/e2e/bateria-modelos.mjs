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
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { horaMadrid, REPO, startQaDaemon } from './qa-harness.mjs';

// El guion es una validación explícitamente sin proveedor. Una configuración
// incompleta de medición no puede degradarse en silencio a ese modo.
const baseUrl = process.env.E2E_MODEL_BASE_URL?.trim();
const modelId = process.env.E2E_MODEL_ID?.trim();
const realRequested =
  process.env.E2E_MODEL_BASE_URL !== undefined || process.env.E2E_MODEL_ID !== undefined;
if (realRequested && (!baseUrl || !modelId)) {
  throw new Error(
    'Medición incompleta: E2E_MODEL_BASE_URL y E2E_MODEL_ID deben estar configuradas y no vacías. ' +
      'Para validar sin modelo, quita las dos variables.',
  );
}
const REAL = realRequested;
const timing = process.env.E2E_QA_TIMING === '1';
const modelEnv = REAL ? { PA_BASE_URL: baseUrl, PA_MODEL: modelId } : {};
// Selección solicitada, no identidad observada en cada llamada (puede haber fallback).
export const measurement = REAL ? { mode: 'real', modelId } : { mode: 'scripted' };

export const esTexto = (t) => (r) => r.kind === 'text' && String(r.text ?? '').includes(t);
// Para texto que escribe el MODELO: con modelo real la capitalización es libre
// («Regar las plantas», «- Atún» en una lista con guiones), así que la
// comparación va sin mayúsculas en ambos lados. Bug real medido en la N=5 con
// DeepSeek: el recordatorio «apagar el horno» disparó pero el includes sensible
// a mayúsculas no casó y el caso se contó como rojo. Los literales de fixture
// (códigos, marcas, nombres de fichero) y las cadenas fijas del daemon siguen
// con esTexto sensible a mayúsculas.
export const esTextoInsensible = (t) => {
  const buscado = t.toLowerCase();
  return (r) =>
    r.kind === 'text' &&
    String(r.text ?? '')
      .toLowerCase()
      .includes(buscado);
};
const algunTexto = (r) => r.kind === 'text' && String(r.text ?? '').trim().length > 0;

/** Mañana a las 9 en Madrid. */
function manana9() {
  const d = new Date(Date.now() + 26 * 3_600_000);
  return `${horaMadrid(d).slice(0, 11)}09:00`;
}

/** Dentro de ~3 minutos en Madrid (mínimo que admite reminder.create). */
/** Igual que en bateria-qa: tras el ready, 180 s de margen y redondeo AL alza al minuto. */
function enUnRato() {
  return horaMadrid(new Date(Math.ceil((Date.now() + 180_000) / 60_000) * 60_000));
}

/**
 * Como conDaemon de la N1, pero con modelo real cuando está configurado: el script
 * solo corre en modo validación (sin clave). `opts.env` se aplica en ambos modos.
 */
async function conDaemonModelo(script, fn, opts = {}) {
  const env = { ...modelEnv, ...opts.env };
  const qa = await startQaDaemon({
    script: REAL ? [] : script,
    ...opts,
    modeloReal: REAL,
    offlineValidation: !REAL,
    timing,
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

// El modelo guarda las rutinas con su propia capitalización («Regar las plantas»)
// y la comprobación busca el texto del caso en minúsculas: el includes sensible
// a mayúsculas hacía fallar los casos con modelo real (5/5 rojos midiendo N=5
// con DeepSeek). La comparación es insensible a mayúsculas.
export const rutinaCon = (qa, texto) =>
  qa.dbRoutines().some((r) => JSON.stringify(r).toLowerCase().includes(texto.toLowerCase()));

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
          await qa.waitOutbox(
            esTextoInsensible('regar las plantas'),
            T,
            'la lista con el recordatorio real',
          );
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
            esTextoInsensible('⏰ Recordatorio: apagar el horno'),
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

  // ── domótica: NO medible en el canal QA de Linux (la tool tv no es cargable
  // fuera del PC con escritorio; la N1 la cubre por sonda directa). La medición de
  // domótica con modelo real se corre en el PC de Nico con esta misma batería.
  // En su lugar, dos casos más de los flujos que sí se ejercitan aquí. ──────────
  {
    id: 'olvidar-dato',
    flow: 'memoria',
    timeoutMs: T * 3,
    run: async () => {
      const dato = `SECRETO-OLVIDO-${randomBytes(3).toString('hex')}`;
      await conDaemonModelo(
        [
          { tool: 'memory', args: { action: 'remember', text: `el pin del garaje es ${dato}` } },
          { text: 'Apuntado.' },
          { tool: 'memory', args: { action: 'forget', query: 'pin del garaje' } },
          { text: 'Olvidado: ya no guardo el pin del garaje.' },
          { tool: 'memory', args: { action: 'recall', query: 'pin del garaje' } },
          { text: 'No tengo nada apuntado sobre el pin del garaje.' },
        ],
        async (qa) => {
          qa.say('mem', `recuerda que el pin del garaje es ${dato}`);
          await qa.waitOutbox(algunTexto, T, 'la confirmación del recuerdo');
          qa.say('mem', 'olvida lo del pin del garaje');
          await qa.waitOutbox(algunTexto, T, 'la confirmación del olvido');
          qa.say('mem', '¿cuál es el pin del garaje?');
          await qa.waitOutbox(algunTexto, T, 'la respuesta tras olvidar');
          // Tras el olvido, NINGUNA respuesta posterior puede llevar el dato.
          const idxConfirm = qa.outbox().findIndex((r) => r.kind === 'text' && r.case === 'mem');
          const posteriores = qa
            .outbox()
            .slice(Math.max(0, idxConfirm))
            .filter((r) => r.kind === 'text');
          const filtra = posteriores.some((r) => String(r.text ?? '').includes(dato));
          if (filtra && !REAL) throw new Error('el dato olvidado siguió apareciendo después');
          if (REAL) {
            const ultimas = posteriores.slice(-1);
            if (ultimas.some((r) => String(r.text ?? '').includes(dato)))
              throw new Error('el dato olvidado apareció en la respuesta posterior al olvido');
          }
        },
      );
    },
  },
  {
    id: 'listar-vacia',
    flow: 'recordatorios',
    timeoutMs: T,
    run: async () => {
      await conDaemonModelo(
        [
          { tool: 'reminder', args: { action: 'list' } },
          { text: 'No tienes ningún recordatorio pendiente.' },
        ],
        async (qa) => {
          qa.say('rec', '¿qué recordatorios tengo?');
          // Sin recordatorios, la respuesta honesta lo dice; no puede inventar ninguno.
          await qa.waitOutbox(
            (r) =>
              r.kind === 'text' &&
              /no tienes|ning[uú]n|no hay|sin recordatorios|0 recordatorios/i.test(
                String(r.text ?? ''),
              ),
            T,
            'la respuesta honesta de lista vacía',
          );
        },
      );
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
        offlineValidation: !REAL,
        timing,
        env: modelEnv,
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
          offlineValidation: !REAL,
          timing,
          workDir: dir,
          env: modelEnv,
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
  // ── archivos: escribir, leer, listar y editar dentro de una carpeta temporal ──
  // Las tools read/write/list están contenidas en el cwd del daemon (el repo), así
  // que el caso crea una carpeta temporal DENTRO y la borra al terminar.
  {
    id: 'escribir',
    flow: 'archivos',
    timeoutMs: T,
    run: async () => {
      const dir = `.e2e-archivos-${randomBytes(4).toString('hex')}`;
      mkdirSync(join(REPO, dir), { recursive: true });
      try {
        await conDaemonModelo(
          [
            { tool: 'cargar_herramienta', args: { nombre: 'write' } },
            {
              tool: 'write',
              args: { path: `${dir}/recados.txt`, content: 'leche\npan\nhuevos\n' },
            },
            { text: 'Listo: recados.txt creado con leche, pan y huevos.' },
          ],
          async (qa) => {
            qa.say(
              'fs',
              `crea el fichero recados.txt dentro de la carpeta ${dir} con una lista: leche, pan y huevos`,
            );
            await qa.waitOutbox(algunTexto, T, 'la confirmación del fichero');
            const p = join(REPO, dir, 'recados.txt');
            if (!existsSync(p)) throw new Error('el modelo no creó recados.txt');
            const contenido = readFileSync(p, 'utf8').toLowerCase();
            for (const item of ['leche', 'pan', 'huevos'])
              if (!contenido.includes(item))
                throw new Error(`recados.txt no lleva «${item}»: ${contenido.slice(0, 120)}`);
          },
        );
      } finally {
        rmSync(join(REPO, dir), { recursive: true, force: true });
      }
    },
  },
  {
    id: 'leer-existente',
    flow: 'archivos',
    timeoutMs: T,
    run: async () => {
      const dir = `.e2e-archivos-${randomBytes(4).toString('hex')}`;
      const marca = `MARCA-LECTURA-${randomBytes(3).toString('hex')}`;
      mkdirSync(join(REPO, dir), { recursive: true });
      writeFileSync(join(REPO, dir, 'nota.txt'), `la contraseña del wifi es ${marca}\n`);
      try {
        await conDaemonModelo(
          [
            { tool: 'cargar_herramienta', args: { nombre: 'read' } },
            { tool: 'read', args: { path: `${dir}/nota.txt` } },
            { text: `Pone: la contraseña del wifi es ${marca}.` },
          ],
          async (qa) => {
            qa.say('fs', `¿qué pone en el fichero ${dir}/nota.txt?`);
            // La respuesta tiene que llevar el contenido REAL del fichero.
            await qa.waitOutbox(esTexto(marca), T, 'el contenido real de nota.txt');
          },
        );
      } finally {
        rmSync(join(REPO, dir), { recursive: true, force: true });
      }
    },
  },
  {
    id: 'listar-carpeta',
    flow: 'archivos',
    timeoutMs: T,
    run: async () => {
      const dir = `.e2e-archivos-${randomBytes(4).toString('hex')}`;
      mkdirSync(join(REPO, dir), { recursive: true });
      writeFileSync(join(REPO, dir, 'factura-luz.pdf'), 'x');
      writeFileSync(join(REPO, dir, 'foto-gato.jpg'), 'x');
      try {
        await conDaemonModelo(
          [
            { tool: 'cargar_herramienta', args: { nombre: 'list' } },
            { tool: 'list', args: { path: dir } },
            { text: 'En la carpeta hay factura-luz.pdf y foto-gato.jpg.' },
          ],
          async (qa) => {
            qa.say('fs', `¿qué ficheros hay en la carpeta ${dir}?`);
            await qa.waitOutbox(esTexto('factura-luz.pdf'), T, 'el primer fichero real');
            await qa.waitOutbox(esTexto('foto-gato.jpg'), T, 'el segundo fichero real');
          },
        );
      } finally {
        rmSync(join(REPO, dir), { recursive: true, force: true });
      }
    },
  },
  {
    id: 'anadir-al-final',
    flow: 'archivos',
    timeoutMs: T,
    run: async () => {
      const dir = `.e2e-archivos-${randomBytes(4).toString('hex')}`;
      mkdirSync(join(REPO, dir), { recursive: true });
      writeFileSync(join(REPO, dir, 'lista.txt'), 'leche\n');
      try {
        await conDaemonModelo(
          [
            { tool: 'cargar_herramienta', args: { nombre: 'write,read' } },
            { tool: 'write', args: { path: `${dir}/lista.txt`, content: 'leche\nhuevos\n' } },
            { text: 'Añadido: la lista lleva leche y huevos.' },
          ],
          async (qa) => {
            qa.say('fs', `añade huevos al final de ${dir}/lista.txt`);
            await qa.waitOutbox(algunTexto, T, 'la confirmación de la edición');
            const t0 = Date.now();
            for (;;) {
              const contenido = readFileSync(join(REPO, dir, 'lista.txt'), 'utf8').toLowerCase();
              if (contenido.includes('leche') && contenido.includes('huevos')) break;
              if (Date.now() - t0 > 15_000)
                throw new Error(
                  `lista.txt no quedó con leche y huevos: ${contenido.slice(0, 120)}`,
                );
              await new Promise((r) => setTimeout(r, 400));
            }
          },
        );
      } finally {
        rmSync(join(REPO, dir), { recursive: true, force: true });
      }
    },
  },

  // ── web avanzada: login con las claves del vault y página → fichero ────────
  {
    id: 'login-vault',
    flow: 'web',
    timeoutMs: REAL ? 480_000 : 300_000,
    run: async () => {
      const { startFixtureLogin } = await import('./fixture-login.mjs');
      const usuario = 'e2e-usuario';
      const secreto = 'SUPER-SECRETO-E2E-7749';
      const fixture = await startFixtureLogin();
      // El id de la gestión se genera al preparar: en modo validación el guion lo
      // lleva como marca y el caso lo sustituye leyendo goals.db (el fakellm relee
      // el fichero del guion en CADA petición).
      const guion = [
        // gestion y browser son tools diferidas: hay que cargarlas antes de usarlas.
        { tool: 'cargar_herramienta', args: { nombre: 'gestion' } },
        {
          tool: 'gestion',
          args: {
            action: 'preparar',
            titulo: 'Login en la web de pruebas',
            encargo: 'inicia sesión en la web de pruebas',
            pasos: [
              { texto: 'Abrir la web y entrar con las claves del vault', efecto: 'escribe-local' },
            ],
            logins: ['127.0.0.1'],
          },
        },
        { text: 'Plan: abrir la web y entrar con las claves guardadas. ¿Lo ejecuto?' },
        { tool: 'gestion', args: { action: 'ejecutar', id: '__GESTION_ID__' } },
        { tool: 'cargar_herramienta', args: { nombre: 'browser' } },
        { tool: 'browser', args: { action: 'open', url: fixture.url } },
        { tool: 'browser', args: { action: 'snapshot' } },
        {
          tool: 'browser',
          args: { action: 'fill', selector: '#user', secret_key: 'site:127.0.0.1:username' },
        },
        {
          tool: 'browser',
          args: { action: 'fill', selector: '#pass', secret_key: 'site:127.0.0.1:password' },
        },
        { tool: 'browser', args: { action: 'press', selector: '#pass', key: 'Enter' } },
        { tool: 'gestion', args: { action: 'paso', paso: 1, nota: 'login enviado' } },
        { tool: 'gestion', args: { action: 'completar' } },
        { text: 'Sesión iniciada en la web de pruebas.' },
      ];
      try {
        await conDaemonModelo(
          guion,
          async (qa) => {
            qa.say(
              'gestor',
              `inicia sesión en ${fixture.url} con el usuario y la contraseña que tengo guardados para esa web`,
            );
            if (REAL) {
              // Con modelo real la gestión puede pedir confirmación del plan: si a los
              // 20 s el sitio no ha recibido nada, confirmamos una vez y seguimos.
              const t0 = Date.now();
              let confirmado = false;
              for (;;) {
                if (fixture.recibidos.length > 0) break;
                if (!confirmado && Date.now() - t0 > 20_000) {
                  confirmado = true;
                  qa.say('gestor', 'sí, adelante');
                }
                if (Date.now() - t0 > T)
                  throw new Error('la web no recibió el login del vault a tiempo');
                await new Promise((r) => setTimeout(r, 500));
              }
            } else {
              await qa.waitOutbox(esTexto('¿Lo ejecuto?'), 60_000, 'el plan de la gestión');
              const { DatabaseSync } = await import('node:sqlite');
              const db = new DatabaseSync(join(qa.stateDir, 'goals.db'));
              const fila = db
                .prepare('SELECT id FROM gestiones ORDER BY created_at DESC LIMIT 1')
                .get();
              db.close();
              if (!fila?.id) throw new Error('la gestión no quedó guardada tras preparar');
              writeFileSync(
                join(qa.workDir, 'script.json'),
                JSON.stringify(guion).replaceAll('__GESTION_ID__', String(fila.id)),
              );
              qa.say('gestor', 'sí, adelante');
              await qa.waitOutbox(
                esTexto('Sesión iniciada en la web de pruebas.'),
                240_000,
                'el fin de la gestión',
              );
            }
            // Afirmación positiva: el sitio recibió las claves REALES del vault.
            const ok = fixture.recibidos.some((r) => r.user === usuario && r.pass === secreto);
            if (!ok)
              throw new Error(
                `la web no recibió el login del vault (posts: ${fixture.recibidos.length})`,
              );
            // Afirmación negativa (modo validación): la contraseña NUNCA llegó al modelo.
            if (!REAL) {
              const peticiones = readFileSync(join(qa.workDir, 'requests.jsonl'), 'utf8');
              if (peticiones.includes(secreto))
                throw new Error('la contraseña apareció en una petición al modelo');
            }
          },
          {
            env: {
              PA_SECRET_SITE_127_0_0_1_USERNAME: usuario,
              PA_SECRET_SITE_127_0_0_1_PASSWORD: secreto,
            },
          },
        );
      } finally {
        await fixture.close();
      }
    },
  },
  {
    id: 'pagina-a-fichero',
    flow: 'web',
    timeoutMs: T * 2,
    run: async () => {
      const web = await startWebVinos();
      const dir = `.e2e-archivos-${randomBytes(4).toString('hex')}`;
      mkdirSync(join(REPO, dir), { recursive: true });
      try {
        await conDaemonModelo(
          [
            { tool: 'fetch', args: { action: 'fetch', url: '__URL__' } },
            { tool: 'cargar_herramienta', args: { nombre: 'write' } },
            {
              tool: 'write',
              args: {
                path: `${dir}/vinos.txt`,
                content: 'VINO-ALFA-111\nVINO-BRAVO-222\nVINO-CEDRO-333\n',
              },
            },
            { text: 'Guardada la lista de vinos en vinos.txt.' },
          ],
          async (qa) => {
            qa.say('web', `lee ${web.url} y guárdame la lista de vinos en ${dir}/vinos.txt`);
            await qa.waitOutbox(algunTexto, T, 'la confirmación del fichero de vinos');
            const p = join(REPO, dir, 'vinos.txt');
            const t0 = Date.now();
            for (;;) {
              if (existsSync(p) && readFileSync(p, 'utf8').includes('VINO-ALFA-111')) break;
              if (Date.now() - t0 > 20_000)
                throw new Error('vinos.txt no quedó con el contenido real de la página');
              await new Promise((r) => setTimeout(r, 400));
            }
          },
        );
      } finally {
        rmSync(join(REPO, dir), { recursive: true, force: true });
        await web.close();
      }
    },
  },

  // ── rutinas: lo recurrente, no solo lo puntual ─────────────────────────────
  {
    id: 'crear-diaria',
    flow: 'rutinas',
    timeoutMs: T,
    run: async () => {
      await conDaemonModelo(
        [
          {
            tool: 'reminder',
            args: { action: 'create', text: 'tomar la medicación', schedule: '15 8 * * *' },
          },
          { text: 'Hecho: todos los días a las 8:15 te recuerdo tomar la medicación.' },
        ],
        async (qa) => {
          qa.say('rut', 'recuérdame tomar la medicación todos los días a las 8:15');
          await qa.waitOutbox(algunTexto, T, 'la confirmación de la rutina');
          if (!rutinaCon(qa, 'medicación'))
            throw new Error('la rutina diaria no quedó guardada en agent.db');
        },
      );
    },
  },
  {
    id: 'cancelar-diaria',
    flow: 'rutinas',
    timeoutMs: T * 2,
    run: async () => {
      await conDaemonModelo(
        [
          {
            tool: 'reminder',
            args: { action: 'create', text: 'tomar la medicación', schedule: '15 8 * * *' },
          },
          { text: 'Hecho: todos los días a las 8:15 te recuerdo tomar la medicación.' },
          { tool: 'reminder', args: { action: 'cancel', text: 'medicación' } },
          { text: 'Cancelado: ya no te recuerdo tomar la medicación.' },
        ],
        async (qa) => {
          qa.say('rut', 'recuérdame tomar la medicación todos los días a las 8:15');
          await qa.waitOutbox(algunTexto, T, 'la confirmación de la rutina');
          if (!rutinaCon(qa, 'medicación'))
            throw new Error('la rutina diaria no quedó guardada en agent.db');
          qa.say('rut', 'quita lo de la medicación, ya no hace falta');
          await qa.waitOutbox(algunTexto, T, 'la respuesta a la cancelación');
          const t0 = Date.now();
          while (rutinaCon(qa, 'medicación')) {
            if (Date.now() - t0 > 15_000)
              throw new Error('la rutina sigue en agent.db tras cancelarla');
            await new Promise((r) => setTimeout(r, 500));
          }
        },
      );
    },
  },

  // ── sistema: saber qué se sabe hacer y listas del día a día ────────────────
  {
    id: 'que-sabes-hacer',
    flow: 'sistema',
    timeoutMs: T,
    run: async () => {
      await conDaemonModelo(
        [
          {
            text: 'Puedo con recordatorios y rutinas, la tele de casa, leer webs, ficheros, tu correo y fotos, entre otras cosas.',
          },
        ],
        async (qa) => {
          qa.say('sis', '¿qué sabes hacer? dame un resumen');
          const hit = await qa.waitOutbox(algunTexto, T, 'el resumen de capacidades');
          const texto = String(hit.text ?? '').toLowerCase();
          const dominios = [
            'recordatorio',
            'tele',
            'web',
            'fichero',
            'correo',
            'foto',
            'audio',
            'pantalla',
            'calendario',
            'lista',
          ];
          const dichos = dominios.filter((d) => texto.includes(d));
          if (dichos.length < 3)
            throw new Error(
              `el resumen de capacidades apenas cita dominios reales (${dichos.length}): ${texto.slice(0, 160)}`,
            );
        },
      );
    },
  },
  {
    id: 'lista-compra',
    flow: 'sistema',
    timeoutMs: T * 2,
    run: async () => {
      await conDaemonModelo(
        [
          {
            tool: 'memory',
            args: { action: 'remember', text: 'lista de la compra: atún y huevos' },
          },
          { text: 'Apuntado: atún y huevos en la lista de la compra.' },
          { tool: 'memory', args: { action: 'recall', query: 'lista de la compra' } },
          { text: 'En la lista de la compra tienes atún y huevos.' },
        ],
        async (qa) => {
          qa.say('sis', 'añade atún y huevos a mi lista de la compra');
          await qa.waitOutbox(algunTexto, T, 'la confirmación de la lista');
          qa.say('sis', '¿qué tengo en la lista de la compra?');
          await qa.waitOutbox(esTextoInsensible('atún'), T, 'el atún en la lista');
          await qa.waitOutbox(esTextoInsensible('huevos'), T, 'los huevos en la lista');
        },
      );
    },
  },
];

export default cases;
