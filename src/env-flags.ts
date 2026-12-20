/**
 * Interruptores del .env que no tienen que ver con la seguridad. Antes solo se
 * encendían con «1»: quien escribía «sí», «true» u «on» se quedaba con la función
 * apagada sin saber por qué. Aquí se leen como lo escribiría una persona, y
 * `pa doctor` avisa de los valores que no se entienden.
 *
 * Los interruptores de seguridad (PA_CORREO_CANAL, PA_QA_CHANNEL,
 * PA_QA_OWNER_DM, PA_SPEAKER_VERIFY, PA_TAINT_GATE) NO pasan por aquí: siguen
 * aceptando solo su valor exacto.
 */

const SI = new Set(['1', 'si', 'true', 'yes', 'on', 'activado', 'activo']);
const NO = new Set(['0', 'no', 'false', 'off', 'apagado', 'desactivado']);

const plain = (v: string | undefined) =>
  (v ?? '').trim().toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');

/** Interruptor normal del .env: sí/no como lo escribe una persona; vacío o raro → por defecto. */
export function envSwitch(value: string | undefined, byDefault: boolean): boolean {
  const v = plain(value);
  if (SI.has(v)) return true;
  if (NO.has(v)) return false;
  return byDefault;
}

/** Interruptores que `pa doctor` revisa (solo los que no son de seguridad). */
export const ENV_SWITCHES: ReadonlyArray<{ name: string; byDefault: boolean }> = [
  { name: 'PA_SEMANTIC_RECALL', byDefault: true },
  { name: 'PA_MEMORY_CONSOLIDATE', byDefault: true },
  // Correcciones del dueño → reglas aprendidas (memory/learned-rules.ts).
  { name: 'PA_LEARN_CORRECTIONS', byDefault: true },
  { name: 'PA_ROUTINE_CATCHUP', byDefault: true },
  { name: 'PA_AUTO_RETRY', byDefault: true },
  // Tareas pasadas al agente (pull to agent): una por vez, solo del chat privado del dueño.
  { name: 'PA_TAREAS_AGENTE', byDefault: true },
  // Active Memory: el extractor guarda también lo temporal, con fecha de caducidad.
  { name: 'PA_MEMORIA_CADUCA', byDefault: false },
  // Memoria selectiva por relevancia con presupuesto (memory/context.ts): núcleo
  // estable pequeño + relevantes del turno en bloque volátil. 0 = índice clásico.
  { name: 'PA_MEMORIA_SELECTIVA', byDefault: true },
  // Diferir esquemas de herramientas en todos los modos (core/harness.ts):
  // núcleo mínimo + precarga por patrón en full. 0 = eager total, como antes.
  { name: 'PA_DIFERIR_HERRAMIENTAS', byDefault: true },
  // Ahorro: lee el correo (solo lectura) cada 6 h para apuntar suscripciones y cargos repetidos.
  { name: 'PA_AHORRO_ESCANEO', byDefault: false },
  // El feed personal no tiene flag: vive en proactividad (/feed, /briefings).
  // PA_DISPOSITIVOS no va aquí: es de seguridad (solo «1» exacto,
  // ver dispositivos/registro.ts).
  // Avisos de compromisos vencidos/próximos: fuera solo con flag y árbitro global.
  { name: 'PA_COMPROMISOS_AVISOS', byDefault: false },
  // Diario de recuperación + reanudación tras caída (src/recuperacion/).
  // Apagado hasta cablearlo en el arranque y probarlo en vivo.
  { name: 'PA_RECUPERACION', byDefault: false },
  // Tintero: inferencia local en GPU (preset tintero). Apagado por defecto;
  // sin PA_TINTERO=1 el preset y el enrutado tinter:modelo fallan cerrado.
  { name: 'PA_TINTERO', byDefault: false },
  // Resúmenes episódicos día/semana + cierre de sesiones inactivas
  // (memory/episodica-resumenes.ts). Apagado: sin esto, solo el resumen
  // que escriba quien cierra la sesión, como antes.
  { name: 'PA_RESUMENES_EPISODICOS', byDefault: false },
  // Proactividad adaptativa desde el feedback útil/no-útil
  // (personal/proactividad-adaptativa.ts): solo estrecha lo de /avisos.
  { name: 'PA_PROACTIVIDAD_ADAPTATIVA', byDefault: false },
  // Autoformación diaria 08:00 + examen domingo 20:00 (src/autoformacion.ts):
  // busca novedades, puntúa y entrega máximo 5; aplicar exige aprobación.
  { name: 'PA_AUTOFORMACION', byDefault: true },
  // PA_MULTIUSUARIO no va aquí: es de seguridad (solo «1» exacto,
  // ver usuarios/roles.ts), como PA_DISPOSITIVOS.
];

/** Lee un interruptor de ENV_SWITCHES con su valor por defecto. */
export function envSwitchOn(name: string, env: NodeJS.ProcessEnv = process.env): boolean {
  const spec = ENV_SWITCHES.find((s) => s.name === name);
  return envSwitch(env[name], spec?.byDefault ?? false);
}

const shown = (v: string) => v.replace(/[^\p{L}\p{N} :.,_-]/gu, '').slice(0, 30);

/** Línea de `pa doctor` solo si algún interruptor tiene un valor que no se entiende. */
export function envSwitchesDoctorLine(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const bad = ENV_SWITCHES.filter(({ name }) => {
    const v = plain(env[name]);
    return v !== '' && !SI.has(v) && !NO.has(v);
  }).map(({ name }) => `${name} «${shown((env[name] ?? '').trim())}»`);
  if (bad.length === 0) return undefined;
  return `ajustes         no entiendo ${bad.join(', ')}: pon 1 para activarlo o 0 para apagarlo`;
}

/**
 * Ajustes numéricos que se leían con Number(): «30 días» o «20 MB» daban NaN y el
 * ajuste se quedaba apagado o en su valor por defecto sin avisar. `pa doctor` lo dice.
 */
const ENV_NUMBERS: ReadonlyArray<{ name: string; ok: (v: string) => boolean; example: string }> = [
  { name: 'PA_FILE_RETENTION_DAYS', ok: (v) => /^\d+(\.\d+)?$/.test(v), example: '30' },
  { name: 'PA_DOCUMENT_RETENTION_DAYS', ok: (v) => /^\d+(\.\d+)?$/.test(v), example: '90' },
  { name: 'PA_LOG_DAY_MAX_MB', ok: (v) => /^\d+(\.\d+)?$/.test(v), example: '20' },
  // Webhook: «20 por minuto» o «0» dejaban el límite en 10 sin avisar.
  { name: 'PA_WEBHOOK_PER_MINUTE', ok: (v) => /^\d+$/.test(v) && Number(v) >= 1, example: '10' },
  // Computer Use: solo aviso; cómo se lee el ajuste no cambia (src/screen/windows.ts).
  { name: 'PA_COMPUTER_PASTE_SETTLE_MS', ok: (v) => /^\d+$/.test(v), example: '400' },
  {
    name: 'PA_COMPACT_TOKENS',
    ok: (v) => /^\d+k?$/i.test(v.replace(/[\s._,]/g, '')),
    example: '100000',
  },
];

/** Línea de `pa doctor` solo si algún ajuste numérico tiene un valor que no es un número. */
export function envNumbersDoctorLine(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const bad = ENV_NUMBERS.filter(({ name }) => {
    const v = (env[name] ?? '').trim();
    return v !== '' && !ENV_NUMBERS.find((n) => n.name === name)?.ok(v);
  }).map(
    ({ name, example }) =>
      `${name} «${shown((env[name] ?? '').trim())}» (pon solo un número, p. ej. ${example})`,
  );
  if (bad.length === 0) return undefined;
  return `ajustes         no entiendo ${bad.join('; ')}`;
}
