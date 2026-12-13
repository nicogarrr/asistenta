/**
 * Registro único de todo lo que Asistenta guarda en su directorio de estado.
 *
 * Cada nombre de primer nivel de `<estado>/` que el código crea está aquí, con lo que
 * hace con él la copia de seguridad nocturna (`backup.ts`) y quién lo poda
 * (`maintenance.ts`). Antes la copia tenía su propia lista a mano y se quedaban fuera
 * cosas que solo existen aquí (las salidas de rutinas en fichero, el registro de
 * auditoría…). `test/state-files.test.ts` falla si el código usa un nombre nuevo de
 * estado que no está en este registro, o si la copia no cubre lo que dice cubrir.
 *
 * - `backup: 'db'`   base SQLite: se copia con VACUUM INTO (coherente aunque esté abierta).
 * - `backup: 'file'` fichero suelto: se copia tal cual.
 * - `backup: 'dir'`  carpeta: se copia entera.
 * - `backup: 'docs'` docs/: docs.sqlite con VACUUM INTO más el mirror de texto.
 * - `backup: false`  no se copia; `why` dice por qué.
 */

export type StateEntry = {
  /** Nombre de primer nivel dentro del directorio de estado. */
  readonly name: string;
  /** Qué es, en una línea. */
  readonly what: string;
  /** Quién lo poda y con qué ajuste; ausente = crece sin poda. */
  readonly retention?: string;
  /**
   * Para lo que no se copia y nadie poda: por qué está bien que crezca (o que no crece).
   * test/state-files-growth.test.ts exige que lo diga, para que nada crezca sin que se sepa.
   */
  readonly growth?: string;
  /**
   * Poda por antigüedad de ficheros sueltos (PA_FILE_RETENTION_DAYS, maintenance.ts):
   * `sub` limita la poda a un subdirectorio y `match` a los nombres que casan. Sin
   * `match` se poda cualquier fichero (recursivo); nunca se borran directorios.
   */
  readonly prune?: { readonly sub?: string; readonly match?: RegExp };
  /**
   * Ficheros que solo crecen por añadido (jsonl): con PA_FILE_RETENTION_DAYS activo, si
   * pasan de `maxBytes` se recortan dejando las líneas más recientes (≤ la mitad).
   * `file` es relativo a la entrada.
   */
  readonly cap?: readonly { readonly file: string; readonly maxBytes: number }[];
} & (
  | { readonly backup: 'db' | 'file' | 'dir' | 'docs' }
  | { readonly backup: false; readonly why: string }
);

/** Tope de log/web-metrics.jsonl (solo con PA_FILE_RETENTION_DAYS activo). */
export const WEB_METRICS_MAX_BYTES = 5 * 1024 * 1024;

export const STATE_ENTRIES: readonly StateEntry[] = [
  // Bases de datos de la raíz (backup.ts además copia cualquier otro *.db / *.sqlite).
  {
    name: 'agent.db',
    what: 'sesiones, recordatorios, rutinas, vigilancias, ojo de águila',
    backup: 'db',
    retention: 'sesiones: PA_SESSION_RETENTION_DAYS (maintenance.ts, 04:00)',
  },
  { name: 'memory.db', what: 'memoria semántica', backup: 'db' },
  { name: 'goals.db', what: 'objetivos', backup: 'db' },
  { name: 'tareas.json', what: 'tablero semanal de tareas', backup: 'file' },
  {
    name: 'avatar.json',
    what: 'avatar elegido en el panel (nombre/estilo/emoji/color); manda sobre PA_AVATAR_*',
    backup: 'file',
    growth: 'una sola elección normalizada; no crece',
  },
  {
    name: 'personal.json',
    what: 'lo personal con consentimiento: entrevista, perfil vivo, feedback y evals',
    backup: 'file',
    growth: 'acotado por categorías con consentimiento; `pa personal borrar` lo vacía',
  },
  {
    name: 'budget-brake.json',
    what: 'estado del freno de presupuesto diario (día del override manual)',
    backup: 'file',
  },
  {
    name: 'iphone-ordenes.json',
    what: 'órdenes al iPhone por correo: clave del asunto y órdenes sin confirmar',
    backup: 'file',
  },
  {
    name: 'correo-canal.json',
    what: 'cursor del canal de correo (correos ya leídos)',
    backup: 'file',
  },
  {
    name: 'selftest',
    what: 'informes de pa selftest (latest.json/.md, history.jsonl, sello del aviso selftest-aviso.json: máx. 1 aviso/hora)',
    backup: 'dir',
  },
  {
    name: 'recall-metrics',
    what: 'telemetría de recall (recuentos por semana, sin consulta ni contenido): recall-weekly-<semana>.json',
    backup: 'dir',
  },
  {
    name: 'boot-notice.json',
    what: 'hora y resultado del último aviso de arranque (solo si algo falla, una vez por problema; PA_BOOT_NOTICE; lo enseña pa autostart status)',
    backup: 'file',
  },
  {
    name: 'senuelo-aviso.json',
    what: 'hora del último aviso del señuelo (máx. 1 por hora; solo existe con PA_SENUELO=1)',
    backup: 'file',
  },
  { name: 'voice.db', what: 'estado de voz', backup: 'db' },
  {
    name: 'bandeja.db',
    what: 'la bandeja: lo guardado para leer/ver, veredictos y ajustes',
    backup: 'db',
  },
  { name: 'approvals.db', what: 'aprobaciones guardadas', backup: 'db' },
  // Ficheros sueltos (backup.ts además copia cualquier otro *.json de la raíz).
  {
    name: 'conexiones-usos.json',
    what: 'historial de usos de las cuentas conectadas (sin tokens; solo ficha, acción, repo y hora)',
    backup: 'file',
  },
  {
    name: 'conexiones.json',
    what: 'fichas de las cuentas conectadas (solo metadatos; los tokens van en el almacén local)',
    backup: 'file',
  },
  { name: 'mail-rules.json', what: 'tus reglas de correo', backup: 'file' },
  { name: 'mail-cleanup.json', what: 'limpiezas de correo esperando tu OK', backup: 'file' },
  { name: 'mail-unsub-batches.json', what: 'bajas de correo esperando tu OK', backup: 'file' },
  {
    name: 'mail-unsubscribed.json',
    what: 'de qué listas de correo te diste de baja',
    backup: 'file',
  },
  { name: 'modelos.json', what: 'modelo elegido con /modelo en cada conversación', backup: 'file' },
  { name: 'routine-delivery.json', what: 'a dónde va la salida de cada rutina', backup: 'file' },
  {
    name: 'rutinas-reenvio.json',
    what: 'informes de rutinas que Telegram no aceptó, pendientes de reenvío (sobreviven a un reinicio)',
    backup: 'file',
  },
  {
    name: 'rutinas-historial.json',
    what: 'últimas 10 ejecuciones de cada rutina: cuándo, si fallaron, adónde fue y un trozo de la salida (/cron historial y el panel)',
    backup: 'file',
  },
  { name: 'trafico-avisos.json', what: 'lo ya avisado por cada aviso del tráfico', backup: 'file' },
  { name: 'command-routines.json', what: 'rutinas de comando aprobadas', backup: 'file' },
  {
    name: 'latidos.json',
    what: '«vigila esto cada 10 min» en marcha (latido.ts)',
    backup: 'file',
  },
  {
    name: 'parado-a-proposito.json',
    what: 'cuándo se paró Asistenta con pa stop (el vigilante la deja apagada hasta reiniciar el PC o pa iniciar)',
    backup: 'file',
  },
  {
    name: 'vigilante.json',
    what: 'última revisión del vigilante de autoarranque (pa autostart status)',
    backup: 'file',
  },
  {
    name: 'vigilante-tarea.json',
    what: 'huella de la tarea del vigilante registrada en Windows (para ponerla al día tras actualizar)',
    backup: 'file',
  },
  {
    name: 'autoupdate',
    what: 'autoactualización desde main: interruptor y último resultado, candado, si está ocupada, los cambios aún por enseñar tras el aviso y el registro de cada fallo (*.log)',
    backup: false,
    why: 'se regenera: el interruptor vuelve a encendido y el resto es diagnóstico',
    retention: 'PA_FILE_RETENTION_DAYS (maintenance.ts, 04:00; apagada por defecto)',
    prune: { match: /\.log$/ },
  },
  {
    name: 'iniciar-ultimo.json',
    what: 'resultado de la última comprobación de pa iniciar (lo enseña pa autostart status)',
    backup: 'file',
  },
  {
    name: 'ordenador-off.json',
    what: '/ordenador off guardado (control del PC apagado tras reiniciar)',
    backup: 'file',
  },
  { name: 'proyectos.json', what: 'proyectos conocidos', backup: 'file' },
  { name: 'temas.json', what: 'temas que sigues y titulares ya vistos', backup: 'file' },
  { name: 'alerts-seen.json', what: 'alertas ya entregadas (evita repetidas)', backup: 'file' },
  {
    name: 'altavoz.json',
    what: 'modo /altavoz por chat (notas de voz suenan al llegar)',
    backup: 'file',
  },
  {
    name: 'telegram-respuestas-recientes.json',
    what: 'últimas 300 respuestas del bot en Telegram (recortadas), para que una reacción 👎/🤔 tras reiniciar sepa a qué responde',
    backup: 'file',
  },
  {
    name: 'avisos-llegada.json',
    what: 'avisos «cuando llegue a casa…» pendientes (se borran al saltar)',
    backup: 'file',
  },
  {
    name: 'preguntar-antes.json',
    what: 'reglas «pregúntame antes de …» del dueño (/permisos preguntar)',
    backup: 'file',
  },
  {
    name: 'intenciones.json',
    what: 'recordatorios por tema del dueño («cuando hable de X, recuérdame Y», /intenciones)',
    backup: 'file',
  },
  {
    name: 'invitaciones-correo.json',
    what: 'invitaciones de calendario del correo ya avisadas («📅 ¿La apunto?», /invitacion off)',
    backup: 'file',
  },
  {
    name: 'enlaces-fijados.json',
    what: 'enlaces fijados con 📌 en «/biblioteca enlaces», por chat',
    backup: 'file',
  },
  {
    name: 'chat-titulos.json',
    what: 'nombres de los grupos de Telegram (para decir a qué grupo va una regla)',
    backup: 'file',
  },
  {
    name: 'lista-compra.json',
    what: 'lista de la compra por chat (/compra, botones para tachar)',
    backup: 'file',
  },
  {
    name: 'mercadona.json',
    what: 'pedido semanal de Mercadona: día del aviso, productos elegidos antes y el pedido en curso',
    backup: 'file',
  },
  { name: 'actions.jsonl', what: 'registro de acciones hechas por el agente', backup: 'file' },
  {
    name: 'mensajes-journal.jsonl',
    what: 'diario de mensajes entrantes/salientes (dedup que sobrevive a reinicios)',
    backup: 'file',
    retention: 'se compacta solo al pasar 10.000 entradas (message-journal.ts)',
  },
  {
    name: 'telegram-updates.jsonl',
    what: 'diario de updates de Telegram reclamados (no reprocesar tras un corte)',
    backup: 'file',
    retention: 'se compacta solo al pasar 5.000 claves vivas (update-journal.ts)',
  },
  {
    name: 'contradicciones.json',
    what: 'cola de revisión de contradicciones de memoria pendientes del dueño',
    backup: 'file',
  },
  {
    name: 'equipo-builds.json',
    what: 'diario de builds del equipo de subagentes (PA_EQUIPO)',
    backup: 'file',
  },
  {
    name: 'fiabilidad.json',
    what: 'onboarding, dispositivos emparejados y última entrega del feed (pa fiabilidad)',
    backup: 'file',
  },
  {
    name: 'dispositivos.json',
    what: 'registro de dispositivos emparejados (pa dispositivos)',
    backup: 'file',
  },
  {
    name: 'feed.json',
    what: 'elementos del feed que deja el daemon para pa fiabilidad feed',
    backup: 'file',
  },
  {
    name: 'dropped-reminders.jsonl',
    what: 'recordatorios que no se pudieron entregar y se descartaron',
    backup: 'file',
  },
  // Carpetas que solo existen aquí.
  {
    name: 'memoria',
    what: 'carpeta de memoria: PERFIL.md, episodios, procedimientos, notas e índice',
    backup: 'dir',
  },
  {
    name: 'memoria-copia',
    what: 'originales de memoria de antes de la migración a memoria/',
    backup: 'dir',
  },
  { name: 'memory', what: 'memoria a largo plazo (markdown por ámbito)', backup: 'dir' },
  { name: 'snapshot', what: 'instantáneas de memoria', backup: 'dir' },
  { name: 'skills', what: 'habilidades aprendidas', backup: 'dir' },
  {
    name: 'habilidades-repetidas.json',
    what: 'recetas repetidas y la oferta pendiente de guardarlas como habilidad',
    backup: 'file',
  },
  {
    name: 'rutas-aprendidas.json',
    what: 'rutas aprendidas del navegador (pasos que se repiten solos, sin pagos)',
    backup: 'file',
  },
  { name: 'playbooks', what: 'playbooks', backup: 'dir' },
  { name: 'undo', what: 'deshacer de memoria', backup: 'dir' },
  { name: 'calendar', what: 'agenda local (sin Google)', backup: 'dir' },
  { name: 'profile', what: 'tu perfil', backup: 'dir' },
  { name: 'services', what: 'servicios registrados', backup: 'dir' },
  { name: 'salidas', what: 'salidas de rutinas entregadas «a fichero»', backup: 'dir' },
  {
    name: 'scripts',
    what: 'tus scripts en eventos y sus aprobaciones (PA_SCRIPTS)',
    backup: 'dir',
  },
  {
    name: 'creados',
    what: 'copia de las gráficas, Excel y PDF que te hago (tarjeta «Páginas», los 40 últimos)',
    backup: false,
    why: 'copias de lo ya enviado por Telegram; se rehacen pidiéndolas otra vez',
    growth: 'no crece: creados.ts se queda con los 40 últimos y como mucho 50 MB',
  },
  {
    name: 'expertos',
    what: 'apuntes por tema del dueño (una carpeta por tema; el índice, rehacible, va en docs/expertos.sqlite)',
    backup: 'dir',
  },
  { name: 'audit', what: 'registro de auditoría de llamadas a herramientas', backup: 'dir' },
  { name: 'factory', what: 'herramientas de la fábrica (TOOL.md editables)', backup: 'dir' },
  { name: 'evolve', what: 'historial de intentos de auto-mejora', backup: 'dir' },
  {
    name: 'evolve-historial',
    what: 'resultado semanal de cada caso de la batería en la base (aparta casos de webs caídas)',
    backup: false,
    why: 'se rehace solo: cada ciclo de evolve anota su semana',
    retention:
      'una hoja por semana ISO; PA_FILE_RETENTION_DAYS poda las viejas (solo cuentan las 3 últimas)',
    prune: { match: /^\d{4}-W\d{2}\.json$/ },
  },
  {
    name: 'docs',
    what: 'memoria de documentos (índice FTS + mirror de texto)',
    backup: 'docs',
    retention: 'PA_DOCUMENT_RETENTION_DAYS (maintenance.ts, 04:00; apagada por defecto)',
  },
  // Lo que no se copia.
  {
    name: 'vault.enc',
    what: 'secretos cifrados',
    backup: false,
    why: 'un duplicado en la misma máquina no protege nada y multiplica dónde viven los secretos',
    growth: 'no crece: un solo fichero que se reescribe',
  },
  {
    name: 'secrets.json',
    what: 'almacén portable de secretos (Linux/macOS/modo portable)',
    backup: false,
    why: 'contiene secretos en texto plano; copiarlo a backups o espejos en la nube los expondría',
    growth: 'no crece: un solo fichero que se reescribe',
  },
  {
    name: 'subtareas-fondo.json',
    what: 'diario de subtareas en segundo plano en curso (core/background-journal.ts)',
    backup: 'file',
    retention:
      'se vacía al terminar cada subtarea; tope de 20 entradas y ninguna se retoma pasadas 24 h',
  },
  {
    name: 'panel-token',
    what: 'token del panel web cuando no hay PA_WEB_TOKEN (se crea solo, solo lo lee el usuario)',
    backup: false,
    why: 'si falta se crea otro; copiarlo solo multiplica dónde vive un secreto',
    growth: 'no crece: una sola línea',
  },
  {
    name: 'agent.pid',
    what: 'pid del daemon',
    backup: false,
    why: 'estado de ejecución',
    growth: 'no crece: se reescribe en cada arranque',
  },
  {
    name: 'agent.pid.start',
    what: 'cuándo arrancó el daemon (para no confundirlo con otro proceso que herede su pid)',
    backup: false,
    why: 'estado de ejecución',
    growth: 'no crece: se reescribe en cada arranque',
  },
  {
    name: 'ultimo-cierre.estado',
    what: 'por qué y cuándo se cerró el daemon la última vez, con el error si lo hubo (lo lee /estado)',
    backup: false,
    why: 'estado de ejecución',
    growth: 'no crece: se reescribe en cada cierre',
  },
  {
    name: 'agent.heartbeat',
    what: 'latido del daemon',
    backup: false,
    why: 'estado de ejecución',
    growth: 'no crece: se reescribe en cada latido',
  },
  {
    name: 'telegram.estado',
    what: 'si Telegram está conectada (lo lee pa status y el icono de la bandeja)',
    backup: false,
    why: 'estado de ejecución',
    growth: 'no crece: se reescribe en cada latido',
  },
  {
    name: 'control',
    what: 'canal de control del daemon',
    backup: false,
    why: 'estado de ejecución',
    growth: 'no crece: canal efímero del daemon',
  },
  {
    name: 'control-win',
    what: 'canal de control del daemon en Windows',
    backup: false,
    why: 'estado de ejecución',
    growth: 'no crece: canal efímero del daemon',
  },
  {
    name: 'log',
    what: 'registros y consumo',
    backup: false,
    why: 'diagnóstico; crece y se regenera',
    retention:
      'diarios 30 días y consumo 400 (PA_LOG_RETENTION_DAYS, maintenance.ts, 04:00); PA_FILE_RETENTION_DAYS',
    // Solo los ficheros diarios (AAAA-MM-DD.jsonl y usage-AAAA-MM-DD.jsonl).
    prune: { match: /^(usage-)?\d{4}-\d{2}-\d{2}\.jsonl$/ },
    // web-metrics.jsonl no es diario: un solo fichero que crece por añadido.
    cap: [{ file: 'web-metrics.jsonl', maxBytes: WEB_METRICS_MAX_BYTES }],
  },
  {
    name: 'botones',
    what: 'ids de los botones de un toque (avisos «✅ Hecho»/«⏰ +1h», /compara «👀 Vigilar»)',
    backup: false,
    why: 'cada botón caduca en 24 h; perderlos solo hace que contesten «ya no sirve»',
    retention:
      'cada id caduca a las 24 h al cargar/escribir; PA_FILE_RETENTION_DAYS (maintenance.ts)',
    prune: {},
  },
  {
    name: 'screenshots',
    what: 'capturas de pantalla',
    backup: false,
    why: 'pesan y se regeneran',
    retention: 'PA_FILE_RETENTION_DAYS (maintenance.ts, 04:00; apagada por defecto)',
    prune: {},
  },
  {
    name: 'browser',
    what: 'perfil del navegador',
    backup: false,
    why: 'pesa y lleva cookies de sesión',
    growth:
      'crece a propósito: es el perfil del navegador (cookies y sesiones); podarlo cerraría sesiones',
  },
  {
    name: 'models',
    what: 'modelos descargados',
    backup: false,
    why: 'pesan y se vuelven a descargar',
    growth:
      'crece a propósito: un fichero por modelo descargado; borrarlo obliga a descargarlo otra vez',
  },
  {
    name: 'voice',
    what: 'temporales de voz y grabaciones',
    backup: false,
    why: 'temporales',
    retention: 'PA_FILE_RETENTION_DAYS (maintenance.ts, 04:00; apagada por defecto)',
    // Solo capturas con marca de tiempo; speaker-profiles.json y demás se quedan.
    prune: { match: /^(ocr|rec|cam|camvid|camav|mic)-\d+\.[a-z0-9]+$/ },
  },
  {
    name: 'ocr-progreso',
    what: 'progreso de PDFs largos a medias (/ocr), para seguir por donde iba',
    backup: false,
    why: 'temporal: se rehace mandando el PDF otra vez',
    retention: 'se borra al terminar; lo que queda a medias, a los 7 días (src/pdfmd/progress.ts)',
  },
  {
    name: 'sessions',
    what: 'temporales de sesión',
    backup: false,
    why: 'las sesiones viven en agent.db',
    growth:
      'acotado: temporales de sesión; las sesiones de verdad viven en agent.db con su retención',
  },
  {
    name: 'media',
    what: 'audios recibidos (para «reprodúcelo»)',
    backup: false,
    why: 'pesan; el original sigue en el chat',
    retention: 'PA_FILE_RETENTION_DAYS (maintenance.ts, 04:00; apagada por defecto)',
    prune: { sub: 'received' },
  },
  {
    name: 'memory-consolidation',
    what: 'copias previas a consolidar la memoria',
    backup: false,
    why: 'ya es una copia de seguridad',
    growth: 'crece a propósito: copia previa a cada consolidación, para poder deshacerla',
  },
  {
    name: 'qa',
    what: 'canal de pruebas QA',
    backup: false,
    why: 'solo pruebas',
    growth: 'solo pruebas: en uso normal no se escribe',
  },
  {
    name: 'backups',
    what: 'las propias copias de seguridad',
    backup: false,
    why: 'es el destino',
    retention: 'se guardan las últimas 7 (backup.ts)',
  },
];

/** Entradas que la copia nocturna debe llevar. */
export function backedUp(kind: 'db' | 'file' | 'dir' | 'docs'): string[] {
  return STATE_ENTRIES.filter((e) => e.backup === kind).map((e) => e.name);
}

export function stateEntry(name: string): StateEntry | undefined {
  return STATE_ENTRIES.find((e) => e.name === name);
}

/** Entradas con poda de ficheros por antigüedad (PA_FILE_RETENTION_DAYS). */
export function prunable(): Array<{ dir: string; match?: RegExp }> {
  return STATE_ENTRIES.flatMap((e) =>
    e.prune
      ? [{ dir: e.prune.sub ? `${e.name}/${e.prune.sub}` : e.name, match: e.prune.match }]
      : [],
  );
}

/** Ficheros de añadido con tope de tamaño (PA_FILE_RETENTION_DAYS). */
export function capped(): Array<{ file: string; maxBytes: number }> {
  return STATE_ENTRIES.flatMap((e) =>
    (e.cap ?? []).map((c) => ({ file: `${e.name}/${c.file}`, maxBytes: c.maxBytes })),
  );
}
