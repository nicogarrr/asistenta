/**
 * Protocolo de nodos: un aparato emparejado (móvil, reloj, altavoz, otro
 * ordenador…) se anuncia con las capacidades que sabe ejecutar y el núcleo
 * le invoca comandos concretos. Ideas de diseño tomadas de sistemas de
 * nodos con pairing tipo OpenClaw (MIT) y reimplementadas aquí desde cero,
 * sin copiar código ni marca: catálogo cerrado de capacidades, comandos con
 * sensibilidad declarada y mensajes versionados validados antes de tocar
 * nada.
 *
 * Este módulo es solo el contrato: no abre sockets ni conoce el transporte.
 * Quien transporte (WebSocket local, Tailscale, BLE…) pasa los mensajes ya
 * parseados por `parseMensajeNodo` y entrega las invocaciones al manejador
 * del nodo (ver registro.ts). La identidad persistente del aparato sigue
 * siendo `src/dispositivos/registro.ts`; aquí vive la sesión del nodo y los
 * scopes que esa sesión puede ejercer (ver pairing.ts).
 */

/** Versión del protocolo en el cable. Subirla exige compatibilidad explícita. */
export const VERSION_PROTOCOLO_NODOS = 1;

/** Capacidades que un nodo puede anunciar. Añadir una es añadirla aquí. */
export type CapacidadNodo =
  | 'talk' // hablar y escuchar por el aparato
  | 'camera' // foto/clip con su cámara
  | 'screen' // captura/grabación de su pantalla
  | 'location' // su ubicación
  | 'notifications' // enviar y leer notificaciones
  | 'canvas' // pintar una superficie visual
  | 'device'; // datos y acciones del propio aparato

export const CAPACIDADES_NODO: readonly CapacidadNodo[] = [
  'talk',
  'camera',
  'screen',
  'location',
  'notifications',
  'canvas',
  'device',
];

export interface ComandoNodo {
  capacidad: CapacidadNodo;
  /**
   * Sensible = toca micrófono, cámara, pantalla, ubicación, contenido
   * privado o produce un efecto visible fuera. Invocarlo exige aprobación
   * de la Gate (fail-closed, ver registro.ts); el llamante puede escalar un
   * comando normal a sensible, nunca rebajar uno sensible.
   */
  sensible: boolean;
  descripcion: string;
}

/**
 * Catálogo cerrado de comandos. Un nodo solo puede anunciar capacidades de
 * aquí y el núcleo solo puede invocar comandos de aquí: nada de comandos
 * libres inventados por el aparato o por el modelo.
 */
export const COMANDOS_NODO = {
  'talk.speak': {
    capacidad: 'talk',
    sensible: false,
    descripcion: 'Decir un texto por el altavoz del nodo',
  },
  'talk.listen': {
    capacidad: 'talk',
    sensible: true,
    descripcion: 'Escuchar por el micrófono del nodo y devolver la transcripción',
  },
  'camera.snapshot': {
    capacidad: 'camera',
    sensible: true,
    descripcion: 'Hacer una foto con la cámara del nodo',
  },
  'camera.clip': {
    capacidad: 'camera',
    sensible: true,
    descripcion: 'Grabar un clip corto con la cámara del nodo',
  },
  'screen.snapshot': {
    capacidad: 'screen',
    sensible: true,
    descripcion: 'Capturar la pantalla del nodo',
  },
  'screen.record': {
    capacidad: 'screen',
    sensible: true,
    descripcion: 'Grabar la pantalla del nodo unos segundos',
  },
  'location.get': {
    capacidad: 'location',
    sensible: true,
    descripcion: 'Obtener la ubicación actual del nodo',
  },
  'notifications.send': {
    capacidad: 'notifications',
    sensible: false,
    descripcion: 'Mostrar una notificación en el nodo',
  },
  'notifications.list': {
    capacidad: 'notifications',
    sensible: true,
    descripcion: 'Leer las notificaciones recientes del nodo',
  },
  'canvas.present': {
    capacidad: 'canvas',
    sensible: false,
    descripcion: 'Pintar una superficie (texto/HTML acotado) en el nodo',
  },
  'canvas.clear': {
    capacidad: 'canvas',
    sensible: false,
    descripcion: 'Limpiar la superficie pintada en el nodo',
  },
  'device.info': {
    capacidad: 'device',
    sensible: false,
    descripcion: 'Modelo, sistema, batería y red del nodo',
  },
  'device.vibrate': {
    capacidad: 'device',
    sensible: false,
    descripcion: 'Hacer vibrar el nodo',
  },
  'device.open-url': {
    capacidad: 'device',
    sensible: true,
    descripcion: 'Abrir una URL en el nodo',
  },
  'device.clipboard-read': {
    capacidad: 'device',
    sensible: true,
    descripcion: 'Leer el portapapeles del nodo',
  },
  'device.clipboard-write': {
    capacidad: 'device',
    sensible: true,
    descripcion: 'Escribir en el portapapeles del nodo',
  },
} as const satisfies Record<string, ComandoNodo>;

export type NombreComandoNodo = keyof typeof COMANDOS_NODO;

export const NOMBRES_COMANDO_NODO = Object.keys(COMANDOS_NODO) as NombreComandoNodo[];

export function esCapacidadNodo(valor: unknown): valor is CapacidadNodo {
  return typeof valor === 'string' && (CAPACIDADES_NODO as readonly string[]).includes(valor);
}

export function esComandoNodo(valor: unknown): valor is NombreComandoNodo {
  return typeof valor === 'string' && Object.hasOwn(COMANDOS_NODO, valor);
}

/**
 * Scope de pairing: una capacidad entera (`camera`) o un comando concreto
 * (`camera.snapshot`). El scope de comando es el de mínimo privilegio; el de
 * capacidad cubre todos sus comandos, también los sensibles (que además
 * siguen pasando por la Gate en cada invocación).
 */
export type ScopeNodo = CapacidadNodo | NombreComandoNodo;

export function esScopeNodo(valor: unknown): valor is ScopeNodo {
  return esCapacidadNodo(valor) || esComandoNodo(valor);
}

/** ¿Los scopes concedidos cubren este comando? */
export function scopesCubrenComando(
  scopes: readonly ScopeNodo[],
  comando: NombreComandoNodo,
): boolean {
  const capacidad = COMANDOS_NODO[comando].capacidad;
  return scopes.includes(comando) || scopes.includes(capacidad);
}

/** ¿Los scopes concedidos cubren anunciar esta capacidad? */
export function scopesCubrenCapacidad(
  scopes: readonly ScopeNodo[],
  capacidad: CapacidadNodo,
): boolean {
  if (scopes.includes(capacidad)) return true;
  // Un scope de comando concreto basta para anunciar la capacidad, pero el
  // registro solo dejará invocar los comandos cubiertos, uno a uno.
  return scopes.some((s) => esComandoNodo(s) && COMANDOS_NODO[s].capacidad === capacidad);
}

export type CodigoErrorNodo =
  | 'mensaje-invalido'
  | 'version-no-soportada'
  | 'capacidad-desconocida'
  | 'comando-desconocido'
  | 'scope-invalido'
  | 'sin-scope'
  | 'pairing-invalido'
  | 'pairing-caducado'
  | 'pairing-quemado'
  | 'grant-invalido'
  | 'grant-caducado'
  | 'grant-revocado'
  | 'nodo-no-registrado'
  | 'nodo-no-disponible'
  | 'gate-denegado'
  | 'timeout'
  | 'idempotencia-conflicto'
  | 'params-invalidos'
  | 'error-nodo';

export class ErrorNodo extends Error {
  readonly codigo: CodigoErrorNodo;
  constructor(codigo: CodigoErrorNodo, mensaje: string) {
    super(mensaje);
    this.name = 'ErrorNodo';
    this.codigo = codigo;
  }
}

/** Id de nodo: estable por aparato, sin espacios ni sorpresas en logs/URLs. */
const PATRON_ID_NODO = /^[A-Za-z0-9][A-Za-z0-9._-]{2,63}$/;

export function esIdNodoValido(valor: unknown): valor is string {
  return typeof valor === 'string' && PATRON_ID_NODO.test(valor);
}

export interface HelloNodo {
  tipo: 'hello';
  v: typeof VERSION_PROTOCOLO_NODOS;
  nodoId: string;
  nombre: string;
  plataforma: string;
  capacidades: CapacidadNodo[];
}

export interface HeartbeatNodo {
  tipo: 'heartbeat';
  v: typeof VERSION_PROTOCOLO_NODOS;
  nodoId: string;
}

export interface ResultadoNodo {
  tipo: 'result';
  v: typeof VERSION_PROTOCOLO_NODOS;
  invocacionId: string;
  ok: boolean;
  /** Resultado del comando si ok; mensaje de error del nodo si no. */
  datos?: unknown;
  error?: string;
}

export type MensajeNodo = HelloNodo | HeartbeatNodo | ResultadoNodo;

function esObjeto(valor: unknown): valor is Record<string, unknown> {
  return typeof valor === 'object' && valor !== null && !Array.isArray(valor);
}

function textoAcotado(valor: unknown, max: number): string | null {
  if (typeof valor !== 'string') return null;
  const limpio = valor.trim();
  return limpio.length > 0 && limpio.length <= max ? limpio : null;
}

/**
 * Valida un mensaje entrante del transporte. Todo lo que no encaje en el
 * contrato se rechaza con ErrorNodo: un nodo (o quien suplante el cable) no
 * puede colar tipos, capacidades ni versiones que el núcleo no espera.
 */
export function parseMensajeNodo(crudo: unknown): MensajeNodo {
  if (!esObjeto(crudo)) {
    throw new ErrorNodo('mensaje-invalido', 'El mensaje del nodo no es un objeto.');
  }
  if (crudo.v !== VERSION_PROTOCOLO_NODOS) {
    throw new ErrorNodo(
      'version-no-soportada',
      `Versión de protocolo no soportada: ${String(crudo.v)} (esperada ${VERSION_PROTOCOLO_NODOS}).`,
    );
  }
  const v = VERSION_PROTOCOLO_NODOS;
  switch (crudo.tipo) {
    case 'hello': {
      if (!esIdNodoValido(crudo.nodoId)) {
        throw new ErrorNodo('mensaje-invalido', 'hello sin nodoId válido.');
      }
      const nombre = textoAcotado(crudo.nombre, 80);
      const plataforma = textoAcotado(crudo.plataforma, 40);
      if (!nombre || !plataforma) {
        throw new ErrorNodo('mensaje-invalido', 'hello sin nombre/plataforma válidos.');
      }
      if (!Array.isArray(crudo.capacidades) || crudo.capacidades.length === 0) {
        throw new ErrorNodo('mensaje-invalido', 'hello sin capacidades.');
      }
      const capacidades: CapacidadNodo[] = [];
      for (const c of crudo.capacidades) {
        if (!esCapacidadNodo(c)) {
          throw new ErrorNodo('capacidad-desconocida', `Capacidad desconocida: ${String(c)}.`);
        }
        if (!capacidades.includes(c)) capacidades.push(c);
      }
      return { tipo: 'hello', v, nodoId: crudo.nodoId, nombre, plataforma, capacidades };
    }
    case 'heartbeat': {
      if (!esIdNodoValido(crudo.nodoId)) {
        throw new ErrorNodo('mensaje-invalido', 'heartbeat sin nodoId válido.');
      }
      return { tipo: 'heartbeat', v, nodoId: crudo.nodoId };
    }
    case 'result': {
      const invocacionId = textoAcotado(crudo.invocacionId, 128);
      if (!invocacionId || typeof crudo.ok !== 'boolean') {
        throw new ErrorNodo('mensaje-invalido', 'result sin invocacionId/ok válidos.');
      }
      const resultado: ResultadoNodo = { tipo: 'result', v, invocacionId, ok: crudo.ok };
      if ('datos' in crudo) resultado.datos = crudo.datos;
      if (typeof crudo.error === 'string') resultado.error = crudo.error.slice(0, 500);
      return resultado;
    }
    default:
      throw new ErrorNodo(
        'mensaje-invalido',
        `Tipo de mensaje desconocido: ${String(crudo.tipo)}.`,
      );
  }
}

/** Tope del JSON de params de una invocación: el cable no es un buzón. */
export const MAX_BYTES_PARAMS_NODO = 64 * 1024;

/**
 * JSON canónico (claves ordenadas) para huellas de idempotencia y para medir
 * params. Rechaza valores no serializables en vez de convertirlos en silencio.
 */
export function jsonCanonicoNodo(valor: unknown): string {
  const visto = new Set<object>();
  const canon = (v: unknown): unknown => {
    if (v === null || typeof v === 'string' || typeof v === 'boolean') return v;
    if (typeof v === 'number') {
      if (!Number.isFinite(v))
        throw new ErrorNodo('params-invalidos', 'Número no finito en params.');
      return v;
    }
    if (Array.isArray(v)) {
      if (visto.has(v))
        throw new ErrorNodo('params-invalidos', 'Params con referencias circulares.');
      visto.add(v);
      const salida = v.map(canon);
      visto.delete(v);
      return salida;
    }
    if (esObjeto(v)) {
      if (visto.has(v))
        throw new ErrorNodo('params-invalidos', 'Params con referencias circulares.');
      visto.add(v);
      const salida: Record<string, unknown> = {};
      for (const clave of Object.keys(v).sort()) salida[clave] = canon(v[clave]);
      visto.delete(v);
      return salida;
    }
    throw new ErrorNodo('params-invalidos', `Valor no serializable en params: ${typeof v}.`);
  };
  return JSON.stringify(canon(valor));
}

/** Valida params de invocación: objeto plano (o ausentes) y acotado. */
export function validarParamsNodo(params: unknown): Record<string, unknown> {
  if (params === undefined) return {};
  if (!esObjeto(params)) {
    throw new ErrorNodo('params-invalidos', 'Los params de un comando son un objeto.');
  }
  const json = jsonCanonicoNodo(params);
  if (Buffer.byteLength(json, 'utf8') > MAX_BYTES_PARAMS_NODO) {
    throw new ErrorNodo('params-invalidos', `Params por encima de ${MAX_BYTES_PARAMS_NODO} bytes.`);
  }
  return params;
}
