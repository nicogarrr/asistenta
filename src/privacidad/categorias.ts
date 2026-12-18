/**
 * Registro de categorías de datos personales: qué sabe Asistenta, de dónde
 * salió y qué puede salir a un proveedor. Es la única lista que el panel de
 * control de datos (control-datos.ts) usa para inventariar, exportar y
 * borrar, así que lo que no está aquí no se toca y lo que está aquí se
 * declara. Todo vive bajo el directorio de estado local; ninguna categoría
 * se sincroniza a una nube por defecto.
 *
 * Reglas duras:
 * - Las rutas son relativas al directorio de estado y nunca salen de él
 *   (sin `..`, sin absolutas): el borrado no puede alcanzar otra carpeta.
 * - La categoría `credenciales` es secreta: se declara en el inventario
 *   (existe, cuánto ocupa) pero jamás se exporta ni se borra desde aquí;
 *   rotar o quitar claves es otro flujo, con su propia confirmación.
 * - Añadir una categoría nueva obliga a declarar su origen y sus salidas:
 *   si un dato nuevo no se puede explicar en una frase, no entra.
 */

export type Sensibilidad = 'personal' | 'sensible' | 'secreto';

/** Una salida declarada a un proveedor externo. */
export interface SalidaProveedor {
  /** A quién sale (p. ej. «el proveedor del modelo configurado»). */
  destino: string;
  /** Qué sale, en una frase llana. */
  que: string;
  /** Cuándo sale. */
  cuando: string;
  /** true si sale sin que el dueño encienda nada extra. */
  porDefecto: boolean;
}

export interface CategoriaDatos {
  /** Id estable para la API y la voz (`memoria`, `conversaciones`…). */
  id: string;
  nombre: string;
  /** Qué es, en lenguaje llano. */
  descripcion: string;
  /** De dónde salió (quién lo escribió y por qué). */
  origen: string;
  /** Rutas relativas al directorio de estado (ficheros o carpetas). */
  rutas: readonly string[];
  sensibilidad: Sensibilidad;
  /** Salidas a proveedores; vacío = nunca sale de esta máquina. */
  salidas: readonly SalidaProveedor[];
  exportable: boolean;
  borrable: boolean;
  /** Qué pasa (o no pasa) al borrarla, para decirlo antes de confirmar. */
  notaBorrado: string;
}

const SALIDA_MODELO: SalidaProveedor = {
  destino: 'el proveedor del modelo configurado',
  que: 'el fragmento relevante para responder el turno (nunca la categoría entera)',
  cuando: 'solo durante un turno que lo necesita',
  porDefecto: true,
};

export const CATEGORIAS: readonly CategoriaDatos[] = [
  {
    id: 'memoria',
    nombre: 'Memoria',
    descripcion: 'Recuerdos, perfil y notas que Asistenta guarda sobre ti.',
    origen: 'Lo que le contaste y lo que destiló de vuestras conversaciones.',
    rutas: ['memoria', 'memory.db', 'contradicciones.json'],
    sensibilidad: 'sensible',
    salidas: [SALIDA_MODELO],
    exportable: true,
    borrable: true,
    notaBorrado: 'Se olvida todo lo aprendido sobre ti; las conversaciones quedan.',
  },
  {
    id: 'conversaciones',
    nombre: 'Conversaciones',
    descripcion: 'Historial de chats, títulos y diario de mensajes.',
    origen: 'Tus mensajes y las respuestas, en Telegram, el panel y la voz.',
    rutas: [
      'mensajes-journal.jsonl',
      'chat-titulos.json',
      'telegram-updates.jsonl',
      'telegram-respuestas-recientes.json',
    ],
    sensibilidad: 'sensible',
    salidas: [
      SALIDA_MODELO,
      {
        destino: 'Telegram',
        que: 'los mensajes de ese canal (es el propio canal)',
        cuando: 'al hablar por Telegram',
        porDefecto: true,
      },
    ],
    exportable: true,
    borrable: true,
    notaBorrado: 'Se pierde el historial; la memoria destilada queda si no la borras también.',
  },
  {
    id: 'objetivos',
    nombre: 'Objetivos y compromisos',
    descripcion: 'Metas, compromisos rastreados y su actividad.',
    origen: 'Lo que aprobaste como objetivo o compromiso.',
    rutas: ['goals.db'],
    sensibilidad: 'personal',
    salidas: [SALIDA_MODELO],
    exportable: true,
    borrable: true,
    notaBorrado: 'Desaparecen metas y compromisos; no se puede deshacer.',
  },
  {
    id: 'tareas',
    nombre: 'Tareas y rutinas',
    descripcion: 'Tablero de tareas, rutinas programadas y su historial.',
    origen: 'Lo que pediste programar o apuntaste como tarea.',
    rutas: [
      'tareas.json',
      'command-routines.json',
      'rutinas-historial.json',
      'routine-delivery.json',
    ],
    sensibilidad: 'personal',
    salidas: [],
    exportable: true,
    borrable: true,
    notaBorrado: 'Se paran las rutinas y se vacía el tablero.',
  },
  {
    id: 'aprendizaje',
    nombre: 'Aprendizaje',
    descripcion: 'Lecciones de habilidades, rutas aprendidas y métricas de recuerdo.',
    origen: 'Lo que Asistenta aprendió de sus propios aciertos y fallos.',
    rutas: [
      'habilidades-repetidas.json',
      'rutas-aprendidas.json',
      'playbooks',
      'memory-consolidation',
      'recall-metrics',
    ],
    sensibilidad: 'personal',
    salidas: [],
    exportable: true,
    borrable: true,
    notaBorrado: 'Vuelve a aprender desde cero; tu memoria no se toca.',
  },
  {
    id: 'auditoria',
    nombre: 'Auditoría y registros',
    descripcion: 'Registro encadenado de llamadas y acciones, y logs locales.',
    origen: 'Cada herramienta ejecutada y cada decisión de aprobación.',
    rutas: ['actions.jsonl', 'log'],
    sensibilidad: 'personal',
    salidas: [],
    exportable: true,
    borrable: true,
    notaBorrado: 'Se pierde la prueba de qué hizo y cuándo; piénsalo dos veces.',
  },
  {
    id: 'creados',
    nombre: 'Archivos creados',
    descripcion: 'Documentos, salidas y enlaces fijados que generó para ti.',
    origen: 'Lo que le pediste crear o fijar.',
    rutas: ['creados', 'salidas', 'enlaces-fijados.json'],
    sensibilidad: 'personal',
    salidas: [],
    exportable: true,
    borrable: true,
    notaBorrado: 'Se borran los archivos generados; los originales tuyos no se tocan.',
  },
  {
    id: 'conexiones',
    nombre: 'Conexiones',
    descripcion: 'Qué servicios conectaste y cuánto se usaron (sin las claves).',
    origen: 'Los conectores que encendiste tú.',
    rutas: ['conexiones.json', 'conexiones-usos.json'],
    sensibilidad: 'personal',
    salidas: [
      {
        destino: 'cada servicio conectado',
        que: 'solo lo que ese conector necesita para su tarea',
        cuando: 'cuando lo usas, tras su flag y tu aprobación',
        porDefecto: false,
      },
    ],
    exportable: true,
    borrable: true,
    notaBorrado: 'Se olvida la lista de conexiones; las claves se quitan en su propio flujo.',
  },
  {
    id: 'copias',
    nombre: 'Copias de seguridad',
    descripcion: 'Copias locales cifradas del estado.',
    origen: 'Las copias automáticas o manuales de esta máquina.',
    rutas: ['backups'],
    sensibilidad: 'sensible',
    salidas: [],
    exportable: false,
    borrable: true,
    notaBorrado: 'Sin copias no hay vuelta atrás si algo se rompe.',
  },
  {
    id: 'ajustes',
    nombre: 'Ajustes de privacidad y accesibilidad',
    descripcion: 'Pausa de aprendizaje y preferencias de accesibilidad.',
    origen: 'Lo que elegiste en este panel.',
    rutas: ['privacidad.json'],
    sensibilidad: 'personal',
    salidas: [],
    exportable: true,
    borrable: false,
    notaBorrado: 'No se borra desde aquí: es donde vive tu pausa de aprendizaje.',
  },
  {
    id: 'avisos-movil',
    nombre: 'Avisos y llamadas al móvil',
    descripcion:
      'Suscripciones Web Push de la PWA y tokens APNs/FCM de la app nativa (sin enseñarlos).',
    origen: 'El permiso de notificaciones que concediste en cada dispositivo.',
    rutas: ['push.json', 'push-nativo.json'],
    sensibilidad: 'secreto',
    salidas: [
      {
        destino: 'Apple APNs / Google FCM / servicio Web Push del navegador',
        que: 'el título y cuerpo corto del aviso o la llamada y el token del dispositivo',
        cuando:
          'solo si activaste los avisos en ese dispositivo; el push nativo además exige PA_PUSH_NATIVO=1 y tus claves APNs/FCM',
        porDefecto: false,
      },
    ],
    exportable: false,
    borrable: false,
    notaBorrado:
      'No se exporta ni se borra en bloque: cada dispositivo se da de baja en su propio flujo de avisos.',
  },
  {
    id: 'credenciales',
    nombre: 'Credenciales',
    descripcion: 'Claves y token del panel, en el almacén local.',
    origen: 'Las claves que guardaste tú.',
    rutas: ['panel-token'],
    sensibilidad: 'secreto',
    salidas: [
      {
        destino: 'solo el servicio de cada clave',
        que: 'la clave, como autenticación de tus propias peticiones',
        cuando: 'al llamar a ese servicio',
        porDefecto: true,
      },
    ],
    exportable: false,
    borrable: false,
    notaBorrado: 'Nunca se exportan ni se borran desde este panel.',
  },
];

const POR_ID = new Map(CATEGORIAS.map((c) => [c.id, c]));

export function categoriaPorId(id: string): CategoriaDatos | undefined {
  return POR_ID.get(id);
}

/** ¿Es una ruta relativa segura dentro del directorio de estado? */
export function esRutaSegura(ruta: string): boolean {
  if (!ruta || ruta.startsWith('/') || ruta.startsWith('\\') || /^[A-Za-z]:/.test(ruta)) {
    return false;
  }
  return ruta.split(/[\\/]/).every((parte) => parte !== '' && parte !== '.' && parte !== '..');
}

// El registro se valida al cargar: una ruta insegura o un id repetido es un
// error de programación y debe sonar en los tests, no en el PC del dueño.
for (const categoria of CATEGORIAS) {
  for (const ruta of categoria.rutas) {
    if (!esRutaSegura(ruta)) throw new Error(`Ruta insegura en ${categoria.id}: ${ruta}`);
  }
  if (categoria.sensibilidad === 'secreto' && (categoria.exportable || categoria.borrable)) {
    throw new Error(`La categoría secreta ${categoria.id} no puede exportarse ni borrarse`);
  }
}
if (POR_ID.size !== CATEGORIAS.length) throw new Error('Ids de categoría repetidos');
