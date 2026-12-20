import { runInNewContext } from 'node:vm';
import { parseHTML } from 'linkedom';
import { describe, expect, it, vi } from 'vitest';
import { orbitPage } from '../src/orbit/page.js';

function setup(live = false, dictation = false) {
  const { document } = parseHTML(orbitPage({ vozLive: live, asistente: !dictation }));
  const requests: ReturnType<typeof Promise.withResolvers<unknown>>[] = [];
  const sockets: Socket[] = [];
  const records: Recorder[] = [];
  const recognitions: Recognition[] = [];
  class Socket {
    readyState = 1;
    close = vi.fn();
    send = vi.fn();
    onmessage = (_event: { data: string }): unknown => undefined;
    constructor() {
      sockets.push(this);
    }
  }
  class Recorder {
    state = 'recording';
    start = vi.fn();
    onstop = () => {};
    ondataavailable = (_event: { data: Blob }) => {};
    stop = vi.fn(() => {
      this.state = 'inactive';
    });
    constructor() {
      records.push(this);
    }
  }
  class Recognition {
    abort = vi.fn();
    start = vi.fn();
    constructor() {
      recognitions.push(this);
    }
  }
  const fetch = vi.fn(async () => ({ ok: true, json: async () => ({}) }));
  runInNewContext(document.querySelector('script')?.textContent ?? '', {
    window: Object.assign(new EventTarget(), dictation ? { SpeechRecognition: Recognition } : {}),
    location: { search: '?t=prueba', host: 'orbit.invalid', protocol: 'https:' },
    document,
    URLSearchParams,
    AbortController,
    setTimeout: () => 1,
    clearTimeout: () => {},
    Blob,
    WebSocket: Socket,
    MediaRecorder: Recorder,
    fetch,
    navigator: {
      mediaDevices: {
        getUserMedia: () => {
          const request = Promise.withResolvers<unknown>();
          requests.push(request);
          return request.promise;
        },
      },
    },
  });
  const click = (id: string) => document.getElementById(id)?.click();
  const socket = (index: number) => {
    const found = sockets[index];
    if (!found) throw new Error(`sin socket ${index}`);
    return found;
  };
  const record = (index: number) => {
    const found = records[index];
    if (!found) throw new Error(`sin grabación ${index}`);
    return found;
  };
  const recognition = (index: number) => {
    const found = recognitions[index];
    if (!found) throw new Error(`sin dictado ${index}`);
    return found;
  };
  const resolve = async (index: number) => {
    const stop = vi.fn();
    const request = requests[index];
    if (!request) throw new Error(`sin petición de micrófono ${index}`);
    request.resolve({ getTracks: () => [{ stop }] });
    await new Promise<void>((done) => setImmediate(done));
    return stop;
  };
  return {
    hands: () => click('manos-libres'),
    talk: () => click('hablar'),
    sockets,
    records,
    recognitions,
    fetch,
    resolve,
    document,
    socket,
    record,
    recognition,
  };
}

describe('Orbit: apagar Manos libres solo cancela sus propias capturas', () => {
  it('cierra Live y para la concesión del micrófono que llega tras OFF→ON', async () => {
    const d = setup(true);
    d.hands();
    const anterior = d.socket(0);
    const starting = anterior.onmessage({ data: '{"tipo":"bienvenida"}' });
    d.hands();
    d.hands();
    const stop = await d.resolve(0);
    await starting;
    expect(anterior.close).toHaveBeenCalledOnce();
    expect(stop).toHaveBeenCalledOnce();
    expect(d.socket(1).close).not.toHaveBeenCalled();
  });

  it('detiene MediaRecorder y no envía los datos tardíos', async () => {
    const d = setup();
    d.hands();
    const stop = await d.resolve(0);
    d.hands();
    expect(d.record(0).stop).toHaveBeenCalledOnce();
    expect(stop).toHaveBeenCalledOnce();
    d.record(0).ondataavailable({ data: new Blob(['simulado']) });
    d.record(0).onstop();
    expect(
      d.fetch.mock.calls.every((args: unknown[]) => !String(args[0]).includes('/api/orbit/voz')),
    ).toBe(true);
  });

  it('libera el micrófono tardío sin crear un MediaRecorder', async () => {
    const d = setup();
    d.hands();
    d.hands();
    const stop = await d.resolve(0);
    expect(stop).toHaveBeenCalledOnce();
    expect(d.records).toHaveLength(0);
  });

  it('preserva la llamada, la grabación y el dictado manuales', async () => {
    const live = setup(true);
    live.talk();
    live.hands();
    live.hands();
    expect(live.socket(0).close).not.toHaveBeenCalled();
    const rec = setup();
    rec.talk();
    await rec.resolve(0);
    rec.hands();
    rec.hands();
    expect(rec.record(0).stop).not.toHaveBeenCalled();
    const speech = setup(false, true);
    speech.talk();
    // Sin Asistenta/MediaRecorder el botón Hablar usa directamente dictado.
    speech.hands();
    speech.hands();
    expect(speech.recognition(0).abort).not.toHaveBeenCalled();
  });
});
