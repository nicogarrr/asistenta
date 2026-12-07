import { describe, expect, it } from 'vitest';
import type { AgendaEvent } from '../src/agenda/ics.js';
import {
  createPreparaViajeTool,
  type PreparaViajeDeps,
  parseViajeArgs,
  preparaViaje,
} from '../src/tools/prepara-viaje.js';
import { parseRenfeResults } from '../src/tools/renfe.js';

/** 2026-12-07, lunes. El viaje de los tests es el 2026-12-10 (jueves, 3 días después). */
const NOW = new Date('2026-12-07T10:00:00Z');
const FECHA = '2026-12-10';

/** Trenes de la página falsa de test/renfe.test.ts, leídos con el parser real. */
const PAGE = `Selecciona tu viaje
tuneFiltrar
06:27 h
3 horas 29 minutos
09:56 h
Precio desde
99,60 €
11:27 h
3 horas 44 minutos
15:11 h
Precio desde
59 €`;

const trains = parseRenfeResults(PAGE);

const event = (title: string, startUtc: string, endUtc: string, allDay = false): AgendaEvent => ({
  id: title,
  title,
  start: Date.parse(startUtc),
  end: Date.parse(endUtc),
  allDay,
  source: 'calendar',
});

/** Diciembre = CET (UTC+1): 09:00 en Madrid son las 08:00 UTC. */
const baseDeps = (): PreparaViajeDeps => ({
  now: () => NOW,
  searchTrains: async () => ({ trains, total: 2 }),
  traffic: async () => ({ lines: [], scope: 'A-8', publicado: null }),
  weatherDay: async (place) => `${place}: 8–17 °C, despejado`,
  festivo: async () => null,
  dayEvents: async () => ({ events: [] }),
});

describe('preparaViaje: el viaje completo', () => {
  it('junta trenes, carretera, tiempo y agenda sin choques', async () => {
    const { text, details } = await preparaViaje(
      { origen: 'Oviedo', destino: 'Madrid', fecha: FECHA, carreteras: ['A-8'] },
      {
        ...baseDeps(),
        traffic: async () => ({
          lines: [],
          scope: 'A-8',
          publicado: new Date('2026-12-07T09:00:00Z'),
        }),
        dayEvents: async () => ({
          // 16:00–17:00 en Madrid: después de los dos trenes (06:27 y 11:27).
          events: [event('Comida con Luis', '2026-12-10T15:00:00Z', '2026-12-10T16:00:00Z')],
        }),
      },
    );
    expect(text).toContain('Viaje Oviedo → Madrid, jueves 10 de diciembre');
    expect(text).toContain('06:27 -> 09:56');
    expect(text).toContain('desde 99,60 €');
    expect(text).toContain('Sin compra de billetes');
    expect(text).toContain('DGT no tiene ninguna incidencia en A-8');
    expect(text).toContain('Tiempo en Oviedo: 8–17 °C, despejado.');
    expect(text).toContain('Tiempo en Madrid: 8–17 °C, despejado.');
    expect(text).toContain('16:00–17:00 Comida con Luis');
    expect(text).not.toContain('CHOCA');
    expect(details.conflicts).toEqual([]);
    expect(details.trains).toHaveLength(2);
  });

  it('marca el evento que se pisa con un tren y el de día completo', async () => {
    const { text, details } = await preparaViaje(
      { origen: 'Oviedo', destino: 'Madrid', fecha: FECHA },
      {
        ...baseDeps(),
        dayEvents: async () => ({
          events: [
            event('Dentista', '2026-12-10T08:00:00Z', '2026-12-10T09:00:00Z'),
            event('Fiesta del pueblo', '2026-12-09T23:00:00Z', '2026-12-10T23:00:00Z', true),
          ],
        }),
      },
    );
    expect(text).toContain('09:00–10:00 Dentista — CHOCA con el tren de las 06:27 (llega 09:56)');
    expect(text).toContain('todo el día: Fiesta del pueblo (ese día lo tienes ocupado)');
    expect(details.conflicts).toEqual(['Dentista choca con el tren de las 06:27']);
  });

  it('sin trenes: dice el paso que falló y sigue con lo demás, sin inventar horarios', async () => {
    const { text, details } = await preparaViaje(
      { origen: 'Oviedo', destino: 'Madrid', fecha: FECHA },
      {
        ...baseDeps(),
        searchTrains: async () => {
          throw new Error('paso origen: Renfe no mostró sugerencias para "Oviedo"');
        },
      },
    );
    expect(text).toContain('Trenes Renfe: no pude mirarlos: paso origen');
    expect(text).toContain('no te doy horarios sin haberlos visto');
    expect(text).not.toContain('06:27');
    expect(text).toContain('Tiempo en Madrid');
    expect(details.trains).toEqual([]);
    expect(details.trainsError).toContain('paso origen');
  });

  it('tráfico con incidencia: la lista, con carretera y km', async () => {
    const { text } = await preparaViaje(
      { origen: 'Oviedo', destino: 'Madrid', fecha: FECHA, carreteras: ['A-8'] },
      {
        ...baseDeps(),
        traffic: async () => ({
          lines: ['• A-8, km 12,3 (Gijón): retenciones por obras, desde las 08:00.'],
          scope: 'A-8',
          publicado: new Date('2026-12-07T09:00:00Z'),
        }),
      },
    );
    expect(text).toContain('Carretera (DGT, 10:00, A-8): 1 incidencia:');
    expect(text).toContain('retenciones por obras');
    expect(text).toContain('Esto es ahora, no el día del viaje');
  });

  it('si la DGT no contesta, lo dice y sigue', async () => {
    const { text } = await preparaViaje(
      { origen: 'Oviedo', destino: 'Madrid', fecha: FECHA },
      {
        ...baseDeps(),
        traffic: async () => {
          throw new Error('HTTP 500');
        },
      },
    );
    expect(text).toContain('Carretera: no pude consultar el tráfico de la DGT ahora mismo.');
  });

  it('el tiempo solo llega a 7 días y el festivo se anota', async () => {
    const far = await preparaViaje(
      { origen: 'Oviedo', destino: 'Madrid', fecha: '2026-12-20' },
      baseDeps(),
    );
    expect(far.text).toContain('El tiempo solo llega a 7 días');
    const fest = await preparaViaje(
      { origen: 'Oviedo', destino: 'Madrid', fecha: FECHA },
      { ...baseDeps(), festivo: async () => 'La Inmaculada (nacional)' },
    );
    expect(fest.text).toContain('Ese día es festivo: La Inmaculada (nacional).');
  });

  it('fecha pasada o imposible: error, sin llamar a nada', async () => {
    const past = await preparaViaje(
      { origen: 'Oviedo', destino: 'Madrid', fecha: '2026-12-01' },
      baseDeps(),
    );
    expect(past.text).toContain('ya pasó');
    const bad = await preparaViaje(
      { origen: 'Oviedo', destino: 'Madrid', fecha: '2026-02-30' },
      baseDeps(),
    );
    expect(bad.text).toContain('no existe o no es AAAA-MM-DD');
  });

  it('sin calendario configurado: lo dice en vez de callar', async () => {
    const { text } = await preparaViaje(
      { origen: 'Oviedo', destino: 'Madrid', fecha: FECHA },
      { ...baseDeps(), dayEvents: async () => ({ events: [], reason: 'sin calendario' }) },
    );
    expect(text).toContain('Agenda ese día: sin calendario.');
  });
});

describe('parseViajeArgs', () => {
  it('lo básico, con fecha en DD/MM/AAAA y «mañana»', () => {
    expect(parseViajeArgs('/viaje Oviedo Madrid 2026-12-20', NOW)).toEqual({
      ok: true,
      args: { origen: 'Oviedo', destino: 'Madrid', fecha: '2026-12-20', carreteras: [] },
    });
    expect(parseViajeArgs('Oviedo Madrid 20/12/2026', NOW)).toMatchObject({
      ok: true,
      args: { fecha: '2026-12-20' },
    });
    expect(parseViajeArgs('/viaje Oviedo Madrid mañana', NOW)).toMatchObject({
      ok: true,
      args: { fecha: '2026-12-08' },
    });
  });

  it('desde y carreteras, y origen de varias palabras con « a » o comillas', () => {
    const r = parseViajeArgs('/viaje Oviedo Madrid 2026-12-20 desde 08:00 A-8 AS-II', NOW);
    expect(r).toEqual({
      ok: true,
      args: {
        origen: 'Oviedo',
        destino: 'Madrid',
        fecha: '2026-12-20',
        desde: '08:00',
        carreteras: ['A-8', 'AS-II'],
      },
    });
    expect(parseViajeArgs('/viaje San Sebastián a Madrid 2026-12-20', NOW)).toMatchObject({
      ok: true,
      args: { origen: 'San Sebastián', destino: 'Madrid' },
    });
    expect(parseViajeArgs('/viaje "San Sebastián" Madrid 2026-12-20', NOW)).toMatchObject({
      ok: true,
      args: { origen: 'San Sebastián', destino: 'Madrid' },
    });
  });

  it('sin fecha, sin destino o con fecha imposible: uso, no adivinanza', () => {
    expect(parseViajeArgs('/viaje Oviedo Madrid', NOW).ok).toBe(false);
    expect(parseViajeArgs('/viaje Madrid 2026-12-20', NOW).ok).toBe(false);
    expect(parseViajeArgs('/viaje Oviedo Madrid 2026-02-30', NOW)).toMatchObject({
      ok: false,
      error: expect.stringContaining('no existe'),
    });
    const uso = parseViajeArgs('/viaje Oviedo', NOW);
    expect(uso.ok).toBe(false);
    if (!uso.ok) expect(uso.error).toContain('/viaje <origen> <destino> <fecha>');
  });
});

describe('createPreparaViajeTool: la herramienta, de punta a punta con deps inyectadas', () => {
  it('devuelve el mismo texto que preparaViaje', async () => {
    const tool = createPreparaViajeTool(baseDeps());
    expect(tool.name).toBe('prepara_viaje');
    const res = await tool.execute('t1', {
      origen: 'Oviedo',
      destino: 'Madrid',
      fecha: FECHA,
      carreteras: ['A-8'],
    });
    const text = res.content.map((c) => (c.type === 'text' ? c.text : '')).join('\n');
    expect(text).toContain('Viaje Oviedo → Madrid');
    expect(text).toContain('06:27 -> 09:56');
    expect(text).toContain('Agenda ese día: nada apuntado.');
  });
});
