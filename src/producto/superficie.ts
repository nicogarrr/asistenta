export type PerfilProducto = 'esencial' | 'avanzado';

export type CategoriaSuperficie = 'esencial' | 'complemento' | 'experimental';

export interface FichaSuperficie {
  id: string;
  nombre: string;
  categoria: CategoriaSuperficie;
  descripcion: string;
  activacion: string;
}

export function perfilProducto(env: NodeJS.ProcessEnv = process.env): PerfilProducto {
  return String(env.PA_PRODUCT_PROFILE ?? '')
    .trim()
    .toLowerCase() === 'avanzado'
    ? 'avanzado'
    : 'esencial';
}

/**
 * Superficie pública de Asistenta: qué se considera producto estable, qué es
 * un complemento opcional y qué sigue siendo experimental. Las pruebas y la
 * documentación de producto usan esta lista como única fuente.
 */
export const SUPERFICIE_PRODUCTO: readonly FichaSuperficie[] = [
  {
    id: 'telegram',
    nombre: 'Telegram',
    categoria: 'esencial',
    descripcion: 'Chat principal, avisos y aprobaciones con botones.',
    activacion: 'El asistente de primera configuración guarda el token y tu ID en la caja fuerte.',
  },
  {
    id: 'panel',
    nombre: 'Panel web local',
    categoria: 'esencial',
    descripcion: 'Chat, estado, aprobaciones, memoria, tareas y rutinas en 127.0.0.1:8787.',
    activacion: 'Encendido por defecto; ábrelo con «pa panel». PA_WEB_PORT=0 lo apaga.',
  },
  {
    id: 'modelo',
    nombre: 'Modelo y proveedor',
    categoria: 'esencial',
    descripcion: 'El cerebro de Asistenta. La clave vive en la caja fuerte.',
    activacion:
      'El asistente de primera configuración guarda la clave; el preset se cambia con PA_PROVIDER_PRESET.',
  },
  {
    id: 'memoria',
    nombre: 'Memoria, perfil y aprendizaje',
    categoria: 'esencial',
    descripcion: 'Recuerdos, notas por tema, perfil vivo y correcciones aprendidas.',
    activacion: 'Encendida por defecto; PA_SEMANTIC_RECALL=0 apaga solo la parte semántica.',
  },
  {
    id: 'recordatorios',
    nombre: 'Recordatorios, tareas, objetivos y rutinas',
    categoria: 'esencial',
    descripcion: 'Avisos con botones, tareas de la semana, metas con pasos y rutinas programadas.',
    activacion: 'Incluido con Telegram; PA_TIMEZONE fija la zona horaria.',
  },
  {
    id: 'web',
    nombre: 'Buscar y leer en la web',
    categoria: 'esencial',
    descripcion: 'Búsqueda y lectura de páginas, vídeos y repositorios sin cuenta adicional.',
    activacion: 'Incluido; PA_WEB_MAX_COST_EUR=0 limita el enrutador web a backends gratuitos.',
  },
  {
    id: 'pc',
    nombre: 'Control básico del PC (Windows)',
    categoria: 'esencial',
    descripcion: 'Pantalla, ratón, teclado y programas con aprobaciones para lo sensible.',
    activacion:
      'En Windows el asistente activa PA_DESKTOP=on; en servidores se usa PA_DESKTOP=off.',
  },
  {
    id: 'copias',
    nombre: 'Copias y restauración',
    categoria: 'esencial',
    descripcion: 'Copia de datos y memoria con verificación y restauración guiada.',
    activacion: 'Usa «pa backup»; PA_BACKUP_DIR permite elegir otra carpeta.',
  },
  {
    id: 'diagnostico',
    nombre: 'Estado, diagnóstico y auditoría',
    categoria: 'esencial',
    descripcion: 'Comprobar qué falla, ver llamadas y revisar la seguridad sin gastar modelo.',
    activacion: 'Usa «pa status», «pa doctor», «pa diagnose» y «pa auditoria».',
  },
  {
    id: 'voz',
    nombre: 'Voz local y llamada en el panel',
    categoria: 'complemento',
    descripcion: 'Hablar con Asistenta por voz usando Whisper local y respuesta hablada.',
    activacion: 'PA_VOZ_LIVE=1 para la llamada del panel; la voz de Telegram se activa con /voz.',
  },
  {
    id: 'dictado',
    nombre: 'Dictado en cualquier app',
    categoria: 'complemento',
    descripcion: 'Mantener una tecla, hablar y escribir el texto donde esté el cursor.',
    activacion: 'PA_DICTADO=1.',
  },
  {
    id: 'correo',
    nombre: 'Correo',
    categoria: 'complemento',
    descripcion: 'Leer y enviar desde Gmail mostrando antes el borrador exacto.',
    activacion: 'Conecta la cuenta en /conexiones o configura PA_SMTP_HOST y el vault.',
  },
  {
    id: 'google',
    nombre: 'Calendario, contactos y Drive',
    categoria: 'complemento',
    descripcion: 'Agenda, contactos y archivos de Google con permisos incrementales.',
    activacion: 'PA_CONECTORES_OAUTH=1 y «pa google conectar» o /conexiones.',
  },
  {
    id: 'tele',
    nombre: 'Tele LG webOS',
    categoria: 'complemento',
    descripcion: 'Encender, volumen, canales y apps de la tele desde el chat.',
    activacion: 'Di «Conéctate a la TV» o usa «pa tv conectar».',
  },
  {
    id: 'bandeja',
    nombre: 'Bandeja, Kindle y vigilancia de precios',
    categoria: 'complemento',
    descripcion: 'Guardar enlaces y documentos, resumirlos y vigilar precios o paquetes.',
    activacion: 'Se usa desde Telegram; PA_BANDEJA_HORA ajusta el resumen diario.',
  },
  {
    id: 'ocr',
    nombre: 'OCR y documentos locales',
    categoria: 'complemento',
    descripcion: 'Texto seleccionable de PDFs y fotos sin salir del PC.',
    activacion: 'PA_OCR_LOCAL=1; algunas variantes necesitan Python y pesos locales.',
  },
  {
    id: 'orbit',
    nombre: 'Orbit (Jarvis con webcam)',
    categoria: 'complemento',
    descripcion: 'Paneles flotantes sobre la cámara, gestos de mano y voz en vivo.',
    activacion:
      '«pa orbit --abrir»; PA_ORBIT_CONECTORES=1 y PA_ORBIT_VOZ_LIVE=1 activan conectores y voz.',
  },
  {
    id: 'stardive',
    nombre: 'iPhone y Android (Stardive)',
    categoria: 'complemento',
    descripcion: 'Leer la pantalla y tocar el móvil desde el PC con recibos y salvaguardas.',
    activacion: 'PA_MOVIL_PUENTE=1, token del puente y emparejamiento del teléfono.',
  },
  {
    id: 'mcp',
    nombre: 'Servidores MCP',
    categoria: 'complemento',
    descripcion: 'Herramientas externas por MCP estándar, en solo lectura o con su permiso.',
    activacion: 'PA_MCP_HTTP=1 y «pa mcp conectar <nombre>».',
  },
  {
    id: 'sandbox',
    nombre: 'Shell aislada en Docker',
    categoria: 'complemento',
    descripcion: 'Ejecutar comandos del agente en un contenedor sin red ni acceso al PC.',
    activacion: 'PA_SHELL_SANDBOX=docker; sin Docker no cae al PC.',
  },
  {
    id: 'pwa',
    nombre: 'Móvil, PWA y avisos',
    categoria: 'complemento',
    descripcion: 'Panel instalable en el móvil y avisos push por Tailscale.',
    activacion: 'Abre el panel por Tailscale e instala la PWA; PA_PUSH activa los avisos.',
  },
  {
    id: 'gerarai',
    nombre: 'GerarAI y alertas externas',
    categoria: 'complemento',
    descripcion: 'Resumen de GerarAI y alertas firmadas de CavaAI al chat privado.',
    activacion: 'PA_GERARAI_URL con su secreto en el vault; alertas por /alerts/ingest.',
  },
  {
    id: 'multiusuario',
    nombre: 'Multiusuario y roles',
    categoria: 'experimental',
    descripcion: 'Varias personas con permisos y espacios separados.',
    activacion: 'PA_MULTIUSUARIO=1 (oculto en la configuración inicial).',
  },
  {
    id: 'dispositivos',
    nombre: 'Dispositivos emparejados',
    categoria: 'experimental',
    descripcion: 'Registro de dispositivos y capacidades con revocación.',
    activacion: 'PA_DISPOSITIVOS=1.',
  },
  {
    id: 'app-ui',
    nombre: 'Control UI /app (OpenClaw)',
    categoria: 'experimental',
    descripcion: 'Interfaz alternativa vendorizada para PC y móvil.',
    activacion: 'Construir con «npm run app:build»; PA_APP_UI_DIST apunta a su carpeta.',
  },
  {
    id: 'iphone-extra',
    nombre: 'iPhone por BLE o WebDriverAgent',
    categoria: 'experimental',
    descripcion: 'Vías alternativas al puente Stardive; requieren montaje adicional.',
    activacion: 'PA_IPHONE_BLE=1 o PA_IPHONE_WDA=1.',
  },
  {
    id: 'canales-extra',
    nombre: 'WhatsApp, Signal y correo como canal',
    categoria: 'experimental',
    descripcion: 'Hablar con Asistenta desde otros canales además de Telegram y panel.',
    activacion: 'PA_WHATSAPP_CANAL=1, PA_SIGNAL_CANAL=1 o PA_CORREO_CANAL=1.',
  },
  {
    id: 'webhooks-scripts',
    nombre: 'Webhooks y scripts propios',
    categoria: 'experimental',
    descripcion: 'Disparar rutinas por HTTP o ejecutar scripts aprobados.',
    activacion: 'PA_WEBHOOK_PORT y PA_SCRIPTS=1.',
  },
  {
    id: 'equipo-evolve',
    nombre: 'Equipo multiagente y autoevolución',
    categoria: 'experimental',
    descripcion: 'Flujos EXPLORER-PLANNER-IMPLEMENTER y propuestas de mejora sobre el repo.',
    activacion: 'PA_EQUIPO=1 y PA_EVOLVE_PROPOSER.',
  },
  {
    id: 'rea-tintero',
    nombre: 'REA y modelo local Tintero',
    categoria: 'experimental',
    descripcion: 'Analizar apps por dentro e inferencia local en GPU.',
    activacion: 'PA_REA y PA_TINTERO=1.',
  },
  {
    id: 'skydive-loop',
    nombre: 'Skydive y bucle continuo',
    categoria: 'experimental',
    descripcion: 'Escucha continua y bucles de voz/órdenes.',
    activacion: 'PA_IPHONE_SKYDIVE=1 y PA_LOOP=1.',
  },
  {
    id: 'autoformacion',
    nombre: 'Autoformación diaria',
    categoria: 'experimental',
    descripcion: 'Búsqueda y examen automáticos con propuestas de aplicación.',
    activacion: 'PA_AUTOFORMACION=1; usa PA_AUTOFORMACION=0 para apagarla.',
  },
  {
    id: 'senuelo',
    nombre: 'Servidor señuelo',
    categoria: 'experimental',
    descripcion: 'Superficie local de distracción para detectar sondeos.',
    activacion: 'PA_SENUELO=1.',
  },
];

const ORDEN: readonly CategoriaSuperficie[] = ['esencial', 'complemento', 'experimental'];

export function agruparSuperficie(
  fichas: readonly FichaSuperficie[] = SUPERFICIE_PRODUCTO,
): Record<CategoriaSuperficie, FichaSuperficie[]> {
  return {
    esencial: fichas.filter((f) => f.categoria === 'esencial'),
    complemento: fichas.filter((f) => f.categoria === 'complemento'),
    experimental: fichas.filter((f) => f.categoria === 'experimental'),
  };
}

export function resumenSuperficie(fichas: readonly FichaSuperficie[] = SUPERFICIE_PRODUCTO) {
  const grupos = agruparSuperficie(fichas);
  return {
    total: fichas.length,
    esencial: grupos.esencial.length,
    complemento: grupos.complemento.length,
    experimental: grupos.experimental.length,
  };
}

export function superficieJson(env: NodeJS.ProcessEnv = process.env) {
  const grupos = agruparSuperficie();
  return {
    perfil: perfilProducto(env),
    resumen: resumenSuperficie(),
    categorias: ORDEN.map((categoria) => ({
      categoria,
      capacidades: grupos[categoria].map((f) => ({ ...f })),
    })),
  };
}

export function renderSuperficie(env: NodeJS.ProcessEnv = process.env): string {
  const perfil = perfilProducto(env);
  const grupos = agruparSuperficie();
  const lineas = [
    'Asistenta · superficie del producto',
    `Perfil actual: ${perfil}. Cambia PA_PRODUCT_PROFILE=esencial|avanzado en .env y reinicia.`,
    '',
  ];
  const titulos: Record<CategoriaSuperficie, string> = {
    esencial: 'ESENCIAL · siempre disponible',
    complemento: 'COMPLEMENTOS · opcionales, se activan cuando los necesitas',
    experimental: 'EXPERIMENTAL · oculto en la configuración inicial',
  };
  for (const categoria of ORDEN) {
    lineas.push(titulos[categoria]);
    for (const f of grupos[categoria]) {
      lineas.push(`  • ${f.nombre} — ${f.descripcion}`);
      lineas.push(`      Cómo: ${f.activacion}`);
    }
    lineas.push('');
  }
  const r = resumenSuperficie();
  lineas.push(
    `Total: ${r.total} capacidades (${r.esencial} esenciales, ${r.complemento} complementos, ${r.experimental} experimentales).`,
  );
  return `${lineas.join('\n')}\n`;
}

export function productoCommand(
  args: string[] = [],
  deps: { env?: NodeJS.ProcessEnv; write?: (text: string) => void } = {},
): number {
  const write = deps.write ?? ((text: string) => process.stdout.write(text));
  const env = deps.env ?? process.env;
  if (args.length > 1 || (args.length === 1 && args[0] !== '--json')) {
    write('Uso: pa producto [--json]   enseña qué es esencial, complemento o experimental.\n');
    return 2;
  }
  if (args[0] === '--json') {
    write(`${JSON.stringify(superficieJson(env), null, 2)}\n`);
    return 0;
  }
  write(renderSuperficie(env));
  return 0;
}
