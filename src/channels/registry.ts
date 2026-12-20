import { EventEmitter } from 'node:events';
import { destinoDeEntrante, resolverAgenteConvergente } from '../canales/convergencia.js';
import type { BindingsAgente } from '../canales/registro.js';
import { log } from '../log.js';
import type { AgentRegistry } from '../multiagente/bindings.js';
import { capabilitiesFor } from './capabilities.js';
import { parseApprovalReply } from './gateway.js';
import type { MessageJournal } from './message-journal.js';
import type {
  ApprovalRequest,
  ChannelAdapter,
  ChannelHandlers,
  ChannelRegistryLike,
  Inbound,
  Outbound,
} from './types.js';

/**
 * Canales donde el journal decide dedup de entrantes: reentregan (webhook,
 * puente, sondeo) y su messageId es estable entre reinicios. Telegram ya
 * tiene su journal de updates y el canal QA renumera al arrancar: en esos
 * el journal solo apunta, no descarta.
 */
const JOURNAL_DEDUP_CHANNELS = new Set([
  'whatsapp',
  'signal',
  'correo',
  // Socket Mode / Gateway / sync reentregan tras reconectar y su id es
  // estable: sin dedup, una reconexión repetiría el turno del dueño.
  'slack',
  'discord',
  'matrix',
]);

/**
 * Adapter registry and the approval broker.
 *
 * Approvals are the one piece of cross-cutting state in the system, so it lives
 * here rather than in each adapter: a request raised by a local cron job has to be
 * answerable from Telegram, and vice versa. Keyed by request id, and every pending
 * request is cleared on expiry so nothing can await forever.
 */
export class ChannelRegistry implements ChannelRegistryLike {
  readonly #adapters = new Map<string, ChannelAdapter>();
  readonly #pending = new Map<string, ApprovalRequest>();
  readonly #events = new EventEmitter();
  readonly #journal?: MessageJournal;
  readonly #env: NodeJS.ProcessEnv;
  readonly #bindings?: BindingsAgente;
  readonly #agentes?: AgentRegistry;
  readonly #bindingsPermitirDefecto: boolean;
  #handlers: ChannelHandlers | null = null;

  constructor(
    opts: {
      journal?: MessageJournal;
      env?: NodeJS.ProcessEnv;
      /**
       * Bindings canal/cuenta/peer → agente (canales/convergencia.ts). Con
       * bindings configurados, cada entrante sale con `agenteId` resuelto y
       * una ambigüedad no enruta a nadie (fail-closed). Sin bindings, el
       * comportamiento de siempre: agente por defecto del daemon.
       */
      bindings?: BindingsAgente;
      agentes?: AgentRegistry;
      /** Sin binding, caer al agente por defecto multiagente en vez de denegar. */
      bindingsPermitirDefecto?: boolean;
    } = {},
  ) {
    this.#journal = opts.journal;
    this.#env = opts.env ?? process.env;
    this.#bindings = opts.bindings;
    this.#agentes = opts.agentes;
    this.#bindingsPermitirDefecto = opts.bindingsPermitirDefecto ?? false;
  }

  register(adapter: ChannelAdapter): void {
    // One adapter per (channel, account): a second one on the same credentials is
    // how you end up with a duplicate socket fighting over the same session.
    const key = `${adapter.name}:${adapter.account}`;
    if (this.#adapters.has(key)) {
      throw new Error(`adapter ${key} is already registered`);
    }
    this.#adapters.set(key, adapter);
    log.info('channel registered', { channel: adapter.name, account: adapter.account });
  }

  async startAll(handlers: ChannelHandlers): Promise<void> {
    this.#handlers = handlers;
    for (const adapter of this.#adapters.values()) await this.#startOne(adapter, handlers);
  }

  async #startOne(adapter: ChannelAdapter, handlers: ChannelHandlers): Promise<void> {
    const onTvButton = handlers.onTvButton?.bind(handlers);
    const onFuncionesButton = handlers.onFuncionesButton?.bind(handlers);
    const onUpdateButton = handlers.onUpdateButton?.bind(handlers);
    const onCompraButton = handlers.onCompraButton?.bind(handlers);
    const onConexionesButton = handlers.onConexionesButton?.bind(handlers);
    const onLocationUpdate = handlers.onLocationUpdate?.bind(handlers);
    await adapter.start({
      onMessage: (inbound) => this.#onInbound(handlers, inbound),
      onApprovalNeeded: (req) => this.dispatchApproval(req),
      onPollingLost: (channel, message) => handlers.onPollingLost?.(channel, message),
      onPollingRecovered: (channel) => handlers.onPollingRecovered?.(channel),
      // Los botones del mando de la tele (/tv) llegan por aquí. Antes este objeto
      // no los pasaba y el adaptador veía `onTvButton` vacío: cada pulsación
      // contestaba «Este botón ya no sirve» y no mandaba nada a la tele.
      onTvButton,
      onFuncionesButton,
      onUpdateButton,
      onCompraButton,
      onConexionesButton,
      onLocationUpdate,
      log: (level, msg, fields) => log[level](`[${adapter.name}] ${msg}`, fields ?? {}),
    });
    log.info('channel started', { channel: adapter.name });
  }

  /**
   * Puerta de entrada común: journal + dedup donde toca y respuestas de
   * aprobación por código (WhatsApp/Signal) consumidas aquí, sin abrir
   * turno. Un «APROBAR <id>» de un id que no está pendiente sí pasa al
   * agente: puede ser conversación, no una aprobación.
   */
  async #onInbound(handlers: ChannelHandlers, inbound: Inbound): Promise<void> {
    if (this.#journal) {
      const entry = {
        channel: inbound.channel,
        account: inbound.account,
        chatId: inbound.chatId,
        messageId: inbound.messageId,
        text: inbound.text,
      };
      if (JOURNAL_DEDUP_CHANNELS.has(inbound.channel)) {
        if (this.#journal.claimInbound(entry) === 'duplicado') {
          log.warn('mensaje duplicado descartado por el journal', {
            channel: inbound.channel,
            messageId: inbound.messageId,
          });
          return;
        }
      } else {
        this.#journal.recordInbound(entry);
      }
    }
    const reply = parseApprovalReply(inbound, this.#env);
    if (reply && this.#pending.has(reply.id)) {
      const ok = this.resolveApproval(reply.id, reply.approved);
      log.info('aprobación por código', {
        channel: inbound.channel,
        id: reply.id,
        approved: reply.approved,
        applied: ok,
      });
      return;
    }
    if (this.#bindings && this.#agentes) {
      const resolucion = resolverAgenteConvergente(
        this.#bindings,
        this.#agentes,
        destinoDeEntrante(inbound),
        { permitirDefecto: this.#bindingsPermitirDefecto },
      );
      if (!resolucion.ok) {
        // Fail-closed: con bindings configurados, un destino ambiguo o sin
        // binding no cae «al agente que sea»; se apunta y no abre turno.
        log.warn('mensaje sin agente por bindings; no enrutado', {
          channel: inbound.channel,
          chatId: inbound.chatId,
          motivo: resolucion.motivo,
          detalle: resolucion.detalle,
        });
        return;
      }
      inbound.agenteId = resolucion.agenteId;
    }
    await handlers.onMessage(inbound);
  }

  /**
   * Añade un canal con el daemon ya en marcha (sin reiniciar): lo registra y lo arranca con
   * los mismos manejadores que los demás. Si no arranca, no queda registrado a medias y el
   * error sube. Falla si aún no se ha hecho startAll o si ese (canal, cuenta) ya existe.
   * LÍMITES CONOCIDOS: (1) si addLive coincide con startAll en marcha, el canal podría arrancar
   * dos veces; hoy nada lo llama (sin cableado en cli.ts), así que quien lo cablee debe esperar
   * a startAll. (2) removeLive no limpia aprobaciones pendientes de ese canal.
   * Idea de Hermes Agent 1.0 (MIT, © 2025 Nous Research); implementación propia.
   */
  async addLive(adapter: ChannelAdapter): Promise<void> {
    const handlers = this.#handlers;
    if (!handlers) throw new Error('los canales aún no han arrancado: usa register y startAll');
    this.register(adapter);
    try {
      await this.#startOne(adapter, handlers);
    } catch (err) {
      this.#adapters.delete(`${adapter.name}:${adapter.account}`);
      await adapter.stop().catch(() => {});
      throw err;
    }
  }

  /** Quita un canal en marcha: lo para y lo borra del registro. false si no existía. */
  async removeLive(name: string, account: string): Promise<boolean> {
    const key = `${name}:${account}`;
    const adapter = this.#adapters.get(key);
    if (!adapter) return false;
    this.#adapters.delete(key);
    await adapter.stop().catch((err) => log.warn('channel stop failed', { channel: name, err }));
    return true;
  }

  async stopAll(strict = false): Promise<void> {
    const results = await Promise.allSettled(
      [...this.#adapters.values()].map((a) => a.stop(strict)),
    );
    const failed = results.some((result) => result.status === 'rejected');
    if (strict && failed) throw new Error('No se pudo confirmar el cierre de todos los canales.');
    this.#adapters.clear();
  }

  get(name: string, account?: string): ChannelAdapter | undefined {
    if (account) return this.#adapters.get(`${name}:${account}`);
    for (const adapter of this.#adapters.values()) if (adapter.name === name) return adapter;
    return undefined;
  }

  all(): ChannelAdapter[] {
    return [...this.#adapters.values()];
  }

  /** Send to every ready adapter matching a channel name. */
  async broadcast(
    outbound: Omit<Outbound, 'channel' | 'account'> & { channel: string },
  ): Promise<void> {
    const targets = [...this.#adapters.values()].filter(
      (a) => a.name === outbound.channel && a.isReady(),
    );
    if (targets.length === 0) {
      log.warn('broadcast had no targets', { channel: outbound.channel, chatId: outbound.chatId });
      return;
    }
    await Promise.allSettled(
      targets.map((a) => a.send({ ...outbound, account: a.account } satisfies Outbound)),
    );
  }

  /**
   * Create a pending approval and auto-expire it. The returned promise is what the
   * gate awaits; a timeout resolves to "not approved" so the gate fails closed.
   */
  requestApproval(req: Omit<ApprovalRequest, 'resolve'>): Promise<boolean> {
    return new Promise<boolean>((resolvePromise) => {
      const entry: ApprovalRequest = { ...req, resolve: resolvePromise };
      this.#pending.set(req.id, entry);
      this.#events.emit('pending', req.id);

      const delay = Math.max(0, new Date(req.expiresAt).getTime() - Date.now());
      const timer = setTimeout(() => {
        if (this.#pending.delete(req.id)) {
          log.warn('approval expired', { id: req.id, tool: req.tool });
          resolvePromise(false);
        }
      }, delay);
      timer.unref();

      // The promise may resolve via resolveApproval before the timer fires.
      const originalResolve = entry.resolve;
      entry.resolve = (approved) => {
        clearTimeout(timer);
        this.#pending.delete(req.id);
        originalResolve(approved);
      };

      void this.dispatchApproval(entry);
    });
  }

  resolveApproval(id: string, approved: boolean): boolean {
    const entry = this.#pending.get(id);
    if (!entry) return false;
    // Tras suspender el PC el temporizador de caducidad llega tarde: un «sí»
    // pulsado después de expiresAt no vale, se trata como caducado.
    if (approved && isExpired(entry, Date.now())) {
      log.warn('approval expired', { id, tool: entry.tool });
      entry.resolve(false);
      return false;
    }
    entry.resolve(approved);
    return true;
  }

  pendingApprovals(): ReadonlyArray<Omit<ApprovalRequest, 'resolve'>> {
    const now = Date.now();
    return [...this.#pending.values()]
      .filter((e) => !isExpired(e, now))
      .map(({ resolve: _resolve, ...rest }) => rest);
  }

  onPendingChange(fn: (count: number) => void): void {
    this.#events.on('pending', () => fn(this.#pending.size));
  }

  /**
   * Offer an approval on every ready channel. Not best-effort in the sense of
   * "ignore failures": if no channel accepts it, the request simply waits for its
   * expiry, which is the correct outcome for a refused-by-inaction gate.
   */
  private async dispatchApproval(req: ApprovalRequest): Promise<void> {
    const ready = this.all().filter((a) => a.isReady());
    // Tabla de capacidades: el correo nunca aprueba. Un canal no catalogado
    // (QA, panel) se respeta como hasta ahora.
    const targets = ready.filter((a) => capabilitiesFor(a.name, this.#env)?.approvals !== 'nunca');
    if (targets.length === 0) {
      log.warn('approval requested with no approval-capable channel', {
        id: req.id,
        tool: req.tool,
        ready: ready.map((a) => a.name),
      });
      return;
    }
    await this.#handlers?.onApprovalNeeded?.(req);
  }
}

function isExpired(entry: Pick<ApprovalRequest, 'expiresAt'>, now: number): boolean {
  const at = new Date(entry.expiresAt).getTime();
  return Number.isFinite(at) && now >= at;
}
