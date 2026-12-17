import { runInNewContext } from 'node:vm';
import { parseHTML } from 'linkedom';
import { describe, expect, it, vi } from 'vitest';
import { orbitPage } from '../src/orbit/page.js';

const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
const panel = (titulo: string) => ({
  cerrarTodo: false,
  resumen: titulo,
  paneles: [{ titulo, lineas: ['Dato de prueba'] }],
});

// El script de la página tal cual. El transporte ignora abort() a propósito:
// una respuesta ya en tránsito tampoco puede repintar ni hablar.
function montar() {
  const { document } = parseHTML(orbitPage());
  const porId = (id: string) => {
    const el = document.getElementById(id);
    if (!el) throw new Error(`Falta #${id}`);
    return el;
  };
  const peticiones: {
    signal: AbortSignal;
    responder: (datos: unknown, status?: number) => void;
    rechazar: () => void;
  }[] = [];
  const locuciones: string[] = [];
  const tiempos = new Set<() => void>();
  const permiso = Promise.withResolvers<unknown>();
  const camara = vi.fn(() => permiso.promise);
  let reconocimiento: Dictado;
  class Dictado {
    abort = vi.fn();
    start = vi.fn();
    onresult = (_event: unknown) => {};
    constructor() {
      reconocimiento = this;
    }
  }
  const ventana = Object.assign(new EventTarget(), { SpeechRecognition: Dictado });
  runInNewContext(document.querySelector('script')?.textContent ?? '', {
    window: ventana,
    location: { search: '?t=prueba' },
    URLSearchParams,
    document,
    AbortController,
    setTimeout: (callback: () => void) => {
      tiempos.add(callback);
      return callback;
    },
    clearTimeout: (callback: () => void) => tiempos.delete(callback),
    navigator: { mediaDevices: { getUserMedia: camara } },
    fetch: (_url: string, opts: { signal: AbortSignal }) =>
      new Promise((resolve, reject) => {
        peticiones.push({
          signal: opts.signal,
          responder: (datos, status = 200) =>
            resolve({ ok: status >= 200 && status < 300, status, json: async () => datos }),
          rechazar: () => reject(new Error('fallo simulado')),
        });
      }),
    SpeechSynthesisUtterance: class {
      text: string;
      constructor(text: string) {
        this.text = text;
      }
    },
    speechSynthesis: {
      cancel: () => {},
      speak: (u: { text: string }) => locuciones.push(u.text),
    },
  });
  const enviar = (texto: string) => {
    (porId('orden') as HTMLInputElement).value = texto;
    porId('enviar').click();
  };
  return {
    porId,
    enviar,
    peticiones,
    locuciones,
    tiempos,
    camara,
    permiso,
    get reconocimiento() {
      return reconocimiento;
    },
    estado: porId('estado'),
    paneles: porId('paneles'),
  };
}

describe('Orbit: solo la orden vigente puede cambiar la pantalla y la voz', () => {
  it('cerrar descarta hasta una respuesta que ya estaba leyendo el JSON', async () => {
    const ui = montar();
    const json = Promise.withResolvers<unknown>();
    ui.enviar('tareas');
    ui.peticiones[0]?.responder(json.promise);
    await tick();
    ui.porId('cerrar').click();
    json.resolve(panel('Anterior'));
    await tick();
    expect(ui.paneles.children).toHaveLength(0);
    expect(ui.locuciones).toEqual(['Cierro todo.']);
    expect(ui.peticiones[0]?.signal.aborted).toBe(true);
    expect(ui.tiempos.size).toBe(0);
  });

  it.each(['respuesta', 'error', 'cierre'])(
    'ignora una entrega tardía de tipo %s tras otra orden',
    async (tipo) => {
      const ui = montar();
      ui.enviar('tareas');
      ui.enviar('correo');
      ui.peticiones[1]?.responder(panel('Correo'));
      await tick();
      if (tipo === 'error') ui.peticiones[0]?.rechazar();
      else ui.peticiones[0]?.responder({ ...panel('Tareas'), cerrarTodo: tipo === 'cierre' });
      await tick();
      expect(ui.estado.textContent).toBe('Correo');
      expect(ui.paneles.textContent).toContain('Correo');
      expect(ui.locuciones).toEqual(['Correo']);
      expect(ui.peticiones[0]?.signal.aborted).toBe(true);
    },
  );

  it('agrupa el doble clic, anuncia actividad y permite repetir al terminar', async () => {
    const ui = montar();
    ui.enviar('tareas');
    ui.enviar(' tareas ');
    expect(ui.peticiones).toHaveLength(1);
    expect(ui.estado.getAttribute('role')).toBe('status');
    expect(ui.paneles.getAttribute('aria-busy')).toBe('true');
    ui.peticiones[0]?.responder(panel('Tareas'));
    await tick();
    expect(ui.paneles.getAttribute('aria-busy')).toBe('false');
    ui.enviar('tareas');
    expect(ui.peticiones).toHaveLength(2);
  });

  it.each([400, 401, 500, 200])('HTTP %i con error no dice «Listo»', async (status) => {
    const ui = montar();
    ui.enviar('correo');
    ui.peticiones[0]?.responder({ error: 'detalle interno' }, status);
    await tick();
    expect(ui.estado.textContent).not.toMatch(/listo|interno/i);
    expect(ui.estado.textContent).toMatch(status === 401 ? /URL|enlace/i : /no |error/i);
    expect(ui.locuciones).toEqual([ui.estado.textContent]);
    expect(ui.paneles.getAttribute('aria-busy')).toBe('false');
  });

  it('un fallo no borra los resultados anteriores ni los presenta como actuales', async () => {
    const ui = montar();
    ui.enviar('correo');
    ui.peticiones[0]?.responder(panel('Correo'));
    await tick();
    ui.enviar('música');
    ui.peticiones[1]?.responder({ paneles: [null], cerrarTodo: false, resumen: 'Listo.' });
    await tick();
    expect(ui.paneles.textContent).toContain('Correo');
    expect(ui.estado.textContent).toMatch(/anterior/i);
  });

  it('un plazo vencido libera la interfaz e invalida el resultado tardío', async () => {
    const ui = montar();
    ui.enviar('tareas');
    for (const vencer of ui.tiempos) vencer();
    ui.peticiones[0]?.responder(panel('Tareas'));
    await tick();
    expect(ui.estado.textContent).toMatch(/tiempo|tard/i);
    expect(ui.paneles.children).toHaveLength(0);
    expect(ui.paneles.getAttribute('aria-busy')).toBe('false');
    expect(ui.peticiones[0]?.signal.aborted).toBe(true);
  });

  it('un dictado que llega tras cerrar no dispara otra orden', () => {
    const ui = montar();
    ui.porId('hablar').click();
    ui.porId('cerrar').click();
    ui.reconocimiento.onresult({ results: [[{ transcript: 'correo' }]] });
    expect(ui.peticiones).toHaveLength(0);
    expect(ui.reconocimiento.abort).toHaveBeenCalledOnce();
    expect(ui.locuciones).toEqual(['Cierro todo.']);
  });

  it('la cámara requiere clic y libera una pista que llega tras cancelar', async () => {
    const ui = montar();
    expect(ui.camara).not.toHaveBeenCalled();
    ui.porId('camara').click();
    expect(ui.camara).toHaveBeenCalledWith({ video: true, audio: false });
    ui.porId('camara').click();
    const stop = vi.fn();
    ui.permiso.resolve({ getTracks: () => [{ stop }] });
    await tick();
    expect(stop).toHaveBeenCalledOnce();
    expect(ui.porId('camara').getAttribute('aria-pressed')).toBe('false');
  });

  it('solo lee el resumen, conserva las líneas de detalle y cierra por orden', async () => {
    const ui = montar();
    ui.enviar('tareas');
    ui.peticiones[0]?.responder({
      ...panel('Tareas'),
      resumen: 'Tienes una tarea.',
      paneles: [{ titulo: 'Tareas', lineas: ['Detalle reservado'] }],
    });
    await tick();
    expect(ui.paneles.textContent).toContain('Detalle reservado');
    expect(ui.locuciones).toEqual(['Tienes una tarea.']);
    ui.enviar('cierra todo');
    ui.peticiones[1]?.responder({ cerrarTodo: true, paneles: [], resumen: 'Cierro todo.' });
    await tick();
    expect(ui.paneles.children).toHaveLength(0);
    expect(ui.locuciones).toEqual(['Tienes una tarea.', 'Cierro todo.']);
  });

  it('una sesión caducada retira los paneles anteriores y no expone detalles del error', async () => {
    const ui = montar();
    ui.enviar('correo');
    ui.peticiones[0]?.responder(panel('Correo'));
    await tick();
    ui.enviar('tareas');
    ui.peticiones[1]?.responder({ error: 'detalle interno' }, 401);
    await tick();
    expect(ui.paneles.children).toHaveLength(0);
    expect(ui.estado.textContent).toMatch(/enlace/i);
    expect(ui.locuciones.at(-1)).not.toMatch(/detalle interno/);
  });

  it('no lee un supuesto éxito cuando el servidor informa también de un error', async () => {
    const ui = montar();
    ui.enviar('correo');
    ui.peticiones[0]?.responder({ ...panel('Listo.'), error: 'detalle interno' });
    await tick();
    expect(ui.paneles.children).toHaveLength(0);
    expect(ui.estado.textContent).toMatch(/no es válida/);
    expect(ui.locuciones.at(-1)).not.toMatch(/detalle interno|Listo\./);
  });

  it('denegar la cámara no pisa el estado de la consulta activa', async () => {
    const ui = montar();
    ui.enviar('tareas');
    ui.porId('camara').click();
    ui.permiso.reject(new Error('denegada'));
    await tick();
    expect(ui.paneles.getAttribute('aria-busy')).toBe('true');
    expect(ui.estado.textContent).toContain('Consultando');
    expect(ui.porId('estado-camara').textContent).toMatch(/sin acceso/i);
    ui.peticiones[0]?.responder(panel('Tareas'));
    await tick();
    expect(ui.locuciones).toEqual(['Tareas']);
  });
});
