/**
 * Canonical commands only; aliases stay accepted by the dispatcher.
 *
 * ORDENADO POR USO: Telegram enseña el menú en este orden y solo caben unas pocas
 * líneas en pantalla, así que lo diario (parar, recordatorios, agenda, correo…) va
 * primero y /start, que solo se usa la primera vez, al final. Todo comando de aquí
 * debe tener su línea en telegram-help.ts (test/telegram-help.test.ts).
 */

export type TelegramCommandGroupId =
  | 'diario'
  | 'encargos'
  | 'pc'
  | 'voz'
  | 'conversaciones'
  | 'memoria'
  | 'ajustes'
  | 'opengym'
  | 'inicio';

export interface TelegramCommandGroup {
  readonly id: TelegramCommandGroupId;
  readonly title: string;
  readonly summary: string;
}

export interface TelegramCommandEntry {
  readonly command: string;
  readonly description: string;
  readonly group: TelegramCommandGroupId;
}

export const TELEGRAM_COMMAND_GROUPS: readonly TelegramCommandGroup[] = [
  {
    id: 'diario',
    title: 'Día a día',
    summary: 'Recordatorios, agenda, correo, pantalla, tele y búsqueda rápida',
  },
  {
    id: 'encargos',
    title: 'Encargos y automatización',
    summary: 'Investigación, vigilancia de precios, OCR, rutinas y disparadores',
  },
  {
    id: 'pc',
    title: 'Control del PC y avisos',
    summary: 'Cámara, grabaciones, altavoz, control del ordenador y filtros proactivos',
  },
  {
    id: 'voz',
    title: 'Voz y seguimiento',
    summary: 'Respuestas habladas, palabra de activación, conversación continua y progreso',
  },
  {
    id: 'conversaciones',
    title: 'Conversaciones y listas',
    summary: 'Hilos temáticos, correcciones en marcha, consultas rápidas y lista de la compra',
  },
  {
    id: 'memoria',
    title: 'Memoria, perfil y aprendizaje',
    summary: 'Recuerdos, perfil personal, exportación, calendario, skills y aprendizaje',
  },
  {
    id: 'ajustes',
    title: 'Ajustes y diagnóstico',
    summary: 'Estado del sistema, consumo, permisos, servicios, MCP y evolución',
  },
  {
    id: 'opengym',
    title: 'openGym',
    summary: 'Seguimiento de entrenamientos y peso en openGym',
  },
  {
    id: 'inicio',
    title: 'Inicio',
    summary: 'Bienvenida inicial del bot',
  },
] as const;

export const TELEGRAM_COMMAND_CATALOG: readonly TelegramCommandEntry[] = [
  // Día a día: lo que más se usa va arriba (Telegram muestra el menú en este orden).
  {
    command: 'stop',
    description: 'Detener tareas, grabación y directo',
    group: 'diario',
  },
  {
    command: 'recordatorios',
    description: 'Ver tus recordatorios y borrar uno',
    group: 'diario',
  },
  {
    command: 'agenda',
    description: 'Calendario, pendientes, rutinas y objetivos',
    group: 'diario',
  },
  {
    command: 'pendientes',
    description: 'Ver los recordatorios pendientes',
    group: 'diario',
  },
  {
    command: 'correo',
    description: 'Correo: estado, últimos mensajes y responder',
    group: 'diario',
  },
  {
    command: 'resolver',
    description: 'Marcar un pendiente como resuelto',
    group: 'diario',
  },
  {
    command: 'resumen',
    description: 'Resumen de hoy (/resumen hoy) o de la semana',
    group: 'diario',
  },
  {
    command: 'briefings',
    description: 'Briefings de mañana, tarde y noche y proactividad',
    group: 'diario',
  },
  {
    command: 'feed',
    description: 'Tu feed personal con ideas accionables',
    group: 'diario',
  },
  {
    command: 'screen',
    description: 'Captura o foto en directo: /screen live',
    group: 'diario',
  },
  {
    command: 'tv',
    description: 'Mando de la tele: /tv solo abre el mando; o dime «apaga la tele» (sin gastar)',
    group: 'diario',
  },
  {
    command: 'help',
    description: 'Ver todos los comandos',
    group: 'diario',
  },
  {
    command: 'funciones',
    description: 'Todo lo que sé hacer, por áreas y con ejemplos',
    group: 'diario',
  },
  {
    command: 'buscar',
    description: 'Buscar en conversaciones pasadas',
    group: 'diario',
  },
  {
    command: 'memoria',
    description: 'Ver, buscar, olvidar o exportar lo que recuerdo',
    group: 'diario',
  },
  {
    command: 'conexiones',
    description: 'Cuentas conectadas y botones para revocarlas (solo tú)',
    group: 'diario',
  },
  // Encargos: investigar, vigilar precios, rutinas.
  {
    command: 'bandeja',
    description: 'Bandeja: lo que guardas hoy y qué merece la pena',
    group: 'encargos',
  },
  {
    command: 'investiga',
    description: 'Informe a fondo con citas; /investiga amplio compara varios elementos',
    group: 'encargos',
  },
  {
    command: 'vigila',
    description: 'Vigilar cambios de precio de una página',
    group: 'encargos',
  },
  {
    command: 'vigilando',
    description: 'Listar páginas vigiladas',
    group: 'encargos',
  },
  {
    command: 'vigilancias',
    description: 'Todo lo que vigilo: páginas, precios, rutinas y avisos',
    group: 'encargos',
  },
  {
    command: 'dejar_de_vigilar',
    description: 'Dejar de vigilar una página',
    group: 'encargos',
  },
  {
    command: 'precio',
    description: 'Histórico de precio de una página vigilada',
    group: 'encargos',
  },
  {
    command: 'compara',
    description: 'Comparar un producto entre las 7 tiendas',
    group: 'encargos',
  },
  {
    command: 'ocr',
    description: 'PDF o foto con texto seleccionable (escríbelo en el pie)',
    group: 'encargos',
  },
  {
    command: 'cron',
    description: 'Programar, pausar, probar o borrar rutinas',
    group: 'encargos',
  },
  {
    command: 'routines',
    description: 'Listar rutinas guardadas',
    group: 'encargos',
  },
  {
    command: 'routine',
    description: 'Ejecutar o programar una rutina',
    group: 'encargos',
  },
  {
    command: 'disparador',
    description: 'Crear o borrar un disparador por evento',
    group: 'encargos',
  },
  {
    command: 'disparadores',
    description: 'Listar disparadores por evento',
    group: 'encargos',
  },
  {
    command: 'deshacer',
    description: 'Reponer ficheros escritos (lista, turno, N)',
    group: 'encargos',
  },
  // El PC: cámara, grabaciones y avisos de pantalla.
  {
    command: 'camera',
    description: 'Foto, directo o vídeo de cámara',
    group: 'pc',
  },
  {
    command: 'watch',
    description: 'Grabar un vídeo de pantalla: /watch 20 5',
    group: 'pc',
  },
  {
    command: 'mic',
    description: 'Grabar unos segundos del micrófono',
    group: 'pc',
  },
  {
    command: 'play',
    description: 'Reproducir el último audio en el PC',
    group: 'pc',
  },
  {
    command: 'altavoz',
    description: 'Tus notas de voz suenan solas en el PC o la tele',
    group: 'pc',
  },
  {
    command: 'ordenador',
    description: 'Apagar o encender el control del PC (/ordenador off lo para ya)',
    group: 'pc',
  },
  {
    command: 'ojo',
    description: 'Ver, activar o parar avisos proactivos',
    group: 'pc',
  },
  {
    command: 'avisos',
    description: 'Menos o más avisos del filtro de correo y citas',
    group: 'pc',
  },
  {
    command: 'ignora',
    description: 'Ignorar un aviso por su número',
    group: 'pc',
  },
  {
    command: 'ignorados',
    description: 'Ver reglas de avisos ignorados',
    group: 'pc',
  },
  // Voz.
  {
    command: 'voice',
    description: 'Activar o desactivar respuestas habladas',
    group: 'voz',
  },
  {
    command: 'wake',
    description: 'Activar o desactivar la escucha del nombre',
    group: 'voz',
  },
  {
    command: 'conversacion',
    description: 'Controlar la conversación de voz',
    group: 'voz',
  },
  {
    command: 'voz',
    description: 'Hablar conmigo desde el móvil (Mini App con Tailscale)',
    group: 'voz',
  },
  {
    command: 'llamar',
    description: 'Llamada de voz en vivo conmigo desde el móvil (Mini App)',
    group: 'voz',
  },
  {
    command: 'status',
    description: 'Activar o desactivar avisos de progreso',
    group: 'voz',
  },
  // Conversaciones.
  {
    command: 'topic',
    description: 'Abrir o cambiar de conversación',
    group: 'conversaciones',
  },
  {
    command: 'topics',
    description: 'Listar conversaciones abiertas',
    group: 'conversaciones',
  },
  {
    command: 'steer',
    description: 'Corregir lo que estoy haciendo sin pararlo',
    group: 'conversaciones',
  },
  {
    command: 'btw',
    description: 'Pregunta rápida sin esperar a que acabe',
    group: 'conversaciones',
  },
  {
    command: 'compra',
    description: 'Lista de la compra con botones para tachar',
    group: 'conversaciones',
  },
  // Memoria y perfil.
  {
    command: 'memory',
    description: 'Ver lo que recuerdo de esta conversación',
    group: 'memoria',
  },
  {
    command: 'perfil',
    description: 'Ver y editar tu perfil estructurado',
    group: 'memoria',
  },
  {
    command: 'exportar',
    description: 'Exportar esta conversación como JSON',
    group: 'memoria',
  },
  {
    command: 'calendario',
    description: 'Añadir un evento al calendario local',
    group: 'memoria',
  },
  {
    command: 'skills',
    description: 'Instalar una skill desde una URL',
    group: 'memoria',
  },
  {
    command: 'learn',
    description: 'Aprender una rutina mirándote; al acabar dime «ya está»',
    group: 'memoria',
  },
  // Ajustes y diagnóstico.
  {
    command: 'estado',
    description: 'Ver herramientas y errores de hoy',
    group: 'ajustes',
  },
  {
    command: 'consumo',
    description: 'Ver tokens y coste estimado de hoy, la semana o el mes',
    group: 'ajustes',
  },
  {
    command: 'permisos',
    description: 'Ver o revocar permisos permanentes',
    group: 'ajustes',
  },
  {
    command: 'servicios',
    description: 'Herramientas externas adoptadas y su estado',
    group: 'ajustes',
  },
  {
    command: 'mcp',
    description: 'Estado, recursos y prompts de tus servidores MCP',
    group: 'ajustes',
  },
  {
    command: 'evolucion',
    description: 'Ver la auto-mejora y proponer una idea',
    group: 'ajustes',
  },
  {
    command: 'panel',
    description: 'Abrir el panel web dentro de Telegram (con Tailscale)',
    group: 'ajustes',
  },
  // openGym; /start al final: solo se usa la primera vez.
  {
    command: 'entreno_hoy',
    description: 'Consultar el entreno de hoy en openGym',
    group: 'opengym',
  },
  {
    command: 'ultimo',
    description: 'Consultar el último entreno en openGym',
    group: 'opengym',
  },
  {
    command: 'peso',
    description: 'Consultar el peso en openGym',
    group: 'opengym',
  },
  {
    command: 'start',
    description: 'Saludar y ver la ayuda',
    group: 'inicio',
  },
] as const;

/** Plain `{ command, description }` list published to Telegram's `setMyCommands` API. */
export const TELEGRAM_COMMANDS: readonly {
  readonly command: string;
  readonly description: string;
}[] = TELEGRAM_COMMAND_CATALOG.map(({ command, description }) => ({ command, description }));

const GROUP_BY_COMMAND = new Map<string, TelegramCommandGroupId>(
  TELEGRAM_COMMAND_CATALOG.map((entry) => [entry.command, entry.group]),
);

/** Returns all canonical commands belonging to a given group, preserving priority order. */
export function commandsByGroup(group: TelegramCommandGroupId): TelegramCommandEntry[] {
  return TELEGRAM_COMMAND_CATALOG.filter((entry) => entry.group === group);
}

/** Looks up the group metadata for a canonical command name. */
export function commandGroupOf(command: string): TelegramCommandGroup | undefined {
  const id = GROUP_BY_COMMAND.get(command);
  if (!id) return undefined;
  return TELEGRAM_COMMAND_GROUPS.find((g) => g.id === id);
}
