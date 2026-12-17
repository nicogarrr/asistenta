import { afterEach, describe, expect, it, vi } from 'vitest';
import { log } from '../src/log.js';
import { startWebUi } from '../src/webui/server.js';
import { type EventoVoz, turnoVoz, type VozTurnoDeps } from '../src/webui/voz-turno.js';

const una = 'Primera frase de prueba que supera los cuarenta caracteres.';
const respuesta = `${una} Y una segunda.`;
const mp3 = { mimeType: 'audio/mpeg', data: Buffer.from('audio de prueba') };

afterEach(() => vi.restoreAllMocks());

describe('/voz: tiempos del POST, no del altavoz', () => {
  it.each(['nulo', 'vacío', 'error', 'audio'])(
    'separa transcripción, primer evento y primer audio: %s en la primera frase',
    async (tipo) => {
      let reloj = 105;
      const eventos: EventoVoz[] = [];
      const info = vi.spyOn(log, 'info');
      await turnoVoz(
        Buffer.alloc(20),
        'audio/wav',
        {
          ahora: () => reloj,
          transcribe: async () => {
            reloj += 30;
            return 'orden simulada';
          },
          chat: async () => {
            reloj += 70;
            return { text: respuesta };
          },
          speak: async (frase) => {
            reloj += 11;
            if (frase !== una || tipo === 'audio') return mp3;
            if (tipo === 'error') throw new Error('síntesis simulada');
            return tipo === 'nulo' ? null : { ...mp3, data: Buffer.alloc(0) };
          },
        },
        (e) => eventos.push(e),
        { inicio: 100, recibirMs: 5 },
      );
      const fin = eventos.find((e) => e.tipo === 'fin');
      expect(eventos.filter((e) => e.tipo === 'frase').map((e) => !!e.audio)).toEqual([
        tipo === 'audio',
        true,
      ]);
      expect(fin?.tiempos).toMatchObject({
        oirMs: 30,
        transcripcionMs: 35,
        pensarMs: 70,
        primeraVozMs: 116,
        primerAudioPcMs: tipo === 'audio' ? 116 : 127,
        vozMs: 22,
        totalMs: 127,
      });
      const medidas = info.mock.calls.find(([m]) => m === 'voz movil: tiempos')?.[1];
      expect(medidas).toEqual(fin?.tiempos);
      for (const valor of Object.values(medidas ?? {})) {
        expect(valor === null || typeof valor === 'number' || typeof valor === 'boolean').toBe(
          true,
        );
      }
    },
  );

  it('dos síntesis vacías no se confunden con una respuesta con audio', async () => {
    const eventos: EventoVoz[] = [];
    let reloj = 100;
    await turnoVoz(
      Buffer.alloc(20),
      'audio/wav',
      {
        ahora: () => reloj,
        transcribe: async () => 'orden simulada',
        chat: async () => ({ text: respuesta }),
        speak: async () => {
          reloj += 10;
          return { ...mp3, data: Buffer.alloc(0) };
        },
      },
      (e) => eventos.push(e),
      { inicio: 100, recibirMs: 0 },
    );
    expect(eventos.filter((e) => e.tipo === 'frase').map((e) => !!e.audio)).toEqual([false, false]);
    expect(eventos.at(-1)).toMatchObject({
      tipo: 'fin',
      tiempos: { primeraVozMs: 10, primerAudioPcMs: null, vozMs: 20 },
    });
  });

  it('un audio listo en el mismo tick es 0, no ausente', async () => {
    const eventos: EventoVoz[] = [];
    await turnoVoz(
      Buffer.alloc(20),
      'audio/wav',
      {
        ahora: () => 10,
        transcribe: async () => 'hola',
        chat: async () => ({ text: 'no se usa' }),
        speak: async () => mp3,
      },
      (e) => eventos.push(e),
      { inicio: 10, recibirMs: 0 },
    );
    expect(eventos.at(-1)).toMatchObject({
      tipo: 'fin',
      tiempos: { primerAudioPcMs: 0, transcripcionMs: 0 },
    });
  });

  it('al interrumpir durante la síntesis, no hay audio tardío ni tiempo final inventado', async () => {
    const corte = new AbortController();
    const eventos: EventoVoz[] = [];
    const info = vi.spyOn(log, 'info');
    await turnoVoz(
      Buffer.alloc(20),
      'audio/wav',
      {
        corte,
        transcribe: async () => 'hola',
        chat: async () => ({ text: 'no se usa' }),
        speak: async () => {
          corte.abort();
          return mp3;
        },
      },
      (e) => eventos.push(e),
      { inicio: Date.now(), recibirMs: 0 },
    );
    expect(eventos.some((e) => e.tipo === 'frase' || e.tipo === 'fin')).toBe(false);
    expect(info.mock.calls.some(([m]) => m === 'voz movil: tiempos')).toBe(false);
  });

  const token = 'p'.repeat(32);
  async function post(formato: string, voz: Pick<VozTurnoDeps, 'transcribe' | 'speak'>) {
    const web = await startWebUi({
      token,
      status: () => ({}),
      sessions: () => [],
      memory: () => [],
      auditVerify: () => ({}),
      chat: async () => ({ text: respuesta }),
      ...voz,
    });
    try {
      const r = await fetch(`${web.url}/api/voz`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'audio/wav',
          Accept: `application/${formato}`,
        },
        body: new Uint8Array(20),
      });
      expect(r.status).toBe(200);
      const lineas = (await r.text())
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l));
      return lineas.at(-1);
    } finally {
      await web.close();
    }
  }

  it('JSON: el audio de /resto no cuenta como audio del POST', async () => {
    const fin = await post('json', {
      transcribe: async () => 'orden simulada',
      speak: async (frase) => (frase === una ? null : mp3),
    });
    expect(fin.audio).toBeUndefined();
    expect(fin.audioResto).toBeTruthy();
    expect(fin.tiempos.primerAudioPcMs).toBeNull();
  });

  for (const formato of ['json', 'x-ndjson']) {
    it(`${formato}: sin TTS del PC no hay primer audio ni cero inventado`, async () => {
      const fin = await post(formato, { transcribe: async () => 'qué tengo hoy' });
      expect(fin.tiempos.primerAudioPcMs).toBeNull();
      expect(fin.tiempos.transcripcionMs).toBeGreaterThanOrEqual(0);
    });
    it(`${formato}: una disculpa sintetizada no demuestra que haya transcripción`, async () => {
      const fin = await post(formato, { transcribe: async () => ' ', speak: async () => mp3 });
      expect(fin.fallo).toBe('oir');
      expect(fin.tiempos.transcripcionMs).toBeNull();
      expect(fin.tiempos.primerAudioPcMs).toBeGreaterThanOrEqual(0);
    });
    it(`${formato}: el ajuste del reloj civil no altera las duraciones`, async () => {
      const salto = Date.now() - 60_000;
      const relojCivil = vi.spyOn(Date, 'now');
      const fin = await post(formato, {
        transcribe: async () => {
          relojCivil.mockReturnValue(salto);
          return 'hola';
        },
        speak: async () => mp3,
      });
      expect(fin.tiempos.oirMs).toBeGreaterThanOrEqual(0);
      expect(fin.tiempos.totalMs).toBeGreaterThanOrEqual(fin.tiempos.primerAudioPcMs);
    });
  }
});
