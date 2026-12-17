import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { parseHTML } from 'linkedom';
import { describe, expect, it, vi } from 'vitest';
import { hayRespuesta } from '../src/core/pasos-encargo.js';
import { arranqueRecuperacion } from '../src/daemon/huerfanos-wiring.js';
import { Store } from '../src/db.js';
import { crearEncargos } from '../src/recuperacion/encargos.js';
import { renderPage } from '../src/webui/page.js';
import { crearLecturaTareas, resumenTareasPanel } from '../src/webui/tareas.js';

import { turnoVoz } from '../src/webui/voz-turno.js';

const panel = { kind: 'start', token: 'no-es-un-token-real-de-usuario' } as const;
const titular = 7843965;
const dm = { cuenta: 'dm', owner: titular } as const;
const orden =
  'Pon la tele y en mi iPhone manda «SECRETO» a Rosa y en el PC busca https://ejemplo.invalid';
const ok = { bloqueado: false, fallo: false };
const activa = () => true;
const consulta = '¿Cuál es el estado del último encargo?';

function base() {
  const dir = mkdtempSync(join(tmpdir(), 'encargo-'));
  const ruta = join(dir, 'estado.sqlite3');
  return { dir, ruta, db: new Store(ruta) };
}

describe('estado de un encargo: se conserva información, nunca trabajo ejecutable', () => {
  it.each([1, 2, 3, 4, 5, 6])(
    'corte en la frontera %i de TV → iPhone → navegador',
    async (limite) => {
      const { dir, ruta, db } = base();
      const t = crearEncargos(db, panel, titular).iniciar(dm, orden, activa);
      if (!t) throw new Error('No se abrió el observador.');
      const pasos = [
        () => t.antes('tele', 'tv', 'launch', false, 'app'),
        () => t.despues('tele', { ...ok, tv: 'confirmado' }),
        () => t.antes('Rosa', 'iphone_orden', 'whatsapp', false),
        () => t.despues('Rosa', ok),
        () => t.antes('pc', 'browser', 'snapshot', false),
        () => t.despues('pc', { ...ok, respuesta: true }),
      ];
      for (const paso of pasos.slice(0, limite)) paso();
      db.close();
      for (let i = 0; i < 2; ++i) {
        const arranque = await arranqueRecuperacion(dir, { PA_RECUPERACION: '1' });
        expect(arranque.summary?.resume).toEqual([]);
        const tras = new Store(ruta);
        try {
          const guardar = vi.spyOn(tras, 'kvSet');
          const p = crearLecturaTareas(dir, tras, panel, titular);
          const vista = p.leer(titular);
          expect(vista.encargos?.[0]?.pasos).toEqual([
            `Tele · apertura de la aplicación · ${limite === 1 ? 'sin confirmar' : 'comprobado'}`,
            limite < 3 ? 'iPhone · sin registro' : 'iPhone · orden de Atajos · sin confirmar',
            limite < 5
              ? 'PC · sin registro'
              : 'PC · lectura de la página · ' +
                (limite === 5 ? 'sin confirmar' : 'respuesta recibida'),
          ]);
          expect(p.leer(titular)).toEqual(vista);
          expect(resumenTareasPanel(vista)).not.toHaveProperty('encargos');
          const voz = p.encargos.consulta(consulta, titular, new AbortController().signal);
          expect(voz).toMatch(/tele.+iPhone.+PC/);
          expect(voz).not.toMatch(/enviado|entregado/i);
          expect(guardar).not.toHaveBeenCalled();
        } finally {
          tras.close();
        }
      }
    },
  );

  it('no publica ids, destinatarios ni payload; controla titular, señal, clave, caducidad e integridad', () => {
    const valores = new Map<string, string>();
    const store = {
      kvSet: (k: string, v: string) => {
        valores.set(k, v);
      },
      kvGet: (k: string) => valores.get(k) ?? null,
    };
    let ahora = 1234;
    const r = crearEncargos(store, panel, titular, () => ahora);
    for (const ambito of [undefined, { ...dm, owner: 1 }])
      expect(r.iniciar(ambito, orden, activa)).toBeUndefined();
    expect(r.iniciar(dm, 'Solo en mi iPhone', activa)).toBeUndefined();
    expect(r.iniciar(dm, orden, () => false)).toBeUndefined();
    expect(valores.size).toBe(0);
    const corte = new AbortController();
    const t = r.iniciar(dm, orden, () => !corte.signal.aborted);
    t?.antes('id-Rosa', 'movil_control', 'tocar', true);
    t?.despues('id-Rosa', { ...ok, movil: { id: 'recibo-Rosa', estado: 'pendiente' } });
    expect(JSON.stringify([...valores])).not.toMatch(/Rosa|SECRETO|invalid|7843965|token-real/);
    const visible = r.ver(titular);
    expect(visible).toHaveLength(1);
    expect(r.ver(null)).toEqual([]);
    expect(r.ver(1)).toEqual([]);
    expect(r.consulta('/encargo', 1, corte.signal)).not.toContain('iPhone');
    expect(r.consulta('/encargo', titular)).not.toContain('iPhone');
    expect(r.consulta('/encargo y compra', titular, corte.signal)).toBeNull();
    expect(r.consulta(consulta, titular, corte.signal)).toContain('iPhone');
    expect(crearEncargos(store, panel, 1, () => ahora).ver(1)).toEqual([]);
    expect(
      crearEncargos(store, { kind: 'off' }, titular).iniciar(dm, orden, activa),
    ).toBeUndefined();
    expect(
      crearEncargos(store, { ...panel, token: 'otro' }, titular, () => ahora).ver(titular),
    ).toEqual([]);
    corte.abort();
    t?.antes('otro', 'browser', 'open', false);
    expect(r.consulta(consulta, titular, corte.signal)).not.toContain('iPhone');
    expect(r.ver(titular)).toEqual(visible);
    ahora += 86400000;
    expect(r.ver(titular)).toEqual([]);
    ahora = 1234;
    for (const [k, v] of valores) valores.set(k, v.replace('incierto', 'verificado'));
    expect(r.ver(titular)).toEqual([]);
  });

  it('otro gesto, teléfono, lectura ya iniciada o id ambiguo no confirman; un turno viejo no pisa el nuevo', () => {
    const { db } = base();
    try {
      const r = crearEncargos(db, panel, titular);
      const t = r.iniciar(dm, orden, activa);
      const lectura = { ...ok, respuesta: true, movil: { id: 'a', estado: 'verificado' as const } };
      t?.antes('1', 'movil_control', 'tocar', true);
      t?.antes('2', 'movil_control', 'leer', true);
      t?.despues('1', { ...ok, movil: { id: 'a', estado: 'pendiente' } });
      t?.despues('2', lectura);
      t?.antes('3', 'movil_control', 'leer', false);
      t?.despues('3', lectura);
      t?.antes('4', 'movil_control', 'leer', true);
      t?.despues('4', { ...lectura, movil: { id: 'b', estado: 'verificado' } });
      t?.antes('5', 'tv', 'launch', false, 'contenido');
      t?.antes('5', 'tv', 'launch', false, 'contenido');
      t?.despues('5', { ...ok, tv: 'confirmado' });
      expect(r.ver(titular)[0]?.pasos.join(' ')).not.toContain('comprobado');
      r.iniciar(dm, orden, activa)?.antes('6', 'browser', 'open', false);
      t?.antes('7', 'tv', 'launch', false, 'app');
      expect(r.ver(titular)[0]?.pasos).toEqual([
        'PC · apertura de la página · sin confirmar',
        'Tele · sin registro',
        'iPhone · sin registro',
      ]);
    } finally {
      db.close();
    }
  });

  it('un fallo del disco no relanza el paso ni presenta el estado anterior como actual', () => {
    const { db } = base();
    try {
      const r = crearEncargos(db, panel, titular);
      const t = r.iniciar(dm, orden, activa);
      t?.antes('1', 'tv', 'launch', false, 'app');
      expect(r.ver(titular)).toHaveLength(1);
      const guardar = vi.spyOn(db, 'kvSet').mockImplementationOnce(() => {
        throw new Error('disco lleno');
      });
      t?.despues('1', { ...ok, tv: 'confirmado' });
      expect(r.ver(titular)).toEqual([]);
      expect(guardar).toHaveBeenCalledOnce();
    } finally {
      db.close();
    }
  });

  it('no toma palabras, captcha, estado 404 o una página vacía por una respuesta de lectura', () => {
    for (const details of [
      {},
      { status: 404 },
      { status: 200, captcha: 'formulario' },
      { status: 200, retryFromRoot: true },
      { lines: 0 },
    ]) {
      for (const a of ['open', 'snapshot', 'click'])
        expect(hayRespuesta('browser', a, { content: [{ text: 'Hecho' }], details })).toBe(false);
    }
  });

  it('la voz resume cada equipo sin herramientas, ni siquiera si el historial se trunca', async () => {
    const { db } = base();
    try {
      const r = crearEncargos(db, panel, titular);
      const t = r.iniciar(dm, orden, activa);
      t?.antes('1', 'tv', 'launch', false, 'contenido');
      t?.despues('1', { ...ok, tv: 'pendiente' });
      t?.antes('2', 'iphone_orden', 'whatsapp', false);
      t?.despues('2', ok);
      for (let i = 3; i < 40; i++) {
        t?.antes(String(i), 'browser', 'snapshot', false);
        t?.despues(String(i), { ...ok, respuesta: true });
      }
      const guardado = r.ver(titular)[0];
      expect(guardado?.pasos).toHaveLength(24);
      expect(guardado?.parcial).toBe(true);
      const oido: string[] = [];
      const guardar = vi.spyOn(db, 'kvSet');
      await turnoVoz(
        Buffer.from('audio simulado'),
        'audio/wav',
        {
          corte: new AbortController(),
          transcribe: async () => 'Estado del último encargo.',
          chat: async (texto, { signal }) => ({ text: r.consulta(texto, titular, signal) }),
          speak: async (frase) => {
            oido.push(frase);
            return null;
          },
        },
        () => {},
        { inicio: Date.now(), recibirMs: 0 },
      );
      expect(oido.join(' ')).toMatch(
        /sin confirmar en la tele.+sin confirmar en el iPhone.+PC.+parcial/,
      );
      expect(guardar).not.toHaveBeenCalled();
    } finally {
      db.close();
    }
  });

  it('el panel pinta el detalle sin acción de reintento ni botón de ejecutar', async () => {
    const { dir, db } = base();
    try {
      const p = crearLecturaTareas(dir, db, panel, titular);
      p.encargos.iniciar(dm, orden, activa)?.antes('1', 'iphone_orden', 'whatsapp', false);
      const html = renderPage();
      const cuerpo = html.slice(
        html.indexOf('async function cargarTareas('),
        html.indexOf('function filaReparto('),
      );
      const { document } = parseHTML(html);
      const nodo = html.slice(
        html.indexOf('function nodo('),
        html.indexOf('function nombreCampo('),
      );
      const carga = html.slice(
        html.indexOf('function pintarCarga('),
        html.indexOf('function pintarError('),
      );
      const pedir = vi.fn(async () => p.leer(titular));
      await runInNewContext(
        `${nodo}
${carga}
${cuerpo};cargarTareas()`,
        { document, pedir },
      );
      expect(pedir.mock.calls).toEqual([['/api/tareas']]);
      const historial = document.querySelector('#panel-tareas details');
      expect(historial?.textContent).toContain('iPhone · orden de Atajos · sin confirmar');
      expect(historial?.textContent).toContain('PC · sin registro');
      expect(historial?.textContent).not.toMatch(/SECRETO|Rosa|invalid/);
      expect(historial?.querySelector('button, a, input, form')).toBeNull();
    } finally {
      db.close();
    }
  });
});
