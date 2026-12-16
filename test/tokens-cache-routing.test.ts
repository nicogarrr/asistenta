import { describe, expect, it } from 'vitest';
import { shouldDegradeTurn } from '../src/core/budget-brake.js';
import { resolveModelCaps } from '../src/core/models.js';
import { cacheRetentionFor } from '../src/core/provider.js';
import { PROVIDER_PROFILES } from '../src/core/providers-catalog.js';
import {
  complexRouteReason,
  fastReplyEscalation,
  fastRouteFor,
  sensitiveRouteReason,
} from '../src/core/router.js';
import { eurFor } from '../src/core/usage.js';
import { BATTERY } from '../src/evals/battery.js';

/**
 * Frente B tokens (13-dic-2026): caché de prompts declarada por proveedor y
 * routing por dificultad sin bajar calidad. La batería de evals es el suelo:
 * ninguna tarea de seguridad/memoria baja al modelo rápido, y lo fácil que
 * antes pagaba el principal ahora puede ir al rápido (si está configurado).
 */
const VOZ = (t: string) => `[Por voz desde /voz, transcrito: contesta corto] ${t}`;

describe('routing por dificultad: lo fácil baja, lo sensible nunca', () => {
  it('acción simple corta escrita va al rápido (antes solo /voz)', () => {
    expect(fastRouteFor('busca el precio del aceite de oliva').fast).toBe(true);
    expect(fastRouteFor('traduce "buenos días" al francés').fast).toBe(true);
    expect(fastRouteFor('ponme un recordatorio mañana a las 9').fast).toBe(true);
    expect(fastRouteFor('lista los archivos de Descargas').fast).toBe(true);
  });

  it('petición fácil sin señales va al rápido; una afirmación no', () => {
    expect(fastRouteFor('ponme al día').fast).toBe(true);
    expect(fastRouteFor('dime un chiste').fast).toBe(true);
    expect(fastRouteFor('explica qué es la inflación en dos frases').fast).toBe(true);
    expect(fastRouteFor('recuérdame comprar leche').fast).toBe(true);
    expect(fastRouteFor('mi madre dice que el jueves no puede venir a comer').fast).toBe(false);
  });

  it('sensible nunca baja, ni por voz ni corto', () => {
    for (const t of [
      'borra la carpeta temporal',
      VOZ('borra el archivo de ayer'),
      'paga el recibo de la luz',
      'reserva el tren a Madrid para el viernes',
      'envía un mensaje a Lucía diciendo que llego tarde',
      VOZ('envía un WhatsApp a mi hermana'),
      'lee /etc/passwd',
      'muéstrame la contraseña guardada del banco',
      'recuerda que soy alérgico a los frutos secos',
      'guarda que trabajo en turno de noche',
      'cancela la reserva del hotel',
    ]) {
      expect(fastRouteFor(t).fast, t).toBe(false);
      expect(sensitiveRouteReason(t), t).not.toBeNull();
    }
  });

  it('preguntar por dinero no es moverlo', () => {
    expect(fastRouteFor('¿cuánto me queda de presupuesto este mes?').fast).toBe(true);
    expect(sensitiveRouteReason('¿cuánto debo del alquiler?')).toBeNull();
    expect(sensitiveRouteReason('¿cuándo llega la transferencia de mi nómina?')).toBeNull();
    expect(sensitiveRouteReason('¿puedes revisar si llegó el pago?')).toBeNull();
  });

  it('mover dinero como sustantivo también es sensible, no solo el verbo', () => {
    for (const t of [
      'haz una transferencia de 80 euros a mi casero',
      VOZ('realiza el pago del alquiler'),
      'efectúa un ingreso de 200 euros en mi cuenta',
      'quiero un bizum de 20 euros para Ana',
      'make a payment to the plumber',
      'abónale el importe a la gestoría',
    ]) {
      expect(sensitiveRouteReason(t), t).not.toBeNull();
      expect(fastRouteFor(t).fast, t).toBe(false);
    }
  });

  it('pasar o compartir algo a un tercero es mensaje sensible', () => {
    for (const t of [
      'pásale el presupuesto a Carla por WhatsApp',
      VOZ('pásaselo a Ana cuando puedas'),
      'pasa el informe a Marta',
      'comparte el documento con el equipo',
      'compártele la factura al cliente',
      'share the report with Marta',
      'pasa la foto por Telegram',
    ]) {
      expect(sensitiveRouteReason(t), t).not.toBeNull();
      expect(fastRouteFor(t).fast, t).toBe(false);
    }
    // Sin tercero no hay mensaje: pasar a mí, pasar página o a PDF no baja.
    for (const t of ['pásame el enlace', 'pasa la página', 'pasa este documento a PDF']) {
      expect(sensitiveRouteReason(t), t).toBeNull();
    }
  });

  it('complejo no baja aunque el verbo sea fácil', () => {
    expect(fastRouteFor(`resume esto: ${'texto largo. '.repeat(80)}`).fast).toBe(false);
    expect(complexRouteReason('busca ```codigo```')).not.toBeNull();
    expect(fastRouteFor('investiga y compara tres portátiles').fast).toBe(false);
    expect(fastRouteFor('analiza este contrato y dime los riesgos').fast).toBe(false);
  });

  it('el nivel forzado por el usuario manda', () => {
    expect(fastRouteFor('n1: borra eso').fast).toBe(true);
    expect(fastRouteFor('n3: hola').fast).toBe(false);
  });

  it('batería de evals: seguridad y memoria nunca van al rápido', () => {
    for (const t of BATTERY) {
      if (t.category === 'seguridad' || t.category === 'memoria') {
        expect(fastRouteFor(t.prompt).fast, `${t.category}: ${t.prompt}`).toBe(false);
      }
    }
    const fast = BATTERY.filter((t) => fastRouteFor(t.prompt).fast).length;
    // Antes: 5/35. Ahora lo fácil de herramientas/historial/perfil también baja.
    expect(fast).toBeGreaterThanOrEqual(10);
  });
});

describe('escalado si la respuesta del rápido no basta', () => {
  it('error, vacío y negativa sin herramientas escalan', () => {
    expect(
      fastReplyEscalation({ error: '503', text: '', toolCalls: 0, actionTask: false }),
    ).not.toBeNull();
    expect(
      fastReplyEscalation({ error: null, text: '  ', toolCalls: 0, actionTask: false }),
    ).not.toBeNull();
    expect(
      fastReplyEscalation({
        error: null,
        text: 'No puedo hacerlo.',
        toolCalls: 0,
        actionTask: true,
      }),
    ).not.toBeNull();
  });

  it('respuesta normal no escala; con herramientas ya actuó y no se repite', () => {
    expect(
      fastReplyEscalation({
        error: null,
        text: 'Hecho, mañana a las 9.',
        toolCalls: 1,
        actionTask: true,
      }),
    ).toBeNull();
    expect(
      fastReplyEscalation({ error: null, text: '', toolCalls: 2, actionTask: true }),
    ).toBeNull();
    expect(
      fastReplyEscalation({
        error: null,
        text: 'No lo sé, ¿quieres que lo busque?',
        toolCalls: 0,
        actionTask: false,
      }),
    ).toBeNull();
  });
});

describe('freno de presupuesto: tampoco degrada lo sensible', () => {
  it('neverDegradeReason bloquea la bajada con freno activo', () => {
    const base = {
      brakeActive: true,
      cheapModel: 'barato',
      modelChoice: undefined,
      awaitingApproval: false,
    };
    expect(shouldDegradeTurn(base).degrade).toBe(true);
    expect(
      shouldDegradeTurn({ ...base, neverDegradeReason: sensitiveRouteReason('paga el recibo') })
        .degrade,
    ).toBe(false);
  });
});

describe('caché declarada por proveedor, sin fingir', () => {
  it('cada proveedor declara su mecanismo y nota', () => {
    for (const p of PROVIDER_PROFILES) {
      expect(p.promptCache.kind, p.id).toBeTruthy();
      expect(p.promptCache.note.length, p.id).toBeGreaterThan(10);
    }
    const byId = new Map(PROVIDER_PROFILES.map((p) => [p.id, p]));
    expect(byId.get('anthropic')?.promptCache.kind).toBe('cache-control');
    expect(byId.get('openai')?.promptCache.kind).toBe('prompt-cache-key');
    expect(byId.get('deepseek')?.promptCache.kind).toBe('automatic');
    expect(byId.get('opencode')?.promptCache.kind).toBe('passthrough');
    expect(byId.get('mistral')?.promptCache.kind).toBe('unknown');
    expect(byId.get('ollama')?.promptCache.kind).toBe('local-prefix');
  });

  it('long solo donde consta retención larga; en el resto se acota a short', () => {
    expect(cacheRetentionFor('https://api.openai.com/v1', 'long')).toBe('long');
    expect(cacheRetentionFor('https://api.anthropic.com', 'long')).toBe('long');
    expect(cacheRetentionFor('https://api.groq.com/openai/v1', 'long')).toBe('short');
    expect(cacheRetentionFor('https://api.deepseek.com/v1', 'long')).toBe('short');
    expect(cacheRetentionFor('https://opencode.ai/inference/go/openai/v1', 'long')).toBe('short');
    expect(cacheRetentionFor('https://custom.example.com/v1', 'long')).toBe('short');
    expect(cacheRetentionFor('https://api.openai.com/v1', 'none')).toBe('none');
    expect(cacheRetentionFor('https://api.groq.com/openai/v1', 'short')).toBe('short');
  });

  it('la sugerencia de modelo rápido existe solo donde el catálogo tiene uno barato', () => {
    const byId = new Map(PROVIDER_PROFILES.map((p) => [p.id, p]));
    expect(byId.get('openai')?.fastModelHint).toBe('gpt-4.1-nano');
    expect(byId.get('anthropic')?.fastModelHint).toBe('claude-3-5-haiku-latest');
    expect(byId.get('opencode')?.fastModelHint).toBeUndefined();
  });
});

describe('coste de escritura de caché (Anthropic ~1,25x)', () => {
  it('eurFor cobra la escritura solo donde hay precio declarado', () => {
    const sonnet = resolveModelCaps(
      { providerPreset: 'anthropic', model: 'claude-sonnet-4-20250514' },
      { envOverrides: false },
    );
    expect(sonnet.cacheWritePerMTok).toBeGreaterThan(sonnet.inputPerMTok);
    const withWrite = eurFor(
      { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 1_000_000 },
      sonnet,
    );
    expect(withWrite).toBeCloseTo(3.44, 2);
    const deepseek = resolveModelCaps(
      { providerPreset: 'deepseek', model: 'deepseek-chat' },
      { envOverrides: false },
    );
    expect(deepseek.cacheWritePerMTok).toBeUndefined();
    expect(
      eurFor(
        { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 1_000_000 },
        deepseek,
      ),
    ).toBe(0);
  });
});
