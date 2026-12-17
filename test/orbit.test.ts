import { describe, expect, it } from 'vitest';
import { DetectorGestos, type Landmark, planOrbit, runOrbit } from '../src/orbit/core.js';
import { orbitPage } from '../src/orbit/page.js';
import { startOrbitServer } from '../src/orbit/server.js';

describe('Orbit plan', () => {
  it('descompone la orden compuesta del vídeo en orden de aparición', () => {
    expect(
      planOrbit(
        'Orbit, revisa mis tareas de hoy, mi correo, los resultados de anoche y pon música',
      ),
    ).toEqual(['tareas', 'correo', 'resultados', 'musica']);
    expect(planOrbit('check my email and play some music')).toEqual(['correo', 'musica']);
  });

  it('cerrar todo manda sobre el resto y lo vacío no abre nada', () => {
    expect(planOrbit('vale, cierra todo')).toEqual(['cerrar']);
    expect(planOrbit('close everything')).toEqual(['cerrar']);
    expect(planOrbit('   ')).toEqual([]);
    expect(planOrbit('hola qué tal')).toEqual([]);
  });
});

describe('Orbit ejecución en paralelo', () => {
  it('una herramienta que falla no tumba a las demás ni inventa datos', async () => {
    const r = await runOrbit('tareas y correo', [
      {
        intent: 'tareas',
        run: async () => ({
          id: 'tareas',
          intent: 'tareas',
          titulo: 'Tareas',
          lineas: ['2 pendientes'],
        }),
      },
      {
        intent: 'correo',
        run: async () => {
          throw new Error('sin conexión');
        },
      },
    ]);
    expect(r.cerrarTodo).toBe(false);
    expect(r.paneles).toHaveLength(2);
    expect(r.paneles[0]?.lineas).toEqual(['2 pendientes']);
    expect(r.paneles[1]?.lineas[0]).toContain('sin conexión');
  });

  it('intent sin herramienta se declara sin conectar', async () => {
    const r = await runOrbit('resultados', []);
    expect(r.paneles[0]?.lineas[0]).toContain('Sin conectar');
  });
});

function mano(pulgar: Landmark, indice: Landmark): Landmark[] {
  const lm: Landmark[] = Array.from({ length: 21 }, () => ({ x: 0.5, y: 0.5 }));
  lm[4] = pulgar;
  lm[8] = indice;
  return lm;
}

describe('Orbit gestos', () => {
  it('pinza solo al cerrar los dedos, con cursor espejo', () => {
    const d = new DetectorGestos();
    const abierto = d.procesar(mano({ x: 0.2, y: 0.5 }, { x: 0.8, y: 0.4 }), 0);
    expect(abierto).toHaveLength(1);
    expect(abierto[0]?.tipo).toBe('cursor');
    if (abierto[0]?.tipo === 'cursor') expect(abierto[0].x).toBeCloseTo(0.2);
    const pinza = d.procesar(mano({ x: 0.79, y: 0.41 }, { x: 0.8, y: 0.4 }), 50);
    expect(pinza.some((g) => g.tipo === 'pinza')).toBe(true);
    const sigue = d.procesar(mano({ x: 0.79, y: 0.41 }, { x: 0.8, y: 0.4 }), 100);
    expect(sigue.some((g) => g.tipo === 'pinza')).toBe(false);
  });

  it('barrido horizontal rápido cierra; movimiento lento no', () => {
    const d = new DetectorGestos();
    d.procesar(mano({ x: 0.1, y: 0.9 }, { x: 0.9, y: 0.5 }), 0);
    const barrido = d.procesar(mano({ x: 0.1, y: 0.9 }, { x: 0.2, y: 0.5 }), 200);
    expect(barrido.some((g) => g.tipo === 'barrido')).toBe(true);

    const lento = new DetectorGestos();
    lento.procesar(mano({ x: 0.1, y: 0.9 }, { x: 0.9, y: 0.5 }), 0);
    const despacio = lento.procesar(mano({ x: 0.1, y: 0.9 }, { x: 0.2, y: 0.5 }), 2000);
    expect(despacio.some((g) => g.tipo === 'barrido')).toBe(false);
  });

  const abierta = (x: number) => mano({ x: 0.5, y: 0.9 }, { x, y: 0.5 });
  const cerrada = (x: number) => mano({ x, y: 0.5 }, { x, y: 0.5 });

  it.each([0.1, 0.9])('cuenta el barrido desde x=%s aunque antes pasara por el centro', (x) => {
    const d = new DetectorGestos();
    d.procesar(abierta(0.5), 1500);
    d.procesar(abierta(x), 1600);
    expect(d.procesar(abierta(1 - x), 1700).map((g) => g.tipo)).toEqual(['cursor', 'barrido']);
  });

  it('una pinza en movimiento nunca emite clic y cierre a la vez', () => {
    const d = new DetectorGestos();
    d.procesar(abierta(0.1), 1500);
    expect(d.procesar(cerrada(0.9), 1600).map((g) => g.tipo)).toEqual(['cursor', 'pinza']);
    expect(d.procesar(cerrada(0.1), 1650).map((g) => g.tipo)).toEqual(['cursor']);
    expect(d.procesar(abierta(0.9), 1700).map((g) => g.tipo)).toEqual(['cursor']);
  });

  it('el primer barrido no tiene espera; el siguiente sí, y perder la mano borra el recorrido', () => {
    const d = new DetectorGestos();
    const barre = (x: number, ms: number) =>
      d.procesar(abierta(x), ms).some((g) => g.tipo === 'barrido');
    expect(barre(0.1, 0)).toBe(false);
    expect(barre(0.9, 200)).toBe(true);
    expect(barre(0.1, 300)).toBe(false);
    expect(barre(0.9, 450)).toBe(false);
    expect(barre(0.1, 1300)).toBe(false);
    d.procesar(undefined, 1350);
    expect(barre(0.9, 1400)).toBe(false);
    expect(barre(0.1, 1500)).toBe(true);
  });

  it('sin mano no hay gestos ni estado pegado', () => {
    const d = new DetectorGestos();
    expect(d.procesar(undefined, 0)).toEqual([]);
    expect(d.procesar([], 0)).toEqual([]);
  });
});

describe('Orbit servidor y página', () => {
  it('la página trae webcam, voz y gestos sin prometer datos falsos', () => {
    const html = orbitPage();
    expect(html).toContain('getUserMedia');
    expect(html).toContain('SpeechRecognition');
    expect(html).toContain('HandLandmarker');
    expect(html).toContain('Cerrar todo');
  });

  it('loopback con token: sin token 401, con token orden y paneles', async () => {
    const s = await startOrbitServer({ port: 0, token: 'token-de-prueba' });
    try {
      const sin = await fetch(`http://127.0.0.1:${s.port}/`);
      expect(sin.status).toBe(401);
      const con = await fetch(`http://127.0.0.1:${s.port}/?t=token-de-prueba`);
      expect(con.status).toBe(200);
      expect(await con.text()).toContain('Orbit');
      const orden = await fetch(`http://127.0.0.1:${s.port}/api/orbit/orden?t=token-de-prueba`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ orden: 'pon música' }),
      });
      const cuerpo = (await orden.json()) as { paneles: Array<{ intent: string; url?: string }> };
      expect(cuerpo.paneles[0]?.intent).toBe('musica');
      expect(cuerpo.paneles[0]?.url).toContain('open.spotify.com');
    } finally {
      await s.close();
    }
  });
});
