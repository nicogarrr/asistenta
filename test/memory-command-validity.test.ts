import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  type ComandosPersonalesDeps,
  createComandosPersonales,
} from '../src/daemon/comandos-personales.js';
import { runMemoryCommand } from '../src/daemon/turn-helpers.js';
import { MemoryStore } from '../src/memory.js';

const CHAT = 'telegram:ejemplo:37#main';
const THREAD = 'telegram:ejemplo:37#viaje';
const OTHER = 'telegram:ejemplo:371#main';
const TODAY = '2032-06-10';
const EXPIRED = '2032-06-09';
const topic = 'viajes';

describe.each([false, true])('memoria en comandos (porTema=%s)', (porTema) => {
  let dir: string;
  let memory: MemoryStore;
  beforeEach(() => {
    vi.stubEnv('PA_TIMEZONE', 'Europe/Madrid');
    vi.useFakeTimers({ toFake: ['Date'] });
    // El día 10 en Madrid, todavía el 9 en UTC.
    vi.setSystemTime(new Date('2032-06-09T22:01:00Z'));
    dir = mkdtempSync(join(tmpdir(), 'pa-memoria-cmd-'));
    memory = new MemoryStore(dir, { porTema });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  async function reply(command: string) {
    const out: string[] = [];
    const input: Pick<ComandosPersonalesDeps, 'memory' | 'say'> = {
      memory,
      say: async (_inbound, text) => {
        out.push(text);
        return null;
      },
    };
    const { cmdMemoria } = createComandosPersonales(input as ComandosPersonalesDeps);
    await cmdMemoria(
      { key: THREAD } as Parameters<typeof cmdMemoria>[0],
      { chatId: '37' } as Parameters<typeof cmdMemoria>[1],
      command,
    );
    expect(out).toHaveLength(1);
    return out.join('');
  }

  function seed() {
    memory.remember(CHAT, 'Prefiero llegar el jueves', { caduca: EXPIRED, tema: topic });
    memory.remember(THREAD, 'Prefiero llegar el viernes', { caduca: TODAY, tema: topic });
    memory.remember(OTHER, 'Prefiero llegar el sábado', { tema: topic });
    const entry = memory.remember(CHAT, 'Viajo en autobús', { tema: topic });
    memory.supersede(CHAT, entry.id, 'Viajo en tren', { tema: topic });
  }

  function current(text: string) {
    expect(text).toContain('viernes');
    expect(text).toContain('en tren');
    expect(text).not.toMatch(/jueves|sábado|autobús/);
  }

  it('/memory usa el mismo alcance del hilo sin declarar vigente el texto anterior', () => {
    seed();
    const text = runMemoryCommand(memory, THREAD);
    current(text);
    expect(text).toContain('Recuerdo 2 cosas:');
    expect(memory.allIn([CHAT, THREAD])).toHaveLength(4);
  });

  it.each(['', 'listar', 'lista', 'list'])(
    '/memoria %s cuenta solo los hechos vigentes',
    async (command) => {
      seed();
      const text = await reply(command);
      current(text);
      expect(text).toContain('Memoria de este chat (2)');
    },
  );

  if (porTema)
    it('/memoria viajes filtra también el detalle del tema', async () => {
      seed();
      const text = await reply(topic);
      current(text);
      expect(text).toContain('viajes (2)');
    });

  it('no convierte una preferencia ya caducada en una contradicción', async () => {
    memory.remember(CHAT, 'Me gusta viajar en tren', { caduca: EXPIRED });
    memory.remember(CHAT, 'No me gusta viajar en tren');
    expect(await reply('revisar')).toContain('No veo contradicciones');
    memory.remember(CHAT, 'Me gusta viajar en tren');
    expect(await reply('revisar')).toContain('Posibles contradicciones (1)');
  });

  it('sin recuerdos mantiene la respuesta de chat vacío y no lee otro DM', async () => {
    memory.remember(OTHER, 'El tren sale de Liria');
    expect(runMemoryCommand(memory, THREAD)).toContain('No recuerdo nada');
    expect(await reply('listar')).toContain('Este chat no tiene memoria guardada todavía');
  });

  it('una búsqueda sigue encontrando el dato vigente, no la corrección antigua', async () => {
    seed();
    const hits = await reply('buscar viajo');
    expect(hits).toContain('en tren');
    expect(hits).not.toMatch(/autobús|jueves|sábado/);
  });

  it('si solo queda historia la distingue de un chat sin memoria', async () => {
    memory.remember(CHAT, 'La visita será en Liria', { caduca: EXPIRED });
    for (const text of [runMemoryCommand(memory, THREAD), await reply('listar')]) {
      expect(text).not.toContain('Liria');
      expect(text).toMatch(/vigente/i);
    }
    expect(memory.allIn([CHAT])).toHaveLength(1);
  });
});
