/**
 * Doctor estilo `openclaw doctor`: repasa la foto de configuración de una
 * vez (modelo, gateway, canales, daemon, ejecución y health) y dice qué
 * está bien, qué avisa y qué falla, con el arreglo al lado de cada fallo.
 *
 * A diferencia de la auditoría de seguridad (que busca riesgos), el doctor
 * busca «¿esto va a arrancar y a atenderte?». Comparte el snapshot y el
 * vocabulario de estados con `pa iniciar` (`ok` / `aviso` / `fallo`).
 * Función pura: no lee disco ni red; quien llama trae la foto.
 */
import { esHostLocal, securityAudit } from './security-audit.js';
import type { ConfigSnapshot } from './types.js';

export type EstadoCheck = 'ok' | 'aviso' | 'fallo';

export interface DoctorCheck {
  id: 'node' | 'modelo' | 'gateway' | 'canales' | 'daemon' | 'ejecucion' | 'health';
  titulo: string;
  estado: EstadoCheck;
  detalle: string;
  /** Qué hacer para arreglarlo. Solo en aviso/fallo. */
  accion?: string;
}

export interface InformeDoctor {
  checks: DoctorCheck[];
  /** 1 si hay algún fallo (para scripts), 0 si solo hay avisos o nada. */
  codigoSalida: 0 | 1;
  /** Resumen de una línea: «3 bien · 1 aviso · 1 fallo». */
  resumen: string;
}

/** Repasa todo. Nunca lanza. */
export function runDoctor(snapshot: ConfigSnapshot): InformeDoctor {
  const checks: DoctorCheck[] = [];
  const add = (c: DoctorCheck) => checks.push(c);

  const major = Number(/^v?(\d+)/.exec(snapshot.nodeVersion ?? '')?.[1] ?? 0);
  add(
    !snapshot.nodeVersion
      ? {
          id: 'node',
          titulo: 'Node',
          estado: 'aviso',
          detalle: 'no se ha comprobado la versión',
          accion: 'Ejecuta `node --version`: hace falta la 24 o más nueva.',
        }
      : major >= 24
        ? { id: 'node', titulo: 'Node', estado: 'ok', detalle: snapshot.nodeVersion }
        : {
            id: 'node',
            titulo: 'Node',
            estado: 'fallo',
            detalle: `${snapshot.nodeVersion}: hace falta la 24 o más nueva`,
            accion: 'Instala Node 24 LTS desde nodejs.org y vuelve a abrir la terminal.',
          },
  );

  const { modelo, gateway, canales, daemon, ejecucion } = snapshot;
  add(
    !modelo.claveEnVault
      ? {
          id: 'modelo',
          titulo: 'Modelo',
          estado: 'fallo',
          detalle: 'la clave del modelo no está en la caja fuerte',
          accion:
            'Guárdala con `pa vault set-stdin provider:apiKey` (no se ve ni queda en el historial).',
        }
      : {
          id: 'modelo',
          titulo: 'Modelo',
          estado: 'ok',
          detalle: `${modelo.proveedor ?? 'preset por defecto'}${modelo.nombre ? ` / ${modelo.nombre}` : ''} · clave en la caja fuerte`,
        },
  );

  const expuesto = !esHostLocal(gateway.host) || gateway.urlPublica === true;
  add(
    expuesto && (!gateway.token.presente || gateway.token.debil)
      ? {
          id: 'gateway',
          titulo: 'Gateway',
          estado: 'fallo',
          detalle: `escucha en ${gateway.host}:${gateway.puerto} sin token fuerte`,
          accion:
            'Vuelve a 127.0.0.1 o guarda un token fuerte de 32+ caracteres antes de exponerlo.',
        }
      : expuesto
        ? {
            id: 'gateway',
            titulo: 'Gateway',
            estado: 'aviso',
            detalle: `escucha en ${gateway.host}:${gateway.puerto} (fuera de este PC) con token fuerte`,
            accion:
              'Si no lo necesitas fuera, déjalo en 127.0.0.1; para el móvil, tu red privada (Tailscale).',
          }
        : {
            id: 'gateway',
            titulo: 'Gateway',
            estado: 'ok',
            detalle: `${gateway.host}:${gateway.puerto} (solo este PC)`,
          },
  );

  const externos = canales.activos.filter((c) => c !== 'panel');
  add(
    externos.length === 0
      ? {
          id: 'canales',
          titulo: 'Canales',
          estado: 'aviso',
          detalle: 'ningún canal externo encendido: solo te atiende en este PC',
          accion: 'Conecta Telegram en el onboarding para hablarle desde el móvil.',
        }
      : canales.allowlist === 0
        ? {
            id: 'canales',
            titulo: 'Canales',
            estado: 'fallo',
            detalle: `${externos.join(', ')} encendido(s) con la allowlist vacía`,
            accion: 'Añade solo tu usuario: `pa vault set telegram:allowedUserIds <tu id>`.',
          }
        : !canales.duenoIdentificado
          ? {
              id: 'canales',
              titulo: 'Canales',
              estado: 'aviso',
              detalle: `${externos.join(', ')} · allowlist con ${canales.allowlist} persona(s), sin dueño marcado`,
              accion:
                'Escríbele en privado y sigue la pista de `pa iniciar` para quedar como dueño.',
            }
          : {
              id: 'canales',
              titulo: 'Canales',
              estado: 'ok',
              detalle: `${externos.join(', ')} · allowlist con ${canales.allowlist} persona(s) · dueño identificado`,
            },
  );

  add(
    daemon.corriendo
      ? {
          id: 'daemon',
          titulo: 'Daemon',
          estado: 'ok',
          detalle: `corriendo${daemon.arranqueAutomatico ? ' y arranca solo al encender el PC' : ''}`,
        }
      : {
          id: 'daemon',
          titulo: 'Daemon',
          estado: 'aviso',
          detalle: daemon.arranqueAutomatico
            ? 'no está corriendo ahora (arrancará solo al encender el PC)'
            : 'no está corriendo y no arranca solo',
          accion:
            'Arráncalo con `pa iniciar` y, si lo quieres siempre, activa el arranque automático.',
        },
  );

  add(
    !ejecucion.execConGate
      ? {
          id: 'ejecucion',
          titulo: 'Ejecución (shell)',
          estado: 'fallo',
          detalle: 'la shell corre sin pasar por la Gate de aprobaciones',
          accion:
            'Vuelve a poner la Gate delante: cada comando arriesgado debe pedirte aprobación.',
        }
      : ejecucion.sandbox !== 'docker'
        ? {
            id: 'ejecucion',
            titulo: 'Ejecución (shell)',
            estado: 'aviso',
            detalle: 'con Gate, pero sin sandbox: la shell corre en tu PC',
            accion: 'Pon `PA_SHELL_SANDBOX=docker` para aislarla sin red (docs/shell-sandbox.md).',
          }
        : {
            id: 'ejecucion',
            titulo: 'Ejecución (shell)',
            estado: 'ok',
            detalle: 'con Gate y sandbox docker (sin red)',
          },
  );

  const hallazgos = securityAudit(snapshot);
  const graves = hallazgos.filter((h) => h.severidad === 'critica' || h.severidad === 'alta');
  add(
    graves.length > 0
      ? {
          id: 'health',
          titulo: 'Health (seguridad)',
          estado: 'fallo',
          detalle: `${graves.length} hallazgo(s) grave(s): ${graves.map((h) => h.codigo).join(', ')}`,
          accion: 'Corre la auditoría de seguridad y cierra primero los críticos y altos.',
        }
      : hallazgos.length > 0
        ? {
            id: 'health',
            titulo: 'Health (seguridad)',
            estado: 'aviso',
            detalle: `${hallazgos.length} hallazgo(s) menor(es): ${hallazgos.map((h) => h.codigo).join(', ')}`,
            accion:
              'Revísalos en la auditoría de seguridad cuando puedas; no bloquean el arranque.',
          }
        : {
            id: 'health',
            titulo: 'Health (seguridad)',
            estado: 'ok',
            detalle: 'auditoría de seguridad sin hallazgos',
          },
  );

  const cuenta = (e: EstadoCheck) => checks.filter((c) => c.estado === e).length;
  const fallos = cuenta('fallo');
  const avisos = cuenta('aviso');
  return {
    checks,
    codigoSalida: fallos > 0 ? 1 : 0,
    resumen: `${cuenta('ok')} bien · ${avisos} aviso${avisos === 1 ? '' : 's'} · ${fallos} fallo${fallos === 1 ? '' : 's'}`,
  };
}

const MARCA: Record<EstadoCheck, string> = { ok: '✓', aviso: '!', fallo: '✗' };

/** Informe accionable en castellano, listo para terminal o chat. */
export function renderDoctor(snapshot: ConfigSnapshot): string {
  const informe = runDoctor(snapshot);
  const lineas = [`Doctor: ${informe.resumen}.`];
  for (const check of informe.checks) {
    lineas.push(`  ${MARCA[check.estado]} ${check.titulo}: ${check.detalle}`);
    if (check.accion) lineas.push(`      → ${check.accion}`);
  }
  lineas.push(
    informe.codigoSalida === 0
      ? 'Puede arrancar: `pa iniciar`.'
      : 'Arregla primero los ✗ y vuelve a correr el doctor.',
  );
  return `${lineas.join('\n')}\n`;
}
