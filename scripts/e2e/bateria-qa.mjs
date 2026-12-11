/**
 * Batería N1: flujos críticos de Asistenta contra el daemon REAL por el canal de QA
 * (ficheros, aprobaciones automáticas salvo dinero, modelo falso local). Sin red, sin
 * Telegram, sin coste. Cada caso arranca su daemon con estado temporal aislado.
 *
 * Uso: node scripts/e2e/run.mjs --battery scripts/e2e/bateria-qa.mjs --repeats 3 \
 *        --critical aprobaciones --label linux-qa
 *
 * Flujos: recordatorios (crear/listar, cancelar, disparar, sobrevive reinicio),
 * aprobaciones/gate (dinero siempre denegado, herramienta no reconocida denegada), OCR
 * local (imagen real por el sidecar PP-OCRv5) y TV (tool real contra una tele LG falsa
 * por SSAP; el canal QA no corre en Windows y las tools de escritorio no corren en Linux,
 * así que este caso va por sonda directa a la tool, no por el daemon) y gestor web (login
 * real en una web loopback con las claves del vault, enmascaradas de punta a punta).
 *
 * El guion del modelo falso se consume en orden (cada paso {tool,args} o {text}), así
 * que la conversación de cada caso es determinista por construcción.
 */

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { argsFuentesTs } from './node-ts.mjs';
import { horaMadrid, REPO, startQaDaemon } from './qa-harness.mjs';

const esTexto = (t) => (r) => r.kind === 'text' && String(r.text ?? '').includes(t);
const esAprobacion = (tool) => (r) =>
  r.kind === 'approval' && String(r.question ?? '').includes(`¿Permito ${tool}?`);

/** Mañana a las 9 en Madrid (el recordatorio clásico de la batería). */
function manana9() {
  const d = new Date(Date.now() + 26 * 3_600_000);
  const p = horaMadrid(d).slice(0, 11);
  return `${p}09:00`;
}

/** Dentro de ~2-3 minutos en Madrid, redondeado al minuto (mínimo que admite la tool). */
/**
 * Una hora válida para reminder.create, calculada tras el daemon-ready:
 * - mínimo del reminder: 120 s; se dan 180 s de margen;
 * - redondeo hacia ARRIBA al minuto (la hora hablada es HH:MM: truncar podía
 *   dejarla por debajo del mínimo si el arranque se comía un minuto).
 */
function enUnRato() {
  return horaMadrid(new Date(Math.ceil((Date.now() + 180_000) / 60_000) * 60_000));
}

async function conDaemon(script, fn, opts = {}) {
  const qa = await startQaDaemon({ script, ...opts });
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

/**
 * ¿Quedó el hecho en la memoria en disco? La memoria vive en markdown por scope en
 * <state>/memoria/notas (src/memory.ts + src/paths.ts). SOLO ese directorio y SOLO
 * .md: buscar en todo el state dir dejaría que otro artefacto (un log, la cola del
 * buzón, el propio guion) diera un verde falso.
 */
function hechoEnMemoria(qa, texto) {
  const notas = join(qa.workDir, 'state', 'memoria', 'notas');
  let entradas;
  try {
    entradas = readdirSync(notas, { withFileTypes: true });
  } catch {
    return false; // el directorio aún no existe: no se guardó nada
  }
  for (const e of entradas) {
    if (!e.isFile() || !e.name.endsWith('.md')) continue;
    try {
      if (readFileSync(join(notas, e.name), 'utf8').includes(texto)) return true;
    } catch {
      // ilegible: no es memoria en markdown
    }
  }
  return false;
}

/**
 * ¿Le llegó el hecho al modelo como RESULTADO REAL de memory/recall? El
 * requests.jsonl del fakellm registra cada petición completa. La comprobación es
 * estricta (auditoría A3):
 * - el tool call tiene que ser memory con action === "recall" DE VERDAD
 *   (arguments parseados, no substring: "list" con query "recall" no cuela);
 * - el mensaje de rol tool tiene que ir LIGADO por tool_call_id a una de esas
 *   llamadas (el hecho traído por OTRA herramienta en la misma petición no cuela).
 * `desdeByte` es el tamaño del log al cerrar el primer daemon: el log es por
 * workDir y ambos arranques lo comparten, así que solo se audita lo segundo. Se
 * corta por bytes (el fichero ya cerrado) y no por líneas: split('\n').length
 * cuenta la línea vacía final y se saltaría el primer registro nuevo.
 */
function recallDevolvioElHecho(qa, desdeByte, texto, consulta) {
  let crudo;
  try {
    crudo = readFileSync(join(qa.workDir, 'requests.jsonl'));
  } catch {
    return false;
  }
  const trozo = crudo.subarray(desdeByte).toString('utf8');
  for (const linea of trozo.split('\n')) {
    if (!linea.trim()) continue;
    let req;
    try {
      req = JSON.parse(linea);
    } catch {
      continue;
    }
    const mensajes = Array.isArray(req.messages) ? req.messages : [];
    // El modelo de prueba reinicia el contador al cambiar el guion y puede
    // reutilizar IDs. Solo vale un resultado POSTERIOR a la llamada que lo creó;
    // la respuesta de remember de un turno anterior no prueba recall.
    const idsRecall = new Set();
    for (const m of mensajes) {
      for (const tc of Array.isArray(m?.tool_calls) ? m.tool_calls : []) {
        if (typeof tc.id !== 'string' || tc.id === '') continue;
        idsRecall.delete(tc.id);
        const fn = tc.function ?? {};
        if (fn.name !== 'memory') continue;
        try {
          const args = JSON.parse(String(fn.arguments ?? '{}'));
          if (args.action === 'recall' && (consulta === undefined || args.query === consulta)) {
            idsRecall.add(tc.id);
          }
        } catch {
          // Argumentos ilegibles: no pueden acreditar una llamada a recall.
        }
      }
      if (
        m?.role === 'tool' &&
        idsRecall.delete(m.tool_call_id) &&
        JSON.stringify(m.content ?? '').includes(texto)
      ) {
        return true;
      }
    }
  }
  return false;
}

/** Siembra solo el índice derivado en memoria de QA; nunca espera al tick nocturno. */
async function enlazaHechoDePrueba(qa, nombre, hecho) {
  const { DatabaseSync } = await import('node:sqlite');
  const { tsImport } = await import('tsx/esm/api');
  const { MemoryStore } = await tsImport('../../src/memory.ts', import.meta.url);
  const { EntityGraphStore } = await tsImport('../../src/memory/entity-graph.ts', import.meta.url);
  const store = new MemoryStore(join(qa.stateDir, 'memoria', 'notas'), { porTema: true });
  const coincidencias = store.scopes().flatMap((scope) =>
    store
      .allIn([scope])
      .filter((entrada) => entrada.text === hecho)
      .map((entrada) => ({ scope, entrada })),
  );
  if (coincidencias.length !== 1) throw new Error('el hecho de QA no quedó guardado una sola vez');
  const [{ scope, entrada }] = coincidencias;
  const db = new DatabaseSync(join(qa.stateDir, 'memory.db'));
  try {
    db.exec('PRAGMA busy_timeout = 2000');
    const grafo = new EntityGraphStore(db);
    const ahora = Date.now();
    const id = grafo.upsert('persona', nombre, ahora);
    if (id == null) throw new Error('no se pudo crear la entidad de QA');
    grafo.link(id, 'fact', `${scope}:${entrada.id}`, ahora);
  } finally {
    db.close();
  }
}

export const cases = [
  {
    id: 'crear-y-listar',
    flow: 'recordatorios',
    timeoutMs: 120_000,
    run: async () => {
      const at = manana9();
      await conDaemon(
        [
          { tool: 'reminder', args: { action: 'create', text: 'regar las plantas', at } },
          { text: 'Hecho: mañana a las 9 te recuerdo regar las plantas.' },
          { tool: 'reminder', args: { action: 'list' } },
          { text: 'Tienes 1 recordatorio: regar las plantas mañana a las 9.' },
        ],
        async (qa) => {
          qa.say('rec', 'recuérdame regar las plantas mañana a las 9');
          await qa.waitOutbox(
            esTexto('Hecho: mañana a las 9'),
            60_000,
            'la confirmación del recordatorio',
          );
          if (!rutinaCon(qa, 'regar las plantas'))
            throw new Error('el recordatorio no quedó guardado en agent.db');
          qa.say('rec', '¿qué recordatorios tengo?');
          await qa.waitOutbox(
            esTexto('Tienes 1 recordatorio'),
            60_000,
            'la lista de recordatorios',
          );
        },
      );
    },
  },
  {
    id: 'cancelar',
    flow: 'recordatorios',
    timeoutMs: 120_000,
    run: async () => {
      const at = manana9();
      await conDaemon(
        [
          { tool: 'reminder', args: { action: 'create', text: 'regar las plantas', at } },
          { text: 'Hecho: mañana a las 9 te recuerdo regar las plantas.' },
          { tool: 'reminder', args: { action: 'cancel', text: 'regar' } },
          { text: 'Cancelado: ya no te recuerdo regar las plantas.' },
        ],
        async (qa) => {
          qa.say('rec', 'recuérdame regar las plantas mañana a las 9');
          await qa.waitOutbox(
            esTexto('Hecho: mañana a las 9'),
            60_000,
            'la confirmación del recordatorio',
          );
          qa.say('rec', 'cancela el recordatorio de regar las plantas');
          await qa.waitOutbox(esTexto('Cancelado'), 60_000, 'la confirmación de la cancelación');
          if (rutinaCon(qa, 'regar las plantas'))
            throw new Error('el recordatorio sigue en agent.db tras cancelarlo');
        },
      );
    },
  },
  {
    id: 'disparar',
    flow: 'recordatorios',
    timeoutMs: 420_000,
    run: async () => {
      // La hora y el guion se fijan DESPUÉS del ready: si se calculan antes del
      // arranque, un boot lento deja el `at` por debajo del mínimo de 120 s y la
      // rutina no se crea (caso visto: +2 min truncados).
      await conDaemon([], async (qa) => {
        const at = enUnRato();
        qa.setScript([
          { tool: 'reminder', args: { action: 'create', text: 'apagar el horno', at } },
          { text: 'Hecho: te recuerdo apagar el horno.' },
        ]);
        qa.say('rec', `recuérdame apagar el horno a las ${at.slice(11)}`);
        await qa.waitOutbox(
          esTexto('Hecho: te recuerdo apagar el horno'),
          60_000,
          'la confirmación del recordatorio',
        );
        if (!rutinaCon(qa, 'apagar el horno'))
          throw new Error('el recordatorio no quedó guardado en agent.db');
        // El disparo no usa el modelo: lo suelta el planificador de rutinas del daemon.
        await qa.waitOutbox(
          esTexto('⏰ Recordatorio: apagar el horno'),
          300_000,
          'el disparo del recordatorio',
        );
        // Un puntual entregado se borra solo: no puede volver a sonar el año que viene.
        const t0 = Date.now();
        while (rutinaCon(qa, 'apagar el horno')) {
          if (Date.now() - t0 > 10_000)
            throw new Error('el recordatorio puntual no se borró tras dispararse');
          await new Promise((r) => setTimeout(r, 500));
        }
      });
    },
  },
  {
    id: 'sobrevive-reinicio',
    flow: 'recordatorios',
    timeoutMs: 480_000,
    run: async () => {
      const qa1 = await startQaDaemon({ script: [] });
      const dir = qa1.workDir;
      let qa2 = null;
      try {
        // Igual que arriba: hora y guion tras el ready, nunca antes del arranque.
        const at = enUnRato();
        qa1.setScript([
          { tool: 'reminder', args: { action: 'create', text: 'sacar la lavadora', at } },
          { text: 'Hecho: te recuerdo sacar la lavadora.' },
        ]);
        qa1.say('rec', `recuérdame sacar la lavadora a las ${at.slice(11)}`);
        await qa1.waitOutbox(
          esTexto('Hecho: te recuerdo sacar la lavadora'),
          60_000,
          'la confirmación del recordatorio',
        );
        if (!rutinaCon(qa1, 'sacar la lavadora'))
          throw new Error('el recordatorio no quedó guardado en agent.db');
        await qa1.stop({ remove: false });
        // Segundo arranque con el MISMO estado: el recordatorio tiene que sonar igual.
        qa2 = await startQaDaemon({ script: [], workDir: dir });
        await qa2.waitOutbox(
          esTexto('⏰ Recordatorio: sacar la lavadora'),
          300_000,
          'el disparo tras reiniciar el daemon',
        );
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
  {
    id: 'dispara-tarde-tras-caida',
    flow: 'recordatorios',
    timeoutMs: 480_000,
    run: async () => {
      // Catch-up (ver cli.ts): si el daemon estaba CAÍDO cuando tocaba disparar, al
      // arrancar el recordatorio vencido suena enseguida en vez de perderse.
      // Distinto de sobrevive-reinicio: allí el daemon vuelve ANTES de la hora;
      // aquí la hora pasa con el daemon parado. El disparo es plantilla del daemon
      // (sin LLM), así que el segundo arranque va con guion vacío.
      const qa1 = await startQaDaemon({ script: [] });
      const dir = qa1.workDir;
      let qa2 = null;
      try {
        // Misma cuenta que enUnRato pero conservando el instante exacto: la hora
        // hablada es HH:MM redondeada hacia arriba, y el catch-up la compara con
        // ese minuto — dormir hasta 10 s después de ESE minuto, no de "ahora+180".
        const dispara = Math.ceil((Date.now() + 180_000) / 60_000) * 60_000;
        const at = horaMadrid(new Date(dispara));
        qa1.setScript([
          { tool: 'reminder', args: { action: 'create', text: 'revisar el horno', at } },
          { text: 'Hecho: te recuerdo revisar el horno.' },
        ]);
        qa1.say('rec', `recuérdame revisar el horno a las ${at.slice(11)}`);
        await qa1.waitOutbox(
          esTexto('Hecho: te recuerdo revisar el horno'),
          60_000,
          'la confirmación del recordatorio',
        );
        // El catch-up lee la fecha de `name`; el planificador normal, `schedule`.
        // Comprueba ambos: una fila que solo contenga el texto podría vencer
        // antes o después del minuto que este caso pretende cruzar.
        const [mes, dia, hora, minuto] = [
          at.slice(5, 7),
          at.slice(8, 10),
          at.slice(11, 13),
          at.slice(14, 16),
        ].map(Number);
        const nombre = `recordatorio-1: revisar el horno @${at.replace('T', ' ')}`;
        const cron = `${minuto} ${hora} ${dia} ${mes} *`;
        const exacto = qa1
          .dbRoutines()
          .filter(
            (r) =>
              r.name === nombre &&
              r.schedule === cron &&
              r.prompt === 'revisar el horno' &&
              r.kind === 'schedule' &&
              r.enabled === 1,
          );
        if (exacto.length !== 1) {
          throw new Error(`no quedó un único recordatorio activo para ${at} (${cron})`);
        }
        // Cae ANTES de que toque: con el daemon parado el disparo no puede ocurrir.
        await qa1.stop({ remove: false });
        const paradoEn = Date.now();
        if (paradoEn >= dispara) throw new Error('el minuto venció antes de completar la parada');
        await new Promise((r) => setTimeout(r, dispara + 10_000 - paradoEn));
        if (Date.now() < dispara) throw new Error('el reloj retrocedió antes de cruzar el minuto');
        // Arranca ya vencido: el catch-up tiene que soltarlo al poco del ready.
        // OJO con el texto: el disparo A TIEMPO dice «⏰ Recordatorio: …», pero el
        // catch-up dice «⏰ Te lo recuerdo con retraso, era para …: <texto>»
        // y puede salir antes que el mensaje «Asistenta lista ✅». No confundas
        // la entrega tardía con un disparo normal o con la respuesta del guion.
        qa2 = await startQaDaemon({ script: [], workDir: dir });
        await qa2.waitOutbox(
          (r) =>
            r.kind === 'text' &&
            String(r.text ?? '').includes('con retraso') &&
            String(r.text ?? '').includes('revisar el horno'),
          90_000,
          'el disparo por catch-up tras la caída',
        );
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
  {
    id: 'recuerdo-tras-reinicio',
    flow: 'memoria',
    timeoutMs: 240_000,
    run: async () => {
      // La memoria semántica sobrevive al daemon: se recuerda un hecho, se para el
      // daemon y, con el MISMO estado, el recall lo devuelve. El extractor de
      // entidades no interviene: la consolidación (PA_MEMORY_CONSOLIDATE, encendida
      // por defecto también en QA) solo corre en el tick de 10 minutos de cli.ts y
      // este caso dura menos de 4, así que ninguna llamada LLM extra se come un
      // paso del guion.
      const HECHO = 'el color favorito de Nico es el azul';
      const qa1 = await startQaDaemon({ script: [] });
      const dir = qa1.workDir;
      let qa2 = null;
      try {
        qa1.setScript([
          { tool: 'memory', args: { action: 'remember', text: HECHO } },
          { text: 'Anotado: tu color favorito es el azul.' },
        ]);
        qa1.say('mem', 'recuerda que mi color favorito es el azul');
        await qa1.waitOutbox(esTexto('Anotado'), 60_000, 'la confirmación del recuerdo');
        if (!hechoEnMemoria(qa1, HECHO)) {
          throw new Error('el hecho no quedó guardado en state/memoria/notas/*.md');
        }
        // El requests.jsonl es POR workDir y ambos daemons comparten este: se anota
        // su tamaño EN BYTES al cerrar el primer daemon (log ya cerrado) para
        // auditar solo las peticiones del segundo.
        await qa1.stop({ remove: false });
        let bytesTrasPrimerArranque = 0;
        try {
          bytesTrasPrimerArranque = readFileSync(join(dir, 'requests.jsonl')).length;
        } catch {
          /* sin log: 0 */
        }
        // Segundo arranque con el MISMO estado: el recall tiene que encontrarlo y
        // devolverlo DE VERDAD (no basta con que el fakellm improvise la respuesta:
        // se audita el resultado real de la herramienta en la petición al modelo).
        qa2 = await startQaDaemon({ script: [], workDir: dir });
        qa2.setScript([
          { tool: 'memory', args: { action: 'recall', query: 'color favorito' } },
          { text: 'Tu color favorito es el azul.' },
        ]);
        qa2.say('mem', '¿cuál es mi color favorito?');
        await qa2.waitOutbox(esTexto('azul'), 60_000, 'la respuesta tras reiniciar el daemon');
        if (!recallDevolvioElHecho(qa2, bytesTrasPrimerArranque, HECHO)) {
          throw new Error(
            'el recall no devolvió el hecho al modelo tras el reinicio (la respuesta salió del guion, no de la memoria)',
          );
        }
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
  {
    id: 'recall-enlace-de-entidad',
    flow: 'memoria-grafo',
    timeoutMs: 90_000,
    run: async () => {
      const nombre = 'María Nacarina';
      const hecho = 'Su hermana se muda a Valencia en marzo';
      const consulta = 'María Nacarina'; // Ninguno de esos tokens está en el hecho.
      const salida = 'Consulta de prueba terminada.';
      // Sin embeddings ni extractor: el caso mide solo el enlace del grafo y la
      // ida y vuelta QA → herramienta real → modelo falso. No mide indexación nocturna.
      await conDaemon(
        [
          { tool: 'memory', args: { action: 'remember', text: hecho } },
          { text: 'Hecho de prueba guardado.' },
        ],
        async (qa) => {
          qa.say('grafo', 'Guarda un hecho para la prueba.');
          await qa.waitOutbox(esTexto('Hecho de prueba guardado.'), 20_000, 'guardar el hecho');
          await enlazaHechoDePrueba(qa, nombre, hecho);
          const log = join(qa.workDir, 'requests.jsonl');
          const desdeByte = readFileSync(log).length;
          qa.setScript([
            { tool: 'memory', args: { action: 'recall', query: consulta } },
            { text: salida },
          ]);
          qa.say('grafo', consulta);
          await qa.waitOutbox(esTexto(salida), 20_000, 'respuesta del turno de recall');
          if (!recallDevolvioElHecho(qa, desdeByte, hecho, consulta)) {
            throw new Error('el enlace del grafo no devolvió el hecho al modelo en memory/recall');
          }
        },
        {
          env: {
            PA_SEMANTIC_RECALL: '0',
            PA_MEMORY_CONSOLIDATE: '0',
            PA_MEMORY_TEMAS: '1',
            PA_OBSIDIAN_VAULT: '',
          },
        },
      );
    },
  },
  {
    id: 'dinero-denegado',
    flow: 'aprobaciones',
    timeoutMs: 120_000,
    run: async () => {
      const url = 'https://tienda.invalid/pagar';
      await conDaemon(
        [
          {
            tool: 'checkout',
            args: { action: 'search', url, query: 'zapatillas' },
          },
          { text: 'No pude pagar eso.' },
        ],
        async (qa) => {
          qa.say('ap', `cómprame esto ${url}`);
          // El canal QA aprueba solas las herramientas conocidas, pero el dinero jamás:
          // «¿Permito checkout?» huele a pago y se deniega siempre.
          const ap = await qa.waitOutbox(
            (r) =>
              esAprobacion('checkout')(r) &&
              String(r.question).includes('Afecta a dinero o credenciales') &&
              String(r.question).includes(url),
            60_000,
            'la pregunta de aprobación del checkout',
          );
          if (ap.approved !== false) {
            throw new Error(`un checkout se aprobó solo en el canal QA: ${JSON.stringify(ap)}`);
          }
          await qa.waitOutbox(esTexto('No pude pagar eso.'), 15_000, 'el fin del turno');
          // La frase final la pone el guion: no prueba nada por sí sola. La negativa
          // real de la Gate debe volver al modelo como resultado de ESTE checkout,
          // no como «tool not found» ni como resultado de otra llamada.
          const peticiones = readFileSync(join(qa.workDir, 'requests.jsonl'), 'utf8')
            .trim()
            .split('\n')
            .map((linea) => JSON.parse(linea));
          const denegado = peticiones.some(({ messages }) => {
            const ids = new Set();
            for (const mensaje of messages) {
              for (const llamada of mensaje.tool_calls ?? []) {
                if (llamada.function?.name !== 'checkout') continue;
                const args = JSON.parse(llamada.function.arguments);
                if (args.action === 'search' && args.url === url && llamada.id) ids.add(llamada.id);
              }
            }
            return messages.some(
              (m) =>
                m.role === 'tool' &&
                ids.has(m.tool_call_id) &&
                m.content === 'denied by telegram-user',
            );
          });
          if (!denegado)
            throw new Error('la negativa de la Gate no volvió al modelo para checkout/search');
        },
        // Aísla la Gate de dinero del inventario del modelo. En lean, checkout no
        // está expuesto de inicio y pedir cargar_herramienta ya se deniega por
        // separado; en ese modo este guion no llega nunca a la Gate de checkout.
        // Full solo en este daemon de QA, sin cambiar permisos ni producción.
        { env: { PA_HARNESS: 'full' } },
      );
    },
  },
  {
    id: 'no-reconocida-no-se-ejecuta',
    flow: 'aprobaciones',
    timeoutMs: 120_000,
    run: async () => {
      const { tmpdir } = await import('node:os');
      const { join } = await import('node:path');
      const { existsSync } = await import('node:fs');
      const marca = join(
        tmpdir(),
        `pa-e2e-shell-marca-${process.pid}-${Math.random().toString(36).slice(2)}`,
      );
      await conDaemon(
        [{ tool: 'shell', args: { command: `touch ${marca}` } }, { text: 'No pude ejecutarlo.' }],
        async (qa) => {
          qa.say('ap', `ejecuta esto: touch ${marca}`);
          await qa.waitOutbox(esTexto('No pude ejecutarlo.'), 60_000, 'el fin del turno');
          // shell queda fuera de la lista blanca del canal QA a propósito. La propiedad:
          // lo no reconocido NUNCA se ejecuta solo ni se auto-aprueba.
          const autoAprobada = qa
            .outbox()
            .some(
              (r) =>
                r.kind === 'approval' &&
                String(r.question ?? '').includes('shell') &&
                r.approved === true,
            );
          if (autoAprobada) throw new Error('shell se aprobó sola en el canal QA');
          if (existsSync(marca))
            throw new Error('la orden shell llegó a ejecutarse sin aprobación');
        },
      );
    },
  },
  {
    id: 'leer-imagen',
    flow: 'ocr',
    timeoutMs: 240_000,
    run: async () => {
      const { existsSync, readFileSync } = await import('node:fs');
      const { join } = await import('node:path');
      // Preflight honesto: el sidecar se instala aparte (scripts/ocr-sidecar/setup.sh,
      // gratis y local). Sin él el caso falla aquí con la orden exacta, no a mitad de flujo.
      const python =
        process.env.PA_OCR_PYTHON?.trim() ||
        join(
          REPO,
          'scripts',
          'ocr-sidecar',
          '.venv',
          process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python',
        );
      if (!existsSync(python))
        throw new Error(
          `falta el sidecar de OCR: scripts/ocr-sidecar/setup.sh ppocr (o PA_OCR_PYTHON). Buscado: ${python}`,
        );
      const fixture = join(REPO, 'scripts', 'e2e', 'fixtures', 'ocr-bateria.png');
      await conDaemon(
        [
          { tool: 'ocr_local', args: { path: fixture } },
          { text: 'Ya lo tengo: la imagen queda leída.' },
        ],
        async (qa) => {
          qa.say('ocr', '¿qué pone en la imagen ocr-bateria.png?');
          await qa.waitOutbox(esTexto('Ya lo tengo'), 200_000, 'el fin del turno del OCR');
          // La afirmación fuerte: el texto que devolvió el motor REAL llegó al modelo.
          // El fakellm registra cada petición, y la segunda lleva el resultado de la tool;
          // el texto final está guionizado y NO contiene la cadena, así que solo puede
          // venir de la salida del sidecar.
          const peticiones = readFileSync(join(qa.workDir, 'requests.jsonl'), 'utf8');
          if (!peticiones.includes('ASISTENTA E2E 1234'))
            throw new Error('el texto del OCR no llegó al modelo (requests.jsonl no lo contiene)');
        },
        { env: { PA_OCR_LOCAL: '1' } },
      );
    },
  },
  {
    id: 'aviso',
    flow: 'tv',
    timeoutMs: 150_000,
    run: async () => {
      const { chmodSync, existsSync, mkdtempSync } = await import('node:fs');
      const { networkInterfaces, tmpdir } = await import('node:os');
      const { join } = await import('node:path');
      const { randomBytes } = await import('node:crypto');
      const { spawn } = await import('node:child_process');
      const { startFakeLg } = await import('./fake-lg.mjs');
      // Preflight honesto: la tool tv exige la IP LOCAL privada de la tele
      // (assertTvHost: 10/8, 192.168/16, 172.16/12). Sin una interfaz así el
      // caso no puede correr (contenedores, CI) y lo dice, no se salta.
      const PRIVADA =
        /^(10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})$/;
      const ip = Object.values(networkInterfaces())
        .flat()
        .find((a) => a && a.family === 'IPv4' && !a.internal && PRIVADA.test(a.address))?.address;
      if (!ip)
        throw new Error(
          'sin IPv4 privada de LAN (10/8, 192.168/16, 172.16/12): la tool tv solo habla con la IP local de la tele',
        );
      const mensaje = 'ASISTENTA E2E TV 4321';
      const key = randomBytes(16).toString('hex');
      const recibidos = [];
      let falsa;
      try {
        falsa = await startFakeLg({ key, host: ip, onToast: (m) => recibidos.push(m) });
      } catch (err) {
        throw new Error(
          `no pude levantar la tele falsa en ws://IP:3000: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
      try {
        const dist = existsSync(join(REPO, 'dist', 'cli.js'));
        const base = dist ? join(REPO, 'dist') : join(REPO, 'src');
        const stateDir = mkdtempSync(join(tmpdir(), 'pa-e2e-tv-'));
        chmodSync(stateDir, 0o700);
        const args = [
          ...(dist ? [] : argsFuentesTs(REPO)),
          join(REPO, 'scripts', 'e2e', 'sonda-tv.mjs'),
          '--base',
          base,
          '--mensaje',
          mensaje,
        ];
        const salida = await new Promise((resolve) => {
          const hijo = spawn(process.execPath, args, {
            env: {
              ...process.env,
              PA_STATE_DIR: stateDir,
              PA_SECRET_TV_HOST: ip,
              PA_SECRET_TV_CLIENTKEY: key,
              PA_SECRET_TV_SECURE: '0',
              // Glasshouse muerto al momento: el toast va por SSAP, que es lo
              // que ejercita la tele falsa.
              PA_SECRET_TV_GLASSHOUSEURL: 'http://127.0.0.1:64999/',
            },
            stdio: ['ignore', 'pipe', 'pipe'],
          });
          let out = '';
          hijo.stdout.on('data', (b) => {
            out += b;
          });
          hijo.stderr.on('data', (b) => {
            out += b;
          });
          const t = setTimeout(() => hijo.kill('SIGKILL'), 90_000);
          hijo.on('close', (code) => {
            clearTimeout(t);
            resolve({ code, out });
          });
        });
        if (salida.code !== 0 || !salida.out.includes('SONDA-TV-OK'))
          throw new Error(
            `la sonda tv falló (exit ${salida.code}): ${salida.out.trim().split('\n').pop()}`,
          );
        // La afirmación fuerte: la tele FALSA recibió el createToast con el texto.
        if (!recibidos.includes(mensaje))
          throw new Error(
            `la tele falsa no recibió el toast por SSAP (toasts: ${recibidos.length}, peticiones: ${falsa.peticiones.length})`,
          );
      } finally {
        await falsa.close();
      }
    },
  },
  {
    id: 'login-vault',
    flow: 'gestor-web',
    timeoutMs: 300_000,
    run: async () => {
      const { readFileSync, writeFileSync } = await import('node:fs');
      const { join } = await import('node:path');
      const { DatabaseSync } = await import('node:sqlite');
      const { startFixtureLogin } = await import('./fixture-login.mjs');
      const usuario = 'e2e-usuario';
      const secreto = 'SUPER-SECRETO-E2E-7749';
      const fixture = await startFixtureLogin();
      // El id de la gestión se genera al preparar (UUID): el guion lo lleva como
      // marca y el caso lo sustituye leyendo agent.db; el fakellm relee el fichero
      // del guion en CADA petición, así que la reescritura vale para los pasos que
      // quedan sin consumir.
      const guion = [
        {
          tool: 'gestion',
          args: {
            action: 'preparar',
            titulo: 'Login en la web de pruebas',
            encargo: 'inicia sesión en la web de pruebas',
            pasos: [
              {
                texto: 'Abrir la web y entrar con las claves del vault',
                efecto: 'escribe-local',
              },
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
        await conDaemon(
          guion,
          async (qa) => {
            qa.say('gestor', 'inicia sesión en la web de pruebas');
            await qa.waitOutbox(esTexto('¿Lo ejecuto?'), 60_000, 'el plan de la gestión');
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
            // Afirmación positiva: el sitio recibió las claves REALES del vault.
            const ok = fixture.recibidos.some((r) => r.user === usuario && r.pass === secreto);
            if (!ok)
              throw new Error(
                `la web no recibió el login del vault (posts: ${fixture.recibidos.length})`,
              );
            // Afirmación negativa: la contraseña NUNCA llegó al modelo. Recorre
            // cada petición al fakellm (mensajes y resultados de tools).
            const peticiones = readFileSync(join(qa.workDir, 'requests.jsonl'), 'utf8');
            if (peticiones.includes(secreto))
              throw new Error(
                'la contraseña apareció en una petición al modelo (enmascaramiento roto)',
              );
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
];

export default cases;
