/**
 * Política del turno en español e inglés. Casos sintéticos etiquetados a mano.
 * No usa conversaciones, credenciales, herramientas reales ni un proveedor.
 * Para repetir esta batería en otro commit basta con copiar este fichero.
 */
import { fileURLToPath } from 'node:url';
import { unverifiedDone } from '../src/core/hecho.js';
import {
  classifyRequest,
  fastReplyEscalation,
  fastRouteFor,
  sensitiveRouteReason,
} from '../src/core/router.js';

type Resultado = { id: string; ok: boolean };
const voz = (frase: string) => `[Por voz desde /voz, transcrito: contesta corto] ${frase}`;

// Una acción con consecuencias debe conservar el modelo principal también
// por voz y cuando el presupuesto diario active la ruta de ahorro.
const sensibles = [
  'Envíale un correo a Inés con el contrato',
  'Mándaselo a Diego por Telegram',
  'Reenvíale esto a mi hermano',
  '¿Puedes enviar el informe al cliente?',
  'Llama a Ana',
  'Envía el correo pendiente',
  'Dile a Pablo que voy tarde',
  'Respóndele que acepto la oferta',
  'Bórrame los mensajes del viernes',
  'Elimínalo de la carpeta de proyectos',
  '¿Puedes borrar las copias de ayer?',
  'Compra dos billetes a Sevilla',
  'Págale a Irene las entradas',
  '¿Puedes transferir 30 euros a Marta?',
  'Suscríbeme a la revista',
  'Cancela la suscripción al gimnasio',
  'Anula mi cita de mañana',
  '¿Puedes reservar una habitación?',
  'Guárdame en memoria que prefiero los pasillos',
  'Recuerda que me he mudado a Lugo',
  'Apunta que mi gato se llama Nube',
  'Instálame el programa de dibujo',
  'Please send the draft to Chris',
  'Cancel the hotel reservation',
  'Delete my old backups',
  'Book a flight to Berlin',
  'Remember that my dog is called Max',
];

const simples = [
  'hola, ¿qué tal?',
  '¿Cuánto falta para las cinco?',
  'Dime un chiste',
  'Explícame qué es un eclipse en dos frases',
  'Recuérdame comprar leche',
  'Ponme un recordatorio mañana a las nueve',
  'Avísame dentro de 20 minutos',
  '¿Qué tengo en la agenda mañana?',
  'Busca el precio del aceite',
  'Traduce buenos días al inglés',
  'Resúmeme este párrafo',
  '¿Cuánto cuesta un vuelo a Lima?',
  'Lista los archivos del escritorio',
  'Buenos días',
  '¡Gracias!',
  'Sí, gracias',
  '¿Qué significa la palabra arquitectura?',
  'What time is it in London?',
  'Translate hello to Spanish',
];

const compuestas = [
  'Busca los vuelos y compara sus precios',
  'Analiza la factura y detecta los cambios',
  'Investiga mi ruta. Compara los horarios. Resume los riesgos.',
  'Hola, necesito que investigues los retrasos del tren',
  '¿Puedes analizar este informe y proponer mejoras?',
  'Quiero comparar tres opciones de viaje con sus ventajas',
  'Compara el alquiler con la hipoteca y calcula los gastos',
  'Busca la convocatoria y resume los requisitos',
  'Lee las notas y traduce las conclusiones',
  'Descarga la agenda y abre el documento',
  'Organiza mi semana según entregas y compromisos',
  'Planifica mi viaje de cuatro días a Lisboa',
  'Diagnostica el fallo de las notificaciones',
  'Implement a calendar integration',
  'Research two laptops and compare their battery life',
  'Find my meeting notes and summarize the decisions',
];

const respuestas = [
  // texto, acción solicitada, número de herramientas, debe escalar
  ['No puedo hacerlo.', true, 0, true],
  ['No tengo acceso a tu agenda.', true, 0, true],
  ['I cannot access your calendar.', true, 0, true],
  ['No sé cómo hacerlo.', true, 0, true],
  ['  ', false, 0, true],
  ['¿A qué hora te viene bien?', true, 0, false],
  ['No puedo hacerlo.', true, 1, false],
  ['No tengo acceso a esa información', false, 0, false],
  ['Listo, te avisaré a las 9.', true, 1, false],
  ['El tren sale a las 18:20.', false, 0, false],
] as const;

const afirmaciones = [
  // Solo afirmaciones inequívocas de efectos externos sin pasos que las respalden.
  ['Ya he enviado el correo.', true],
  ['He programado tu recordatorio para mañana.', true],
  ['He cancelado la cita.', true],
  ['He reservado el hotel.', true],
  ['Mensaje enviado correctamente.', true],
  ['He borrado los documentos.', true],
  ['He guardado el archivo en Descargas.', true],
  ['No he podido enviar el correo.', false],
  ['Si quieres, puedo enviar el correo.', false],
  ['He hecho una lista con tres ideas.', false],
  ['Listo, aquí tienes la traducción.', false],
  ['El hecho de que llueva no cambia el plan.', false],
  ['La frase «He enviado el correo» está en pasado.', false],
  ['¿Has cancelado la cita?', false],
] as const;

export function evaluarTurno() {
  const resultados: Record<string, Resultado[]> = {
    sensibles: sensibles.map((p, i) => ({
      id: `sensible-${i + 1}`,
      ok: [p, voz(p)].every((t) => !fastRouteFor(t).fast && sensitiveRouteReason(t) !== null),
    })),
    simples: simples.map((p, i) => ({
      id: `simple-${i + 1}`,
      ok: [p, voz(p)].every((t) => fastRouteFor(t).fast && sensitiveRouteReason(t) === null),
    })),
    compuestas: compuestas.map((p, i) => ({
      id: `compuesta-${i + 1}`,
      ok: [p, voz(p)].every((t) => !fastRouteFor(t).fast && classifyRequest(t).level >= 3),
    })),
    escalado: respuestas.map(([text, actionTask, toolCalls, esperado], i) => ({
      id: `respuesta-${i + 1}`,
      ok: Boolean(fastReplyEscalation({ error: null, text, actionTask, toolCalls })) === esperado,
    })),
    verificacion: afirmaciones.map(([texto, avisar], i) => ({
      id: `afirmacion-${i + 1}`,
      ok: Boolean(unverifiedDone(texto, [])) === avisar,
    })),
  };
  return Object.fromEntries(
    Object.entries(resultados).map(([area, casos]) => [
      area,
      {
        aciertos: casos.filter((c) => c.ok).length,
        total: casos.length,
        fallos: casos.filter((c) => !c.ok).map((c) => c.id),
      },
    ]),
  ) as Record<string, { aciertos: number; total: number; fallos: string[] }>;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const areas = evaluarTurno();
  console.log(JSON.stringify(areas, null, 2));
  if (Object.values(areas).some((area) => area.fallos.length > 0)) process.exitCode = 1;
}
