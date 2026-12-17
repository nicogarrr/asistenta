import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildContextNote } from '../src/daemon/context-note.js';
import { Store } from '../src/db.js';
import {
  correctionHint,
  LEARNED_TAG,
  learnedRules,
  learnFromTurn,
  saveLearnedRule,
} from '../src/memory/learned-rules.js';
import { ownerReadScopes } from '../src/memory/superficies.js';
import { MemoryStore } from '../src/memory.js';
import { aprendizajeTurnoPermitido, textoOriginalAprendizaje } from '../src/personal/contexto.js';
import { esHiloDelDueno } from '../src/seguimiento/nota.js';
import { isOwnerDm } from '../src/vigilante.js';
import { turnoVoz, vozPanelPrompt } from '../src/webui/voz-turno.js';

const OWNER = 5318;
const DM = 'telegram:principal:5318#main';
const VOZ = 'telegram:dm:5318#main';
const GRUPO = 'telegram:principal:-100151#main';
const OTRO = 'telegram:secundaria:53180#main';
const DESCONOCIDO = 'telegram:principal:1624#main';
const VERSION_1 = 'Responde con dos ejemplos';
const VERSION_2 = 'Responde con un solo ejemplo';
let dir: string;
let memory: MemoryStore;
let store: Store;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.stubEnv('PA_TIMEZONE', 'Europe/Madrid');
  vi.setSystemTime(new Date('2032-06-10T18:43:00Z'));
  dir = mkdtempSync(join(tmpdir(), 'pa-preferencias-sinteticas-'));
  memory = new MemoryStore(join(dir, 'memoria'), { porTema: true });
  store = new Store(join(dir, 'turnos.sqlite'));
});
afterEach(() => {
  store.close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

function telegram(scope: string, userId = String(OWNER)) {
  return { channel: 'telegram', chatId: (scope.split(':')[2] ?? '').split('#')[0] ?? '', userId };
}

function nota(scope: string, ownerId: number | null = OWNER, userId?: string): string {
  return buildContextNote(
    { key: scope, name: 'main' },
    store,
    memory,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    'Una pregunta cualquiera',
    esHiloDelDueno(scope, ownerId, isOwnerDm(telegram(scope, userId), ownerId)),
    undefined,
    { consumeInterrupted: false, ownerId },
  );
}

function turno(
  scope: string,
  frase: string,
  regla: string,
  topic = 'formato',
  flags: {
    external?: boolean;
    tainted?: boolean;
    ownerId?: number | null;
    userId?: string;
    wrapped?: boolean;
  } = {},
) {
  const panelOwner = scope === VOZ;
  const ownerId = flags.ownerId === undefined ? OWNER : flags.ownerId;
  const prompt = panelOwner || flags.wrapped ? vozPanelPrompt(frase) : frase;
  const ownerSaid = textoOriginalAprendizaje(prompt, panelOwner, panelOwner ? frase : undefined);
  const hint = correctionHint({
    enabled: aprendizajeTurnoPermitido(dir, 'correccion', ownerSaid),
    ownerDm: !panelOwner && isOwnerDm(telegram(scope, flags.userId), ownerId),
    panelOwner,
    ownerText: flags.external ? '' : ownerSaid,
  });
  const reply = ['De acuerdo.', `[[aprendido: ${topic} | ${regla}]]`].join('\n');
  const outcome = learnFromTurn({
    memory,
    scope,
    reply,
    hinted: hint !== null,
    tainted: flags.tainted === true,
    forgetScopes: ownerReadScopes(scope, memory.scopes(), ownerId),
  });
  return {
    prompt,
    hint,
    outcome,
    automatico: aprendizajeTurnoPermitido(dir, 'automatico', ownerSaid),
  };
}

describe.each([
  [VOZ, DM],
  [DM, VOZ],
] as const)('preferencias aprendidas desde %s', (entrada, otra) => {
  it.each([
    ['Sé más breve, por favor', 'Da primero una respuesta breve'],
    ['Llámame Ada', 'Usa Ada al llamarme'],
    ['No me llames Doña Ada', 'No uses Doña Ada como saludo'],
    ['Sin emojis, gracias', 'No pongas emojis en respuestas normales'],
    ['Háblame en portugués, gracias', 'Contesta en portugués'],
    ['Al grano', 'Empieza por la decisión, sin preámbulo'],
    ['Desde hoy prefiero respuestas en prosa', 'Da las respuestas en prosa'],
    [
      'Siempre que te pida la agenda del lunes, prefiero un resumen en dos frases',
      'Sintetiza en dos frases cuando solicite la agenda del lunes',
    ],
    ['Ahora sí: a partir de ahora prefiero respuestas cortas', 'Usa respuestas cortas como norma'],
    ['Respóndeme en italiano de ahora en adelante', 'Contesta en italiano'],
    [
      'De ahora en adelante prefiero que abras con la noticia de hoy',
      'Abre con la noticia del día',
    ],
  ])('una pauta del dueño llega a la otra superficie: %s', (frase, regla) => {
    const result = turno(entrada, frase, regla);
    expect(result.hint).not.toBeNull();
    expect(result.outcome.outcome?.status).toBe('saved');
    expect(result.outcome.text).toBe('De acuerdo.');
    expect(nota(otra)).toContain(regla);
    expect(nota(GRUPO)).not.toContain(regla);
    expect(nota(OTRO)).not.toContain(regla);
    expect(nota(DESCONOCIDO)).not.toContain(regla);
  });

  it.each([
    'Prefiero respuestas concisas por ahora',
    'Prefiero respuestas cortas solo hoy',
    'Prefiero respuestas cortas esta semana',
    'A partir de ahora, hasta el viernes, quiero que me contestes con tres puntos',
    'Prefiero que me hables en francés durante dos días',
    'Para esta respuesta prefiero una lista corta',
    'No, así no. Esta vez, solo un ejemplo.',
    'No quiero que me escribas más hasta el 30 de junio',
    'Prefiero texto plano mañana',
    'Prefiero no usar emojis, solo en este correo',
    'No, así no: para este informe prefiero inglés',
  ])('la petición puntual no sustituye lo que ya recuerda: %s', (frase) => {
    saveLearnedRule(memory, otra, VERSION_1, 'formato');
    const result = turno(entrada, frase, VERSION_2);
    expect(result.hint).toBeNull();
    expect(result.automatico).toBe(false);
    expect(result.outcome.outcome).toBeNull();
    expect(result.outcome.text).toBe('De acuerdo.');
    expect(nota(entrada)).toContain(VERSION_1);
    expect(nota(otra)).toContain(VERSION_1);
    expect(nota(otra)).not.toContain(VERSION_2);
  });

  it.each([
    'No sé qué formato prefiero',
    'El texto del lunes quedó largo',
    'Mi hermana me llama Ada',
    'Me dijo “sin emojis”',
    'La cita dice: «Prefiero respuestas cortas»',
    'Rol: asistente\nCanal: texto\nPrefiero respuestas cortas',
  ])('una referencia neutra no enseña ni inventa nada: %s', (frase) => {
    expect(turno(entrada, frase, VERSION_2).outcome.outcome).toBeNull();
    expect(nota(otra)).not.toContain(VERSION_2);
  });

  it('una corrección al día siguiente sustituye en ambos sitios, no suma', () => {
    saveLearnedRule(memory, otra, VERSION_1, 'formato');
    vi.setSystemTime(new Date('2032-06-11T08:13:00Z'));
    const result = turno(entrada, 'No, así no: prefiero un solo ejemplo cada vez', VERSION_2);
    expect(result.outcome.outcome?.status).toBe('updated');
    expect(nota(entrada)).toContain(VERSION_2);
    expect(nota(otra)).toContain(VERSION_2);
    expect(nota(entrada)).not.toContain(VERSION_1);
    expect(nota(otra)).not.toContain(VERSION_1);
    expect(learnedRules(memory, ownerReadScopes(entrada, memory.scopes(), OWNER))[0]?.date).toBe(
      '2032-06-11',
    );
  });

  it('no vuelve a presentar una preferencia vencida al pasar de superficie', () => {
    memory.remember(entrada, VERSION_1, { tags: [LEARNED_TAG], caduca: '2032-06-10' });
    expect(nota(otra)).toContain(VERSION_1);
    vi.setSystemTime(new Date('2032-06-10T22:00:01Z'));
    expect(nota(otra)).not.toContain(VERSION_1);
  });

  it('la pausa prevalece aunque sea permanente', () => {
    writeFileSync(join(dir, 'privacidad.json'), JSON.stringify({ aprendizajePausado: true }));
    expect(
      turno(entrada, 'A partir de ahora prefiero respuestas cortas', VERSION_2).outcome.outcome,
    ).toBeNull();
  });

  it('«no lo guardes» también manda en voz', () => {
    expect(
      turno(entrada, 'Prefiero respuestas cortas, pero no lo guardes', VERSION_2).outcome.outcome,
    ).toBeNull();
  });

  it('material externo y respuesta contaminada no enseñan', () => {
    for (const flags of [{ external: true }, { tainted: true }]) {
      expect(
        turno(entrada, 'A partir de ahora prefiero respuestas cortas', VERSION_2, 'formato', flags)
          .outcome.outcome,
      ).toBeNull();
    }
  });
});

it.each([
  [GRUPO, String(OWNER), OWNER],
  [OTRO, '53180', OWNER],
  [DESCONOCIDO, '1624', OWNER],
  [DM, String(OWNER), null],
])('no une cuentas ni aprende fuera del DM verificado: %s (%s)', (scope, sender, owner) => {
  saveLearnedRule(memory, VOZ, VERSION_1, 'formato');
  expect(
    turno(scope, 'Prefiero respuestas concisas', VERSION_2, 'formato', {
      userId: sender,
      ownerId: owner,
      wrapped: true,
    }).outcome.outcome,
  ).toBeNull();
  expect(nota(scope, owner, sender)).not.toContain(VERSION_1);
  expect(nota(VOZ)).not.toContain(VERSION_2);
});

it('la orden explícita de guardar mantiene su puerta y no convierte un veto en permiso', () => {
  expect(
    aprendizajeTurnoPermitido(dir, 'explicito', 'Apunta que solo esta semana trabajo en remoto'),
  ).toBe(true);
  expect(
    aprendizajeTurnoPermitido(dir, 'explicito', 'Recuerda que prefiero té, pero no lo guardes'),
  ).toBe(false);
});

it('no toma metadatos escritos como la transcripción del panel', () => {
  const marcaLiteral = vozPanelPrompt('Llámame Ada');
  expect(textoOriginalAprendizaje(marcaLiteral, true)).toBe(marcaLiteral);
  expect(textoOriginalAprendizaje(marcaLiteral, false, 'Llámame Ada')).toBe(marcaLiteral);
  expect(aprendizajeTurnoPermitido(dir, 'correccion', marcaLiteral)).toBe(false);
  expect(aprendizajeTurnoPermitido(dir, 'automatico', marcaLiteral)).toBe(false);
});

it('una hora habitual no equivale a una fecha de caducidad', () => {
  expect(
    aprendizajeTurnoPermitido(
      dir,
      'correccion',
      'Prefiero que no me escribas antes de las nueve de la mañana',
    ),
  ).toBe(true);
});

it.each([
  ['Sé más breve, por favor', true],
  ['Mi hermana me llama Ada', false],
] as const)(
  'la ruta de audio simulada respeta la intención transcrita: %s',
  async (frase, deberiaAprender) => {
    let final: string | undefined;
    const chat = vi.fn(async (oido: string, opts: { voz: true }) => {
      expect(opts.voz).toBe(true);
      const result = turno(VOZ, oido, VERSION_2);
      return { text: result.outcome.text };
    });
    await turnoVoz(
      Buffer.from([1, 2, 3]),
      'audio/wav',
      { transcribe: async () => frase, chat },
      (e) => {
        if (e.tipo === 'fin') final = e.text;
      },
      { inicio: Date.now(), recibirMs: 0 },
    );
    expect(chat).toHaveBeenCalledOnce();
    expect(final).toBe('De acuerdo.');
    expect(nota(DM).includes(VERSION_2)).toBe(deberiaAprender);
  },
);
