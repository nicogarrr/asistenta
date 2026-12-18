/**
 * Política sandbox/Gate para plugins y skills.
 *
 * Declarar una capacidad no es poder usarla sin más. Esta política decide,
 * por acción, entre permitir, pedir aprobación al dueño (Gate) o denegar:
 *
 * - Denegar: plugin no activo, capacidad no concedida, canal no oficial,
 *   ejecución/scripts/escritura sin sandbox, peer no dueño intentando algo
 *   privilegiado, skill sin licencia/hash admitida.
 * - Gate: todo lo que sale hacia fuera o toca lo delicado — enviar por un
 *   canal, escribir ficheros, ejecutar procesos, leer secretos, escribir
 *   memoria — aunque la capacidad esté concedida. El Gate lo resuelve el
 *   dueño por un canal capaz de aprobar, nunca el peer que lo pidió.
 * - Permitir: lectura de bajo riesgo con capacidad concedida y plugin activo.
 *
 * La decisión lleva motivos siempre: un «no» sin porqué no se puede auditar.
 */
import { CANALES_OFICIALES, CAPACIDADES_CON_GATE, type CapacidadPlugin } from './manifiesto.js';
import type { PluginRegistrado } from './registro.js';
import type { SkillMd } from './skill-md.js';
import { hashCuerpoSkill } from './skill-md.js';

export type Decision = 'permitir' | 'gate' | 'denegar';

export interface SolicitudAccion {
  plugin: PluginRegistrado;
  capacidad: CapacidadPlugin;
  /** Canal por el que llegó la petición, si la hay. */
  canal?: string;
  /** Quién pide: solo el dueño puede saltarse el Gate aprobando. */
  solicitante: 'dueno' | 'peer' | 'sistema';
  sandboxDisponible: boolean;
  /** Skill que origina la acción, si viene de una. */
  skill?: SkillMd;
}

export interface Veredicto {
  decision: Decision;
  motivos: string[];
}

/** Capacidades que sin sandbox no se ejecutan ni con Gate. */
const EXIGEN_SANDBOX: ReadonlySet<CapacidadPlugin> = new Set([
  'procesos.ejecutar',
  'ficheros.escribir',
]);

export function evaluarAccion(solicitud: SolicitudAccion): Veredicto {
  const motivos: string[] = [];
  const { plugin, capacidad } = solicitud;

  if (plugin.estado !== 'activo') {
    motivos.push(`el plugin «${plugin.manifiesto.id}» no está activo (${plugin.estado})`);
  }
  if (!plugin.concedidas.has(capacidad)) {
    motivos.push(`capacidad «${capacidad}» no concedida a «${plugin.manifiesto.id}»`);
  }
  if (solicitud.canal !== undefined && !(solicitud.canal in CANALES_OFICIALES)) {
    motivos.push(`canal «${solicitud.canal}» no oficial: no es cimiento admisible`);
  }
  if (EXIGEN_SANDBOX.has(capacidad) && !solicitud.sandboxDisponible) {
    motivos.push(`«${capacidad}» exige sandbox y no hay sandbox disponible`);
  }
  if (plugin.manifiesto.requiereSandbox && !solicitud.sandboxDisponible) {
    motivos.push(`«${plugin.manifiesto.id}» exige sandbox y no hay sandbox disponible`);
  }
  if (solicitud.skill) {
    const skill = solicitud.skill;
    if (!skill.licencia) motivos.push(`la skill «${skill.nombre}» no tiene licencia`);
    if (!skill.sha256) {
      motivos.push(`la skill «${skill.nombre}» no tiene sha256`);
    } else if (skill.sha256 !== hashCuerpoSkill(skill.cuerpo)) {
      motivos.push(`el sha256 de la skill «${skill.nombre}» no coincide con su cuerpo`);
    }
    if (skill.scripts && !solicitud.sandboxDisponible) {
      motivos.push(`la skill «${skill.nombre}» usa scripts sin sandbox disponible`);
    }
  }
  if (motivos.length > 0) return { decision: 'denegar', motivos };

  if (CAPACIDADES_CON_GATE.has(capacidad)) {
    if (solicitud.solicitante === 'peer') {
      return {
        decision: 'gate',
        motivos: [
          `«${capacidad}» sale hacia fuera o toca lo delicado: aprueba el dueño, ` +
            'no el peer que lo pidió',
        ],
      };
    }
    return {
      decision: 'gate',
      motivos: [`«${capacidad}» requiere aprobación del dueño (Gate) antes de ejecutarse`],
    };
  }
  return {
    decision: 'permitir',
    motivos: [`lectura de bajo riesgo con «${capacidad}» concedida y plugin activo`],
  };
}

/**
 * ¿Puede este canal resolver una aprobación del Gate? Solo canales oficiales
 * con identidad verificable del dueño; el correo nunca (un «sí» por correo
 * se falsifica demasiado fácil) y un peer que no es el dueño tampoco.
 */
export function canalPuedeAprobar(canal: string, esDueno: boolean): boolean {
  if (!esDueno) return false;
  if (!(canal in CANALES_OFICIALES)) return false;
  return canal !== 'correo';
}
