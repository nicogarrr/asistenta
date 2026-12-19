// Bootstrap de almacenes del daemon, extraído de serveCommand (PR5, fase 8):
// movimiento puro, mismo orden de creación y mismos efectos (sweep, decay,
// seed de skills, adjuntos, warm de recall). cli.ts desestructura el retorno;
// ownerIdActividad se resuelve tarde, por eso viaja con getter/setter y el
// árbitro de avisos lee siempre el valor vigente.
import { join } from 'node:path';
import { FollowupTracker } from '../alerts/followups.js';
import { ArbitroAvisos } from '../arbitro-avisos.js';
import { ActionLog } from '../audit/log.js';
import type { Inbound } from '../channels/types.js';
import type { Config } from '../config.js';
import { createProviderHandle } from '../core/provider.js';
import { RouteStore } from '../core/rutas.js';
import { CreadosStore } from '../creados.js';
import { localTimeZone } from '../datecontext.js';
import { Store } from '../db.js';
import { envSwitchOn } from '../env-flags.js';
import { PlaybookStore } from '../gestor/playbooks.js';
import { githubAvisosConfig } from '../github-avisos.js';
import { log } from '../log.js';
import { configurarAdjuntos, raicesPorDefecto } from '../mail/adjuntos.js';
import { asegurarCarpetaMemoria, escribirIndiceMemoria } from '../memory/carpeta.js';
import { DecisionLedger } from '../memory/decisions.js';
import { DocMemory } from '../memory/docs.js';
import { EntityGraphStore } from '../memory/entity-graph.js';
import { InstinctStore } from '../memory/instincts.js';
import { ownerQuietHours } from '../memory/owner-quiet.js';
import { RecallTelemetry } from '../memory/recall-telemetry.js';
import { semanticFromEnv } from '../memory/semantic.js';
import { SessionStore } from '../memory/sessions.js';
import { ENTRY_SEPARATOR, MemorySnapshot } from '../memory/snapshot.js';
import { NudgeTracker } from '../memory/usermodel.js';
import { WorkstreamStore } from '../memory/workstreams.js';
import { abrirMemoriaPrincipal } from '../memory.js';
import { getPace } from '../notice-pace.js';
import { type Resumidor, TemasStore, tarjetasDeTemas, temasDelPerfil } from '../noticias-temas.js';
import type { QuietHours } from '../ojo.js';
import { PaginasVivas } from '../paginas-vivas.js';
import { paths, REPO_DIR } from '../paths.js';
import { adaptativaProactividadTurno, politicaProactividadTurno } from '../personal/contexto.js';
import { ProactividadStore } from '../proactividad.js';
import { ProjectContextStore } from '../project-context.js';
import { LastTurns } from '../retry-turn.js';
import { ServiceStore } from '../services/store.js';
import { seedBuiltinSkills } from '../skills/builtin.js';
import { seedGeneralSkills } from '../skills/general.js';
import { REPEAT_DRAFTS_DIR, RepeatTracker } from '../skills/repeats.js';
import { SkillStore } from '../skills/store.js';
import { openSqlite } from '../sqlite.js';
import { setUndoDir } from '../undo.js';
import { SkillUsage } from '../uso-funciones.js';
import { BargeStats } from '../voice/barge-stats.js';
import { PageWatchStore } from '../watch/pages.js';
import { WeeklyState } from '../weekly.js';
import { AutoRetries } from './auto-retry.js';
import { approvalsDbPath } from './gate.js';
import { arranqueRecuperacion } from './huerfanos-wiring.js';
import { LatencyStats } from './latency.js';
import { safeRemember } from './turn-helpers.js';

export function crearStoresServe(deps: { allowed: number[]; config: Config }) {
  const { allowed, config } = deps;
  const store = new Store();
  store.sweepExpired();
  void arranqueRecuperacion(paths.state); // PA_RECUPERACION: retoma lo abierto, sin re-ejecutar
  /** Cuándo se creó la rutina que hoy lleva ese nombre (el historial no enseña lo de antes). */
  const routineBornAt = (scope: string, name: string): string | undefined =>
    store.getRoutine(scope, name)?.createdAt;
  // Notas por tema (memoria/notas/<tema>.md); lo escrito a mano sin chat es del dueño.
  const memory = abrirMemoriaPrincipal(
    allowed.length === 1 ? `telegram:dm:${String(allowed[0])}#main` : null,
    // indice.md con los temas y sus cuentas al momento de cada escritura.
    () => safeRemember(() => escribirIndiceMemoria(paths.memoria)),
  );
  // La carpeta de memoria legible existe desde el primer arranque (src/memory/carpeta.ts).
  safeRemember(() => asegurarCarpetaMemoria(paths.memoria));
  const docMemory = new DocMemory({
    dbPath: join(paths.docs, 'docs.sqlite'),
    directory: join(paths.docs, 'mirror'),
  });
  /**
   * The one file the gates of every conversation read their standing approvals from.
   *
   * Computed once and shared: the point is that it is the same path for all of them.
   * A per-thread file would make "Siempre" survive a restart while still asking again
   * on the next message, which is exactly the behaviour that made the button useless.
   */
  const approvalsDb = approvalsDbPath();
  /**
   * Episodic memory, instincts, workstreams and follow-ups share one SQLite file,
   * separate from the transcript `Store` owns.
   *
   * Separate because both `Store` and `SessionStore` define a table called
   * `sessions` with different columns and neither can be edited here: on one
   * connection the second `CREATE TABLE IF NOT EXISTS` silently no-ops and every
   * write then fails on a missing column. Two files, two schemas, no collision.
   * WAL so the four stores can share the one connection without locking each
   * other out mid-turn.
   */
  setUndoDir(join(paths.state, 'undo'));
  // Las tres bases con espera si otro proceso las tiene cogidas (backup, pa mcp…).
  const memoryDb = openSqlite(join(paths.state, 'memory.db'), { wal: true });
  // Grafo ligero persona/proyecto/fecha sobre los hechos (src/memory/entity-graph.ts):
  // la consolidación nocturna lo alimenta con el modelo barato y el recall lo lee.
  const entityGraph = new EntityGraphStore(memoryDb);
  // Que olvidar un hecho borre también sus derivados del grafo, desde todas
  // las superficies (tool, /memoria olvidar, panel, reglas): el camino común
  // de borrado es el propio almacén.
  memory.attachEntityGraph(entityGraph);
  const goalsDb = openSqlite(join(paths.state, 'goals.db'), { wal: true });
  const sessions = new SessionStore({ db: memoryDb });
  const instincts = new InstinctStore({ db: memoryDb });
  const workstreams = new WorkstreamStore({ db: memoryDb });
  const decisionLedger = new DecisionLedger(memoryDb, workstreams);
  const followups = new FollowupTracker({ db: memoryDb });
  const pageWatches = new PageWatchStore(memoryDb);
  // Páginas vivas del panel (tarjeta «Páginas»): las crea el agente y las rehace una rutina.
  const paginasVivas = new PaginasVivas(memoryDb);
  // Copia de las gráficas/Excel/PDF que genero, para bajarlas otra vez desde «Páginas».
  const creados = new CreadosStore(join(paths.state, 'creados'));
  // Adjuntos de «correo»: lo de «creados» y Documentos/Escritorio/Descargas (src/mail/adjuntos.ts).
  configurarAdjuntos({
    creadosDir: join(paths.state, 'creados'),
    stateDir: paths.state,
    roots: raicesPorDefecto(),
    // La carpeta del programa no sale aunque esté en Documentos (config/, scripts).
    excluir: [REPO_DIR, process.cwd()],
  });
  // Config de avisos de GitHub del .env; la vigilancia arranca más abajo (o al pedirla en el chat).
  const githubAvisosConf = githubAvisosConfig();
  const projectContexts = new ProjectContextStore(join(paths.state, 'proyectos.json'));
  // Lo que tarda en contestar en Telegram (/estado), acotado a las últimas 100.
  const latency = new LatencyStats(100);
  const lastTurns = new LastTurns<unknown, NonNullable<Inbound['images']>[number]>();
  // Sin red o con el modelo caído: el mensaje se reintenta solo (PA_AUTO_RETRY=0 lo apaga).
  const autoRetries = new AutoRetries();
  const autoRetryOn = envSwitchOn('PA_AUTO_RETRY');
  const weeklyState = new WeeklyState(memoryDb);
  // Proactividad programada (src/proactividad.ts): briefings tarde/noche, feed y
  // seguimiento tras conversación, con su config persistida (/briefings, /feed).
  const proactividadStore = new ProactividadStore(memoryDb);
  const voiceDb = openSqlite(join(paths.state, 'voice.db'), { wal: true });
  const bargeStats = new BargeStats(voiceDb);
  // One sweep at boot: patterns the user stopped showing lose their weight and
  // the ones that hit zero go, so old accidents cannot steer the daemon forever.
  instincts.decay(90);

  /**
   * The durable memory the model is shown at the start of every turn.
   *
   * Frozen on disk rather than assembled per message: a person should not have to
   * re-explain who they are every morning, and a snapshot costs one read instead of
   * rebuilding the same context from scattered rows each time.
   */
  const snapshot = new MemorySnapshot({ dir: paths.perfil });
  /** El modelo barato (PA_UTILITY_MODEL) para resumir «Tus temas»; sin él, undefined. */
  const temasResumidor = async (): Promise<Resumidor | undefined> => {
    if (!config.utilityModel?.trim()) return undefined;
    try {
      const handle = await createProviderHandle(config);
      const model = handle.utilityFor?.('pa-temas');
      if (!model) return undefined;
      return async (prompt, signal) => {
        const reply = await handle.models.completeSimple(
          model,
          {
            systemPrompt: 'Resumes titulares de noticias en una frase, fiel y sin añadir nada.',
            messages: [
              { role: 'user', content: [{ type: 'text', text: prompt }], timestamp: Date.now() },
            ],
          },
          { maxTokens: 200, sessionId: 'pa-temas', signal },
        );
        return reply.content
          .map((b) => (b.type === 'text' ? b.text : ''))
          .join('')
          .trim();
      };
    } catch (err) {
      log.warn('temas: sin modelo barato, van los titulares', { err: String(err) });
      return undefined;
    }
  };
  // «Tus temas» (noticias-temas.ts): lo que sigue y los titulares que ya vio.
  const temasStore = new TemasStore(join(paths.state, 'temas.json'));
  const temasDeNico = (): string[] => {
    const all = [...temasStore.list()];
    for (const t of temasDelPerfil(snapshot.load().split(ENTRY_SEPARATOR))) {
      if (!all.some((x) => x.toLowerCase() === t.toLowerCase())) all.push(t);
    }
    return all;
  };
  const noticiasDeTemas = () =>
    tarjetasDeTemas(
      temasDeNico(),
      async (url) => {
        const res = await fetch(url, {
          signal: AbortSignal.timeout(10_000),
          headers: { 'user-agent': 'Mozilla/5.0 (Asistenta)' },
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return (await res.text()).slice(0, 1_000_000);
      },
      temasStore,
      Date.now(),
    );
  // Las horas en que el dueño dijo que no le escriban («no me escribas antes de las 9»).
  const ownerQuiet = (): QuietHours => ownerQuietHours(snapshot.load().split(ENTRY_SEPARATOR));
  // Hasta resolver el dueño, Actividad y el aprendizaje solo ven lo local.
  let ownerIdActividad: number | undefined;
  const getOwnerIdActividad = (): number | undefined => ownerIdActividad;
  const setOwnerIdActividad = (id: number | undefined): void => {
    ownerIdActividad = id;
  };
  // Árbitro global de avisos: presupuesto, cooldown, silencio y dedup compartidos
  // entre vigilante (con ahorro dentro), ojo, briefing, metas, latidos y watch.
  // Cada carril conserva sus topes propios; este ve el total (src/arbitro-avisos.ts).
  const arbitroAvisos = new ArbitroAvisos({
    db: memoryDb,
    ownerId: () => ownerIdActividad,
    pace: () => getPace(memoryDb),
    quiet: ownerQuiet,
    timeZone: () => localTimeZone(),
    // Entrevista consentida: mínima/solo-urgente/silencio declarado
    // estrechan el árbitro; revocar la categoría lo deshace solo.
    politica: () => politicaProactividadTurno(paths.state),
    // Feedback útil/no-útil: frena el carril mal valorado, solo con
    // PA_PROACTIVIDAD_ADAPTATIVA (apagado por defecto).
    adaptativa: () => adaptativaProactividadTurno(paths.state),
  });
  // S5 (encendido; PA_SEMANTIC_RECALL=0 lo apaga): embeddings locales para recall híbrido.
  // El modelo se descarga en segundo plano al arrancar; hasta entonces el recall es léxico.
  const semanticRecall = semanticFromEnv(paths.models);
  semanticRecall?.warm?.();
  // Telemetría de recall en producción (#2459): un evento por recall en
  // `<estado>/recall-metrics/`, sin la consulta ni el contenido; el volcado
  // semanal lo agrega (recallWeeklyIfDue, en el tick de 10 minutos).
  const recallTelemetry = new RecallTelemetry(join(paths.state, 'recall-metrics'));
  // Modelo de usuario que se enriquece solo: cuenta repeticiones de nudges.
  const nudgeTracker = new NudgeTracker(join(paths.state, 'snapshot'));
  const skills = new SkillStore({ dir: paths.procedimientos });
  // Usos de cada habilidad aprendida (/funciones uso, archivar las que no se usan).
  const skillUsage = new SkillUsage(join(paths.state, 'skills', '.uso.json'));
  // Los borradores automáticos nunca viven dentro de paths.procedimientos.
  const skillRepeats = new RepeatTracker(
    join(paths.state, 'habilidades-repetidas.json'),
    join(paths.state, REPEAT_DRAFTS_DIR),
  );
  // Rutas aprendidas (core/rutas.ts): una tarea de navegador que salió bien se repite sola.
  const learnedRoutes = new RouteStore(join(paths.state, 'rutas-aprendidas.json'));
  // Skills de ingeniería incluidas (diagnosticar bugs, TDD): solo las que falten.
  seedBuiltinSkills(skills);
  seedGeneralSkills(skills);
  const playbooks = new PlaybookStore({ dir: join(paths.state, 'playbooks') });
  const adoptedServices = new ServiceStore({ dir: join(paths.state, 'services') });
  const actions = new ActionLog({ file: join(paths.state, 'actions.jsonl') });
  return {
    store,
    routineBornAt,
    memory,
    docMemory,
    approvalsDb,
    memoryDb,
    entityGraph,
    goalsDb,
    sessions,
    instincts,
    workstreams,
    decisionLedger,
    followups,
    pageWatches,
    paginasVivas,
    creados,
    githubAvisosConf,
    projectContexts,
    latency,
    lastTurns,
    autoRetries,
    autoRetryOn,
    weeklyState,
    proactividadStore,
    bargeStats,
    snapshot,
    temasResumidor,
    temasStore,
    temasDeNico,
    noticiasDeTemas,
    ownerQuiet,
    arbitroAvisos,
    semanticRecall,
    recallTelemetry,
    nudgeTracker,
    skills,
    skillUsage,
    skillRepeats,
    learnedRoutes,
    playbooks,
    adoptedServices,
    actions,
    getOwnerIdActividad,
    setOwnerIdActividad,
  };
}
