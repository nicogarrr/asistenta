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
    ventana,
    ocultar(oculta: boolean) {
      Object.defineProperty(document, 'hidden', { value: oculta, configurable: true });
      const vista = document.defaultView;
      if (!vista) throw new Error('Falta la ventana de prueba');
      document.dispatchEvent(new vista.Event('visibilitychange'));
    },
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

describe('Orbit: la captura es optativa y solo en la vista activa', () => {
  it('ocultar cancela el dictado: ni el callback tardío ni volver reabren la escucha', () => {
    const ui = montar();
    ui.porId('hablar').click();
    const anterior = ui.reconocimiento;
    ui.ocultar(true);
    anterior.onresult({ results: [[{ transcript: 'correo' }]] });
    ui.ocultar(false);
    expect(ui.peticiones).toHaveLength(0);
    expect(anterior.abort).toHaveBeenCalledOnce();
    expect(ui.porId('hablar').getAttribute('aria-pressed')).toBe('false');
    expect(ui.estado.textContent).not.toContain('Escuchando');
    expect(ui.locuciones).toEqual([]);

    ui.porId('hablar').click();
    anterior.onresult({ results: [[{ transcript: 'tareas' }]] });
    expect(ui.peticiones).toHaveLength(0);
    ui.reconocimiento.onresult({ results: [[{ transcript: 'música' }]] });
    expect(ui.peticiones).toHaveLength(1);
  });

  it('no vuelve a pedir captura por clics diferidos mientras está oculta', () => {
    const ui = montar();
    ui.ocultar(true);
    ui.porId('camara').click();
    ui.porId('hablar').click();
    expect(ui.camara).not.toHaveBeenCalled();
    expect(ui.reconocimiento).toBeUndefined();
  });

  it.each([401, 403])('HTTP %i no conserva ni panel, ni orden, ni cámara', async (status) => {
    const ui = montar();
    ui.enviar('correo');
    ui.peticiones[0]?.responder(panel('Privado'));
    await tick();
    ui.porId('camara').click();
    const stop = vi.fn();
    ui.permiso.resolve({ getTracks: () => [{ stop }] });
    await tick();
    expect(ui.porId('camara').getAttribute('aria-pressed')).toBe('true');
    ui.enviar('orden de prueba');
    ui.peticiones[1]?.responder({}, status);
    await tick();
    expect(stop).toHaveBeenCalledOnce();
    expect(ui.porId('camara').getAttribute('aria-pressed')).toBe('false');
    expect(ui.paneles.children).toHaveLength(0);
    expect((ui.porId('orden') as HTMLInputElement).value).toBe('');
    expect(ui.estado.textContent).toMatch(status === 401 ? /Sesión.*enlace/ : /denegado.*enlace/);
  });

  it('una cámara pendiente no se conecta después de perder la sesión', async () => {
    const ui = montar();
    ui.porId('camara').click();
    ui.enviar('tareas');
    ui.peticiones[0]?.responder({}, 401);
    await tick();
    const stop = vi.fn();
    ui.permiso.resolve({ getTracks: () => [{ stop }] });
    await tick();
    expect(stop).toHaveBeenCalledOnce();
    expect(ui.porId('camara').getAttribute('aria-pressed')).toBe('false');
    expect(ui.camara).toHaveBeenCalledOnce();
  });

  it('al restaurar la página no quedan datos, actividad ni respuestas del turno anterior', async () => {
    const ui = montar();
    ui.enviar('correo');
    ui.peticiones[0]?.responder(panel('Privado'));
    await tick();
    ui.enviar('otra orden');
    const json = Promise.withResolvers<unknown>();
    ui.peticiones[1]?.responder(json.promise);
    await tick();
    ui.ventana.dispatchEvent(Object.assign(new Event('pagehide'), { persisted: true }));
    ui.ventana.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }));
    json.resolve(panel('Entrega tardía'));
    await tick();
    expect(ui.paneles.children).toHaveLength(0);
    expect((ui.porId('orden') as HTMLInputElement).value).toBe('');
    expect(ui.estado.textContent).not.toMatch(/Privado|Consultando|Entrega tardía/);
    expect(ui.locuciones).toEqual(['Privado']);
    expect(ui.peticiones[1]?.signal.aborted).toBe(true);
    expect(ui.paneles.getAttribute('aria-busy')).toBe('false');
    ui.enviar('nueva');
    ui.peticiones[2]?.responder(panel('Nueva'));
    await tick();
    expect(ui.paneles.textContent).toContain('Nueva');
  });

  it('restaurar no reactiva el dictado ni la cámara, aunque llegue tarde el permiso', async () => {
    const ui = montar();
    ui.porId('camara').click();
    ui.porId('hablar').click();
    const anterior = ui.reconocimiento;
    ui.ventana.dispatchEvent(Object.assign(new Event('pagehide'), { persisted: true }));
    ui.ventana.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }));
    anterior.onresult({ results: [[{ transcript: 'correo' }]] });
    const stop = vi.fn();
    ui.permiso.resolve({ getTracks: () => [{ stop }] });
    await tick();
    expect(stop).toHaveBeenCalledOnce();
    expect(anterior.abort).toHaveBeenCalledOnce();
    expect(anterior.start).toHaveBeenCalledOnce();
    expect(ui.camara).toHaveBeenCalledOnce();
    expect(ui.peticiones).toHaveLength(0);
    expect(ui.porId('hablar').getAttribute('aria-pressed')).toBe('false');
    expect(ui.porId('camara').getAttribute('aria-pressed')).toBe('false');
  });

  it('cerrar paneles no cancela la cámara usada para los gestos', async () => {
    const ui = montar();
    ui.porId('camara').click();
    const stop = vi.fn();
    ui.permiso.resolve({ getTracks: () => [{ stop }] });
    await tick();
    ui.enviar('correo');
    ui.peticiones[0]?.responder(panel('Correo'));
    await tick();
    ui.porId('cerrar').click();
    expect(ui.paneles.children).toHaveLength(0);
    expect(stop).not.toHaveBeenCalled();
    expect(ui.porId('camara').getAttribute('aria-pressed')).toBe('true');
    ui.ocultar(true);
    ui.ocultar(false);
    expect(stop).toHaveBeenCalledOnce();
    expect(ui.camara).toHaveBeenCalledOnce();
    expect(ui.porId('camara').getAttribute('aria-pressed')).toBe('false');
  });

  it('un cambio de pestaña sin dictado no borra el trabajo ni lo vuelve a consultar', async () => {
    const ui = montar();
    ui.enviar('música');
    ui.peticiones[0]?.responder(panel('Música'));
    await tick();
    ui.ocultar(true);
    ui.ocultar(false);
    expect(ui.paneles.textContent).toContain('Música');
    expect(ui.peticiones).toHaveLength(1);
    expect(ui.camara).not.toHaveBeenCalled();
  });
});

describe('Orbit: entrada al asistente de cuentas', () => {
  it('ofrece Gmail y GitHub incluso sin conectores, sin formularios de credenciales', () => {
    const { document } = parseHTML(orbitPage());
    const cuentas = document.querySelector('#cuentas');
    expect(cuentas?.querySelector('summary')?.textContent).toBe('Conectar cuentas');
    expect(
      Array.from(cuentas?.querySelectorAll('.cuentas-app > summary') ?? []).map(
        (s) => s.textContent,
      ),
    ).toEqual(['Gmail', 'GitHub', 'Calendario, Drive y Telegram']);
    expect(cuentas?.textContent).toContain('/conexiones → Conectar una app → Gmail');
    expect(cuentas?.textContent).toContain('/conexiones → Conectar una app → GitHub');
    expect(cuentas?.querySelectorAll('input, form')).toHaveLength(0);
    for (const link of Array.from(cuentas?.querySelectorAll('a') ?? [])) {
      expect(link.getAttribute('href')).toMatch(/^https:\/\/github\.com\/nicogarrr\/asistenta\//);
      expect(link.getAttribute('rel')).toBe('noopener noreferrer');
      expect(link.getAttribute('href')).not.toContain('t=');
    }
  });
});

describe('Orbit: panel de correo legible', () => {
  it('abre Correo sin escribir ni activar el micro y pinta asunto, remitente y estado separados', async () => {
    const ui = montar();
    ui.porId('accesos').querySelector<HTMLButtonElement>('[data-orden="correo"]')?.click();
    expect(ui.peticiones).toHaveLength(1);
    expect(ui.camara).not.toHaveBeenCalled();
    ui.peticiones[0]?.responder({
      cerrarTodo: false,
      resumen: 'Correo: 2 correos recientes',
      paneles: [
        {
          intent: 'correo',
          titulo: 'Correo',
          lineas: ['2 correos recientes', 'Texto alternativo que no se repite'],
          correo: [
            {
              asunto: 'Re: presupuesto <img src=x>',
              remitente: 'Ana',
              fecha: '18 dic',
              leido: false,
            },
            { asunto: 'Sin asunto', remitente: 'RSS', fecha: null, leido: true },
          ],
        },
      ],
    });
    await tick();
    const filas = ui.paneles.querySelectorAll('.correo-fila');
    expect(filas).toHaveLength(2);
    expect(filas[0]?.querySelector('.correo-asunto')?.textContent).toBe(
      'Re: presupuesto <img src=x>',
    );
    expect(filas[0]?.querySelector('.correo-meta')?.textContent).toBe('Ana · 18 dic');
    expect(filas[0]?.querySelector('.correo-estado')?.textContent).toBe('Sin leer');
    expect(filas[1]?.querySelector('.correo-estado')).toBeNull();
    expect(ui.paneles.querySelector('img')).toBeNull();
    expect(ui.paneles.textContent).not.toContain('2 correos recientes');
    expect(ui.paneles.querySelector('a')?.getAttribute('href')).toBe(
      'https://mail.google.com/mail/',
    );
    expect(ui.porId('cam').hasAttribute('hidden')).toBe(true);
  });
});
