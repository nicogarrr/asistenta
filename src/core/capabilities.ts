/**
 * Catálogo de capacidades (paso P1 del plan de cohesión).
 *
 * Antes, lo que sabíamos de cada herramienta vivía en cuatro listas sueltas que tenían
 * que coincidir a mano:
 * - qué herramientas mueven la máquina (el mutex del daemon) — `core/tool-registry.ts`;
 * - cuáles solo existen con escritorio Windows — `platform.ts`;
 * - cuáles se pueden llamar en cualquier hilo sin preguntar — `core/toolset.ts`;
 * - cuáles se cargan bajo demanda y con qué palabras — `core/toolset.ts`.
 *
 * Ahora hay una entrada por herramienta aquí y esas cuatro listas se derivan de ella.
 * Optimización de tokens: solo las 8 herramientas universales (`done`, `preguntar`,
 * `memory`, `web`, `fetch`, `read`, `list`, `reminder`) más `cargar_herramienta` van
 * cargadas de inicio; el resto (~60 herramientas de dominio) se cargan automáticamente
 * cuando el mensaje encaja con su patrón o a demanda con `cargar_herramienta` (por
 * nombre o por grupo). Esto recorta ~80-85 % de los tokens de schemas por turno.
 *
 * Las reglas de «preguntar siempre» de `permissions.ts` NO viven aquí: son de la Gate y
 * dependen de la acción, no solo del nombre de la herramienta.
 *
 * Este módulo no importa nada de la app, para que cualquiera pueda importarlo sin ciclos.
 */

/** Carga bajo demanda: la herramienta se ofrece al modelo solo si el texto la pide. */
export interface DeferredSpec {
  pattern: RegExp;
  /** One line for the loader: what the tool is for. */
  purpose: string;
  /** Grupo lógico para cargar varias herramientas afines en una sola llamada. */
  group?: string;
  /** Nombres alternativos del cargador, nunca se envían como nombres de llamada. */
  aliases?: readonly string[];
}

export interface Capability {
  /** Nombre de la herramienta tal y como la ve el modelo. */
  name: string;
  /** Mueve la máquina (ratón, teclado, ficheros, navegador, cobros, audio): pasa por el mutex del daemon. */
  machine?: boolean;
  /** Solo existe con el escritorio Windows (PA_DESKTOP); en modo servidor no se ofrece. */
  desktopOnly?: boolean;
  /** Se puede llamar en cualquier hilo sin aprobación (la Gate puede seguir preguntando por acción). */
  threadAllow?: boolean;
  /** Se carga bajo demanda cuando el texto del turno encaja con el patrón. */
  deferred?: DeferredSpec;
  /** Nota corta para humanos: por qué tiene estos metadatos. */
  note?: string;
}

/** Nombre de la herramienta que carga las diferidas. */
export const LOADER_TOOL_NAME = 'cargar_herramienta';

/**
 * Una entrada por herramienta con algún metadato. El orden importa: las listas
 * derivadas lo conservan (THREAD_ALLOW_TOOLS y el orden de carga de las diferidas).
 */
export const CAPABILITIES: readonly Capability[] = [
  // --- Core universal (siempre cargadas: 8 + cargar_herramienta) ---
  { name: 'read', threadAllow: true },
  { name: 'list', threadAllow: true },
  { name: 'fetch', threadAllow: true },
  {
    name: 'resumen_video',
    threadAllow: true,
    deferred: {
      group: 'media',
      pattern:
        /youtube\.com|youtu\.be|x\.com\/.+\/status|twitter\.com|resum[ea].*v[íi]deo|v[íi]deo.*resum|transcrib/i,
      purpose: 'resumir un vídeo de YouTube o X',
    },
    note: 'Resumen de un vídeo de YouTube o X: solo lee (subtítulos o audio transcrito en el PC).',
  },
  {
    name: 'resumen_pdf',
    threadAllow: true,
    deferred: {
      group: 'documentos',
      aliases: ['pdf_summary'],
      pattern:
        /\.pdf\b|\bsummari[sz]e\b.*\bpdf\b|\bpdf\b.*\bsummary\b|resum[ea].*pdf|pdf.*resum|lee(?:r)? (?:el |este )?pdf/i,
      purpose: 'descargar y resumir un PDF por enlace',
    },
    note: 'Resumen de un PDF por enlace: descarga y lee el texto, no envía nada.',
  },
  { name: 'done', threadAllow: true },
  { name: 'preguntar', threadAllow: true },
  { name: 'memory', threadAllow: true },
  { name: 'reminder', threadAllow: true },
  {
    name: 'rutina',
    threadAllow: true,
    deferred: {
      group: 'organizacion',
      aliases: ['routine', 'routines'],
      pattern:
        /\brutina|\broutines?\b|\bcron\b|cada (?:d[íi]a|lunes|martes|mi[ée]rcoles|jueves|viernes|s[áa]bado|domingo|semana|mes|ma[ñn]ana|noche|hora)|programad[ao]|automatiza/i,
      purpose: 'rutinas programadas periódicas',
    },
    note: 'Rutinas de agente programadas («cada lunes a las 9 revisa el gasto»): escribe en el registro local; cada ejecución pasa por la Gate como un turno.',
  },
  {
    name: 'latido',
    threadAllow: true,
    deferred: {
      group: 'organizacion',
      pattern:
        /\blatido|vigila(?:r|me)? cada|av[íi]same cuando (?:cambie|llegue|salga|abra|termine)/i,
      purpose: 'vigilancias temporales periódicas (latidos)',
    },
  },
  {
    name: 'tareas',
    threadAllow: true,
    deferred: {
      group: 'organizacion',
      aliases: ['task', 'tasks', 'to-do'],
      pattern:
        /\b(?:tareas?|tasks?|to-do|to do list|pendientes?)\b|tablero|apunta(?:r)? (?:esta )?tarea/i,
      purpose: 'tablero de tareas pendientes',
    },
  },
  {
    name: 'aviso_llegada',
    threadAllow: true,
    deferred: {
      group: 'organizacion',
      pattern: /cuando llegue|al llegar|ubicaci[óo]n|geofenc|aviso de llegada/i,
      purpose: 'avisos al llegar a un lugar',
    },
    note: 'Avisos por lugar con la ubicación en directo; solo apunta, no envía nada fuera.',
  },
  {
    name: 'compra',
    threadAllow: true,
    deferred: {
      group: 'compras',
      aliases: ['shopping_list', 'lista_de_la_compra'],
      pattern:
        /\bshopping list\b|lista de la compra|a[ñn]ade a la compra|qu[ée] falta comprar|supermercado/i,
      purpose: 'lista de la compra del chat',
    },
    note: 'Lista de la compra del chat.',
  },
  {
    name: 'mercadona',
    deferred: {
      group: 'compras',
      pattern: /\bmercadona\b|pedido semanal|carrito de mercadona/i,
      purpose: 'pedido semanal de Mercadona',
    },
    note: 'Solo lee o cambia el día del pedido semanal; pedir y pagar van con botones y «✅ Confirmar pedido» del dueño.',
  },
  {
    name: 'enlace_pago',
    deferred: {
      group: 'compras',
      pattern: /enlace de pago|p[áa]same el carrito|pagar en el iphone|link de pago/i,
      purpose: 'enviar carrito o enlace de pago al iPhone',
    },
    note: 'Solo manda al dueño el carrito o el enlace de pago para que pague él en el iPhone; nunca paga ni rellena nada.',
  },
  {
    name: 'temas',
    threadAllow: true,
    deferred: {
      group: 'organizacion',
      pattern: /\btemas?\b|noticias sobre|seguimiento de noticias|intereses/i,
      purpose: 'temas de interés y seguimiento de noticias',
    },
  },
  {
    name: 'correo_reglas',
    deferred: {
      group: 'correo',
      pattern:
        /regla(?:s)? de correo|filtra(?:r)? correo|archiva(?:r)?|papelera.*correo|boletines|newsletter/i,
      purpose: 'reglas automáticas de clasificación de correo',
    },
    note: 'Clasifica el correo y guarda reglas del dueño; no mueve ni borra correo. Sin threadAllow: en otros hilos pregunta.',
  },
  {
    name: 'agenda',
    threadAllow: true,
    deferred: {
      group: 'calendario',
      pattern:
        /\bagenda\b|\bmeeting schedule\b|calendario|qu[ée] tengo (?:hoy|ma[ñn]ana|esta semana|el )|\bcitas?\b|reuni[óo]n|evento/i,
      purpose: 'agenda unificada y citas',
    },
  },
  {
    name: 'cuentas',
    threadAllow: true,
    deferred: {
      group: 'correo',
      pattern: /\bcuentas?\b|contrase[ñn]a|gestor de claves|bitwarden|credencial|vault/i,
      purpose: 'listar o buscar cuentas guardadas',
    },
    note: 'listar/buscar del gestor de contraseñas: nunca devuelve la contraseña.',
  },
  {
    name: 'opengym',
    threadAllow: true,
    deferred: {
      group: 'dispositivos',
      pattern:
        /opengym|entrenamiento|entreno|gimnasio|gym|series|repeticiones|peso muerto|press banca/i,
      purpose: 'consultar entrenamientos de openGym',
    },
  },
  {
    name: 'book',
    threadAllow: true,
    deferred: {
      group: 'media',
      pattern:
        /\blibros?\b|epub|gutenberg|novela|leer libro|p[áa]same el libro|b[úu]scame el libro/i,
      purpose: 'buscar y descargar libros de dominio público',
    },
  },
  {
    name: 'repartos',
    threadAllow: true,
    deferred: {
      group: 'compras',
      pattern:
        /\bpaquetes?\b|repartos?|env[íi]os?\b|seguimiento|tracking|correos express|(?:paquete|env[íi]o).*correos|seur|mrw|gls|dhl|amazon.*llega/i,
      purpose: 'seguimiento de paquetes y repartos',
    },
  },
  {
    name: 'objetivo',
    threadAllow: true,
    deferred: {
      group: 'organizacion',
      pattern: /\bobjetivos?\b|\bmetas?\b|plan a largo plazo|proponer plan/i,
      purpose: 'objetivos y metas a largo plazo',
    },
    note: 'propose/list/pause/resume/cancel/avance libres; `activar` es always-ask en la propia Gate.',
  },
  {
    name: 'compromisos',
    threadAllow: true,
    deferred: {
      group: 'organizacion',
      aliases: ['commitments'],
      pattern:
        /\b(?:compromisos?|commitments?)\b|apunta (la|el|esta|este)? ?(reserva|cita|entrega)|sigue (esta|la) (reserva|entrega)|qu[ée] tengo pendiente|pendientes? (con fecha|de seguimiento)/i,
      purpose: 'compromisos rastreados: reservas, entregas y planes con fecha hasta resolverlos',
    },
    note: 'apuntar/listar/anotar/cerrar/cancelar/reabrir libres; los avisos fuera van tras flag y árbitro.',
  },
  {
    name: 'gestion',
    threadAllow: true,
    deferred: {
      group: 'organizacion',
      pattern: /\btr[áa]mites?\b|\bgesti[óo]n\b|paso a paso|expediente/i,
      purpose: 'trámites y gestiones por pasos',
    },
    note: 'preparar/paso/completar/cancelar/listar/estado libres; `ejecutar` es always-ask en la propia Gate.',
  },
  {
    name: 'browser',
    machine: true,
    deferred: {
      group: 'navegador',
      pattern:
        /https?:\/\/|www\.|\b[\w-]+\.(com|es|org|net|io|eu|gob|cat)\b|\bwebs?\b|p[áa]gina|navega|internet|google|youtube|amazon|booking|airbnb|wikipedia|(?:busca|mira) en (?!mis (?:documentos|archivos|pdfs|notas)\b)|reserva|(?<!lista de la |lista de |a la )\bcomprar?\b|login|inicia(r)? sesi[óo]n|formulario|captcha|renfe|\btren(?:es)?\b|vuelo|hotel|billete|cita previa|pedir cita|rellena|descarga/i,
      purpose: 'navegar por webs, rellenar formularios, elegir fechas y autocompletados',
    },
  },
  {
    name: 'tarea_navegador',
    deferred: {
      group: 'navegador',
      pattern:
        /tarea.*(navegador|web)|reanuda|retoma.*(tarea|formulario)|paso.*en vuelo|quedó a medias|quedo a medias/i,
      purpose:
        'diario de tareas web reanudables: pasos declarados, pausa por aprobación, reanudar sin repetir',
    },
    note: 'Solo lleva el diario local con recibos; actuar en la web sigue siendo browser. Confirmar un paso en vuelo pregunta siempre.',
  },
  {
    name: 'delegate',
    threadAllow: true,
    note: 'subagentes y especialistas con Gate propia; registro listar/enviar/cerrar y presupuesto por hijo; notas/pc/tv/hogar preguntan cada accion que cambia algo.',
    deferred: {
      group: 'organizacion',
      pattern:
        /delega|subagente|sub-agente|especialista|en paralelo|multi-?agente|varios agentes|coordinador|reparte.*(tareas|agentes)/i,
      purpose:
        'pasar una tarea larga a un especialista (correo, calendario, notas, web, pc, tv, hogar) o a un subagente aislado',
    },
  },
  {
    name: 'equipo',
    threadAllow: true,
    note: 'orquestador EXPLORER->PLANNER->IMPLEMENTER sobre delegate; no escribe: propone y el agente aplica con su puerta. Solo existe con PA_EQUIPO=1.',
    deferred: {
      group: 'dev',
      pattern:
        /build grande|refactor|migra(r|ci[óo]n)?\b|multi-?archivo|varios archivos|equipo de build|implementa(r)? (un|una|el|la)? ?(feature|m[óo]dulo|sistema)|reescribe/i,
      purpose:
        'build grande de código en varios archivos: explora, planifica y propone cada cambio sin escribir nada',
    },
  },
  { name: LOADER_TOOL_NAME, threadAllow: true },
  {
    name: 'computer',
    machine: true,
    desktopOnly: true,
    deferred: {
      group: 'escritorio',
      pattern:
        /pantalla|captura|screenshot|escritorio|rat[óo]n|clic|click|teclado|abre\s+(?:el\s+|la\s+)?(?:excel|word|chrome|edge|app|programa|carpeta|bloc|spotify|discord|vscode)|usa(?:r)? el (?:pc|ordenador)|en el (?:pc|ordenador)\b/i,
      purpose: 'ver pantalla, mover ratón y escribir en el PC',
    },
  },
  {
    name: 'shell',
    machine: true,
    desktopOnly: true,
    deferred: {
      group: 'escritorio',
      pattern:
        /\bshell\b|terminal|consola|powershell|comando|ejecuta|\bscripts?\b|\bgit\b|\bnpm\b|\bnode\b|\bpython\b|docker|proceso/i,
      purpose: 'ejecutar comandos en el terminal del PC',
    },
  },
  {
    name: 'checkout',
    machine: true,
    deferred: {
      group: 'compras',
      pattern: /\bcheckout\b|comprar|pagar|carrito|pedido|reserva(?:r)?|billete|vuelo|hotel/i,
      purpose: 'preparar un formulario de compra o reserva (sin pagar)',
    },
  },
  {
    name: 'write',
    machine: true,
    deferred: {
      group: 'escritorio',
      pattern:
        /escribe|escribir|guarda(?:r)? (?:en |el |un )?(?:archivo|fichero)|crea(?:r)? (?:el |un )?(?:archivo|fichero)|edita(?:r)? (?:el )?(?:archivo|fichero)|modifica(?:r)? (?:el )?(?:archivo|fichero)/i,
      purpose: 'crear o modificar archivos en disco',
    },
  },
  {
    name: 'media',
    machine: true,
    desktopOnly: true,
    deferred: {
      group: 'media',
      // Captura/reproducción (cámara, micrófono, grabar, reproducir) siempre;
      // «foto/imagen» a secas solo fuera de un contexto OCR: extraer el texto
      // de una imagen escaneada es trabajo de ocr_local, y cargar también
      // media quemaba esquema sin usarlo. «Haz una foto y extrae el texto»
      // sigue cargando media por el verbo de captura.
      pattern:
        /audio|voz|v[íi]deo|c[áa]mara|micr[óo]fono|graba|sonido|m[úu]sica|nota de voz|en vivo|\blive\b|reproduce|(?:haz|saca|toma|take|shoot)\s+(?:una?\s+|a\s+|the\s+)?(?:foto|photo|imagen|image)|^(?![\s\S]*(?:\bocr\b|escanead[ao]s?|\bscanned\b|extrae(?:r)?\s+(?:el\s+)?texto|extract\s+(?:the\s+)?text|texto\s+de\s+(?:esta|la|una)\s+(?:imagen|foto)|text\s+from\s+(?:this|the|an?)\s+(?:image|photo|scan)))[\s\S]*(?:foto|imagen|photo|image)|^(?!.*\b(?:tele|tv|televisi[óo]n)\b).*sube el volumen/i,
      purpose: 'audio, voz, fotos, vídeo, cámara y micrófono',
    },
  },
  {
    name: 'windows',
    desktopOnly: true,
    deferred: {
      group: 'escritorio',
      pattern:
        /ventanas?|minimiza|maximiza|enfoca|cambia de ventana|qu[ée] hay abierto|escritorio|\b(?:excel|word)\b/i,
      purpose: 'listar y enfocar ventanas de Windows',
    },
  },
  {
    name: 'ocr',
    desktopOnly: true,
    deferred: {
      group: 'escritorio',
      pattern: /\bocr\b|lee(?:r)? (?:el texto de )?(?:la )?pantalla|texto en pantalla/i,
      purpose: 'leer texto visible en la pantalla (OCR)',
    },
  },
  {
    name: 'system',
    desktopOnly: true,
    deferred: {
      group: 'escritorio',
      pattern:
        /^(?!.*\b(?:tele|tv|televisi[óo]n)\b).*\bvolumen\b|brillo|bater[íi]a|\b(?:cpu|ram|discos?|espacio|red|redes|wifi)\b|bluetooth|suspende|apaga el pc|reinicia el pc|portapapeles|sistema/i,
      purpose: 'ajustes e información del sistema Windows',
    },
  },
  {
    name: 'actualizarme',
    deferred: {
      group: 'dev',
      pattern: /actual[íi]zate|actualizar(?:me)?|nueva versi[óo]n|autoupdate/i,
      purpose: 'comprobar o lanzar autoactualización de Asistenta',
    },
    note: 'lanza el actualizador aparte (pa autoupdate boton); solo en el chat privado del dueño.',
  },
  {
    name: 'tv',
    desktopOnly: true,
    deferred: {
      group: 'dispositivos',
      pattern:
        /\btele\b|\btv\b|televisi[óo]n|netflix|youtube en la tele|canal\b|pon la uno|volumen.*tele|enciende la tele|apaga la tele|hdmi|webos/i,
      purpose: 'encender y controlar la tele LG/smart TV',
    },
    note: 'hardware de la LAN (TV LG por SSAP): solo lo alcanza el PC de escritorio.',
  },
  {
    name: 'iphone',
    desktopOnly: true,
    deferred: {
      group: 'dispositivos',
      pattern: /\biphone\b|m[óo]vil|tel[ée]fono|\bios\b/i,
      purpose: 'controlar el iPhone por puente/BLE',
    },
    note: 'puente ESP32 del iPhone en la LAN, o el Bluetooth del propio PC con Windows (PA_IPHONE_BLE=1): solo lo alcanza el PC de escritorio. texto/screenshot leen; los pasos sueltos (solos si hay puente configurado, o siempre con PA_IPHONE_BLE=1; PA_IPHONE_GESTOS=0 los apaga) piden permiso.',
  },
  {
    name: 'iphone_pantalla',
    deferred: {
      group: 'dispositivos',
      pattern: /pantalla del iphone|mira el iphone|wda\b/i,
      purpose: 'ver/tocar pantalla del iPhone por WDA',
    },
    note: 'iPhone por WebDriverAgent (PA_IPHONE_WDA=1, experimental): mirar es lectura; tocar y escribir piden aprobación.',
  },
  {
    name: 'movil_control',
    deferred: {
      group: 'dispositivos',
      pattern: /\b(?:iphone|android|m[óo]vil|tel[ée]fono|stardive|ictrl|adb)\b/i,
      purpose: 'ver/tocar iPhone (iCTRL) o Android (ADB) por el puente de Windows',
    },
    note: 'puente Stardive-Windows (PA_MOVIL_PUENTE=1 + token, experimental): mirar es lectura; tocar y escribir piden aprobación cada vez, sin «Siempre».',
  },
  {
    name: 'iphone_orden',
    deferred: {
      group: 'dispositivos',
      // Anclado a verbos de orden o a «en el iPhone/móvil»: charlar DE whatsapp,
      // alarmas o linternas no precarga la herramienta; pedir que se haga, sí.
      pattern:
        /atajo.*iphone|orden.*iphone|en (?:el|mi) (?:iphone|m[óo]vil)|(?:manda|env[íi]a|escribe)[^.!?]{0,40}\b(?:whatsapp|imessage|mensaje)\b|\bwhatsapp a\b|\bllama(?:r)? a\b|haz una llamada|abre (?:la app|el enlace|la url)\b|(?:pon|ponme|crea|a[ñn]ade|activa)[^.!?]{0,40}\b(?:recordatorio|alarma|temporizador|evento en el iphone)\b|(?:enciende|apaga|activa|desactiva)[^.!?]{0,30}\b(?:linterna|foco|no molestar)\b|(?:sube|baja|ajusta|pon)[^.!?]{0,30}\bbrillo\b|copia[^.!?]{0,60}portapapeles|(?:crea|apunta)[^.!?]{0,30}\bnota\b[^.!?]{0,30}(?:iphone|m[óo]vil)/i,
      purpose: 'enviar una orden al iPhone vía Atajos',
    },
    note: 'órdenes al iPhone por correo+polling (atajo «Orden de Asistenta»): abrir app/URL, WhatsApp, iMessage, llamada, recordatorio, evento, música, alarma, temporizador, nota, linterna, foco, brillo, portapapeles y ping; cada una pide aprobación salvo ping/estado. Un recordatorio sin mencionar el iPhone es de la herramienta reminder, no de esta.',
  },
  {
    name: 'gerarai',
    deferred: {
      group: 'gerarai',
      pattern: /gerarai|\btesis\b|mi cartera|alertas? de (?:inversi[óo]n|cartera)/i,
      purpose: 'ver las tesis, la cartera y las alertas de GerarAI (solo lectura)',
    },
    note: 'vista de solo lectura de GerarAI por el enlace /link; no opera ni envía nada.',
  },
  {
    name: 'prepara_viaje',
    deferred: {
      group: 'espana',
      pattern: /\/viaje\b|prep[áa]rame el viaje|trenes? (?:a|de|el)\b|viaje (?:a|en tren)/i,
      purpose: 'preparar un viaje de un día: trenes Renfe, incidencias DGT, tiempo y agenda',
    },
    note: 'plan de viaje de solo lectura (Renfe sin reservar, DGT, tiempo, festivos, calendario).',
  },
  {
    name: 'boe',
    deferred: {
      group: 'espana',
      pattern: /\bboe\b|bolet[íi]n oficial|subvenci[óo]n|oposici[óo]n|leyes hoy/i,
      purpose: 'consultar el sumario del BOE',
    },
    note: 'sumario del BOE (API de datos abiertos, sin clave): lectura por red; el aviso es una rutina local.',
  },
  {
    name: 'gasolineras',
    deferred: {
      group: 'espana',
      pattern: /gasolinera|gasolina|di[ée]sel|gas[óo]leo|repostar|combustible/i,
      purpose: 'gasolineras más baratas de España',
    },
    note: 'gasolineras más baratas (API del Ministerio, sin clave): lectura por red; el aviso es una rutina local.',
  },
  {
    name: 'ocr_local',
    deferred: {
      group: 'documentos',
      pattern:
        /\bocr\b|escanead[ao]s?|\bscanned\b|extrae(?:r)?\s+(?:el\s+)?texto|extract\s+(?:the\s+)?text|lee(?:r)?\s+(?:el\s+texto\s+de\s+)?(?:la\s+|esta\s+|una\s+)?imagen|read\s+(?:the\s+text\s+(?:from|in)\s+)?(?:the\s+|this\s+|an?\s+)?(?:image|photo|scan)|texto\s+de\s+(?:esta|la|una)\s+(?:imagen|foto)|text\s+from\s+(?:this|the|an?)\s+(?:image|photo|scan)/i,
      purpose: 'OCR local de imágenes y PDFs escaneados',
    },
    note: 'OCR local opcional (PA_OCR_LOCAL=1): lee una imagen/PDF de las carpetas permitidas; la Gate decide.',
  },
  {
    name: 'festivos',
    deferred: {
      group: 'espana',
      pattern: /\bfestivos?\b|d[íi]a festivo|puente\b|calendario laboral/i,
      purpose: 'festivos nacionales y autonómicos',
    },
    note: 'festivos nacionales y de tu comunidad (date.nager.at, sin clave): solo lectura por red.',
  },
  {
    name: 'conexiones_leer',
    deferred: {
      group: 'correo',
      pattern: /conexiones|pull request|\bpr\b|github|cuentas conectadas/i,
      purpose: 'leer cuentas conectadas (Calendario/GitHub)',
    },
    note: 'lectura de las cuentas conectadas con /conexiones (Calendario y PR de GitHub): solo lectura con el token local de una ficha; lo leído cuenta como privado; la Gate decide.',
  },
  {
    name: 'aire',
    deferred: {
      group: 'espana',
      // La misma familia en inglés que ya tienen tiempo (weather) y tráfico
      // (traffic): «pollen» no cargaba aire y el turno se quedaba sin datos.
      pattern:
        /calidad del aire|air quality|\bpolen\b|\bpollen\b|contaminaci[óo]n|\bpollution\b|alergia|\ballerg(?:y|ies|ic)\b|aqi\b/i,
      purpose: 'calidad del aire y nivel de polen',
    },
    note: 'calidad del aire y polen (Open-Meteo/Copernicus, sin clave): solo lectura por red; la Gate decide.',
  },
  {
    name: 'tiempo',
    deferred: {
      group: 'espana',
      aliases: ['clima', 'weather'],
      pattern:
        /\bweather\b|(?<!cu[áa]nto |hace |a )\btiempo\b(?! (?:queda|falta|lleva|tarda|libre|real)\b)|clima|lluvia|llover|temperatura|grados|previsi[óo]n|pron[óo]stico|\bsol\b|viento|fr[íi]o|calor/i,
      purpose: 'previsión meteorológica',
    },
    note: 'previsión del tiempo (Open-Meteo, sin clave): solo lectura por red; la Gate decide.',
  },
  {
    name: 'entregable',
    deferred: {
      group: 'documentos',
      pattern:
        /\bgr[áa]fica|\.xlsx|\.docx|\.pptx|diapositivas|presentaci[óo]n|informe pdf|\bentregable\b|(?:genera|crea|haz|exporta|saca|monta)(?:r|me)?\s+(?:un |una |el |la )?(?:pdf|excel|word|doc|tabla|gr[áa]fica|informe)/i,
      purpose: 'generar gráficas PNG, Excel, Word, PPTX o PDF',
    },
    note: 'gráfica PNG, Excel o PDF con los datos que pasa el modelo: se genera en el PC sin red y solo va a esta conversación; la Gate decide.',
  },
  {
    name: 'google',
    deferred: {
      group: 'calendario',
      pattern: /google (?:calendar|drive|contacts)|contactos|drive\b|calendario|evento|reuni[óo]n/i,
      purpose: 'Google Calendar, Contactos y Drive',
    },
    note: 'Google del dueño (OAuth propio, docs/SETUP-INTEGRACIONES.md): buscar eventos, contactos y Drive es lectura; crear, mover o borrar eventos pregunta siempre (ask-google-calendario); solo el chat privado del dueño.',
  },
  {
    name: 'spotify',
    deferred: {
      group: 'media',
      pattern:
        /\bspotify\b|canci[óo]n|playlist|pon m[úu]sica|siguiente canci[óo]n|pausa la m[úu]sica|altavoz/i,
      purpose: 'controlar reproducción de Spotify',
    },
    note: 'Spotify por su API oficial (PKCE con PA_SPOTIFY_CLIENT_ID; el control exige Premium): mirar es lectura; poner, pausar o cambiar de altavoz no toca el PC ni dinero; solo el chat privado del dueño.',
  },
  {
    name: 'gastos',
    deferred: {
      group: 'finanzas',
      aliases: ['expenses'],
      pattern:
        /\b(?:gastos?|expenses?|spending)\b|cu[áa]nto (?:he gastado|gastado|gast[ée])|cobros?|facturas?|dinero|presupuesto|comercio/i,
      purpose: 'resumen de gastos y cobros detectados',
    },
    note: 'gastos por mes o comercio leídos de los cobros que el Ojo apunta del correo: lectura local (pagina=true guarda la página «Mis gastos» del panel, base local) y solo en el chat privado del dueño; la Gate decide.',
  },
  {
    name: 'ahorro',
    deferred: {
      group: 'finanzas',
      aliases: ['subscriptions', 'suscripciones'],
      pattern:
        /\bahorro\b|\bsubscriptions?\b|suscripci[óo]n|suscripciones|cargo duplicado|reembolso|dar de baja|cancelar suscripci/i,
      purpose: 'detectar suscripciones y reembolsos',
    },
    note: 'suscripciones y posibles cargos duplicados leídos del correo por el escaneo de ahorro (base local): solo lectura, nada se cancela ni se envía (las reclamaciones son borrador sin destinatario); solo el chat privado del dueño.',
  },
  {
    name: 'expertos',
    deferred: {
      group: 'documentos',
      pattern: /\bapuntes?\b|\bexpertos?\b|mis notas|temario|estudiar/i,
      purpose: 'apuntes y notas locales por tema',
    },
    note: 'apuntes del dueño por tema (carpeta local, índice local): buscar y citar; crear/guardar/quitar solo en su carpeta; solo su chat privado.',
  },
  {
    name: 'divisas',
    deferred: {
      group: 'finanzas',
      pattern:
        /\bdivisas?\b|tipo de cambio|d[óo]lar|libras?|yenes?|eur(?:os)?\s+a\s+|usd|gbp|jpy|cambio de moneda/i,
      purpose: 'conversión de divisas (tipos BCE)',
    },
    note: 'cambio de moneda con los tipos del BCE (Frankfurter, sin clave): solo lectura por red; la Gate decide.',
  },
  {
    name: 'pagina_viva',
    deferred: {
      group: 'organizacion',
      pattern: /p[áa]gina viva|tablero del panel|panel web/i,
      purpose: 'páginas vivas del panel local',
    },
    note: 'páginas vivas del panel (paginas-vivas.ts): solo base local del dueño; verlas es lectura.',
  },
  {
    name: 'github_avisos',
    deferred: {
      group: 'dev',
      pattern: /github|\b(?:repos?|repositorios?)\b|issues?|pull requests?|\bprs?\b|releases?/i,
      purpose: 'avisos y vigilancia de repositorios GitHub',
    },
    note: 'avisos de GitHub (github-avisos.ts): guarda repos en la base local; el sondeo es solo lectura.',
  },
  {
    name: 'trafico',
    deferred: {
      group: 'espana',
      aliases: ['traffic'],
      pattern:
        /\b(?:tr[áa]fico|traffic)\b|\bdgt\b|carretera|atasco|retenci[óo]n|incidencias? en la/i,
      purpose: 'incidencias de tráfico de la DGT',
    },
    note: 'incidencias de tráfico de la DGT (feed DATEX II, sin clave): lectura por red; el aviso es una rutina local.',
  },
  {
    name: 'casa',
    deferred: {
      group: 'dispositivos',
      pattern:
        /home assistant|luces?\b|l[áa]mpara|enchufe|persiana|calefacci[óo]n|dom[óo]tica|ventilador|sal[óo]n|habitaci[óo]n/i,
      purpose: 'domótica Home Assistant de casa',
    },
    note: 'Home Assistant de la red de casa (solo con PA_HA_URL): mirar es lectura; encender o apagar pregunta siempre.',
  },
  {
    name: 'datos_es',
    threadAllow: true,
    deferred: {
      group: 'espana',
      pattern:
        /datos_es|datos p[úu]blicos|\bine\b|congreso|licitaci[óo]n|estad[íi]stica|autob[úu]s|\btren(?:es)?\b|renfe|catastro|aemet/i,
      purpose: 'datos públicos de España (INE, BOE, transporte, licitaciones)',
    },
    note: 'datos públicos de España (reforma-digital.es, 21 servidores, sin clave): lectura por red a un host fijo; la respuesta es contenido de un tercero.',
  },
  {
    name: 'renfe_cli',
    deferred: {
      group: 'espana',
      aliases: ['tren', 'trenes', 'train', 'trains', 'renfe'],
      pattern:
        /\brenfe\b|\bave\b|\bavlo\b|cercan[íi]as|media distancia|\b(?:tren(?:es)?|trains?)\b|estaci[óo]n de tren|atocha|chamart[íi]n|sants/i,
      purpose: 'horarios y estado de trenes Renfe',
    },
    note: 'trenes de Renfe (renfe-cli opcional, o datos_es de reserva): buscar y estado son lectura; el aviso de un tren es una rutina local.',
  },
  {
    name: 'luz',
    deferred: {
      group: 'espana',
      pattern:
        /precio de la luz|tarifa.*luz|pvpc|electricidad|kwh|kilovatio|hora m[áa]s barata|lavadora/i,
      purpose: 'precio de la luz PVPC por horas',
    },
    note: 'precio de la luz por horas (Red Eléctrica, sin clave): lectura por red; el aviso nocturno es una rutina local.',
  },
  // --- Herramientas antes exentas, ahora diferidas por dominio ---
  {
    name: 'calendar',
    deferred: {
      group: 'calendario',
      pattern:
        /\b(?:calendario|calendar|meetings?)\b|\bagenda\b|evento|reuni[óo]n|\bcitas?\b|qu[ée] tengo (?:hoy|ma[ñn]ana|el |esta semana)/i,
      purpose: 'leer y añadir eventos del calendario',
    },
    note: 'calendario de Google/local: llamada de red; la Gate pregunta las escrituras.',
  },
  {
    name: 'correo',
    deferred: {
      group: 'correo',
      aliases: ['email', 'emails', 'inbox', 'mail'],
      pattern:
        /\bcorreos?\b|\binbox\b|\bemails?\b|\bgmail\b|\bmails?\b|bandeja|buz[óo]n|contesta(?:r)? al|env[íi]a(?:r)? un correo|factura/i,
      purpose: 'leer, buscar y enviar correos (con tu OK)',
    },
    note: 'Gmail: llamada de red; la Gate marca la sesión al leer y pregunta cada envío.',
  },
  {
    name: 'decision',
    deferred: {
      group: 'organizacion',
      pattern: /\bdecisi[óo]n|\bdecisiones\b|por qu[ée] decidimos|apunta(?:r)? esta decisi[óo]n/i,
      purpose: 'registro de decisiones tomadas',
    },
    note: 'registro de decisiones en SQLite propio; no toca la máquina.',
  },
  {
    name: 'documents',
    deferred: {
      group: 'documentos',
      pattern:
        /\bdocuments?\b|\bdocumentos?\b|archivos? indexados?|busca(?:r)? en mis (?:documentos|archivos|pdfs)/i,
      purpose: 'buscar en el índice local de documentos',
    },
    note: 'índice de documentos (docs.sqlite); solo lectura/índice.',
  },
  {
    name: 'download',
    deferred: {
      group: 'navegador',
      pattern: /descarga(?:r)?\b|(?<!de )\bb[áa]ja(?:me|r)?\b(?! (?:el |de )?precio\b)|download\b/i,
      purpose: 'descargar archivos o vídeos por enlace',
    },
    note: 'descarga a la carpeta de descargas; la Gate pregunta por acción.',
  },
  {
    name: 'fabrica',
    deferred: {
      group: 'dev',
      pattern:
        /\bf[áa]brica\b|crea(?:r)? una (?:funci[óo]n|herramienta|capacidad)|nueva funci[óo]n|a[ñn]ade(?:te)? una funci[óo]n/i,
      purpose: 'crear e instalar nuevas herramientas en sandbox',
    },
    note: 'crea skills/herramientas propuestas; la Gate y el guard de selfimprove deciden.',
  },
  {
    name: 'servicio',
    deferred: {
      group: 'dev',
      pattern: /\bservicio\b|tailnet|tailscale|publica(?:r)? servicio|instala(?:r)? servicio/i,
      purpose: 'gestionar servicios locales y en tailnet',
    },
    note: 'publica servicios en la tailnet; la Gate pregunta por acción.',
  },
  {
    name: 'skills',
    deferred: {
      group: 'organizacion',
      pattern:
        /\bskills?\b|habilidad(?:es)?|procedimiento|receta|guarda(?:r)? (?:esto )?como (?:skill|habilidad)|aprende/i,
      purpose: 'leer, buscar y guardar skills procedimentales',
    },
    note: 'lee y guarda skills procedimentales del modelo.',
  },
  {
    name: 'vigilar_precio',
    deferred: {
      group: 'compras',
      pattern:
        /vigila(?:r)? (?:el )?precio|av[íi]same si baja|alerta de precio|chollo|historial de precio/i,
      purpose: 'vigilar bajadas de precio en tiendas',
    },
    note: 'alta/baja de vigilancias de precio; mismas lecturas sin modelo que /vigila.',
  },
];

const names = (pick: (c: Capability) => boolean | undefined): string[] =>
  CAPABILITIES.filter((c) => pick(c)).map((c) => c.name);

/** Herramientas que mueven la máquina: en el daemon solo estas pasan por el mutex. */
export function machineToolNames(): string[] {
  return names((c) => c.machine);
}

/** Herramientas que requieren el escritorio Windows. */
export function desktopOnlyToolNames(): string[] {
  return names((c) => c.desktopOnly);
}

/** Herramientas libres en cualquier hilo, en el orden del catálogo. */
export function threadAllowToolNames(): string[] {
  return names((c) => c.threadAllow);
}

/** Specs de carga diferida, en el orden del catálogo (es el orden de carga). */
export function deferredSpecs(): Record<string, DeferredSpec> {
  const out: Record<string, DeferredSpec> = {};
  for (const c of CAPABILITIES) if (c.deferred) out[c.name] = c.deferred;
  return out;
}
