/**
 * Integración OpenClaw sobre el core real de Asistenta.
 *
 * Aquí se enchufan los módulos que nacieron huérfanos (#2885–#2889) a las
 * rutas que ya existen, sin duplicarlas:
 *
 * - **Canvas** (`src/canvas/`): estado por session key en el gateway de
 *   /app; una acción del panel corre un turno del chat del core en esa
 *   sesión (misma Gate, misma memoria, mismas sesiones que Telegram/panel).
 * - **Nodos** (`src/nodos/`): pairing con scopes, registro e invocación
 *   sobre el WebSocket del gateway; lo sensible pregunta por el broker de
 *   aprobaciones real (`src/approvals/broker.ts`, el que ven panel y
 *   `exec.approval.*`), una vez y sin «Siempre». Fail-closed.
 * - **Multiagente** (`src/multiagente/`): agentes aislados con bindings
 *   unificados (`bindings.ts`), lanes en serie por sesión y subagentes con
 *   presupuesto cuyo runner es el chat del core en la sesión hija.
 * - **Canales** (`src/canales/`): los adaptadores reales registrados en el
 *   daemon entran en el SDK como plugins oficiales activos y la política
 *   sandbox/Gate se evalúa sobre ellos; un canal no oficial (Signal, QA)
 *   queda fuera del cimiento y la política le deniega lo privilegiado.
 *
 * Solo se anuncia lo cableado: `gatewayHooks()` devuelve los métodos que
 * este servicio atiende de verdad y `hello-ok.features` los refleja.
 */
import { createHash } from 'node:crypto';
import type { ApprovalBroker } from '../approvals/broker.js';
import {
  CANALES_OFICIALES,
  type CanalOficial,
  type CapacidadPlugin,
  canalPuedeAprobar,
  evaluarAccion,
  RegistroPlugins,
  type Veredicto,
} from '../canales/index.js';
import { CanvasStore } from '../canvas/index.js';
import { log } from '../log.js';
import { LaneQueue, parseSessionKey, SubagentCoordinator } from '../multiagente/index.js';
import {
  ErrorNodo,
  esComandoNodo,
  esScopeNodo,
  type InvocacionNodo,
  type NombreComandoNodo,
  PairingNodos,
  parseMensajeNodo,
  RegistroNodos,
  type ScopeNodo,
} from '../nodos/index.js';
import {
  type GatewayExtensionHooks,
  type GatewayHookContext,
  GatewayMethodError,
  type GatewayMethodHook,
} from '../webui/openclaw-gateway.js';
import { type ConfigAgentes, EnrutadorAgentes } from './bindings.js';

export interface CanalReal {
  /** Nombre del adaptador (`Inbound.channel`): telegram, correo, whatsapp, signal… */
  name: string;
  account: string;
  ready: boolean;
}

export interface IntegracionDeps {
  config: ConfigAgentes;
  /**
   * Turno del core en una sesión: el mismo chat del panel/Telegram, con su
   * Gate, su memoria por ámbito y su registro de sesiones. `sessionKey`
   * ausente o `agent:main:main` = hilo principal del dueño.
   */
  chat(text: string, opts: { sessionKey: string; signal?: AbortSignal }): Promise<{ text: string }>;
  /** Sesiones del core (SessionStore) para `multiagent.sessions`. */
  sessions?(query?: string): unknown | Promise<unknown>;
  /** Broker de aprobaciones real: la Gate de los nodos pregunta aquí. */
  approvals: ApprovalBroker;
  /** Adaptadores de canal reales ya registrados en el daemon. */
  canalesReales?: CanalReal[];
  /** Sandbox de shell disponible en esta máquina (política de canales). */
  sandboxDisponible?: boolean;
  ahora?: () => number;
}

/** Canal real → canal oficial del SDK. WhatsApp aquí es la Cloud API de Meta. */
const CANAL_OFICIAL_DE: Record<string, CanalOficial> = {
  telegram: 'telegram',
  correo: 'correo',
  whatsapp: 'whatsapp-cloud',
  webchat: 'webchat',
  panel: 'webchat',
};

const DOC_CANAL: Record<CanalOficial, string> = {
  telegram: 'https://core.telegram.org/bots/api',
  'whatsapp-cloud': 'https://developers.facebook.com/docs/whatsapp/cloud-api',
  slack: 'https://api.slack.com/',
  discord: 'https://discord.com/developers/docs/intro',
  correo: 'https://www.rfc-editor.org/rfc/rfc9051',
  matrix: 'https://spec.matrix.org/latest/',
  webchat: 'https://developer.mozilla.org/en-US/docs/Web/API/WebSockets_API',
};

const ENTRYPOINT_CANAL: Record<string, string> = {
  telegram: 'src/channels/telegram.ts',
  correo: 'src/channels/email.ts',
  whatsapp: 'src/channels/whatsapp.ts',
  webchat: 'src/webui/openclaw-gateway.ts',
};

const MAX_RESULTADO_NODO_BYTES = 512 * 1024;

function esObjeto(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function texto(v: unknown): string {
  return typeof v === 'string' ? v.trim() : '';
}

function invalido(mensaje: string): GatewayMethodError {
  return new GatewayMethodError('INVALID_REQUEST', mensaje);
}

interface InvocacionPendiente {
  nodoId: string;
  connectionId: string;
  resolver: (datos: unknown) => void;
  rechazar: (error: Error) => void;
}

export class IntegracionOpenClaw {
  readonly enrutador: EnrutadorAgentes;
  readonly canvas = new CanvasStore();
  readonly lanes = new LaneQueue();
  readonly pairing: PairingNodos;
  readonly nodos: RegistroNodos;
  readonly plugins: RegistroPlugins;
  readonly subagentes: SubagentCoordinator;
  readonly #deps: IntegracionDeps;
  readonly #pendientes = new Map<string, InvocacionPendiente>();
  readonly #canalesNoOficiales: CanalReal[] = [];
  readonly #sandbox: boolean;

  constructor(deps: IntegracionDeps) {
    this.#deps = deps;
    this.#sandbox = deps.sandboxDisponible ?? false;
    this.enrutador = new EnrutadorAgentes(deps.config);
    this.pairing = new PairingNodos(deps.ahora ? { ahora: deps.ahora } : {});
    this.nodos = new RegistroNodos({
      pairing: this.pairing,
      ...(deps.ahora ? { ahora: deps.ahora } : {}),
      // La Gate real: broker compartido con panel y exec.approval.*.
      // Una vez o denegar, nunca «Siempre»: cada invocación sensible
      // pregunta por esa acción exacta y el timeout deniega.
      aprobadorGate: async (solicitud) => {
        const approval = deps.approvals.register({
          tool: `nodo:${solicitud.comando}`,
          reason: solicitud.descripcion,
          question:
            `¿Permito ${solicitud.comando} en el nodo «${solicitud.nombreNodo}» ` +
            `(${solicitud.nodoId})? ${solicitud.descripcion}. ` +
            `Parámetros: ${JSON.stringify(solicitud.params).slice(0, 400)}`,
          onceOnly: true,
          resolve: () => {},
        });
        const decision = await deps.approvals.wait(approval.id);
        return decision === 'once';
      },
    });
    this.plugins = new RegistroPlugins({
      sandboxDisponible: this.#sandbox,
      log: (mensaje) => log.info(mensaje),
    });
    this.subagentes = new SubagentCoordinator({
      runner: async ({ sessionKey, task, signal }) => {
        const respuesta = await this.#turno(sessionKey, task, signal);
        return {
          text: respuesta.text,
          // Estimación honesta de tokens (caracteres/4): el presupuesto se
          // liquida contra ella; las herramientas del turno ya pasaron por
          // la Gate del core y no se cuentan dos veces aquí.
          usage: { tokens: Math.ceil((task.length + respuesta.text.length) / 4), toolCalls: 0 },
        };
      },
    });
  }

  /**
   * Registra los adaptadores reales en el SDK de canales y los activa.
   * El arranque del transporte sigue siendo de `ChannelRegistry`; aquí solo
   * entra el descriptor oficial para que la política juzgue sobre él. Un
   * canal no oficial no se registra: queda anotado como fuera del cimiento.
   */
  async registrarCanalesReales(canales: CanalReal[]): Promise<void> {
    const vistos = new Set<string>();
    for (const canal of [...canales, { name: 'webchat', account: 'panel', ready: true }]) {
      const oficial = CANAL_OFICIAL_DE[canal.name];
      if (!oficial) {
        if (!this.#canalesNoOficiales.some((c) => c.name === canal.name)) {
          this.#canalesNoOficiales.push(canal);
          log.warn('canal fuera del cimiento oficial: la política le deniega lo privilegiado', {
            channel: canal.name,
          });
        }
        continue;
      }
      if (vistos.has(oficial)) continue;
      vistos.add(oficial);
      const id = `${oficial}-integrado`;
      if (this.plugins.obtener(id)) continue;
      const entrypoint = ENTRYPOINT_CANAL[canal.name] ?? 'src/channels/registry.ts';
      this.plugins.registrar({
        id,
        nombre: `Canal ${oficial} integrado`,
        version: '1.0.0',
        apiVersion: 1,
        tipo: 'canal',
        descripcion: `Adaptador real de Asistenta para ${oficial} (${canal.account}).`,
        licencia: 'MIT',
        // Descriptor integrado, sin código de terceros que verificar: la
        // huella identifica el descriptor, no un paquete descargado.
        sha256: createHash('sha256')
          .update(`asistenta-integrado:${id}:${entrypoint}`)
          .digest('hex'),
        entrypoint,
        capacidades: [
          'canal.recibir',
          'canal.enviar',
          ...(oficial === 'telegram' || oficial === 'webchat' ? ['canal.botones'] : []),
          ...(canalPuedeAprobar(oficial, true) ? ['canal.aprobaciones'] : []),
          'memoria.leer',
        ],
        canal: {
          id: oficial,
          transporte: CANALES_OFICIALES[oficial],
          documentacion: DOC_CANAL[oficial],
          multicuenta: true,
          peers: ['dm', 'grupo', 'hilo'],
        },
        requiereSandbox: false,
      });
      await this.plugins.activar(id);
    }
  }

  /** Agentes para `agents.list`/health del gateway: los reales, ni uno más. */
  agentesGateway(): { defaultId: string; agents: { id: string; name: string }[] } {
    return {
      defaultId: this.enrutador.defaultAgentId,
      agents: this.enrutador
        .agentes()
        .map((a) => ({ id: a.id, name: a.id === 'main' ? 'Asistenta' : a.id })),
    };
  }

  /** Política de canales sobre un plugin real (o denegación si no es oficial). */
  politicaCanal(input: {
    canal: string;
    capacidad: CapacidadPlugin;
    solicitante: 'dueno' | 'peer' | 'sistema';
  }): Veredicto {
    const oficial = CANAL_OFICIAL_DE[input.canal];
    const plugin = oficial ? this.plugins.pluginActivoDeCanal(oficial) : undefined;
    if (!plugin) {
      return {
        decision: 'denegar',
        motivos: [
          oficial
            ? `el canal «${input.canal}» no tiene plugin activo en el SDK`
            : `canal «${input.canal}» no oficial: no es cimiento admisible`,
        ],
      };
    }
    return evaluarAccion({
      plugin,
      capacidad: input.capacidad,
      canal: oficial,
      solicitante: input.solicitante,
      sandboxDisponible: this.#sandbox,
    });
  }

  /** Turno del core en serie por sesión (lanes): nunca dos a la vez en la misma. */
  #turno(sessionKey: string, text: string, signal?: AbortSignal): Promise<{ text: string }> {
    return this.lanes.enqueue(sessionKey, () =>
      this.#deps.chat(text, { sessionKey, ...(signal ? { signal } : {}) }),
    );
  }

  #exigirSesion(sessionKey: string): string {
    if (!parseSessionKey(sessionKey) || !this.enrutador.agenteDeSesion(sessionKey)) {
      throw invalido(`sessionKey no válida o de un agente desconocido: ${sessionKey}`);
    }
    return sessionKey;
  }

  /** Estado Canvas para el panel web (misma sesión y store que el gateway). */
  canvasEstado(sessionKey: string): unknown {
    const sesion = this.#exigirSesion(sessionKey);
    return this.canvas.get(sesion) ?? null;
  }

  /**
   * Acción Canvas desde el panel web: mismo camino que `canvas.action` del
   * gateway (declarada, idempotente y turno real del core con su Gate).
   */
  async canvasAccion(body: Record<string, unknown>): Promise<unknown> {
    const hook = this.#hooksCanvas().find((h) => h.method === 'canvas.action');
    if (!hook) throw invalido('Canvas no disponible');
    return hook.handle(body, {
      connectionId: 'panel-web',
      clientId: 'panel',
      mode: 'operator',
      scopes: ['operator.write'],
      emit: () => {},
      broadcast: () => {},
      onClose: () => {},
    });
  }

  /** Métodos del gateway, agrupados. Solo lo que este servicio atiende. */
  gatewayHooks(): GatewayExtensionHooks {
    return {
      canvas: this.#hooksCanvas(),
      nodes: this.#hooksNodos(),
      multiagent: this.#hooksMultiagente(),
      channels: this.#hooksCanales(),
    };
  }

  #hooksCanvas(): GatewayMethodHook[] {
    const aplicar = (params: Readonly<Record<string, unknown>>, ctx: GatewayHookContext) => {
      const sessionKey = this.#exigirSesion(texto(params.sessionKey));
      const resultado = this.canvas.apply({ ...params, sessionKey });
      if (!resultado.ok) {
        throw new GatewayMethodError('INVALID_REQUEST', resultado.error, {
          path: resultado.path,
          ...(resultado.stale ? { stale: true } : {}),
        });
      }
      ctx.broadcast('canvas.changed', { sessionKey, state: resultado.state });
      return { state: resultado.state };
    };
    return [
      {
        method: 'canvas.get',
        scope: 'operator.read',
        capabilities: ['canvas'],
        handle: (params) => {
          const sessionKey = this.#exigirSesion(texto(params.sessionKey));
          return { state: this.canvas.get(sessionKey) ?? null };
        },
      },
      {
        method: 'canvas.present',
        scope: 'operator.write',
        events: ['canvas.changed'],
        capabilities: ['canvas'],
        handle: (params, ctx) => aplicar({ type: 'canvas.present', version: 1, ...params }, ctx),
      },
      {
        method: 'canvas.patch',
        scope: 'operator.write',
        events: ['canvas.changed'],
        capabilities: ['canvas'],
        handle: (params, ctx) => aplicar({ type: 'canvas.patch', version: 1, ...params }, ctx),
      },
      {
        method: 'canvas.dismiss',
        scope: 'operator.write',
        events: ['canvas.changed'],
        capabilities: ['canvas'],
        handle: (params, ctx) => aplicar({ type: 'canvas.dismiss', version: 1, ...params }, ctx),
      },
      {
        method: 'canvas.action',
        scope: 'operator.write',
        events: ['canvas.action'],
        capabilities: ['canvas'],
        handle: async (params, ctx) => {
          const sessionKey = this.#exigirSesion(texto(params.sessionKey));
          const resultado = this.canvas.dispatchAction({
            type: 'canvas.action',
            version: 1,
            ...params,
            sessionKey,
          });
          if (!resultado.ok) {
            throw new GatewayMethodError('INVALID_REQUEST', resultado.error, {
              path: resultado.path,
            });
          }
          const { event } = resultado;
          ctx.broadcast('canvas.action', {
            sessionKey,
            event,
            duplicate: resultado.duplicate === true,
          });
          if (resultado.duplicate) return { event, duplicate: true };
          // La pulsación corre un turno real en esa sesión: el agente ve la
          // acción declarada y su payload tipado, nada más.
          const respuesta = await this.#turno(
            sessionKey,
            `[Canvas] El usuario pulsó «${event.action.label}» (${event.action.id}) ` +
              `en el panel ${event.panelId}. Datos: ${JSON.stringify(event.payload)}`,
          );
          return { event, reply: respuesta.text };
        },
      },
    ];
  }

  #hooksNodos(): GatewayMethodHook[] {
    const conErrorNodo = async <T>(fn: () => T | Promise<T>): Promise<T> => {
      try {
        return await fn();
      } catch (error) {
        if (error instanceof ErrorNodo) {
          throw new GatewayMethodError('INVALID_REQUEST', error.message, { code: error.codigo });
        }
        throw error;
      }
    };
    return [
      {
        method: 'nodes.list',
        scope: 'operator.read',
        capabilities: ['nodes'],
        handle: () => ({
          nodes: this.nodos.listar().map((n) => ({
            ...n,
            disponible: this.nodos.disponible(n.nodoId),
          })),
          grants: this.pairing.listarGrants(),
        }),
      },
      {
        method: 'nodes.pairing.create',
        scope: 'operator.write',
        capabilities: ['nodes'],
        handle: (params) =>
          conErrorNodo(() => {
            const scopes = Array.isArray(params.scopes)
              ? params.scopes.filter(esScopeNodo)
              : ([] as ScopeNodo[]);
            if (scopes.length === 0) throw invalido('nodes.pairing.create: faltan scopes');
            return this.pairing.emitirCodigo(scopes);
          }),
      },
      {
        method: 'nodes.pairing.redeem',
        scope: 'operator.write',
        capabilities: ['nodes'],
        handle: (params) =>
          conErrorNodo(() => {
            const scopes = Array.isArray(params.scopes)
              ? params.scopes.filter(esScopeNodo)
              : undefined;
            return this.pairing.canjear(texto(params.codigo), texto(params.nodoId), scopes);
          }),
      },
      {
        method: 'nodes.hello',
        scope: 'operator.write',
        events: ['nodes.invoke'],
        capabilities: ['nodes'],
        handle: (params, ctx) =>
          conErrorNodo(() => {
            const hello = parseMensajeNodo({ tipo: 'hello', v: 1, ...params });
            if (hello.tipo !== 'hello') throw invalido('nodes.hello: mensaje no válido');
            const nodo = this.nodos.registrar(hello, texto(params.token), (invocacion, signal) =>
              this.#entregarInvocacion(invocacion, signal, ctx),
            );
            // Si la conexión cae, el nodo deja de estar presente y sus
            // invocaciones en vuelo se rechazan: nada queda colgado.
            ctx.onClose(() => {
              this.nodos.desregistrar(hello.nodoId);
              for (const [id, pendiente] of [...this.#pendientes]) {
                if (pendiente.connectionId === ctx.connectionId) {
                  this.#pendientes.delete(id);
                  pendiente.rechazar(new Error('el nodo se desconectó'));
                }
              }
            });
            return { node: nodo };
          }),
      },
      {
        method: 'nodes.heartbeat',
        scope: 'operator.write',
        capabilities: ['nodes'],
        handle: (params) =>
          conErrorNodo(() => {
            const mensaje = parseMensajeNodo({ tipo: 'heartbeat', v: 1, ...params });
            if (mensaje.tipo !== 'heartbeat') throw invalido('nodes.heartbeat: mensaje no válido');
            return { ok: this.nodos.heartbeat(mensaje.nodoId) };
          }),
      },
      {
        method: 'nodes.result',
        scope: 'operator.write',
        capabilities: ['nodes'],
        handle: (params, ctx) =>
          conErrorNodo(() => {
            const mensaje = parseMensajeNodo({ tipo: 'result', v: 1, ...params });
            if (mensaje.tipo !== 'result') throw invalido('nodes.result: mensaje no válido');
            const pendiente = this.#pendientes.get(mensaje.invocacionId);
            if (!pendiente || pendiente.connectionId !== ctx.connectionId) {
              throw invalido('nodes.result: invocación desconocida para esta conexión');
            }
            this.#pendientes.delete(mensaje.invocacionId);
            if (mensaje.ok) {
              const bytes = Buffer.byteLength(JSON.stringify(mensaje.datos ?? null), 'utf8');
              if (bytes > MAX_RESULTADO_NODO_BYTES) {
                pendiente.rechazar(new Error('resultado del nodo demasiado grande'));
              } else {
                pendiente.resolver(mensaje.datos);
              }
            } else {
              pendiente.rechazar(new Error(mensaje.error ?? 'el nodo devolvió un error'));
            }
            return { ok: true };
          }),
      },
      {
        method: 'nodes.invoke',
        scope: 'operator.write',
        capabilities: ['nodes'],
        handle: (params) =>
          conErrorNodo(() => {
            const comando = texto(params.comando);
            if (!esComandoNodo(comando)) throw invalido(`comando de nodo desconocido: ${comando}`);
            return this.nodos.invocar({
              nodoId: texto(params.nodoId),
              comando: comando as NombreComandoNodo,
              params: esObjeto(params.params) ? params.params : {},
              idempotencyKey: texto(params.idempotencyKey),
              ...(typeof params.timeoutMs === 'number' ? { timeoutMs: params.timeoutMs } : {}),
              ...(params.sensible === true ? { sensible: true } : {}),
            });
          }),
      },
      {
        method: 'nodes.revoke',
        scope: 'operator.write',
        capabilities: ['nodes'],
        handle: (params) => {
          const nodoId = texto(params.nodoId);
          const grantId = texto(params.grantId);
          return {
            revocados: nodoId
              ? this.pairing.revocarNodo(nodoId)
              : grantId && this.pairing.revocar(grantId)
                ? 1
                : 0,
          };
        },
      },
    ];
  }

  /** Entrega una invocación al nodo por su conexión del gateway y espera su result. */
  #entregarInvocacion(
    invocacion: InvocacionNodo,
    signal: AbortSignal,
    ctx: GatewayHookContext,
  ): Promise<unknown> {
    return new Promise<unknown>((resolver, rechazar) => {
      const pendiente: InvocacionPendiente = {
        nodoId: invocacion.nodoId,
        connectionId: ctx.connectionId,
        resolver,
        rechazar,
      };
      this.#pendientes.set(invocacion.invocacionId, pendiente);
      const alAbortar = () => {
        if (this.#pendientes.delete(invocacion.invocacionId)) {
          rechazar(new Error('invocación abortada (timeout o revocación)'));
        }
      };
      if (signal.aborted) {
        alAbortar();
        return;
      }
      signal.addEventListener('abort', alAbortar, { once: true });
      ctx.emit('nodes.invoke', invocacion);
    });
  }

  #hooksMultiagente(): GatewayMethodHook[] {
    return [
      {
        method: 'multiagent.agents',
        scope: 'operator.read',
        capabilities: ['multiagent'],
        handle: () => ({
          defaultId: this.enrutador.defaultAgentId,
          hayBindings: this.enrutador.hayBindings,
          agents: this.enrutador.agentes().map((a) => ({
            id: a.id,
            workspaceDir: a.workspaceDir,
            stateDir: a.stateDir,
            ...(a.toolsAllow ? { toolsAllow: a.toolsAllow } : {}),
            ...(a.toolsDeny ? { toolsDeny: a.toolsDeny } : {}),
            ...(a.model ? { model: a.model } : {}),
            sessionKey: this.enrutador.sessionKeyPrincipal(a.id),
          })),
        }),
      },
      {
        method: 'multiagent.resolve',
        scope: 'operator.read',
        capabilities: ['multiagent'],
        handle: (params) => {
          const resolucion = this.enrutador.resolver({
            canal: texto(params.canal) || 'webchat',
            cuentaId: texto(params.cuentaId) || '*',
            peerId: texto(params.peerId),
            peerTipo: (texto(params.peerTipo) || 'dm') as 'dm' | 'grupo' | 'canal' | 'hilo',
          });
          return resolucion.ok
            ? { ok: true, agentId: resolucion.agent.id, sessionKey: resolucion.sessionKey }
            : { ok: false, motivo: resolucion.motivo, detalle: resolucion.detalle };
        },
      },
      {
        method: 'multiagent.sessions',
        scope: 'operator.read',
        capabilities: ['multiagent'],
        handle: async (params) => ({
          sessions: this.#deps.sessions
            ? await this.#deps.sessions(texto(params.search) || undefined)
            : [],
          lanes: this.lanes.stats(),
          agents: this.agentesGateway(),
        }),
      },
      {
        method: 'multiagent.chat',
        scope: 'operator.write',
        capabilities: ['multiagent'],
        handle: async (params) => {
          const sessionKey = this.#exigirSesion(texto(params.sessionKey));
          const text = texto(params.text) || texto(params.message);
          if (!text) throw invalido('multiagent.chat: falta text');
          const respuesta = await this.#turno(sessionKey, text);
          return { sessionKey, reply: respuesta.text };
        },
      },
      {
        method: 'multiagent.spawn',
        scope: 'operator.write',
        events: ['multiagent.announced'],
        capabilities: ['multiagent'],
        handle: (params, ctx) => {
          const parentSessionKey = this.#exigirSesion(texto(params.parentSessionKey));
          const task = texto(params.task);
          if (!task) throw invalido('multiagent.spawn: falta task');
          const budget = esObjeto(params.budget) ? params.budget : {};
          const { record, done } = this.subagentes.spawn({
            parentSessionKey,
            task,
            ...(texto(params.label) ? { label: texto(params.label) } : {}),
            budget: {
              maxTokens: typeof budget.maxTokens === 'number' ? budget.maxTokens : 20_000,
              maxToolCalls: typeof budget.maxToolCalls === 'number' ? budget.maxToolCalls : 20,
              ...(typeof budget.timeoutMs === 'number' ? { timeoutMs: budget.timeoutMs } : {}),
            },
          });
          void done.then((final) => {
            ctx.broadcast('multiagent.announced', {
              parentSessionKey,
              childSessionKey: final.sessionKey,
              childId: final.id,
              status: final.status,
              text: final.resultText ?? final.error ?? final.status,
              usage: final.usage,
            });
          });
          return { record };
        },
      },
      {
        method: 'multiagent.children',
        scope: 'operator.read',
        capabilities: ['multiagent'],
        handle: (params) => ({
          children: this.subagentes.childrenOf(this.#exigirSesion(texto(params.parentSessionKey))),
        }),
      },
      {
        method: 'multiagent.announcements',
        scope: 'operator.read',
        capabilities: ['multiagent'],
        handle: (params) => ({
          announcements: this.subagentes.drainAnnouncements(
            this.#exigirSesion(texto(params.parentSessionKey)),
          ),
        }),
      },
    ];
  }

  #hooksCanales(): GatewayMethodHook[] {
    return [
      {
        method: 'channels.list',
        scope: 'operator.read',
        capabilities: ['channels'],
        handle: () => ({
          plugins: this.plugins.listar().map((p) => ({
            id: p.manifiesto.id,
            canal: p.manifiesto.canal?.id,
            estado: p.estado,
            concedidas: [...p.concedidas],
          })),
          noOficiales: this.#canalesNoOficiales.map((c) => ({
            canal: c.name,
            cuenta: c.account,
            oficial: false,
            motivo:
              'sin API oficial de bot: fuera del cimiento, la política deniega lo privilegiado',
          })),
        }),
      },
      {
        method: 'channels.policy',
        scope: 'operator.read',
        capabilities: ['channels'],
        handle: (params) => {
          const capacidad = texto(params.capacidad) as CapacidadPlugin;
          const solicitante = texto(params.solicitante);
          return this.politicaCanal({
            canal: texto(params.canal),
            capacidad,
            solicitante:
              solicitante === 'peer' || solicitante === 'sistema' ? solicitante : 'dueno',
          });
        },
      },
    ];
  }
}
