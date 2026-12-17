/**
 * Herramienta `compromisos`: seguimiento de planes concretos (reservas,
 * entregas, recordatorios con fecha, proyectos) hasta que se resuelven.
 * Distinta de `objetivo` (trabajo autónomo por ticks) y de `repartos`
 * (estado en vivo de paquetes): aquí se apunta, se anota actividad y se
 * cierra con evidencia. El ámbito viene del llamante, nunca del modelo.
 */

import type { DatabaseSync } from 'node:sqlite';
import type { AgentTool, AgentToolResult } from '@earendil-works/pi-agent-core';
import { lazySchema, Type } from '../core/lazy-schema.js';
import { GoalStore } from '../goals/store.js';
import {
  aplicarRutinaCommand,
  PERSONA_DEFECTO,
  parseRutinaCommand,
  RutinaPersonal,
  revisionPersonal,
} from '../personal/rutina.js';
import { type Programado, textoProgramados } from '../proactividad/programados.js';
import {
  type Compromiso,
  CompromisoStore,
  type CompromisoTipo,
} from '../seguimiento/compromisos.js';

const Params = lazySchema(() =>
  Type.Object({
    action: Type.Union([
      Type.Literal('apuntar'),
      Type.Literal('listar'),
      Type.Literal('actividad'),
      Type.Literal('anotar'),
      Type.Literal('cerrar'),
      Type.Literal('cancelar'),
      Type.Literal('reabrir'),
      Type.Literal('avisos'),
      Type.Literal('programados'),
      Type.Literal('revision'),
      Type.Literal('rutina'),
    ]),
    id: Type.Optional(Type.String({ description: 'Compromiso id (from apuntar/listar).' })),
    tipo: Type.Optional(
      Type.Union([
        Type.Literal('reserva'),
        Type.Literal('entrega'),
        Type.Literal('recordatorio'),
        Type.Literal('proyecto'),
        Type.Literal('otro'),
      ]),
    ),
    titulo: Type.Optional(Type.String({ description: 'apuntar: short title, in Spanish.' })),
    detalle: Type.Optional(Type.String({ description: 'apuntar: details (locator, carrier...).' })),
    vence: Type.Optional(
      Type.String({ description: 'apuntar: due date/time ISO, e.g. 2026-12-20T10:00:00.' }),
    ),
    nota: Type.Optional(
      Type.String({
        description:
          'anotar/cerrar/cancelar/reabrir: note or closing evidence. rutina: command, e.g. "sueno 23:30-07:30", "foco 09:00-11:00 lun-vie", "presupuesto 5", empty to view.',
      }),
    ),
  }),
);

function reply(text: string, isError = false): AgentToolResult {
  return { content: [{ type: 'text', text }], details: {}, isError };
}

function linea(c: Compromiso): string {
  const vence = c.venceAt ? ` · vence ${c.venceAt.slice(0, 16).replace('T', ' ')}` : '';
  const cierre = c.estado !== 'abierto' && c.cierre ? ` · ${c.estado}: ${c.cierre}` : '';
  return `- [${c.tipo}] ${c.titulo}${vence}${cierre} (id ${c.id.slice(0, 8)})`;
}

export function createCompromisosTool(deps: {
  db: DatabaseSync;
  /** Base del árbitro/memoria: ahí vive la rutina personal que manda. */
  rutinaDb?: DatabaseSync;
  ownerSurface?: () => boolean;
  ownerId?: () => number | null | undefined;
  scopeOf: () => string;
  /** Vista unificada cron/objetivos/disparadores del ámbito (lectura). */
  programados?: (scope: string) => Programado[];
}): AgentTool<ReturnType<typeof Params>> {
  const store = new CompromisoStore({ db: deps.db });
  const rutinaDelDueno = () =>
    deps.rutinaDb && (deps.ownerSurface?.() ?? true)
      ? new RutinaPersonal(deps.rutinaDb, { ownerId: deps.ownerId })
      : undefined;
  const mine = (id: string | undefined): Compromiso | AgentToolResult => {
    if (!id) return reply('Falta el id del compromiso (lo ves con action=listar).', true);
    // Id corto de listar (8 caracteres) o completo; ambiguo = ninguno.
    const scope = deps.scopeOf();
    const candidatos = store.list(scope).filter((c) => c.id === id || c.id.startsWith(id));
    if (candidatos.length === 0) {
      const ajeno = store.read(id);
      return reply(
        ajeno
          ? 'Ese compromiso pertenece a otro chat; aquí no puedes tocarlo.'
          : `No existe el compromiso ${id}.`,
        true,
      );
    }
    if (candidatos.length > 1)
      return reply('Ese id corto coincide con varios; usa el id completo.', true);
    return candidatos[0] as Compromiso;
  };

  return {
    name: 'compromisos',
    label: 'Compromisos',
    description: [
      'Tracked commitments: bookings, deliveries, dated reminders and projects followed until resolved.',
      'apuntar when the user makes a concrete plan worth following; re-apuntar the same one updates it, never duplicates.',
      'anotar records progress; cerrar/cancelar need the evidence in nota; reabrir revives a closed one.',
      'listar/actividad show state and history; avisos lists what is due or overdue now; programados lists scheduled routines, goal ticks and event triggers with health.',
      'revision reviews goals + commitments together (blocked, overdue, stale) with the next good moment per the personal routine; rutina views/declares sleep, work and focus windows and the personal notice budget (command in nota).',
      'For long autonomous work use objetivo instead; for live parcel status use repartos.',
    ].join('\n'),
    parameters: Params(),
    executionMode: 'sequential',
    execute: async (_id, args) => {
      const scope = deps.scopeOf();
      try {
        switch (args.action) {
          case 'apuntar': {
            if (!args.titulo?.trim()) return reply('apuntar necesita titulo.', true);
            const { compromiso, existia } = store.apuntar({
              scope,
              tipo: (args.tipo ?? 'otro') as CompromisoTipo,
              titulo: args.titulo,
              detalle: args.detalle,
              venceAt: args.vence ?? null,
            });
            return reply(
              existia
                ? `Ya lo seguía; actualizado sin duplicar:\n${linea(compromiso)}`
                : `Apuntado para seguimiento:\n${linea(compromiso)}`,
            );
          }
          case 'listar': {
            const rows = store.list(scope);
            if (rows.length === 0) return reply('No hay compromisos apuntados en este chat.');
            return reply(['Compromisos:', ...rows.map(linea)].join('\n'));
          }
          case 'programados': {
            if (!deps.programados)
              return reply('La vista de programados no está cableada en este chat.', true);
            return reply(textoProgramados(deps.programados(scope)));
          }
          case 'revision': {
            const rutina = rutinaDelDueno();
            const revision = revisionPersonal({
              objetivos: new GoalStore({ db: deps.db }).list(scope).map((g) => ({
                titulo: g.title,
                estado: g.status,
                actualizadoAt: g.updatedAt,
                siguientePaso: g.plan.find((paso) => !paso.done)?.text ?? null,
                bloqueo: g.blockedReason,
              })),
              compromisos: store
                .list(scope, { soloAbiertos: true })
                .map((c) => ({ titulo: c.titulo, venceAt: c.venceAt, actualizadoAt: c.updatedAt })),
              rutina,
              persona: PERSONA_DEFECTO,
            });
            return reply(revision.texto);
          }
          case 'rutina': {
            const rutina = rutinaDelDueno();
            if (!rutina) return reply('La rutina personal no está cableada en este chat.', true);
            return reply(
              aplicarRutinaCommand(rutina, PERSONA_DEFECTO, parseRutinaCommand(args.nota ?? '')),
            );
          }
          case 'avisos': {
            const debidos = store.avisosDebidos(scope);
            const dudas = store.avisosEnDuda(scope);
            if (!debidos.length && !dudas.length)
              return reply('Nada vencido ni a punto de vencer ahora.');
            const idsEnDuda = new Set(dudas.map(({ id }) => id));
            const claros = debidos.filter(({ id }) => !idsEnDuda.has(id));
            return reply(
              [
                ...(claros.length ? ['Piden ojo ahora:', ...claros.map(linea)] : []),
                ...(dudas.length
                  ? ['Intentos de aviso sin confirmación:', ...dudas.map(linea)]
                  : []),
              ].join('\n'),
            );
          }
          default: {
            const c = mine(args.id);
            if (!('titulo' in c)) return c;
            switch (args.action) {
              case 'actividad': {
                const filas = store.actividad(c.id);
                return reply(
                  [
                    `Actividad de «${c.titulo}»:`,
                    ...filas.map((f) => `- ${f.at.slice(0, 16).replace('T', ' ')} ${f.texto}`),
                  ].join('\n'),
                );
              }
              case 'anotar':
                store.anotar(c.id, args.nota ?? '');
                return reply(`Nota guardada en «${c.titulo}».`);
              case 'cerrar':
                store.cerrar(c.id, args.nota ?? '', 'cerrado');
                return reply(`«${c.titulo}» cerrado: ${args.nota}`);
              case 'cancelar':
                store.cerrar(c.id, args.nota ?? '', 'cancelado');
                return reply(`«${c.titulo}» cancelado: ${args.nota}`);
              case 'reabrir':
                store.reabrir(c.id, args.nota ?? '');
                return reply(`«${c.titulo}» reabierto.`);
              default:
                return reply(`Acción no soportada: ${args.action as string}`, true);
            }
          }
        }
      } catch (err) {
        return reply(err instanceof Error ? err.message : String(err), true);
      }
    },
  };
}
