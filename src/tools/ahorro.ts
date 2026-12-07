import type { DatabaseSync } from 'node:sqlite';
import type { AgentTool } from '@earendil-works/pi-agent-core';
import { lastScanAt } from '../ahorro/escaner.js';
import { formatCents, formatDate, PERIODS_PER_YEAR, safeMerchant } from '../ahorro/propuesta.js';
import { cazarCargosDuplicados, redactarReclamacion } from '../ahorro/reembolsos.js';
import { baselineAt as baselineOf, listSubscriptions, loadSignals } from '../ahorro/registro.js';
import { lazySchema, Type } from '../core/lazy-schema.js';

/**
 * «¿Qué suscripciones tengo?», «¿me han cobrado algo dos veces?»: lo que el escaneo del correo
 * (src/ahorro) ha apuntado en la base local. SOLO LECTURA y solo en el chat privado del dueño:
 * no lee el correo, no cancela nada, no reclama ni envía nada. Las reclamaciones salen como
 * BORRADOR sin destinatario. Es una lectura del correo, no del banco: se dice siempre.
 */
const Params = lazySchema(() =>
  Type.Object({
    ver: Type.Optional(
      Type.Union([Type.Literal('suscripciones'), Type.Literal('reembolsos')], {
        description:
          'suscripciones = las recurrentes detectadas (por defecto); reembolsos = posibles cargos duplicados con el borrador de la reclamación.',
      }),
    ),
  }),
);

const MAX_CASOS = 5;

export function ahorroTexto(db: DatabaseSync, ver: 'suscripciones' | 'reembolsos'): string {
  const base = baselineOf(db);
  if (base === null) {
    return 'Todavía no he hecho la primera pasada por tu correo (o el escaneo está apagado), así que no tengo nada que enseñarte.';
  }
  const pie = `Todo inferido del correo, no de tu banco. Última pasada: ${lastScanAt(db) === null ? 'ninguna' : formatDate(lastScanAt(db) as number)}.`;
  if (ver === 'reembolsos') {
    const casos = cazarCargosDuplicados(loadSignals(db));
    if (casos.length === 0) return `No veo cargos repetidos sin abono en tu correo.\n${pie}`;
    const out = casos.slice(0, MAX_CASOS).map((c) => redactarReclamacion(c));
    const resto = casos.length > MAX_CASOS ? `\n(+${casos.length - MAX_CASOS} más)` : '';
    return `${out.join('\n\n---\n\n')}${resto}\n\n${pie}`;
  }
  const subs = listSubscriptions(db).filter((s) => s.state !== 'descartada');
  if (subs.length === 0) return `No he detectado suscripciones recurrentes en tu correo.\n${pie}`;
  let anual = 0;
  const lineas = subs.map((s) => {
    const importe = s.cents === null ? 'importe no legible' : formatCents(s.cents);
    const periodo = s.period ? ` ${s.period}` : '';
    if (s.cents !== null && s.period) anual += s.cents * PERIODS_PER_YEAR[s.period];
    const prox =
      s.nextEstimatedAt === null
        ? ''
        : ` · próximo ${formatDate(s.nextEstimatedAt)}${s.estimated ? ' (estimado)' : ''}`;
    return `- ${safeMerchant(s.merchant)}: ${importe}${periodo}${prox} · confianza ${s.confidence}`;
  });
  return `${lineas.join('\n')}\nAl año (solo las de importe y periodo claros): ${formatCents(anual)}.\n${pie}`;
}

export function createAhorroTool(deps: {
  db: DatabaseSync;
  /** Solo el dueño en su chat privado: son sus cobros. */
  allowed: () => boolean;
}): AgentTool<ReturnType<typeof Params>> {
  return {
    name: 'ahorro',
    label: 'Ahorro',
    description:
      'Suscripciones recurrentes y posibles cargos duplicados que el escaneo ha leído del correo del dueño (solo lectura, nada se cancela ni se envía). Úsala para «¿qué suscripciones tengo?», «¿cuánto me cuestan al año?» y «¿me han cobrado algo dos veces?». ver=reembolsos devuelve el borrador de la reclamación SIN destinatario: mandarla exige que el dueño apruebe el texto y el destinatario.',
    parameters: Params(),
    executionMode: 'parallel',
    execute: async (_id, args) => {
      const text = deps.allowed()
        ? ahorroTexto(deps.db, args.ver ?? 'suscripciones')
        : 'El ahorro solo se consulta en el chat privado del dueño.';
      return { content: [{ type: 'text', text }], details: {} };
    },
  };
}
