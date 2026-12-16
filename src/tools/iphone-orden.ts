import type { AgentTool } from '@earendil-works/pi-agent-core';
import { lazySchema, Type } from '../core/lazy-schema.js';
import {
  asuntoOrden,
  avisoSinRespuesta,
  cuerpoOrden,
  esAccion,
  ORDEN_ACCIONES,
  ORDEN_SIN_RESPUESTA_MS,
  type OrdenesStore,
  resumenOrden,
  validarOrden,
} from '../iphone/ordenes.js';

/**
 * `iphone_orden`: Asistenta hace cosas en el iPhone de Nico mandándole un correo que una
 * automatización de Atajos ejecuta (src/iphone/ordenes.ts, docs/atajos-iphone.md).
 *
 * `estado` y `configurar` solo leen, y `ping` solo comprueba que el atajo
 * contesta. Todo lo demás sale del PC hacia el teléfono (y un WhatsApp, un
 * iMessage o una llamada llega a otra persona): la Gate pregunta siempre,
 * y mensajería/llamada sin permiso reutilizable.
 *
 * Si el correo no puede salir, la orden queda pendiente para que la
 * automatización de polling del iPhone la recoja (GET /api/atajo/ordenes,
 * caduca a los 30 minutos sin ejecutarse).
 */

export interface IphoneOrdenDeps {
  store: OrdenesStore;
  /** El correo del iPhone (el de su app Mail) y el remitente que la automatización filtra. */
  correos: () => Promise<{ iphone: string; remitente: string } | null>;
  enviar: (to: string, subject: string, text: string) => Promise<{ ok: boolean; error?: string }>;
  /** Avisa en Telegram si el iPhone no confirma a tiempo. */
  avisar?: (texto: string) => Promise<unknown>;
  /** URL de /api/atajo/resultado para las recetas, si se sabe. */
  urlResultado?: () => Promise<string | null>;
  esperaMs?: number;
}

const Params = lazySchema(() =>
  Type.Object({
    action: Type.Union([
      Type.Literal('estado'),
      Type.Literal('configurar'),
      ...ORDEN_ACCIONES.map((a) => Type.Literal(a)),
    ]),
    app: Type.Optional(
      Type.String({ description: 'abrir_app: nombre de la app («WhatsApp», «Spotify»…).' }),
    ),
    url: Type.Optional(
      Type.String({ description: 'abrir_url: dirección http:// o https:// a abrir en el iPhone.' }),
    ),
    para: Type.Optional(
      Type.String({
        description:
          'whatsapp/imessage/llamada: el contacto tal como está en la agenda del iPhone, o el número.',
      }),
    ),
    texto: Type.Optional(
      Type.String({
        description:
          'whatsapp/imessage: el mensaje; recordatorio/nota/portapapeles: el texto.',
      }),
    ),
    titulo: Type.Optional(
      Type.String({ description: 'evento: el título; alarma/nota: etiqueta o título (opcional).' }),
    ),
    cuando: Type.Optional(
      Type.String({
        description:
          'evento y alarma (obligatorio) o recordatorio: fecha y hora, p. ej. «2026-11-08 18:00», «mañana a las 9» o «07:30» para la alarma.',
      }),
    ),
    fin: Type.Optional(Type.String({ description: 'evento: hora de fin (opcional).' })),
    busqueda: Type.Optional(Type.String({ description: 'musica: canción, artista o lista.' })),
    minutos: Type.Optional(
      Type.String({ description: 'temporizador: minutos, p. ej. «10» o «1,5».' }),
    ),
    modo: Type.Optional(
      Type.String({
        description: 'linterna: encender/apagar/alternar; foco: encender/apagar.',
      }),
    ),
    nivel: Type.Optional(Type.String({ description: 'brillo: porcentaje de 0 a 100.' })),
  }),
);

const text = (t: string) => ({ type: 'text' as const, text: t });

export function createIphoneOrdenTool(deps: IphoneOrdenDeps): AgentTool<ReturnType<typeof Params>> {
  const espera = deps.esperaMs ?? ORDEN_SIN_RESPUESTA_MS;
  return {
    name: 'iphone_orden',
    label: 'Orden al iPhone',
    description: [
      'Hace algo en el iPhone de Nico: abrir una app o una dirección web, mandar un WhatsApp o un iMessage, llamar, crear un recordatorio, un evento, una alarma, un temporizador o una nota, poner música, encender/apagar la linterna o el foco, ajustar el brillo o copiar texto al portapapeles.',
      'Funciona mandando un correo que su atajo «Orden de Asistenta» ejecuta solo (con recogida por polling de respaldo si el correo falla); el iPhone confirma después.',
      'Cada orden pide aprobación salvo «ping» (solo comprueba que el atajo contesta), «estado» y «configurar». Un recordatorio solo va por aquí si Nico lo pide en el iPhone o en la app Recordatorios; si no, usa reminder.',
      'No sirve para leer la pantalla ni tocar botones dentro de otras apps.',
    ].join(' '),
    parameters: Params(),
    executionMode: 'sequential',
    execute: async (_id, params) => {
      const action = params.action;
      if (action === 'estado' || action === 'configurar') {
        const correos = await deps.correos();
        const pendientes = deps.store.pendientes();
        const lineas = [
          correos
            ? `Configurado: mando las órdenes a ${correos.iphone} desde ${correos.remitente}.`
            : 'Sin configurar: falta la cuenta de correo de Asistenta (/correo) o PA_IPHONE_CORREO.',
          `Clave del asunto: ASIS-${deps.store.clave()}`,
          pendientes.length
            ? `Sin confirmar: ${pendientes.map((p) => `#${p.id} ${p.resumen}`).join('; ')}`
            : 'No hay órdenes sin confirmar.',
        ];
        if (action === 'configurar')
          lineas.push('Los pasos para el iPhone están en /atajos (Telegram).');
        return { content: [text(lineas.join('\n'))], details: { pendientes: pendientes.length } };
      }
      if (!esAccion(action)) {
        return { content: [text(`Acción desconocida: ${String(action)}.`)], details: {} };
      }
      const v = validarOrden(action, params as Record<string, unknown>);
      if ('error' in v) return { content: [text(v.error)], details: {} };
      const orden = deps.store.crear(action, v.params);
      const resumen = resumenOrden(orden);
      if (deps.avisar && espera > 0) {
        const avisar = deps.avisar;
        const t = setTimeout(() => {
          const p = deps.store.pendiente(orden.id);
          if (p) void Promise.resolve(avisar(avisoSinRespuesta(p))).catch(() => {});
        }, espera);
        t.unref?.();
      }
      const correos = await deps.correos();
      if (!correos) {
        return {
          content: [
            text(
              `Orden #${orden.id} apuntada (${resumen}), pero no la he podido mandar por correo: falta la cuenta de correo de Asistenta (configúrala con /correo y monta el atajo con /atajos). Queda pendiente 30 minutos por si tu automatización de polling la recoge; si no la tienes montada, no se hará.`,
            ),
          ],
          details: { ok: false, id: orden.id, pendientePolling: true },
        };
      }
      const r = await deps.enviar(
        correos.iphone,
        asuntoOrden(deps.store.clave(), orden),
        cuerpoOrden(orden),
      );
      if (!r.ok) {
        return {
          content: [
            text(
              `No he podido mandar la orden #${orden.id} al iPhone por correo (${r.error ?? 'fallo del correo'}): ${resumen}. Queda pendiente 30 minutos por si tu automatización de polling la recoge; si no la tienes montada, no se hará.`,
            ),
          ],
          details: { ok: false, id: orden.id, pendientePolling: true },
        };
      }
      return {
        content: [
          text(
            `Orden #${orden.id} mandada al iPhone: ${resumen}. Aún no está hecha: el iPhone la confirma por su cuenta y lo diré en Telegram.`,
          ),
        ],
        details: { ok: true, id: orden.id },
      };
    },
  };
}
