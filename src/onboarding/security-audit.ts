/**
 * Auditoría de seguridad estilo `openclaw security audit`: mira la foto de
 * la configuración y devuelve hallazgos accionables en castellano, del más
 * grave al menos grave. No arregla nada por su cuenta y nunca imprime un
 * secreto: de cada token solo llega su veredicto (ver `assessToken`).
 *
 * Detecta, como mínimo:
 * - token débil o ausente con el gateway expuesto,
 * - host público (escuchar fuera de este PC),
 * - sandbox de la shell apagado,
 * - ejecución (exec/shell) sin pasar por la Gate de aprobaciones,
 * - allowlist vacía con canales encendidos (cualquiera podría hablarle).
 */
import type { ConfigSnapshot, TokenAssessment } from './types.js';
import { snapshotSeguro } from './types.js';

export type Severidad = 'critica' | 'alta' | 'media' | 'baja';

export interface Hallazgo {
  /** Código estable para tests y para enlazar con la documentación. */
  codigo:
    | 'token-debil'
    | 'token-ausente'
    | 'host-publico'
    | 'sandbox-off'
    | 'exec-sin-gate'
    | 'allowlist-vacia'
    | 'sin-dueno';
  severidad: Severidad;
  titulo: string;
  /** Qué pasa y por qué importa, en llano. */
  detalle: string;
  /** Qué hacer ahora mismo para cerrarlo. */
  accion: string;
}

const PALABRAS_DEBILES = new Set([
  'admin',
  'asistenta',
  'cambiame',
  'changeme',
  'clave',
  'default',
  'letmein',
  'openclaw',
  'password',
  'secreto',
  'secret',
  'test',
  'token',
]);

/**
 * Juzga un token sin conservarlo: quien llama pasa el valor una vez y solo
 * guarda el veredicto. Débil = menos de 24 caracteres, una sola clase de
 * caracteres, repetido/secuencial o palabra de diccionario.
 */
export function assessToken(valor: string | undefined | null): TokenAssessment {
  const token = (valor ?? '').trim();
  if (!token) return { presente: false, debil: false, motivo: '' };
  const debil = (motivo: string): TokenAssessment => ({ presente: true, debil: true, motivo });
  if (PALABRAS_DEBILES.has(token.toLowerCase())) {
    return debil('es una palabra predecible');
  }
  if (token.length < 24) return debil(`solo tiene ${token.length} caracteres (mínimo 24)`);
  const clases = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter((re) => re.test(token)).length;
  if (clases < 3) return debil('mezcla pocos tipos de caracteres');
  if (new Set(token).size < 10) return debil('repite casi siempre los mismos caracteres');
  if (
    /^(.)\1+$/.test(token) ||
    'abcdefghijklmnopqrstuvwxyz0123456789'.includes(token.toLowerCase())
  ) {
    return debil('es una secuencia predecible');
  }
  return { presente: true, debil: false, motivo: '' };
}

const HOSTS_LOCALES = new Set(['127.0.0.1', '::1', 'localhost']);

/** ¿El host escucha solo en este PC? `0.0.0.0`/`::`/vacío = toda la red. */
export function esHostLocal(host: string): boolean {
  const h = host
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '');
  return HOSTS_LOCALES.has(h) || h.endsWith('.localhost');
}

const ORDEN: Record<Severidad, number> = { critica: 0, alta: 1, media: 2, baja: 3 };

/** Auditoría completa sobre la foto de configuración. Nunca lanza. */
export function securityAudit(snapshot: ConfigSnapshot): Hallazgo[] {
  const hallazgos: Hallazgo[] = [];
  const { gateway, canales, ejecucion } = snapshot;
  const expuesto = !esHostLocal(gateway.host) || gateway.urlPublica === true;

  if (expuesto) {
    hallazgos.push({
      codigo: 'host-publico',
      severidad: gateway.token.presente && !gateway.token.debil ? 'alta' : 'critica',
      titulo: 'El gateway escucha fuera de este PC',
      detalle:
        `El panel/gateway está en «${gateway.host}:${gateway.puerto}»` +
        (gateway.urlPublica ? ' y además hay una URL pública' : '') +
        ': cualquiera en esa red puede intentar entrar, no solo tú desde este PC.',
      accion:
        'Déjalo en 127.0.0.1 (solo este PC) y, si necesitas entrar desde el móvil, ' +
        'usa tu red privada (p. ej. Tailscale) en vez de abrir el puerto a internet.',
    });
  }

  if (gateway.token.presente && gateway.token.debil) {
    hallazgos.push({
      codigo: 'token-debil',
      severidad: expuesto ? 'critica' : 'alta',
      titulo: 'El token del gateway es débil',
      detalle: `El token puesto ${gateway.token.motivo}: se puede adivinar probando.`,
      accion:
        'Genera uno largo y aleatorio (32+ caracteres mezclando letras, números y símbolos), ' +
        'guárdalo en la caja fuerte y reinicia el daemon. No lo pegues en el chat.',
    });
  } else if (!gateway.token.presente && expuesto) {
    hallazgos.push({
      codigo: 'token-ausente',
      severidad: 'critica',
      titulo: 'Gateway expuesto sin token',
      detalle: 'El gateway se alcanza desde fuera de este PC y no hay token que pedir.',
      accion:
        'Pon un token fuerte en la caja fuerte antes de exponerlo, o vuelve a 127.0.0.1 ' +
        'para que solo se pueda entrar desde este PC.',
    });
  }

  if (!ejecucion.execConGate) {
    hallazgos.push({
      codigo: 'exec-sin-gate',
      severidad: 'critica',
      titulo: 'La shell se ejecuta sin pasar por la Gate',
      detalle:
        'Los comandos corren sin tarjeta de aprobación: un mensaje o una web que convenza ' +
        'al modelo puede ejecutar lo que quiera en tu PC sin que lo veas.',
      accion:
        'Vuelve a poner la Gate delante de la shell: cada comando arriesgado debe pedirte ' +
        'aprobación con la acción exacta delante antes de correr.',
    });
  }

  if (ejecucion.sandbox !== 'docker') {
    hallazgos.push({
      codigo: 'sandbox-off',
      severidad: ejecucion.execConGate ? 'media' : 'alta',
      titulo: 'La shell no está aislada (sandbox apagado)',
      detalle:
        'Con `PA_SHELL_SANDBOX=off` cada comando corre en tu PC con tus archivos y tu red, ' +
        'aunque la Gate pida permiso antes.',
      accion:
        'Pon `PA_SHELL_SANDBOX=docker` para que la shell corra en un contenedor desechable ' +
        'sin red (ver docs/shell-sandbox.md). La Gate sigue preguntando igual.',
    });
  }

  const canalesExternos = canales.activos.filter((c) => c !== 'panel');
  if (canalesExternos.length > 0 && canales.allowlist === 0) {
    hallazgos.push({
      codigo: 'allowlist-vacia',
      severidad: 'alta',
      titulo: 'Canales encendidos con la allowlist vacía',
      detalle:
        `Hay canales activos (${canalesExternos.join(', ')}) pero nadie en la lista de ` +
        'permitidos: o no te atiende ni a ti, o el canal queda abierto a quien escriba.',
      accion:
        'Añade solo tu usuario a la allowlist (en Telegram: `pa vault set ' +
        'telegram:allowedUserIds <tu id>`) y comprueba que un desconocido no recibe respuesta.',
    });
  }

  if (canalesExternos.length > 0 && !canales.duenoIdentificado) {
    hallazgos.push({
      codigo: 'sin-dueno',
      severidad: 'media',
      titulo: 'Sin dueño identificado para aprobar',
      detalle:
        'Nadie está marcado como dueño: las acciones sensibles y los pagos no tienen un ' +
        'chat privado claro al que pedir aprobación.',
      accion:
        'Escribe a tu bot en privado y sigue la pista de `pa iniciar` para quedar como dueño; ' +
        'solo ese chat debe poder aprobar.',
    });
  }

  return hallazgos.sort((a, b) => ORDEN[a.severidad] - ORDEN[b.severidad]);
}

export interface ResumenAuditoria {
  hallazgos: Hallazgo[];
  /** Peor severidad encontrada, o `ninguna` si está limpio. */
  peor: Severidad | 'ninguna';
  /** 1 si hay algo crítico o alto (para scripts), 0 en caso contrario. */
  codigoSalida: 0 | 1;
}

export function resumenAuditoria(snapshot: ConfigSnapshot): ResumenAuditoria {
  const hallazgos = securityAudit(snapshot);
  const peor = hallazgos[0]?.severidad ?? 'ninguna';
  return {
    hallazgos,
    peor,
    codigoSalida: peor === 'critica' || peor === 'alta' ? 1 : 0,
  };
}

const ETIQUETA: Record<Severidad, string> = {
  critica: 'CRÍTICO',
  alta: 'ALTO',
  media: 'MEDIO',
  baja: 'BAJO',
};

/** Salida accionable en castellano, lista para terminal o chat. */
export function renderSecurityAudit(snapshot: ConfigSnapshot): string {
  const { hallazgos } = resumenAuditoria(snapshot);
  if (hallazgos.length === 0) {
    return 'Auditoría de seguridad: sin hallazgos. Gateway local, token fuerte, shell con Gate y allowlist puesta.\n';
  }
  const lineas = [
    `Auditoría de seguridad: ${hallazgos.length} hallazgo(s), del más grave al menos grave.`,
  ];
  hallazgos.forEach((h, i) => {
    lineas.push('', `${i + 1}. [${ETIQUETA[h.severidad]}] ${h.titulo} (${h.codigo})`);
    lineas.push(`   Qué pasa: ${h.detalle}`);
    lineas.push(`   Qué hacer: ${h.accion}`);
  });
  return `${lineas.join('\n')}\n`;
}

/**
 * Foto desde el entorno, sin conservar secretos: los tokens se juzgan al
 * vuelo y solo queda el veredicto. Lo que el env no sabe (allowlist y dueño
 * viven en la caja fuerte; daemon y Gate los conoce quien arranca) llega
 * en `extra` ya resumido.
 */
export function snapshotFromEnv(
  env: NodeJS.ProcessEnv = process.env,
  extra: Partial<ConfigSnapshot> = {},
): ConfigSnapshot {
  const base = snapshotSeguro();
  const puerto = Number(env.PA_WEB_PORT);
  const hostPublicoEnAllowlist = (env.PA_WEB_ALLOWED_HOSTS ?? '')
    .split(',')
    .map((h) => h.trim())
    .some((h) => h === '*' || h === '0.0.0.0');
  const activos: ConfigSnapshot['canales']['activos'] = [
    ...(env.PA_WHATSAPP_CANAL === '1' ? (['whatsapp'] as const) : []),
    ...(env.PA_SIGNAL_CANAL === '1' ? (['signal'] as const) : []),
    ...(env.PA_CORREO_CANAL === '1' ? (['correo'] as const) : []),
  ];
  return {
    ...base,
    nodeVersion: process.version,
    modelo: {
      proveedor: env.PA_PROVIDER_PRESET?.trim() || env.PA_PROVIDER?.trim() || undefined,
      nombre: env.PA_MODEL?.trim() || undefined,
      claveEnVault: false,
      ...extra.modelo,
    },
    gateway: {
      host: hostPublicoEnAllowlist ? '0.0.0.0' : base.gateway.host,
      puerto: Number.isInteger(puerto) && puerto > 0 ? puerto : base.gateway.puerto,
      token: assessToken(env.PA_WEB_TOKEN ?? env.PA_WEBHOOK_TOKEN),
      urlPublica: Boolean(env.PA_PANEL_PUBLIC_URL?.trim()),
      ...extra.gateway,
    },
    canales: { activos, allowlist: 0, duenoIdentificado: false, ...extra.canales },
    daemon: { ...base.daemon, ...extra.daemon },
    ejecucion: {
      sandbox: (env.PA_SHELL_SANDBOX ?? 'off').trim().toLowerCase() || 'off',
      execConGate: true,
      ...extra.ejecucion,
    },
  };
}
