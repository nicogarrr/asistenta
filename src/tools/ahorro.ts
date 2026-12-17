import type { DatabaseSync } from 'node:sqlite';
import type { AgentTool } from '@earendil-works/pi-agent-core';
import type { ScanResult } from '../ahorro/escaner.js';
import { lastScanAt } from '../ahorro/escaner.js';
import { parseExtractoCsv } from '../ahorro/extracto.js';
import { formatCents, formatDate, PERIODS_PER_YEAR, safeMerchant } from '../ahorro/propuesta.js';
import {
  cazarCargosDuplicados,
  cazarCargosTrasBaja,
  cazarDevolucionesSinAbono,
  redactarReclamacion,
  redactarReclamacionBaja,
  redactarReclamacionDevolucion,
} from '../ahorro/reembolsos.js';
import {
  baselineAt as baselineOf,
  initAhorroStore,
  listSubscriptions,
  loadSignals,
  saveSignals,
  setSubscriptionState,
} from '../ahorro/registro.js';
import { lazySchema, Type } from '../core/lazy-schema.js';

/**
 * «¿Qué suscripciones tengo?», «¿me han cobrado algo dos veces?»: lo que el escaneo del correo
 * (src/ahorro) ha apuntado en la base local. SOLO LECTURA y solo en el chat privado del dueño:
 * no lee el correo, no cancela nada, no reclama ni envía nada. Las reclamaciones salen como
 * BORRADOR sin destinatario. Es una lectura del correo, no del banco: se dice siempre.
 *
 * Además: `descartar` / `en_uso` marcan el seguimiento local de una suscripción (así el
 * vigilante no la vuelve a proponer), `extracto` lee un CSV bancario que pasa Nico y
 * `escanear` vuelve a leer el correo ahora (el mismo escaneo del vigilante).
 */
const Params = lazySchema(() =>
  Type.Object({
    ver: Type.Optional(
      Type.Union([Type.Literal('suscripciones'), Type.Literal('reembolsos')], {
        description:
          'suscripciones = las recurrentes detectadas (por defecto); reembolsos = posibles cargos duplicados, cobros tras una baja confirmada y devoluciones anunciadas sin abono, cada uno con el borrador de la reclamación.',
      }),
    ),
    accion: Type.Optional(
      Type.Union(
        [
          Type.Literal('listar'),
          Type.Literal('descartar'),
          Type.Literal('en_uso'),
          Type.Literal('extracto'),
          Type.Literal('escanear'),
        ],
        {
          description:
            'listar = suscripciones o reembolsos según ver (por defecto); descartar / en_uso = marca el seguimiento de un comercio; extracto = lee un CSV bancario que pasa el dueño; escanear = vuelve a leer el correo ahora.',
        },
      ),
    ),
    comercio: Type.Optional(
      Type.String({
        description: 'Comercio (dominio) para descartar o en_uso, p. ej. «netflix.com».',
      }),
    ),
    csv: Type.Optional(
      Type.String({
        description: 'Extracto bancario en CSV (fecha, concepto, importe) para la acción extracto.',
      }),
    ),
  }),
);

const MAX_CASOS = 5;

/** Tope del CSV que se acepta por el chat: el parser ya corta en 5M, aquí antes. */
export const MAX_CSV_CHARS = 500_000;

export function ahorroTexto(
  db: DatabaseSync,
  ver: 'suscripciones' | 'reembolsos',
  now: number = Date.now(),
): string {
  const base = baselineOf(db);
  if (base === null) {
    return 'Todavía no he hecho la primera pasada por tu correo (o el escaneo está apagado), así que no tengo nada que enseñarte.';
  }
  const pie = `Todo inferido del correo, no de tu banco. Última pasada: ${lastScanAt(db) === null ? 'ninguna' : formatDate(lastScanAt(db) as number)}.`;
  if (ver === 'reembolsos') {
    const signals = loadSignals(db);
    const borradores = [
      ...cazarCargosDuplicados(signals).map((c) => redactarReclamacion(c)),
      ...cazarCargosTrasBaja(signals).map((c) => redactarReclamacionBaja(c)),
      ...cazarDevolucionesSinAbono(signals, now).map((c) => redactarReclamacionDevolucion(c)),
    ];
    if (borradores.length === 0) {
      return `No veo cargos repetidos sin abono, cobros tras una baja ni devoluciones sin abono en tu correo.\n${pie}`;
    }
    const out = borradores.slice(0, MAX_CASOS);
    const resto = borradores.length > MAX_CASOS ? `\n(+${borradores.length - MAX_CASOS} más)` : '';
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
  now?: () => number;
  /** Escaneo bajo demanda (el mismo que corre el vigilante cada 30 min). */
  scan?: () => Promise<ScanResult>;
}): AgentTool<ReturnType<typeof Params>> {
  return {
    name: 'ahorro',
    label: 'Ahorro',
    description:
      'Suscripciones recurrentes y posibles cargos duplicados, cobros tras una baja y devoluciones sin abono que el escaneo ha leído del correo del dueño (solo lectura, nada se cancela ni se envía). Úsala para «¿qué suscripciones tengo?», «¿cuánto me cuestan al año?» y «¿me han cobrado algo dos veces?», «¿me cobraron tras darme de baja?» y «¿me deben una devolución?». ver=reembolsos devuelve los borradores de reclamación SIN destinatario: mandarla exige que el dueño apruebe el texto y el destinatario. También marca una suscripción como descartada o en uso (accion descartar / en_uso), lee un extracto bancario en CSV (accion extracto) y vuelve a escanear el correo ahora (accion escanear).',
    parameters: Params(),
    executionMode: 'parallel',
    execute: async (_id, args) => {
      const reply = (text: string) => ({
        content: [{ type: 'text' as const, text }],
        details: {},
      });
      if (!deps.allowed()) {
        return reply('El ahorro solo se consulta en el chat privado del dueño.');
      }
      const now = (deps.now ?? Date.now)();
      initAhorroStore(deps.db);
      const accion = args.accion ?? 'listar';
      if (accion === 'escanear') {
        if (!deps.scan) return reply('El escaneo bajo demanda no está disponible aquí.');
        const scan = await deps.scan();
        if (!scan.ok) return reply('No se pudo leer el correo.');
        const nuevas = scan.nuevas.map((s) => s.merchant);
        return reply(
          scan.seeded
            ? `Primera pasada: he sembrado el historial (${scan.scanned} correos, ${scan.newSignals} señales). Lo antiguo no se propone; las nuevas saldrán en el próximo aviso.`
            : `Escaneados ${scan.scanned} correos, ${scan.newSignals} señales nuevas.` +
                (nuevas.length > 0
                  ? ` Suscripciones nuevas: ${nuevas.join(', ')}. Te las propongo en el próximo aviso.`
                  : ' Sin suscripciones nuevas.'),
        );
      }
      if (accion === 'descartar' || accion === 'en_uso') {
        const comercio = (args.comercio ?? '').trim().toLowerCase();
        if (!comercio) return reply('Dime qué comercio: p. ej. «descarta netflix.com».');
        const sub = listSubscriptions(deps.db).find((s) => s.merchant === comercio);
        if (!sub) {
          const conocidas = listSubscriptions(deps.db).map((s) => s.merchant);
          return reply(
            conocidas.length === 0
              ? `No conozco «${comercio}» ni tengo suscripciones apuntadas.`
              : `No conozco «${comercio}». Las que tengo son: ${conocidas.join(', ')}.`,
          );
        }
        const estado = accion === 'descartar' ? 'descartada' : 'en_uso';
        setSubscriptionState(deps.db, sub.merchant, estado, now);
        return reply(
          accion === 'descartar'
            ? `Hecho: ${sub.merchant} queda descartada, no te la volveré a proponer.`
            : `Hecho: ${sub.merchant} queda marcada en uso, no te la volveré a proponer.`,
        );
      }
      if (accion === 'extracto') {
        const csv = args.csv ?? '';
        if (!csv.trim()) return reply('Pásame el CSV del extracto (fecha, concepto, importe).');
        if (csv.length > MAX_CSV_CHARS)
          return reply('Ese extracto es demasiado grande para leerlo por el chat.');
        const res = parseExtractoCsv(csv);
        if (res.error) return reply(`No he podido leer el extracto: ${res.error}.`);
        const nuevas = saveSignals(deps.db, res.signals, now);
        const partes = [
          `Extracto leído: ${res.filas} filas, ${res.signals.length} cargos o reembolsos, ${nuevas} señales nuevas.`,
        ];
        const d = res.descartadas;
        const descartadas = d.importe + d.fecha + d.divisa + d.sinConcepto;
        if (descartadas > 0) {
          partes.push(
            `Descartadas ${descartadas} filas sin adivinar nada (importe ${d.importe}, fecha ${d.fecha}, divisa ${d.divisa}, sin concepto ${d.sinConcepto}).`,
          );
        }
        if (res.ignoradas > 0) partes.push(`Ignoradas ${res.ignoradas} (ingresos o a cero).`);
        if (res.comillaSinCerrar)
          partes.push('Ojo: una comilla quedó sin cerrar; el resto se leyó como un solo campo.');
        if (res.truncado)
          partes.push('Ojo: había más filas que el tope y las últimas no se leyeron.');
        if (res.fechasConDiaMenorQue13 > 0) {
          partes.push(
            `Fechas con día ≤ 12: ${res.fechasConDiaMenorQue13} (las leo como día/mes; si tu banco usa mes/día, alguna fecha estaría al revés).`,
          );
        }
        const subs = listSubscriptions(deps.db);
        partes.push(
          subs.length === 0
            ? 'Con esto no sale ninguna suscripción todavía: hace falta un cargo repetido a intervalo regular.'
            : `Suscripciones detectadas ahora: ${subs.length}.`,
        );
        return reply(partes.join('\n'));
      }
      return reply(ahorroTexto(deps.db, args.ver ?? 'suscripciones'));
    },
  };
}
