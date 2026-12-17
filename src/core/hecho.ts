/**
 * Revisor del «hecho» (idea de POKI, reescrita en nuestras palabras): antes de que
 * Asistenta le diga a Nico que algo está hecho, se mira el rastro del propio turno.
 * Si la última acción que cambiaba algo falló o dejó un aviso («el clic no cambió la
 * página», «la selección no se pudo comprobar», «el campo no quedó con el valor») y
 * nadie lo miró después, el «hecho» no está comprobado y la respuesta lo dice.
 *
 * Es gratis: no llama a ningún modelo ni abre nada, solo lee lo que ya pasó. Se apaga
 * con PA_VERIFICAR_HECHO=0.
 */
import { createHash } from 'node:crypto';
import type { RunStep } from '../skills/lessons.js';
import type { ReciboTv } from '../tv/recibo-turno.js';
import { afirmacionTvSinPrueba, sinConfirmacionTv, tvPendientes } from './hecho-tv.js';
import type { TrailCall } from './rutas.js';

/** Acciones que solo miran: no cambian nada, y sirven para comprobar lo anterior. */
const READ_ACTIONS = new Set([
  'snapshot',
  'screenshot',
  'look',
  'mirar',
  'read',
  'leer',
  'wait',
  'wait_for',
  'state',
  'status',
  'estado',
  'list',
  'listar',
  'get',
  'search',
  'buscar',
  'find',
  'capture',
  'captura',
  'pantalla',
  'ocr',
]);

/** Herramientas que solo leen o hablan: nunca son «la acción que hizo la tarea». */
const READ_TOOLS = new Set([
  'done',
  'web',
  'fetch',
  'weather',
  'memory',
  'skills',
  'cargar_herramienta',
  'festivos',
  'divisas',
  'trafico',
  'gasolineras',
  'luz',
  'aire',
  'boe',
]);

/**
 * Avisos que dejan las herramientas cuando algo NO quedó como se pidió. El texto es el
 * motivo que se le cuenta a Nico, en castellano llano.
 */
const WARNINGS: Array<[RegExp, string]> = [
  [/SIN_CAMBIOS/, 'el último clic no cambió la página'],
  [/SELECCION_NO_CORROBORADA/, 'la página no mostró lo que se eligió'],
  [/^\s*RECHAZADO:/m, 'el campo no se rellenó (la página no era la esperada)'],
  [/^\s*ATENCI[ÓO]N:/m, 'un campo no quedó comprobado'],
  [/\bNo he hecho clic\b/, 'el clic no se llegó a hacer'],
];

/** El aviso que deja el resultado de una herramienta, o '' si no hay ninguno. */
export function stepWarning(resultText: string): string {
  if (!resultText) return '';
  for (const [pattern, reason] of WARNINGS) if (pattern.test(resultText)) return reason;
  return '';
}

// La marca siempre incluye la plataforma y el dominio (recibo o run).
// Una referencia de otro paso no puede sustituir el acuse de ese gesto.
export function idPasoMovil(plataforma: unknown, recibo: boolean, id: unknown): string {
  if (typeof id !== 'string' || !id) return '';
  return createHash('sha256')
    .update(JSON.stringify([typeof plataforma === 'string' ? plataforma : '', recibo, id]))
    .digest('hex')
    .slice(0, 24);
}

// Solo detalles estructurados de la herramienta, nunca texto leído de una app.
export function pasoMovil(action: string, result: unknown, plataforma?: unknown): RunStep['movil'] {
  const d = (result as { details?: Record<string, unknown> } | null)?.details;
  if (!d) return undefined;
  const lectura = action === 'leer' || action === 'pantalla';
  const run = lectura ? d.verificado : d.run_id;
  if (lectura && (typeof run !== 'string' || !run || d.entrega !== 'hecho')) return undefined;
  // El recibo correlaciona el gesto y la lectura incluso tras reiniciar el daemon.
  const id = typeof d.recibo_final === 'string' && d.recibo_final ? d.recibo_final : run;
  if (
    !lectura &&
    (action === 'estado' ||
      (d.estado_run !== 'needs' &&
        d.entrega !== 'desconocido' &&
        d.entrega !== 'no-enviado' &&
        !d.lecturaFallida))
  )
    return undefined;
  return {
    id: idPasoMovil(plataforma, typeof d.recibo_final === 'string' && !!d.recibo_final, id),
    estado: lectura
      ? 'verificado'
      : d.entrega === 'no-enviado' && !d.duplicada
        ? 'no-enviado'
        : 'pendiente',
  };
}

const DRAG_UNVERIFIED = 'el gesto de arrastre se envió, pero no se comprobó que se guardara';

/** Consume browser.drag's structured result, not words quoted from the page. */
export function dragOutcomeWarning(tool: string, action: string, result: unknown): string {
  if (tool !== 'browser' || action !== 'drag') return '';
  const details = (result as { details?: { outcomeVerified?: unknown } } | null)?.details;
  return details?.outcomeVerified === false ? DRAG_UNVERIFIED : '';
}

const UPLOAD_UNVERIFIED = 'no se comprobó si la página envió o guardó el fichero';

/** The file selection is not an error or proof that the page sent or saved it. */
export function uploadOutcomeWarning(tool: string, action: string, result: unknown): string {
  if (tool !== 'browser' || action !== 'upload') return '';
  const details = (result as { details?: { delivery?: unknown } } | null)?.details;
  return details?.delivery === 'unverified' ? UPLOAD_UNVERIFIED : '';
}

const CLAIM =
  /(?<![\p{L}\p{N}])(?:hecho(?! de)|listo|ya est[aá]|terminad[oa]|completad[oa]|he (?:a[ñn]adido|enviado|mandado|comprado|pedido|reservado|creado|guardado|puesto|cambiado|borrado|apuntado|rellenado|pagado|hecho|completado|activado|desactivado|programado|subido|publicado|cancelado|quitado|metido|seleccionado|elegido|marcado)|a[ñn]adid[oa]s? al carrito|enviad[oa] correctamente)(?![\p{L}\p{N}])/iu;

/** Una respuesta que ya avisa de que no lo consiguió no necesita otro aviso. */
const ADMITS =
  /(?<![\p{L}\p{N}])(?:no (?:he podido|pude|he conseguido|consegu[ií]|lo he|est[aá] hecho|ha funcionado|funcion[oó]|se ha (?:podido|hecho))|no lo (?:he )?(?:podido|conseguido)|sin comprobar|no (?:est[aá]|lo tengo) comprobado|no he podido comprobar)(?![\p{L}\p{N}])/iu;

/** ¿La respuesta dice que la tarea está hecha (y no lo matiza ya)? */
export function claimsDone(text: string): boolean {
  if (!text) return false;
  return CLAIM.test(text) && !ADMITS.test(text);
}

function isRead(step: RunStep): boolean {
  return READ_TOOLS.has(step.tool) || READ_ACTIONS.has(step.action);
}

// Un «listo» también puede acompañar una traducción o un borrador. Sin pasos
// exigimos una afirmación concreta de un efecto fuera del chat. No examinamos
// el interior de citas, ejemplos ni fragmentos de código.
const EXTERNAL_CLAIM =
  /^(?:[\s*]|\u2705|\u2714\uFE0F?)*(?:(?:listo|hecho)[,.:!]\s+)?(?:ya\s+)?(?:(?:te\s+)?(?:l[oa]s?\s+)?he\s+(?:enviado|mandado|comprado|reservado|pagado|publicado|cancelado|transferido|borrado|eliminado|desinstalado|instalado|programado|agendado|desactivado|activado|subido|guardado (?:el |tu |un )?(?:archivo|documento|fichero|pdf)|creado (?:el |tu |un |una )?(?:recordatorio|alarma|evento|cita|archivo))|(?:mensaje|correo|email)\s+enviado correctamente)\b/iu;

export function claimsExternalAction(text: string): boolean {
  return EXTERNAL_CLAIM.test(text.trimStart()) && !ADMITS.test(text);
}

const MOVIL_PENDIENTE =
  'el resultado en el móvil sigue pendiente de verificar. No repitas la acción';
const MOVIL_NO_ENVIADO = 'el gesto no se envió al móvil';
const ATAJO_PENDIENTE = 'el iPhone no ha confirmado el envío. No lo repitas';
const ENVIO_INCIERTO = 'no consta el envío del mensaje. Comprueba el móvil antes de repetirlo';
const MOTIVOS_MOVIL = new Set([MOVIL_PENDIENTE, MOVIL_NO_ENVIADO, ATAJO_PENDIENTE, ENVIO_INCIERTO]);
const mensajeIphone = (tool: string, action: unknown) =>
  tool === 'iphone_orden' && (action === 'whatsapp' || action === 'imessage');

const esEnvio = (t: TrailCall) =>
  mensajeIphone(t.tool, t.args.action) ||
  (t.tool === 'movil_control' && t.args.finalidad === 'enviar');

// La herramienta de Atajos confirma el despacho de la orden, no su ejecución.
// Para Stardive solo cuenta una lectura POSTERIOR de la misma operación y plataforma.
function pendienteMovil(steps: readonly RunStep[], trail?: readonly TrailCall[]): string | null {
  const confirmados = new Set<string>();
  let fallo: string | null = null;
  for (let i = steps.length - 1; i >= 0; i--) {
    const s = steps[i];
    if (!s) continue;
    if (mensajeIphone(s.tool, s.action)) return s.ok ? ATAJO_PENDIENTE : ENVIO_INCIERTO;
    if (s.tool !== 'movil_control' || !s.movil) continue;
    const { id, estado } = s.movil;
    if (estado === 'verificado') {
      if (s.ok && id && (s.action === 'leer' || s.action === 'pantalla')) confirmados.add(id);
    } else if (estado === 'no-enviado') fallo = MOVIL_NO_ENVIADO;
    else if (!id || !confirmados.has(id)) return MOVIL_PENDIENTE;
  }
  // La Gate no incorpora los intentos bloqueados a los pasos ejecutados.
  // El rastro efímero permite detectarlos sin reproducir sus datos.
  if (trail?.some((t) => !t.ok && esEnvio(t))) return ENVIO_INCIERTO;
  return fallo;
}

/** Señal para la voz y el borrador. Nunca expone argumentos al canal. */
export function envioMovilPendiente(
  steps: readonly RunStep[],
  trail: readonly TrailCall[],
): boolean {
  return trail.some(esEnvio) && pendienteMovil(steps, trail) !== null;
}

// No reescribir citas, explicaciones ni resultados de la tele o el PC. Solo
// afirmaciones directas de envío y cierres absolutos en su propia frase.
const ENVIO_AFIRMADO =
  /^(?:[✅✔]\uFE0F?\s*)?(?:(?:listo|hecho|ya est[áa])[,.:]?\s+)?(?:ya\s+)?(?:(?:(?:te|le|les)\s+)?he\s+(?:enviado|mandado)\s+(?:(?:el|un|tu)\s+)?(?:whatsapp|imessage|mensaje)|(?:(?:el|tu)\s+)?(?:whatsapp|imessage|mensaje):?\s+(?:ya\s+)?(?:est[áa]\s+)?(?:enviado|mandado))(?:\s+(?:correctamente|a [\p{L}\d'-]+(?: [\p{L}\d'-]+){0,3}))?[.!;]?$/iu;
const CIERRE =
  /^(?:[✅✔]\uFE0F?\s*)?(?:(?:todo\s+)?(?:listo|hecho|ya est[áa])|(?:ya\s+)?(?:lo he\s+)?enviado)[.!;]?$/iu;
const ENVIO_AFIRMADO_EN =
  /^(?:[✅✔]\uFE0F?\s*)?(?:done[,.:]?\s+)?(?:(?:i(?:['’]ve| have)?\s+)?(?:already\s+)?sent\s+(?:(?:the|your|an?)\s+)?(?:imessage|whatsapp(?: message)?|message)|(?:(?:your|the)\s+)?(?:imessage|whatsapp(?: message)?|message):?\s+(?:(?:has been|was|is)\s+)?sent)(?:\s+(?:successfully|to [\p{L}\d'-]+(?: [\p{L}\d'-]+){0,3}))?[.!;]?$/iu;
// «Llegó»/«went through» también afirman un efecto. Limitar a canales
// móviles identificados: una entrega ajena no es evidencia ni debe ocultarse.
const ENTREGA_AFIRMADA_ES =
  /^(?:[✅✔]\uFE0F?\s*)?(?:ya\s+)?(?:(?:les?\s+)?(?:ha\s+llegado|llegó)\s+(?:(?:el|tu)\s+)?(?:imessage|whatsapp)|(?:(?:el|tu)\s+)?(?:imessage|whatsapp)(?:\s+ya)?\s+(?:ha\s+llegado|llegó|se\s+ha\s+entregado|fue\s+entregado|está\s+entregado))(?:\s+(?:correctamente|a [\p{L}\d'-]+(?: [\p{L}\d'-]+){0,3}))?[.!;]?$/iu;
const ENTREGA_AFIRMADA_EN =
  /^(?:[✅✔]\uFE0F?\s*)?(?:(?:your|the)\s+)?(?:imessage|whatsapp(?: message)?)\s+(?:(?:has\s+gone|went)\s+through|(?:has been|was|is)\s+delivered)(?:\s+(?:successfully|to [\p{L}\d'-]+(?: [\p{L}\d'-]+){0,3}))?[.!;]?$/iu;

const CIERRE_EN = /^(?:[✅✔]\uFE0F?\s*)?(?:all\s+)?(?:done|sent)[.!;]?$/iu;

// El formato del canal no es prueba de entrega; no convierte la cita de un
// mensaje ni el resultado explícito de correo/Telegram en una orden móvil.
const OTRA_VIA =
  /\b(?:por|v[ií]a|en|on|through|over|by|using)\s+(?:telegram|slack|teams|discord|e-?mail|correo)\b/iu;
const MARCA_CANAL_MOVIL = /\b(?:imessage|whatsapp)\b/iu;
const ES_CORREO =
  /\b(?:he\s+(?:enviado|mandado)|sent)\s+(?:(?:el|un|tu|the|your|an?)\s+)?(?:correo|e-?mail)\b/iu;
const ES_CITA = /^\s*(?:>|['"\x60«“]|(?:ejemplo|borrador|cita|example|draft|quote)\s*:)/iu;
const LISTA = /^(?:[-+*]|\d{1,3}[.)])\s+/u;
const ENFASIS_INICIAL = /^((?:[✅✔]\uFE0F?\s*)?)(\*\*|__|\*|_)(?=\S)/u;
const MARCA_NUMERADA = /^\s*\d{1,3}[.)]\s*$/u;
function frases(text: string): string[] {
  const partes: string[] = [];
  for (const frase of text.split(/(?<=[.!?;][*_]{0,2}\s)|(?<=\n)/u)) {
    const ultima = partes.at(-1);
    if (ultima && MARCA_NUMERADA.test(ultima)) partes[partes.length - 1] = ultima + frase;
    else partes.push(frase);
  }
  return partes;
}
const textoAfirmado = (f: string) =>
  f
    .trim()
    .replace(LISTA, '')
    .replace(ENFASIS_INICIAL, '$1')
    .replace(/[*_]{1,2}(?=[.!?;]?$)/u, '')
    .trim();
const afirmacionOtraVia = (f: string) =>
  (OTRA_VIA.test(f) || ES_CORREO.test(f)) && !MARCA_CANAL_MOVIL.test(f);
const afirmaEnvio = (f: string) => {
  const frase = textoAfirmado(f);
  return (
    !ES_CITA.test(frase) &&
    !afirmacionOtraVia(frase) &&
    (ENVIO_AFIRMADO.test(frase) ||
      ENVIO_AFIRMADO_EN.test(frase) ||
      ENTREGA_AFIRMADA_ES.test(frase) ||
      ENTREGA_AFIRMADA_EN.test(frase) ||
      CIERRE.test(frase) ||
      CIERRE_EN.test(frase))
  );
};

// Una voz ya reproducida no se puede corregir. Solo si hay un envío sin acuse,
// espera al fin de frase para no recitar «he envia» + «do el WhatsApp». El
// resto del texto (también «pendiente de comprobar») sigue pasando en directo.
export function filtroEnvioProvisional() {
  return filtroAfirmacionProvisional(afirmaEnvio);
}

export function filtroAfirmacionProvisional(omitir: (frase: string) => boolean) {
  let pendiente = false;
  let resto = '';
  let cierreOmitido = '';
  return {
    actualizar(esperar: boolean) {
      pendiente = esperar;
      resto = '';
      cierreOmitido = '';
    },
    delta(texto: string) {
      if (!pendiente) return texto;
      // Una apertura Markdown descartada no debe dejar «**» sueltos si el
      // cierre viene partido en uno o varios deltas justo detrás del punto.
      if (cierreOmitido) {
        let i = 0;
        while (i < texto.length && i < cierreOmitido.length && texto[i] === cierreOmitido[i]) i++;
        cierreOmitido = i === texto.length ? cierreOmitido.slice(i) : '';
        texto = texto.slice(i);
      }
      const fin = Math.max(...['.', '!', '?', ';', '\n'].map((c) => texto.lastIndexOf(c)));
      if (fin < 0) {
        resto += texto;
        return '';
      }
      const hasta = fin + 1 + (texto.slice(fin + 1).match(/^[*_]{1,2}(?=\s|$)/u)?.[0].length ?? 0);
      const completas = resto + texto.slice(0, hasta);
      resto = texto.slice(hasta);
      const unidades = frases(completas);
      if (MARCA_NUMERADA.test(unidades.at(-1) ?? '')) resto = (unidades.pop() ?? '') + resto;
      return unidades
        .filter((f, i) => {
          if (!omitir(f)) return true;
          if (i === unidades.length - 1 && !resto) {
            const apertura = ENFASIS_INICIAL.exec(f.trim().replace(LISTA, ''))?.[2];
            const final = f.trimEnd().match(/(?:[.!?;]([*_]{1,2})|([*_]{1,2})[.!?;])$/u);
            const cierre = final?.[1] ?? final?.[2] ?? '';
            if (apertura?.startsWith(cierre)) cierreOmitido = apertura.slice(cierre.length);
          }
          return false;
        })
        .join('');
    },
  };
}

function motivoMovil(
  text: string,
  steps: readonly RunStep[],
  trail?: readonly TrailCall[],
): string | null {
  const pendiente = pendienteMovil(steps, trail);
  if (!pendiente) return null;
  const partes = frases(text);
  if (partes.some(afirmaEnvio)) return pendiente;
  if (
    /\b(?:no (?:he|se ha) (?:enviado|mandado)|pendiente de (?:confirmaci[oó]n|verificar)|sin confirmar)\b/i.test(
      text,
    )
  )
    return null;
  return partes.some(
    (f) =>
      !ES_CITA.test(textoAfirmado(f)) &&
      !afirmacionOtraVia(f) &&
      (claimsExternalAction(f) || claimsDone(f)),
  )
    ? pendiente
    : null;
}

export function unverifiedDone(text: string, steps: readonly RunStep[]): string | null {
  return motivoMovil(text, steps) ?? motivoGeneral(text, steps);
}

/**
 * Por qué el «hecho» de este turno no está comprobado, o null si está bien.
 *
 * Se mira la ÚLTIMA acción que cambiaba algo. Si salió bien y sin aviso, vale. Si
 * falló o dejó aviso, vale solo si después se miró con la misma herramienta (un
 * snapshot, una captura): el modelo vio el resultado y su «hecho» se basa en eso.
 */
function motivoGeneral(text: string, steps: readonly RunStep[]): string | null {
  const external = claimsExternalAction(text);
  let last = -1;
  for (let i = steps.length - 1; i >= 0; i--) {
    const step = steps[i];
    if (step && !isRead(step)) {
      last = i;
      break;
    }
  }
  if (last < 0) {
    return external ? 'este turno no registra ninguna acción que lo confirme' : null;
  }
  const step = steps[last] as RunStep;
  if (step.tool === 'browser' && step.action === 'drag' && step.warn === DRAG_UNVERIFIED) {
    // A snapshot can show the reordered preview even when drop was rejected.
    // A read in the trace, by itself, is not proof that the new order was saved.
    // A caveat about something else in the reply cannot clear this warning.
    return text.trim() ? DRAG_UNVERIFIED : null;
  }
  if (step.tool === 'browser' && step.action === 'upload' && step.warn === UPLOAD_UNVERIFIED) {
    // A snapshot can show only the filename. It cannot clear the uncertainty in
    // either direction. Like drag, this rule is limited to the last mutation.
    return text.trim() ? UPLOAD_UNVERIFIED : null;
  }
  if (!external && !claimsDone(text)) return null;
  const problem = !step.ok
    ? `la última acción (${step.tool}${step.action ? ` · ${step.action}` : ''}) dio error`
    : step.warn
      ? step.warn
      : '';
  if (!problem) return null;
  const lookedAfter = steps.slice(last + 1).some((s) => s.tool === step.tool && s.ok && isRead(s));
  return lookedAfter ? null : problem;
}

/** La línea honesta que se añade a la respuesta cuando el «hecho» no está comprobado. */
export function unverifiedDoneLine(reason: string): string {
  if (MOTIVOS_MOVIL.has(reason)) return `⚠️ Ojo: ${reason}.`;
  if (reason === UPLOAD_UNVERIFIED) {
    return '⚠️ El envío o guardado del fichero no está comprobado. Seleccionarlo no confirma que la página lo enviara o guardara, ni que no lo hiciera. Comprueba el estado antes de pulsar Enviar o repetir.';
  }
  return `⚠️ Ojo, no lo he podido comprobar: ${reason}. Míralo antes de darlo por hecho, o pídeme que lo revise.`;
}

/** ¿Está encendido el revisor? (PA_VERIFICAR_HECHO=0 lo apaga.) */
export function doneCheckOn(env: NodeJS.ProcessEnv = process.env): boolean {
  return (env.PA_VERIFICAR_HECHO ?? '').trim() !== '0';
}

interface Resultado {
  text: string;
  error: string | null;
  steps: readonly RunStep[];
  trail?: readonly TrailCall[];
  tvRecibos?: readonly ReciboTv[];
}

/** Conserva los demás resultados; un fallo móvil no invalida toda la respuesta. */
export function revisarHecho(
  result: Resultado,
  env: NodeJS.ProcessEnv = process.env,
): { text: string; note: string } | null {
  if (!doneCheckOn(env) || result.error !== null) return null;
  const movil = motivoMovil(result.text, result.steps, result.trail);
  const general = motivoGeneral(result.text, result.steps);
  const tv = tvPendientes(result.tvRecibos ?? []);
  const sinPruebaTv = frases(result.text).some((f) =>
    afirmacionTvSinPrueba(f, tv, result.tvRecibos),
  );
  if (!movil && !general && !sinPruebaTv) return null;
  const contenido =
    movil || sinPruebaTv
      ? frases(result.text)
          .filter(
            (f) => !(movil && afirmaEnvio(f)) && !afirmacionTvSinPrueba(f, tv, result.tvRecibos),
          )
          .join('')
          .trim()
      : result.text;
  const notas: string[] = [];
  if (movil) notas.push(unverifiedDoneLine(movil));
  if (sinPruebaTv) notas.push(sinConfirmacionTv(tv));
  if (
    general &&
    (!sinPruebaTv || general === DRAG_UNVERIFIED || general === UPLOAD_UNVERIFIED) &&
    (!movil ||
      result.steps.some(
        (s) => !isRead(s) && s.tool !== 'movil_control' && s.tool !== 'iphone_orden',
      ))
  )
    notas.push(unverifiedDoneLine(general));
  const note = notas.join('\n');
  return { text: `${contenido}\n\n${note}`.trim(), note };
}

export function doneCheckLine(
  result: Resultado,
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  return revisarHecho(result, env)?.note ?? null;
}
