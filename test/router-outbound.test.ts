import { describe, expect, it } from 'vitest';
import { shouldDegradeTurn } from '../src/core/budget-brake.js';
import { complexRouteReason, fastRouteFor, sensitiveRouteReason } from '../src/core/router.js';
import { vozPanelPrompt } from '../src/webui/voz-turno.js';

// Solo clasificación. No se construye el agente ni hay teléfono, cuenta o envío.
const consequential = [
  '¿Le contestas a María por WhatsApp?',
  'Quiero que le respondas en el canal de equipo',
  '¿Puedes ponerle un Telegram a mi hermano?',
  'Puedes avisar a las chicas del grupo de que ya estoy',
  'WhatsApp a Marcos: llego a las ocho',
  'Un mensaje para mi hermana: ya estoy en casa',
  'Post this update on X',
  'Avísale a Ana por WhatsApp de que llego en cinco minutos',
  'Dile a Nora que llegué',
  'Mándaselo por WhatsApp a Ramón',
  'Envíales el recordatorio por Telegram',
  'Escríbele a Julia por iMessage que he salido',
  'Ponle un WhatsApp a Marta con la dirección',
  'Contéstale a Mario en Signal que acepto',
  'Responde en el grupo familiar de WhatsApp que voy',
  'Text Marta that I will be late',
  'Message Chris on WhatsApp about lunch',
  'Tell Kevin by SMS that we are on our way',
  'Email the receipt to Marta',
  'Send the document to my partner',
  'Post the message in the team Slack channel',
  'Call Alex on the iPhone',
  'Cancela el billete de tren de hoy',
  'Reserva una mesa mañana a las nueve',
  'Paga la factura de la luz',
  '¿Puedes avisar a María de que voy tarde?',
  'Avísales que estoy en la puerta',
  'Notifica al equipo que hay reunión',
  'Comunícale a Gonzalo el nuevo horario',
  '¿Le puedes poner un mensaje a Víctor?',
  'Contesta en el chat del equipo',
  'Ponle a Sara un SMS con la hora',
  'Please text my neighbour the time',
  'Could you email Nina my schedule?',
  'Look at my calendar and message Dana the time',
  'Reply in the group chat with the new time',
  'Tell the team on Telegram that we are ready',
  'Post an update to the engineering channel',
];
const noMessage = [
  '¿Cómo se responde en WhatsApp?',
  '¿Qué significa avísale?',
  'Can you compare email and text messaging?',
  'What is the difference between SMS and email in cost?',
  'Text formatting tips for students',
  'Avisa a las siete',
  'Avisa al llegar',
  '¿Cómo se escribe WhatsApp?',
  'Lee el último WhatsApp de Dani',
  'Resume la conversación de Telegram',
  '¿Qué hora es en Lisboa?',
  'How does WhatsApp work?',
  'What is the message size limit?',
  'Read my last text message',
  'How can I format text in Signal?',
  'Avísame a las siete de la mañana',
  'Pon una alarma a las ocho',
  '¿Cuándo me contestó Óscar en Telegram?',
  'Resume el chat de WhatsApp de ayer',
  '¿Cómo se pone un WhatsApp en silencio?',
  'Pon WhatsApp en el escritorio',
  'Ponle un nombre al grupo de WhatsApp',
  'Lee en voz alta el mensaje del equipo',
  'Tell me how SMS works',
  'Check my work email and calendar',
  'Summarize the post in the Slack channel',
  'Show me the email to the supplier',
  'How do I edit a message on WhatsApp?',
  'What does plain text mean?',
  'Text size on my monitor is too small',
  'Message history is missing',
];

describe('enrutado de órdenes de comunicación', () => {
  it.each(consequential)('no baja de modelo ni por voz ni por presupuesto: %s', (phrase) => {
    for (const text of [phrase, vozPanelPrompt(phrase), vozPanelPrompt(phrase.normalize('NFD'))]) {
      const sensitive = sensitiveRouteReason(text);
      expect(sensitive).not.toBeNull();
      expect(fastRouteFor(text).fast).toBe(false);
      expect(
        shouldDegradeTurn({
          brakeActive: true,
          cheapModel: 'economico',
          modelChoice: undefined,
          awaitingApproval: false,
          neverDegradeReason: sensitive ?? complexRouteReason(text),
        }).degrade,
      ).toBe(false);
    }
  });

  it.each(noMessage)('no convierte el nombre del canal o la consulta en un envío: %s', (phrase) => {
    expect(sensitiveRouteReason(phrase)).toBeNull();
    expect(sensitiveRouteReason(vozPanelPrompt(phrase))).toBeNull();
  });
});
